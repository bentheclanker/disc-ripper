import { copyFileSync, mkdirSync } from "node:fs";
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

// Guest preload for the Browser tab's <webview>: runs in the page's renderer, so it targets the browser.
await build({
  ...common,
  platform: "browser",
  target: "chrome130",
  entryPoints: ["electron/browserGuest.ts"],
  outfile: "dist-electron/browserGuest.cjs",
  loader: { ".glsl": "text" },
  plugins: [{
    name: "raw-suffix",
    setup(b) {
      b.onResolve({ filter: /\?raw$/ }, (a) => ({ path: new URL(a.path.replace(/\?raw$/, ""), "file://" + a.resolveDir + "/").pathname, namespace: "file" }));
    },
  }],
});
mkdirSync("dist-electron", { recursive: true });
copyFileSync("electron/assets/tray.png", "dist-electron/tray.png");
