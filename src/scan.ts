// The scan engine and its state store.
//
// Pipeline: read the catalogue → fingerprint each photo's thumbnail (cached) →
// build a duplicate graph from three independent signals → union-find into sets
// → pick a keeper per set → summarize. Everything the panel shows or acts on is
// derived here. No file is ever deleted: the strongest action is flagging the
// non-keepers "reject", which is fully reversible.

import { avgColor, colorDistance, colorLayout, dHash, hamming, layoutDelta, layoutDistance, toGray, type Hash } from "./hash.ts";
import { UnionFind, bandBuckets } from "./cluster.ts";
import { pickKeeper, isRaw, type KeeperRule, type PhotoLite } from "./keeper.ts";
import type { AppStore, CatalogPhoto, CatalogState, SafelightAPI, UIState } from "./safelight";

// ── Tunables ─────────────────────────────────────────────────────────────────
const SAMPLE = 32; // thumbnail is drawn to SAMPLE×SAMPLE before hashing
const FULL_SWEEP_CAP = 4000; // ≤ this many hashable photos → exact all-pairs
const BUCKET_PAIR_CAP = 200; // per-band-bucket comparison guard (banding path)
const DECODE_CONCURRENCY = 6; // parallel thumbnail decodes
const YIELD_EVERY = 24; // hand control back to the UI this often while hashing

// Sensitivity presets → dHash Hamming threshold (out of 64).
const SENSITIVITY_BITS: Record<string, number> = {
  exact: 4,
  strict: 8,
  balanced: 12,
  loose: 18,
};
const COLOR_GUARD_MAX = 48; // max per-channel avg-colour delta to allow a visual merge
// Max per-channel difference between two frames' 4×4 colour layouts once their
// overall colour shift is taken out. Low-detail frames share gradient hashes by
// chance; where their colours sit tells them apart, while a re-export, an
// exposure change or a slight crop of one picture stays well under it.
const LAYOUT_GUARD_MAX = 64;
// Two photos are copies of one image, not versions of it, when their gradient
// hashes are as close as the Exact preset asks and no cell of their colour
// layouts differs by more than IDENTICAL_LAYOUT_MAX. A re-save or a format
// change can flip a few hash bits, since the 32 px sample is drawn from a
// preview several times larger, but stays within the layout limit; an
// exposure, colour or monochrome edit, which can keep the hash, does not.
const IDENTICAL_BITS = SENSITIVITY_BITS.exact;
const IDENTICAL_LAYOUT_MAX = 4;

// ── Types ──────────────────────────────────────────────────────────────────--
export type GroupKind = "identical" | "similar" | "burst" | "rawjpeg";

export interface DupGroup {
  /** Stable-ish key derived from the sorted member ids. */
  key: string;
  /** The scan's keeper first, then by filename. A keeper picked later keeps
   *  this order, so no cell moves under the pointer that picked it. */
  memberIds: string[];
  keeperId: string;
  kinds: GroupKind[]; // why these were grouped (may be several)
  /** Reclaimable bytes = total file size of the non-keepers. */
  bytes: number;
  minDistance: number; // best visual match within the set (64 = none/metadata-only)
}

export interface ScanState {
  busy: boolean;
  progress: { done: number; total: number } | null;
  status: string;
  scannedAt: number | null;
  groups: DupGroup[];
  totalDuplicates: number; // photos that are non-keepers across all groups
  reclaimableBytes: number;
  showOnlyDuplicates: boolean;
  /** Settings signature of the last scan, to nudge "re-scan to apply". */
  configSig: string;
  /** Some reject the Flag extras buttons set is still in place to put back. */
  canUndoFlags: boolean;
}

interface HashEntry {
  sig: string; // invalidates the cache if the file (or its preview) changed
  hashable: boolean;
  dhash: Hash;
  color: [number, number, number];
  layout: number[];
}

interface Item {
  photo: CatalogPhoto;
  entry: HashEntry;
}

// ── Module state ───────────────────────────────────────────────────────────--
let _api: SafelightAPI | null = null;
let store: AppStore<ScanState> | null = null;
const cache = new Map<string, HashEntry>(); // photo.id → fingerprint (session-lived)

// Membership + ordering derived from the last scan; read by the grid filter and
// the "Duplicate group" library sort (both registered once, refreshed per scan).
let dupIds = new Set<string>();
let nonKeeperIds: string[] = [];
const sortRank = new Map<string, [number, number]>(); // id → [groupIndex, withinIndex]
// Photos the Flag extras buttons turned from unflagged to reject, so Undo flags
// puts back only those and never a reject the user set.
const panelRejects = new Set<string>();

const GRID_FILTER_ID = "com.safelight.duplicate-detector.filter";
const SORT_ID = "com.safelight.duplicate-detector.sort";

// ── Settings ───────────────────────────────────────────────────────────────--
export interface Cfg {
  sensitivity: string;
  thresholdOverride: number;
  pairRawJpeg: boolean;
  groupBursts: boolean;
  burstSeconds: number;
  sameFolderOnly: boolean;
  colorGuard: boolean;
  keeperRule: KeeperRule;
  preferRaw: boolean;
}

function cfg(): Cfg {
  const g = _api!.settings;
  return {
    sensitivity: g.get("sensitivity", "balanced"),
    thresholdOverride: g.get("thresholdOverride", 0),
    pairRawJpeg: g.get("pairRawJpeg", true),
    groupBursts: g.get("groupBursts", false),
    burstSeconds: g.get("burstSeconds", 2),
    sameFolderOnly: g.get("sameFolderOnly", false),
    colorGuard: g.get("colorGuard", true),
    keeperRule: g.get("keeperRule", "best") as KeeperRule,
    preferRaw: g.get("preferRaw", true),
  };
}

function thresholdOf(c: Cfg): number {
  if (c.thresholdOverride && c.thresholdOverride > 0) return Math.min(64, c.thresholdOverride);
  return SENSITIVITY_BITS[c.sensitivity] ?? SENSITIVITY_BITS.balanced;
}

function configSig(c: Cfg): string {
  return [
    thresholdOf(c),
    c.pairRawJpeg ? 1 : 0,
    c.groupBursts ? `b${c.burstSeconds}` : 0,
    c.sameFolderOnly ? 1 : 0,
    c.colorGuard ? 1 : 0,
    c.keeperRule,
    c.preferRaw ? 1 : 0,
  ].join("|");
}

// ── Store ──────────────────────────────────────────────────────────────────--
export function initScan(api: SafelightAPI): AppStore<ScanState> {
  _api = api;
  panelRejects.clear();
  store = api.stores.create<ScanState>(() => ({
    busy: false,
    progress: null,
    status: "",
    scannedAt: null,
    groups: [],
    totalDuplicates: 0,
    reclaimableBytes: 0,
    showOnlyDuplicates: false,
    configSig: "",
    canUndoFlags: false,
  }));
  return store;
}

export function scanStore(): AppStore<ScanState> {
  if (!store) throw new Error("[duplicate-detector] store used before activate()");
  return store;
}

function cat(): CatalogState {
  return _api!.stores.useCatalogStore.getState();
}

/** Re-read whether the live settings differ from the last scan (panel nudge). */
export function configChangedSinceScan(): boolean {
  const s = store!.getState();
  return s.scannedAt !== null && s.configSig !== configSig(cfg());
}

// ── Fingerprinting ─────────────────────────────────────────────────────────--
/** What Safelight 3.3.1 adds; older ones can't tell a file saved again at the
 *  same size. */
interface Contents {
  contentsRevision?(photo: CatalogPhoto): string | undefined;
}
type ReadPhoto = CatalogPhoto & { fileModified?: number };

/** Names the contents a photo's preview was made from, for a file another
 *  program saved over; empty for the file as it was imported. An open that finds
 *  a file at another size names its new contents before it has read them and
 *  drawn their preview: `fileModified` comes with that. */
function contentsSig(p: ReadPhoto): string {
  const catalog: SafelightAPI["catalog"] & Contents = _api!.catalog;
  const contents = catalog.contentsRevision?.(p);
  if (contents === undefined) return "";
  return p.fileModified === undefined ? `:${contents}:unread` : `:${contents}`;
}

function sigOf(p: CatalogPhoto): string {
  // Includes the rotation and the edit the stored preview was drawn with: core
  // rebuilds the preview on a turn or an edit, so either (in any window)
  // invalidates the cached fingerprint instead of reusing a hash computed from
  // the superseded preview. A turn is stored before its preview, so the
  // preview's own rotation decides.
  return `${p.fileSize}:${p.width}x${p.height}:${p.mimeType}:${p.previewRotation ?? p.rotation}:${p.previewEdit ?? ""}${contentsSig(p)}`;
}

const UNHASHABLE: Omit<HashEntry, "sig"> = {
  hashable: false,
  dhash: 0n,
  color: [0, 0, 0],
  layout: [],
};

// Read from the project, not the record: core releases thumbnailBlob and
// thumbnailUrl for photos far from view, so a whole-catalogue scan would
// otherwise miss them.
async function blobOf(p: CatalogPhoto): Promise<Blob | null> {
  try {
    return await _api!.catalog.readPreview(p.id);
  } catch {
    return null;
  }
}

async function fingerprint(p: CatalogPhoto, sig: string): Promise<HashEntry> {
  if (p.decodeError) return { sig, ...UNHASHABLE };
  if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas !== "function") {
    return { sig, ...UNHASHABLE };
  }
  const blob = await blobOf(p);
  if (!blob) return { sig, ...UNHASHABLE };

  let bmp: ImageBitmap | null = null;
  try {
    bmp = await createImageBitmap(blob);
    const cv = new OffscreenCanvas(SAMPLE, SAMPLE);
    const ctx = cv.getContext("2d", { willReadFrequently: true });
    if (!ctx) return { sig, ...UNHASHABLE };
    ctx.drawImage(bmp, 0, 0, SAMPLE, SAMPLE);
    const data = ctx.getImageData(0, 0, SAMPLE, SAMPLE).data;
    const gray = toGray(data, SAMPLE);
    return {
      sig,
      hashable: true,
      dhash: dHash(gray, SAMPLE),
      color: avgColor(data, SAMPLE),
      layout: colorLayout(data, SAMPLE),
    };
  } catch {
    return { sig, ...UNHASHABLE };
  } finally {
    if (bmp && typeof bmp.close === "function") bmp.close();
  }
}

async function mapPool<T>(items: T[], n: number, fn: (item: T, idx: number) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    for (;;) {
      const idx = next++;
      if (idx >= items.length) return;
      await fn(items[idx], idx);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
}

// ── Edge signals ───────────────────────────────────────────────────────────--
function visualClose(a: Item, b: Item, threshold: number, colorGuard: boolean): boolean {
  if (!a.entry.hashable || !b.entry.hashable) return false;
  if (hamming(a.entry.dhash, b.entry.dhash) > threshold) return false;
  if (!colorGuard) return true;
  if (colorDistance(a.entry.color, b.entry.color) > COLOR_GUARD_MAX) return false;
  return layoutDistance(a.entry.layout, b.entry.layout) <= LAYOUT_GUARD_MAX;
}

function identical(a: Item, b: Item): boolean {
  return (
    hamming(a.entry.dhash, b.entry.dhash) <= IDENTICAL_BITS &&
    layoutDelta(a.entry.layout, b.entry.layout) <= IDENTICAL_LAYOUT_MAX
  );
}

function baseName(filename: string): string {
  const slash = Math.max(filename.lastIndexOf("/"), filename.lastIndexOf("\\"));
  const name = slash >= 0 ? filename.slice(slash + 1) : filename;
  const dot = name.lastIndexOf(".");
  return (dot >= 0 ? name.slice(0, dot) : name).toLowerCase();
}

/** EXIF "YYYY:MM:DD HH:MM:SS" as epoch ms, or null without one. Never
 *  dateCreated: without a capture time that is the import time, and a batch
 *  imported together would read as one burst. */
function captureMs(p: CatalogPhoto): number | null {
  const raw = p.exif?.dateTimeOriginal;
  if (typeof raw !== "string") return null;
  const m = raw.match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  const [, Y, Mo, D, H, Mi, S] = m;
  // Local time, as core's parseExifDate reads it.
  const t = new Date(+Y, +Mo - 1, +D, +H, +Mi, +S).getTime();
  return Number.isFinite(t) && t > 0 ? t : null;
}

/** The camera that took the photo, or null when its EXIF names none: photos
 *  with no camera would otherwise all share one. */
function cameraKey(p: CatalogPhoto): string | null {
  const make = p.exif?.cameraMake?.trim() ?? "";
  const model = p.exif?.cameraModel?.trim() ?? "";
  return make || model ? `${make}|${model}` : null;
}

// ── Scan ───────────────────────────────────────────────────────────────────--
export async function scan(): Promise<void> {
  const s = store!;
  if (s.getState().busy) return;

  const c = cfg();
  const threshold = thresholdOf(c);
  // A virtual copy shares its master's file and preview, so it always matches
  // as identical; and removing the master removes its copies too, so a copy
  // elected keeper would be removed along with the master.
  const photos = cat().photos.filter((p) => !p.copyOf);
  s.setState({ busy: true, status: "", progress: { done: 0, total: photos.length } });

  try {
    // 1 — fingerprint every photo (cache by id+content signature).
    const items: Item[] = new Array(photos.length);
    let done = 0;
    await mapPool(photos, DECODE_CONCURRENCY, async (photo, idx) => {
      const sig = sigOf(photo);
      let entry = cache.get(photo.id);
      if (!entry || entry.sig !== sig) {
        entry = await fingerprint(photo, sig);
        cache.set(photo.id, entry);
      }
      items[idx] = { photo, entry };
      done++;
      if (done % YIELD_EVERY === 0) {
        s.setState({ progress: { done, total: photos.length } });
        await new Promise((r) => setTimeout(r, 0));
      }
    });
    s.setState({ progress: { done: photos.length, total: photos.length } });

    const sameFolder = (a: Item, b: Item) => !c.sameFolderOnly || a.photo.folder === b.photo.folder;
    const uf = new UnionFind(items.length);
    const minDist: number[] = new Array(items.length).fill(64);
    // Members joined by a visual match, and those with a match to a version of
    // their picture rather than a copy: a set is identical only when every
    // visual match in it is a copy.
    const matched = new Set<number>();
    const versioned = new Set<number>();
    let edges = 0;
    const markVisual = (i: number, j: number) => {
      const d = hamming(items[i].entry.dhash, items[j].entry.dhash);
      if (d < minDist[i]) minDist[i] = d;
      if (d < minDist[j]) minDist[j] = d;
      matched.add(i);
      matched.add(j);
      if (!identical(items[i], items[j])) {
        versioned.add(i);
        versioned.add(j);
      }
    };

    // 2a — visual near-duplicates. Work only over the hashable subset so a
    // catalogue full of unreadable previews can't blow up the comparison count.
    const hashable: number[] = [];
    for (let i = 0; i < items.length; i++) if (items[i].entry.hashable) hashable.push(i);
    const hashableCount = hashable.length;

    if (hashableCount <= FULL_SWEEP_CAP) {
      // Exact all-pairs: correct for every threshold at typical session sizes.
      // Yield periodically so a few-thousand-photo sweep never freezes the UI.
      for (let a = 0; a < hashableCount; a++) {
        const i = hashable[a];
        for (let b = a + 1; b < hashableCount; b++) {
          const j = hashable[b];
          if (!sameFolder(items[i], items[j])) continue;
          if (visualClose(items[i], items[j], threshold, c.colorGuard)) {
            markVisual(i, j);
            uf.union(i, j);
            edges++;
          }
        }
        if ((a & 255) === 0 && a > 0) {
          s.setState({ status: say("Comparing {done}/{total}…", { done: a, total: hashableCount }) });
          await new Promise((r) => setTimeout(r, 0));
        }
      }
    } else {
      // LSH banding: scales to huge catalogues. The 8×8-bit split guarantees that
      // a distance ≤ 7 pair shares a band, but BUCKET_PAIR_CAP bounds work per
      // bucket, so a pair whose only shared band is an oversized bucket (and who
      // both land past the cap) can be missed — flagged via bucketCapHit.
      let bucketCapHit = false;
      const buckets = bandBuckets(items.map((it) => (it.entry.hashable ? it.entry.dhash : null)));
      for (const idxs of buckets.values()) {
        if (idxs.length > BUCKET_PAIR_CAP) bucketCapHit = true;
        const cap = Math.min(idxs.length, BUCKET_PAIR_CAP);
        for (let a = 0; a < cap; a++) {
          for (let b = a + 1; b < idxs.length; b++) {
            const i = idxs[a];
            const j = idxs[b];
            if (!sameFolder(items[i], items[j])) continue;
            // Record the match even when already unioned, so a version reached
            // only transitively still labels the group "similar".
            if (visualClose(items[i], items[j], threshold, c.colorGuard)) {
              markVisual(i, j);
              if (uf.find(i) !== uf.find(j)) {
                uf.union(i, j);
                edges++;
              }
            }
          }
        }
      }
      if (bucketCapHit || threshold > 7) {
        // eslint-disable-next-line no-console
        console.info(
          `[duplicate-detector] ${hashableCount} photos exceed the exact-sweep cap; ` +
            `used banding for visual matching, which may miss a few near-duplicate pairs ` +
            `in very large look-alike clusters.`,
        );
      }
    }

    // 2b — a RAW and its same-name siblings in a folder. A same-name set with
    // no RAW in it (a PNG and a JPEG) is no RAW+JPEG pair; it groups only if
    // the pictures match.
    const rawjpegEdge = new Set<number>(); // member indices touched by a rawjpeg edge
    if (c.pairRawJpeg) {
      const byName = new Map<string, number[]>();
      for (let i = 0; i < items.length; i++) {
        const key = `${items[i].photo.folder}\0${baseName(items[i].photo.filename)}`;
        const list = byName.get(key);
        if (list) list.push(i);
        else byName.set(key, [i]);
      }
      for (const idxs of byName.values()) {
        if (idxs.length < 2) continue;
        const raws = idxs.filter((i) => isRaw(items[i].photo));
        if (raws.length === 0 || raws.length === idxs.length) continue;
        for (let k = 1; k < idxs.length; k++) {
          uf.union(idxs[0], idxs[k]);
          edges++;
        }
        idxs.forEach((i) => rawjpegEdge.add(i));
      }
    }

    // 2c — burst frames: same camera, captures within N seconds of a run's
    // start. Anchored to the first frame of each run (not the previous frame),
    // so a long continuous shooting session can't transitively chain into one
    // giant group — each burst spans at most the window. Only photos whose
    // EXIF names the camera and the capture time can be burst frames.
    const burstEdge = new Set<number>();
    if (c.groupBursts) {
      const win = Math.max(0, c.burstSeconds) * 1000;
      const order: { i: number; cam: string; t: number }[] = [];
      items.forEach((it, i) => {
        const cam = cameraKey(it.photo);
        const t = captureMs(it.photo);
        if (cam !== null && t !== null) order.push({ i, cam, t });
      });
      order.sort((a, b) => (a.cam < b.cam ? -1 : a.cam > b.cam ? 1 : a.t - b.t));
      let anchor: { i: number; cam: string; t: number } | null = null;
      for (const cur of order) {
        if (
          !anchor ||
          anchor.cam !== cur.cam ||
          cur.t - anchor.t > win ||
          !sameFolder(items[anchor.i], items[cur.i])
        ) {
          anchor = cur; // start a new run
          continue;
        }
        uf.union(anchor.i, cur.i);
        burstEdge.add(anchor.i);
        burstEdge.add(cur.i);
        edges++;
      }
    }

    // 3 — components → groups (size ≥ 2 only).
    const components = uf.components().filter((g) => g.length >= 2);

    const groups: DupGroup[] = components.map((comp) => {
      const lites: PhotoLite[] = comp.map((i) => toLite(items[i].photo));
      const keeperId = pickKeeper(lites, c.keeperRule, c.preferRaw);
      const memberIds = comp
        .map((i) => items[i].photo)
        .sort((a, b) =>
          a.id === keeperId ? -1 : b.id === keeperId ? 1 : a.filename.localeCompare(b.filename),
        )
        .map((p) => p.id);

      const bytes = comp
        .filter((i) => items[i].photo.id !== keeperId)
        .reduce((sum, i) => sum + (items[i].photo.fileSize || 0), 0);

      let groupMin = 64;
      for (const i of comp) if (minDist[i] < groupMin) groupMin = minDist[i];

      const kinds: GroupKind[] = [];
      if (comp.some((i) => rawjpegEdge.has(i))) kinds.push("rawjpeg");
      if (comp.some((i) => matched.has(i))) kinds.push(comp.some((i) => versioned.has(i)) ? "similar" : "identical");
      if (comp.some((i) => burstEdge.has(i))) kinds.push("burst");
      if (kinds.length === 0) kinds.push("similar");

      return {
        key: comp.map((i) => items[i].photo.id).sort().join("|").slice(0, 120),
        memberIds,
        keeperId,
        kinds,
        bytes,
        minDistance: groupMin,
      };
    });

    groups.sort((a, b) => b.bytes - a.bytes || b.memberIds.length - a.memberIds.length);

    refreshDerived(groups);

    const totalDuplicates = nonKeeperIds.length;
    const reclaimableBytes = groups.reduce((sum, g) => sum + g.bytes, 0);
    const sig = configSig(c);

    s.setState({
      groups,
      totalDuplicates,
      reclaimableBytes,
      scannedAt: Date.now(),
      configSig: sig,
      status: summaryLine(groups.length, totalDuplicates, reclaimableBytes, hashableCount, photos.length),
    });
    applyGridFilter();
    refreshSort();
  } catch (e) {
    s.setState({ status: say("Scan failed: {error}", { error: errMsg(e) }) });
  } finally {
    s.setState({ busy: false, progress: null });
  }
}

function summaryLine(groups: number, dups: number, bytes: number, hashable: number, total: number): string {
  if (groups === 0) {
    const skipped = total - hashable;
    return skipped > 0
      ? say("No duplicates found. ({count} had no readable preview)", { count: skipped })
      : say("No duplicates found.");
  }
  return [
    say("{count} groups", { count: groups }),
    say("{count} duplicates", { count: dups }),
    say("{size} reclaimable", { size: formatBytes(bytes) }),
  ].join(" · ");
}

function toLite(p: CatalogPhoto): PhotoLite {
  return {
    id: p.id,
    filename: p.filename,
    mimeType: p.mimeType,
    width: p.width,
    height: p.height,
    fileSize: p.fileSize,
    rating: p.rating,
    flag: p.flag,
    captured: captureMs(p),
    dateImported: p.dateImported,
  };
}

// ── Derived membership (grid filter + sort) ──────────────────────────────────
function refreshDerived(groups: DupGroup[]): void {
  dupIds = new Set();
  nonKeeperIds = [];
  sortRank.clear();
  groups.forEach((g, gi) => {
    g.memberIds.forEach((id, wi) => {
      dupIds.add(id);
      sortRank.set(id, [gi, id === g.keeperId ? -1 : wi]);
      if (id !== g.keeperId) nonKeeperIds.push(id);
    });
  });
}

function applyGridFilter(): void {
  const show = store!.getState().showOnlyDuplicates;
  const ids = dupIds;
  _api!.registerGridFilter({
    id: GRID_FILTER_ID,
    // Fail open when there's nothing to show, so a scan that finds zero
    // duplicates (with the toggle still on) never hides the whole grid.
    test: (p) => (show && ids.size > 0 ? ids.has(p.id) : true),
    onClear: () => {
      store!.setState({ showOnlyDuplicates: false });
      applyGridFilter();
    },
  });
}

export function registerSort(): void {
  _api!.registerLibrarySort({
    id: SORT_ID,
    label: "Duplicate group",
    compare: (a, b) => {
      const ra = sortRank.get(a.id);
      const rb = sortRank.get(b.id);
      if (!ra && !rb) return 0;
      if (!ra) return 1; // non-duplicates sort after grouped ones
      if (!rb) return -1;
      if (ra[0] !== rb[0]) return ra[0] - rb[0];
      return ra[1] - rb[1];
    },
  });
}

function refreshSort(): void {
  // Re-register so the grid re-derives against the latest grouping.
  registerSort();
}

/** The comparator runs sets first, each keeper first, in ascending order, and
 *  the Library keeps its direction across a change of sort; descending, the
 *  order would open on the photos with no duplicates. So choosing this sort
 *  turns it ascending once, and leaving it gives the direction back, unless
 *  the user picked a direction while in it. */
export function watchSortDirection(): () => void {
  let turnedFrom: UIState["sortDirection"] | null = null;
  return _api!.stores.useUIStore.subscribe((s: UIState, prev: UIState) => {
    const inside = s.sortField === SORT_ID;
    const wasInside = prev.sortField === SORT_ID;
    if (inside && !wasInside) {
      turnedFrom = null;
      if (s.sortDirection === "desc") {
        s.setSort(SORT_ID, "asc");
        turnedFrom = "desc";
      }
    } else if (inside && s.sortDirection !== prev.sortDirection) {
      turnedFrom = null;
    } else if (!inside && wasInside) {
      const back = turnedFrom;
      turnedFrom = null;
      if (back && s.sortDirection !== back) s.setSort(s.sortField, back);
    }
  });
}

// ── Actions (panel → catalogue) ────────────────────────────────────────────────
export function toggleShowOnlyDuplicates(): void {
  const next = !store!.getState().showOnlyDuplicates;
  store!.setState({ showOnlyDuplicates: next });
  applyGridFilter();
}

export function setKeeper(groupKey: string, photoId: string): void {
  const photos = cat().photos;
  const sizeOf = (id: string) => photos.find((p) => p.id === id)?.fileSize ?? 0;
  const groups = store!.getState().groups.map((g) => {
    if (g.key !== groupKey || g.keeperId === photoId || !g.memberIds.includes(photoId)) return g;
    const bytes = g.memberIds.filter((id) => id !== photoId).reduce((s, id) => s + sizeOf(id), 0);
    return { ...g, keeperId: photoId, bytes };
  });
  refreshDerived(groups);
  store!.setState({
    groups,
    totalDuplicates: nonKeeperIds.length,
    reclaimableBytes: groups.reduce((s, g) => s + g.bytes, 0),
  });
  applyGridFilter();
  refreshSort();
}

export async function flagNonKeepers(groupKey?: string): Promise<void> {
  // Never overwrite an explicit user "pick" — it's a deliberate keep vote.
  const flags = photoFlags();
  const ids = idsToActOn(groupKey).filter((id) => flags.get(id) !== "pick");
  if (!ids.length) return;
  const turned = ids.filter((id) => flags.get(id) === "none");
  await cat().applyFlag(ids, "reject");
  for (const id of turned) panelRejects.add(id);
  store!.setState({
    status: say("Flagged {count} duplicates as reject.", { count: ids.length }),
    canUndoFlags: panelRejects.size > 0,
  });
}

/** A reject Flag extras set stops being its to put back once the photo's flag
 *  changes, even if the user rejects it again by hand later. */
export function watchUserFlags(): () => void {
  return _api!.stores.useCatalogStore.subscribe((s: CatalogState, prev: CatalogState) => {
    if (panelRejects.size === 0 || s.photos === prev.photos) return;
    for (const p of s.photos) if (p.flag !== "reject") panelRejects.delete(p.id);
    if (panelRejects.size === 0) store?.setState({ canUndoFlags: false });
  });
}

/** Puts back the rejects Flag extras set (in one set, or in all), leaving any
 *  reject the user set and any photo flagged again since. */
export async function clearFlags(groupKey?: string): Promise<void> {
  const flags = photoFlags();
  const scope = groupKey ? groupMembers(groupKey) : null;
  const ids: string[] = [];
  for (const id of [...panelRejects]) {
    if (scope && !scope.has(id)) continue;
    panelRejects.delete(id);
    if (flags.get(id) === "reject") ids.push(id);
  }
  if (ids.length) await cat().applyFlag(ids, "none");
  store!.setState({
    canUndoFlags: panelRejects.size > 0,
    ...(ids.length ? { status: say("Cleared reject flags on {count} photos.", { count: ids.length }) } : {}),
  });
}

function groupMembers(groupKey: string): Set<string> {
  return new Set(store!.getState().groups.find((g) => g.key === groupKey)?.memberIds ?? []);
}

export function selectNonKeepers(groupKey?: string): void {
  const ids = idsToActOn(groupKey);
  if (!ids.length) return;
  cat().selectAll(ids);
  const first = ids[0];
  cat().setActivePhoto(first);
  store!.setState({ status: say("Selected {count} non-keepers in the grid.", { count: ids.length }) });
}

export function openInDevelop(photoId: string): void {
  cat().select(photoId);
  _api!.navigation.goTo("develop");
}

// ── helpers ─────────────────────────────────────────────────────────────────
// The non-keepers of a group, reconciled against the live catalogue: members the
// user deleted elsewhere are dropped, and if the keeper itself was removed we
// re-elect the first survivor — so a bulk flag/remove can never act on a set
// that no longer has a protected keeper.
function liveNonKeepers(g: DupGroup, present: ReadonlySet<string>): string[] {
  const live = g.memberIds.filter((id) => present.has(id));
  if (live.length < 2) return [];
  const keeper = present.has(g.keeperId) ? g.keeperId : live[0];
  return live.filter((id) => id !== keeper);
}

function idsToActOn(groupKey?: string): string[] {
  const groups = store!.getState().groups;
  const scope = groupKey ? groups.filter((x) => x.key === groupKey) : groups;
  const present = new Set(cat().photos.map((p) => p.id));
  const out: string[] = [];
  for (const g of scope) out.push(...liveNonKeepers(g, present));
  return out;
}

function photoFlags(): Map<string, string> {
  return new Map(cat().photos.map((p) => [p.id, p.flag] as const));
}

export function clearCache(): void {
  cache.clear();
}

/** A status line in the interface's language as it is set; it stays in that
 *  language until the next one. */
function say(key: string, values?: Readonly<Record<string, string | number>>): string {
  return _api!.i18n.t(key, values);
}

function errMsg(e: unknown): string {
  return e && typeof e === "object" && "message" in e ? String((e as { message: unknown }).message) : String(e);
}

export function formatBytes(n: number): string {
  if (!n) return "0\u00a0B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const v = n / Math.pow(1024, i);
  // A no-break space, so a narrow panel never wraps a size from its unit.
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)}\u00a0${units[i]}`;
}

export { isRaw };
