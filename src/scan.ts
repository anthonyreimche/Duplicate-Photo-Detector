// The scan engine and its state store.
//
// Pipeline: read the catalogue → fingerprint each photo's thumbnail (cached) →
// build a duplicate graph from three independent signals → union-find into sets
// → pick a keeper per set → summarize. Everything the panel shows or acts on is
// derived here. No file is ever deleted: the strongest action is flagging the
// non-keepers "reject" (fully reversible) or removing them from the catalogue
// (which never touches the files on disk).

import { avgColor, colorDistance, dHash, hamming, toGray, type Hash } from "./hash.ts";
import { UnionFind, bandBuckets } from "./cluster.ts";
import { pickKeeper, isRaw, type KeeperRule, type PhotoLite } from "./keeper.ts";
import type { CatalogPhoto, CatalogStoreState, SafelightAPI, StoreApi } from "./safelight";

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

// ── Types ──────────────────────────────────────────────────────────────────--
export type GroupKind = "identical" | "similar" | "burst" | "rawjpeg";

export interface DupGroup {
  /** Stable-ish key derived from the sorted member ids. */
  key: string;
  memberIds: string[]; // keeper first, then by filename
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
}

interface HashEntry {
  sig: string; // invalidates the cache if the file (or its preview) changed
  hashable: boolean;
  dhash: Hash;
  color: [number, number, number];
}

interface Item {
  photo: CatalogPhoto;
  entry: HashEntry;
}

// ── Module state ───────────────────────────────────────────────────────────--
let _api: SafelightAPI | null = null;
let store: StoreApi<ScanState> | null = null;
const cache = new Map<string, HashEntry>(); // photo.id → fingerprint (session-lived)

// Membership + ordering derived from the last scan; read by the grid filter and
// the "Duplicate group" library sort (both registered once, refreshed per scan).
let dupIds = new Set<string>();
let nonKeeperIds: string[] = [];
const sortRank = new Map<string, [number, number]>(); // id → [groupIndex, withinIndex]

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
export function initScan(api: SafelightAPI): StoreApi<ScanState> {
  _api = api;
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
  }));
  return store;
}

export function scanStore(): StoreApi<ScanState> {
  if (!store) throw new Error("[duplicate-detector] store used before activate()");
  return store;
}

function cat(): CatalogStoreState {
  return _api!.stores.useCatalogStore.getState();
}

/** Re-read whether the live settings differ from the last scan (panel nudge). */
export function configChangedSinceScan(): boolean {
  const s = store!.getState();
  return s.scannedAt !== null && s.configSig !== configSig(cfg());
}

// ── Fingerprinting ─────────────────────────────────────────────────────────--
function sigOf(p: CatalogPhoto): string {
  // Includes the preview's object URL: core mints a fresh URL whenever it
  // rebuilds a photo's thumbnail (replaceThumbnail / rotatePhotos), so a
  // cross-window edit invalidates the cached fingerprint instead of reusing a
  // hash computed from the superseded preview.
  return `${p.fileSize}:${p.width}x${p.height}:${p.mimeType}:${p.thumbnailUrl ?? ""}`;
}

const UNHASHABLE: Omit<HashEntry, "sig"> = {
  hashable: false,
  dhash: 0n,
  color: [0, 0, 0],
};

async function blobOf(p: CatalogPhoto): Promise<Blob | null> {
  if (p.thumbnailBlob) return p.thumbnailBlob;
  if (p.thumbnailUrl) {
    try {
      const res = await fetch(p.thumbnailUrl);
      if (res.ok) return await res.blob();
    } catch {
      /* fall through to unhashable */
    }
  }
  return null;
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
  if (colorGuard && colorDistance(a.entry.color, b.entry.color) > COLOR_GUARD_MAX) return false;
  return true;
}

function baseName(filename: string): string {
  const slash = Math.max(filename.lastIndexOf("/"), filename.lastIndexOf("\\"));
  const name = slash >= 0 ? filename.slice(slash + 1) : filename;
  const dot = name.lastIndexOf(".");
  return (dot >= 0 ? name.slice(0, dot) : name).toLowerCase();
}

/** Parse EXIF "YYYY:MM:DD HH:MM:SS" to epoch ms, else fall back to dateCreated. */
function captureMs(p: CatalogPhoto): number {
  const raw = p.exif?.dateTimeOriginal;
  if (typeof raw === "string") {
    const m = raw.match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
    if (m) {
      const [, Y, Mo, D, H, Mi, S] = m;
      // Local-time basis to match core's parseExifDate (and the dateCreated
      // fallback), so EXIF and no-EXIF frames are diffed on the same clock.
      const t = new Date(+Y, +Mo - 1, +D, +H, +Mi, +S).getTime();
      if (Number.isFinite(t)) return t;
    }
  }
  return p.dateCreated || 0;
}

function cameraKey(p: CatalogPhoto): string {
  return `${p.exif?.cameraMake ?? ""}|${p.exif?.cameraModel ?? ""}`;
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
    let edges = 0;
    const markDist = (i: number, j: number, d: number) => {
      if (d < minDist[i]) minDist[i] = d;
      if (d < minDist[j]) minDist[j] = d;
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
            markDist(i, j, hamming(items[i].entry.dhash, items[j].entry.dhash));
            uf.union(i, j);
            edges++;
          }
        }
        if ((a & 255) === 0 && a > 0) {
          s.setState({ status: `Comparing ${a}/${hashableCount}…` });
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
            // Record the distance even when already unioned, so a transitively
            // grouped identical pair still labels the group "identical".
            if (visualClose(items[i], items[j], threshold, c.colorGuard)) {
              markDist(i, j, hamming(items[i].entry.dhash, items[j].entry.dhash));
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

    // 2b — RAW+JPEG (and any same-basename) siblings in a folder.
    const rawjpegEdge = new Set<number>(); // member indices touched by a rawjpeg edge
    if (c.pairRawJpeg) {
      const byName = new Map<string, number[]>();
      for (let i = 0; i < items.length; i++) {
        const key = `${items[i].photo.folder} ${baseName(items[i].photo.filename)}`;
        const list = byName.get(key);
        if (list) list.push(i);
        else byName.set(key, [i]);
      }
      for (const idxs of byName.values()) {
        if (idxs.length < 2) continue;
        // Only a real pairing if the extensions actually differ.
        const exts = new Set(idxs.map((i) => items[i].photo.mimeType + extLower(items[i].photo.filename)));
        if (exts.size < 2) continue;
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
    // giant group — each burst spans at most the window.
    const burstEdge = new Set<number>();
    if (c.groupBursts) {
      const win = Math.max(0, c.burstSeconds) * 1000;
      const order = items
        .map((it, i) => ({ i, cam: cameraKey(it.photo), t: captureMs(it.photo) }))
        .filter((x) => x.t > 0)
        .sort((a, b) => (a.cam < b.cam ? -1 : a.cam > b.cam ? 1 : a.t - b.t));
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
      if (groupMin === 0) kinds.push("identical");
      else if (groupMin <= threshold) kinds.push("similar");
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

    // Biggest savings first.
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
    s.setState({ status: "Scan failed: " + errMsg(e) });
  } finally {
    s.setState({ busy: false, progress: null });
  }
}

function summaryLine(groups: number, dups: number, bytes: number, hashable: number, total: number): string {
  if (groups === 0) {
    const skipped = total - hashable;
    const tail = skipped > 0 ? ` (${skipped} had no readable preview)` : "";
    return "No duplicates found." + tail;
  }
  return `${groups} group${groups === 1 ? "" : "s"} · ${dups} duplicate${dups === 1 ? "" : "s"} · ${formatBytes(bytes)} reclaimable`;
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
    dateCreated: p.dateCreated,
    dateImported: p.dateImported,
  };
}

function extLower(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
}

// ── Derived membership (grid filter + sort) ──────────────────────────────────
function refreshDerived(groups: DupGroup[]): void {
  dupIds = new Set();
  nonKeeperIds = [];
  sortRank.clear();
  groups.forEach((g, gi) => {
    g.memberIds.forEach((id, wi) => {
      dupIds.add(id);
      sortRank.set(id, [gi, wi]);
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

// ── Actions (panel → catalogue) ────────────────────────────────────────────────
export function toggleShowOnlyDuplicates(): void {
  const next = !store!.getState().showOnlyDuplicates;
  store!.setState({ showOnlyDuplicates: next });
  applyGridFilter();
}

export function setKeeper(groupKey: string, photoId: string): void {
  const photos = cat().photos;
  const nameOf = (id: string) => photos.find((p) => p.id === id)?.filename ?? id;
  const sizeOf = (id: string) => photos.find((p) => p.id === id)?.fileSize ?? 0;
  const groups = store!.getState().groups.map((g) => {
    if (g.key !== groupKey || g.keeperId === photoId || !g.memberIds.includes(photoId)) return g;
    const bytes = g.memberIds.filter((id) => id !== photoId).reduce((s, id) => s + sizeOf(id), 0);
    const memberIds = [...g.memberIds].sort((a, b) =>
      a === photoId ? -1 : b === photoId ? 1 : nameOf(a).localeCompare(nameOf(b)),
    );
    return { ...g, keeperId: photoId, memberIds, bytes };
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
  await cat().applyFlag(ids, "reject");
  store!.setState({
    status: `Flagged ${ids.length} duplicate${ids.length === 1 ? "" : "s"} as reject. Use the Library's reject filter to review, then delete when ready.`,
  });
}

export async function clearFlags(groupKey?: string): Promise<void> {
  const flags = photoFlags();
  const ids = idsToActOn(groupKey).filter((id) => flags.get(id) === "reject");
  if (!ids.length) return;
  await cat().applyFlag(ids, "none");
  store!.setState({ status: `Cleared reject flags on ${ids.length} photo${ids.length === 1 ? "" : "s"}.` });
}

export function selectNonKeepers(groupKey?: string): void {
  const ids = idsToActOn(groupKey);
  if (!ids.length) return;
  cat().selectAll(ids);
  const first = ids[0];
  cat().setActivePhoto(first);
  store!.setState({ status: `Selected ${ids.length} non-keeper${ids.length === 1 ? "" : "s"} in the grid.` });
}

const COPY_NAMES_SHOWN = 5;

function copiesLabel(n: number): string {
  return `${n} virtual cop${n === 1 ? "y" : "ies"}`;
}

export async function removeNonKeepersFromCatalog(groupKey?: string): Promise<void> {
  const confirm = _api!.ui?.confirmDialog;
  let ids = idsToActOn(groupKey);
  if (!ids.length || !confirm) return;

  // Core removes a master's virtual copies with it, and scans never group copies,
  // so the copies a removal would take are only visible here.
  const photos = cat().photos;
  const copyCount = new Map<string, number>();
  for (const p of photos) if (p.copyOf) copyCount.set(p.copyOf, (copyCount.get(p.copyOf) ?? 0) + 1);
  const withCopies = ids.filter((id) => copyCount.has(id));
  if (withCopies.length > 0) {
    const nameOf = new Map(photos.map((p) => [p.id, p.filename] as const));
    const lines = withCopies
      .slice(0, COPY_NAMES_SHOWN)
      .map((id) => `${nameOf.get(id) ?? id} — ${copiesLabel(copyCount.get(id) ?? 0)}`);
    if (withCopies.length > COPY_NAMES_SHOWN) lines.push(`and ${withCopies.length - COPY_NAMES_SHOWN} more`);
    const include = await confirm({
      title: "Some duplicates have virtual copies",
      message: `Removing a photo also removes its virtual copies and their edits.\n\n${lines.join("\n")}`,
      confirmLabel: "Remove with copies",
      cancelLabel: "Skip these",
      variant: "danger",
    });
    if (!include) {
      const skip = new Set(withCopies);
      ids = ids.filter((id) => !skip.has(id));
      if (!ids.length) {
        store!.setState({ status: "Nothing removed: every duplicate left has virtual copies." });
        return;
      }
    }
  }

  const copies = ids.reduce((n, id) => n + (copyCount.get(id) ?? 0), 0);
  const what = `${ids.length} duplicate${ids.length === 1 ? "" : "s"}${copies ? ` and ${copiesLabel(copies)}` : ""}`;
  const ok = await confirm({
    title: "Remove duplicates",
    message: `Remove ${what} from the catalogue?\n\nThis only removes them from SafeLight — the files stay on disk.`,
    confirmLabel: "Remove",
    variant: "danger",
  });
  if (!ok) return;
  await cat().removePhotos(ids);
  // Drop removed photos from the current groups.
  const removed = new Set(ids);
  const remaining = store!.getState().groups
    .map((g) => ({ ...g, memberIds: g.memberIds.filter((id) => !removed.has(id)) }))
    .filter((g) => g.memberIds.length >= 2);
  refreshDerived(remaining);
  store!.setState({
    groups: remaining,
    totalDuplicates: nonKeeperIds.length,
    reclaimableBytes: remaining.reduce((s, g) => s + g.bytes, 0),
    status: `Removed ${what} from the catalogue.`,
  });
  applyGridFilter();
  refreshSort();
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

function errMsg(e: unknown): string {
  return e && typeof e === "object" && "message" in e ? String((e as { message: unknown }).message) : String(e);
}

export function formatBytes(n: number): string {
  if (!n) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const v = n / Math.pow(1024, i);
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export { isRaw };
