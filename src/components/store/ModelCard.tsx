import { Box, Check, ChevronDown, ChevronUp, Cpu, Download, Gauge, LoaderCircle, Play, ShieldAlert, Trash2 } from "lucide-react";
import { useState } from "react";
import { bestDecodeByContext, chipsetLabel, entryView, fmtParams } from "../../lib/storeLogic";
import { useModelStore } from "../../stores/useModelStore";
import { useStudioStore } from "../../stores/useStudioStore";
import type { CatalogEntry, StoreSnapshot } from "../../types/studio";
import { btn, btnLoaded, btnPrimary, chip } from "./ui";

export function ModelCard({ entry, snapshot }: { entry: CatalogEntry; snapshot: StoreSnapshot }) {
  const target = useStudioStore((s) => s.target);
  const loadedModelId = useStudioStore((s) => s.loadedModelId);
  const { transfer, loadingKey, bridge, chipset, perf } = useModelStore();
  const { obtain, remove, load, loadPerf, installBundle } = useModelStore.getState();
  const [quant, setQuant] = useState(entry.defaultQuant ?? "");
  const [showPerf, setShowPerf] = useState(false);

  const view = entryView(entry, snapshot, target, quant || undefined);
  const key = `${entry.id}|${quant}`;
  const bundleKey = `${entry.id}|bundle`;
  const myTransfer = transfer && (transfer.key === key || transfer.key === bundleKey) ? transfer : null;
  const loading = loadingKey === key;
  const loaded = view.modelId !== null && view.modelId === loadedModelId;
  const busyElsewhere = transfer !== null && !myTransfer;
  const isNpu = entry.source === "aihub";
  const perfState = entry.aihubId ? perf[`${entry.aihubId}|${chipset}`] : undefined;
  const bridgeReady = bridge?.cliReady === true;

  return (
    <article className="border border-[#232734] rounded-[6px] bg-[#12141A] flex flex-col min-h-[176px]">
      <header className="p-3 pb-2 flex items-start gap-2.5">
        <span
          className={`mt-0.5 shrink-0 w-7 h-7 rounded-[4px] border flex items-center justify-center ${
            isNpu ? "border-[#38BDF8]/40 text-[#38BDF8] bg-[#38BDF8]/10" : "border-[#232734] text-[#8B92A5] bg-[#181B23]"
          }`}
        >
          {isNpu ? <Cpu size={15} /> : <Box size={15} />}
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-[13px] font-semibold text-[#E5E7EB] truncate">{entry.name}</h3>
          <p className="text-[11px] text-[#8B92A5] truncate">{entry.publisher}</p>
        </div>
        <span className="font-mono-tabular text-[11px] text-[#8B92A5] shrink-0">{fmtParams(entry.paramsB)}</span>
      </header>

      <div className="px-3 flex flex-wrap gap-1">
        <span className={`${chip} ${isNpu ? "!text-[#38BDF8] !border-[#38BDF8]/40" : ""}`}>
          {isNpu ? "QAIRT NPU" : snapshot.platform === "wos" ? "llama.cpp / Hexagon" : "llama.cpp / x64"}
        </span>
        <span className={chip}>{entry.kind.toUpperCase()}</span>
        {entry.capabilities.map((c) => (
          <span key={c} className={chip}>
            {c}
          </span>
        ))}
        {view.npuQuant && !isNpu && (
          <span className={`${chip} !text-[#34D399] !border-[#34D399]/40`} title="Q4_0 is the quantization the Hexagon NPU runs best">
            {snapshot.platform === "wos" ? "NPU Optimal" : "NPU-ready quant"}
          </span>
        )}
        {entry.gated && (
          <span className={`${chip} !text-[#FBBF24] !border-[#FBBF24]/40 inline-flex items-center gap-1`}>
            <ShieldAlert size={10} /> gated
          </span>
        )}
      </div>

      {entry.note && <p className="px-3 pt-2 text-[11.5px] leading-[1.45] text-[#8B92A5]">{entry.note}</p>}

      <div className="mt-auto p-3 pt-2.5 space-y-2">
        {entry.source === "hf-gguf" && entry.quants && entry.quants.length > 1 && (
          <label className="flex items-center gap-2 text-[11.5px] text-[#8B92A5]">
            Quantization
            <select
              value={quant}
              onChange={(e) => setQuant(e.target.value)}
              className="bg-[#0C0D10] border border-[#232734] rounded-[4px] px-1.5 py-[3px] text-[11.5px] font-mono-tabular text-[#E5E7EB] outline-none focus:border-[#38BDF8]"
            >
              {entry.quants.map((q) => (
                <option key={q} value={q}>
                  {q}
                  {view.installedQuants.includes(q) ? "  (installed)" : ""}
                </option>
              ))}
            </select>
          </label>
        )}

        {myTransfer && (
          <div className="text-[11px] font-mono-tabular text-[#8B92A5]">
            <div className="h-[3px] bg-[#232734] rounded-full overflow-hidden mb-1">
              <div
                className={`h-full bg-[#38BDF8] ${myTransfer.pct === null ? "w-1/3 animate-pulse" : ""}`}
                style={myTransfer.pct !== null ? { width: `${myTransfer.pct}%` } : undefined}
              />
            </div>
            {myTransfer.pct !== null ? `${myTransfer.pct}%` : myTransfer.stage} · see progress above
          </div>
        )}

        {view.blocker && !myTransfer && <p className="text-[11px] leading-[1.4] text-[#FBBF24]">{view.blocker}</p>}

        <div className="flex items-center gap-1.5 flex-wrap">
          {view.installed && view.modelId && (
            <>
              {loaded ? (
                <span className={btnLoaded}>
                  <Check size={12} /> Loaded
                </span>
              ) : (
                <button className={btnPrimary} disabled={loading || transfer !== null} onClick={() => void load(entry, quant)}>
                  {loading ? <LoaderCircle size={12} className="animate-spin" /> : <Play size={12} />}
                  {loading ? "Loading" : "Load"}
                </button>
              )}
            </>
          )}
          {!view.installed && view.action !== "none" && view.action !== "bundle-only" && (
            <button className={btnPrimary} disabled={busyElsewhere || myTransfer !== null} onClick={() => void obtain(entry, quant)}>
              <Download size={12} /> {view.action === "pull" ? "Pull" : "Download"}
            </button>
          )}
          {view.action === "bundle-only" && (
            <button
              className={btn}
              disabled={!bridgeReady || busyElsewhere || myTransfer !== null}
              title={bridgeReady ? "" : "Install the AI Hub bridge first (AI Hub section above)"}
              onClick={() => void installBundle(entry, null)}
            >
              <Download size={12} /> Download bundle
            </button>
          )}
          {view.installed && !loaded && (
            <button className={btn} disabled={transfer !== null || loading} onClick={() => void remove(entry, quant)} title="Remove from disk">
              <Trash2 size={12} />
            </button>
          )}
          {isNpu && entry.aihubId && (
            <button
              className={`${btn} ml-auto`}
              disabled={!bridgeReady}
              title={bridgeReady ? "" : "Install the AI Hub bridge to see NPU metrics"}
              onClick={() => {
                setShowPerf((v) => !v);
                if (!showPerf && !perfState) void loadPerf(entry);
              }}
            >
              <Gauge size={12} /> NPU metrics {showPerf ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
            </button>
          )}
        </div>

        {showPerf && isNpu && (
          <div className="border-t border-[#232734] pt-2 text-[11px] font-mono-tabular">
            <div className="text-[#8B92A5] mb-1">{chipsetLabel(chipset)} · published by Qualcomm AI Hub</div>
            {perfState?.loading && <div className="text-[#8B92A5]">Loading...</div>}
            {perfState?.error && <div className="text-[#FBBF24] break-words">{perfState.error}</div>}
            {perfState?.rows && bestDecodeByContext(perfState.rows).length === 0 && (
              <div className="text-[#8B92A5]">No decode metrics published for this chipset.</div>
            )}
            {perfState?.rows &&
              bestDecodeByContext(perfState.rows).map((r) => (
                <div key={r.contextLength} className="flex justify-between text-[#E5E7EB]">
                  <span className="text-[#8B92A5]">ctx {r.contextLength}</span>
                  <span>{r.decodeTps.toFixed(1)} tok/s</span>
                </div>
              ))}
          </div>
        )}
      </div>
    </article>
  );
}
