// Grouping toolkit — pure, unit-tested.
//
// Duplicate detection is a graph problem: each photo is a node, each "these two
// are duplicates" decision is an edge, and a duplicate *set* is a connected
// component. The engine (scan.ts) decides which pairs are edges (visual hash
// distance, RAW+JPEG siblings, burst timing); this module provides the
// union-find that turns those edges into components, plus the LSH banding used
// to find visual candidate pairs without an O(n²) sweep on large catalogues.

import type { Hash } from "./hash";

/** Disjoint-set union (path halving + union by rank). */
export class UnionFind {
  private parent: number[];
  private rank: number[];

  constructor(n: number) {
    this.parent = new Array<number>(n);
    this.rank = new Array<number>(n).fill(0);
    for (let i = 0; i < n; i++) this.parent[i] = i;
  }

  find(i: number): number {
    let x = i;
    while (this.parent[x] !== x) {
      this.parent[x] = this.parent[this.parent[x]]; // path halving
      x = this.parent[x];
    }
    return x;
  }

  union(a: number, b: number): void {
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
  components(): number[][] {
    const map = new Map<number, number[]>();
    for (let i = 0; i < this.parent.length; i++) {
      const r = this.find(i);
      const list = map.get(r);
      if (list) list.push(i);
      else map.set(r, [i]);
    }
    return [...map.values()];
  }
}

// LSH banding: split a 64-bit hash into 8 bands of 8 bits. By the pigeonhole
// principle, two hashes within Hamming distance ≤ 7 must agree on at least one
// whole band, so bucketing by band key never misses a near-exact pair. Looser
// thresholds can miss some pairs — which is why scan.ts only uses banding above
// a catalogue-size cap and does an exact all-pairs sweep below it.
export const BAND_COUNT = 8;
const BAND_BITS = 8;
const BAND_MASK = (1n << BigInt(BAND_BITS)) - 1n;

/** The 8 band keys of a hash, each namespaced by band index to avoid collisions. */
export function bandKeys(h: Hash): string[] {
  const keys = new Array<string>(BAND_COUNT);
  for (let i = 0; i < BAND_COUNT; i++) {
    const band = (h >> BigInt(i * BAND_BITS)) & BAND_MASK;
    keys[i] = i + ":" + band.toString(36);
  }
  return keys;
}

/**
 * Bucket item indices by shared band key. Two items appear together in at least
 * one bucket iff they share a band — the candidate set for verification. Items
 * with `null` hashes (unhashable photos) are skipped.
 */
export function bandBuckets(hashes: (Hash | null)[]): Map<string, number[]> {
  const buckets = new Map<string, number[]>();
  for (let i = 0; i < hashes.length; i++) {
    const h = hashes[i];
    if (h === null) continue;
    for (const key of bandKeys(h)) {
      const list = buckets.get(key);
      if (list) list.push(i);
      else buckets.set(key, [i]);
    }
  }
  return buckets;
}
