// src/hash.ts
function toGray(rgba, n) {
  const out = new Array(n * n);
  for (let i = 0, j = 0; i < n * n; i++, j += 4) {
    out[i] = 0.2126 * rgba[j] + 0.7152 * rgba[j + 1] + 0.0722 * rgba[j + 2];
  }
  return out;
}
function boxResize(src, srcN, dw, dh) {
  const out = new Array(dw * dh).fill(0);
  for (let y = 0; y < dh; y++) {
    const sy0 = Math.floor(y * srcN / dh);
    const sy1 = Math.max(sy0 + 1, Math.floor((y + 1) * srcN / dh));
    for (let x = 0; x < dw; x++) {
      const sx0 = Math.floor(x * srcN / dw);
      const sx1 = Math.max(sx0 + 1, Math.floor((x + 1) * srcN / dw));
      let sum = 0;
      let cnt = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        for (let sx = sx0; sx < sx1; sx++) {
          sum += src[sy * srcN + sx];
          cnt++;
        }
      }
      out[y * dw + x] = cnt ? sum / cnt : 0;
    }
  }
  return out;
}
function dHash(gray, srcN) {
  const s = boxResize(gray, srcN, 9, 8);
  let h2 = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      h2 = h2 << 1n | (s[y * 9 + x] < s[y * 9 + x + 1] ? 1n : 0n);
    }
  }
  return h2;
}
function avgColor(rgba, n) {
  const px = n * n;
  let r = 0;
  let g = 0;
  let b = 0;
  for (let j = 0; j < px * 4; j += 4) {
    r += rgba[j];
    g += rgba[j + 1];
    b += rgba[j + 2];
  }
  return [r / px, g / px, b / px];
}
function popcount(x) {
  let c = 0;
  let v = x;
  while (v > 0n) {
    v &= v - 1n;
    c++;
  }
  return c;
}
function hamming(a, b) {
  return popcount(a ^ b);
}
function colorDistance(a, b) {
  return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
}
var LAYOUT_CELLS = 4;
function colorLayout(rgba, n) {
  const out = new Array(LAYOUT_CELLS * LAYOUT_CELLS * 3).fill(0);
  const count = new Array(LAYOUT_CELLS * LAYOUT_CELLS).fill(0);
  for (let y = 0; y < n; y++) {
    const cy = Math.floor(y * LAYOUT_CELLS / n);
    for (let x = 0; x < n; x++) {
      const cell = cy * LAYOUT_CELLS + Math.floor(x * LAYOUT_CELLS / n);
      const j = (y * n + x) * 4;
      out[cell * 3] += rgba[j];
      out[cell * 3 + 1] += rgba[j + 1];
      out[cell * 3 + 2] += rgba[j + 2];
      count[cell]++;
    }
  }
  return out.map((v, i) => v / (count[Math.floor(i / 3)] || 1));
}
function layoutDistance(a, b) {
  if (a.length === 0 || a.length !== b.length) return 0;
  const cells = a.length / 3;
  const shift = [0, 0, 0];
  for (let i = 0; i < a.length; i++) shift[i % 3] += (a[i] - b[i]) / cells;
  let worst = 0;
  for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i] - shift[i % 3]));
  return worst;
}
function layoutDelta(a, b) {
  if (a.length === 0 || a.length !== b.length) return Infinity;
  let worst = 0;
  for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]));
  return worst;
}

// src/cluster.ts
var UnionFind = class {
  parent;
  rank;
  constructor(n) {
    this.parent = new Array(n);
    this.rank = new Array(n).fill(0);
    for (let i = 0; i < n; i++) this.parent[i] = i;
  }
  find(i) {
    let x = i;
    while (this.parent[x] !== x) {
      this.parent[x] = this.parent[this.parent[x]];
      x = this.parent[x];
    }
    return x;
  }
  union(a, b) {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return;
    if (this.rank[ra] < this.rank[rb]) {
      this.parent[ra] = rb;
    } else if (this.rank[ra] > this.rank[rb]) {
      this.parent[rb] = ra;
    } else {
      this.parent[rb] = ra;
      this.rank[ra]++;
    }
  }
  /** Connected components as root → member-index list (insertion order preserved). */
  components() {
    const map = /* @__PURE__ */ new Map();
    for (let i = 0; i < this.parent.length; i++) {
      const r = this.find(i);
      const list = map.get(r);
      if (list) list.push(i);
      else map.set(r, [i]);
    }
    return [...map.values()];
  }
};
var BAND_COUNT = 8;
var BAND_BITS = 8;
var BAND_MASK = (1n << BigInt(BAND_BITS)) - 1n;
function bandKeys(h2) {
  const keys = new Array(BAND_COUNT);
  for (let i = 0; i < BAND_COUNT; i++) {
    const band = h2 >> BigInt(i * BAND_BITS) & BAND_MASK;
    keys[i] = i + ":" + band.toString(36);
  }
  return keys;
}
function bandBuckets(hashes) {
  const buckets = /* @__PURE__ */ new Map();
  for (let i = 0; i < hashes.length; i++) {
    const h2 = hashes[i];
    if (h2 === null) continue;
    for (const key of bandKeys(h2)) {
      const list = buckets.get(key);
      if (list) list.push(i);
      else buckets.set(key, [i]);
    }
  }
  return buckets;
}

// src/keeper.ts
var RAW_EXTS = /* @__PURE__ */ new Set([
  "nef",
  "nrw",
  "cr2",
  "cr3",
  "crw",
  "arw",
  "sr2",
  "srf",
  "raf",
  "rw2",
  "raw",
  "orf",
  "pef",
  "ptx",
  "srw",
  "dng",
  "dcr",
  "kdc",
  "mrw",
  "3fr",
  "fff",
  "mef",
  "mos",
  "erf",
  "rwl",
  "iiq",
  "x3f",
  "gpr",
  "cap",
  "nksc"
]);
function extOf(name) {
  const i = name.lastIndexOf(".");
  return i >= 0 ? name.slice(i + 1).toLowerCase() : "";
}
function isRaw(p) {
  if (RAW_EXTS.has(extOf(p.filename))) return true;
  const m = (p.mimeType || "").toLowerCase();
  return m.includes("x-") && (m.includes("raw") || m.includes("dng") || m.includes("nef") || m.includes("cr2"));
}
function pixels(p) {
  return (p.width || 0) * (p.height || 0);
}
function qualityCascade(a, b, preferRaw) {
  if (preferRaw) {
    const ai = isRaw(a) ? 0 : 1;
    const bi = isRaw(b) ? 0 : 1;
    if (ai !== bi) return ai - bi;
  }
  if (b.rating !== a.rating) return b.rating - a.rating;
  if (pixels(b) !== pixels(a)) return pixels(b) - pixels(a);
  if (b.fileSize !== a.fileSize) return b.fileSize - a.fileSize;
  if (a.dateImported !== b.dateImported) return a.dateImported - b.dateImported;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
function byCapture(a, b, newestFirst) {
  if (a.captured === null || b.captured === null) {
    return (a.captured === null ? 1 : 0) - (b.captured === null ? 1 : 0);
  }
  return newestFirst ? b.captured - a.captured : a.captured - b.captured;
}
function ruleScore(a, b, rule) {
  switch (rule) {
    case "rating":
      return b.rating - a.rating;
    case "largest":
      return b.fileSize - a.fileSize;
    case "newest":
      return byCapture(a, b, true);
    case "oldest":
      return byCapture(a, b, false);
    case "best":
    default:
      return b.rating - a.rating;
  }
}
function rankKeepers(group, rule, preferRaw) {
  return [...group].sort((a, b) => {
    const ar = a.flag === "reject" ? 1 : 0;
    const br = b.flag === "reject" ? 1 : 0;
    if (ar !== br) return ar - br;
    const ap = a.flag === "pick" ? 0 : 1;
    const bp = b.flag === "pick" ? 0 : 1;
    if (ap !== bp) return ap - bp;
    const byRule = ruleScore(a, b, rule);
    if (byRule !== 0) return byRule;
    return qualityCascade(a, b, preferRaw);
  });
}
function pickKeeper(group, rule, preferRaw) {
  return rankKeepers(group, rule, preferRaw)[0].id;
}

// src/scan.ts
var SAMPLE = 32;
var FULL_SWEEP_CAP = 4e3;
var BUCKET_PAIR_CAP = 200;
var DECODE_CONCURRENCY = 6;
var YIELD_EVERY = 24;
var SENSITIVITY_BITS = {
  exact: 4,
  strict: 8,
  balanced: 12,
  loose: 18
};
var COLOR_GUARD_MAX = 48;
var LAYOUT_GUARD_MAX = 64;
var IDENTICAL_BITS = SENSITIVITY_BITS.exact;
var IDENTICAL_LAYOUT_MAX = 4;
var _api = null;
var store = null;
var cache = /* @__PURE__ */ new Map();
var dupIds = /* @__PURE__ */ new Set();
var nonKeeperIds = [];
var sortRank = /* @__PURE__ */ new Map();
var panelRejects = /* @__PURE__ */ new Set();
var GRID_FILTER_ID = "com.safelight.duplicate-detector.filter";
var SORT_ID = "com.safelight.duplicate-detector.sort";
function cfg() {
  const g = _api.settings;
  return {
    sensitivity: g.get("sensitivity", "balanced"),
    thresholdOverride: g.get("thresholdOverride", 0),
    pairRawJpeg: g.get("pairRawJpeg", true),
    groupBursts: g.get("groupBursts", false),
    burstSeconds: g.get("burstSeconds", 2),
    sameFolderOnly: g.get("sameFolderOnly", false),
    colorGuard: g.get("colorGuard", true),
    keeperRule: g.get("keeperRule", "best"),
    preferRaw: g.get("preferRaw", true)
  };
}
function thresholdOf(c) {
  if (c.thresholdOverride && c.thresholdOverride > 0) return Math.min(64, c.thresholdOverride);
  return SENSITIVITY_BITS[c.sensitivity] ?? SENSITIVITY_BITS.balanced;
}
function configSig(c) {
  return [
    thresholdOf(c),
    c.pairRawJpeg ? 1 : 0,
    c.groupBursts ? `b${c.burstSeconds}` : 0,
    c.sameFolderOnly ? 1 : 0,
    c.colorGuard ? 1 : 0,
    c.keeperRule,
    c.preferRaw ? 1 : 0
  ].join("|");
}
function initScan(api2) {
  _api = api2;
  panelRejects.clear();
  store = api2.stores.create(() => ({
    busy: false,
    progress: null,
    status: "",
    scannedAt: null,
    groups: [],
    totalDuplicates: 0,
    reclaimableBytes: 0,
    showOnlyDuplicates: false,
    configSig: "",
    canUndoFlags: false
  }));
  return store;
}
function scanStore() {
  if (!store) throw new Error("[duplicate-detector] store used before activate()");
  return store;
}
function cat() {
  return _api.stores.useCatalogStore.getState();
}
function configChangedSinceScan() {
  const s = store.getState();
  return s.scannedAt !== null && s.configSig !== configSig(cfg());
}
function contentsSig(p) {
  const catalog = _api.catalog;
  const contents = catalog.contentsRevision?.(p);
  if (contents === void 0) return "";
  return p.fileModified === void 0 ? `:${contents}:unread` : `:${contents}`;
}
function sigOf(p) {
  return `${p.fileSize}:${p.width}x${p.height}:${p.mimeType}:${p.previewRotation ?? p.rotation}:${p.previewEdit ?? ""}${contentsSig(p)}`;
}
var UNHASHABLE = {
  hashable: false,
  dhash: 0n,
  color: [0, 0, 0],
  layout: []
};
async function blobOf(p) {
  try {
    return await _api.catalog.readPreview(p.id);
  } catch {
    return null;
  }
}
async function fingerprint(p, sig) {
  if (p.decodeError) return { sig, ...UNHASHABLE };
  if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas !== "function") {
    return { sig, ...UNHASHABLE };
  }
  const blob = await blobOf(p);
  if (!blob) return { sig, ...UNHASHABLE };
  let bmp = null;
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
      layout: colorLayout(data, SAMPLE)
    };
  } catch {
    return { sig, ...UNHASHABLE };
  } finally {
    if (bmp && typeof bmp.close === "function") bmp.close();
  }
}
async function mapPool(items, n, fn) {
  let next = 0;
  const worker = async () => {
    for (; ; ) {
      const idx = next++;
      if (idx >= items.length) return;
      await fn(items[idx], idx);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
}
function visualClose(a, b, threshold, colorGuard) {
  if (!a.entry.hashable || !b.entry.hashable) return false;
  if (hamming(a.entry.dhash, b.entry.dhash) > threshold) return false;
  if (!colorGuard) return true;
  if (colorDistance(a.entry.color, b.entry.color) > COLOR_GUARD_MAX) return false;
  return layoutDistance(a.entry.layout, b.entry.layout) <= LAYOUT_GUARD_MAX;
}
function identical(a, b) {
  return hamming(a.entry.dhash, b.entry.dhash) <= IDENTICAL_BITS && layoutDelta(a.entry.layout, b.entry.layout) <= IDENTICAL_LAYOUT_MAX;
}
function baseName(filename) {
  const slash = Math.max(filename.lastIndexOf("/"), filename.lastIndexOf("\\"));
  const name = slash >= 0 ? filename.slice(slash + 1) : filename;
  const dot = name.lastIndexOf(".");
  return (dot >= 0 ? name.slice(0, dot) : name).toLowerCase();
}
function captureMs(p) {
  const raw = p.exif?.dateTimeOriginal;
  if (typeof raw !== "string") return null;
  const m = raw.match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  const [, Y, Mo, D, H, Mi, S] = m;
  const t = new Date(+Y, +Mo - 1, +D, +H, +Mi, +S).getTime();
  return Number.isFinite(t) && t > 0 ? t : null;
}
function cameraKey(p) {
  const make = p.exif?.cameraMake?.trim() ?? "";
  const model = p.exif?.cameraModel?.trim() ?? "";
  return make || model ? `${make}|${model}` : null;
}
async function scan() {
  const s = store;
  if (s.getState().busy) return;
  const c = cfg();
  const threshold = thresholdOf(c);
  const photos = cat().photos.filter((p) => !p.copyOf);
  s.setState({ busy: true, status: "", progress: { done: 0, total: photos.length } });
  try {
    const items = new Array(photos.length);
    let done = 0;
    await mapPool(photos, DECODE_CONCURRENCY, async (photo, idx) => {
      const sig2 = sigOf(photo);
      let entry = cache.get(photo.id);
      if (!entry || entry.sig !== sig2) {
        entry = await fingerprint(photo, sig2);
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
    const sameFolder = (a, b) => !c.sameFolderOnly || a.photo.folder === b.photo.folder;
    const uf = new UnionFind(items.length);
    const minDist = new Array(items.length).fill(64);
    const matched = /* @__PURE__ */ new Set();
    const versioned = /* @__PURE__ */ new Set();
    let edges = 0;
    const markVisual = (i, j) => {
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
    const hashable = [];
    for (let i = 0; i < items.length; i++) if (items[i].entry.hashable) hashable.push(i);
    const hashableCount = hashable.length;
    if (hashableCount <= FULL_SWEEP_CAP) {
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
          s.setState({ status: say("Comparing {done}/{total}\u2026", { done: a, total: hashableCount }) });
          await new Promise((r) => setTimeout(r, 0));
        }
      }
    } else {
      let bucketCapHit = false;
      const buckets = bandBuckets(items.map((it) => it.entry.hashable ? it.entry.dhash : null));
      for (const idxs of buckets.values()) {
        if (idxs.length > BUCKET_PAIR_CAP) bucketCapHit = true;
        const cap = Math.min(idxs.length, BUCKET_PAIR_CAP);
        for (let a = 0; a < cap; a++) {
          for (let b = a + 1; b < idxs.length; b++) {
            const i = idxs[a];
            const j = idxs[b];
            if (!sameFolder(items[i], items[j])) continue;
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
        console.info(
          `[duplicate-detector] ${hashableCount} photos exceed the exact-sweep cap; used banding for visual matching, which may miss a few near-duplicate pairs in very large look-alike clusters.`
        );
      }
    }
    const rawjpegEdge = /* @__PURE__ */ new Set();
    if (c.pairRawJpeg) {
      const byName = /* @__PURE__ */ new Map();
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
    const burstEdge = /* @__PURE__ */ new Set();
    if (c.groupBursts) {
      const win = Math.max(0, c.burstSeconds) * 1e3;
      const order = [];
      items.forEach((it, i) => {
        const cam = cameraKey(it.photo);
        const t = captureMs(it.photo);
        if (cam !== null && t !== null) order.push({ i, cam, t });
      });
      order.sort((a, b) => a.cam < b.cam ? -1 : a.cam > b.cam ? 1 : a.t - b.t);
      let anchor = null;
      for (const cur of order) {
        if (!anchor || anchor.cam !== cur.cam || cur.t - anchor.t > win || !sameFolder(items[anchor.i], items[cur.i])) {
          anchor = cur;
          continue;
        }
        uf.union(anchor.i, cur.i);
        burstEdge.add(anchor.i);
        burstEdge.add(cur.i);
        edges++;
      }
    }
    const components = uf.components().filter((g) => g.length >= 2);
    const groups = components.map((comp) => {
      const lites = comp.map((i) => toLite(items[i].photo));
      const keeperId = pickKeeper(lites, c.keeperRule, c.preferRaw);
      const memberIds = comp.map((i) => items[i].photo).sort(
        (a, b) => a.id === keeperId ? -1 : b.id === keeperId ? 1 : a.filename.localeCompare(b.filename)
      ).map((p) => p.id);
      const bytes = comp.filter((i) => items[i].photo.id !== keeperId).reduce((sum, i) => sum + (items[i].photo.fileSize || 0), 0);
      let groupMin = 64;
      for (const i of comp) if (minDist[i] < groupMin) groupMin = minDist[i];
      const kinds = [];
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
        minDistance: groupMin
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
      status: summaryLine(groups.length, totalDuplicates, reclaimableBytes, hashableCount, photos.length)
    });
    applyGridFilter();
    refreshSort();
  } catch (e) {
    s.setState({ status: say("Scan failed: {error}", { error: errMsg(e) }) });
  } finally {
    s.setState({ busy: false, progress: null });
  }
}
function summaryLine(groups, dups, bytes, hashable, total) {
  if (groups === 0) {
    const skipped = total - hashable;
    return skipped > 0 ? say("No duplicates found. ({count} had no readable preview)", { count: skipped }) : say("No duplicates found.");
  }
  return [
    say("{count} groups", { count: groups }),
    say("{count} duplicates", { count: dups }),
    say("{size} reclaimable", { size: formatBytes(bytes) })
  ].join(" \xB7 ");
}
function toLite(p) {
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
    dateImported: p.dateImported
  };
}
function refreshDerived(groups) {
  dupIds = /* @__PURE__ */ new Set();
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
function applyGridFilter() {
  const show = store.getState().showOnlyDuplicates;
  const ids = dupIds;
  _api.registerGridFilter({
    id: GRID_FILTER_ID,
    // Fail open when there's nothing to show, so a scan that finds zero
    // duplicates (with the toggle still on) never hides the whole grid.
    test: (p) => show && ids.size > 0 ? ids.has(p.id) : true,
    onClear: () => {
      store.setState({ showOnlyDuplicates: false });
      applyGridFilter();
    }
  });
}
function registerSort() {
  _api.registerLibrarySort({
    id: SORT_ID,
    label: "Duplicate group",
    compare: (a, b) => {
      const ra = sortRank.get(a.id);
      const rb = sortRank.get(b.id);
      if (!ra && !rb) return 0;
      if (!ra) return 1;
      if (!rb) return -1;
      if (ra[0] !== rb[0]) return ra[0] - rb[0];
      return ra[1] - rb[1];
    }
  });
}
function refreshSort() {
  registerSort();
}
function watchSortDirection() {
  let turnedFrom = null;
  return _api.stores.useUIStore.subscribe((s, prev) => {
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
function toggleShowOnlyDuplicates() {
  const next = !store.getState().showOnlyDuplicates;
  store.setState({ showOnlyDuplicates: next });
  applyGridFilter();
}
function setKeeper(groupKey, photoId) {
  const photos = cat().photos;
  const sizeOf = (id) => photos.find((p) => p.id === id)?.fileSize ?? 0;
  const groups = store.getState().groups.map((g) => {
    if (g.key !== groupKey || g.keeperId === photoId || !g.memberIds.includes(photoId)) return g;
    const bytes = g.memberIds.filter((id) => id !== photoId).reduce((s, id) => s + sizeOf(id), 0);
    return { ...g, keeperId: photoId, bytes };
  });
  refreshDerived(groups);
  store.setState({
    groups,
    totalDuplicates: nonKeeperIds.length,
    reclaimableBytes: groups.reduce((s, g) => s + g.bytes, 0)
  });
  applyGridFilter();
  refreshSort();
}
async function flagNonKeepers(groupKey) {
  const flags = photoFlags();
  const ids = idsToActOn(groupKey).filter((id) => flags.get(id) !== "pick");
  if (!ids.length) return;
  const turned = ids.filter((id) => flags.get(id) === "none");
  await cat().applyFlag(ids, "reject");
  for (const id of turned) panelRejects.add(id);
  store.setState({
    status: say("Flagged {count} duplicates as reject.", { count: ids.length }),
    canUndoFlags: panelRejects.size > 0
  });
}
function watchUserFlags() {
  return _api.stores.useCatalogStore.subscribe((s, prev) => {
    if (panelRejects.size === 0 || s.photos === prev.photos) return;
    for (const p of s.photos) if (p.flag !== "reject") panelRejects.delete(p.id);
    if (panelRejects.size === 0) store?.setState({ canUndoFlags: false });
  });
}
async function clearFlags(groupKey) {
  const flags = photoFlags();
  const scope = groupKey ? groupMembers(groupKey) : null;
  const ids = [];
  for (const id of [...panelRejects]) {
    if (scope && !scope.has(id)) continue;
    panelRejects.delete(id);
    if (flags.get(id) === "reject") ids.push(id);
  }
  if (ids.length) await cat().applyFlag(ids, "none");
  store.setState({
    canUndoFlags: panelRejects.size > 0,
    ...ids.length ? { status: say("Cleared reject flags on {count} photos.", { count: ids.length }) } : {}
  });
}
function groupMembers(groupKey) {
  return new Set(store.getState().groups.find((g) => g.key === groupKey)?.memberIds ?? []);
}
function selectNonKeepers(groupKey) {
  const ids = idsToActOn(groupKey);
  if (!ids.length) return;
  cat().selectAll(ids);
  const first = ids[0];
  cat().setActivePhoto(first);
  store.setState({ status: say("Selected {count} non-keepers in the grid.", { count: ids.length }) });
}
function openInDevelop(photoId) {
  cat().select(photoId);
  _api.navigation.goTo("develop");
}
function liveNonKeepers(g, present) {
  const live = g.memberIds.filter((id) => present.has(id));
  if (live.length < 2) return [];
  const keeper = present.has(g.keeperId) ? g.keeperId : live[0];
  return live.filter((id) => id !== keeper);
}
function idsToActOn(groupKey) {
  const groups = store.getState().groups;
  const scope = groupKey ? groups.filter((x) => x.key === groupKey) : groups;
  const present = new Set(cat().photos.map((p) => p.id));
  const out = [];
  for (const g of scope) out.push(...liveNonKeepers(g, present));
  return out;
}
function photoFlags() {
  return new Map(cat().photos.map((p) => [p.id, p.flag]));
}
function clearCache() {
  cache.clear();
}
function say(key, values) {
  return _api.i18n.t(key, values);
}
function errMsg(e) {
  return e && typeof e === "object" && "message" in e ? String(e.message) : String(e);
}
function formatBytes(n) {
  if (!n) return "0\xA0B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const v = n / Math.pow(1024, i);
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)}\xA0${units[i]}`;
}

// src/index.tsx
var ID = "com.safelight.duplicate-detector";
var api;
var stopSortWatch = null;
var stopFlagWatch = null;
function h(type, props, ...children) {
  return api.react.createElement(type, props, ...children);
}
var cat2 = () => api.stores.useCatalogStore;
var SENSITIVITY = [
  { value: "exact", label: "Exact", hint: "Only near-identical copies and re-imports" },
  { value: "strict", label: "Strict", hint: "Very close matches" },
  { value: "balanced", label: "Balanced", hint: "Recommended: catches most near-duplicates" },
  { value: "loose", label: "Loose", hint: "Aggressive: may include lookalikes" }
];
var kindMeta = () => {
  const { tokens } = api.ui;
  return {
    identical: { label: "Identical", color: tokens.labelRed },
    similar: { label: "Similar", color: tokens.labelBlue },
    burst: { label: "Burst", color: tokens.labelYellow },
    rawjpeg: { label: "RAW+JPEG", color: tokens.labelGreen }
  };
};
var TILE = 64;
function SensitivityControl({ value, onChange }) {
  const { SegmentedControl, Select } = api.ui;
  const t = api.i18n.useT();
  const { useEffect, useRef, useState } = api.react;
  const box = useRef(null);
  const [needed, setNeeded] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(() => {
      setNeeded((n) => {
        if (n > 0) return el.clientWidth >= n ? 0 : n;
        const segments = el.firstElementChild;
        return segments && segments.scrollWidth > segments.clientWidth ? segments.scrollWidth : 0;
      });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const current = SENSITIVITY.find((o) => o.value === value);
  return h(
    "div",
    { ref: box },
    needed > 0 ? h(Select, {
      value,
      onChange,
      ariaLabel: t("Sensitivity"),
      title: current && t(current.hint),
      options: SENSITIVITY.map((o) => ({ value: o.value, label: t(o.label) }))
    }) : h(SegmentedControl, {
      value,
      onChange,
      size: "sm",
      options: SENSITIVITY.map((o) => ({ value: o.value, label: t(o.label), title: t(o.hint) }))
    })
  );
}
function DupPanel() {
  const { Button, ProgressBar, Section, Stack, Row, tokens } = api.ui;
  const { useState, useEffect } = api.react;
  const t = api.i18n.useT();
  const sstore = scanStore();
  const busy = sstore((s) => s.busy);
  const progress = sstore((s) => s.progress);
  const groups = sstore((s) => s.groups);
  const status = sstore((s) => s.status);
  const scannedAt = sstore((s) => s.scannedAt);
  const showOnly = sstore((s) => s.showOnlyDuplicates);
  const canUndoFlags = sstore((s) => s.canUndoFlags);
  const photos = cat2()((s) => s.photos);
  const [, setTick] = useState(0);
  useEffect(() => api.settings.onChange(() => setTick((t2) => t2 + 1)), []);
  const sensitivity = api.settings.get("sensitivity", "balanced");
  const byId = new Map(photos.map((p) => [p.id, p]));
  const liveGroups = groups.map((g) => {
    const memberIds = g.memberIds.filter((id) => byId.has(id));
    const keeperId = memberIds.includes(g.keeperId) ? g.keeperId : memberIds[0];
    return { ...g, memberIds, keeperId };
  }).filter((g) => g.memberIds.length >= 2);
  const dirty = scannedAt !== null && configChangedSinceScan();
  const setSensitivity = (v) => api.settings.set("sensitivity", v);
  return h(
    "div",
    { className: "text-[11px]" },
    h(
      Stack,
      { gap: 10, style: { padding: 12, color: tokens.textPrimary } },
      h(
        Button,
        {
          variant: "primary",
          full: true,
          disabled: busy,
          onClick: () => scan(),
          title: t("Fingerprint every photo in the catalogue and group duplicates. Runs on this machine over the catalogue's previews.")
        },
        busy && progress ? t("Scanning {done}/{total}\u2026", { done: progress.done, total: progress.total }) : scannedAt ? t("Re-scan Library") : t("Scan Library")
      ),
      busy && progress ? h(ProgressBar, { value: progress.total ? progress.done / progress.total : 0 }) : null,
      h(
        Section,
        {
          title: t("Sensitivity"),
          right: h(
            Button,
            {
              variant: "ghost",
              size: "sm",
              onClick: () => api.preferences.open(ID),
              title: t("All detection options: looser sensitivity, burst and RAW+JPEG grouping")
            },
            t("Settings")
          )
        },
        h(SensitivityControl, { value: sensitivity, onChange: setSensitivity }),
        dirty ? h("div", { style: { color: tokens.textMuted } }, t("Settings changed \u2014 re-scan to apply.")) : null
      ),
      status ? h("div", { style: { color: tokens.textSecondary, minHeight: 13, lineHeight: 1.4 } }, status) : null,
      // Bulk actions (also shown when the "Only duplicates" filter is on with no
      // groups, so its off switch is always reachable).
      liveGroups.length > 0 || showOnly ? h(
        Row,
        { gap: 5, wrap: true },
        h(
          Button,
          {
            size: "sm",
            active: showOnly,
            onClick: () => toggleShowOnlyDuplicates(),
            title: t("Hide everything except duplicates in the Library grid")
          },
          showOnly ? `\u2713 ${t("Only duplicates")}` : t("Only duplicates")
        ),
        h(Button, { size: "sm", onClick: () => selectNonKeepers(), title: t("Select every non-keeper in the grid") }, t("Select extras")),
        h(
          Button,
          {
            size: "sm",
            onClick: () => flagNonKeepers(),
            title: t("Flag every non-keeper as reject (reversible). Review them with the Library's reject filter.")
          },
          `${t("Flag extras")} \u2691`
        ),
        h(
          Button,
          {
            size: "sm",
            disabled: !canUndoFlags,
            onClick: () => clearFlags(),
            title: t("Put back the reject flags the Flag extras buttons set. A reject you set yourself stays.")
          },
          t("Undo flags")
        )
      ) : null,
      liveGroups.length > 0 ? h(
        Stack,
        { gap: 8, style: { overflowY: "auto" } },
        ...liveGroups.map((g) => h(GroupCard, { key: g.key, group: g, byId }))
      ) : null
    )
  );
}
function GroupCard({ group, byId }) {
  const { Card, Badge, Button, Stack, Row, tokens } = api.ui;
  const t = api.i18n.useT();
  const kinds = kindMeta();
  const photos = t("{count} photos", { count: group.memberIds.length }).replace(/ /g, "\xA0");
  const count = `${photos}\xA0\xB7 ${t("{size} extra", { size: formatBytes(group.bytes) })}`;
  return h(
    Card,
    null,
    h(
      Stack,
      { gap: 6 },
      // Flag extras rides on the badge row so the count line below gets the
      // card's full width: beside the button it wrapped to three lines.
      h(
        Row,
        { gap: 5, align: "flex-start", justify: "space-between" },
        h(Row, { gap: 5, wrap: true }, ...group.kinds.map((k) => h(Badge, { key: k, color: kinds[k].color }, t(kinds[k].label)))),
        h(
          Button,
          {
            variant: "ghost",
            size: "sm",
            style: { flexShrink: 0 },
            title: t("Flag the non-keepers in this set as reject (reversible)"),
            onClick: () => flagNonKeepers(group.key)
          },
          t("Flag extras")
        )
      ),
      h("div", { style: { color: tokens.textSecondary } }, count),
      // Its own listbox: core's cell takes focus when it turns active only from
      // an option in the same listbox, so a keeper change in another set, or
      // the grid's active photo moving, leaves focus where it was.
      h(
        "div",
        { role: "listbox", "aria-label": t("Photos in this set") },
        h(
          Row,
          { gap: 5, wrap: true, align: "flex-start" },
          ...group.memberIds.map((id) => {
            const p = byId.get(id);
            if (!p) return null;
            return h(Tile, { key: id, photo: p, isKeeper: id === group.keeperId, groupKey: group.key });
          })
        )
      )
    )
  );
}
function Tile({ photo, isKeeper, groupKey }) {
  const { Badge, Button, Stack, Row } = api.ui;
  const { Thumbnail } = api.components;
  const t = api.i18n.useT();
  const name = `${photo.folder ? photo.folder + "/" : ""}${photo.filename}`;
  const makeKeeper = () => {
    if (!isKeeper) setKeeper(groupKey, photo.id);
  };
  return h(
    "div",
    { title: isKeeper ? t("Keeper \xB7 {name}", { name }) : t("{name}\nClick to make this the keeper", { name }) },
    h(
      Stack,
      { gap: 2, style: { width: TILE } },
      // The cell's open action (double-click, Enter) makes it the keeper too;
      // opening in Develop is the separate ↗ control, since each click of a
      // double-click on a non-keeper already makes it the keeper. No
      // onRatingChange: at this size the cell's star row covers its centre,
      // and live stars would take the keeper click.
      h(Thumbnail, {
        photo,
        size: TILE,
        selected: false,
        active: isKeeper,
        onClick: makeKeeper,
        onDoubleClick: makeKeeper
      }),
      h(
        Row,
        { gap: 4, justify: "space-between" },
        isKeeper ? h(Badge, null, t("Keep")) : h("span"),
        h(Button, { variant: "ghost", size: "sm", title: t("Open in Develop"), onClick: () => openInDevelop(photo.id) }, "\u2197")
      )
    )
  );
}
function activate(_api2) {
  api = _api2;
  initScan(api);
  registerSort();
  stopSortWatch = watchSortDirection();
  stopFlagWatch = watchUserFlags();
  api.registerPanel({
    id: `${ID}.panel`,
    title: "Duplicates",
    component: DupPanel,
    defaultDock: { module: "library", direction: "right", order: 3, width: 300, height: 460 }
  });
  api.registerKeybinding({
    id: `${ID}.scan`,
    label: "Find duplicate photos",
    category: "Library",
    defaultCombo: "Ctrl+Shift+D",
    handler: () => scan()
  });
  api.registerSettings({
    title: "Duplicate Photo Detector",
    keywords: ["duplicate", "similar", "dedupe", "burst", "raw jpeg"],
    fields: [
      {
        key: "sensitivity",
        label: "Sensitivity",
        type: "select",
        default: "balanced",
        hint: "How close two photos must look to be grouped. Also switchable in the panel.",
        options: SENSITIVITY.map((o) => ({ value: o.value, label: `${o.label} \u2014 ${o.hint}` }))
      },
      {
        key: "thresholdOverride",
        label: "Advanced: hash distance override",
        type: "number",
        default: 0,
        min: 0,
        max: 32,
        step: 1,
        hint: "0 uses the Sensitivity preset. Otherwise the maximum dHash bit difference (1\u201332) to treat two photos as duplicates."
      },
      {
        key: "pairRawJpeg",
        label: "Group RAW+JPEG pairs",
        type: "boolean",
        default: true,
        hint: "Treat a RAW and its same-name JPEG (shoot RAW+JPEG) as one set. Same-name files with no RAW among them group only if the pictures match."
      },
      {
        key: "groupBursts",
        label: "Group burst frames",
        type: "boolean",
        default: false,
        hint: "Also group shots taken in rapid succession on the same camera, even if the content differs. Only photos whose EXIF records the camera and the capture time can be burst frames."
      },
      {
        key: "burstSeconds",
        label: "Burst window (seconds)",
        type: "number",
        default: 2,
        min: 1,
        max: 30,
        step: 1,
        hint: "How long one burst can span \u2014 frames within this many seconds of a burst's first frame are grouped. Keeps a long shooting session from collapsing into one set."
      },
      {
        key: "sameFolderOnly",
        label: "Match within the same folder only",
        type: "boolean",
        default: false,
        hint: "Restrict visual and burst matching to photos in the same folder."
      },
      {
        key: "colorGuard",
        label: "Colour guard",
        type: "boolean",
        default: true,
        hint: "Require similar colours, overall and across the frame, before merging on shape alone (reduces false matches between flat or low-detail frames)."
      },
      {
        key: "keeperRule",
        label: "Keep the\u2026",
        type: "select",
        default: "best",
        hint: "Which photo in each set is marked the keeper. Newest and Oldest go by the capture time in each photo's EXIF; a photo without one is never the newest or the oldest.",
        options: [
          { value: "best", label: "Best \u2014 highest rated, then highest resolution/size" },
          { value: "rating", label: "Highest rated" },
          { value: "largest", label: "Largest file" },
          { value: "newest", label: "Newest (capture date)" },
          { value: "oldest", label: "Oldest (capture date)" }
        ]
      },
      {
        key: "preferRaw",
        label: "Prefer RAW as keeper",
        type: "boolean",
        default: true,
        hint: "When a set mixes RAW and JPEG, keep the RAW."
      }
    ]
  });
}
function deactivate() {
  clearCache();
  stopSortWatch?.();
  stopSortWatch = null;
  stopFlagWatch?.();
  stopFlagWatch = null;
}
export {
  activate,
  deactivate
};
