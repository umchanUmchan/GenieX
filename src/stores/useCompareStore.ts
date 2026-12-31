import { create } from "zustand";
import { arenaSignal, makeRunOnce, stopArena } from "../lib/arenaRunner";
import { COMPARE_PROMPT, loadComparison, MIN_CONTEXT, modelToCompare, rememberStuck, REPLY_TOKENS, saveComparison, usage, wasStuck, type Comparison, type Side, type SideResult } from "../lib/compare";
import { requestDevice } from "../lib/device";
import { cancelChat, loadModel, usageTotals } from "../lib/tauri";
import type { UsageTotals } from "../types/studio";
import { useStudioStore } from "./useStudioStore";

/** `load`: the engine starts on that device. `back`: the model of the chat is loaded again. */
export interface CompareStep {
  side: Side;
  phase: "load" | "answer" | "back";
}

/**
 * `battery`: the CPU of the Snapdragon test PC then wrote less than one token in 10 seconds, against
 * 4 or more in one second when plugged in. `slow`: a side was not done within `SIDE_LIMIT_MS`.
 */
export type Ended = "battery" | "slow";

interface CompareState {
  step: CompareStep | null;
  /** Seconds the running answer has taken. */
  seconds: number;
  /** The first side's numbers while the second one runs. */
  npu: SideResult | null;
  result: Comparison | null;
  error: string | null;
  /** Why the app itself did not start or finish the comparison. */
  ended: Ended | null;
  /** The chat's model did not open again. `now`: in this run, so the user has to be told. */
  stuck: "now" | "before" | null;
  run: () => Promise<void>;
}

const READ_EVERY_MS = 500;
/** One side with its loading. The slowest one that finished took 41 seconds. */
export const SIDE_LIMIT_MS = 120_000;
/** Opening the model again takes about 4 seconds. */
export const BACK_LIMIT_MS = 60_000;
/** Refusals of the app itself: they say nothing about the NPU. */
const NOT_ASKED = /DEVICE_UNAVAILABLE|RUNTIME_MISSING|A response is being generated|^cancelled$/;

export const useCompareStore = create<CompareState>((set, get) => {
  /** Ends the running measurement as Stop does, and keeps why. */
  async function end(why: Ended): Promise<void> {
    if (arenaSignal.cancelled) return;
    set({ ended: why });
    await stopArena().catch(() => {});
  }

  async function measure(side: Side, model: string): Promise<SideResult> {
    if (arenaSignal.cancelled) throw new Error("cancelled");
    const { contextLength, powerMode } = useStudioStore.getState();
    const lane = { id: side === "npu" ? ("A" as const) : ("B" as const), target: "wos" as const, modelId: model, label: side };
    const settings = { contextLength: Math.max(contextLength, MIN_CONTEXT), powerMode, deviceFor: () => side };

    // Runs from the loading on: on battery that alone takes minutes.
    let readings: UsageTotals[] = [];
    let start: number | null = null;
    const read = async () => {
      if (start !== null) set({ seconds: (performance.now() - start) / 1000 });
      const totals = await usageTotals().catch(() => null);
      if (totals) readings.push(totals);
      // Again if it was ended already: a request that had just begun may have missed it.
      if (arenaSignal.cancelled) await cancelChat().catch(() => {});
      // The charger was pulled out meanwhile.
      else if (totals?.onBattery) await end("battery");
    };
    let reading = Promise.resolve();
    const readNow = () => (reading = reading.then(read));
    const timer = setInterval(readNow, READ_EVERY_MS);
    let ending = Promise.resolve();
    const limit = setTimeout(() => (ending = end("slow")), SIDE_LIMIT_MS);
    try {
      set({ step: { side, phase: "load" } });
      // Loads the model, so that its loading is not part of the answer. This also starts the meter.
      await makeRunOnce({ ...settings, prompt: "안녕", maxTokens: 8 })(lane, arenaSignal, true);
      await readNow();
      readings = [];
      await readNow();
      if (arenaSignal.cancelled) throw new Error("cancelled");

      start = performance.now();
      set({ step: { side, phase: "answer" }, seconds: 0 });
      const m = await makeRunOnce({ ...settings, prompt: COMPARE_PROMPT, maxTokens: REPLY_TOKENS })(lane, arenaSignal, false);
      const totalMs = performance.now() - start;
      if (m.ttftMs === null || m.tokens === 0) throw new Error("the engine reported no timings");
      clearInterval(timer);
      await readNow();
      if (arenaSignal.cancelled) throw new Error("cancelled");
      return { firstMs: m.ttftMs, totalMs, tokens: m.tokens, ...usage(readings) };
    } finally {
      clearInterval(timer);
      clearTimeout(limit);
      // Or they could still end what comes next.
      await Promise.all([reading, ending]);
    }
  }

  /**
   * The engine now runs on the CPU: gets the chat's own model ready, or the next question waits.
   * Says why the NPU failed at it; null when it worked, the user pressed Stop, or it was not asked.
   */
  async function loadChatModel(): Promise<string | null> {
    const s = useStudioStore.getState();
    // Stop may have ended the measuring. Pressed again, it ends this too.
    arenaSignal.cancelled = false;
    const load = loadModel("wos", {
      model: s.activeModelId,
      prompt: "",
      history: [],
      images: [],
      temperature: s.temperature,
      nCtx: s.contextLength,
      powerMode: s.powerMode,
      enableThink: s.enableThink,
      device: requestDevice(s, "wos", s.activeModelId),
    }).then(
      () => null,
      (err) => (arenaSignal.cancelled || NOT_ASKED.test(String(err)) ? null : String(err)),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<string>((done) => {
      timer = setTimeout(() => done(`no answer in ${BACK_LIMIT_MS / 1000} s`), BACK_LIMIT_MS);
    });
    const failed = await Promise.race([load, late]);
    clearTimeout(timer);
    if (failed) await cancelChat().catch(() => {});
    return failed;
  }

  return {
    step: null,
    seconds: 0,
    npu: null,
    result: loadComparison(),
    error: null,
    ended: null,
    stuck: wasStuck() ? "before" : null,

    run: async () => {
      const studio = useStudioStore.getState();
      const model = modelToCompare(studio);
      // Other PCs may be using this engine; it cannot run on the CPU for them.
      if (!model || studio.runtime?.remoteHost.active || get().step || get().stuck || studio.isStreaming || studio.backendMode !== "live") return;
      arenaSignal.cancelled = false;
      // As for the Arena: no chat, model change or second run while the engine is measured.
      useStudioStore.setState({ isStreaming: true });
      set({ step: { side: "npu", phase: "load" }, npu: null, error: null, ended: null });
      // Before the engine is touched. A PC that does not answer here is taken as plugged in.
      if ((await usageTotals().catch(() => null))?.onBattery) {
        set({ step: null, ended: "battery" });
        useStudioStore.setState({ isStreaming: false });
        return;
      }
      try {
        const npu = await measure("npu", model);
        set({ npu });
        const cpu = await measure("cpu", model);
        const result = { at: Date.now(), model, npu, cpu };
        saveComparison(result);
        set({ result });
      } catch (err) {
        const { ended } = get();
        if (ended) studio.appendLog("compare", `ended: ${ended}`);
        else if (!arenaSignal.cancelled) {
          const text = String(err).replace(/^(Error: )+/, "");
          set({ error: text });
          studio.appendLog("compare", `failed: ${text}`);
        }
      } finally {
        set({ step: { side: "cpu", phase: "back" } });
        const failed = await loadChatModel();
        if (failed) {
          studio.appendLog("compare", `could not load the chat model again: ${failed}`);
          rememberStuck();
          set({ stuck: "now" });
        }
        useStudioStore.setState({ isStreaming: false });
        set({ step: null, npu: null });
      }
    },
  };
});
