import { describe, expect, it } from "vitest";
import {
  ARENA_PROMPT,
  compare,
  median,
  modeFor,
  runArena,
  stdev,
  summarize,
  uncachedPrompt,
  validateConfig,
  type ArenaConfig,
  type Lane,
  type RunMetrics,
} from "./arena";
import { arenaToMarkdown, barLayout, benchToCsv, benchToJson, benchToMarkdown, reportFileName } from "./report";
import { adapterLabel, engineState, formatMb, formatPercent, formatTps, formatUtil, layerOffload, pushSample, sparkPoints } from "./telemetry";
import type { BenchCell, TelemetrySample } from "../types/studio";

const lane = (id: "A" | "B", target: Lane["target"], modelId = "m"): Lane => ({ id, target, modelId, label: modelId });
const run = (decode: number, ttft = 100, prefill = 200): RunMetrics => ({ ttftMs: ttft, prefillTps: prefill, decodeTps: decode, tokens: 50 });

describe("statistics", () => {
  it("computes median and sample stdev", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeNaN();
    expect(stdev([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(2.138, 3);
    expect(stdev([5])).toBe(0);
  });

  it("summarises runs, ignoring failures and unreported metrics", () => {
    const s = summarize([run(10), run(20), null, { ttftMs: 90, prefillTps: null, decodeTps: 30, tokens: 5 }]);
    expect(s.runs).toBe(3);
    expect(s.failures).toBe(1);
    expect(s.decodeTps?.median).toBe(20);
    expect(s.decodeTps?.n).toBe(3);
    expect(s.prefillTps?.n).toBe(2);
    expect(summarize([null, null]).decodeTps).toBeNull();
  });
});

describe("verdict", () => {
  it("names the faster lane with the multiplier and TTFT gain", () => {
    const a = summarize([run(47.4, 118), run(47.0, 120), run(47.8, 119)]);
    const b = summarize([run(17.7, 410), run(17.5, 400), run(17.9, 405)]);
    const v = compare(a, b);
    expect(v.winner).toBe("A");
    expect(v.ratio).toBeCloseTo(2.68, 1);
    expect(v.ttftRatio).toBeCloseTo(3.4, 0);
    expect(compare(b, a).winner).toBe("B");
  });

  it("calls a tie when the gap is inside the run-to-run noise", () => {
    const a = summarize([run(20), run(30), run(25)]);
    const b = summarize([run(24), run(22), run(27)]);
    expect(compare(a, b).winner).toBeNull();
  });

  it("does not call a winner when a lane has no decode speed", () => {
    const empty = summarize([null]);
    expect(compare(summarize([run(10)]), empty).winner).toBeNull();
  });
});

describe("prompt cache", () => {
  it("gives every run a different start, so a cached prefix cannot cover the prompt", () => {
    const a = uncachedPrompt(ARENA_PROMPT, "1a2b3c4d");
    const b = uncachedPrompt(ARENA_PROMPT, "9f8e7d6c");
    expect(a).not.toBe(b);
    expect(a[1]).not.toBe(b[1]);
    expect(a.endsWith(ARENA_PROMPT)).toBe(true);
  });
});

describe("scheduling", () => {
  const cfg = (a: Lane, b: Lane, runs = 2, warmup = 1): ArenaConfig => ({ lanes: [a, b], prompt: ARENA_PROMPT, warmup, runs, maxTokens: 64 });

  it("runs same-engine lanes one after the other, remote pairs in parallel", () => {
    expect(modeFor(lane("A", "x64"), lane("B", "x64"))).toBe("sequential");
    expect(modeFor(lane("A", "wos"), lane("B", "x64"))).toBe("sequential");
    expect(modeFor(lane("A", "remote"), lane("B", "x64"))).toBe("parallel");
    expect(modeFor(lane("A", "remote"), lane("B", "remote"))).toBe("sequential");
  });

  it("sequential: warm-up excluded, A finishes before B starts", async () => {
    const order: string[] = [];
    const out = await runArena(cfg(lane("A", "x64", "a"), lane("B", "x64", "b")), {
      signal: { cancelled: false },
      runOnce: async (l, _, warm) => {
        order.push(warm ? l.id.toLowerCase() : l.id);
        return run(l.id === "A" ? 40 : 10);
      },
    });
    expect(order.join("")).toBe("aAAbBB");
    expect(out.mode).toBe("sequential");
    expect(out.perLane.A).toHaveLength(2);
    expect(out.verdict.winner).toBe("A");
    expect(out.verdict.ratio).toBeCloseTo(4, 5);
  });

  it("parallel: both lanes are in flight at the same time", async () => {
    let inFlight = 0;
    let peak = 0;
    const out = await runArena(cfg(lane("A", "remote", "a"), lane("B", "x64", "b"), 1, 0), {
      signal: { cancelled: false },
      runOnce: async () => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 15));
        inFlight--;
        return run(10);
      },
    });
    expect(out.mode).toBe("parallel");
    expect(peak).toBe(2);
  });

  it("records failures, stops a lane whose warm-up fails, and honours cancel", async () => {
    const out = await runArena(cfg(lane("A", "x64", "a"), lane("B", "x64", "b"), 3, 1), {
      signal: { cancelled: false },
      runOnce: async (l) => {
        if (l.id === "B") throw new Error("model failed to load");
        return run(10);
      },
    });
    expect(out.errors.B).toEqual(["model failed to load"]);
    expect(out.stats.B.runs).toBe(0);
    expect(out.verdict.winner).toBeNull();

    const sig = { cancelled: false };
    let calls = 0;
    const c = await runArena(cfg(lane("A", "x64", "a"), lane("B", "x64", "b"), 5, 0), {
      signal: sig,
      runOnce: async () => {
        calls++;
        if (calls === 2) sig.cancelled = true;
        return run(10);
      },
    });
    expect(c.cancelled).toBe(true);
    expect(calls).toBe(2);
  });

  it("validates the setup", () => {
    const base = cfg(lane("A", "x64", "a"), lane("B", "x64", "b"));
    expect(validateConfig(base)).toBeNull();
    expect(validateConfig(cfg(lane("A", "x64", "a"), lane("B", "x64", "a")))).toMatch(/identical/);
    expect(validateConfig({ ...base, runs: 0 })).toMatch(/Runs/);
    expect(validateConfig({ ...base, prompt: " " })).toMatch(/prompt/);
    expect(validateConfig(cfg(lane("A", "x64", ""), lane("B", "x64", "b")))).toMatch(/model/);
  });
});

describe("telemetry helpers", () => {
  it("keeps a bounded ring buffer", () => {
    let b: number[] = [];
    for (let i = 0; i < 100; i++) b = pushSample(b, i, 90);
    expect(b).toHaveLength(90);
    expect(b[0]).toBe(10);
    expect(b[89]).toBe(99);
  });

  it("builds sparkline points inside the box", () => {
    expect(sparkPoints([1], 100, 20)).toBe("");
    const pts = sparkPoints([0, 5, 10, null], 100, 20).split(" ");
    expect(pts).toHaveLength(4);
    expect(pts[0]).toBe("1.0,19.0");
    expect(pts[2].endsWith(",1.0")).toBe(true);
    expect(pts[3].endsWith(",19.0")).toBe(true);
    const fixed = sparkPoints([0, 50], 100, 20, 100).split(" ");
    expect(fixed[1].endsWith(",10.0")).toBe(true);
  });

  it("formats values for the HUD", () => {
    expect(formatMb(512)).toBe("512 MB");
    expect(formatMb(2048)).toBe("2.0 GB");
    expect(formatTps(27.44)).toBe("27.4");
    expect(formatTps(312.2)).toBe("312");
    expect(formatTps(null)).toBe("-");
    expect(formatUtil({ available: true, percent: 41.6, instances: 1, reason: null })).toBe("42%");
    expect(formatUtil({ available: false, percent: 0, instances: 0, reason: "x" })).toBe("n/a");
    expect(formatUtil(undefined)).toBe("n/a");
    expect(formatPercent(47.6)).toBe("48%");
    expect(formatPercent(100.4)).toBe("100%");
    expect(formatPercent(null)).toBe("-");
    expect(formatPercent(undefined)).toBe("-");
  });

  it("shows no layer offload in x64 CPU mode", () => {
    expect(layerOffload("x64", false)).toEqual({
      label: "x64 CPU-safe (iGPU off)",
      percent: 0,
    });
    expect(layerOffload("x64", true).percent).toBe(100);
    expect(layerOffload("wos", false).percent).toBe(100);
  });

  it("claims no share for a model split between the card and the CPU", () => {
    expect(layerOffload("x64", true, true)).toEqual({ label: "x64 Vulkan (GPU + CPU)", percent: null });
    expect(layerOffload("x64", false, true).percent).toBe(0);
  });

  it("names the device the user picked instead of the automatic one", () => {
    expect(layerOffload("x64", true, false, "cpu")).toEqual({ label: "x64 CPU only", percent: 0 });
    expect(layerOffload("x64", false, false, "igpu").percent).toBe(100);
    expect(layerOffload("x64", true, false, "dgpu").label).toContain("dGPU only");
    expect(layerOffload("wos", false, false, "cpu").percent).toBe(0);
    expect(layerOffload("wos", false, false, "npu").label).toContain("NPU only");
  });

  it("shows memory only for a graphics card", () => {
    expect(adapterLabel({ kind: "iGPU", isDiscreteGpu: false, dedicatedMb: 128 })).toBe("iGPU");
    expect(adapterLabel({ kind: "dGPU", isDiscreteGpu: true, dedicatedMb: 4096 })).toBe("dGPU · 4.0 GB");
    expect(adapterLabel({ kind: "dGPU", isDiscreteGpu: true, dedicatedMb: null })).toBe("dGPU");
  });

  it("derives the engine chip state", () => {
    const base = { engine: { pid: 1, name: "x", rssMb: 1 }, requestsProcessing: 0, status: null, throughput: null } as unknown as TelemetrySample;
    expect(engineState(null)).toBe("off");
    expect(engineState({ ...base, engine: null })).toBe("off");
    expect(engineState(base)).toBe("idle");
    expect(engineState({ ...base, requestsProcessing: 1 })).toBe("busy");
    const st = (state: string) => ({ ...base, status: { alive: true, version: null, uptimeSeconds: 0, models: [{ id: "m", state, device: "npu", runtime: "qairt", idleSeconds: 0 }] } });
    expect(engineState(st("loading"))).toBe("loading");
    expect(engineState(st("active"))).toBe("busy");
    expect(engineState(st("idle"))).toBe("idle");
  });
});

describe("reports", () => {
  const stat = (m: number, s = 0) => ({ median: m, min: m - s, max: m + s, mean: m, stdev: s });
  const cells: BenchCell[] = [
    { cellId: "a, \"quoted\"", tool: "llama-bench", plugin: "llama_cpp", device: "cpu", model: "m|x.gguf", ttftMs: null, prefillTps: stat(120.456, 2), decodeTps: stat(18.2, 0.4), nPrompt: 512, nGen: 128, repetitions: 3, schemaVersion: null },
    { cellId: "b", tool: "geniex-bench", plugin: "qairt", device: "npu", model: "q", ttftMs: stat(118, 3), prefillTps: stat(312), decodeTps: stat(47.4, 0.5), nPrompt: null, nGen: null, repetitions: null, schemaVersion: "7" },
  ];

  it("escapes CSV fields and rounds numbers", () => {
    const csv = benchToCsv(cells).split("\n");
    expect(csv[0].startsWith("cell_id,tool,plugin")).toBe(true);
    expect(csv[1].startsWith('"a, ""quoted""",llama-bench,llama_cpp,cpu,m|x.gguf,,,120.46,2,18.2,17.8,18.6,0.4,512,128,3')).toBe(true);
    expect(csv[2]).toContain("47.4");
    expect(csv[3]).toBe("");
  });

  it("writes Markdown with escaped pipes and a JSON round trip", () => {
    const md = benchToMarkdown(cells, "T");
    expect(md).toContain("# T");
    expect(md).toContain("m\\|x.gguf");
    expect(md).toContain("47.4 ± 0.5");
    expect(JSON.parse(benchToJson(cells)).cells).toHaveLength(2);
  });

  it("writes the arena verdict once, with both lanes", async () => {
    const cfg: ArenaConfig = { lanes: [lane("A", "x64", "fast"), lane("B", "x64", "slow")], prompt: "p", warmup: 1, runs: 3, maxTokens: 64 };
    const out = await runArena(cfg, { signal: { cancelled: false }, runOnce: async (l) => run(l.id === "A" ? 40 : 10) });
    const md = arenaToMarkdown(cfg, out);
    expect(md).toContain("| A | fast | x64 |");
    expect(md).toContain("| B | slow | x64 |");
    expect(md.match(/4\.00x/g)).toHaveLength(1);
    expect(md).toContain("Mode: sequential. Warm-up 1, measured runs 3, max 64 tokens.");
  });

  it("names files safely and scales bars to fit the whiskers", () => {
    expect(reportFileName("bench", "csv", new Date(2026, 11, 18, 3, 7))).toBe("bench-2026-12-18-0307.csv");
    const bars = barLayout([{ label: "a", value: 40, err: 10 }, { label: "b", value: 20 }, { label: "c", value: null }]);
    expect(bars).toHaveLength(2);
    expect(bars[0].frac).toBeCloseTo(0.8);
    expect(bars[0].frac + bars[0].errFrac).toBeCloseTo(1);
    expect(bars[1].frac).toBeCloseTo(0.4);
    expect(barLayout([])).toEqual([]);
  });
});
