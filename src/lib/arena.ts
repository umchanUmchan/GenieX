// A/B Arena logic: lanes, scheduling, statistics and the winner call. Pure and
// framework-free so it is unit-tested; the Tauri-facing runner lives in arenaRunner.ts.

import type { TargetMode } from "../types/studio";

export interface Lane {
  id: "A" | "B";
  target: TargetMode;
  modelId: string;
  /** Short label shown in the UI. */
  label: string;
}

/** What one streamed reply measured. Fields the engine did not report stay null. */
export interface RunMetrics {
  ttftMs: number | null;
  prefillTps: number | null;
  decodeTps: number | null;
  tokens: number;
}

export interface MetricStat {
  median: number;
  min: number;
  max: number;
  stdev: number;
  /** Measured runs that reported this metric. */
  n: number;
}

export interface LaneStats {
  ttftMs: MetricStat | null;
  prefillTps: MetricStat | null;
  decodeTps: MetricStat | null;
  runs: number;
  failures: number;
}

export type ArenaMode = "sequential" | "parallel";

/**
 * Two lanes on the same engine share RAM, cores and thermals, so they run one after the
 * other. Parallel is only offered when a lane runs on another machine (the remote host).
 */
export function modeFor(a: Pick<Lane, "target">, b: Pick<Lane, "target">): ArenaMode {
  return a.target !== b.target && (a.target === "remote" || b.target === "remote")
    ? "parallel"
    : "sequential";
}

export function median(values: number[]): number {
  if (values.length === 0) return NaN;
  const s = [...values].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function stdev(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const v = values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1);
  return Math.sqrt(v);
}

function stat(values: number[]): MetricStat | null {
  const v = values.filter((x) => Number.isFinite(x) && x > 0);
  if (v.length === 0) return null;
  return { median: median(v), min: Math.min(...v), max: Math.max(...v), stdev: stdev(v), n: v.length };
}

/** Summarises the measured runs of one lane (warm-up runs are excluded by the caller). */
export function summarize(runs: (RunMetrics | null)[]): LaneStats {
  const ok = runs.filter((r): r is RunMetrics => r !== null);
  const pick = (f: (r: RunMetrics) => number | null) =>
    stat(ok.map(f).filter((x): x is number => x !== null));
  return {
    ttftMs: pick((r) => r.ttftMs),
    prefillTps: pick((r) => r.prefillTps),
    decodeTps: pick((r) => r.decodeTps),
    runs: ok.length,
    failures: runs.length - ok.length,
  };
}

export interface Verdict {
  /** Lane with the higher decode throughput, or null when it cannot be called. */
  winner: "A" | "B" | null;
  /** winner decode / loser decode, e.g. 2.68. */
  ratio: number | null;
  /** How much faster the winner's time to first token is; null when unknown. */
  ttftRatio: number | null;
  reason: string;
}

/** Decode tokens/s decides; a difference inside the run-to-run noise is reported as a tie. */
export function compare(a: LaneStats, b: LaneStats): Verdict {
  const da = a.decodeTps;
  const db = b.decodeTps;
  if (!da || !db) {
    return { winner: null, ratio: null, ttftRatio: null, reason: "A lane reported no decode speed" };
  }
  const hi = da.median >= db.median ? "A" : "B";
  const [w, l] = hi === "A" ? [da, db] : [db, da];
  const ratio = w.median / l.median;
  // Tie when the medians are closer than the larger of the two run-to-run spreads.
  const noise = Math.max(w.stdev, l.stdev);
  const tie = w.median - l.median <= noise && (da.n > 1 || db.n > 1);
  const tw = hi === "A" ? a.ttftMs : b.ttftMs;
  const tl = hi === "A" ? b.ttftMs : a.ttftMs;
  const ttftRatio = tw && tl ? tl.median / tw.median : null;
  if (tie) {
    return { winner: null, ratio, ttftRatio: null, reason: "Within run-to-run noise: no clear winner" };
  }
  return { winner: hi, ratio, ttftRatio, reason: `Lane ${hi} decodes ${ratio.toFixed(2)}x faster` };
}

export interface ArenaConfig {
  lanes: [Lane, Lane];
  prompt: string;
  warmup: number;
  runs: number;
  maxTokens: number;
}

export interface ArenaProgress {
  lane: "A" | "B";
  phase: "warmup" | "run";
  index: number;
  total: number;
}

export interface ArenaOutcome {
  mode: ArenaMode;
  perLane: { A: (RunMetrics | null)[]; B: (RunMetrics | null)[] };
  errors: { A: string[]; B: string[] };
  stats: { A: LaneStats; B: LaneStats };
  verdict: Verdict;
  cancelled: boolean;
}

export interface RunnerHooks {
  /** `warm`: a warm-up run, whose result is discarded. */
  runOnce: (lane: Lane, signal: { cancelled: boolean }, warm: boolean) => Promise<RunMetrics>;
  onProgress?: (p: ArenaProgress) => void;
  signal: { cancelled: boolean };
}

async function runLane(cfg: ArenaConfig, lane: Lane, hooks: RunnerHooks) {
  const measured: (RunMetrics | null)[] = [];
  const errors: string[] = [];
  const total = cfg.warmup + cfg.runs;
  for (let i = 0; i < total; i++) {
    if (hooks.signal.cancelled) break;
    const warm = i < cfg.warmup;
    hooks.onProgress?.({ lane: lane.id, phase: warm ? "warmup" : "run", index: i + 1, total });
    try {
      const m = await hooks.runOnce(lane, hooks.signal, warm);
      if (!warm) measured.push(m);
    } catch (e) {
      if (hooks.signal.cancelled) break; // a stopped run is not a failure
      const msg = e instanceof Error ? e.message : String(e);
      errors.push(msg);
      if (!warm) measured.push(null);
      // A failing warm-up means the model never loaded: more attempts would only repeat it.
      if (warm) break;
    }
  }
  return { measured, errors };
}

export async function runArena(cfg: ArenaConfig, hooks: RunnerHooks): Promise<ArenaOutcome> {
  const mode = modeFor(cfg.lanes[0], cfg.lanes[1]);
  let a: Awaited<ReturnType<typeof runLane>>;
  let b: Awaited<ReturnType<typeof runLane>>;
  if (mode === "parallel") {
    [a, b] = await Promise.all([runLane(cfg, cfg.lanes[0], hooks), runLane(cfg, cfg.lanes[1], hooks)]);
  } else {
    a = await runLane(cfg, cfg.lanes[0], hooks);
    b = await runLane(cfg, cfg.lanes[1], hooks);
  }
  const stats = { A: summarize(a.measured), B: summarize(b.measured) };
  return {
    mode,
    perLane: { A: a.measured, B: b.measured },
    errors: { A: a.errors, B: b.errors },
    stats,
    verdict: compare(stats.A, stats.B),
    cancelled: hooks.signal.cancelled,
  };
}

/**
 * llama.cpp reuses the longest cached prompt prefix, so sending the identical prompt again
 * measures a cache hit: TTFT and "prefill" then cover a single token (prefill came out equal
 * to decode). `geniex serve` ignores `cache_prompt: false`, so every run starts with its own
 * tag instead: the cached prefix then ends inside the chat template's first tokens and each
 * run processes the whole prompt, as a first request would.
 */
export function uncachedPrompt(prompt: string, tag: string): string {
  return `[${tag}] ${prompt}`;
}

/** The standard prompt: long enough to measure prefill, short enough for small models. */
export const ARENA_PROMPT =
  "Explain in about 150 words how a neural processing unit speeds up on-device language model inference compared with a CPU.";

export function validateConfig(cfg: ArenaConfig): string | null {
  const [a, b] = cfg.lanes;
  if (!a.modelId || !b.modelId) return "Pick a model for both lanes.";
  if (a.target === b.target && a.modelId === b.modelId) return "Both lanes are identical: pick a different model or target.";
  if (!cfg.prompt.trim()) return "The prompt is empty.";
  if (cfg.runs < 1 || cfg.runs > 20) return "Runs must be between 1 and 20.";
  if (cfg.warmup < 0 || cfg.warmup > 3) return "Warm-up runs must be between 0 and 3.";
  return null;
}
