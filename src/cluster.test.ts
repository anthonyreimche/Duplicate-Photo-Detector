// Run: node --experimental-strip-types --test src/cluster.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { UnionFind, bandKeys, bandBuckets, BAND_COUNT } from "./cluster.ts";

test("UnionFind merges transitively into components", () => {
  const uf = new UnionFind(6);
  uf.union(0, 1);
  uf.union(2, 3);
  uf.union(1, 2); // bridges the two pairs
  const comps = uf.components().map((c) => c.slice().sort((a, b) => a - b));
  const big = comps.find((c) => c.length === 4);
  assert.deepEqual(big, [0, 1, 2, 3]);
  // 4 and 5 stay singletons.
  assert.equal(comps.filter((c) => c.length === 1).length, 2);
});

test("UnionFind find is stable within a component", () => {
  const uf = new UnionFind(4);
  uf.union(0, 1);
  uf.union(1, 2);
  assert.equal(uf.find(0), uf.find(2));
  assert.notEqual(uf.find(0), uf.find(3));
});

test("bandKeys returns BAND_COUNT deterministic keys", () => {
  const a = 0x0123456789abcdefn;
  const k1 = bandKeys(a);
  const k2 = bandKeys(a);
  assert.equal(k1.length, BAND_COUNT);
  assert.deepEqual(k1, k2);
  // Distinct bytes ⇒ distinct (index-namespaced) keys here.
  assert.equal(new Set(k1).size, BAND_COUNT);
});

test("bandBuckets groups identical hashes and skips nulls", () => {
  const buckets = bandBuckets([0xabcdn, 0xabcdn, null, 0x0n]);
  // The two identical hashes co-occur in every one of their bands.
  let shared = 0;
  for (const idxs of buckets.values()) {
    if (idxs.includes(0) && idxs.includes(1)) shared++;
  }
  assert.equal(shared, BAND_COUNT);
  // The null (index 2) never appears.
  for (const idxs of buckets.values()) assert.ok(!idxs.includes(2));
});

test("pigeonhole: hashes within Hamming ≤7 share at least one band", () => {
  // 'a' has 8 distinct bytes. Flip one bit in 7 of the 8 bytes (7 bits total) —
  // one whole byte/band is left untouched, so the two must share that band.
  const a = 0x0123456789abcdefn;
  let b = a;
  for (let byte = 0; byte < 7; byte++) {
    b ^= 1n << BigInt(byte * 8); // flip the low bit of byte `byte`
  }
  assert.equal(hammingBig(a, b), 7);
  const inter = bandKeys(a).filter((k) => bandKeys(b).includes(k));
  assert.ok(inter.length >= 1, "near hashes must collide in ≥1 band");
});

function hammingBig(a: bigint, b: bigint): number {
  let x = a ^ b;
  let c = 0;
  while (x > 0n) {
    x &= x - 1n;
    c++;
  }
  return c;
}
