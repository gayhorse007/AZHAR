// Bundles the stdio bin (dist/index.js) and the server module (dist/server.js) into self-contained ESM files.
// @azhar/sdk is private to this workspace, so it is inlined; every published dependency stays external.
import { readFileSync } from "node:fs";
import { build } from "esbuild";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const external = Object.keys(pkg.dependencies ?? {}).flatMap((d) => [d, `${d}/*`]);

await build({
  entryPoints: ["src/index.ts", "src/server.ts"],
  outdir: "dist",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  sourcemap: true,
  external,
  define: { __AZHAR_MCP_VERSION__: JSON.stringify(pkg.version) },
  logLevel: "warning",
});
