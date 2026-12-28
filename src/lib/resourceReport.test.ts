import { describe, expect, it } from "vitest";
import type { AdapterUsage, HardwareInfo, LogLine, StreamChunk } from "../types/studio";
import { pcSections } from "./pcInfo";
import { filterLogs, hideUserName, recordTable, replyTable, resourceReport } from "./resourceReport";
import { adapterMemory, adapterNames, formatClock, formatMemory, replyRecord, trendLines, type RecordedSample, type ReplyRecord } from "./telemetry";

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
const last: StreamChunk = {
  token: "", reasoning: "", done: true, ttftMs: 412, decodeTps: 11.94, promptTps: 86.2, engineBadge: "llama.cpp", totalTokens: 210,
  promptTokens: 640, cachedTokens: 512, engineBuild: "b2566-252282aa", truncated: false, error: null,
};
const request = { source: "chat", target: "x64", model: "Qwen3-4B", device: "cpu", contextLength: 4096 } as const;
const hardware: HardwareInfo = {
  osName: "Windows", osVersion: "11 (26200)", osRelease: "25H2", arch: "x86_64", isWosArm64: false, pcModel: "Dell Inc. Precision 7560", biosVersion: "1.30.0",
  cpuBrand: "Intel(R) Core(TM) i7-11850H", physicalCores: 8, logicalCores: 16, cpuMhz: 2496, cpuFeatures: ["AVX2", "AVX-512"], totalRamGb: 31.7, usedRamGb: 12,
  geniexDetected: true, geniexPath: "C:\\Users\\pc\\geniex.exe", x64RuntimeDir: "C:\\Users\\pc\\AppData\\x", x64RuntimeReady: true,
  adapters: [
    { name: "Intel(R) UHD Graphics", kind: "iGPU", isHardware: true, supportsCompute: true, supportsGraphics: true, isDiscreteGpu: false, isIntegratedGpu: true, dedicatedMb: 128, driverVersion: "31.0.101.4502" },
    { name: "Microsoft Basic Render Driver", kind: "Software", isHardware: false, supportsCompute: true, supportsGraphics: true, isDiscreteGpu: false, isIntegratedGpu: false },
  ],
};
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

describe("reply speed", () => {
  it("records a finished reply only", () => {
    expect(replyRecord(request, 1000, 19_500, last)).toMatchObject({ tsMs: 19_500, totalMs: 18_500, prefillTps: 86.2, decodeTps: 11.94, promptTokens: 640, replyTokens: 210 });
    expect(replyRecord(request, 0, 1, { ...last, done: false })).toBeNull();
    expect(replyRecord(request, 0, 1, { ...last, error: "engine stopped" })).toBeNull();
    expect(replyRecord(request, 0, 1, { ...last, totalTokens: 0 })).toBeNull();
  });

  it("lists speeds and token counts, n/a where the engine gave none", () => {
    const t = new Date(2026, 11, 28, 22, 5, 9).getTime();
    const rows = replyTable([replyRecord(request, t - 18_500, t, last), replyRecord(request, t, t, { ...last, promptTps: null, cachedTokens: null, truncated: true })] as ReplyRecord[]);
    const cells = rows.map((r) => r.trim().split(/ {2,}/));
    expect(cells[1]).toEqual(["22:05:09", "chat", "x64", "cpu", "llama.cpp b2566-252282aa", "Qwen3-4B", "4096", "412", "86.2", "11.9", "640", "512", "210", "18.5", "no"]);
    expect(cells[2].slice(7)).toEqual(["412", "n/a", "11.9", "640", "n/a", "210", "0.0", "yes"]);
  });
});

describe("PC details", () => {
  it("lists the hardware without software adapters or missing values", () => {
    const sections = pcSections({ ...hardware, biosVersion: null });
    expect(sections.map((s) => s.title)).toEqual(["PC", "Processor", "iGPU"]);
    expect(Object.fromEntries(sections[0].rows)).toEqual({ Model: "Dell Inc. Precision 7560", System: "Windows 11 (26200), 25H2, x64", RAM: "31.7 GB" });
    expect(Object.fromEntries(sections[1].rows)).toMatchObject({ Cores: "8 cores, 16 threads", Clock: "2.50 GHz", Instructions: "AVX2, AVX-512" });
    expect(Object.fromEntries(sections[2].rows)).toMatchObject({ Memory: "shares the RAM", Driver: "31.0.101.4502" });
  });

  it("never shows a folder, which can hold the account name", () => {
    expect(JSON.stringify(pcSections(hardware))).not.toMatch(/Users/);
  });
});

describe("resource report", () => {
  const report = (record: RecordedSample[], logs: LogLine[] = []) =>
    resourceReport({ record, replies: [], logs, hardware: null, version: "0.4.2", now: new Date(2026, 11, 28, 22, 6, 0).getTime() });

  it("lists every sample with n/a for what could not be measured", () => {
    const rows = recordTable([sample({ throughput: { prefillTps: 80, decodeTps: 11.5, avgPrefillTps: 80, avgDecodeTps: 11 } }), sample({ cpuPercent: null, engine: null, adapters: [adapter({ util: util(null), sharedMb: null, dedicatedMb: null })] })]);
    const cells = rows.map((r) => r.trim().split(/ {2,}/));
    expect(cells[0]).toEqual(["time", "target", "CPU %", "engine CPU %", "RAM GB", "engine RAM MB", "iGPU %", "iGPU mem MB", "iGPU engine MB", "prefill tok/s", "decode tok/s"]);
    expect(cells[1]).toEqual(["22:05:09", "x64", "51", "49", "13.4", "2900", "12", "964", "n/a", "80.0", "11.5"]);
    expect(cells[2]).toEqual(["22:05:09", "x64", "n/a", "n/a", "13.4", "n/a", "n/a", "n/a", "n/a", "-", "-"]);
  });

  it("keeps the memory of a model that is no longer loaded, and why a load is unknown", () => {
    const devices = [{ name: "Vulkan0", kind: "gpu" as const, modelMb: 2100.4, contextMb: 288, computeMb: 301.75 }];
    const text = report([
      sample({ engineMemory: { devices, layersOffloaded: [37, 37] } }),
      sample({ adapters: [adapter({ kind: "NPU / Compute", util: util(null) })] }),
    ]);
    expect(text).toMatch(/GPU Vulkan0 +2100 +288 +302 +2690/);
    expect(text).toContain("Layers on GPU/NPU: 37 of 37");
    expect(text).toContain("NPU load: not measurable: llama.cpp on the Hexagon NPU (1 of 2 samples)");
  });

  it("does not call an adapter unmeasured because of the first sample", () => {
    const first = { available: false, percent: 0, instances: 0, reason: "collecting (first sample)" };
    expect(report([sample({ adapters: [adapter({ util: first })] }), sample()])).not.toContain("iGPU load:");
  });

  it("writes the time the same way on every PC", () => {
    expect(formatClock(new Date(2026, 11, 28, 0, 5, 9).getTime())).toBe("00:05:09");
  });

  it("works before anything was measured", () => {
    const text = report([], [line("studio_boot", "started")]);
    expect(text).toContain("Nothing was recorded.");
    expect(text).toContain("No model was loaded.");
    expect(text).toContain("No reply was finished.");
    expect(text.trimEnd().endsWith("[22:05:09] [studio_boot] started")).toBe(true);
  });

  it("has the PC and the speed of every reply", () => {
    const text = resourceReport({ record: [], replies: [replyRecord(request, 0, 1, last)!], logs: [], hardware, version: "0.4.2", now: 0 });
    expect(text).toContain("== AI speed, 1 replies ==");
    expect(text).toMatch(/Driver: +31\.0\.101\.4502/);
    expect(text).not.toMatch(/C:\\Users/);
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
