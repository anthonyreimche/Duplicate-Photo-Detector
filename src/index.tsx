// Duplicate Photo Detector — entry + Library panel.
//
// Bundled with esbuild (`npm run build`): JSX compiles to h(...) calls and React
// comes from api.react at activate() time — never bundle your own copy. All the
// detection/keeper/action logic lives in the sibling modules; this file is the
// registration glue and the panel UI.

import type { Attributes, ComponentType, JSX, ReactElement, ReactNode } from "react";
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
  openInDevelop,
  watchSortDirection,
  watchUserFlags,
  configChangedSinceScan,
  clearCache,
  formatBytes,
} from "./scan";

const ID = "com.safelight.duplicate-detector";

let api!: SafelightAPI;
let stopSortWatch: (() => void) | null = null;
let stopFlagWatch: (() => void) | null = null;

/** esbuild JSX factory (jsxFactory "h"). Children come as arguments, so a
 *  component's props are checked without its `children`. */
function h<K extends keyof JSX.IntrinsicElements>(
  type: K,
  props?: JSX.IntrinsicElements[K] | null,
  ...children: ReactNode[]
): ReactElement;
function h<P extends object>(
  type: ComponentType<P>,
  props?: (Attributes & Omit<P, "children">) | null,
  ...children: ReactNode[]
): ReactElement;
function h(type: string | ComponentType<object>, props?: object | null, ...children: ReactNode[]): ReactElement {
  return api.react.createElement(type, props, ...children);
}

const cat = () => api.stores.useCatalogStore;

// ── Sensitivity presets shown in the panel (mirror scan.ts) ──────────────────
const SENSITIVITY = [
  { value: "exact", label: "Exact", hint: "Only near-identical copies and re-imports" },
  { value: "strict", label: "Strict", hint: "Very close matches" },
  { value: "balanced", label: "Balanced", hint: "Recommended: catches most near-duplicates" },
  { value: "loose", label: "Loose", hint: "Aggressive: may include lookalikes" },
];

const kindMeta = (): Record<GroupKind, { label: string; color: string }> => {
  const { tokens } = api.ui;
  return {
    identical: { label: "Identical", color: tokens.labelRed },
    similar: { label: "Similar", color: tokens.labelBlue },
    burst: { label: "Burst", color: tokens.labelYellow },
    rawjpeg: { label: "RAW+JPEG", color: tokens.labelGreen },
  };
};

const TILE = 64;

// ── Sensitivity: segments while they fit, a Select in a rail too narrow ──────
function SensitivityControl({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { SegmentedControl, Select } = api.ui;
  const t = api.i18n.useT();
  const { useEffect, useRef, useState } = api.react;
  const box = useRef<HTMLDivElement>(null);
  // The width the segments need, once they were seen not to fit; 0 while they fit.
  const [needed, setNeeded] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(() => {
      setNeeded((n) => {
        if (n > 0) return el.clientWidth >= n ? 0 : n;
        const segments = el.firstElementChild;
        return segments && segments.scrollWidth > segments.clientWidth ? segments.scrollWidth : 0;
      });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const current = SENSITIVITY.find((o) => o.value === value);
  return h(
    "div",
    { ref: box },
    needed > 0
      ? h(Select, {
          value,
          onChange,
          ariaLabel: t("Sensitivity"),
          title: current && t(current.hint),
          options: SENSITIVITY.map((o) => ({ value: o.value, label: t(o.label) })),
        })
      : h(SegmentedControl, {
          value,
          onChange,
          size: "sm",
          options: SENSITIVITY.map((o) => ({ value: o.value, label: t(o.label), title: t(o.hint) })),
        }),
  );
}

// ── The panel ────────────────────────────────────────────────────────────────
function DupPanel() {
  const { Button, ProgressBar, Section, Stack, Row, tokens } = api.ui;
  const { useState, useEffect } = api.react;
  const t = api.i18n.useT();
  const sstore = scanStore();

  const busy = sstore((s) => s.busy);
  const progress = sstore((s) => s.progress);
  const groups = sstore((s) => s.groups);
  const status = sstore((s) => s.status);
  const scannedAt = sstore((s) => s.scannedAt);
  const showOnly = sstore((s) => s.showOnlyDuplicates);
  const canUndoFlags = sstore((s) => s.canUndoFlags);

  const photos = cat()((s) => s.photos);

  const [, setTick] = useState(0);
  useEffect(() => api.settings.onChange(() => setTick((t) => t + 1)), []);

  const sensitivity: string = api.settings.get("sensitivity", "balanced");
  const byId = new Map(photos.map((p) => [p.id, p]));
  const liveGroups = groups
    .map((g) => {
      const memberIds = g.memberIds.filter((id) => byId.has(id));
      // If the keeper was deleted from the catalogue elsewhere, re-elect the
      // first survivor so the set always shows a marked keeper.
      const keeperId = memberIds.includes(g.keeperId) ? g.keeperId : memberIds[0];
      return { ...g, memberIds, keeperId };
    })
    .filter((g) => g.memberIds.length >= 2);
  const dirty = scannedAt !== null && configChangedSinceScan();

  const setSensitivity = (v: string) => api.settings.set("sensitivity", v);

  // The dock sets no text size, so the panel's own text would fall to 16px.
  // Core's own small-text class, which Larger text raises on every core from
  // 3.2.0; the --sl-text-sm variable it maps to exists only from 3.2.9.
  return h(
    "div",
    { className: "text-[11px]" },
    h(
      Stack,
      { gap: 10, style: { padding: 12, color: tokens.textPrimary } },
      h(
        Button,
        {
          variant: "primary",
          full: true,
          disabled: busy,
          onClick: () => scan(),
          title: t("Fingerprint every photo in the catalogue and group duplicates. Runs on this machine over the catalogue's previews."),
        },
        busy && progress
          ? t("Scanning {done}/{total}…", { done: progress.done, total: progress.total })
          : scannedAt
            ? t("Re-scan Library")
            : t("Scan Library"),
      ),
      busy && progress
        ? h(ProgressBar, { value: progress.total ? progress.done / progress.total : 0 })
        : null,
      h(
        Section,
        {
          title: t("Sensitivity"),
          right: h(
            Button,
            {
              variant: "ghost",
              size: "sm",
              onClick: () => api.preferences.open(ID),
              title: t("All detection options: looser sensitivity, burst and RAW+JPEG grouping"),
            },
            t("Settings"),
          ),
        },
        h(SensitivityControl, { value: sensitivity, onChange: setSensitivity }),
        dirty ? h("div", { style: { color: tokens.textMuted } }, t("Settings changed — re-scan to apply.")) : null,
      ),
      status ? h("div", { style: { color: tokens.textSecondary, minHeight: 13, lineHeight: 1.4 } }, status) : null,

      // Bulk actions (also shown when the "Only duplicates" filter is on with no
      // groups, so its off switch is always reachable).
      liveGroups.length > 0 || showOnly
        ? h(
            Row,
            { gap: 5, wrap: true },
            h(
              Button,
              {
                size: "sm",
                active: showOnly,
                onClick: () => toggleShowOnlyDuplicates(),
                title: t("Hide everything except duplicates in the Library grid"),
              },
              showOnly ? `✓ ${t("Only duplicates")}` : t("Only duplicates"),
            ),
            h(Button, { size: "sm", onClick: () => selectNonKeepers(), title: t("Select every non-keeper in the grid") }, t("Select extras")),
            h(
              Button,
              {
                size: "sm",
                onClick: () => flagNonKeepers(),
                title: t("Flag every non-keeper as reject (reversible). Review them with the Library's reject filter."),
              },
              `${t("Flag extras")} ⚑`,
            ),
            h(
              Button,
              {
                size: "sm",
                disabled: !canUndoFlags,
                onClick: () => clearFlags(),
                title: t("Put back the reject flags the Flag extras buttons set. A reject you set yourself stays."),
              },
              t("Undo flags"),
            ),
          )
        : null,

      liveGroups.length > 0
        ? h(
            Stack,
            { gap: 8, style: { overflowY: "auto" } },
            ...liveGroups.map((g) => h(GroupCard, { key: g.key, group: g, byId })),
          )
        : null,
    ),
  );
}

// ── One duplicate set ────────────────────────────────────────────────────────
function GroupCard({ group, byId }: { group: DupGroup; byId: Map<string, CatalogPhoto> }) {
  const { Card, Badge, Button, Stack, Row, tokens } = api.ui;
  const t = api.i18n.useT();
  const kinds = kindMeta();
  // No-break spaces inside the count: a narrow card wraps the line after the
  // dot or inside "{size} extra", never inside the count or the size.
  const photos = t("{count} photos", { count: group.memberIds.length }).replace(/ /g, "\u00a0");
  const count = `${photos}\u00a0· ${t("{size} extra", { size: formatBytes(group.bytes) })}`;
  return h(
    Card,
    null,
    h(
      Stack,
      { gap: 6 },
      // Flag extras rides on the badge row so the count line below gets the
      // card's full width: beside the button it wrapped to three lines.
      h(
        Row,
        { gap: 5, align: "flex-start", justify: "space-between" },
        h(Row, { gap: 5, wrap: true }, ...group.kinds.map((k) => h(Badge, { key: k, color: kinds[k].color }, t(kinds[k].label)))),
        h(
          Button,
          {
            variant: "ghost",
            size: "sm",
            style: { flexShrink: 0 },
            title: t("Flag the non-keepers in this set as reject (reversible)"),
            onClick: () => flagNonKeepers(group.key),
          },
          t("Flag extras"),
        ),
      ),
      h("div", { style: { color: tokens.textSecondary } }, count),
      // Its own listbox: core's cell takes focus when it turns active only from
      // an option in the same listbox, so a keeper change in another set, or
      // the grid's active photo moving, leaves focus where it was.
      h(
        "div",
        { role: "listbox", "aria-label": t("Photos in this set") },
        h(
          Row,
          { gap: 5, wrap: true, align: "flex-start" },
          ...group.memberIds.map((id) => {
            const p = byId.get(id);
            if (!p) return null;
            return h(Tile, { key: id, photo: p, isKeeper: id === group.keeperId, groupKey: group.key });
          }),
        ),
      ),
    ),
  );
}

function Tile({ photo, isKeeper, groupKey }: { photo: CatalogPhoto; isKeeper: boolean; groupKey: string }) {
  const { Badge, Button, Stack, Row } = api.ui;
  const { Thumbnail } = api.components;
  const t = api.i18n.useT();
  const name = `${photo.folder ? photo.folder + "/" : ""}${photo.filename}`;
  const makeKeeper = () => {
    if (!isKeeper) setKeeper(groupKey, photo.id);
  };
  return h(
    "div",
    { title: isKeeper ? t("Keeper · {name}", { name }) : t("{name}\nClick to make this the keeper", { name }) },
    h(
      Stack,
      { gap: 2, style: { width: TILE } },
      // The cell's open action (double-click, Enter) makes it the keeper too;
      // opening in Develop is the separate ↗ control, since each click of a
      // double-click on a non-keeper already makes it the keeper. No
      // onRatingChange: at this size the cell's star row covers its centre,
      // and live stars would take the keeper click.
      h(Thumbnail, {
        photo,
        size: TILE,
        selected: false,
        active: isKeeper,
        onClick: makeKeeper,
        onDoubleClick: makeKeeper,
      }),
      h(
        Row,
        { gap: 4, justify: "space-between" },
        isKeeper ? h(Badge, null, t("Keep")) : h("span"),
        h(Button, { variant: "ghost", size: "sm", title: t("Open in Develop"), onClick: () => openInDevelop(photo.id) }, "↗"),
      ),
    ),
  );
}

// ── Activation ───────────────────────────────────────────────────────────────
export function activate(_api: SafelightAPI): void {
  api = _api;

  initScan(api);
  registerSort(); // "Duplicate group" order (empty until the first scan)
  stopSortWatch = watchSortDirection();
  stopFlagWatch = watchUserFlags();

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
        hint: "Treat a RAW and its same-name JPEG (shoot RAW+JPEG) as one set. Same-name files with no RAW among them group only if the pictures match.",
      },
      {
        key: "groupBursts",
        label: "Group burst frames",
        type: "boolean",
        default: false,
        hint: "Also group shots taken in rapid succession on the same camera, even if the content differs. Only photos whose EXIF records the camera and the capture time can be burst frames.",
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
        hint: "Require similar colours, overall and across the frame, before merging on shape alone (reduces false matches between flat or low-detail frames).",
      },
      {
        key: "keeperRule",
        label: "Keep the…",
        type: "select",
        default: "best",
        hint: "Which photo in each set is marked the keeper. Newest and Oldest go by the capture time in each photo's EXIF; a photo without one is never the newest or the oldest.",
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
  stopSortWatch?.();
  stopSortWatch = null;
  stopFlagWatch?.();
  stopFlagWatch = null;
  // The host sweeps the panel, grid filter, library sort, keybinding and
  // settings this extension registered when it is disabled or uninstalled.
}
