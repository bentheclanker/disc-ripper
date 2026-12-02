// Background mode: tray icon, close-to-tray, start with Windows (hidden), disc prompts and notifications.
import { app, BrowserWindow, Menu, nativeImage, Notification, screen, Tray } from "electron";
import * as path from "node:path";
import { discPromptText, jobNotice, loginItemPlan, resolveChoice, trayTooltip, type DiscChoice, type DiscPromptInfo } from "../shared/background";
import type { Settings } from "../shared/types";

export interface BackgroundDeps {
  win: () => BrowserWindow | null;
  showWindow: () => void;
  settings: () => Settings;
  preload: string;
  indexHtml: string;
  icon: string;
  log: (m: string) => void;
  onChoice: (info: DiscPromptInfo, choice: DiscChoice) => void;
  status: () => { job?: string; watching: number; batch?: string };
  onQuit: () => void;
}

export class Background {
  tray: Tray | null = null;
  quitting = false;
  private prompt: { info: DiscPromptInfo; win?: BrowserWindow; timer?: NodeJS.Timeout; inApp: boolean } | null = null;

  constructor(private deps: BackgroundDeps) {}

  /** Tray icon with Open / Quit. Safe to call more than once. */
  ensureTray() {
    if (this.tray) return;
    const img = nativeImage.createFromPath(this.deps.icon);
    this.tray = new Tray(img.isEmpty() ? nativeImage.createEmpty() : img);
    this.tray.on("click", () => this.deps.showWindow());
    this.tray.on("double-click", () => this.deps.showWindow());
    this.refresh();
  }

  refresh() {
    if (!this.tray) return;
    const st = this.deps.status();
    this.tray.setToolTip(trayTooltip(st));
    this.tray.setContextMenu(Menu.buildFromTemplate([
      { label: "Open Spindle", click: () => this.deps.showWindow() },
      { label: st.job ? `Working: ${st.job}` : "No job running", enabled: false },
      { label: st.watching ? `Watching ${st.watching} folder${st.watching === 1 ? "" : "s"}` : "No watch folders", enabled: false },
      { type: "separator" },
      { label: "Quit Spindle", click: () => this.quit() },
    ]));
  }

  quit() {
    this.quitting = true;
    this.deps.onQuit();
    app.quit();
  }

  /** Close button: hide to the tray instead of quitting when the setting is on. */
  attach(w: BrowserWindow) {
    w.on("close", (e) => {
      if (this.quitting || !this.deps.settings().closeToTray) return;
      e.preventDefault();
      w.hide();
      this.ensureTray();
      if (!hintShown) {
        hintShown = true;
        this.notify("Spindle is still running", "It keeps watching for discs and folders. Right-click the tray icon and choose Quit to exit.");
      }
    });
  }

  /** Start with Windows, minimised to the tray. Only for the installed/portable Windows app. */
  applyLoginItem(enabled: boolean): { applied: boolean; reason?: string } {
    if (process.platform !== "win32") return { applied: false, reason: "Start with Windows only applies on Windows." };
    if (!app.isPackaged) return { applied: false, reason: "Not applied in development builds." };
    const plan = loginItemPlan(enabled, process.env.PORTABLE_EXECUTABLE_FILE);
    app.setLoginItemSettings({ openAtLogin: plan.openAtLogin, path: plan.path, args: plan.args });
    return { applied: true };
  }

  notify(title: string, body: string, onClick?: () => void) {
    if (!this.deps.settings().notifications || !Notification.isSupported()) return;
    const n = new Notification({ title, body, icon: this.deps.icon, silent: false });
    n.on("click", () => (onClick ? onClick() : this.deps.showWindow()));
    n.show();
  }

  jobEnded(kind: Parameters<typeof jobNotice>[0], ok: boolean, name: string, detail?: string) {
    const w = this.deps.win();
    // When you're looking at Spindle the in-app status is enough.
    if (w && w.isVisible() && w.isFocused()) return;
    const n = jobNotice(kind, ok, name, detail);
    this.notify(n.title, n.body);
  }

  get pending(): DiscPromptInfo | null {
    return this.prompt?.info ?? null;
  }

  /** Ask what to do with a new disc. Never acts on its own: closing or timing out means ignore. */
  askDisc(info: DiscPromptInfo) {
    if (this.prompt) this.closePrompt();
    const w = this.deps.win();
    const inApp = Boolean(w && w.isVisible() && !w.isMinimized());
    this.prompt = { info, inApp };
    this.prompt.timer = setTimeout(() => this.choose("ignore"), info.timeoutSec * 1000);
    if (inApp) {
      w!.webContents.send("background:discPrompt", info);
      return;
    }
    const text = discPromptText(info);
    this.notify(text.title, "Choose Rip and shrink, Rip only or Ignore in the Spindle prompt.", () => this.prompt?.win?.focus());
    const area = screen.getPrimaryDisplay().workArea;
    const pw = 420, ph = 236;
    const p = new BrowserWindow({
      width: pw, height: ph, x: area.x + area.width - pw - 16, y: area.y + area.height - ph - 16,
      frame: false, resizable: false, alwaysOnTop: true, skipTaskbar: false, show: false, backgroundColor: "#12141a",
      title: "Spindle: new disc", icon: this.deps.icon,
      webPreferences: { preload: this.deps.preload, contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    p.removeMenu();
    p.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    p.webContents.on("will-navigate", (e) => e.preventDefault());
    p.on("closed", () => { if (this.prompt?.win === p) this.choose("ignore"); });
    p.once("ready-to-show", () => p.showInactive());
    void p.loadFile(this.deps.indexHtml, { hash: "disc-prompt" });
    this.prompt.win = p;
  }

  choose(raw: unknown) {
    const cur = this.prompt;
    if (!cur) return;
    const choice = resolveChoice(raw);
    this.closePrompt();
    this.deps.log(`Disc prompt for ${cur.info.letter}: ${choice}`);
    if (cur.inApp) this.deps.win()?.webContents.send("background:discPrompt", null);
    this.deps.onChoice(cur.info, choice);
  }

  /** A batch takes over the drive: drop any open question without acting. */
  closePromptIfAny() {
    if (!this.prompt) return;
    const inApp = this.prompt.inApp;
    this.closePrompt();
    if (inApp) this.deps.win()?.webContents.send("background:discPrompt", null);
  }

  private closePrompt() {
    const cur = this.prompt;
    this.prompt = null;
    if (!cur) return;
    if (cur.timer) clearTimeout(cur.timer);
    if (cur.win && !cur.win.isDestroyed()) cur.win.destroy();
  }

  /** Test/automation: show the prompt window regardless of the main window. */
  promptWindow(): BrowserWindow | undefined {
    return this.prompt?.win;
  }
}

let hintShown = false;

export function trayIconPath(dir: string): string {
  return path.join(dir, "tray.png");
}
