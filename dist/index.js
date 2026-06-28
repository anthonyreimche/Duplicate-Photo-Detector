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
function ruleScore(a, b, rule) {
  switch (rule) {
    case "rating":
      return b.rating - a.rating;
    case "largest":
      return b.fileSize - a.fileSize;
    case "newest":
      return (b.dateCreated || 0) - (a.dateCreated || 0);
    case "oldest":
      return (a.dateCreated || 0) - (b.dateCreated || 0);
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
var _api = null;
var store = null;
var cache = /* @__PURE__ */ new Map();
var dupIds = /* @__PURE__ */ new Set();
var nonKeeperIds = [];
var sortRank = /* @__PURE__ */ new Map();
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
  store = api2.stores.create(() => ({
    busy: false,
    progress: null,
    status: "",
    scannedAt: null,
    groups: [],
    totalDuplicates: 0,
    reclaimableBytes: 0,
    showOnlyDuplicates: false,
    configSig: ""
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
function sigOf(p) {
  return `${p.fileSize}:${p.width}x${p.height}:${p.mimeType}:${p.thumbnailUrl ?? ""}`;
}
var UNHASHABLE = {
  hashable: false,
  dhash: 0n,
  color: [0, 0, 0]
};
async function blobOf(p) {
  if (p.thumbnailBlob) return p.thumbnailBlob;
  if (p.thumbnailUrl) {
    try {
      const res = await fetch(p.thumbnailUrl);
      if (res.ok) return await res.blob();
    } catch {
    }
  }
  return null;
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
      color: avgColor(data, SAMPLE)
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
  if (colorGuard && colorDistance(a.entry.color, b.entry.color) > COLOR_GUARD_MAX) return false;
  return true;
}
function baseName(filename) {
  const slash = Math.max(filename.lastIndexOf("/"), filename.lastIndexOf("\\"));
  const name = slash >= 0 ? filename.slice(slash + 1) : filename;
  const dot = name.lastIndexOf(".");
  return (dot >= 0 ? name.slice(0, dot) : name).toLowerCase();
}
function captureMs(p) {
  const raw = p.exif?.dateTimeOriginal;
  if (typeof raw === "string") {
    const m = raw.match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
    if (m) {
      const [, Y, Mo, D, H, Mi, S2] = m;
      const t = new Date(+Y, +Mo - 1, +D, +H, +Mi, +S2).getTime();
      if (Number.isFinite(t)) return t;
    }
  }
  return p.dateCreated || 0;
}
function cameraKey(p) {
  return `${p.exif?.cameraMake ?? ""}|${p.exif?.cameraModel ?? ""}`;
}
async function scan() {
  const s = store;
  if (s.getState().busy) return;
  const c = cfg();
  const threshold = thresholdOf(c);
  const photos = cat().photos;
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
    let edges = 0;
    const markDist = (i, j, d) => {
      if (d < minDist[i]) minDist[i] = d;
      if (d < minDist[j]) minDist[j] = d;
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
            markDist(i, j, hamming(items[i].entry.dhash, items[j].entry.dhash));
            uf.union(i, j);
            edges++;
          }
        }
        if ((a & 255) === 0 && a > 0) {
          s.setState({ status: `Comparing ${a}/${hashableCount}\u2026` });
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
        const exts = new Set(idxs.map((i) => items[i].photo.mimeType + extLower(items[i].photo.filename)));
        if (exts.size < 2) continue;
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
      const order = items.map((it, i) => ({ i, cam: cameraKey(it.photo), t: captureMs(it.photo) })).filter((x) => x.t > 0).sort((a, b) => a.cam < b.cam ? -1 : a.cam > b.cam ? 1 : a.t - b.t);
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
    s.setState({ status: "Scan failed: " + errMsg(e) });
  } finally {
    s.setState({ busy: false, progress: null });
  }
}
function summaryLine(groups, dups, bytes, hashable, total) {
  if (groups === 0) {
    const skipped = total - hashable;
    const tail = skipped > 0 ? ` (${skipped} had no readable preview)` : "";
    return "No duplicates found." + tail;
  }
  return `${groups} group${groups === 1 ? "" : "s"} \xB7 ${dups} duplicate${dups === 1 ? "" : "s"} \xB7 ${formatBytes(bytes)} reclaimable`;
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
    dateCreated: p.dateCreated,
    dateImported: p.dateImported
  };
}
function extLower(name) {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
}
function refreshDerived(groups) {
  dupIds = /* @__PURE__ */ new Set();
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
function toggleShowOnlyDuplicates() {
  const next = !store.getState().showOnlyDuplicates;
  store.setState({ showOnlyDuplicates: next });
  applyGridFilter();
}
function setKeeper(groupKey, photoId) {
  const photos = cat().photos;
  const nameOf = (id) => photos.find((p) => p.id === id)?.filename ?? id;
  const sizeOf = (id) => photos.find((p) => p.id === id)?.fileSize ?? 0;
  const groups = store.getState().groups.map((g) => {
    if (g.key !== groupKey || g.keeperId === photoId || !g.memberIds.includes(photoId)) return g;
    const bytes = g.memberIds.filter((id) => id !== photoId).reduce((s, id) => s + sizeOf(id), 0);
    const memberIds = [...g.memberIds].sort(
      (a, b) => a === photoId ? -1 : b === photoId ? 1 : nameOf(a).localeCompare(nameOf(b))
    );
    return { ...g, keeperId: photoId, memberIds, bytes };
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
  const ids = idsToActOn(groupKey).filter((id) => photoFlag(id) !== "pick");
  if (!ids.length) return;
  await cat().applyFlag(ids, "reject");
  store.setState({
    status: `Flagged ${ids.length} duplicate${ids.length === 1 ? "" : "s"} as reject. Use the Library's reject filter to review, then delete when ready.`
  });
}
async function clearFlags(groupKey) {
  const ids = idsToActOn(groupKey).filter((id) => photoFlag(id) === "reject");
  if (!ids.length) return;
  await cat().applyFlag(ids, "none");
  store.setState({ status: `Cleared reject flags on ${ids.length} photo${ids.length === 1 ? "" : "s"}.` });
}
function selectNonKeepers(groupKey) {
  const ids = idsToActOn(groupKey);
  if (!ids.length) return;
  cat().selectAll(ids);
  const first = ids[0];
  cat().setActivePhoto(first);
  store.setState({ status: `Selected ${ids.length} non-keeper${ids.length === 1 ? "" : "s"} in the grid.` });
}
function openInDevelop(photoId) {
  cat().select(photoId);
  _api.navigation.goTo("develop");
}
function liveNonKeepers(g) {
  const present = new Set(cat().photos.map((p) => p.id));
  const live = g.memberIds.filter((id) => present.has(id));
  if (live.length < 2) return [];
  const keeper = present.has(g.keeperId) ? g.keeperId : live[0];
  return live.filter((id) => id !== keeper);
}
function idsToActOn(groupKey) {
  const groups = store.getState().groups;
  const scope = groupKey ? groups.filter((x) => x.key === groupKey) : groups;
  const out = [];
  for (const g of scope) out.push(...liveNonKeepers(g));
  return out;
}
function photoFlag(id) {
  return cat().photos.find((p) => p.id === id)?.flag ?? "none";
}
function clearCache() {
  cache.clear();
}
function errMsg(e) {
  return e && typeof e === "object" && "message" in e ? String(e.message) : String(e);
}
function formatBytes(n) {
  if (!n) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const v = n / Math.pow(1024, i);
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

// src/index.tsx
var ID = "com.safelight.duplicate-detector";
var api = null;
var React = null;
function h(type, props, ...children) {
  return React.createElement(type, props, ...children);
}
var cat2 = () => api.stores.useCatalogStore;
var SENSITIVITY = [
  { value: "exact", label: "Exact", hint: "Only near-identical copies and re-imports" },
  { value: "strict", label: "Strict", hint: "Very close matches" },
  { value: "balanced", label: "Balanced", hint: "Recommended \u2014 catches most near-duplicates" },
  { value: "loose", label: "Loose", hint: "Aggressive \u2014 may include lookalikes" }
];
var KIND_META = {
  identical: { label: "Identical", color: "var(--color-flag-reject, #e06666)" },
  similar: { label: "Similar", color: "var(--color-accent)" },
  burst: { label: "Burst", color: "var(--color-label-yellow, #d6b13a)" },
  rawjpeg: { label: "RAW+JPEG", color: "var(--color-label-green, #5aa463)" }
};
var S = {
  wrap: { padding: "10px", display: "flex", flexDirection: "column", gap: "10px", fontSize: "11px", color: "var(--color-text-primary)", userSelect: "none" },
  scanBtn: { width: "100%", padding: "7px 8px", background: "var(--color-accent)", border: "1px solid var(--color-accent)", borderRadius: "4px", color: "#fff", cursor: "pointer", font: "inherit", fontWeight: 600 },
  barOuter: { height: "3px", background: "var(--color-surface-3)", borderRadius: "2px", overflow: "hidden" },
  seg: { display: "flex", border: "1px solid var(--color-border)", borderRadius: "3px", overflow: "hidden" },
  segBtn: { flex: 1, padding: "4px 2px", background: "var(--color-surface-2)", border: "none", borderRight: "1px solid var(--color-border)", color: "var(--color-text-secondary)", cursor: "pointer", font: "inherit", fontSize: "10px" },
  segOn: { background: "var(--color-accent)", color: "#fff" },
  rowLabel: { fontSize: "10px", textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--color-text-secondary)", display: "flex", justifyContent: "space-between", alignItems: "center" },
  link: { cursor: "pointer", color: "var(--color-accent)", background: "none", border: "none", font: "inherit", fontSize: "10px", padding: 0 },
  status: { color: "var(--color-text-secondary)", minHeight: "13px", lineHeight: 1.4 },
  actionRow: { display: "flex", flexWrap: "wrap", gap: "5px" },
  btn: { padding: "4px 7px", background: "var(--color-surface-3)", border: "1px solid var(--color-border)", borderRadius: "3px", color: "var(--color-text-primary)", cursor: "pointer", font: "inherit", fontSize: "10px" },
  groups: { display: "flex", flexDirection: "column", gap: "8px", overflowY: "auto" },
  card: { border: "1px solid var(--color-border-subtle)", borderRadius: "5px", padding: "7px", background: "var(--color-surface-1)", display: "flex", flexDirection: "column", gap: "6px" },
  cardHead: { display: "flex", alignItems: "center", gap: "5px", flexWrap: "wrap" },
  badge: { fontSize: "9px", padding: "1px 5px", borderRadius: "8px", color: "#fff", fontWeight: 600, whiteSpace: "nowrap" },
  strip: { display: "flex", gap: "6px", flexWrap: "wrap" },
  tile: { position: "relative", width: "72px", cursor: "pointer", display: "flex", flexDirection: "column", gap: "2px" },
  thumbBox: { position: "relative", width: "72px", height: "72px", borderRadius: "3px", overflow: "hidden", background: "var(--color-surface-3)", display: "flex", alignItems: "center", justifyContent: "center", border: "2px solid transparent" },
  thumbImg: { width: "100%", height: "100%", objectFit: "cover", display: "block" },
  tileName: { fontSize: "9px", color: "var(--color-text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  keepTag: { position: "absolute", top: "2px", left: "2px", background: "var(--color-accent)", color: "#fff", fontSize: "8px", fontWeight: 700, padding: "1px 4px", borderRadius: "3px", letterSpacing: "0.04em" },
  openBtn: { position: "absolute", top: "2px", right: "2px", background: "rgba(0,0,0,0.55)", color: "#fff", border: "none", borderRadius: "3px", fontSize: "10px", lineHeight: 1, padding: "2px 4px", cursor: "pointer" },
  rejectDot: { position: "absolute", bottom: "2px", right: "2px", width: "9px", height: "9px", borderRadius: "50%", background: "var(--color-flag-reject, #e06666)", border: "1px solid rgba(0,0,0,0.4)" },
  empty: { padding: "14px 6px", fontSize: "10px", color: "var(--color-text-muted)", textAlign: "center", lineHeight: 1.5 }
};
function btnDisabled(style) {
  return { ...style, opacity: 0.45, cursor: "default" };
}
function DupPanel() {
  const { useState, useEffect } = React;
  const sstore = scanStore();
  const busy = sstore((s) => s.busy);
  const progress = sstore((s) => s.progress);
  const groups = sstore((s) => s.groups);
  const status = sstore((s) => s.status);
  const scannedAt = sstore((s) => s.scannedAt);
  const showOnly = sstore((s) => s.showOnlyDuplicates);
  const reclaimable = sstore((s) => s.reclaimableBytes);
  const photos = cat2()((s) => s.photos);
  const [, setTick] = useState(0);
  useEffect(() => api.settings.onChange(() => setTick((t) => t + 1)), []);
  const sensitivity = api.settings.get("sensitivity", "balanced");
  const byId = new Map(photos.map((p) => [p.id, p]));
  const pct = progress && progress.total ? Math.round(100 * progress.done / progress.total) : 0;
  const liveGroups = groups.map((g) => {
    const memberIds = g.memberIds.filter((id) => byId.has(id));
    const keeperId = memberIds.includes(g.keeperId) ? g.keeperId : memberIds[0];
    return { ...g, memberIds, keeperId };
  }).filter((g) => g.memberIds.length >= 2);
  const dirty = scannedAt !== null && configChangedSinceScan();
  const setSensitivity = (v) => api.settings.set("sensitivity", v);
  return h(
    "div",
    { style: S.wrap },
    // Scan button + progress
    h(
      "button",
      {
        style: busy ? btnDisabled(S.scanBtn) : S.scanBtn,
        disabled: busy,
        onClick: () => scan(),
        title: "Fingerprint every photo in the catalog and group duplicates"
      },
      busy && progress ? `Scanning ${progress.done}/${progress.total}\u2026` : scannedAt ? "Re-scan Library" : "Scan Library"
    ),
    busy && progress ? h("div", { style: S.barOuter }, h("div", { style: { height: "100%", width: pct + "%", background: "var(--color-accent)" } })) : null,
    // Sensitivity
    h(
      "div",
      { style: { display: "flex", flexDirection: "column", gap: "4px" } },
      h(
        "div",
        { style: S.rowLabel },
        h("span", null, "Sensitivity"),
        h("button", { style: S.link, onClick: () => api.preferences.open(ID), title: "All detection options" }, "Settings")
      ),
      h(
        "div",
        { style: S.seg },
        ...SENSITIVITY.map(
          (opt, i) => h(
            "button",
            {
              key: opt.value,
              title: opt.hint,
              style: { ...S.segBtn, ...i === SENSITIVITY.length - 1 ? { borderRight: "none" } : null, ...sensitivity === opt.value ? S.segOn : null },
              onClick: () => setSensitivity(opt.value)
            },
            opt.label
          )
        )
      ),
      dirty ? h("div", { style: { fontSize: "9px", color: "var(--color-text-muted)" } }, "Settings changed \u2014 re-scan to apply.") : null
    ),
    // Status / summary
    status ? h("div", { style: S.status }, status) : null,
    // Bulk actions (also shown when the "Only duplicates" filter is on with no
    // groups, so its off switch is always reachable).
    liveGroups.length > 0 || showOnly ? h(
      "div",
      { style: S.actionRow },
      h(
        "button",
        {
          style: { ...S.btn, ...showOnly ? S.segOn : null },
          onClick: () => toggleShowOnlyDuplicates(),
          title: "Hide everything except duplicates in the Library grid"
        },
        showOnly ? "\u2713 Only duplicates" : "Only duplicates"
      ),
      h("button", { style: S.btn, onClick: () => selectNonKeepers(), title: "Select every non-keeper in the grid" }, "Select extras"),
      h("button", { style: S.btn, onClick: () => flagNonKeepers(), title: "Flag every non-keeper as reject (reversible)" }, "Flag extras \u2691"),
      h("button", { style: S.btn, onClick: () => clearFlags(), title: "Clear reject flags set by the buttons above" }, "Undo flags")
    ) : null,
    // Groups
    liveGroups.length > 0 ? h(
      "div",
      { style: S.groups },
      ...liveGroups.map((g) => h(GroupCard, { key: g.key, group: g, byId }))
    ) : scannedAt !== null && !busy ? h("div", { style: S.empty }, "No duplicates at this sensitivity. Try a looser setting, or enable bursts / RAW+JPEG in Settings.") : h(
      "div",
      { style: S.empty },
      "Scan your Library to find duplicate and near-duplicate photos.",
      h("br"),
      h("br"),
      "Detection runs entirely on your machine over the previews already in your catalog."
    )
  );
}
function GroupCard({ group, byId }) {
  const reclaim = formatBytes(group.bytes);
  return h(
    "div",
    { style: S.card },
    h(
      "div",
      { style: S.cardHead },
      ...group.kinds.map(
        (k) => h("span", { key: k, style: { ...S.badge, background: KIND_META[k].color } }, KIND_META[k].label)
      ),
      h("span", { style: { flex: 1, color: "var(--color-text-secondary)" } }, `${group.memberIds.length} photos`),
      h("span", { style: { color: "var(--color-text-muted)", fontSize: "10px" } }, `${reclaim} extra`),
      h(
        "button",
        { style: { ...S.link, marginLeft: "4px" }, title: "Flag the non-keepers in this set as reject", onClick: () => flagNonKeepers(group.key) },
        "Flag extras"
      )
    ),
    h(
      "div",
      { style: S.strip },
      ...group.memberIds.map((id) => {
        const p = byId.get(id);
        if (!p) return null;
        return h(Tile, { key: id, photo: p, isKeeper: id === group.keeperId, groupKey: group.key });
      })
    )
  );
}
function Tile({ photo, isKeeper, groupKey }) {
  const rejected = photo.flag === "reject";
  const boxStyle = {
    ...S.thumbBox,
    borderColor: isKeeper ? "var(--color-accent)" : "transparent",
    opacity: rejected && !isKeeper ? 0.5 : 1
  };
  const folder = photo.folder ? photo.folder + "/" : "";
  return h(
    "div",
    {
      style: S.tile,
      title: isKeeper ? `Keeper \xB7 ${folder}${photo.filename}` : `${folder}${photo.filename}
Click to make this the keeper \xB7 \u2197 to open`,
      // Click = make keeper. Opening in Develop is the explicit ↗ button only,
      // so a click never doubles as an accidental keeper reassignment.
      onClick: () => {
        if (!isKeeper) setKeeper(groupKey, photo.id);
      }
    },
    h(
      "div",
      { style: boxStyle },
      photo.thumbnailUrl ? h("img", { src: photo.thumbnailUrl, style: S.thumbImg, draggable: false, alt: photo.filename }) : h("span", { style: { fontSize: "16px", color: "var(--color-text-muted)" } }, photo.decodeError ? "\u26A0" : "\u25A2"),
      isKeeper ? h("span", { style: S.keepTag }, "KEEP") : null,
      h(
        "button",
        {
          style: S.openBtn,
          title: "Open in Develop",
          onClick: (e) => {
            e.stopPropagation();
            openInDevelop(photo.id);
          }
        },
        "\u2197"
      ),
      rejected ? h("span", { style: S.rejectDot }) : null
    ),
    h("span", { style: S.tileName }, photo.filename)
  );
}
function activate(_api2) {
  api = _api2;
  React = api.react;
  initScan(api);
  registerSort();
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
        hint: "Treat a RAW and its same-name JPEG (shoot RAW+JPEG) as one set."
      },
      {
        key: "groupBursts",
        label: "Group burst frames",
        type: "boolean",
        default: false,
        hint: "Also group shots taken in rapid succession on the same camera, even if the content differs."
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
        hint: "Require similar average colour before merging on shape alone (reduces false matches between flat frames)."
      },
      {
        key: "keeperRule",
        label: "Keep the\u2026",
        type: "select",
        default: "best",
        hint: "Which photo in each set is marked the keeper.",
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
}
export {
  activate,
  deactivate
};
