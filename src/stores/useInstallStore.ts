import { create } from "zustand";
import { progressPercent } from "../lib/storeLogic";
import { downloadX64Runtime, sttDownloadModel, sttDownloadRuntime } from "../lib/tauri";
import type { InstallProgress } from "../types/studio";
import { useStudioStore } from "./useStudioStore";

export type InstallKind = "engine" | "voice";

interface InstallState {
  busy: InstallKind | null;
  stage: string;
  pct: number | null;
  error: { kind: InstallKind; text: string } | null;
  /** Downloads one of the helper programs. State lives here so that changing pages cannot start it twice. */
  install: (kind: InstallKind) => Promise<void>;
}

export const useInstallStore = create<InstallState>((set, get) => ({
  busy: null,
  stage: "resolve",
  pct: null,
  error: null,

  install: async (kind) => {
    if (get().busy) return;
    set({ busy: kind, stage: "resolve", pct: null, error: null });
    const onProgress = (p: InstallProgress) => set({ stage: p.stage, pct: progressPercent(p) });
    const studio = useStudioStore.getState();
    try {
      if (kind === "engine") {
        await downloadX64Runtime(onProgress);
      } else {
        if (!studio.stt?.runtimeFound) await sttDownloadRuntime(onProgress);
        if (!studio.stt?.models.length) await sttDownloadModel("base", onProgress);
      }
    } catch (err) {
      const text = String(err).replace(/^Error: /, "");
      set({ error: { kind, text } });
      studio.appendLog("install", `${kind} failed: ${text}`);
    } finally {
      await studio.refreshRuntime();
      await studio.refreshCatalog();
      await studio.refreshStt();
      await studio.refreshCaps();
      set({ busy: null });
    }
  },
}));
