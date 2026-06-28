// Bundle the extension to a single self-contained ESM file (dist/index.js) with
// esbuild. The entry is TSX: esbuild transpiles TypeScript and compiles JSX to
// h(...) calls (jsxFactory "h", fragments "React.Fragment"). The extension never
// imports React — it uses the app's instance via api.react at activate() — so
// nothing is marked external and the bundle resolves to a single file.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const extDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

await build({
  entryPoints: [path.join(extDir, "src", "index.tsx")],
  outfile: path.join(extDir, "dist", "index.js"),
  bundle: true,
  format: "esm",
  target: "es2022",
  jsxFactory: "h",
  jsxFragment: "React.Fragment",
  legalComments: "inline",
});

console.log("[duplicate-detector] built dist/index.js");
