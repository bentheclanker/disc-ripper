import { build } from "esbuild";

const common = {
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  external: ["electron", "koffi"],
  sourcemap: false,
  logLevel: "info",
};
await build({ ...common, entryPoints: ["electron/main.ts"], outfile: "dist-electron/main.cjs" });
await build({ ...common, entryPoints: ["electron/preload.ts"], outfile: "dist-electron/preload.cjs" });
await build({ ...common, entryPoints: ["electron/player/host.ts"], outfile: "dist-electron/playerHost.cjs" });
