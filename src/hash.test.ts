// Run: node --experimental-strip-types --test src/hash.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  toGray,
  boxResize,
  aHash,
  dHash,
  avgColor,
  popcount,
  hamming,
  colorDistance,
  colorLayout,
  layoutDistance,
  layoutDelta,
} from "./hash.ts";

const FULL64 = (1n << 64n) - 1n;

/** Build an n×n RGBA buffer from a per-pixel [r,g,b] function. */
function buf(n: number, fn: (x: number, y: number) => [number, number, number]): Uint8ClampedArray {
  const a = new Uint8ClampedArray(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const [r, g, b] = fn(x, y);
      const o = (y * n + x) * 4;
      a[o] = r;
      a[o + 1] = g;
      a[o + 2] = b;
      a[o + 3] = 255;
    }
  }
  return a;
}

test("popcount counts set bits", () => {
  assert.equal(popcount(0n), 0);
  assert.equal(popcount(0xffn), 8);
  assert.equal(popcount(1n << 63n), 1);
  assert.equal(popcount(FULL64), 64);
});

test("hamming is zero for equal, 64 for opposite", () => {
  assert.equal(hamming(0x1234n, 0x1234n), 0);
  assert.equal(hamming(0n, FULL64), 64);
  assert.equal(hamming(0b1010n, 0b0110n), 2);
});

test("toGray maps white→255 and black→0", () => {
  const white = toGray([255, 255, 255, 255], 1);
  const black = toGray([0, 0, 0, 255], 1);
  assert.ok(Math.abs(white[0] - 255) < 0.5);
  assert.equal(black[0], 0);
});

test("boxResize averages a 2×2 to a single value", () => {
  const out = boxResize([0, 100, 200, 300], 2, 1, 1);
  assert.equal(out.length, 1);
  assert.equal(out[0], 150);
});

test("dHash of a left→right brightness ramp is all ones", () => {
  // Every cell is darker than its right neighbour's source, so each diff bit set.
  const ramp = buf(32, (x) => [x * 8, x * 8, x * 8]);
  const gray = toGray(ramp, 32);
  assert.equal(dHash(gray, 32), FULL64);
});

test("dHash of a reversed ramp is all zeros (opposite of the ramp)", () => {
  const ramp = buf(32, (x) => [(31 - x) * 8, (31 - x) * 8, (31 - x) * 8]);
  const gray = toGray(ramp, 32);
  assert.equal(dHash(gray, 32), 0n);
  // …and the two are maximally far apart.
  const fwd = dHash(toGray(buf(32, (x) => [x * 8, x * 8, x * 8]), 32), 32);
  assert.equal(hamming(fwd, dHash(gray, 32)), 64);
});

test("identical images hash identically; small noise stays close", () => {
  const base = buf(32, (x, y) => [(x * 5) & 255, (y * 5) & 255, 128]);
  const g1 = toGray(base, 32);
  const g2 = toGray(base, 32);
  assert.equal(dHash(g1, 32), dHash(g2, 32));
  assert.equal(aHash(g1, 32), aHash(g2, 32));

  // Perturb a few pixels slightly — the gradient hash should barely move.
  const noisy = Uint8ClampedArray.from(base);
  for (let i = 0; i < noisy.length; i += 4 * 37) noisy[i] = Math.min(255, noisy[i] + 6);
  assert.ok(hamming(dHash(g1, 32), dHash(toGray(noisy, 32), 32)) <= 6);
});

test("aHash of a half-bright image is neither empty nor full", () => {
  const img = buf(32, (x) => [x < 16 ? 20 : 230, x < 16 ? 20 : 230, x < 16 ? 20 : 230]);
  const h = aHash(toGray(img, 32), 32);
  assert.ok(h !== 0n && h !== FULL64);
});

test("avgColor and colorDistance", () => {
  const red = buf(8, () => [255, 0, 0]);
  assert.deepEqual(avgColor(red, 8).map(Math.round), [255, 0, 0]);
  assert.equal(colorDistance([255, 0, 0], [0, 0, 0]), 255);
  assert.equal(colorDistance([10, 20, 30], [12, 20, 33]), 3);
});

test("colorLayout is the mean colour of each cell of a 4×4 grid", () => {
  const leftRed = buf(32, (x) => (x < 16 ? [255, 0, 0] : [0, 0, 255]));
  const layout = colorLayout(leftRed, 32);
  assert.equal(layout.length, 4 * 4 * 3);
  assert.deepEqual(layout.slice(0, 3), [255, 0, 0]);
  assert.deepEqual(layout.slice(9, 12), [0, 0, 255]);
});

test("layoutDistance ignores an overall colour shift but not colours that moved", () => {
  const split = buf(32, (x) => (x < 16 ? [200, 60, 60] : [60, 60, 200]));
  const brighter = buf(32, (x) => (x < 16 ? [230, 90, 90] : [90, 90, 230]));
  const swapped = buf(32, (x) => (x < 16 ? [60, 60, 200] : [200, 60, 60]));
  assert.equal(layoutDistance(colorLayout(split, 32), colorLayout(brighter, 32)), 0);
  assert.equal(layoutDistance(colorLayout(split, 32), colorLayout(swapped, 32)), 140);
});

test("layoutDelta counts a whole-frame shift that layoutDistance takes out", () => {
  const base = buf(32, (x, y) => [x * 4, y * 4, 128]);
  const warmer = buf(32, (x, y) => [x * 4 + 12, y * 4, 128]);
  const a = colorLayout(base, 32);
  const b = colorLayout(warmer, 32);
  assert.equal(layoutDistance(a, b), 0);
  assert.equal(layoutDelta(a, b), 12);
  assert.equal(layoutDelta(a, a), 0);
  assert.equal(layoutDelta([], a), Infinity);
});
