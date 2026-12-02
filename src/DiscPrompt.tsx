// "A disc went in — what should Spindle do?" Used as an in-app dialog and as the small tray prompt window.
import { useEffect, useState } from "react";
import type { DiscChoice, DiscPromptInfo } from "../shared/background";

export function DiscPromptBody({ info, onChoose, compact }: { info: DiscPromptInfo; onChoose: (c: DiscChoice) => void; compact?: boolean }) {
  const [left, setLeft] = useState(info.timeoutSec);
  useEffect(() => {
    setLeft(info.timeoutSec);
    const t = setInterval(() => setLeft((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(t);
  }, [info]);
  return (
    <div className={`disc-prompt ${compact ? "compact" : ""}`}>
      <div className="dp-head">
        <span className="dp-disc" aria-hidden />
        <div>
          <strong>Disc in {info.letter}:</strong>
          <div className="dp-name">{info.name}</div>
        </div>
      </div>
      <p className="muted small">What should Spindle do? It uses {info.engine === "freemkv" ? "freemkv" : "MakeMKV"} and picks the main movie. Nothing happens until you choose.</p>
      <div className="dp-actions">
        <button className="primary" autoFocus onClick={() => onChoose("rip-shrink")}>Rip and shrink</button>
        <button onClick={() => onChoose("rip")}>Rip only</button>
        <button onClick={() => onChoose("ignore")}>Ignore</button>
      </div>
      <div className="row spread small">
        <button className="link" onClick={() => onChoose("open")}>Open Spindle to choose the title…</button>
        <span className="muted">Closes in {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")} (ignore)</span>
      </div>
    </div>
  );
}

/** The standalone prompt window (index.html#disc-prompt). */
export function DiscPromptWindow() {
  const [info, setInfo] = useState<DiscPromptInfo | null>(null);
  useEffect(() => {
    void window.spindle.discPrompt().then(setInfo);
  }, []);
  if (!info) return <div className="boot">…</div>;
  return (
    <div className="prompt-window">
      <DiscPromptBody info={info} compact onChoose={(c) => void window.spindle.chooseDisc(c)} />
    </div>
  );
}
