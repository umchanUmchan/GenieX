import { create } from "zustand";
import { progressPercent } from "../lib/storeLogic";
import { appVersion, updateCheck, updateInstall } from "../lib/tauri";
import type { UpdateInfo } from "../types/studio";
import { useStudioStore } from "./useStudioStore";

interface UpdateState {
  current: string;
  phase: "idle" | "checking" | "installing";
  available: UpdateInfo | null;
  /** The last check finished and found nothing newer. */
  upToDate: boolean;
  /** The notice at the top was closed; the settings still offer the update. */
  dismissed: boolean;
  stage: string;
  pct: number | null;
  error: string | null;
  loadVersion: () => Promise<void>;
  /** `quiet`: the check at start, whose failure only goes to the log (often just no internet). */
  check: (quiet?: boolean) => Promise<void>;
  install: () => Promise<void>;
  dismiss: () => void;
}

const reason = (err: unknown) => String(err).replace(/^Error: /, "");

export const useUpdateStore = create<UpdateState>((set, get) => ({
  current: "",
  phase: "idle",
  available: null,
  upToDate: false,
  dismissed: false,
  stage: "resolve",
  pct: null,
  error: null,

  loadVersion: async () => set({ current: await appVersion() }),

  check: async (quiet = false) => {
    if (get().phase !== "idle") return;
    set({ phase: "checking", error: null, upToDate: false });
    try {
      const available = await updateCheck();
      set({ available, upToDate: !available, dismissed: false });
    } catch (err) {
      useStudioStore.getState().appendLog("update", `Update check failed: ${reason(err)}`);
      if (!quiet) set({ error: reason(err) });
    } finally {
      set({ phase: "idle" });
    }
  },

  install: async () => {
    if (get().phase !== "idle" || !get().available) return;
    set({ phase: "installing", stage: "resolve", pct: null, error: null });
    try {
      await updateInstall((p) => set({ stage: p.stage, pct: progressPercent(p) }));
    } catch (err) {
      useStudioStore.getState().appendLog("update", `Update failed: ${reason(err)}`);
      set({ error: reason(err), phase: "idle" });
    }
  },

  dismiss: () => set({ dismissed: true }),
}));
