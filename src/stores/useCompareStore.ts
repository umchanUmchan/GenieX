import { create } from "zustand";
import { arenaSignal, makeRunOnce } from "../lib/arenaRunner";
import { COMPARE_PROMPT, loadComparison, MIN_CONTEXT, modelToCompare, REPLY_TOKENS, saveComparison, usage, type Comparison, type Side, type SideResult } from "../lib/compare";
import { requestDevice } from "../lib/device";
import { loadModel, usageTotals } from "../lib/tauri";
import type { UsageTotals } from "../types/studio";
import { useStudioStore } from "./useStudioStore";

/** `load`: the engine starts on that device. `back`: the model of the chat is loaded again. */
export interface CompareStep {
  side: Side;
  phase: "load" | "answer" | "back";
}

interface CompareState {
  step: CompareStep | null;
  /** Seconds the running answer has taken. */
  seconds: number;
  /** The first side's numbers while the second one runs. */
  npu: SideResult | null;
  result: Comparison | null;
  error: string | null;
  run: () => Promise<void>;
}

const READ_EVERY_MS = 500;

export const useCompareStore = create<CompareState>((set, get) => {
  async function measure(side: Side, model: string): Promise<SideResult> {
    if (arenaSignal.cancelled) throw new Error("cancelled");
    const { contextLength, powerMode } = useStudioStore.getState();
    const lane = { id: side === "npu" ? ("A" as const) : ("B" as const), target: "wos" as const, modelId: model, label: side };
    const settings = { contextLength: Math.max(contextLength, MIN_CONTEXT), powerMode, deviceFor: () => side };
    set({ step: { side, phase: "load" } });
    // Loads the model, so that its loading is not part of the answer.
    await makeRunOnce({ ...settings, prompt: "안녕", maxTokens: 8 })(lane, arenaSignal, true);

    const readings: UsageTotals[] = [];
    const read = async () => {
      const totals = await usageTotals().catch(() => null);
      if (totals) readings.push(totals);
    };
    // The first reading only starts the meter.
    await read();
    readings.length = 0;
    await read();
    const start = performance.now();
    set({ step: { side, phase: "answer" }, seconds: 0 });
    let reading = Promise.resolve();
    const timer = setInterval(() => {
      set({ seconds: (performance.now() - start) / 1000 });
      reading = reading.then(read);
    }, READ_EVERY_MS);
    try {
      const m = await makeRunOnce({ ...settings, prompt: COMPARE_PROMPT, maxTokens: REPLY_TOKENS })(lane, arenaSignal, false);
      const totalMs = performance.now() - start;
      if (m.ttftMs === null || m.tokens === 0) throw new Error("the engine reported no timings");
      clearInterval(timer);
      await reading;
      await read();
      return { firstMs: m.ttftMs, totalMs, tokens: m.tokens, ...usage(readings) };
    } finally {
      clearInterval(timer);
    }
  }

  return {
    step: null,
    seconds: 0,
    npu: null,
    result: loadComparison(),
    error: null,

    run: async () => {
      const studio = useStudioStore.getState();
      const model = modelToCompare(studio);
      // Other PCs may be using this engine; it cannot run on the CPU for them.
      if (!model || studio.runtime?.remoteHost.active || get().step || studio.isStreaming || studio.backendMode !== "live") return;
      arenaSignal.cancelled = false;
      // As for the Arena: no chat, model change or second run while the engine is measured.
      useStudioStore.setState({ isStreaming: true });
      set({ step: { side: "npu", phase: "load" }, npu: null, error: null });
      try {
        const npu = await measure("npu", model);
        set({ npu });
        const cpu = await measure("cpu", model);
        const result = { at: Date.now(), model, npu, cpu };
        saveComparison(result);
        set({ result });
      } catch (err) {
        if (!arenaSignal.cancelled) {
          const text = String(err).replace(/^(Error: )+/, "");
          set({ error: text });
          studio.appendLog("compare", `failed: ${text}`);
        }
      } finally {
        // The engine now runs on the CPU: get the chat's own model ready, or the next question waits.
        set({ step: { side: "cpu", phase: "back" } });
        const s = useStudioStore.getState();
        await loadModel("wos", {
          model: s.activeModelId,
          prompt: "",
          history: [],
          images: [],
          temperature: s.temperature,
          nCtx: s.contextLength,
          powerMode: s.powerMode,
          enableThink: s.enableThink,
          device: requestDevice(s, "wos", s.activeModelId),
        }).catch((err) => studio.appendLog("compare", `could not load the chat model again: ${String(err)}`));
        useStudioStore.setState({ isStreaming: false });
        set({ step: null, npu: null });
      }
    },
  };
});
