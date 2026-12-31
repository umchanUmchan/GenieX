import { beforeEach, expect, it, vi } from "vitest";
import type { ChatRequestPayload, HardwareInfo, ModelCatalogEntry, StreamChunk } from "../types/studio";

const engine = vi.hoisted(() => ({
  asked: [] as ChatRequestPayload[],
  loaded: [] as ChatRequestPayload[],
  during: async (_: ChatRequestPayload) => {},
  error: null as string | null,
  /** What opening the chat's model does; `stop` is the app's own Stop. */
  opens: async () => {},
  stop: () => {},
  battery: false,
}));

vi.mock("../lib/tauri", async (original) => ({
  ...(await original<typeof import("../lib/tauri")>()),
  usageTotals: async () => ({ energyJ: null, meterMs: null, cpuIdleMs: null, cpuAllMs: null, onBattery: engine.battery }),
  cancelChat: async () => engine.stop(),
  loadModel: async (_target: string, request: ChatRequestPayload) => {
    engine.loaded.push(request);
    await engine.opens();
    return { badge: "", loadMs: 1 };
  },
  streamChat: async (_target: string, request: ChatRequestPayload, onChunk: (c: StreamChunk) => void) => {
    engine.asked.push(request);
    await engine.during(request);
    onChunk({ done: true, error: engine.error, ttftMs: 5, decodeTps: 20, promptTps: 100, totalTokens: 100 } as StreamChunk);
  },
}));

const { useStudioStore } = await import("./useStudioStore");
const { BACK_LIMIT_MS, SIDE_LIMIT_MS, useCompareStore } = await import("./useCompareStore");
const compare = () => useCompareStore.getState();

beforeEach(() => {
  Object.assign(engine, { asked: [], loaded: [], during: async () => {}, error: null, opens: async () => {}, stop: () => {}, battery: false });
  useCompareStore.setState({ step: null, npu: null, result: null, error: null, ended: null, stuck: null });
  useStudioStore.setState({
    backendMode: "live",
    target: "wos",
    isStreaming: false,
    contextLength: 2048,
    device: "auto",
    hardware: { isWosArm64: true, adapters: [{ kind: "NPU / Compute", isHardware: true }] } as HardwareInfo,
    models: [{ id: "unsloth/Qwen3-4B-Instruct-2507-GGUF", category: "gguf" }] as ModelCatalogEntry[],
    activeModelId: "unsloth/Qwen3-4B-Instruct-2507-GGUF",
  });
});

it("asks both the same, loads each first, and gives the chat its own model back", async () => {
  engine.during = async () => expect(useStudioStore.getState().isStreaming).toBe(true);
  await compare().run();
  expect(engine.asked.map((r) => [r.device, r.maxTokens])).toEqual([["npu", 8], ["npu", 100], ["cpu", 8], ["cpu", 100]]);
  const [npu, cpu] = [engine.asked[1], engine.asked[3]].map((r) => r.prompt.replace(/^\[\w+\] /, ""));
  expect(npu).toBe(cpu);
  // The guide does not fit the short memory that was set; the chat keeps its setting.
  expect(engine.asked.every((r) => r.nCtx === 4096)).toBe(true);
  expect(engine.loaded.map((r) => [r.device, r.nCtx])).toEqual([["auto", 2048]]);
  expect(compare().result).toMatchObject({ npu: { firstMs: 5, tokens: 100, watts: null }, cpu: { tokens: 100 } });
  expect(compare().step).toBeNull();
  expect(useStudioStore.getState().isStreaming).toBe(false);
});

it("ends at Stop without an error or a result", async () => {
  engine.during = async (r) => {
    if (r.device === "npu" && r.maxTokens === 100) await useStudioStore.getState().stopStreaming();
  };
  await compare().run();
  expect(engine.asked).toHaveLength(2);
  expect(engine.loaded).toHaveLength(1);
  expect(compare()).toMatchObject({ result: null, error: null, step: null });
  expect(useStudioStore.getState().isStreaming).toBe(false);
});

it("says why it failed and keeps the earlier result", async () => {
  await compare().run();
  const before = compare().result;
  engine.error = "HTTP 500";
  await compare().run();
  expect(compare().error).toBe("HTTP 500");
  expect(compare().result).toBe(before);
  expect(useStudioStore.getState().isStreaming).toBe(false);
});

it("does not start during a reply, or while other PCs use this engine", async () => {
  useStudioStore.setState({ isStreaming: true });
  await compare().run();
  useStudioStore.setState({ isStreaming: false, runtime: { remoteHost: { active: true } } as never });
  await compare().run();
  useStudioStore.setState({ runtime: null });
  expect(engine.asked).toHaveLength(0);
});

/** The engine hangs, as on the test PC, until Stop ends the load. */
const hangs = () => new Promise<void>((_, end) => (engine.stop = () => end("cancelled")));

it("can be stopped while the chat's model opens again, which is no fault of the NPU", async () => {
  engine.opens = hangs;
  const run = compare().run();
  await vi.waitFor(() => expect(engine.loaded).toHaveLength(1));
  expect(compare().step?.phase).toBe("back");
  await useStudioStore.getState().stopStreaming();
  await run;
  expect(compare()).toMatchObject({ step: null, stuck: null });
  expect(compare().result).not.toBeNull();
  expect(useStudioStore.getState().isStreaming).toBe(false);
});

it("gives up on an NPU that does not answer, says so, and does not try again", async () => {
  vi.useFakeTimers();
  try {
    engine.opens = hangs;
    const stop = vi.fn();
    const run = compare().run();
    await vi.waitFor(() => expect(engine.loaded).toHaveLength(1));
    engine.stop = stop;
    await vi.advanceTimersByTimeAsync(BACK_LIMIT_MS);
    await run;
    // The load must not go on behind the user's back.
    expect(stop).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
  expect(compare()).toMatchObject({ step: null, stuck: "now" });
  expect(useStudioStore.getState().isStreaming).toBe(false);
  await compare().run();
  expect(engine.asked).toHaveLength(4);
});

it("blames the NPU for a load it failed at, not for one the app refused", async () => {
  engine.opens = () => Promise.reject("DEVICE_UNAVAILABLE: geniex serve was started by another program");
  await compare().run();
  expect(compare().stuck).toBeNull();
  engine.opens = () => Promise.reject("warm-up request failed: connection closed");
  await compare().run();
  expect(compare().stuck).toBe("now");
});

it("asks for the charger before it touches the engine", async () => {
  engine.battery = true;
  await compare().run();
  expect(engine.asked).toHaveLength(0);
  expect(engine.loaded).toHaveLength(0);
  expect(compare()).toMatchObject({ step: null, ended: "battery", error: null });
  expect(useStudioStore.getState().isStreaming).toBe(false);
  engine.battery = false;
  await compare().run();
  expect(compare().ended).toBeNull();
  expect(compare().result).not.toBeNull();
});

it.each([
  ["npu", 8],
  ["npu", 100],
  ["cpu", 8],
  ["cpu", 100],
] as const)("ends at once when the charger is pulled out: %s, %i tokens", async (device, tokens) => {
  engine.during = async (r) => {
    if (r.device !== device || r.maxTokens !== tokens) return;
    engine.battery = true;
    await new Promise<void>((end) => (engine.stop = end));
  };
  const began = performance.now();
  await compare().run();
  expect(performance.now() - began).toBeLessThan(2000);
  expect(engine.asked[engine.asked.length - 1]).toMatchObject({ device, maxTokens: tokens });
  expect(compare()).toMatchObject({ step: null, ended: "battery", error: null, result: null, stuck: null });
  expect(engine.loaded).toHaveLength(1);
  expect(useStudioStore.getState().isStreaming).toBe(false);
});

it("stops a request that missed the first stop", async () => {
  let stops = 0;
  engine.during = async (r) => {
    if (r.device !== "cpu") return;
    engine.battery = true;
    await new Promise<void>((end) => (engine.stop = () => void (++stops === 2 && end())));
  };
  await compare().run();
  expect(stops).toBe(2);
  expect(compare()).toMatchObject({ ended: "battery", stuck: null });
});

it("does not wait for a side that takes minutes, wherever it hangs", async () => {
  for (const tokens of [8, 100]) {
    vi.useFakeTimers();
    try {
      engine.loaded = [];
      engine.during = async (r) => {
        if (r.device === "cpu" && r.maxTokens === tokens) await new Promise<void>((end) => (engine.stop = end));
      };
      const run = compare().run();
      await vi.advanceTimersByTimeAsync(SIDE_LIMIT_MS);
      await run;
    } finally {
      vi.useRealTimers();
    }
    expect(compare()).toMatchObject({ step: null, ended: "slow", error: null, result: null, stuck: null });
    expect(engine.loaded).toHaveLength(1);
    expect(useStudioStore.getState().isStreaming).toBe(false);
  }
});
