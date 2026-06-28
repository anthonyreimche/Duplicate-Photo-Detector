// Perceptual hashing primitives — pure, DOM-free, unit-tested.
//
// The engine (scan.ts) draws each photo's import-time thumbnail to a small
// 32×32 canvas and hands the raw RGBA here. From that one buffer we derive two
// 64-bit fingerprints:
//
//   • dHash — gradient (difference) hash. Robust to brightness/exposure shifts
//     and mild colour grading because it encodes *relative* lightness between
//     neighbouring cells, not absolute values. This is the matcher the engine
//     uses, precisely because it survives the re-exports and edits a duplicate
//     usually differs by.
//   • aHash — average hash, provided as a complementary fingerprint. It is
//     brightness-sensitive (a mean threshold), so it is deliberately NOT used to
//     gate matches (that would reject a brightened copy); it's exposed for
//     callers/tests that want a second signal.
//
// Plus an average colour, used as a guard so two structurally-flat frames
// (e.g. a black frame and a white frame, whose gradient hashes can collide)
// aren't merged on hash alone.
//
// Hashes are 64-bit, held as bigint so popcount/XOR stay exact and legible.

export type Hash = bigint;

/** Rec.709 luma of an n×n RGBA buffer → grayscale array of length n*n. */
export function toGray(rgba: ArrayLike<number>, n: number): number[] {
  const out = new Array<number>(n * n);
  for (let i = 0, j = 0; i < n * n; i++, j += 4) {
    out[i] = 0.2126 * rgba[j] + 0.7152 * rgba[j + 1] + 0.0722 * rgba[j + 2];
  }
  return out;
}

/**
 * Area-average resize of a square `srcN`×`srcN` grayscale buffer to `dw`×`dh`.
 * Box filtering (rather than nearest) keeps the hash stable across the slightly
 * different thumbnail sizes/JPEG quantisation the same image can have.
 */
export function boxResize(src: ArrayLike<number>, srcN: number, dw: number, dh: number): number[] {
  const out = new Array<number>(dw * dh).fill(0);
  for (let y = 0; y < dh; y++) {
    const sy0 = Math.floor((y * srcN) / dh);
    const sy1 = Math.max(sy0 + 1, Math.floor(((y + 1) * srcN) / dh));
    for (let x = 0; x < dw; x++) {
      const sx0 = Math.floor((x * srcN) / dw);
      const sx1 = Math.max(sx0 + 1, Math.floor(((x + 1) * srcN) / dw));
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

/** Average hash: 8×8 mean-threshold, MSB-first → 64-bit. */
export function aHash(gray: ArrayLike<number>, srcN: number): Hash {
  const s = boxResize(gray, srcN, 8, 8);
  let mean = 0;
  for (let i = 0; i < 64; i++) mean += s[i];
  mean /= 64;
  let h = 0n;
  for (let i = 0; i < 64; i++) h = (h << 1n) | (s[i] >= mean ? 1n : 0n);
  return h;
}

/** Difference hash: 9×8 grid, compare each cell to its right neighbour → 64-bit. */
export function dHash(gray: ArrayLike<number>, srcN: number): Hash {
  const s = boxResize(gray, srcN, 9, 8);
  let h = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      h = (h << 1n) | (s[y * 9 + x] < s[y * 9 + x + 1] ? 1n : 0n);
    }
  }
  return h;
}

/** Mean R/G/B (0..255) of an n×n RGBA buffer. */
export function avgColor(rgba: ArrayLike<number>, n: number): [number, number, number] {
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

/** Number of set bits in a (non-negative) 64-bit bigint. */
export function popcount(x: Hash): number {
  let c = 0;
  let v = x;
  while (v > 0n) {
    v &= v - 1n;
    c++;
  }
  return c;
}

/** Hamming distance between two 64-bit hashes (0 = identical, 64 = opposite). */
export function hamming(a: Hash, b: Hash): number {
  return popcount(a ^ b);
}

/** Largest per-channel difference between two average colours (0..255). */
export function colorDistance(a: [number, number, number], b: [number, number, number]): number {
  return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
}
