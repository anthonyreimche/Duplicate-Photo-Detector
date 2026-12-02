// Keeper selection — which photo in a duplicate set to keep, and therefore
// which ones to flag. Pure and unit-tested; the engine feeds it lightweight
// photo records and the user's settings.
//
// Whatever the chosen rule, two invariants always hold first: a photo the user
// already flagged "reject" is never kept while a non-rejected sibling exists,
// and a "pick" flag is honoured as an explicit keep vote. Past that the rule
// decides, with a quality cascade (rating → resolution → file size → earliest
// import) as the tiebreak so the result is deterministic.

export type KeeperRule = "best" | "rating" | "largest" | "newest" | "oldest";

export interface PhotoLite {
  id: string;
  filename: string;
  mimeType: string;
  width: number;
  height: number;
  fileSize: number;
  rating: number;
  flag: string;
  /** EXIF capture time, epoch ms; null without one. */
  captured: number | null;
  dateImported: number;
}

// Common camera-RAW extensions. RAW is treated as the higher-value original
// when "prefer RAW" is on (the default) — you keep the negative, cull the JPEG.
const RAW_EXTS = new Set([
  "nef", "nrw", "cr2", "cr3", "crw", "arw", "sr2", "srf", "raf", "rw2", "raw",
  "orf", "pef", "ptx", "srw", "dng", "dcr", "kdc", "mrw", "3fr", "fff", "mef",
  "mos", "erf", "rwl", "iiq", "x3f", "gpr", "cap", "nksc",
]);

export function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i >= 0 ? name.slice(i + 1).toLowerCase() : "";
}

export function isRaw(p: { filename: string; mimeType: string }): boolean {
  if (RAW_EXTS.has(extOf(p.filename))) return true;
  // Decoders sometimes report a generic raw mime; fall back to that.
  const m = (p.mimeType || "").toLowerCase();
  return m.includes("x-") && (m.includes("raw") || m.includes("dng") || m.includes("nef") || m.includes("cr2"));
}

function pixels(p: PhotoLite): number {
  return (p.width || 0) * (p.height || 0);
}

/** Tie-break cascade shared by every rule. Negative → `a` is the better keeper. */
function qualityCascade(a: PhotoLite, b: PhotoLite, preferRaw: boolean): number {
  if (preferRaw) {
    const ai = isRaw(a) ? 0 : 1;
    const bi = isRaw(b) ? 0 : 1;
    if (ai !== bi) return ai - bi;
  }
  if (b.rating !== a.rating) return b.rating - a.rating; // higher rating kept
  if (pixels(b) !== pixels(a)) return pixels(b) - pixels(a); // more pixels kept
  if (b.fileSize !== a.fileSize) return b.fileSize - a.fileSize; // larger file kept
  if (a.dateImported !== b.dateImported) return a.dateImported - b.dateImported; // earlier import kept
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; // stable final tiebreak
}

/** Orders by capture time, newest or oldest first. A photo with no capture time
 *  is neither the newest nor the oldest: its only date is when it was imported. */
function byCapture(a: PhotoLite, b: PhotoLite, newestFirst: boolean): number {
  if (a.captured === null || b.captured === null) {
    return (a.captured === null ? 1 : 0) - (b.captured === null ? 1 : 0);
  }
  return newestFirst ? b.captured - a.captured : a.captured - b.captured;
}

function ruleScore(a: PhotoLite, b: PhotoLite, rule: KeeperRule): number {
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
      return b.rating - a.rating; // "best" leads on rating, then the cascade
  }
}

/** Order a duplicate set best-keeper-first. Does not mutate the input. */
export function rankKeepers(group: PhotoLite[], rule: KeeperRule, preferRaw: boolean): PhotoLite[] {
  return [...group].sort((a, b) => {
    // Invariant 1: keep a non-reject over a reject.
    const ar = a.flag === "reject" ? 1 : 0;
    const br = b.flag === "reject" ? 1 : 0;
    if (ar !== br) return ar - br;
    // Invariant 2: an explicit "pick" outranks an unflagged sibling.
    const ap = a.flag === "pick" ? 0 : 1;
    const bp = b.flag === "pick" ? 0 : 1;
    if (ap !== bp) return ap - bp;

    const byRule = ruleScore(a, b, rule);
    if (byRule !== 0) return byRule;
    return qualityCascade(a, b, preferRaw);
  });
}

/** The id of the photo to keep from a duplicate set. */
export function pickKeeper(group: PhotoLite[], rule: KeeperRule, preferRaw: boolean): string {
  return rankKeepers(group, rule, preferRaw)[0].id;
}
