import { Cpu, RefreshCw, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { entryView } from "../lib/storeLogic";
import { useModelStore } from "../stores/useModelStore";
import { useStudioStore } from "../stores/useStudioStore";
import { AiHubPanel } from "./store/AiHubPanel";
import { EngineLegend } from "./store/EngineLegend";
import { ImportPanel } from "./store/ImportPanel";
import { LicenseConsentModal } from "./store/LicenseConsentModal";
import { ModelCard } from "./store/ModelCard";
import { TransferBar } from "./store/TransferBar";
import { UnlistedModels } from "./store/UnlistedModels";
import { btn } from "./store/ui";

type Filter = "all" | "npu" | "gguf" | "installed" | "import";

const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "npu", label: "AI Hub (NPU)" },
  { id: "gguf", label: "GGUF" },
  { id: "installed", label: "Installed" },
  { id: "import", label: "Import" },
];

export function ModelStoreView() {
  const target = useStudioStore((s) => s.target);
  const { snapshot, snapshotError, notice, refresh, refreshBridge, dismissNotice } = useModelStore();
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");

  useEffect(() => {
    void refresh();
    void refreshBridge();
  }, [refresh, refreshBridge]);

  const entries = snapshot?.catalog.entries ?? [];
  const visible = useMemo(() => {
    if (!snapshot) return [];
    const q = query.trim().toLowerCase();
    return entries.filter((e) => {
      if (q && !`${e.name} ${e.publisher} ${e.repo ?? ""} ${e.pullName ?? ""}`.toLowerCase().includes(q)) return false;
      if (filter === "npu") return e.source === "aihub";
      if (filter === "gguf") return e.source === "hf-gguf";
      if (filter === "installed") {
        const v = entryView(e, snapshot, target);
        return v.installed || v.installedQuants.length > 0;
      }
      return true;
    });
  }, [entries, snapshot, filter, query, target]);

  const platformLabel = snapshot?.platform === "wos" ? "Windows on Snapdragon" : "x64 PC";

  return (
    <div className="flex-1 min-h-0 overflow-y-auto flex flex-col">
      <div className="p-3 border-b border-line flex flex-wrap items-center gap-2 bg-pane sticky top-0 z-10">
        <div className="flex items-center gap-1.5">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              onClick={() => setFilter(f.id)}
              className={`px-2.5 py-1 rounded-[4px] text-[11.5px] font-medium cursor-pointer ${
                filter === f.id ? "bg-brand text-white" : "bg-raised text-muted hover:text-fg"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search models..."
          className="bg-canvas border border-line rounded-[4px] px-2.5 py-1 text-[12px] outline-none focus:border-line-strong w-48 ml-auto"
        />
        <span className="font-mono-tabular text-[11px] text-muted flex items-center gap-1.5">
          <Cpu size={12} /> {platformLabel}
          {snapshot?.platform === "wos" && (
            <span className={snapshot.geniexFound ? "text-ok" : "text-warn"}>
              {snapshot.geniexFound ? "geniex ready" : "geniex missing"}
            </span>
          )}
        </span>
        <button className={btn} onClick={() => void refresh()} title="Rescan installed models">
          <RefreshCw size={12} />
        </button>
      </div>

      <div className="p-3 space-y-3">
        {target === "remote" && (
          <p className="text-[11.5px] text-warn border border-warn/30 rounded-[4px] px-2.5 py-1.5">
            The remote host manages its own models. Switch the execution target to x64 or GenieX Local to load models from this store.
          </p>
        )}
        {snapshotError && <p className="text-[12px] text-warn">Could not read the store: {snapshotError}</p>}
        {snapshot?.geniexError && <p className="text-[11.5px] text-warn break-words">geniex list: {snapshot.geniexError}</p>}

        {notice && (
          <div
            className={`flex items-start gap-2 border rounded-[4px] px-2.5 py-1.5 text-[12px] ${
              notice.ok ? "border-ok/40 text-ok bg-ok/5" : "border-brand/50 text-danger bg-brand/5"
            }`}
          >
            <span className="flex-1 break-words">{notice.text}</span>
            <button onClick={dismissNotice} className="cursor-pointer opacity-70 hover:opacity-100">
              <X size={13} />
            </button>
          </div>
        )}
        <TransferBar />

        {filter === "import" ? (
          <ImportPanel />
        ) : (
          <>
            {(filter === "all" || filter === "npu") && <AiHubPanel curated={entries.filter((e) => e.source === "aihub")} />}
            {snapshot && <EngineLegend snapdragon={snapshot.platform === "wos"} className="text-[11.5px]" />}
            {snapshot && (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(290px,1fr))] gap-3">
                {visible.map((e) => (
                  <ModelCard key={e.id} entry={e} snapshot={snapshot} />
                ))}
              </div>
            )}
            {snapshot && visible.length === 0 && <p className="text-[12px] text-muted">No models match.</p>}
            {snapshot && (filter === "all" || filter === "installed") && <UnlistedModels snapshot={snapshot} />}
            {snapshot && (
              <p className="text-[11px] text-muted font-mono-tabular">models folder: {snapshot.modelsDir}</p>
            )}
          </>
        )}
      </div>
      <LicenseConsentModal />
    </div>
  );
}
