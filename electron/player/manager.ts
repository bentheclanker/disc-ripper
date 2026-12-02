/** Main-process side of the player: spawns the libVLC utility process and wires ports. */
import { MessageChannelMain, utilityProcess, type UtilityProcess, type WebContents } from "electron";
import * as fs from "node:fs";
import * as path from "node:path";
import type { OpenTarget, VlcLibSet } from "../../shared/player/protocol";

export class PlayerManager {
  private child: UtilityProcess | null = null;
  private libs: VlcLibSet | null = null;
  private starting: Promise<string> | null = null;
  private onExit?: (why: string) => void;

  constructor(private hostScript: string, private extraArgs: string[], private log: (m: string) => void) {}

  get origin() { return this.libs?.origin; }
  get running() { return Boolean(this.child); }

  setOnExit(fn: (why: string) => void) { this.onExit = fn; }

  /** Start (or restart with other libraries) and connect a fresh port to the renderer. */
  async ensure(libs: VlcLibSet, wc: WebContents): Promise<string> {
    if (this.child && this.libs && this.libs.libvlcPath === libs.libvlcPath && this.starting) return this.starting;
    this.shutdown();
    this.libs = libs;
    const env: Record<string, string> = { ...(process.env as Record<string, string>) };
    if (libs.pluginDir) env.VLC_PLUGIN_PATH = libs.pluginDir;
    if (process.platform === "win32") env.PATH = `${path.dirname(libs.libvlcPath)};${env.PATH ?? ""}`;
    if (process.platform === "linux" && libs.origin === "system") {
      // Linux dev/CI only: Electron's own libffmpeg exports av* symbols that would
      // shadow the system FFmpeg VLC's avcodec plugin needs (ELF global lookup).
      // Preload the system FFmpeg in the player process so VLC gets the full one.
      const dir = "/usr/lib/x86_64-linux-gnu";
      const libsFF = ["libavutil.so.59", "libswresample.so.5", "libavcodec.so.61", "libavformat.so.61"].map((n) => path.join(dir, n)).filter((p) => fs.existsSync(p));
      if (libsFF.length) env.LD_PRELOAD = [...libsFF, env.LD_PRELOAD].filter(Boolean).join(":");
    }
    const child = utilityProcess.fork(this.hostScript, [], { serviceName: "Spindle player (libVLC)", env, stdio: "pipe" });
    this.child = child;
    child.stdout?.on("data", (d) => this.log(`player: ${String(d).trim()}`));
    child.stderr?.on("data", (d) => this.log(`player: ${String(d).trim()}`));
    this.starting = new Promise<string>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("The player didn't start in time.")), 20000);
      child.on("message", (m: { t: string; version?: string; message?: string; m?: string }) => {
        if (m.t === "inited") { clearTimeout(t); resolve(m.version ?? ""); }
        else if (m.t === "init-failed") { clearTimeout(t); reject(new Error(m.message)); }
        else if (m.t === "log") this.log(`player: ${m.m}`);
      });
      child.on("exit", (code) => {
        clearTimeout(t);
        if (this.child === child) {
          this.child = null;
          this.starting = null;
          this.onExit?.(`The player process stopped (code ${code}).`);
        }
        reject(new Error(`The player process stopped (code ${code}).`));
      });
    });
    child.postMessage({ t: "init", libs, args: this.extraArgs });
    const version = await this.starting;
    this.connect(wc);
    return version;
  }

  connect(wc: WebContents) {
    if (!this.child) return;
    const { port1, port2 } = new MessageChannelMain();
    this.child.postMessage({ t: "port" }, [port1]);
    wc.postMessage("player:port", { origin: this.libs?.origin }, [port2]);
  }

  open(target: OpenTarget, startMs?: number) {
    this.child?.postMessage({ t: "control", msg: { t: "open", target, startMs } });
  }

  stop() {
    this.child?.postMessage({ t: "control", msg: { t: "stop" } });
  }

  shutdown() {
    const c = this.child;
    this.child = null;
    this.starting = null;
    if (c) {
      c.postMessage({ t: "shutdown" });
      setTimeout(() => { try { c.kill(); } catch { /* gone */ } }, 1500);
    }
  }
}
