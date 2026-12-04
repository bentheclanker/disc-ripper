import type { SpindleApi } from "../shared/api";

declare global {
  interface Window {
    spindle: SpindleApi;
    __gameTab?: "library" | "rip" | "import" | "sets" | "saves" | "steam";
    __emuLaunch?: (gameId: string, emu: import("../shared/games").EmulatorId) => void;
    __demo?: {
      pickTitle: (index: number) => void;
      setName: (name: string) => void;
      setPreset: (id: string) => void;
      setSizePreset: (id: string) => void;
      setTab: (tab: "disc" | "shrink" | "library" | "watch") => void;
      setSection: (section: "movies" | "games" | "player" | "browser") => void;
      setGameTab: (tab: "library" | "rip" | "import" | "sets" | "saves" | "steam") => void;
      setShrinkAfterRip: (on: boolean) => void;
      showLog: (on: boolean) => void;
      expandTitle: (index: number) => void;
      addMkvs: () => void;
      showAdvanced: (on: boolean) => void;
      openOptions: () => void;
      playFile: (path: string) => void;
      upscaleFile: (path: string) => void;
      browse?: (url: string) => void;
      setBatchMode?: (on: boolean) => void;
      showDiscPrompt?: (on: boolean) => void;
      scrollOptions?: (id: string) => void;
    };
  }
}
declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      webview: React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & { src?: string; partition?: string; webpreferences?: string; allowpopups?: string };
    }
  }
}
export {};
