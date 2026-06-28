// Duplicate Photo Detector — entry + Library panel.
//
// Bundled with esbuild (`npm run build`): JSX compiles to h(...) calls and React
// comes from api.react at activate() time — never bundle your own copy. All the
// detection/keeper/action logic lives in the sibling modules; this file is the
// registration glue and the panel UI.

import type { SafelightAPI, CatalogPhoto } from "./safelight";
import type { DupGroup, GroupKind } from "./scan";
import {
  initScan,
  scanStore,
  scan,
  registerSort,
  toggleShowOnlyDuplicates,
  setKeeper,
  flagNonKeepers,
  clearFlags,
  selectNonKeepers,
  removeNonKeepersFromCatalog,
  openInDevelop,
  configChangedSinceScan,
  clearCache,
  formatBytes,
} from "./scan";

const ID = "com.safelight.duplicate-detector";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let api: SafelightAPI = null as any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let React: any = null;

/** esbuild JSX factory (jsxFactory "h"). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function h(type: any, props?: any, ...children: any[]): any {
  return React.createElement(type, props, ...children);
}

const cat = () => api.stores.useCatalogStore;

/** Flat inline-style object (we never import React's own CSSProperties type). */
type CSS = { [k: string]: string | number };

// ── Sensitivity presets shown in the panel (mirror scan.ts) ──────────────────
const SENSITIVITY = [
  { value: "exact", label: "Exact", hint: "Only near-identical copies and re-imports" },
  { value: "strict", label: "Strict", hint: "Very close matches" },
  { value: "balanced", label: "Balanced", hint: "Recommended — catches most near-duplicates" },
  { value: "loose", label: "Loose", hint: "Aggressive — may include lookalikes" },
];

const KIND_META: Record<GroupKind, { label: string; color: string }> = {
  identical: { label: "Identical", color: "var(--color-flag-reject, #e06666)" },
  similar: { label: "Similar", color: "var(--color-accent)" },
  burst: { label: "Burst", color: "var(--color-label-yellow, #d6b13a)" },
  rawjpeg: { label: "RAW+JPEG", color: "var(--color-label-green, #5aa463)" },
};

// ── Styles (inline, on theme CSS vars — runtime bundles aren't Tailwind-scanned) ─
const S: Record<string, CSS> = {
  wrap: { padding: "10px", display: "flex", flexDirection: "column", gap: "10px", fontSize: "11px", color: "var(--color-text-primary)", userSelect: "none" },
  scanBtn: { width: "100%", padding: "7px 8px", background: "var(--color-accent)", border: "1px solid var(--color-accent)", borderRadius: "4px", color: "#fff", cursor: "pointer", font: "inherit", fontWeight: 600 },
  barOuter: { height: "3px", background: "var(--color-surface-3)", borderRadius: "2px", overflow: "hidden" },
  seg: { display: "flex", border: "1px solid var(--color-border)", borderRadius: "3px", overflow: "hidden" },
  segBtn: { flex: 1, padding: "4px 2px", background: "var(--color-surface-2)", border: "none", borderRight: "1px solid var(--color-border)", color: "var(--color-text-secondary)", cursor: "pointer", font: "inherit", fontSize: "10px" },
  segOn: { background: "var(--color-accent)", color: "#fff" },
  rowLabel: { fontSize: "10px", textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--color-text-secondary)", display: "flex", justifyContent: "space-between", alignItems: "center" },
  link: { cursor: "pointer", color: "var(--color-accent)", background: "none", border: "none", font: "inherit", fontSize: "10px", padding: 0 },
  status: { color: "var(--color-text-secondary)", minHeight: "13px", lineHeight: 1.4 },
  actionRow: { display: "flex", flexWrap: "wrap", gap: "5px" },
  btn: { padding: "4px 7px", background: "var(--color-surface-3)", border: "1px solid var(--color-border)", borderRadius: "3px", color: "var(--color-text-primary)", cursor: "pointer", font: "inherit", fontSize: "10px" },
  groups: { display: "flex", flexDirection: "column", gap: "8px", overflowY: "auto" },
  card: { border: "1px solid var(--color-border-subtle)", borderRadius: "5px", padding: "7px", background: "var(--color-surface-1)", display: "flex", flexDirection: "column", gap: "6px" },
  cardHead: { display: "flex", alignItems: "center", gap: "5px", flexWrap: "wrap" },
  badge: { fontSize: "9px", padding: "1px 5px", borderRadius: "8px", color: "#fff", fontWeight: 600, whiteSpace: "nowrap" },
  strip: { display: "flex", gap: "6px", flexWrap: "wrap" },
  tile: { position: "relative", width: "72px", cursor: "pointer", display: "flex", flexDirection: "column", gap: "2px" },
  thumbBox: { position: "relative", width: "72px", height: "72px", borderRadius: "3px", overflow: "hidden", background: "var(--color-surface-3)", display: "flex", alignItems: "center", justifyContent: "center", border: "2px solid transparent" },
  thumbImg: { width: "100%", height: "100%", objectFit: "cover", display: "block" },
  tileName: { fontSize: "9px", color: "var(--color-text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  keepTag: { position: "absolute", top: "2px", left: "2px", background: "var(--color-accent)", color: "#fff", fontSize: "8px", fontWeight: 700, padding: "1px 4px", borderRadius: "3px", letterSpacing: "0.04em" },
  openBtn: { position: "absolute", top: "2px", right: "2px", background: "rgba(0,0,0,0.55)", color: "#fff", border: "none", borderRadius: "3px", fontSize: "10px", lineHeight: 1, padding: "2px 4px", cursor: "pointer" },
  rejectDot: { position: "absolute", bottom: "2px", right: "2px", width: "9px", height: "9px", borderRadius: "50%", background: "var(--color-flag-reject, #e06666)", border: "1px solid rgba(0,0,0,0.4)" },
  empty: { padding: "14px 6px", fontSize: "10px", color: "var(--color-text-muted)", textAlign: "center", lineHeight: 1.5 },
};

function btnDisabled(style: CSS): CSS {
  return { ...style, opacity: 0.45, cursor: "default" };
}

// ── The panel ────────────────────────────────────────────────────────────────
function DupPanel() {
  const { useState, useEffect } = React;
  const sstore = scanStore();

  const busy: boolean = sstore((s: { busy: boolean }) => s.busy);
  const progress = sstore((s: { progress: { done: number; total: number } | null }) => s.progress);
  const groups: DupGroup[] = sstore((s: { groups: DupGroup[] }) => s.groups);
  const status: string = sstore((s: { status: string }) => s.status);
  const scannedAt = sstore((s: { scannedAt: number | null }) => s.scannedAt);
  const showOnly: boolean = sstore((s: { showOnlyDuplicates: boolean }) => s.showOnlyDuplicates);
  const reclaimable: number = sstore((s: { reclaimableBytes: number }) => s.reclaimableBytes);

  const photos: CatalogPhoto[] = cat()((s: { photos: CatalogPhoto[] }) => s.photos);

  // Re-render when this extension's settings change (any window).
  const [, setTick] = useState(0);
  useEffect(() => api.settings.onChange(() => setTick((t: number) => t + 1)), []);

  const sensitivity: string = api.settings.get("sensitivity", "balanced");
  const byId = new Map(photos.map((p) => [p.id, p]));
  const pct = progress && progress.total ? Math.round((100 * progress.done) / progress.total) : 0;
  const liveGroups = groups
    .map((g) => {
      const memberIds = g.memberIds.filter((id) => byId.has(id));
      // If the keeper was deleted from the catalog elsewhere, re-elect the
      // first survivor so the set always shows a marked keeper.
      const keeperId = memberIds.includes(g.keeperId) ? g.keeperId : memberIds[0];
      return { ...g, memberIds, keeperId };
    })
    .filter((g) => g.memberIds.length >= 2);
  const dirty = scannedAt !== null && configChangedSinceScan();

  const setSensitivity = (v: string) => api.settings.set("sensitivity", v);

  return h(
    "div",
    { style: S.wrap },

    // Scan button + progress
    h(
      "button",
      {
        style: busy ? btnDisabled(S.scanBtn) : S.scanBtn,
        disabled: busy,
        onClick: () => scan(),
        title: "Fingerprint every photo in the catalog and group duplicates",
      },
      busy && progress ? `Scanning ${progress.done}/${progress.total}…` : scannedAt ? "Re-scan Library" : "Scan Library",
    ),
    busy && progress
      ? h("div", { style: S.barOuter }, h("div", { style: { height: "100%", width: pct + "%", background: "var(--color-accent)" } }))
      : null,

    // Sensitivity
    h(
      "div",
      { style: { display: "flex", flexDirection: "column", gap: "4px" } },
      h(
        "div",
        { style: S.rowLabel },
        h("span", null, "Sensitivity"),
        h("button", { style: S.link, onClick: () => api.preferences.open(ID), title: "All detection options" }, "Settings"),
      ),
      h(
        "div",
        { style: S.seg },
        ...SENSITIVITY.map((opt, i) =>
          h(
            "button",
            {
              key: opt.value,
              title: opt.hint,
              style: { ...S.segBtn, ...(i === SENSITIVITY.length - 1 ? { borderRight: "none" } : null), ...(sensitivity === opt.value ? S.segOn : null) },
              onClick: () => setSensitivity(opt.value),
            },
            opt.label,
          ),
        ),
      ),
      dirty ? h("div", { style: { fontSize: "9px", color: "var(--color-text-muted)" } }, "Settings changed — re-scan to apply.") : null,
    ),

    // Status / summary
    status ? h("div", { style: S.status }, status) : null,

    // Bulk actions (also shown when the "Only duplicates" filter is on with no
    // groups, so its off switch is always reachable).
    liveGroups.length > 0 || showOnly
      ? h(
          "div",
          { style: S.actionRow },
          h(
            "button",
            {
              style: { ...S.btn, ...(showOnly ? S.segOn : null) },
              onClick: () => toggleShowOnlyDuplicates(),
              title: "Hide everything except duplicates in the Library grid",
            },
            showOnly ? "✓ Only duplicates" : "Only duplicates",
          ),
          h("button", { style: S.btn, onClick: () => selectNonKeepers(), title: "Select every non-keeper in the grid" }, "Select extras"),
          h("button", { style: S.btn, onClick: () => flagNonKeepers(), title: "Flag every non-keeper as reject (reversible)" }, "Flag extras ⚑"),
          h("button", { style: S.btn, onClick: () => clearFlags(), title: "Clear reject flags set by the buttons above" }, "Undo flags"),
        )
      : null,

    // Groups
    liveGroups.length > 0
      ? h(
          "div",
          { style: S.groups },
          ...liveGroups.map((g) => h(GroupCard, { key: g.key, group: g, byId })),
        )
      : scannedAt !== null && !busy
        ? h("div", { style: S.empty }, "No duplicates at this sensitivity. Try a looser setting, or enable bursts / RAW+JPEG in Settings.")
        : h(
            "div",
            { style: S.empty },
            "Scan your Library to find duplicate and near-duplicate photos.",
            h("br"),
            h("br"),
            "Detection runs entirely on your machine over the previews already in your catalog.",
          ),
  );
}

// ── One duplicate set ────────────────────────────────────────────────────────
function GroupCard({ group, byId }: { group: DupGroup; byId: Map<string, CatalogPhoto> }) {
  const reclaim = formatBytes(group.bytes);
  return h(
    "div",
    { style: S.card },
    h(
      "div",
      { style: S.cardHead },
      ...group.kinds.map((k) =>
        h("span", { key: k, style: { ...S.badge, background: KIND_META[k].color } }, KIND_META[k].label),
      ),
      h("span", { style: { flex: 1, color: "var(--color-text-secondary)" } }, `${group.memberIds.length} photos`),
      h("span", { style: { color: "var(--color-text-muted)", fontSize: "10px" } }, `${reclaim} extra`),
      h(
        "button",
        { style: { ...S.link, marginLeft: "4px" }, title: "Flag the non-keepers in this set as reject", onClick: () => flagNonKeepers(group.key) },
        "Flag extras",
      ),
    ),
    h(
      "div",
      { style: S.strip },
      ...group.memberIds.map((id) => {
        const p = byId.get(id);
        if (!p) return null;
        return h(Tile, { key: id, photo: p, isKeeper: id === group.keeperId, groupKey: group.key });
      }),
    ),
  );
}

function Tile({ photo, isKeeper, groupKey }: { photo: CatalogPhoto; isKeeper: boolean; groupKey: string }) {
  const rejected = photo.flag === "reject";
  const boxStyle: CSS = {
    ...S.thumbBox,
    borderColor: isKeeper ? "var(--color-accent)" : "transparent",
    opacity: rejected && !isKeeper ? 0.5 : 1,
  };
  const folder = photo.folder ? photo.folder + "/" : "";
  return h(
    "div",
    {
      style: S.tile,
      title: isKeeper
        ? `Keeper · ${folder}${photo.filename}`
        : `${folder}${photo.filename}\nClick to make this the keeper · ↗ to open`,
      // Click = make keeper. Opening in Develop is the explicit ↗ button only,
      // so a click never doubles as an accidental keeper reassignment.
      onClick: () => {
        if (!isKeeper) setKeeper(groupKey, photo.id);
      },
    },
    h(
      "div",
      { style: boxStyle },
      photo.thumbnailUrl
        ? h("img", { src: photo.thumbnailUrl, style: S.thumbImg, draggable: false, alt: photo.filename })
        : h("span", { style: { fontSize: "16px", color: "var(--color-text-muted)" } }, photo.decodeError ? "⚠" : "▢"),
      isKeeper ? h("span", { style: S.keepTag }, "KEEP") : null,
      h(
        "button",
        {
          style: S.openBtn,
          title: "Open in Develop",
          onClick: (e: MouseEvent) => {
            e.stopPropagation();
            openInDevelop(photo.id);
          },
        },
        "↗",
      ),
      rejected ? h("span", { style: S.rejectDot }) : null,
    ),
    h("span", { style: S.tileName }, photo.filename),
  );
}

// ── Activation ───────────────────────────────────────────────────────────────
export function activate(_api: SafelightAPI): void {
  api = _api;
  React = api.react;

  initScan(api);
  registerSort(); // "Duplicate group" order (empty until the first scan)

  api.registerPanel({
    id: `${ID}.panel`,
    title: "Duplicates",
    component: DupPanel,
    defaultDock: { module: "library", direction: "right", order: 3, width: 300, height: 460 },
  });

  api.registerKeybinding({
    id: `${ID}.scan`,
    label: "Find duplicate photos",
    category: "Library",
    defaultCombo: "Ctrl+Shift+D",
    handler: () => scan(),
  });

  // Re-fingerprint on the next scan if a relevant setting changed materially.
  // (Hashes are content-keyed, so only a sensitivity/threshold change needs a
  // recompute — handled by re-running scan; cache stays valid across re-scans.)

  api.registerSettings({
    title: "Duplicate Photo Detector",
    keywords: ["duplicate", "similar", "dedupe", "burst", "raw jpeg"],
    fields: [
      {
        key: "sensitivity",
        label: "Sensitivity",
        type: "select",
        default: "balanced",
        hint: "How close two photos must look to be grouped. Also switchable in the panel.",
        options: SENSITIVITY.map((o) => ({ value: o.value, label: `${o.label} — ${o.hint}` })),
      },
      {
        key: "thresholdOverride",
        label: "Advanced: hash distance override",
        type: "number",
        default: 0,
        min: 0,
        max: 32,
        step: 1,
        hint: "0 uses the Sensitivity preset. Otherwise the maximum dHash bit difference (1–32) to treat two photos as duplicates.",
      },
      {
        key: "pairRawJpeg",
        label: "Group RAW+JPEG pairs",
        type: "boolean",
        default: true,
        hint: "Treat a RAW and its same-name JPEG (shoot RAW+JPEG) as one set.",
      },
      {
        key: "groupBursts",
        label: "Group burst frames",
        type: "boolean",
        default: false,
        hint: "Also group shots taken in rapid succession on the same camera, even if the content differs.",
      },
      {
        key: "burstSeconds",
        label: "Burst window (seconds)",
        type: "number",
        default: 2,
        min: 1,
        max: 30,
        step: 1,
        hint: "How long one burst can span — frames within this many seconds of a burst's first frame are grouped. Keeps a long shooting session from collapsing into one set.",
      },
      {
        key: "sameFolderOnly",
        label: "Match within the same folder only",
        type: "boolean",
        default: false,
        hint: "Restrict visual and burst matching to photos in the same folder.",
      },
      {
        key: "colorGuard",
        label: "Colour guard",
        type: "boolean",
        default: true,
        hint: "Require similar average colour before merging on shape alone (reduces false matches between flat frames).",
      },
      {
        key: "keeperRule",
        label: "Keep the…",
        type: "select",
        default: "best",
        hint: "Which photo in each set is marked the keeper.",
        options: [
          { value: "best", label: "Best — highest rated, then highest resolution/size" },
          { value: "rating", label: "Highest rated" },
          { value: "largest", label: "Largest file" },
          { value: "newest", label: "Newest (capture date)" },
          { value: "oldest", label: "Oldest (capture date)" },
        ],
      },
      {
        key: "preferRaw",
        label: "Prefer RAW as keeper",
        type: "boolean",
        default: true,
        hint: "When a set mixes RAW and JPEG, keep the RAW.",
      },
    ],
  });
}

export function deactivate(): void {
  clearCache();
  // The host sweeps the panel, grid filter, library sort, keybinding and
  // settings this extension registered when it is disabled or uninstalled.
}
