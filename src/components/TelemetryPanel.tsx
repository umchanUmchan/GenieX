import { Activity } from "lucide-react";
import { engineState, formatMb, formatTps, formatUtil } from "../lib/telemetry";
import { useTelemetryStore } from "../stores/useTelemetryStore";
import { Sparkline } from "./Sparkline";

const STATE_COLOR: Record<string, string> = {
  off: "text-[#8B92A5]",
  loading: "text-[#FBBF24]",
  busy: "text-[#34D399]",
  idle: "text-[#38BDF8]",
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
      <span className="text-[#8B92A5] shrink-0">{label}</span>
      <span className="flex items-center gap-1.5 min-w-0">
        <span className="font-mono-tabular text-[#E5E7EB] truncate">{value}</span>
        {spark}
      </span>
    </div>
  );
}

/** Live engine telemetry for the Inspector. */
export function TelemetryPanel() {
  const { samples, latest, error } = useTelemetryStore();
  const state = engineState(latest);
  const t = latest?.throughput ?? null;

  return (
    <div className="p-3 border-b border-[#232734] space-y-1.5 text-[11.5px]">
      <div className="text-[11px] text-[#8B92A5] font-semibold flex items-center justify-between">
        <span className="flex items-center gap-1.5">
          <Activity className="w-3.5 h-3.5" strokeWidth={1.6} />
          LIVE TELEMETRY
        </span>
        <span className={`font-mono-tabular uppercase ${STATE_COLOR[state]}`}>{state}</span>
      </div>

      {error && <div className="text-[#FBBF24] font-mono-tabular">{error}</div>}

      <Row
        label="Decode tok/s"
        value={rateText(t?.decodeTps, t?.avgDecodeTps)}
        title="Rate over the last poll interval from the engine's own counters; when idle, the average over the whole engine run"
        spark={<Sparkline values={samples.map((s) => s.throughput?.decodeTps ?? null)} color="#34D399" label="decode tokens per second" />}
      />
      <Row
        label="Prefill tok/s"
        value={rateText(t?.prefillTps, t?.avgPrefillTps)}
        spark={<Sparkline values={samples.map((s) => s.throughput?.prefillTps ?? null)} color="#38BDF8" label="prefill tokens per second" />}
      />
      <Row
        label="Engine memory"
        value={latest?.engine ? formatMb(latest.engine.rssMb) : "no engine"}
        title={latest?.engine ? `${latest.engine.name}, pid ${latest.engine.pid}` : undefined}
        spark={<Sparkline values={samples.map((s) => s.engine?.rssMb ?? null)} color="#FBBF24" label="engine memory" />}
      />
      <Row
        label="System RAM"
        value={latest ? `${latest.ramUsedGb}/${latest.ramTotalGb} GB` : "-"}
        spark={<Sparkline values={samples.map((s) => s.ramUsedGb)} ceiling={latest?.ramTotalGb} color="#8B92A5" label="system memory" />}
      />
      <Row
        label="GPU"
        value={formatUtil(latest?.gpu)}
        title={latest?.gpu.reason ?? "Highest GPU engine utilisation (Windows performance counters)"}
        spark={<Sparkline values={samples.map((s) => (s.gpu.available ? s.gpu.percent : null))} ceiling={100} color="#38BDF8" label="gpu utilisation" />}
      />
      <Row
        label="NPU"
        value={formatUtil(latest?.npu)}
        title={latest?.npu.reason ?? "Highest NPU engine utilisation (Windows performance counters)"}
        spark={<Sparkline values={samples.map((s) => (s.npu.available ? s.npu.percent : null))} ceiling={100} color="#34D399" label="npu utilisation" />}
      />
      {latest?.kvCacheRatio != null && (
        <Row label="KV cache" value={`${Math.round(latest.kvCacheRatio * 100)}%`} />
      )}
      {latest?.requestsProcessing != null && (
        <Row label="Requests in flight" value={String(latest.requestsProcessing)} />
      )}

      {latest?.status && latest.status.models.length > 0 && (
        <div className="pt-1 space-y-1">
          <div className="text-[#8B92A5]">
            geniex /status{latest.status.version ? ` · v${latest.status.version}` : ""}
          </div>
          {latest.status.models.map((m) => (
            <div
              key={m.id}
              className="px-2 py-1 rounded-[4px] bg-[#0C0D10] border border-[#232734] flex items-center justify-between gap-2"
            >
              <span className="truncate text-[#E5E7EB]" title={m.id}>
                {m.id}
              </span>
              <span className="font-mono-tabular text-[10.5px] shrink-0 text-[#38BDF8]">
                {m.state} · {m.device || m.runtime}
              </span>
            </div>
          ))}
        </div>
      )}

      {latest && latest.notes.length > 0 && (
        <ul className="pt-1 space-y-0.5 text-[10.5px] text-[#8B92A5] list-none m-0 p-0">
          {latest.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
