import { useEffect, useRef, useState } from "react";
import type { FromHost, ToHost } from "../../shared/player/protocol";

/** Receives the MessagePort the preload forwards and keeps the newest one. */
export function usePlayerPort(onMessage: (m: FromHost, port: MessagePort) => void) {
  const [port, setPort] = useState<MessagePort | null>(null);
  const handler = useRef(onMessage);
  handler.current = onMessage;
  useEffect(() => {
    const onWin = (e: MessageEvent) => {
      if (e.source !== window || e.data?.type !== "spindle-player-port" || !e.ports?.[0]) return;
      const p = e.ports[0];
      p.onmessage = (ev) => handler.current(ev.data as FromHost, p);
      p.start();
      setPort((old) => {
        old?.close();
        return p;
      });
    };
    window.addEventListener("message", onWin);
    return () => window.removeEventListener("message", onWin);
  }, []);
  const send = (m: ToHost) => port?.postMessage(m);
  return { port, send };
}
