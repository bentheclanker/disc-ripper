import type { SpindleApi } from "../shared/api";

declare global {
  interface Window {
    spindle: SpindleApi;
    __gameTab?: "library" | "rip" | "import";
    __demo?: {
      pickTitle: (index: number) => void;
      setName: (name: string) => void;
      setPreset: (id: string) => void;
      setSizePreset: (id: string) => void;
      setTab: (tab: "disc" | "shrink") => void;
      setSection: (section: "movies" | "games") => void;
      setGameTab: (tab: "library" | "rip" | "import") => void;
      setShrinkAfterRip: (on: boolean) => void;
      showLog: (on: boolean) => void;
      expandTitle: (index: number) => void;
      addMkvs: () => void;
      showAdvanced: (on: boolean) => void;
      openOptions: () => void;
    };
  }
}
export {};
