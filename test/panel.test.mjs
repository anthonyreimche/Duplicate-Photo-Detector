// The panel over a fake host: it is built from the ui kit (Section, Stack, Row,
// Button) and core's Thumbnail cell, with no raw <button>, no inline type past
// the root's base size and no help paragraphs; the set badges take their
// colours from the ui tokens.
// Run: node --test test/panel.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { build } from "esbuild";
import { fakeI18n } from "./support/i18n.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outfile = path.join(await mkdtemp(path.join(tmpdir(), "dup-panel-")), "index.mjs");
await build({
  entryPoints: [path.join(root, "src", "index.tsx")],
  outfile,
  bundle: true,
  format: "esm",
  target: "es2022",
  jsxFactory: "h",
  jsxFragment: "React.Fragment",
  logLevel: "silent",
});
const { activate, deactivate } = await import(pathToFileURL(outfile).href);

const Button = () => null;
const Card = () => null;
const Badge = () => null;
const SegmentedControl = () => null;
const Select = () => null;
const ProgressBar = () => null;
const Section = () => null;
const Stack = () => null;
const Row = () => null;
const Thumbnail = () => null;
const kit = [Button, Card, Badge, SegmentedControl, Select, ProgressBar, Section, Stack, Row, Thumbnail];
const tokens = {
  accent: "T-accent",
  labelRed: "T-red",
  labelYellow: "T-yellow",
  labelGreen: "T-green",
  labelBlue: "T-blue",
  white: "T-white",
  textMuted: "T-muted",
  textSecondary: "T-secondary",
  textPrimary: "T-primary",
};

function hookStore(init) {
  let state = typeof init === "function" ? init(() => {}, () => state) : init;
  const listeners = new Set();
  const hook = (select) => (select ? select(state) : state);
  hook.getState = () => state;
  hook.setState = (patch) => {
    const prev = state;
    state = { ...state, ...patch };
    for (const l of [...listeners]) l(state, prev);
  };
  hook.subscribe = (l) => {
    listeners.add(l);
    return () => listeners.delete(l);
  };
  hook.listeners = listeners;
  return hook;
}

// The component being rendered, so a test can seed one component's state.
let rendering = "";
let seeded = {};

function host() {
  const photos = ["a", "b"].map((id) => ({ id, filename: `${id}.jpg`, folder: "f", flag: "none", fileSize: 1024 }));
  const calls = { selected: [], goTo: [], settings: null, flags: [] };
  let panel;
  let scan;
  const catalog = hookStore({
    photos,
    select: (id) => calls.selected.push(id),
    applyFlag: async (ids, flag) => {
      calls.flags.push([ids, flag]);
      const set = new Set(ids);
      catalog.setState({ photos: catalog.getState().photos.map((p) => (set.has(p.id) ? { ...p, flag } : p)) });
    },
  });
  activate({
    react: {
      createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat() }),
      useState: (v) => {
        const queue = seeded[rendering.replace(/\d+$/, "")];
        return [queue && queue.length ? queue.shift() : v, () => {}];
      },
      useEffect: () => {},
      useRef: (v) => ({ current: v }),
    },
    ui: { Button, Card, Badge, SegmentedControl, Select, ProgressBar, Section, Stack, Row, tokens },
    components: { Thumbnail },
    stores: {
      create: (init) => (scan = hookStore(init)),
      useCatalogStore: catalog,
      useUIStore: hookStore({ sortField: "dateCreated", sortDirection: "desc", setSort() {} }),
    },
    i18n: fakeI18n().i18n,
    settings: { get: (_k, d) => d, set() {}, onChange: () => () => {} },
    preferences: { open() {} },
    navigation: { goTo: (m) => calls.goTo.push(m) },
    registerLibrarySort() {},
    registerGridFilter() {},
    registerKeybinding() {},
    registerSettings: (s) => { calls.settings = s; },
    registerPanel: (c) => { panel = c.component; },
  });
  /** A flag the user sets by hand, as the Library's own controls would. */
  const userFlag = (id, flag) =>
    catalog.setState({ photos: catalog.getState().photos.map((p) => (p.id === id ? { ...p, flag } : p)) });
  return { panel, scan, calls, catalog, userFlag };
}

/** Every element of a rendered tree, expanding the extension's own components
 *  and the element a Section takes in its header. */
function expand(node) {
  if (Array.isArray(node)) return node.flatMap(expand);
  if (!node || typeof node !== "object") return [];
  const own = typeof node.type === "function" && !kit.includes(node.type);
  const header = node.type === Section ? expand(node.props.right) : [];
  let inner;
  if (own) {
    rendering = node.type.name;
    inner = expand(node.type(node.props));
  } else {
    inner = node.children.flatMap(expand);
  }
  return [node, ...header, ...inner];
}

const textOf = (e) => e.children.filter((c) => typeof c === "string").join("");
const allText = (tree) => tree.map(textOf).join(" ");

function render(kinds = ["identical"], groups, state = {}) {
  const h = host();
  h.scan.setState({
    scannedAt: 1,
    groups: groups ?? [{ key: "g1", kinds, memberIds: ["a", "b"], keeperId: "a", bytes: 2048 }],
    ...state,
  });
  const draw = () => expand({ type: h.panel, props: {}, children: [] });
  return { ...h, draw, tree: draw() };
}

test("Settings and Flag extras are ghost ui Buttons, and no raw <button> is left", (t) => {
  t.after(deactivate);
  const { tree } = render();
  for (const label of ["Settings", "Flag extras"]) {
    const link = tree.find((e) => e.type === Button && textOf(e) === label && e.props.variant === "ghost");
    assert.ok(link, `${label} is not a ghost ui Button`);
  }
  assert.equal(tree.filter((e) => e.type === "button").length, 0);
});

test("a set's badge takes its colour from the ui tokens, Similar apart from the accent", (t) => {
  t.after(deactivate);
  const colours = render(["identical", "similar", "burst", "rawjpeg"]).tree
    .filter((e) => e.type === Badge && textOf(e) !== "Keep")
    .map((e) => e.props.color);
  assert.deepEqual(colours, ["T-red", "T-blue", "T-yellow", "T-green"]);
});

test("the Keep badge is the kit's neutral badge, readable in every theme", (t) => {
  t.after(deactivate);
  const keep = render().tree.filter((e) => e.type === Badge && textOf(e) === "Keep");
  assert.equal(keep.length, 1);
  assert.equal(keep[0].props.color, undefined);
});

test("each member is core's Thumbnail cell at 64 px, the keeper active and badged Keep", (t) => {
  t.after(deactivate);
  const { tree } = render();
  const cells = tree.filter((e) => e.type === Thumbnail);
  assert.deepEqual(cells.map((e) => [e.props.photo.id, e.props.active]), [["a", true], ["b", false]]);
  assert.ok(cells.every((e) => e.props.size === 64));
  assert.equal(tree.filter((e) => e.type === Badge && textOf(e) === "Keep").length, 1);
  assert.ok(!allText(tree).includes("KEEP"));
  assert.equal(tree.filter((e) => e.type === "img").length, 0);
  const tiles = tree.filter((e) => e.type === Stack && e.props.style?.width !== undefined);
  assert.deepEqual(tiles.map((e) => e.props.style.width), [64, 64]);
});

test("each set's cells sit in their own listbox, so focus stays in the set it was in", (t) => {
  t.after(deactivate);
  const groups = [
    { key: "g1", kinds: ["identical"], memberIds: ["a", "b"], keeperId: "a", bytes: 1 },
    { key: "g2", kinds: ["identical"], memberIds: ["b", "a"], keeperId: "b", bytes: 1 },
  ];
  const { tree } = render(undefined, groups);
  const boxes = tree.filter((e) => e.props.role === "listbox");
  assert.equal(boxes.length, 2);
  for (const box of boxes) {
    assert.ok(box.props["aria-label"], "listbox has no name");
    assert.equal(expand(box).filter((e) => e.type === Thumbnail).length, 2);
  }
});

test("clicking a non-keeper's cell makes it the keeper; the keeper's cell does nothing", (t) => {
  t.after(deactivate);
  const { tree, scan } = render();
  const cells = tree.filter((e) => e.type === Thumbnail);
  cells[0].props.onClick("a", {});
  assert.equal(scan.getState().groups[0].keeperId, "a");
  cells[1].props.onClick("b", {});
  assert.equal(scan.getState().groups[0].keeperId, "b");
});

test("Enter on a focused cell (the cell's open action) makes it the keeper", (t) => {
  t.after(deactivate);
  const { tree, scan, calls } = render();
  const cells = tree.filter((e) => e.type === Thumbnail);
  cells[1].props.onDoubleClick("b");
  assert.equal(scan.getState().groups[0].keeperId, "b");
  assert.deepEqual(calls.goTo, []);
});

test("a cell's stars only show the rating, so a click anywhere on the cell picks the keeper", (t) => {
  t.after(deactivate);
  const { tree } = render();
  const cells = tree.filter((e) => e.type === Thumbnail);
  assert.equal(cells.length, 2);
  for (const cell of cells) assert.equal(cell.props.onRatingChange, undefined);
});

test("each member's open control is a ui Button that opens it in Develop", (t) => {
  t.after(deactivate);
  const { tree, calls } = render();
  const open = tree.filter((e) => e.type === Button && e.props.title === "Open in Develop");
  assert.deepEqual(open.map(textOf), ["↗", "↗"]);
  open[1].props.onClick();
  assert.deepEqual(calls.selected, ["b"]);
  assert.deepEqual(calls.goTo, ["develop"]);
});

test("Sensitivity is a ui Section with Settings in its header", (t) => {
  t.after(deactivate);
  const { tree } = render();
  const section = tree.find((e) => e.type === Section && e.props.title === "Sensitivity");
  assert.ok(section, "no Sensitivity Section");
  assert.equal(section.props.right.type, Button);
  assert.equal(textOf(section.props.right), "Settings");
});

test("Sensitivity is a segmented control while it fits, and a Select where it would overflow", (t) => {
  t.after(() => {
    seeded = {};
    deactivate();
  });
  const wide = render().tree;
  assert.equal(wide.filter((e) => e.type === SegmentedControl).length, 1);
  assert.equal(wide.filter((e) => e.type === Select).length, 0);
  deactivate();
  seeded = { SensitivityControl: [193] };
  const narrow = render().tree;
  assert.equal(narrow.filter((e) => e.type === SegmentedControl).length, 0);
  const select = narrow.find((e) => e.type === Select);
  assert.ok(select, "no Select in a narrow panel");
  assert.deepEqual(select.props.options.map((o) => o.value), ["exact", "strict", "balanced", "loose"]);
  assert.equal(select.props.value, "balanced");
});

test("the root pads like its siblings and takes core's small text class, which Larger text raises on every core", (t) => {
  t.after(deactivate);
  const { tree } = render();
  const [wrap, root, ...rest] = tree.slice(1);
  assert.equal(wrap.type, "div");
  assert.equal(wrap.props.className, "text-[11px]");
  assert.equal(root.type, Stack);
  assert.equal(root.props.style.padding, 12);
  const banned = ["fontSize", "fontWeight", "fontFamily", "letterSpacing", "textTransform", "userSelect"];
  for (const e of [root, ...rest]) {
    const style = e.props.style ?? {};
    for (const key of banned) assert.ok(!(key in style), `${key} set in the panel`);
  }
});

test("a set's header puts Flag extras beside its badges, so its count line has the card's full width", (t) => {
  t.after(deactivate);
  const { tree } = render(["rawjpeg", "identical", "burst"]);
  const card = tree.find((e) => e.type === Card);
  const [stack] = card.children;
  const [header, count] = stack.children;
  assert.equal(header.type, Row);
  const [badges, flag] = header.children;
  assert.equal(header.children.length, 2);
  assert.equal(badges.type, Row);
  assert.ok(badges.props.wrap, "the badges can't wrap");
  assert.ok(badges.children.every((e) => e.type === Badge));
  assert.equal(flag.type, Button);
  assert.equal(textOf(flag), "Flag extras");
  assert.equal(flag.props.style?.flexShrink, 0, "Flag extras can shrink and wrap its label");
  assert.equal(count.type, "div", "the count line shares a row with something else");
  assert.equal(textOf(count), "2 photos · 2.0 KB extra");
});

test("a narrow panel wraps a set's count line between its pieces, never cutting or splitting the size", (t) => {
  t.after(deactivate);
  const groups = [{ key: "g1", kinds: ["identical"], memberIds: ["a", "b"], keeperId: "a", bytes: 41_838_182 }];
  const { tree } = render(undefined, groups);
  const count = tree.find((e) => e.type === Card).children[0].children[1];
  const style = count.props.style;
  assert.notEqual(style.whiteSpace, "nowrap", "the count line can't wrap");
  assert.notEqual(style.textOverflow, "ellipsis", "the count line is cut with an ellipsis");
  assert.notEqual(style.overflow, "hidden", "the count line is clipped");
  assert.deepEqual(textOf(count).split(" "), ["2 photos ·", "39.9 MB", "extra"]);
});

test("Undo flags is off until Flag extras has set a flag it can put back", (t) => {
  t.after(deactivate);
  const undoOf = (tree) => tree.find((e) => e.type === Button && textOf(e) === "Undo flags");
  const before = undoOf(render().tree);
  assert.equal(before.props.disabled, true);
  assert.match(before.props.title, /Flag extras/);
  deactivate();
  assert.equal(undoOf(render(undefined, undefined, { canUndoFlags: true }).tree).props.disabled, false);
});

test("no help paragraphs before a scan or when a scan finds nothing", (t) => {
  t.after(deactivate);
  const before = host();
  const fresh = allText(expand({ type: before.panel, props: {}, children: [] }));
  assert.ok(!fresh.includes("Scan your Library to find"));
  assert.ok(!fresh.includes("Detection runs entirely"));
  deactivate();
  const { tree } = render(undefined, []);
  assert.ok(!allText(tree).includes("No duplicates at this sensitivity"));
});

test("the guidance lives in tooltips", (t) => {
  t.after(deactivate);
  const { tree } = render();
  const titleOf = (label) => tree.find((e) => e.type === Button && textOf(e) === label)?.props.title;
  assert.match(titleOf("Re-scan Library"), /Runs on this machine over the catalogue's previews/);
  assert.match(titleOf("Settings"), /looser sensitivity, burst and RAW\+JPEG grouping/);
  assert.match(titleOf("Flag extras ⚑"), /Review them with the Library's reject filter/);
  assert.equal(titleOf("Flag extras"), "Flag the non-keepers in this set as reject (reversible)");
});

test("Preferences lists each sensitivity with one dash between its name and its hint", (t) => {
  t.after(deactivate);
  const { calls } = host();
  const field = calls.settings.fields.find((f) => f.key === "sensitivity");
  for (const o of field.options) assert.equal(o.label.split("—").length, 2, o.label);
  assert.equal(field.options.find((o) => o.value === "balanced").label, "Balanced — Recommended: catches most near-duplicates");
});

const buttonOf = (tree, label) => tree.find((e) => e.type === Button && textOf(e) === label);

test("Undo flags in the panel leaves a reject the user cleared and set again by hand", async (t) => {
  t.after(deactivate);
  const { draw, calls, catalog, userFlag } = render();
  await buttonOf(draw(), "Flag extras ⚑").props.onClick();
  assert.deepEqual(calls.flags, [[["b"], "reject"]]);
  userFlag("b", "none");
  userFlag("b", "reject");
  await buttonOf(draw(), "Undo flags").props.onClick();
  assert.deepEqual(calls.flags, [[["b"], "reject"]]);
  assert.equal(catalog.getState().photos.find((p) => p.id === "b").flag, "reject");
  assert.equal(buttonOf(draw(), "Undo flags").props.disabled, true);
});

test("turning the extension off stops it watching the catalogue", () => {
  const { catalog } = host();
  assert.ok(catalog.listeners.size > 0, "nothing watches the catalogue's flags");
  deactivate();
  assert.equal(catalog.listeners.size, 0);
});

test("clicking a non-keeper makes it the keeper and leaves every cell where it was", (t) => {
  t.after(deactivate);
  const groups = [{ key: "g1", kinds: ["identical"], memberIds: ["a", "b"], keeperId: "a", bytes: 1024 }];
  const { draw, scan } = render(undefined, groups);
  const cellsOf = (tree) => tree.filter((e) => e.type === Thumbnail).map((e) => [e.props.photo.id, e.props.active]);
  const before = draw().filter((e) => e.type === Thumbnail);
  before[1].props.onClick("b", {});
  assert.equal(scan.getState().groups[0].keeperId, "b");
  assert.deepEqual(cellsOf(draw()), [["a", false], ["b", true]]);
  draw().filter((e) => e.type === Thumbnail)[1].props.onClick("b", {});
  draw().filter((e) => e.type === Thumbnail)[1].props.onDoubleClick("b");
  assert.equal(scan.getState().groups[0].keeperId, "b");
  assert.deepEqual(cellsOf(draw()), [["a", false], ["b", true]]);
});
