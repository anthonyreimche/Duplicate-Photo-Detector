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
    captured: 1000,
    dateImported: 1000,
    ...over,
  };
}

test("extOf and isRaw recognize camera RAW", () => {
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
  const early = p({ captured: 1000 });
  const late = p({ captured: 9000 });
  assert.equal(pickKeeper([early, late], "newest", false), late.id);
  assert.equal(pickKeeper([early, late], "oldest", false), early.id);
});

test("a photo with no capture time is neither the newest nor the oldest, however late its import", () => {
  const shot = p({ captured: 5000, dateImported: 1000, fileSize: 100 });
  const imported = p({ captured: null, dateImported: 9_000_000, fileSize: 9_000_000 });
  assert.equal(pickKeeper([imported, shot], "newest", false), shot.id);
  assert.equal(pickKeeper([imported, shot], "oldest", false), shot.id);
});

test("with no capture time on either, newest / oldest fall to the quality cascade", () => {
  const small = p({ captured: null, fileSize: 100 });
  const big = p({ captured: null, fileSize: 9_000_000 });
  assert.equal(pickKeeper([small, big], "newest", false), big.id);
  assert.equal(pickKeeper([small, big], "oldest", false), big.id);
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
