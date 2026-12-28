import { create } from "zustand";
import { engineVersions, geniexUpdate } from "../lib/tauri";
import type { PartVersion } from "../types/studio";
import { useStudioStore } from "./useStudioStore";

interface EngineUpdateState {
  geniex: PartVersion | null;
  aihub: PartVersion | null;
  phase: "idle" | "checking" | "installing";
  stage: string;
  dismissed: boolean;
  error: string | null;
  /** `quiet`: the check at start, whose failure only goes to the log. */
  check: (quiet?: boolean) => Promise<void>;
  updateGeniex: () => Promise<void>;
  dismiss: () => void;
}

const reason = (err: unknown) => String(err).replace(/^Error: /, "");

export const useEngineUpdateStore = create<EngineUpdateState>((set, get) => ({
  geniex: null,
  aihub: null,
  phase: "idle",
  stage: "download",
  dismissed: false,
  error: null,

  check: async (quiet = false) => {
    if (get().phase !== "idle") return;
    set({ phase: "checking", error: null });
    const { appendLog } = useStudioStore.getState();
    try {
      const { geniex, aihub } = await engineVersions();
      for (const [name, part] of [["GenieX CLI", geniex], ["AI Hub bridge", aihub]] as const) {
        if (part?.error) appendLog("update", `${name} version check failed: ${part.error}`);
      }
      set({ geniex, aihub, dismissed: false, error: quiet ? null : (geniex?.error ?? null) });
    } catch (err) {
      appendLog("update", `Engine version check failed: ${reason(err)}`);
      if (!quiet) set({ error: reason(err) });
    } finally {
      set({ phase: "idle" });
    }
  },

  updateGeniex: async () => {
    if (get().phase !== "idle" || !get().geniex?.newer) return;
    set({ phase: "installing", stage: "download", error: null });
    const studio = useStudioStore.getState();
    try {
      const current = await geniexUpdate((p) => set({ stage: p.stage }));
      set({ geniex: { current, latest: current, newer: false, error: null } });
    } catch (err) {
      studio.appendLog("update", `GenieX update failed: ${reason(err)}`);
      set({ error: reason(err) });
    } finally {
      set({ phase: "idle" });
      await studio.refreshRuntime();
      await studio.refreshCatalog();
    }
  },

  dismiss: () => set({ dismissed: true }),
}));
