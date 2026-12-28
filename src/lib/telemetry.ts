// Telemetry helpers: ring buffer, sparkline geometry and display formatting. Pure.

import type { AdapterUsage, ComputeDevice, DeviceMemory, DxCoreAdapterInfo, EngineUtil, StreamChunk, TargetMode, TelemetrySample } from "../types/studio";

export const MAX_SAMPLES = 90; // 3 minutes at the 2 s poll interval
export const MAX_RECORD = 5400; // 3 hours

/** A sample as the record keeps it: the target can change while the app runs. */
export type RecordedSample = TelemetrySample & { target: TargetMode };

export const MAX_REPLIES = 1000;

/** The speed of one finished reply, as the engine reported it. It never holds any text of the chat. */
export interface ReplyRecord {
  /** When the reply was finished. */
  tsMs: number;
  source: "chat" | "arena";
  target: TargetMode;
  model: string;
  device: ComputeDevice;
  contextLength: number;
  engine: string;
  engineBuild: string | null;
  ttftMs: number | null;
  prefillTps: number | null;
  decodeTps: number | null;
  /** The whole prompt, history included; `cachedTokens` of it did not have to be read again. */
  promptTokens: number | null;
  cachedTokens: number | null;
  replyTokens: number;
  /** From sending to the last token, loading the model included. */
  totalMs: number;
  /** The reply ran out of room. */
  truncated: boolean;
}

export type ReplyRequest = Pick<ReplyRecord, "source" | "target" | "model" | "device" | "contextLength">;

/** `null` while the reply is running, and for one that failed or was stopped before its first token. */
export function replyRecord(request: ReplyRequest, startedMs: number, now: number, c: StreamChunk): ReplyRecord | null {
  if (!c.done || c.error || c.totalTokens === 0) return null;
  return {
    ...request,
    tsMs: now,
    engine: c.engineBadge,
    engineBuild: c.engineBuild ?? null,
    ttftMs: c.ttftMs ?? null,
    prefillTps: c.promptTps ?? null,
    decodeTps: c.decodeTps ?? null,
    promptTokens: c.promptTokens ?? null,
    cachedTokens: c.cachedTokens ?? null,
    replyTokens: c.totalTokens,
    totalMs: now - startedMs,
    truncated: c.truncated,
  };
}

export function pushSample<T>(buf: T[], s: T, max = MAX_SAMPLES): T[] {
  const next = [...buf, s];
  return next.length > max ? next.slice(next.length - max) : next;
}

/** SVG polyline points for a series; null entries break nothing (they are drawn as gaps -> 0). */
export function sparkPoints(
  values: (number | null)[],
  width: number,
  height: number,
  ceiling?: number,
): string {
  if (values.length < 2) return "";
  const nums = values.map((v) => (v === null || !Number.isFinite(v) ? 0 : Math.max(0, v)));
  const top = Math.max(ceiling ?? 0, ...nums, 1e-9);
  const pad = 1;
  const step = (width - pad * 2) / (nums.length - 1);
  return nums
    .map((v, i) => {
      const x = pad + i * step;
      const y = height - pad - (v / top) * (height - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

export function formatMb(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

export function formatUtil(u: EngineUtil | undefined): string {
  if (!u || !u.available) return "n/a";
  return `${Math.round(u.percent)}%`;
}

/** "GPU", "iGPU 2" or "NPU": the adapter's kind, numbered when the PC has several of that kind. */
export function adapterNames(adapters: Pick<AdapterUsage, "kind">[]): string[] {
  const short = adapters.map((a) => (a.kind.includes("NPU") ? "NPU" : a.kind));
  return short.map((k, i) =>
    short.indexOf(k) === short.lastIndexOf(k) ? k : `${k} ${short.slice(0, i + 1).filter((x) => x === k).length}`,
  );
}

/**
 * Memory in use on an adapter: its own on a graphics card, else the RAM it shares. An integrated
 * GPU or NPU also has a small reserved part, which counts too.
 */
export function adapterMemory(a: AdapterUsage): { usedMb: number | null; totalMb: number | null } {
  if (a.kind === "dGPU") return { usedMb: a.dedicatedMb, totalMb: a.dedicatedTotalMb };
  if (a.sharedMb === null && a.dedicatedMb === null) return { usedMb: null, totalMb: null };
  return { usedMb: (a.sharedMb ?? 0) + (a.dedicatedMb ?? 0), totalMb: null };
}

export function formatMemory({ usedMb, totalMb }: { usedMb: number | null; totalMb: number | null }): string {
  if (usedMb === null) return "n/a";
  return totalMb ? `${(usedMb / 1024).toFixed(1)}/${(totalMb / 1024).toFixed(1)} GB` : formatMb(usedMb);
}

export function deviceTotalMb(d: DeviceMemory): number {
  return d.modelMb + d.contextMb + d.computeMb;
}

/** "CPU (RAM)", "GPU Vulkan0" or "NPU HTP0". */
export function deviceMemoryLabel(d: Pick<DeviceMemory, "name" | "kind">): string {
  return d.kind === "cpu" ? "CPU (RAM)" : `${d.kind.toUpperCase()} ${d.name}`;
}

/** A pause in the measurements this long is drawn as a gap. */
const GAP_MS = 10_000;

export interface TrendPoint {
  x: number;
  y: number;
}

/**
 * Lines of a chart over time, in a 0-1 square (y grows downwards). Unlike `sparkPoints`, a value
 * that could not be measured, or a pause, breaks the line instead of drawing a 0.
 */
export function trendLines(points: { t: number; v: number | null }[], ceiling: number): TrendPoint[][] {
  if (points.length === 0) return [];
  const start = points[0].t;
  const span = Math.max(points[points.length - 1].t - start, 1);
  const lines: TrendPoint[][] = [];
  let line: TrendPoint[] = [];
  let last = start;
  for (const { t, v } of points) {
    if (line.length > 0 && (v === null || t - last > GAP_MS)) {
      lines.push(line);
      line = [];
    }
    if (v !== null) line.push({ x: (t - start) / span, y: 1 - Math.min(1, Math.max(0, v / ceiling)) });
    last = t;
  }
  if (line.length > 0) lines.push(line);
  return lines;
}

export function formatPercent(v: number | null | undefined): string {
  return v === null || v === undefined || !Number.isFinite(v) ? "-" : `${Math.round(Math.min(100, Math.max(0, v)))}%`;
}

/** "iGPU", or "dGPU · 4.0 GB": only a graphics card has memory of its own worth showing. */
export function adapterLabel(a: Pick<DxCoreAdapterInfo, "kind" | "isDiscreteGpu" | "dedicatedMb">): string {
  return a.isDiscreteGpu && a.dedicatedMb ? `${a.kind} · ${formatMb(a.dedicatedMb)}` : a.kind;
}

/**
 * What the Inspector says about layer offload. In x64 CPU mode no layer leaves the CPU. The share
 * is unknown (`null`) for a model that did not fit on the card and runs on both.
 */
export function layerOffload(
  target: TargetMode,
  hasDiscreteGpu: boolean,
  gpuSplit = false,
  device: ComputeDevice = "auto",
): { label: string; percent: number | null } {
  if (target === "wos" && device === "cpu") return { label: "GenieX (CPU only)", percent: 0 };
  if (target === "wos" && device === "npu") return { label: "GenieX (NPU only)", percent: 100 };
  if (target === "wos") return { label: "GenieX (HTP / hybrid)", percent: 100 };
  if (target === "remote") return { label: "Remote GenieX (PIN)", percent: 100 };
  if (device === "cpu") return { label: "x64 CPU only", percent: 0 };
  if (device === "dgpu") return { label: "x64 Vulkan (dGPU only)", percent: 100 };
  if (device === "igpu") return { label: "x64 Vulkan (iGPU only)", percent: 100 };
  if (!hasDiscreteGpu) return { label: "x64 CPU-safe (iGPU off)", percent: 0 };
  return gpuSplit ? { label: "x64 Vulkan (GPU + CPU)", percent: null } : { label: "x64 Vulkan (GPU offload)", percent: 100 };
}

export function formatTps(v: number | null | undefined): string {
  return v === null || v === undefined || !Number.isFinite(v) ? "-" : v >= 100 ? v.toFixed(0) : v.toFixed(1);
}

export function formatSeconds(ms: number | null): string {
  return ms === null ? "-" : `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
}

/** "22:05:09" on every PC; without 2-digit parts, Korean Windows gives "22시 5분 9초". */
export function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

export type EngineState = "off" | "loading" | "active" | "idle" | "busy";

/** One word for the engine chip, from /status when available, else from the counters. */
export function engineState(s: TelemetrySample | null): EngineState {
  if (!s || !s.engine) return "off";
  const m = s.status?.models ?? [];
  if (m.some((x) => x.state === "loading")) return "loading";
  if ((s.requestsProcessing ?? 0) > 0 || m.some((x) => x.state === "active")) return "busy";
  return m.length > 0 || s.throughput ? "idle" : "idle";
}

export function series<T>(samples: TelemetrySample[], pick: (s: TelemetrySample) => T): T[] {
  return samples.map(pick);
}
