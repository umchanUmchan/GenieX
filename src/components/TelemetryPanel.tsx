import { Activity, Maximize2 } from "lucide-react";
import {
  adapterMemory,
  adapterNames,
  deviceMemoryLabel,
  deviceTotalMb,
  engineState,
  formatMb,
  formatMemory,
  formatPercent,
  formatTps,
  formatUtil,
} from "../lib/telemetry";
import { useTelemetryStore } from "../stores/useTelemetryStore";
import { Sparkline } from "./Sparkline";

const STATE_COLOR: Record<string, string> = {
  off: "text-muted",
  loading: "text-warn",
  busy: "text-ok",
  idle: "text-npu",
};

/** Live rate while a reply is streaming; otherwise the engine's lifetime average, marked as such. */
function rateText(live: number | null | undefined, avg: number | null | undefined): string {
  if (live !== null && live !== undefined) return formatTps(live);
  return avg ? `avg ${formatTps(avg)}` : "-";
}

function Row({
  label,
  value,
  spark,
  title,
}: {
  label: string;
  value: string;
  spark?: React.ReactNode;
  title?: string;
}) {
  return (
    <div className="flex items-center justify-between gap-2" title={title}>
      <span className="text-muted shrink-0">{label}</span>
      <span className="flex items-center gap-1.5 min-w-0">
        <span className="font-mono-tabular text-fg truncate">{value}</span>
        {spark}
      </span>
    </div>
  );
}

/** Live engine telemetry for the Inspector. */
export function TelemetryPanel() {
  const { samples, latest, error, setMonitor } = useTelemetryStore();
  const state = engineState(latest);
  const t = latest?.throughput ?? null;
  const adapters = latest?.adapters ?? [];
  const names = adapterNames(adapters);
  const memory = latest?.engineMemory ?? null;

  return (
    <div className="p-3 border-b border-line space-y-1.5 text-[11.5px]">
      <div className="text-[11px] text-muted font-semibold flex items-center justify-between">
        <span className="flex items-center gap-1.5">
          <Activity className="w-3.5 h-3.5" strokeWidth={1.6} />
          LIVE TELEMETRY
        </span>
        <span className={`font-mono-tabular uppercase ${STATE_COLOR[state]}`}>{state}</span>
      </div>

      {error && <div className="text-warn font-mono-tabular">{error}</div>}

      <Row
        label="Decode tok/s"
        value={rateText(t?.decodeTps, t?.avgDecodeTps)}
        title="Rate over the last poll interval from the engine's own counters; when idle, the average over the whole engine run"
        spark={<Sparkline values={samples.map((s) => s.throughput?.decodeTps ?? null)} color="var(--status-ok)" label="decode tokens per second" />}
      />
      <Row
        label="Prefill tok/s"
        value={rateText(t?.prefillTps, t?.avgPrefillTps)}
        spark={<Sparkline values={samples.map((s) => s.throughput?.prefillTps ?? null)} color="var(--accent-npu)" label="prefill tokens per second" />}
      />
      <Row
        label="Engine memory"
        value={latest?.engine ? formatMb(latest.engine.rssMb) : "no engine"}
        title={latest?.engine ? `${latest.engine.name}, pid ${latest.engine.pid}` : undefined}
        spark={<Sparkline values={samples.map((s) => s.engine?.rssMb ?? null)} color="var(--status-warn)" label="engine memory" />}
      />
      <Row
        label="System RAM"
        value={latest ? `${latest.ramUsedGb}/${latest.ramTotalGb} GB` : "-"}
        spark={<Sparkline values={samples.map((s) => s.ramUsedGb)} ceiling={latest?.ramTotalGb} color="var(--fg-muted)" label="system memory" />}
      />
      <Row
        label="CPU"
        value={formatPercent(latest?.cpuPercent)}
        title="Whole-PC CPU use, all cores and all programs"
        spark={<Sparkline values={samples.map((s) => s.cpuPercent)} ceiling={100} color="var(--status-warn)" label="cpu utilisation" />}
      />
      <Row
        label="GPU"
        value={formatUtil(latest?.gpu)}
        title={latest?.gpu.reason ?? "Highest GPU engine utilisation (Windows performance counters)"}
        spark={<Sparkline values={samples.map((s) => (s.gpu.available ? s.gpu.percent : null))} ceiling={100} color="var(--accent-npu)" label="gpu utilisation" />}
      />
      <Row
        label="NPU"
        value={formatUtil(latest?.npu)}
        title={latest?.npu.reason ?? "Highest NPU engine utilisation (Windows performance counters)"}
        spark={<Sparkline values={samples.map((s) => (s.npu.available ? s.npu.percent : null))} ceiling={100} color="var(--status-ok)" label="npu utilisation" />}
      />
      {adapters.map((a, i) => (
        <Row
          key={`${a.name}-${i}`}
          label={`${names[i]} memory`}
          value={formatMemory(adapterMemory(a))}
          title={`${a.name}: memory in use by all programs, measured by Windows${a.engineMb === null ? "" : `. The engine has ${formatMb(a.engineMb)} of it`}`}
          spark={
            <Sparkline
              values={samples.map((s) => (s.adapters[i] ? adapterMemory(s.adapters[i]).usedMb : null))}
              ceiling={adapterMemory(a).totalMb ?? undefined}
              color="var(--accent-npu)"
              label={`${names[i]} memory`}
            />
          }
        />
      ))}

      {memory && (
        <div className="pt-1 space-y-1">
          <div className="text-muted">Model memory by device</div>
          {memory.devices.map((d) => (
            <Row
              key={d.name}
              label={deviceMemoryLabel(d)}
              value={formatMb(deviceTotalMb(d))}
              title={`From the engine's log: model ${formatMb(d.modelMb)}, context ${formatMb(d.contextMb)}, working memory ${formatMb(d.computeMb)}`}
            />
          ))}
          {memory.layersOffloaded && (
            <Row label="Layers on GPU/NPU" value={`${memory.layersOffloaded[0]} / ${memory.layersOffloaded[1]}`} />
          )}
        </div>
      )}
      {latest?.engineMemoryNote && (
        <div className="text-[10.5px] text-muted">Model memory by device: {latest.engineMemoryNote}</div>
      )}
      {latest?.kvCacheRatio != null && (
        <Row label="KV cache" value={`${Math.round(latest.kvCacheRatio * 100)}%`} />
      )}
      {latest?.requestsProcessing != null && (
        <Row label="Requests in flight" value={String(latest.requestsProcessing)} />
      )}

      {latest?.status && latest.status.models.length > 0 && (
        <div className="pt-1 space-y-1">
          <div className="text-muted">
            geniex /status{latest.status.version ? ` · v${latest.status.version}` : ""}
          </div>
          {latest.status.models.map((m) => (
            <div
              key={m.id}
              className="px-2 py-1 rounded-[4px] bg-canvas border border-line flex items-center justify-between gap-2"
            >
              <span className="truncate text-fg" title={m.id}>
                {m.id}
              </span>
              <span className="font-mono-tabular text-[10.5px] shrink-0 text-npu">
                {m.state} · {m.device || m.runtime}
              </span>
            </div>
          ))}
        </div>
      )}

      <button
        onClick={() => setMonitor("hardware")}
        className="w-full mt-1 px-2 py-1 rounded-[4px] border border-line bg-raised hover:bg-line text-fg flex items-center justify-center gap-1.5 cursor-pointer"
      >
        <Maximize2 className="w-3 h-3" strokeWidth={1.6} />
        Details, history and log
      </button>

      {latest && latest.notes.length > 0 && (
        <ul className="pt-1 space-y-0.5 text-[10.5px] text-muted list-none m-0 p-0">
          {latest.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
