// Run: node --experimental-strip-types --test src/scan.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  initScan,
  scan,
  scanStore,
  selectNonKeepers,
  flagNonKeepers,
  removeNonKeepersFromCatalog,
  clearCache,
  type DupGroup,
} from "./scan.ts";
import type { CatalogPhoto, CatalogStoreState, SafelightAPI, StateCreator, StoreApi } from "./safelight";

const SAMPLE = 32;

// A thumbnail "blob" whose pixels are derived from its seed: equal seeds give
// identical previews, different seeds give unrelated noise.
interface FakeBlob {
  seed: number;
}

function pixels(seed: number): Uint8ClampedArray {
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
  seed = 0;
  getContext() {
    return {
      drawImage: (bmp: FakeBlob) => {
        this.seed = bmp.seed;
      },
      getImageData: () => ({ data: pixels(this.seed) }),
    };
  }
}

const g = globalThis as Record<string, unknown>;
g.createImageBitmap = async (blob: FakeBlob) => ({ seed: blob.seed, close() {} });
g.OffscreenCanvas = FakeCanvas;

function createStore<T>(init: StateCreator<T>): StoreApi<T> {
  let state: T;
  const set = (partial: Partial<T> | ((s: T) => Partial<T>)) => {
    const next = typeof partial === "function" ? partial(state) : partial;
    state = { ...state, ...next };
  };
  state = init(set, () => state);
  const api = (() => state) as StoreApi<T>;
  api.getState = () => state;
  api.setState = set;
  api.subscribe = () => () => {};
  return api;
}

let seq = 0;
function photo(over: Partial<CatalogPhoto> & { seed?: number } = {}): CatalogPhoto {
  const id = over.id ?? `p${seq++}`;
  const { seed, ...rest } = over;
  return {
    id,
    filename: `${id}.jpg`,
    relPath: `${id}.jpg`,
    folder: "F",
    thumbnailBlob: seed === undefined ? null : (({ seed }) as unknown as Blob),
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
    exif: {},
    ...rest,
  } as CatalogPhoto;
}

interface DialogCall {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: "default" | "danger";
}

interface Harness {
  catalog: CatalogStoreState;
  calls: { flag: string[][]; removed: string[][]; dialogs: DialogCall[] };
}

/** `answers` are the confirmDialog results, in order; a dialogue past the end confirms. */
function setup(photos: CatalogPhoto[], answers: boolean[] = []): Harness {
  const calls = { flag: [] as string[][], removed: [] as string[][], dialogs: [] as DialogCall[] };
  const catalog = {
    photos,
    selectedIds: new Set<string>(),
    activePhotoId: null,
    applyFlag: async (ids: string[]) => {
      calls.flag.push(ids);
    },
    setFlag: async () => {},
    select: () => {},
    selectAll: () => {},
    deselectAll: () => {},
    setActivePhoto: () => {},
    removePhotos: async (ids: string[]) => {
      calls.removed.push(ids);
    },
  } as CatalogStoreState;
  const api = {
    settings: { get: <T,>(_k: string, fallback: T) => fallback, set() {}, onChange: () => () => {} },
    stores: { create: createStore, useCatalogStore: { getState: () => catalog } },
    registerGridFilter() {},
    registerLibrarySort() {},
    ui: {
      confirmDialog: async (options: DialogCall) => {
        calls.dialogs.push(options);
        return answers[calls.dialogs.length - 1] ?? true;
      },
    },
  } as unknown as SafelightAPI;
  initScan(api);
  clearCache();
  return { catalog, calls };
}

test("a genuine identical pair still forms a group", async () => {
  setup([photo({ id: "a", seed: 1 }), photo({ id: "b", seed: 1 }), photo({ id: "c", seed: 2 })]);
  await scan();
  const groups = scanStore().getState().groups;
  assert.equal(groups.length, 1);
  assert.deepEqual([...groups[0].memberIds].sort(), ["a", "b"]);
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

test("removing non-keepers across 5k groups stays within budget", async () => {
  const { photos, groups } = bigCatalog();
  const h = setup(photos);
  scanStore().setState({ groups });
  const t0 = performance.now();
  await removeNonKeepersFromCatalog();
  const ms = performance.now() - t0;
  assert.ok(ms < BUDGET_MS, `removeNonKeepersFromCatalog took ${ms.toFixed(0)} ms`);
  assert.equal(h.calls.removed[0].length, 5000 * 9);
  assert.deepEqual(scanStore().getState().groups, []);
});

// A master that is a non-keeper takes its virtual copies with it when removed.
function copyCase(): { photos: CatalogPhoto[]; groups: DupGroup[] } {
  const photos = [
    photo({ id: "keep", filename: "IMG_1.jpg" }),
    photo({ id: "master", filename: "IMG_1-2.jpg" }),
    photo({ id: "copyA", filename: "IMG_1-2.jpg", copyOf: "master" }),
    photo({ id: "copyB", filename: "IMG_1-2.jpg", copyOf: "master" }),
    photo({ id: "keep2", filename: "IMG_9.jpg" }),
    photo({ id: "plain", filename: "IMG_9-2.jpg" }),
  ];
  const group = (key: string, memberIds: string[]): DupGroup => ({
    key,
    memberIds,
    keeperId: memberIds[0],
    kinds: ["identical"],
    bytes: 1000,
    minDistance: 0,
  });
  return { photos, groups: [group("g1", ["keep", "master"]), group("g2", ["keep2", "plain"])] };
}

test("removing a master with virtual copies names them and can include them", async () => {
  const { photos, groups } = copyCase();
  const h = setup(photos, [true, true]);
  scanStore().setState({ groups });
  await removeNonKeepersFromCatalog();
  assert.equal(h.calls.dialogs.length, 2);
  assert.match(h.calls.dialogs[0].message, /IMG_1-2.jpg.*2 virtual copies/);
  assert.match(h.calls.dialogs[1].message, /2 duplicates and 2 virtual copies/);
  assert.equal(h.calls.dialogs[1].variant, "danger");
  assert.deepEqual(h.calls.removed, [["master", "plain"]]);
});

test("removing duplicates can skip masters that have virtual copies", async () => {
  const { photos, groups } = copyCase();
  const h = setup(photos, [false, true]);
  scanStore().setState({ groups });
  await removeNonKeepersFromCatalog();
  assert.match(h.calls.dialogs[1].message, /1 duplicate from/);
  assert.deepEqual(h.calls.removed, [["plain"]]);
  assert.deepEqual(scanStore().getState().groups.map((g) => g.key), ["g1"]);
});

test("cancelling the removal removes nothing", async () => {
  const { photos, groups } = copyCase();
  const h = setup(photos.filter((p) => !p.copyOf), [false]);
  scanStore().setState({ groups });
  await removeNonKeepersFromCatalog();
  assert.equal(h.calls.dialogs.length, 1);
  assert.deepEqual(h.calls.removed, []);
});
