// Browser tab: an in-app Chromium page (own session) with live FSR 1 / Anime4K upscaling of the page's main <video>.
// Works only for video the browser lets Spindle read. DRM (EME/Widevine) isn't supported and isn't worked around.
import { useEffect, useRef, useState } from "react";
import { normalizeAddress, RTX_HINT, statusLine, type GuestStatus } from "../shared/browserUpscale";

type WebviewEl = HTMLElement & {
  src: string;
  loadURL(u: string): Promise<void>;
  goBack(): void;
  goForward(): void;
  reload(): void;
  stop(): void;
  canGoBack(): boolean;
  canGoForward(): boolean;
  getURL(): string;
  send(channel: string, ...args: unknown[]): void;
};

interface Cfg { enabled: boolean; upscaler: "fsr" | "anime4k" | "off"; compare: "off" | "split" | "side"; split: number; sharpness: number }

export function BrowserView({ active, request }: { active: boolean; request?: { url: string; n: number } | null }) {
  const ref = useRef<WebviewEl | null>(null);
  const [ready, setReady] = useState(false);
  const [address, setAddress] = useState("");
  const [url, setUrl] = useState("about:blank");
  const [title, setTitle] = useState("");
  const [loading, setLoading] = useState(false);
  const [nav, setNav] = useState({ back: false, fwd: false });
  const [status, setStatus] = useState<GuestStatus | null>(null);
  const [cfg, setCfg] = useState<Cfg>({ enabled: true, upscaler: "fsr", compare: "off", split: 0.5, sharpness: 0.2 });
  const [hint, setHint] = useState(false);

  useEffect(() => {
    const w = ref.current;
    if (!w) return;
    const sync = () => {
      setUrl(w.getURL());
      setAddress(w.getURL() === "about:blank" ? "" : w.getURL());
      setNav({ back: w.canGoBack(), fwd: w.canGoForward() });
    };
    const on: [string, (e: Event & Record<string, unknown>) => void][] = [
      ["dom-ready", () => { setReady(true); sync(); }],
      ["did-navigate", () => { sync(); setStatus(null); }],
      ["render-process-gone", () => setStatus(null)],
      ["did-navigate-in-page", sync],
      ["did-start-loading", () => setLoading(true)],
      ["did-stop-loading", () => { setLoading(false); sync(); }],
      ["page-title-updated", (e) => setTitle(String(e.title ?? ""))],
      ["ipc-message", (e) => { if (e.channel === "upscale:status") setStatus((e.args as GuestStatus[])[0]); }],
    ];
    for (const [n, f] of on) w.addEventListener(n, f as EventListener);
    return () => { for (const [n, f] of on) w.removeEventListener(n, f as EventListener); };
  }, []);

  // Push settings to the page whenever they change, and after each load.
  useEffect(() => {
    if (ready && ref.current) ref.current.send("upscale:set", { ...cfg, upscaler: cfg.upscaler === "off" ? "off" : cfg.upscaler });
  }, [cfg, ready, url]);

  const pending = useRef<string | null>(null);
  useEffect(() => {
    if (!request) return;
    if (ready) go(request.url);
    else pending.current = request.url;
  }, [request]);
  useEffect(() => {
    if (ready && pending.current) { const u = pending.current; pending.current = null; go(u); }
  }, [ready]);

  function go(input: string) {
    const target = normalizeAddress(input);
    setAddress(target === "about:blank" ? "" : target);
    // A <webview> only takes commands once it's attached (dom-ready); before that, queue the address.
    if (!ready || !ref.current) { pending.current = target; return; }
    try { void ref.current.loadURL(target).catch(() => undefined); } catch { pending.current = target; }
  }

  const set = (p: Partial<Cfg>) => setCfg((c) => ({ ...c, ...p }));
  const line = statusLine(cfg.enabled ? status : status && status.state === "blocked" ? status : status ? { ...status, state: "off" } : null);
  const blocked = status?.state === "blocked";

  return (
    <div className={`browser ${active ? "" : "hidden"}`}>
      <div className="browser-bar">
        <button aria-label="Back" disabled={!nav.back} onClick={() => ref.current?.goBack()}>←</button>
        <button aria-label="Forward" disabled={!nav.fwd} onClick={() => ref.current?.goForward()}>→</button>
        <button aria-label={loading ? "Stop" : "Reload"} onClick={() => (loading ? ref.current?.stop() : ref.current?.reload())}>{loading ? "✕" : "↻"}</button>
        <form className="address" onSubmit={(e) => { e.preventDefault(); go(address); }}>
          <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Type a web address or search" spellCheck={false} aria-label="Address" />
        </form>
        <button className="primary" onClick={() => go(address)}>Go</button>
      </div>
      <div className="browser-tools">
        <label className="check"><input type="checkbox" checked={cfg.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> Upscale video</label>
        <div className="seg" role="group" aria-label="Upscaler">
          {(["fsr", "anime4k"] as const).map((m) => (
            <button key={m} className={cfg.upscaler === m ? "on" : ""} disabled={!cfg.enabled} onClick={() => set({ upscaler: m })}>{m === "fsr" ? "FSR 1" : "Anime4K"}</button>
          ))}
        </div>
        <div className="seg" role="group" aria-label="Compare">
          {(["off", "split", "side"] as const).map((m) => (
            <button key={m} className={cfg.compare === m ? "on" : ""} disabled={!cfg.enabled} onClick={() => set({ compare: m })}>{m === "off" ? "No compare" : m === "split" ? "Split" : "Side by side"}</button>
          ))}
        </div>
        {cfg.compare === "split" && (
          <label className="inline">Split <input type="range" min={0.05} max={0.95} step={0.01} value={cfg.split} onChange={(e) => set({ split: Number(e.target.value) })} /></label>
        )}
        {cfg.upscaler === "fsr" && (
          <label className="inline">Sharpen <input type="range" min={0} max={1} step={0.05} value={cfg.sharpness} disabled={!cfg.enabled} onChange={(e) => set({ sharpness: Number(e.target.value) })} /></label>
        )}
        <button className="link" onClick={() => setHint(!hint)}>RTX Video Super Resolution?</button>
      </div>
      {(line || hint) && (
        <div className={`browser-status ${blocked ? "blocked" : status?.state === "upscaling" ? "live" : ""}`}>
          {line && <span>{blocked ? "🔒 " : status?.state === "upscaling" ? "● " : ""}{line}</span>}
          {(hint || blocked) && <span className="muted small rtx-hint">{RTX_HINT}</span>}
        </div>
      )}
      <div className="browser-page">
        <webview ref={ref as never} src="about:blank" partition="persist:spindle-browser" webpreferences="contextIsolation=yes, sandbox=yes" />
        {url === "about:blank" && !loading && (
          <div className="browser-start">
            <h2>Upscale web video</h2>
            <p className="muted">Open a page with a video. Spindle finds the main video and draws an FSR 1 or Anime4K upscaled copy over it, live, on your GPU. Use the compare buttons to see the difference.</p>
            <ul className="muted small">
              <li>Works with ordinary, non-DRM video: your own media server, public-domain archives, open video sites.</li>
              <li>Netflix, Disney+, Prime Video and other DRM (Widevine) streams can't play or be upscaled here. Spindle doesn't include Widevine or any way around DRM.</li>
              <li>Videos served from another site without CORS can play but can't be read, so they aren't upscaled.</li>
              <li>{RTX_HINT}</li>
            </ul>
            <p className="muted small">This tab has its own cookies and storage, separate from the rest of Spindle. No pop-up windows, downloads, camera, microphone or location access.</p>
          </div>
        )}
      </div>
      {title && <div className="browser-title muted small">{title}</div>}
    </div>
  );
}
