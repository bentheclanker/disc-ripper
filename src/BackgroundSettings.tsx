// Background mode options: tray, start with Windows, disc prompts, notifications.
import type { Settings } from "../shared/types";

export function BackgroundSettings({ settings, onPatch, platform }: { settings: Settings; onPatch: (p: Partial<Settings>) => void; platform: string }) {
  return (
    <div className="bg-settings">
      <label className="check">
        <input type="checkbox" checked={settings.closeToTray} onChange={(e) => onPatch({ closeToTray: e.target.checked })} />
        Closing the window keeps Spindle running in the tray
      </label>
      <label className="check">
        <input type="checkbox" checked={settings.startWithWindows} onChange={(e) => onPatch({ startWithWindows: e.target.checked })} />
        Start with Windows, minimised to the tray
      </label>
      <label className="check">
        <input type="checkbox" checked={settings.discPrompt} onChange={(e) => onPatch({ discPrompt: e.target.checked })} />
        When a disc goes in, ask what to do (rip and shrink, rip only, or ignore)
      </label>
      <label className="check">
        <input type="checkbox" checked={settings.notifications} onChange={(e) => onPatch({ notifications: e.target.checked })} />
        Windows notifications when rips, shrinks and watch-folder files finish or fail
      </label>
      <p className="muted small">
        Spindle never rips by itself: a new disc only opens a question, and if nobody answers it goes away. To quit completely, right-click the tray icon and choose Quit Spindle.
        {platform !== "win32" ? " (Start with Windows and disc detection only work on Windows.)" : ""}
      </p>
    </div>
  );
}
