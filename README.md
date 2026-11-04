# Duplicate Photo Detector

**Reclaim the space your re-imports are eating.** This extension finds the
duplicate and near-duplicate photos hiding in your SafeLight Library — the
accidental double-imports, the RAW+JPEG pairs, the burst frames, the "is this
the same shot?" lookalikes — and helps you keep the best of each set and clear
out the rest, without ever touching a file until you say so.

It adds a **Duplicates** panel to the right of the Library (press **Ctrl+Shift+D**
to scan, rebindable under *Preferences ▸ Shortcuts*).

## What it catches

- **Identical copies** — the same image imported twice, or copied between
  folders. Matched by a perceptual fingerprint, so a re-save or a format change
  still counts.
- **RAW+JPEG pairs** — shoot RAW+JPEG and you get two files per frame. They're
  grouped as one set so you can keep the negative and drop the JPEG (or the
  reverse).
- **Near-duplicates** — slightly different exports, crops, or edits of the same
  picture.
- **Bursts** *(optional)* — frames shot in rapid succession on the same camera,
  grouped by timing for fast culling.

## How it works

For every photo it builds a small **dHash** (gradient) fingerprint from the
preview already in your catalogue, then groups photos whose fingerprints are
close. The gradient hash encodes relative lightness, so a re-export, a different
JPEG quality, or a brightness tweak still matches. Detection runs entirely on
your machine — no RAW re-decode, no indexing service, no network. Fingerprints
are cached for the session, so a re-scan after flagging is quick.

The grouping is exact for typical sessions and falls back to locality-sensitive
hashing for very large catalogues, so a folder of tens of thousands of frames
still scans without locking up the UI.

## Reviewing and culling

Each set shows its members side by side with the **keeper** marked. Pick which
rule decides the keeper in Settings:

- **Best** — highest rated, then highest resolution and file size (the default)
- **Highest rated**, **Largest file**, **Newest**, or **Oldest**
- **Prefer RAW** keeps the negative whenever a set mixes RAW and JPEG

Click any thumbnail to make it the keeper instead, or **↗** to open it in
Develop. Then act on a whole set, or on everything at once:

- **Flag extras** marks the non-keepers as **reject** — fully reversible, and it
  drops them straight into the Library's reject filter for a final look before
  you delete.
- **Select extras** selects every non-keeper in the grid so you can act on them
  with the tools you already use.
- **Only duplicates** hides everything else in the grid, and a new
  **Duplicate group** sort order (Library toolbar) lines each set up together.

Nothing is deleted for you. The strongest thing the panel does is flag, or
optionally remove photos from the catalogue — which leaves the files on disk
untouched. Deleting is always your call.

## Settings

*Preferences ▸ Extensions ▸ Duplicate Photo Detector*

| Setting | What it does |
| --- | --- |
| **Sensitivity** | How close two photos must look to group (Exact → Loose). Also in the panel. |
| **Hash distance override** | Advanced: set the exact dHash bit threshold instead of a preset. |
| **Group RAW+JPEG pairs** | Pair a RAW with its same-name JPEG. |
| **Group burst frames** | Also group rapid same-camera sequences (with a configurable window). |
| **Match within the same folder only** | Restrict visual/burst matching to one folder at a time. |
| **Colour guard** | Require similar average colour before grouping on shape alone. |
| **Keep the…** | Which photo in each set is the keeper. |
| **Prefer RAW as keeper** | Keep the RAW in mixed sets. |

## Privacy

Everything runs locally over the photos already in your catalogue. No uploads, no
network requests, no data leaves your machine.

## Building & publishing

```sh
npm install
npm run build          # bundles src/ → dist/index.js (esbuild)
npm test               # unit tests for the hashing, clustering and keeper logic
npm run install-local  # build, then copy into SafeLight's plugins dir for testing
```

SafeLight installs an extension by downloading the repo **as-is** — there is no
build step on the user's machine. So `dist/index.js` must be committed (it is not
gitignored), and you must **rebuild and commit `dist/` before tagging a release**,
or the install will fail with *"Entry bundle dist/index.js not found"*. The
`prepublishOnly` script rebuilds it as a safety net.

---

MIT licensed · by Anthony Reimche
