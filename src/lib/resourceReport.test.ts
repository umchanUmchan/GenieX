import { describe, expect, it } from "vitest";
import type { AdapterUsage, LogLine } from "../types/studio";
import { filterLogs, hideUserName, recordTable, resourceReport } from "./resourceReport";
import { adapterMemory, adapterNames, formatMemory, trendLines, type RecordedSample } from "./telemetry";

const util = (percent: number | null) =>
  percent === null
    ? { available: false, percent: 0, instances: 0, reason: "not measurable: llama.cpp on the Hexagon NPU" }
    : { available: true, percent, instances: 1, reason: null };
const adapter = (over: Partial<AdapterUsage>): AdapterUsage => ({
  name: "Intel(R) UHD Graphics", kind: "iGPU", util: util(12), dedicatedMb: 64, dedicatedTotalMb: 128, sharedMb: 900, engineMb: null, ...over,
});
const sample = (over: Partial<RecordedSample> = {}): RecordedSample => ({
  tsMs: new Date(2026, 11, 28, 22, 5, 9).getTime(), target: "x64", appRssMb: 90, ramUsedGb: 13.4, ramTotalGb: 31.7, cpuPercent: 51.2,
  engine: { pid: 1, name: "llama-server.exe", rssMb: 2900, cpuPercent: 48.6 },
  gpu: util(12), npu: util(null), adapters: [adapter({})], engineMemory: null, engineMemoryNote: null, gpuSplit: false,
  throughput: null, requestsProcessing: 0, kvCacheRatio: null, status: null, notes: [], ...over,
});
const line = (source: string, message: string): LogLine => ({ id: message, ts: "22:05:09", source, message });

describe("adapter memory", () => {
  it("counts a card's own memory, and the RAM the others share", () => {
    expect(adapterMemory(adapter({}))).toEqual({ usedMb: 964, totalMb: null });
    const card = adapter({ kind: "dGPU", dedicatedMb: 3000, dedicatedTotalMb: 8192 });
    expect(formatMemory(adapterMemory(card))).toBe("2.9/8.0 GB");
  });

  it("says n/a when Windows does not report it", () => {
    expect(formatMemory(adapterMemory(adapter({ dedicatedMb: null, sharedMb: null })))).toBe("n/a");
    expect(formatMemory(adapterMemory(adapter({ kind: "dGPU", dedicatedMb: null })))).toBe("n/a");
  });

  it("numbers adapters of the same kind", () => {
    expect(adapterNames([{ kind: "dGPU" }, { kind: "iGPU" }, { kind: "dGPU" }, { kind: "NPU / Compute" }])).toEqual(["dGPU 1", "iGPU", "dGPU 2", "NPU"]);
  });
});

describe("trend lines", () => {
  it("breaks the line where nothing was measured instead of drawing 0", () => {
    const t = [0, 2000, 4000, 6000].map((x) => ({ t: x, v: x === 4000 ? null : 50 }));
    const lines = trendLines(t, 100);
    expect(lines.map((l) => l.length)).toEqual([2, 1]);
    expect(lines.flat().every((p) => p.y === 0.5)).toBe(true);
    expect(lines[1][0].x).toBe(1);
  });

  it("breaks the line at a pause and copes with little data", () => {
    expect(trendLines([{ t: 0, v: 1 }, { t: 2000, v: 1 }, { t: 60_000, v: 1 }], 1)).toHaveLength(2);
    expect(trendLines([], 1)).toEqual([]);
    expect(trendLines([{ t: 5, v: 0 }], 1)).toEqual([[{ x: 0, y: 1 }]]);
  });
});

describe("resource report", () => {
  const report = (record: RecordedSample[], logs: LogLine[] = []) =>
    resourceReport({ record, logs, hardware: null, version: "0.4.2", now: new Date(2026, 11, 28, 22, 6, 0).getTime() });

  it("lists every sample with n/a for what could not be measured", () => {
    const rows = recordTable([sample(), sample({ cpuPercent: null, engine: null, adapters: [adapter({ util: util(null), sharedMb: null, dedicatedMb: null })] })]);
    const cells = rows.map((r) => r.trim().split(/ {2,}/));
    expect(cells[0]).toEqual(["time", "target", "CPU %", "engine CPU %", "RAM GB", "engine RAM MB", "iGPU %", "iGPU mem MB", "iGPU engine MB", "tok/s"]);
    expect(cells[1]).toEqual(["22:05:09", "x64", "51", "49", "13.4", "2900", "12", "964", "n/a", "-"]);
    expect(cells[2]).toEqual(["22:05:09", "x64", "n/a", "n/a", "13.4", "n/a", "n/a", "n/a", "n/a", "-"]);
  });

  it("keeps the memory of a model that is no longer loaded, and why a load is unknown", () => {
    const devices = [{ name: "Vulkan0", kind: "gpu" as const, modelMb: 2100.4, contextMb: 288, computeMb: 301.75 }];
    const text = report([
      sample({ engineMemory: { devices, layersOffloaded: [37, 37] } }),
      sample({ adapters: [adapter({ kind: "NPU / Compute", util: util(null) })] }),
    ]);
    expect(text).toMatch(/GPU Vulkan0 +2100 +288 +302 +2690/);
    expect(text).toContain("Layers on GPU/NPU: 37 of 37");
    expect(text).toContain("NPU: not measurable: llama.cpp on the Hexagon NPU");
  });

  it("works before anything was measured", () => {
    const text = report([], [line("studio_boot", "started")]);
    expect(text).toContain("Nothing was recorded.");
    expect(text).toContain("No model was loaded.");
    expect(text.trimEnd().endsWith("[22:05:09] [studio_boot] started")).toBe(true);
  });

  it("leaves the Windows account name out", () => {
    expect(hideUserName("C:\\Users\\Jane Doe\\AppData\\x.gguf")).toBe("C:\\Users\\<user>\\AppData\\x.gguf");
    expect(hideUserName("'C:/Users/이준표/models\\a.gguf' and c:\\\\users\\\\pc\\\\b")).toBe("'C:/Users/<user>/models\\a.gguf' and c:\\\\users\\\\<user>\\\\b");
    expect(hideUserName("D:\\models\\Users.gguf")).toBe("D:\\models\\Users.gguf");
    expect(report([], [line("llama-server", "loading model 'C:/Users/pc/AppData/m.gguf'")])).not.toContain("/pc/");
  });
});

describe("log search", () => {
  const logs = [line("llama-server", "load_tensors: Vulkan0 model buffer size = 1 MiB"), line("storage", "buffer"), line("geniex", "ready")];
  it("needs every word, in any case", () => {
    expect(filterLogs(logs, " BUFFER vulkan0 ", false)).toEqual([logs[0]]);
    expect(filterLogs(logs, "", false)).toHaveLength(3);
  });
  it("can show the engines alone", () => {
    expect(filterLogs(logs, "", true)).toEqual([logs[0], logs[2]]);
  });
});
