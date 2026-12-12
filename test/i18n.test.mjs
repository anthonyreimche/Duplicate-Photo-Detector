// Duplicate Photo Detector in the interface's language (Safelight 3.2.11,
// #326). Its text is keyed by the English: the panel and its status lines read
// it through api.i18n, and what it registers (the panel's title, the shortcut,
// the Library sort, Preferences) Safelight translates under the same keys.
// Every locale file translates every key the extension shows; en.json holds
// only the English plural forms.
// Run: node --test test/i18n.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { build } from "esbuild";
import { LOCALES, fakeI18n, locale } from "./support/i18n.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const manifest = JSON.parse(await readFile(path.join(root, "safelight.json"), "utf8"));
const outfile = path.join(await mkdtemp(path.join(tmpdir(), "dup-i18n-")), "index.mjs");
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

const Section = () => null;
const kit = Object.fromEntries(
  ["Button", "Card", "Badge", "SegmentedControl", "Select", "ProgressBar", "Stack", "Row"].map((name) => [name, () => null]),
);
const Thumbnail = () => null;
const isKit = (type) => type === Section || type === Thumbnail || Object.values(kit).includes(type);
const tokens = new Proxy({}, { get: (_t, key) => `T-${String(key)}` });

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
  return hook;
}

/** The extension over a fake host in `language`, recording what it registers. */
function host({ language = "en", messages = {}, narrow = false } = {}) {
  const { i18n, asked } = fakeI18n({ language, messages });
  const photos = ["a", "b"].map((id) => ({ id, filename: `${id}.jpg`, folder: "f", flag: "none", fileSize: 1024 }));
  const catalog = hookStore({
    photos,
    select() {},
    selectAll() {},
    setActivePhoto() {},
    applyFlag: async (ids, flag) => {
      const set = new Set(ids);
      catalog.setState({ photos: catalog.getState().photos.map((p) => (set.has(p.id) ? { ...p, flag } : p)) });
    },
  });
  const registered = { panels: [], keybindings: [], settings: [], sorts: [] };
  let scan;
  activate({
    react: {
      createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat() }),
      // A narrow rail: the sensitivity segments were seen not to fit.
      useState: (v) => [narrow && v === 0 ? 400 : v, () => {}],
      useEffect: () => {},
      useRef: (v) => ({ current: v }),
    },
    i18n,
    ui: { ...kit, Section, tokens },
    components: { Thumbnail },
    stores: {
      create: (init) => (scan = hookStore(init)),
      useCatalogStore: catalog,
      useUIStore: hookStore({ sortField: "dateCreated", sortDirection: "desc", setSort() {} }),
    },
    catalog: { readPreview: async () => null },
    settings: { get: (_k, d) => d, set() {}, onChange: () => () => {} },
    preferences: { open() {} },
    navigation: { goTo() {} },
    registerLibrarySort: (c) => registered.sorts.push(c),
    registerGridFilter() {},
    registerKeybinding: (c) => registered.keybindings.push(c),
    registerSettings: (c) => registered.settings.push(c),
    registerPanel: (c) => registered.panels.push(c),
  });
  const draw = () => expand({ type: registered.panels[0].component, props: {}, children: [] });
  return { asked, registered, scan, draw };
}

/** Every element of a rendered tree, expanding the extension's own components
 *  and the element a Section takes in its header. */
function expand(node) {
  if (Array.isArray(node)) return node.flatMap(expand);
  if (!node || typeof node !== "object") return [];
  const header = node.type === Section ? expand(node.props.right) : [];
  const inner = typeof node.type === "function" && !isKit(node.type) ? expand(node.type(node.props)) : node.children.flatMap(expand);
  return [node, ...header, ...inner];
}

const textOf = (e) => e.children.filter((c) => typeof c === "string").join("");
const GROUPS = [
  { key: "g1", kinds: ["identical", "similar", "burst", "rawjpeg"], memberIds: ["a", "b"], keeperId: "a", bytes: 2048 },
];

/** Each state the panel has, drawn over a fresh host apiece. */
const STATES = [
  () => {},
  (h) => h.scan.setState({ busy: true, progress: { done: 1, total: 2 } }),
  (h) => h.scan.setState({ scannedAt: 1, configSig: "older", groups: GROUPS, showOnlyDuplicates: true, status: "x" }),
  (h) => h.scan.setState({ scannedAt: 1, groups: [], showOnlyDuplicates: true }),
];

/** The status lines its scan and actions set, as written in scan.ts. */
async function statusKeys() {
  const source = await readFile(path.join(root, "src", "scan.ts"), "utf8");
  return [...source.matchAll(/\bsay\(\s*"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`));
}

/** Every key the extension shows: what it registers, what its panel asks for
 *  in every state it has, and its status lines. */
async function shownKeys() {
  const keys = new Set([manifest.name, ...(await statusKeys())]);
  for (const [i, state] of STATES.entries()) {
    for (const narrow of [false, true]) {
      const h = host({ narrow });
      if (i === 0 && !narrow) {
        for (const p of h.registered.panels) keys.add(p.title);
        for (const k of h.registered.keybindings) keys.add(k.label);
        for (const s of h.registered.sorts) keys.add(s.label);
        for (const s of h.registered.settings) {
          if (s.title) keys.add(s.title);
          for (const f of s.fields) {
            keys.add(f.label);
            if (f.hint) keys.add(f.hint);
            for (const o of f.options ?? []) keys.add(o.label);
          }
        }
      }
      state(h);
      h.draw();
      for (const k of h.asked) keys.add(k);
      deactivate();
    }
  }
  return keys;
}

const forms = (message) => (typeof message === "string" ? [message] : Object.values(message));
const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

test("declares the languages it ships, and needs the Safelight that reads them", async () => {
  const files = (await readdir(LOCALES)).map((f) => f.replace(/\.json$/, "")).sort();
  assert.deepEqual([...manifest.languages.available].sort(), files);
  assert.equal(manifest.minAppVersion, "3.2.11");
});

test("translates every key it shows, in every language, with the same placeholders", async () => {
  const keys = [...(await shownKeys())].sort();
  const source = await readFile(path.join(root, "src", "index.tsx"), "utf8");
  const literals = [...source.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`));
  assert.deepEqual(literals.filter((k) => !keys.includes(k)), [], "a panel text no state drew");
  for (const code of manifest.languages.available.filter((c) => c !== "en")) {
    const table = locale(code);
    assert.deepEqual(keys.filter((k) => !(k in table)), [], `${code} is missing`);
    assert.deepEqual(Object.keys(table).filter((k) => !keys.includes(k)), [], `${code} has unused`);
    for (const k of keys) for (const form of forms(table[k])) assert.deepEqual(placeholders(form), placeholders(k), `${code} ${k}`);
  }
});

test("gives English only the plural forms of keys it shows", async () => {
  const keys = await shownKeys();
  for (const [k, message] of Object.entries(locale("en"))) {
    assert.ok(keys.has(k), k);
    assert.equal(typeof message, "object", k);
    for (const form of forms(message)) assert.deepEqual(placeholders(form), placeholders(k), k);
  }
});

test("draws the panel, its sets and their badges in the language in use", (t) => {
  t.after(deactivate);
  const fr = locale("fr");
  const h = host({ language: "fr", messages: fr });
  h.scan.setState({ scannedAt: 1, groups: GROUPS });
  const tree = h.draw();
  const buttons = tree.filter((e) => e.type === kit.Button).map(textOf);
  assert.ok(buttons.includes(fr["Re-scan Library"]));
  assert.ok(buttons.includes(`${fr["Flag extras"]} ⚑`));
  assert.ok(!buttons.includes("Re-scan Library"));
  const badges = tree.filter((e) => e.type === kit.Badge).map(textOf);
  assert.deepEqual(badges, [fr.Identical, fr.Similar, fr.Burst, fr["RAW+JPEG"], fr.Keep]);
  const count = tree.find((e) => e.type === kit.Card).children[0].children[1];
  assert.deepEqual(textOf(count).split(" "), ["2 photos ·", "2.0 KB", "en", "trop"]);
});

test("sets its status lines in the language in use, the count picking the plural form", async (t) => {
  t.after(deactivate);
  const de = locale("de");
  const h = host({ language: "de", messages: de });
  h.scan.setState({ scannedAt: 1, groups: GROUPS });
  const flag = h.draw().find((e) => e.type === kit.Button && textOf(e) === de["Flag extras"]);
  await flag.props.onClick();
  assert.equal(h.scan.getState().status, "1 Duplikat als abgelehnt markiert.");
});
