// Run: node --experimental-strip-types --test src/keeper.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { isRaw, extOf, pickKeeper, type PhotoLite } from "./keeper.ts";

let seq = 0;
function p(over: Partial<PhotoLite>): PhotoLite {
  return {
    id: "id" + seq++,
    filename: "IMG.jpg",
    mimeType: "image/jpeg",
    width: 4000,
    height: 3000,
    fileSize: 1_000_000,
    rating: 0,
    flag: "none",
    dateCreated: 1000,
    dateImported: 1000,
    ...over,
  };
}

test("extOf and isRaw recognise camera RAW", () => {
  assert.equal(extOf("DSC_0001.NEF"), "nef");
  assert.equal(extOf("noext"), "");
  assert.ok(isRaw({ filename: "a.cr3", mimeType: "" }));
  assert.ok(isRaw({ filename: "a.dng", mimeType: "" }));
  assert.ok(isRaw({ filename: "weird", mimeType: "image/x-adobe-dng" }));
  assert.ok(!isRaw({ filename: "a.jpg", mimeType: "image/jpeg" }));
});

test("rule 'largest' keeps the biggest file", () => {
  const small = p({ fileSize: 1_000_000 });
  const big = p({ fileSize: 9_000_000 });
  assert.equal(pickKeeper([small, big], "largest", false), big.id);
});

test("a reject is never kept while a non-reject sibling exists", () => {
  const rejectedHuge = p({ flag: "reject", fileSize: 50_000_000 });
  const normalSmall = p({ fileSize: 500_000 });
  assert.equal(pickKeeper([rejectedHuge, normalSmall], "largest", false), normalSmall.id);
});

test("an explicit pick outranks unflagged siblings", () => {
  const picked = p({ flag: "pick", fileSize: 100 });
  const bigger = p({ fileSize: 9_000_000 });
  assert.equal(pickKeeper([bigger, picked], "largest", false), picked.id);
});

test("rule 'rating' keeps the highest rated", () => {
  const a = p({ rating: 2 });
  const b = p({ rating: 5 });
  const c = p({ rating: 4 });
  assert.equal(pickKeeper([a, b, c], "rating", false), b.id);
});

test("newest / oldest use capture date", () => {
  const early = p({ dateCreated: 1000 });
  const late = p({ dateCreated: 9000 });
  assert.equal(pickKeeper([early, late], "newest", false), late.id);
  assert.equal(pickKeeper([early, late], "oldest", false), early.id);
});

test("preferRaw keeps the RAW when other signals tie", () => {
  const jpg = p({ filename: "shot.jpg", mimeType: "image/jpeg" });
  const raw = p({ filename: "shot.nef", mimeType: "image/x-nikon-nef" });
  assert.equal(pickKeeper([jpg, raw], "best", true), raw.id);
  // With preferRaw off and everything else equal, the tiebreak is deterministic
  // (earliest import, then id) — not necessarily the RAW.
  const pick = pickKeeper([jpg, raw], "best", false);
  assert.ok(pick === jpg.id || pick === raw.id);
});

test("quality cascade prefers more resolution, then file size", () => {
  const lowRes = p({ width: 2000, height: 1500, fileSize: 9_000_000 });
  const highRes = p({ width: 6000, height: 4000, fileSize: 1_000_000 });
  assert.equal(pickKeeper([lowRes, highRes], "best", false), highRes.id);

  const sameResSmall = p({ width: 4000, height: 3000, fileSize: 1_000_000 });
  const sameResLarge = p({ width: 4000, height: 3000, fileSize: 8_000_000 });
  assert.equal(pickKeeper([sameResSmall, sameResLarge], "best", false), sameResLarge.id);
});
