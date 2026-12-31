// Run: node --experimental-strip-types --test src/scan.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  initScan,
  scan,
  scanStore,
  selectNonKeepers,
  flagNonKeepers,
  clearFlags,
  registerSort,
  setKeeper,
  watchSortDirection,
  watchUserFlags,
  clearCache,
  type DupGroup,
} from "./scan.ts";
import * as scanModule from "./scan.ts";
import { avgColor, colorDistance, colorLayout, dHash, hamming, layoutDelta, toGray } from "./hash.ts";
import type { AppStore, CatalogPhoto, CatalogState, FlagStatus, SafelightAPI, SortDirection } from "./safelight";
import { fakeI18n } from "../test/support/i18n.mjs";

const SAMPLE = 32;

// A thumbnail "blob" whose pixels are derived from its seed: equal seeds give
// identical previews, different seeds give unrelated noise. With `smooth`, the
// picture is instead a soft field blended from a smooth×smooth grid of random
// colours: a low-detail frame whose gradient hash is easily shared.
interface FakeBlob {
  seed: number;
  smooth?: number;
  bright?: number;
  /** Seeds a ±8-level noise over a smooth frame, as a re-save's compression
   *  leaves: a few gradient-hash bits flip, the colour layout barely moves. */
  grain?: number;
}

function rand(seed: number): () => number {
  let x = (seed * 2654435761) >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return (x & 0xffff) / 0xffff;
  };
}

function smoothPixels(seed: number, grid: number, bright: number, grain: number): Uint8ClampedArray {
  const r = rand(seed);
  const noise = grain ? rand(grain) : null;
  const ctl = Array.from({ length: grid * grid }, () => [r() * 255, r() * 255, r() * 255]);
  const data = new Uint8ClampedArray(SAMPLE * SAMPLE * 4);
  const at = (v: number) => Math.min(grid - 1.0001, (v / (SAMPLE - 1)) * (grid - 1));
  for (let y = 0; y < SAMPLE; y++) {
    for (let x = 0; x < SAMPLE; x++) {
      const fx = at(x);
      const fy = at(y);
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const tx = fx - x0;
      const ty = fy - y0;
      for (let c = 0; c < 3; c++) {
        const v =
          ctl[y0 * grid + x0][c] * (1 - tx) * (1 - ty) +
          ctl[y0 * grid + x0 + 1][c] * tx * (1 - ty) +
          ctl[(y0 + 1) * grid + x0][c] * (1 - tx) * ty +
          ctl[(y0 + 1) * grid + x0 + 1][c] * tx * ty;
        data[(y * SAMPLE + x) * 4 + c] = v + bright + (noise ? Math.round((noise() - 0.5) * 16) : 0);
      }
      data[(y * SAMPLE + x) * 4 + 3] = 255;
    }
  }
  return data;
}

function pixels(blob: FakeBlob): Uint8ClampedArray {
  if (blob.smooth) return smoothPixels(blob.seed, blob.smooth, blob.bright ?? 0, blob.grain ?? 0);
  const seed = blob.seed;
  const data = new Uint8ClampedArray(SAMPLE * SAMPLE * 4);
  let x = (seed * 2654435761) >>> 0 || 1;
  for (let i = 0; i < data.length; i += 4) {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    const v = x & 0xff;
    data[i] = data[i + 1] = data[i + 2] = v;
    data[i + 3] = 255;
  }
  return data;
}

class FakeCanvas {
  blob: FakeBlob = { seed: 0 };
  getContext() {
    return {
      drawImage: (bmp: FakeBlob) => {
        this.blob = bmp;
      },
      getImageData: () => ({ data: pixels(this.blob) }),
    };
  }
}

const g = globalThis as Record<string, unknown>;
g.createImageBitmap = async (blob: FakeBlob) => ({ ...blob, close() {} });
g.OffscreenCanvas = FakeCanvas;

type Init<T> = (set: (partial: Partial<T> | ((s: T) => Partial<T>)) => void, get: () => T) => T;

function createStore<T>(init: Init<T>): AppStore<T> {
  let state: T;
  const listeners = new Set<(s: T, prev: T) => void>();
  const set = (partial: Partial<T> | ((s: T) => Partial<T>)) => {
    const prev = state;
    const next = typeof partial === "function" ? partial(state) : partial;
    state = { ...state, ...next };
    for (const l of [...listeners]) l(state, prev);
  };
  state = init(set, () => state);
  const api = (() => state) as AppStore<T>;
  api.getState = () => state;
  api.setState = set;
  api.subscribe = (l: (s: T, prev: T) => void) => {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  };
  return api;
}

interface SortState {
  sortField: string;
  sortDirection: SortDirection;
  setSort: (field: string, direction: SortDirection) => void;
}

// The previews core's readPreview serves, by photo id. The records themselves
// carry no preview, as for photos far from view in a large catalogue.
const previews = new Map<string, FakeBlob>();

let seq = 0;
function photo(over: Partial<CatalogPhoto> & Partial<FakeBlob> = {}): CatalogPhoto {
  const id = over.id ?? `p${seq++}`;
  const { seed, smooth, bright, grain, ...rest } = over;
  if (seed === undefined) previews.delete(id);
  else previews.set(id, { seed, smooth, bright, grain });
  return {
    id,
    filename: `${id}.jpg`,
    relPath: `${id}.jpg`,
    folder: "F",
    thumbnailBlob: null,
    thumbnailUrl: null,
    width: 4000,
    height: 3000,
    fileSize: 1000,
    mimeType: "image/jpeg",
    rating: 0,
    colorLabel: "none",
    flag: "none",
    keywords: [],
    dateCreated: 0,
    dateImported: 0,
    rotation: 0,
    exif: {},
    ...rest,
  } as CatalogPhoto;
}

/** The fields Safelight 3.3.1 adds to a photo whose file it read again. */
type Reread = { fileRevision?: string; fileModified?: number };

/** As core's api.catalog.contentsRevision, from 3.3.1. */
const coreContentsRevision = ({ fileRevision }: Reread): string | undefined => (fileRevision?.includes(".") ? fileRevision : undefined);

interface Harness {
  catalog: CatalogState;
  ui: AppStore<SortState>;
  calls: { flag: string[][]; flagTo: FlagStatus[] };
  /** A flag the user sets by hand, as the Library's own controls would. */
  userFlag: (id: string, flag: FlagStatus) => void;
}

function setup(
  photos: CatalogPhoto[],
  readPreview = async (id: string): Promise<FakeBlob | null> => previews.get(id) ?? null,
  settings: Record<string, unknown> = {},
  { contentsRevision }: { contentsRevision?: typeof coreContentsRevision } = { contentsRevision: coreContentsRevision },
): Harness {
  const calls = { flag: [] as string[][], flagTo: [] as FlagStatus[] };
  const listeners = new Set<(s: CatalogState, prev: CatalogState) => void>();
  const setPhotos = (next: CatalogPhoto[]) => {
    const prev = { ...catalog };
    catalog.photos = next;
    for (const l of [...listeners]) l(catalog, prev);
  };
  const reflag = (ids: string[], flag: FlagStatus) => {
    const set = new Set(ids);
    setPhotos(catalog.photos.map((p) => (set.has(p.id) ? { ...p, flag } : p)));
  };
  const catalog = {
    photos,
    selectedIds: new Set<string>(),
    activePhotoId: null,
    applyFlag: async (ids: string[], flag: FlagStatus) => {
      calls.flag.push(ids);
      calls.flagTo.push(flag);
      reflag(ids, flag);
    },
    setFlag: async () => {},
    select: () => {},
    selectAll: () => {},
    deselectAll: () => {},
    setActivePhoto: () => {},
  } as unknown as CatalogState;
  const ui = createStore<SortState>((set) => ({
    sortField: "dateCreated",
    sortDirection: "desc",
    setSort: (sortField, sortDirection) => set({ sortField, sortDirection }),
  }));
  const useCatalogStore = {
    getState: () => catalog,
    subscribe: (l: (s: CatalogState, prev: CatalogState) => void) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
  };
  const api = {
    settings: {
      get: <T,>(k: string, fallback: T): T => (k in settings ? (settings[k] as T) : fallback),
      set() {},
      onChange: () => () => {},
    },
    i18n: fakeI18n().i18n,
    stores: { create: createStore, useCatalogStore, useUIStore: ui },
    catalog: { readPreview, contentsRevision },
    registerGridFilter() {},
    registerLibrarySort(c: { compare: (a: CatalogPhoto, b: CatalogPhoto) => number }) {
      sortCompare = c.compare;
    },
  } as unknown as SafelightAPI;
  initScan(api);
  stopFlagWatch?.();
  stopFlagWatch = watchUserFlags();
  clearCache();
  return { catalog, ui, calls, userFlag: (id, flag) => reflag([id], flag) };
}

let stopFlagWatch: (() => void) | null = null;
let sortCompare: ((a: CatalogPhoto, b: CatalogPhoto) => number) | null = null;

test("a genuine identical pair still forms a group", async () => {
  setup([photo({ id: "a", seed: 1 }), photo({ id: "b", seed: 1 }), photo({ id: "c", seed: 2 })]);
  await scan();
  const groups = scanStore().getState().groups;
  assert.equal(groups.length, 1);
  assert.deepEqual([...groups[0].memberIds].sort(), ["a", "b"]);
});

test("photos whose previews core has released still hash and group", async () => {
  const photos = [photo({ id: "a", seed: 4 }), photo({ id: "b", seed: 4 })];
  assert.ok(photos.every((p) => p.thumbnailBlob === null && p.thumbnailUrl === null));
  setup(photos);
  await scan();
  const groups = scanStore().getState().groups;
  assert.equal(groups.length, 1);
  assert.deepEqual([...groups[0].memberIds].sort(), ["a", "b"]);
});

test("a preview that can't be read leaves the photo unhashable, not the scan failed", async () => {
  const photos = [photo({ id: "a", seed: 5 }), photo({ id: "b", seed: 5 }), photo({ id: "c", seed: 5 })];
  setup(photos, async (id) => {
    if (id === "c") throw new Error("gone");
    return previews.get(id) ?? null;
  });
  await scan();
  const s = scanStore().getState();
  assert.ok(!s.status.startsWith("Scan failed"));
  assert.deepEqual(s.groups.map((g) => [...g.memberIds].sort()), [["a", "b"]]);
});

test("a turned photo is fingerprinted again; a released preview URL is not", async () => {
  const photos = [photo({ id: "a", seed: 8 }), photo({ id: "b", seed: 8 })];
  const reads: string[] = [];
  const h = setup(photos, async (id) => {
    reads.push(id);
    return previews.get(id) ?? null;
  });
  await scan();
  assert.equal(scanStore().getState().groups.length, 1);
  h.catalog.photos = [photos[0], { ...photos[1], thumbnailUrl: "blob:released" }];
  reads.length = 0;
  await scan();
  assert.deepEqual(reads, []);
  previews.set("b", { seed: 9 });
  h.catalog.photos = [photos[0], { ...photos[1], rotation: 90 }];
  await scan();
  assert.deepEqual(reads, ["b"]);
  assert.deepEqual(scanStore().getState().groups, []);
});

test("a turn whose preview isn't rewritten yet keeps the fingerprint until it is", async () => {
  const photos = [photo({ id: "a", seed: 10 }), photo({ id: "b", seed: 10 })];
  const reads: string[] = [];
  const h = setup(photos, async (id) => {
    reads.push(id);
    return previews.get(id) ?? null;
  });
  await scan();
  reads.length = 0;
  h.catalog.photos = [photos[0], { ...photos[1], rotation: 90, previewRotation: 0 }];
  await scan();
  assert.deepEqual(reads, []);
  previews.set("b", { seed: 11 });
  h.catalog.photos = [photos[0], { ...photos[1], rotation: 90, previewRotation: 90 }];
  await scan();
  assert.deepEqual(reads, ["b"]);
  assert.deepEqual(scanStore().getState().groups, []);
});

/** Scans two copies of one picture, saves another over b at the same size, scans
 *  again and says which previews that read. */
async function savedAgain(over: Reread, setting?: Parameters<typeof setup>[3]) {
  const photos = [photo({ id: "a", seed: 12 }), photo({ id: "b", seed: 12 })];
  const reads: string[] = [];
  const h = setup(photos, async (id) => (reads.push(id), previews.get(id) ?? null), {}, setting);
  await scan();
  const rescan = async () => {
    reads.length = 0;
    await scan();
    return [...reads];
  };
  previews.set("b", { seed: 13 });
  const save = (fields: Reread) => void (h.catalog.photos = [photos[0], { ...photos[1], ...fields }]);
  save(over);
  return { read: await rescan(), save, rescan };
}

test("a photo saved again at the same size is fingerprinted again, once, and no other", async () => {
  const { read, rescan } = await savedAgain({ fileRevision: "c7028d94d949fde5.mybb2eqc", fileModified: 1 });
  assert.deepEqual(read, ["b"]);
  assert.deepEqual(scanStore().getState().groups, []);
  assert.deepEqual(await rescan(), []);
});

test("a file read again with the same contents keeps its fingerprint", async () => {
  assert.deepEqual((await savedAgain({ fileRevision: "c7028d94d949fde5", fileModified: 1 })).read, []);
});

test("a changed file found on open is fingerprinted once more when its new preview is drawn", async () => {
  const { save, rescan } = await savedAgain({ fileRevision: "size.f03k" });
  save({ fileRevision: "size.f03k", fileModified: 1 });
  assert.deepEqual(await rescan(), ["b"]);
});

test("on a Safelight that can't tell a changed file, a scan works as before", async () => {
  assert.deepEqual((await savedAgain({ fileRevision: "c7028d94d949fde5.mybb2eqc" }, {})).read, []);
});

test("flagging reports the count without instructions", async () => {
  const h = setup([photo({ id: "a", seed: 6 }), photo({ id: "b", seed: 6 })]);
  await scan();
  await flagNonKeepers();
  assert.equal(h.calls.flag.length, 1);
  assert.equal(scanStore().getState().status, "Flagged 1 duplicate as reject.");
});

test("a master and its virtual copy form no group", async () => {
  setup([
    photo({ id: "master", seed: 7 }),
    photo({ id: "copy", seed: 7, copyOf: "master", filename: "master.jpg" }),
  ]);
  await scan();
  assert.deepEqual(scanStore().getState().groups, []);
});

test("a virtual copy never joins its master's duplicate group", async () => {
  setup([
    photo({ id: "master", seed: 3 }),
    photo({ id: "copy", seed: 3, copyOf: "master" }),
    photo({ id: "other", seed: 3 }),
  ]);
  await scan();
  const groups = scanStore().getState().groups;
  assert.equal(groups.length, 1);
  assert.deepEqual([...groups[0].memberIds].sort(), ["master", "other"]);
});

// 5,000 groups of 10 over a 50,000-photo catalogue.
function bigCatalog(): { photos: CatalogPhoto[]; groups: DupGroup[] } {
  const photos: CatalogPhoto[] = [];
  const groups: DupGroup[] = [];
  for (let gi = 0; gi < 5000; gi++) {
    const ids: string[] = [];
    for (let k = 0; k < 10; k++) {
      const id = `g${gi}_${k}`;
      ids.push(id);
      photos.push(photo({ id, flag: k === 1 ? "pick" : k === 2 ? "reject" : "none" }));
    }
    groups.push({ key: `k${gi}`, memberIds: ids, keeperId: ids[0], kinds: ["similar"], bytes: 9000, minDistance: 2 });
  }
  return { photos, groups };
}

const BUDGET_MS = 500;

test("selecting non-keepers across 5k groups stays within budget", () => {
  const { photos, groups } = bigCatalog();
  setup(photos);
  scanStore().setState({ groups });
  const t0 = performance.now();
  selectNonKeepers();
  const ms = performance.now() - t0;
  assert.ok(ms < BUDGET_MS, `selectNonKeepers took ${ms.toFixed(0)} ms`);
});

test("flagging non-keepers across 5k groups stays within budget and spares picks", async () => {
  const { photos, groups } = bigCatalog();
  const h = setup(photos);
  scanStore().setState({ groups });
  const t0 = performance.now();
  await flagNonKeepers();
  const ms = performance.now() - t0;
  assert.ok(ms < BUDGET_MS, `flagNonKeepers took ${ms.toFixed(0)} ms`);
  assert.equal(h.calls.flag[0].length, 5000 * 8);
  assert.ok(!h.calls.flag[0].includes("g0_1"));
});

test("the panel offers no catalogue removal, so the engine carries none", () => {
  assert.equal("removeNonKeepersFromCatalog" in scanModule, false);
});

const BURSTS = { groupBursts: true };
const SONY = { cameraMake: "Sony", cameraModel: "ILCE-7M4" };

test("photos with no camera in their EXIF never form a burst, however close their import times", async () => {
  setup(
    [
      photo({ id: "rw2", seed: 21, filename: "sunset.rw2", dateCreated: 1_000_000 }),
      photo({ id: "png", seed: 22, filename: "chart.png", mimeType: "image/png", dateCreated: 1_000_040 }),
      photo({ id: "jpg", seed: 23, filename: "seal.jpg", dateCreated: 1_000_900 }),
    ],
    undefined,
    BURSTS,
  );
  await scan();
  assert.deepEqual(scanStore().getState().groups, []);
});

test("frames with a camera but no capture time never form a burst", async () => {
  setup(
    [
      photo({ id: "a", seed: 24, exif: SONY, dateCreated: 2_000_000 }),
      photo({ id: "b", seed: 25, exif: SONY, dateCreated: 2_000_500 }),
    ],
    undefined,
    BURSTS,
  );
  await scan();
  assert.deepEqual(scanStore().getState().groups, []);
});

test("frames from one camera within the burst window form a burst", async () => {
  setup(
    [
      photo({ id: "a", seed: 26, exif: { ...SONY, dateTimeOriginal: "2026:06:11 20:33:49" } }),
      photo({ id: "b", seed: 27, exif: { ...SONY, dateTimeOriginal: "2026:06:11 20:33:50" } }),
    ],
    undefined,
    BURSTS,
  );
  await scan();
  const groups = scanStore().getState().groups;
  assert.equal(groups.length, 1);
  assert.ok(groups[0].kinds.includes("burst"));
});

const flagsOf = (h: Harness) => Object.fromEntries(h.catalog.photos.map((p) => [p.id, p.flag]));

test("Undo flags leaves a reject the user set alone", async () => {
  const h = setup([photo({ id: "a", seed: 31 }), photo({ id: "b", seed: 31, flag: "reject" })]);
  await scan();
  assert.equal(scanStore().getState().canUndoFlags, false);
  await clearFlags();
  assert.deepEqual(h.calls.flag, []);
  assert.deepEqual(flagsOf(h), { a: "none", b: "reject" });
});

test("Undo flags puts back only the rejects Flag extras set", async () => {
  const h = setup([
    photo({ id: "a", seed: 32 }),
    photo({ id: "b", seed: 32 }),
    photo({ id: "c", seed: 33 }),
    photo({ id: "d", seed: 33, flag: "reject" }),
  ]);
  await scan();
  await flagNonKeepers();
  assert.equal(scanStore().getState().canUndoFlags, true);
  await clearFlags();
  assert.deepEqual(flagsOf(h), { a: "none", b: "none", c: "none", d: "reject" });
  assert.equal(scanStore().getState().canUndoFlags, false);
  assert.equal(scanStore().getState().status, "Cleared reject flags on 1 photo.");
});

test("Undo flags leaves a photo the user re-flagged after Flag extras as they set it", async () => {
  const h = setup([photo({ id: "a", seed: 34 }), photo({ id: "b", seed: 34 })]);
  await scan();
  await flagNonKeepers();
  const extra = h.catalog.photos.find((p) => p.flag === "reject")!.id;
  h.catalog.photos = h.catalog.photos.map((p) => (p.id === extra ? { ...p, flag: "pick" } : p));
  h.calls.flag.length = 0;
  await clearFlags();
  assert.deepEqual(h.calls.flag, []);
  assert.equal(flagsOf(h)[extra], "pick");
});

test("Undo flags leaves a reject the user cleared and set again by hand", async () => {
  const h = setup([photo({ id: "a", seed: 35 }), photo({ id: "b", seed: 35 })]);
  await scan();
  await flagNonKeepers();
  const extra = h.catalog.photos.find((p) => p.flag === "reject")!.id;
  h.userFlag(extra, "none");
  h.userFlag(extra, "reject");
  h.calls.flag.length = 0;
  await clearFlags();
  assert.deepEqual(h.calls.flag, []);
  assert.equal(flagsOf(h)[extra], "reject");
  assert.equal(scanStore().getState().canUndoFlags, false);
});

test("a same-name PNG and JPEG are not a RAW+JPEG pair", async () => {
  setup([
    photo({ id: "png", seed: 41, filename: "colour-chart.png", mimeType: "image/png" }),
    photo({ id: "jpg", seed: 42, filename: "colour-chart.jpg" }),
  ]);
  await scan();
  assert.deepEqual(scanStore().getState().groups, []);
});

test("an identical same-name PNG and JPEG group as identical, not RAW+JPEG", async () => {
  setup([
    photo({ id: "png", seed: 45, filename: "colour-chart.png", mimeType: "image/png" }),
    photo({ id: "jpg", seed: 45, filename: "colour-chart.jpg" }),
  ]);
  await scan();
  assert.deepEqual(scanStore().getState().groups.map((g) => g.kinds), [["identical"]]);
});

test("a RAW and its same-name JPEG pair up as RAW+JPEG", async () => {
  setup([
    photo({ id: "nef", seed: 43, filename: "_DSC3615.NEF", mimeType: "image/x-nikon-nef" }),
    photo({ id: "jpg", seed: 44, filename: "_DSC3615.JPG" }),
  ]);
  await scan();
  const groups = scanStore().getState().groups;
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].kinds, ["rawjpeg"]);
});

function hashOf(blob: FakeBlob): { h: bigint; c: [number, number, number] } {
  const data = pixels(blob);
  return { h: dHash(toGray(data, SAMPLE), SAMPLE), c: avgColor(data, SAMPLE) };
}

test("at Balanced, unrelated low-detail frames are not grouped as similar", async () => {
  const blobs = Array.from({ length: 300 }, (_, i): FakeBlob => ({ seed: 1000 + i, smooth: 6 }));
  const prints = blobs.map(hashOf);
  let lookalikes = 0;
  for (let i = 0; i < prints.length; i++) {
    for (let j = i + 1; j < prints.length; j++) {
      if (hamming(prints[i].h, prints[j].h) <= 12 && colorDistance(prints[i].c, prints[j].c) <= 48) lookalikes++;
    }
  }
  assert.ok(lookalikes > 0, "no pair shares a gradient hash and average colour, so the test proves nothing");
  setup(blobs.map((b, i) => photo({ id: `s${i}`, ...b })));
  await scan();
  assert.deepEqual(scanStore().getState().groups, []);
});

test("at Balanced, a brightened copy of a low-detail frame still groups", async () => {
  setup([photo({ id: "a", seed: 77, smooth: 6 }), photo({ id: "b", seed: 77, smooth: 6, bright: 30 })]);
  await scan();
  assert.deepEqual(scanStore().getState().groups.map((g) => [...g.memberIds].sort()), [["a", "b"]]);
});

const SORT = "com.safelight.duplicate-detector.sort";

test("choosing the Duplicate group sort while descending turns it ascending, once", () => {
  const h = setup([]);
  const stop = watchSortDirection();
  h.ui.getState().setSort(SORT, "desc");
  assert.equal(h.ui.getState().sortDirection, "asc");
  h.ui.getState().setSort(SORT, "desc");
  assert.equal(h.ui.getState().sortDirection, "desc");
  stop();
  h.ui.getState().setSort("dateCreated", "desc");
  h.ui.getState().setSort(SORT, "desc");
  assert.equal(h.ui.getState().sortDirection, "desc");
});

test("leaving the Duplicate group sort gives back the direction it turned", () => {
  const h = setup([]);
  const stop = watchSortDirection();
  h.ui.getState().setSort("dateImported", "desc");
  h.ui.getState().setSort(SORT, "desc");
  assert.equal(h.ui.getState().sortDirection, "asc");
  h.ui.getState().setSort("dateImported", "asc");
  assert.deepEqual([h.ui.getState().sortField, h.ui.getState().sortDirection], ["dateImported", "desc"]);
  stop();
});

test("a direction the user picks in the Duplicate group sort stays when they leave it", () => {
  const h = setup([]);
  const stop = watchSortDirection();
  h.ui.getState().setSort(SORT, "desc");
  h.ui.getState().setSort(SORT, "desc");
  h.ui.getState().setSort("dateImported", "desc");
  assert.equal(h.ui.getState().sortDirection, "desc");
  h.ui.getState().setSort("filename", "asc");
  h.ui.getState().setSort(SORT, "asc");
  h.ui.getState().setSort("dateImported", "asc");
  assert.equal(h.ui.getState().sortDirection, "asc");
  stop();
});

test("ascending, the Duplicate group order runs each set keeper first, then the rest", async () => {
  const h = setup([photo({ id: "z", seed: 61 }), photo({ id: "a", seed: 52 }), photo({ id: "b", seed: 52 })]);
  registerSort();
  await scan();
  const [group] = scanStore().getState().groups;
  const order = [...h.catalog.photos].sort((x, y) => sortCompare!(x, y)).map((p) => p.id);
  assert.deepEqual(order, [...group.memberIds, "z"]);
});

test("a brightened version of a picture is similar, not identical", async () => {
  setup([photo({ id: "a", seed: 78, smooth: 6 }), photo({ id: "b", seed: 78, smooth: 6, bright: 20 })]);
  await scan();
  const groups = scanStore().getState().groups;
  assert.equal(groups.length, 1);
  assert.equal(hamming(hashOf({ seed: 78, smooth: 6 }).h, hashOf({ seed: 78, smooth: 6, bright: 20 }).h), 0);
  assert.deepEqual(groups[0].kinds, ["similar"]);
});

test("a set holding two copies and an edited version is similar, not identical", async () => {
  setup([
    photo({ id: "a", seed: 79, smooth: 6 }),
    photo({ id: "b", seed: 79, smooth: 6 }),
    photo({ id: "c", seed: 79, smooth: 6, bright: 20 }),
  ]);
  await scan();
  assert.deepEqual(scanStore().getState().groups.map((g) => g.kinds), [["similar"]]);
});

test("copies of one picture are identical", async () => {
  setup([photo({ id: "a", seed: 80, smooth: 6 }), photo({ id: "b", seed: 80, smooth: 6 }), photo({ id: "c", seed: 80, smooth: 6 })]);
  await scan();
  assert.deepEqual(scanStore().getState().groups.map((g) => g.kinds), [["identical"]]);
});

test("Newest keeps the frame with the later capture time, never a later import with none", async () => {
  setup(
    [
      photo({
        id: "nef",
        seed: 81,
        filename: "_DSC3615.NEF",
        mimeType: "image/x-nikon-nef",
        dateCreated: 1_781_922_674_000,
        exif: { dateTimeOriginal: "2026:06:19 10:31:14" },
      }),
      photo({ id: "jpg", seed: 82, filename: "_DSC3615.JPG", dateCreated: 1_796_074_016_210, dateImported: 1_796_074_016_210 }),
    ],
    undefined,
    { keeperRule: "newest", preferRaw: false },
  );
  await scan();
  assert.equal(scanStore().getState().groups[0].keeperId, "nef");
});

test("a re-save whose gradient hash moved by a bit or two is still an identical copy", async () => {
  const original: FakeBlob = { seed: 90, smooth: 6 };
  const resaved: FakeBlob = { seed: 90, smooth: 6, grain: 1 };
  const bits = hamming(hashOf(original).h, hashOf(resaved).h);
  assert.ok(bits > 0 && bits <= 4, `the re-save differs by ${bits} bits, so the test proves nothing`);
  assert.ok(layoutDelta(colorLayout(pixels(original), SAMPLE), colorLayout(pixels(resaved), SAMPLE)) <= 4);
  setup([photo({ id: "a", ...original }), photo({ id: "b", ...resaved })], undefined, { sensitivity: "exact" });
  await scan();
  assert.deepEqual(scanStore().getState().groups.map((g) => g.kinds), [["identical"]]);
});

test("a brightened version whose gradient hash also moved a bit is still similar", async () => {
  const bits = hamming(hashOf({ seed: 90, smooth: 6 }).h, hashOf({ seed: 90, smooth: 6, bright: 20, grain: 1 }).h);
  assert.ok(bits > 0 && bits <= 4, `the version differs by ${bits} bits, so the test proves nothing`);
  setup([photo({ id: "a", seed: 90, smooth: 6 }), photo({ id: "b", seed: 90, smooth: 6, bright: 20, grain: 1 })]);
  await scan();
  assert.deepEqual(scanStore().getState().groups.map((g) => g.kinds), [["similar"]]);
});

test("a new keeper leaves every member where it was in the set", async () => {
  setup([photo({ id: "a", seed: 91 }), photo({ id: "b", seed: 91 }), photo({ id: "c", seed: 91 })]);
  await scan();
  const [before] = scanStore().getState().groups;
  const other = before.memberIds[2];
  setKeeper(before.key, other);
  const [after] = scanStore().getState().groups;
  assert.equal(after.keeperId, other);
  assert.deepEqual(after.memberIds, before.memberIds);
});

test("after a new keeper, the Duplicate group order still runs that keeper first", async () => {
  const h = setup([photo({ id: "a", seed: 92 }), photo({ id: "b", seed: 92 }), photo({ id: "c", seed: 92 })]);
  registerSort();
  await scan();
  const [group] = scanStore().getState().groups;
  const other = group.memberIds[2];
  setKeeper(group.key, other);
  const order = [...h.catalog.photos].sort((x, y) => sortCompare!(x, y)).map((p) => p.id);
  assert.equal(order[0], other);
  assert.deepEqual(order.slice(1), group.memberIds.filter((id) => id !== other));
});

test("a file size keeps its unit on the same line", () => {
  assert.equal(scanModule.formatBytes(43_830_000), "41.8\u00a0MB");
  assert.equal(scanModule.formatBytes(0), "0\u00a0B");
});
