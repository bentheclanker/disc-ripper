// Rip engine choice: MakeMKV or freemkv. Both are programs the user installs; Spindle bundles and downloads neither.
import type { ToolReport } from "../shared/api";
import { FREEMKV_TESTED_VERSION } from "../shared/freemkv";
import type { Settings } from "../shared/types";

const api = () => window.spindle;

export function EngineCard({ settings, tools, onPatch, onReport, onError, compact }: {
  settings: Settings;
  tools: ToolReport["tools"];
  onPatch: (p: Partial<Settings>) => Promise<void> | void;
  onReport: (r: ToolReport) => void;
  onError: (msg: string) => void;
  compact?: boolean;
}) {
  const fm = tools.freemkv;
  const browse = async (kind: "makemkv" | "freemkv") => {
    try {
      const r = await api().browseTool(kind);
      if (r) onReport(r);
    } catch (e) {
      onError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(e));
    }
  };
  const pick = async (engine: "makemkv" | "freemkv") => {
    await onPatch({ ripEngine: engine });
    onReport(await api().detectTools());
  };
  return (
    <div className="engines" role="radiogroup" aria-label="Rip engine">
      <button type="button" role="radio" aria-checked={settings.ripEngine !== "freemkv"} className={`engine ${settings.ripEngine !== "freemkv" ? "on" : ""}`} onClick={() => void pick("makemkv")}>
        <span className="engine-head"><strong>MakeMKV</strong><i className={tools.makemkv.found ? "ok" : "bad"}>{tools.makemkv.found ? `found ${tools.makemkv.version ?? ""}` : "not installed"}</i></span>
        {!compact && <span className="muted small">The default. Mature title detection and progress. Free while in beta, or buy a key from its author.</span>}
      </button>
      <button type="button" role="radio" aria-checked={settings.ripEngine === "freemkv"} className={`engine ${settings.ripEngine === "freemkv" ? "on" : ""}`} onClick={() => void pick("freemkv")}>
        <span className="engine-head"><strong>freemkv</strong><i className={fm?.found ? (fm.untested ? "warn" : "ok") : "bad"}>{fm?.found ? `found ${fm.version ?? ""}${fm.untested ? " (untested version)" : ""}` : "not installed"}</i></span>
        {!compact && <span className="muted small">An open-source (MIT) command-line ripper. Spindle only runs the freemkv you installed: it doesn't bundle or download it and passes it no keys.</span>}
      </button>
      {settings.ripEngine === "freemkv" && (
        <div className="engine-detail">
          {fm?.found ? <code>{fm.path}</code> : <p className="muted small">{fm?.problem || "freemkv wasn't found on PATH."} Download it yourself from the freemkv project's GitHub releases, then choose freemkv.exe.</p>}
          {fm?.untested && <p className="warn-text small">Spindle was tested with freemkv {FREEMKV_TESTED_VERSION}. Newer versions usually work; if titles or progress look wrong, Spindle shows what it couldn't read instead of guessing.</p>}
          <div className="row">
            <button onClick={() => void browse("freemkv")}>{fm?.found ? "Use a different freemkv.exe…" : "I have it, find freemkv.exe…"}</button>
            <button onClick={() => api().openDownload("freemkv")}>Open the freemkv releases page</button>
          </div>
          {!compact && <p className="muted small">Ripped files go through the same bundled HandBrake shrink as with MakeMKV. Whether a disc can be read is up to freemkv; Spindle adds no decryption.</p>}
        </div>
      )}
      {settings.ripEngine !== "freemkv" && !tools.makemkv.found && (
        <div className="engine-detail row">
          <button className="primary" onClick={() => api().openDownload("makemkv")}>Open makemkv.com download page</button>
          <button onClick={() => void browse("makemkv")}>I have it, find it…</button>
        </div>
      )}
    </div>
  );
}

export function engineReady(settings: Settings, tools: ToolReport["tools"]): boolean {
  return settings.ripEngine === "freemkv" ? Boolean(tools.freemkv?.found) : tools.makemkv.found;
}

export function engineLabel(settings: Settings): string {
  return settings.ripEngine === "freemkv" ? "freemkv" : "MakeMKV";
}
