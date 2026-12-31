import { beforeEach, expect, it, vi } from "vitest";
import type { ChatRequestPayload, HardwareInfo, ModelCatalogEntry, StreamChunk } from "../types/studio";

const engine = vi.hoisted(() => ({
  asked: [] as ChatRequestPayload[],
  loaded: [] as ChatRequestPayload[],
  during: async (_: ChatRequestPayload) => {},
  error: null as string | null,
}));

vi.mock("../lib/tauri", async (original) => ({
  ...(await original<typeof import("../lib/tauri")>()),
  usageTotals: async () => ({ energyJ: null, meterMs: null, cpuIdleMs: null, cpuAllMs: null }),
  cancelChat: async () => {},
  loadModel: async (_target: string, request: ChatRequestPayload) => {
    engine.loaded.push(request);
    return { badge: "", loadMs: 1 };
  },
  streamChat: async (_target: string, request: ChatRequestPayload, onChunk: (c: StreamChunk) => void) => {
    engine.asked.push(request);
    await engine.during(request);
    onChunk({ done: true, error: engine.error, ttftMs: 5, decodeTps: 20, promptTps: 100, totalTokens: 100 } as StreamChunk);
  },
}));

const { useStudioStore } = await import("./useStudioStore");
const { useCompareStore } = await import("./useCompareStore");
const compare = () => useCompareStore.getState();

beforeEach(() => {
  Object.assign(engine, { asked: [], loaded: [], during: async () => {}, error: null });
  useCompareStore.setState({ step: null, npu: null, result: null, error: null });
  useStudioStore.setState({
    backendMode: "live",
    target: "wos",
    isStreaming: false,
    contextLength: 2048,
    device: "auto",
    hardware: { isWosArm64: true, adapters: [{ kind: "NPU / Compute", isHardware: true }] } as HardwareInfo,
    models: [{ id: "unsloth/Qwen3-4B-GGUF", category: "gguf" }] as ModelCatalogEntry[],
    activeModelId: "unsloth/Qwen3-4B-GGUF",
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
