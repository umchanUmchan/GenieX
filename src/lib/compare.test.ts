import { describe, expect, it } from "vitest";
import type { HardwareInfo, ModelCatalogEntry, UsageTotals } from "../types/studio";
import { loadComparison, modelToCompare, rememberStuck, saveComparison, shortNumber, usage, verdict, wasStuck, type Comparison, type SideResult } from "./compare";

const snapdragon = { isWosArm64: true, adapters: [{ kind: "NPU / Compute", isHardware: true }] } as HardwareInfo;
const intel = { isWosArm64: false, adapters: [{ kind: "NPU / Compute", isHardware: true }] } as HardwareInfo;
const npuOnly = { id: "qualcomm/Qwen3-VL-4B", category: "aihub" } as ModelCatalogEntry;
const both = { id: "unsloth/Qwen3-4B-Instruct-2507-GGUF", category: "gguf" } as ModelCatalogEntry;
const local = { id: "local-gguf/Qwen3-4B", category: "local" } as ModelCatalogEntry;

describe("the model to compare with", () => {
  const pick = (hardware: HardwareInfo | null, models: ModelCatalogEntry[], activeModelId: string, target: "wos" | "x64" | "remote" = "wos") =>
    modelToCompare({ hardware, target, models, activeModelId });

  it("is the one in use, and only if it was tried", () => {
    const other = (id: string) => ({ ...both, id });
    expect(pick(snapdragon, [npuOnly, both], both.id)).toBe(both.id);
    // GenieX lists it without the size that was picked in the store.
    expect(pick(snapdragon, [both], `${both.id}:Q4_0`)).toBe(`${both.id}:Q4_0`);
    // The NPU stopped answering after a comparison with Qwen3.5 4B while the chat used Qwen3 VL.
    expect(pick(snapdragon, [npuOnly, both], npuOnly.id)).toBeNull();
    for (const m of [other("unsloth/Qwen3.5-4B-GGUF"), other(`${both.id}:Q8_0`), local]) expect(pick(snapdragon, [both, m], m.id)).toBeNull();
  });

  it("is none where the NPU or the CPU cannot be used", () => {
    expect(pick(snapdragon, [npuOnly], npuOnly.id)).toBeNull();
    expect(pick(snapdragon, [], both.id)).toBeNull();
    expect(pick(intel, [local], local.id, "x64")).toBeNull();
    expect(pick(snapdragon, [local], local.id, "x64")).toBeNull();
    expect(pick(intel, [both], both.id)).toBeNull();
    expect(pick(null, [both], both.id)).toBeNull();
    expect(pick(snapdragon, [both], both.id, "remote")).toBeNull();
  });
});

const at = (energyJ: number | null, meterMs: number | null, cpuIdleMs: number | null = 0, cpuAllMs: number | null = 0): UsageTotals => ({ energyJ, meterMs, cpuIdleMs, cpuAllMs, onBattery: false });

describe("what was used in between", () => {
  it("goes by the meter's own clock, which moves once a second", () => {
    // 10 W before the start, then 20 W; every value is read twice.
    const readings = [at(10, 1000), at(10, 1000), at(25, 2000), at(25, 2000), at(45, 3000), at(45, 3000), at(65, 4000), at(65, 4000)];
    expect(usage(readings).watts).toBe(20);
  });

  it("says nothing about power it could not measure", () => {
    expect(usage([at(null, null), at(null, null)]).watts).toBeNull();
    expect(usage([]).watts).toBeNull();
    expect(usage([at(10, 1000), at(20, 2000), at(30, 3000)]).watts).toBeNull();
    // The meter started again from zero.
    expect(usage([at(90, 1000), at(95, 2000), at(1, 3000), at(2, 4000)]).watts).toBeNull();
  });

  it("reads the processor's use from its idle time", () => {
    expect(usage([at(null, null, 100, 1000), at(null, null, 150, 1500), at(null, null, 300, 2000)]).cpuPercent).toBe(80);
    expect(usage([at(null, null, null, null), at(null, null, null, null)]).cpuPercent).toBeNull();
  });
});

const side = (totalMs: number, watts: number | null, tokens = 100): SideResult => ({ firstMs: 1000, totalMs, tokens, cpuPercent: 50, watts });

describe("the verdict", () => {
  it("names the faster side, whichever it is", () => {
    const npu = verdict({ npu: side(8000, 17), cpu: side(20000, 50) });
    expect(npu).toMatchObject({ faster: "npu", times: 2.5, thriftier: "npu" });
    expect(npu.part).toBeCloseTo(0.136, 3);
    expect(verdict({ npu: side(8000, 17), cpu: side(5000, 60) })).toMatchObject({ faster: "cpu", times: 1.6, thriftier: "npu" });
    expect(verdict({ npu: side(8000, 40), cpu: side(5000, 30) })).toMatchObject({ faster: "cpu", thriftier: "cpu" });
  });

  it("does not make much of a small difference or of missing numbers", () => {
    expect(verdict({ npu: side(8000, null), cpu: side(8500, 50) })).toMatchObject({ faster: "same", thriftier: null });
    expect(verdict({ npu: side(8000, 17, 100), cpu: side(3000, 50, 40) })).toMatchObject({ faster: null, thriftier: null });
  });

  it("writes numbers short", () => {
    expect([1.62, 2, 9.94, 9.96, 11.4].map(shortNumber)).toEqual(["1.6", "2", "9.9", "10", "11"]);
  });
});

it("keeps the last result, and drops a damaged one", () => {
  let kept: string | null = null;
  const store = { getItem: () => kept, setItem: (_: string, v: string) => void (kept = v) };
  expect(loadComparison(store)).toBeNull();
  const c: Comparison = { at: 1, model: "m", npu: side(1, null), cpu: side(2, 3) };
  saveComparison(c, store);
  expect(loadComparison(store)).toEqual(c);
  for (const bad of ["{", "[]", '{"at":1,"model":"m","npu":{},"cpu":{}}']) {
    kept = bad;
    expect(loadComparison(store)).toBeNull();
  }
});

it("remembers that the NPU stopped answering", () => {
  let kept: string | null = null;
  const store = { getItem: () => kept, setItem: (_: string, v: string) => void (kept = v) };
  expect(wasStuck(store)).toBe(false);
  rememberStuck(store);
  expect(wasStuck(store)).toBe(true);
});
