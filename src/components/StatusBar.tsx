import { formatMb, formatPercent, formatTps, formatUtil } from "../lib/telemetry";
import { useStudioStore } from "../stores/useStudioStore";
import { useTelemetryStore } from "../stores/useTelemetryStore";
import { Sparkline } from "./Sparkline";

export function StatusBar() {
  const { target, lastTtftMs, lastDecodeTps, hardware, backendMode } = useStudioStore();
  const { samples, latest } = useTelemetryStore();
  const tag = backendMode === "mock" ? " [MOCK]" : "";

  const endpointText =
    target === "wos"
      ? `Target: WoS Local · GenieX serve (127.0.0.1:18181)${tag}`
      : target === "remote"
        ? `Target: Remote GenieX (PIN / Bearer)${tag}`
        : `Target: x64 Compat Engine (AppData llama-server)${tag}`;

  const ram = latest
    ? `${latest.ramUsedGb}/${latest.ramTotalGb} GB`
    : hardware
      ? `${hardware.usedRamGb}/${hardware.totalRamGb} GB`
      : "...";
  const live = latest?.throughput?.decodeTps ?? null;

  return (
    <footer className="h-6 shrink-0 bg-rail border-t border-line px-3 flex items-center justify-between gap-3 text-[11px] font-mono-tabular text-muted select-none">
      <span className="truncate">{endpointText}</span>
      <span className="shrink-0 flex items-center gap-2.5 whitespace-nowrap">
        {samples.length > 1 && (
          <Sparkline
            width={64}
            height={14}
            color="var(--status-ok)"
            values={samples.map((s) => s.throughput?.decodeTps ?? null)}
            label="decode tokens per second"
          />
        )}
        <span title="Last reply, as measured by the engine">
          TTFT {lastTtftMs}ms | Decode {lastDecodeTps} tok/s
          {live ? ` (live ${formatTps(live)})` : ""}
        </span>
        <span className="hidden md:inline" title={latest?.engine ? `${latest.engine.name} pid ${latest.engine.pid}` : "No engine process running"}>
          Eng {latest?.engine ? formatMb(latest.engine.rssMb) : "-"}
        </span>
        <span className="hidden md:inline" title="Whole-PC CPU use">CPU {formatPercent(latest?.cpuPercent)}</span>
        <span className="hidden md:inline" title={latest?.gpu.reason ?? "GPU utilisation"}>GPU {formatUtil(latest?.gpu)}</span>
        <span className="hidden md:inline" title={latest?.npu.reason ?? "NPU utilisation"}>NPU {formatUtil(latest?.npu)}</span>
        <span>RAM {ram}</span>
      </span>
    </footer>
  );
}
