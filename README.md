# Duplicate Photo Detector

**Reclaim the space your re-imports are eating.** This extension finds the
duplicate and near-duplicate photos hiding in your Safelight Library — the
accidental double-imports, the RAW+JPEG pairs, the burst frames, the "is this
the same shot?" lookalikes — and helps you keep the best of each set and clear
out the rest, without ever touching a file until you say so.

It adds a **Duplicate Photo Detector** panel to the right of the Library (press
**Ctrl+Shift+D** to scan, rebindable under *Preferences ▸ Shortcuts*).

## What it catches

- **Identical copies** — the same image imported twice, or copied between
  folders. Matched by a perceptual fingerprint, so a re-save or a format change
  still counts as a copy, as long as its colours stay where they were. A set is
  marked **Identical** only when every match in it is a copy; one that also
  holds an edited version is marked **Similar**.
- **RAW+JPEG pairs** — shoot RAW+JPEG and you get two files per frame. They're
  grouped as one set so you can keep the negative and drop the JPEG (or the
  reverse). Same-name files with no RAW among them (a PNG and a JPEG) aren't a
  pair; they group only if the pictures match.
- **Near-duplicates** — slightly different exports or edits of the same
  picture (a brighter or warmer version, say), marked **Similar**. Whether a
  crop matches depends on how much it trims and from where: a light crop often
  pairs with its original at **Balanced** or **Loose** (some even at
  **Strict**), a heavier one may match only at **Loose**, and some never match.
  A monochrome version of a colourful photo usually differs too much to match
  on its own; it joins a set only through a closer version that matches both.
- **Bursts** *(optional)* — frames shot in rapid succession on the same camera,
  grouped by timing for fast culling. Only photos whose EXIF records the camera
  and the capture time can be burst frames; a photo without them never joins a
  burst, however close its import time.

## How it works

For every photo it builds a small **dHash** (gradient) fingerprint from the
preview already in your catalogue, then groups photos whose fingerprints are
close. The gradient hash encodes relative lightness, so a re-export, a different
JPEG quality, or a brightness tweak still matches. With the colour guard on (the
default), two photos must also share their overall colour and where their
colours sit in the frame, so low-detail pictures that happen to share a
fingerprint stay apart. Detection runs entirely on
your machine — no RAW re-decode, no indexing service, no network. Fingerprints
are cached for the session, so a re-scan after flagging is quick; a photo whose
file you have since saved again in another app is read anew (from Safelight
3.3.1 even when its size is the same).

The grouping is exact for typical sessions and falls back to locality-sensitive
hashing for very large catalogues, so a folder of tens of thousands of frames
still scans without locking up the UI.

## Reviewing and culling

Each set shows its members side by side with the **keeper** marked. Pick which
rule decides the keeper in Settings:

- **Best** — highest rated, then highest resolution and file size (the default)
- **Highest rated**, **Largest file**, **Newest**, or **Oldest** — Newest and
  Oldest go by the capture time in each photo's EXIF; a photo without one is
  never the newest or the oldest, however recently it was imported
- **Prefer RAW** keeps the negative whenever a set mixes RAW and JPEG

Click any thumbnail (or press **Enter** on it) to make it the keeper instead;
it stays where it is in the set. Press **↗** to open a photo in Develop. The
stars on a thumbnail only show its rating, so a click anywhere on it picks the
keeper; rate photos in the grid. Then act on a whole set, or on everything at
once:

- **Flag extras** marks the non-keepers as **reject** — fully reversible, and it
  drops them straight into the Library's reject filter for a final look before
  you delete.
- **Undo flags** puts back the rejects the Flag extras buttons set. A reject you
  set yourself is left as it is, and so is any photo whose flag you changed
  since, even if you set it back to reject.
- **Select extras** selects every non-keeper in the grid so you can act on them
  with the tools you already use.
- **Only duplicates** hides everything else in the grid, and a new
  **Duplicate group** sort order (Library toolbar) lines each set up together,
  keeper first. Choosing it turns the sort ascending, so the sets come first;
  choosing another sort afterwards gives back the direction you had, unless you
  changed the direction while on Duplicate group.

![A scan finds sets of near-identical photos, and Flag extras marks all but the best of each as rejected.](media/clip-scan.webp)

Nothing is deleted for you. The strongest thing the panel does is flag, which
leaves the files on disk untouched. Deleting is always your call.

## Settings

*Preferences ▸ Extensions ▸ Duplicate Photo Detector*

| Setting | What it does |
| --- | --- |
| **Sensitivity** | How close two photos must look to group (Exact → Loose). Also in the panel. |
| **Hash distance override** | Advanced: set the exact dHash bit threshold instead of a preset. |
| **Group RAW+JPEG pairs** | Pair a RAW with its same-name JPEG. |
| **Group burst frames** | Also group rapid same-camera sequences (with a configurable window), from the camera and capture time in each photo's EXIF. |
| **Match within the same folder only** | Restrict visual/burst matching to one folder at a time. |
| **Colour guard** | Require similar colours, overall and across the frame, before grouping on shape alone. |
| **Keep the…** | Which photo in each set is the keeper. |
| **Prefer RAW as keeper** | Keep the RAW in mixed sets. |

## Languages

From 1.1.0, on Safelight 3.2.11 or newer, the panel, its status lines, the shortcut, the Library sort and Preferences ▸ Duplicate Photo Detector follow Safelight's language: English, French, German, Simplified Chinese and Traditional Chinese. The translations are in `locales/`, keyed by the English text; `en.json` holds only the English plural forms. A status line stays in the language it was set in until the next one.

## Privacy

Everything runs locally over the photos already in your catalogue. No uploads, no
network requests, no data leaves your machine.

## Building & publishing

```sh
npm install
npm run build          # bundles src/ → dist/index.js (esbuild)
npm test               # unit tests for the hashing, clustering, keeper, scan and panel logic
npm run install-local  # build, then copy into Safelight's plugins dir for testing
```

Safelight installs an extension by downloading the repo **as-is** — there is no
build step on the user's machine. So `dist/index.js` must be committed (it is not
gitignored), and you must **rebuild and commit `dist/` before tagging a release**,
or the install will fail with *"Entry bundle dist/index.js not found"*. The
`prepublishOnly` script rebuilds it as a safety net.

---

MIT licensed · by Anthony Reimche
