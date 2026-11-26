// The panel over a fake host: its text buttons are the ui kit's ghost Button,
// the only raw <button> left is the thumbnail's open-in-Develop corner, and the
// set badges take their colours from the ui tokens.
// Run: node --test test/panel.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { build } from "esbuild";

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
const ProgressBar = () => null;
const kit = [Button, Card, Badge, SegmentedControl, ProgressBar];
const tokens = { accent: "T-accent", labelRed: "T-red", labelYellow: "T-yellow", labelGreen: "T-green", white: "T-white", textMuted: "T-muted" };

function hookStore(init) {
  let state = typeof init === "function" ? init(() => {}, () => state) : init;
  const hook = (select) => (select ? select(state) : state);
  hook.getState = () => state;
  hook.setState = (patch) => { state = { ...state, ...patch }; };
  return hook;
}

function host() {
  const photos = ["a", "b"].map((id) => ({ id, filename: `${id}.jpg`, folder: "f", flag: "none" }));
  let panel;
  let scan;
  activate({
    react: {
      createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat() }),
      useState: (v) => [v, () => {}],
      useEffect: () => {},
    },
    ui: { Button, Card, Badge, SegmentedControl, ProgressBar, tokens },
    stores: {
      create: (init) => (scan = hookStore(init)),
      useCatalogStore: hookStore({ photos }),
    },
    settings: { get: (_k, d) => d, set() {}, onChange: () => () => {} },
    preferences: { open() {} },
    registerLibrarySort() {},
    registerKeybinding() {},
    registerSettings() {},
    registerPanel: (c) => { panel = c.component; },
  });
  return { panel, scan };
}

/** Every element of a rendered tree, expanding the extension's own components. */
function expand(node) {
  if (Array.isArray(node)) return node.flatMap(expand);
  if (!node || typeof node !== "object") return [];
  const own = typeof node.type === "function" && !kit.includes(node.type);
  return [node, ...(own ? expand(node.type(node.props)) : node.children.flatMap(expand))];
}

const textOf = (e) => e.children.filter((c) => typeof c === "string").join("");

function render(kinds = ["identical"]) {
  const { panel, scan } = host();
  scan.setState({
    scannedAt: 1,
    groups: [{ key: "g1", kinds, memberIds: ["a", "b"], keeperId: "a", bytes: 2048 }],
  });
  return expand({ type: panel, props: {}, children: [] });
}

test("Settings and Flag extras are ghost ui Buttons, not hand-styled <button>s", (t) => {
  t.after(deactivate);
  const tree = render();
  for (const label of ["Settings", "Flag extras"]) {
    const link = tree.find((e) => e.type === Button && textOf(e) === label && e.props.variant === "ghost");
    assert.ok(link, `${label} is not a ghost ui Button`);
  }
  assert.deepEqual(tree.filter((e) => e.type === "button").map(textOf), ["↗", "↗"]);
});

test("a set's badge takes its colour from the ui tokens", (t) => {
  t.after(deactivate);
  const colours = render(["identical", "similar", "burst", "rawjpeg"]).filter((e) => e.type === Badge).map((e) => e.props.color);
  assert.deepEqual(colours, ["T-red", "T-accent", "T-yellow", "T-green"]);
});
