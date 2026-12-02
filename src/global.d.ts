import type { SpindleApi } from "../shared/api";

declare global {
  interface Window {
    spindle: SpindleApi;
    __demo?: {
      pickTitle: (index: number) => void;
      setName: (name: string) => void;
      setPreset: (id: string) => void;
      showLog: (on: boolean) => void;
      expandTitle: (index: number) => void;
    };
  }
}
export {};
