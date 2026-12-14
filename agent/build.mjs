import { build } from "esbuild";

await build({
  entryPoints: ["runtime/main.ts"],
  platform: "node",
  target: "node22",
  format: "esm",
  bundle: true,
  banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" },
  outfile: "dist/main.mjs",
});
