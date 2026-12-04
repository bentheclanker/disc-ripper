import { useEffect, useState } from "react";
import { EMU_SPECS, scaleLabel, outputHeight, type EmuUpscaleOverride, type EmuUpscalePlan } from "../shared/emuUpscale";
import type { EmulatorInfo, GameEntry } from "../shared/games";
import type { SettingKV } from "../shared/gameProfile";

const api = () => window.spindle;

const METHOD: Record<EmuUpscalePlan["method"], string> = {
  cli: "Passed on the command line for this launch",
  "temp-config": "Config file Spindle made for this launch",
  "per-game": "Saved as this game's per-game settings (you opted in)",
  manual: "Not applied automatically",
  off: "Not changed",
};

export function EmuLaunchDialog({ game, emu, onClose, onError }: { game: GameEntry; emu: EmulatorInfo; onClose: () => void; onError: (m: string) => void }) {
  const [override, setOverride] = useState<EmuUpscaleOverride | undefined>(undefined);
  const [plan, setPlan] = useState<EmuUpscalePlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [x, setX] = useState<{ extra?: { kv: SettingKV[]; cli: string[]; notes: string[] }; launchPath?: string; m3u?: boolean }>({});
  const spec = EMU_SPECS[emu.id];

  useEffect(() => {
    let live = true;
    void api().launchPlanV6(game.id, emu.id, override).then((r) => {
      if (live && r.ok) setX({ extra: r.extra, launchPath: r.launchPath, m3u: r.m3u });
      if (!live) return;
      if (r.ok && r.plan) {
        setPlan(r.plan);
        if (!override) setOverride({ mode: r.plan.mode, scale: r.plan.scale, sharpen: r.plan.sharpen });
      } else onError(r.error || "Couldn't work out the upscaling settings.");
    });
    return () => { live = false; };
  }, [game.id, emu.id, JSON.stringify(override)]);

  const set = (o: Partial<EmuUpscaleOverride>) => setOverride((cur) => ({ ...(cur || { mode: "auto" }), ...o }));
  const launch = async () => {
    setBusy(true);
    const r = await api().launchGameV6(game.id, emu.id, override);
    setBusy(false);
    if (!r.ok) onError(r.error || "Couldn't launch.");
    else onClose();
  };
  const cmd = plan ? [emu.label, ...plan.args.map((a) => (a === "{config}" ? `<${plan.tempConfig?.ext || "cfg"} file>` : a)), "<game>"].join(" ") : "";

  return (
    <div className="modal-bg" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal emu-launch" role="dialog" aria-label={`Launch in ${emu.label}`}>
        <h2>Open {game.title} in {emu.label}</h2>
        {!plan ? <p className="muted">Checking your graphics card…</p> : (
          <>
            <div className="emu-tier">
              <span className={`tier-chip t-${plan.tier.tier}`}>{plan.tier.tier === "ultra" ? "4K class" : plan.tier.tier === "high" ? "1440p class" : plan.tier.tier === "mid" ? "1080p class" : "Native class"}</span>
              <span className="muted small">{plan.tier.reason}</span>
            </div>
            <div className="emu-plan">
              <div className="emu-plan-main">
                <strong>{plan.summary}</strong>
                <span className="muted small">{METHOD[plan.method]}</span>
              </div>
              {plan.mode === "auto" && <span className="chip">Auto from GPU</span>}
              {plan.mode === "custom" && <span className="chip warn">Your override</span>}
            </div>
            <fieldset className="emu-override">
              <legend>Upscaling</legend>
              <div className="row">
                <label className="radio"><input type="radio" name="emu-mode" checked={plan.mode === "auto"} onChange={() => set({ mode: "auto" })} /> Auto ({scaleLabel(emu.id, plan.auto)})</label>
                <label className="radio"><input type="radio" name="emu-mode" checked={plan.mode === "custom"} onChange={() => set({ mode: "custom", scale: plan.scale, sharpen: plan.sharpen })} /> Custom</label>
                <label className="radio"><input type="radio" name="emu-mode" checked={plan.mode === "off"} onChange={() => set({ mode: "off" })} /> Off (use {emu.label}’s own settings)</label>
              </div>
              {plan.mode === "custom" && (
                <div className="row">
                  <label>Internal resolution
                    <select value={plan.scale} onChange={(e) => set({ scale: Number(e.target.value) })}>
                      {spec.scales.map((n) => <option key={n} value={n}>{scaleLabel(emu.id, n)} · ~{outputHeight(emu.id, n)}p</option>)}
                    </select>
                  </label>
                  {spec.sharpen && <label className="check"><input type="checkbox" checked={plan.sharpen} onChange={(e) => set({ sharpen: e.target.checked })} /> {spec.sharpen}</label>}
                </div>
              )}
              {emu.id === "duckstation" && plan.perGame && plan.mode !== "off" && (
                <label className="check"><input type="checkbox" checked={!!override?.allowPerGame} onChange={(e) => set({ allowPerGame: e.target.checked })} /> Save DuckStation per-game settings{plan.perGame.path ? ` (${plan.perGame.path})` : ""}</label>
              )}
            </fieldset>
            {x.m3u && <p className="small m3u-note">Disc set: launches the playlist <code>{x.launchPath}</code>, so the emulator can swap discs.</p>}
            {(x.extra && (x.extra.kv.length > 0 || x.extra.cli.length > 0)) && (
              <div className="profile-extra">
                <strong>Per-game profile</strong>
                <ul className="small">
                  {x.extra.kv.map((k) => <li key={`${k.section}/${k.key}`}><code>[{k.section}] {k.key} = {k.value}</code></li>)}
                  {x.extra.cli.map((c) => <li key={c}><code>{c}</code></li>)}
                </ul>
              </div>
            )}
            {plan.args.length > 0 && <pre className="emu-cmd">{cmd}</pre>}
            {plan.tempConfig && <details><summary>Generated {plan.tempConfig.ext.toUpperCase()} settings</summary><pre className="emu-cmd">{plan.tempConfig.content.length > 1200 ? plan.tempConfig.content.split("\n").filter((l) => /upscale|CAS|surface_scale|Resolution Scale|Output Scaling|FidelityFX|^\[|^Video/.test(l)).join("\n") : plan.tempConfig.content}</pre></details>}
            <ul className="emu-notes small">
              {[...plan.notes, ...(x.extra?.notes || [])].map((n) => <li key={n}>{n}</li>)}
            </ul>
            <p className="muted small">{spec.how} Your global emulator settings are never edited.</p>
          </>
        )}
        <div className="row end">
          <button onClick={onClose}>Cancel</button>
          <button className="primary" disabled={!plan || busy} onClick={() => void launch()}>Launch</button>
        </div>
      </div>
    </div>
  );
}
