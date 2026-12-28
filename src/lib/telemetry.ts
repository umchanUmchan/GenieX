// Telemetry helpers: ring buffer, sparkline geometry and display formatting. Pure.

import type { ComputeDevice, DxCoreAdapterInfo, EngineUtil, TargetMode, TelemetrySample } from "../types/studio";

export const MAX_SAMPLES = 90; // 3 minutes at the 2 s poll interval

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
