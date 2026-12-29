import { Database, FolderOpen, Plus, Trash2 } from "lucide-react";
import { modelsForTarget } from "../lib/storeLogic";
import { useStudioStore } from "../stores/useStudioStore";
import { snapdragonOnlyText, useSnapdragonGate } from "./SnapdragonOnly";

export function ExplorerPane() {
  const {
    models,
    activeModelId,
    selectModel,
    hardware,
    runtime,
    sessions,
    activeSessionId,
    openSession,
    deleteSession,
    newSession,
    setSetupOpen,
    target,
    backendMode,
    setActiveTab,
    isStreaming,
    openPane,
  } = useStudioStore();
  const wos = useSnapdragonGate();
  const ko = useStudioStore((s) => s.language === "ko");
  const offered = backendMode === "live" ? modelsForTarget(models, target) : models;

  return (
    <aside
      aria-label="Explorer"
      className={`${
        openPane === "explorer" ? "flex fixed left-[46px] top-10 bottom-6 z-40 shadow-2xl md:static md:shadow-none" : "hidden md:flex"
      } w-[220px] shrink-0 bg-pane border-r border-line flex-col min-h-0`}
    >
      <div className="h-[34px] px-3 border-b border-line flex items-center justify-between text-[11px] uppercase tracking-[0.06em] text-muted font-semibold">
        <span>Explorer</span>
        <span className="font-mono-tabular flex items-center gap-1">
          <Database className="w-3 h-3" strokeWidth={1.6} />
          SQLite
        </span>
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-4">
        <div>
          <div className="px-1.5 mb-1 flex items-center justify-between text-[11px] text-muted font-medium">
            <span>SESSIONS</span>
            <button
              onClick={newSession}
              title="New session"
              className="hover:text-fg cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" strokeWidth={1.6} />
            </button>
          </div>
          {sessions.length === 0 && (
            <div className="px-2 py-1.5 text-[11.5px] text-faint">No saved sessions yet</div>
          )}
          {sessions.map((s) => {
            const active = s.id === activeSessionId;
            return (
              <div
                key={s.id}
                className={`group w-full px-2 py-1.5 rounded-[4px] text-[12px] flex items-center justify-between gap-2 ${
                  active
                    ? "bg-raised text-fg"
                    : "text-muted hover:bg-raised hover:text-fg"
                }`}
              >
                <button
                  onClick={() => void openSession(s.id)}
                  className="flex-1 min-w-0 text-left truncate cursor-pointer"
                  title={s.title}
                >
                  {s.title}
                </button>
                <span className="font-mono-tabular text-[11px] text-ok group-hover:hidden shrink-0">
                  {s.lastTtftMs != null ? `${s.lastTtftMs}ms` : ""}
                </span>
                <button
                  onClick={() => void deleteSession(s.id)}
                  disabled={active && isStreaming}
                  title={active && isStreaming ? "A reply is being generated" : "Delete session"}
                  className="hidden group-hover:block text-muted hover:text-brand cursor-pointer shrink-0 disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  <Trash2 className="w-3.5 h-3.5" strokeWidth={1.6} />
                </button>
              </div>
            );
          })}
        </div>

        <div>
          <div className="text-[11px] text-muted px-1.5 mb-1 font-medium">MODEL CATALOG</div>
          <div className="space-y-0.5">
            {offered.length === 0 && (
              <button
                onClick={() => setActiveTab("models")}
                className="w-full text-left px-2 py-1.5 text-[11.5px] text-muted hover:text-fg cursor-pointer"
              >
                No models on this PC yet. Get one in the AI Hub Store.
              </button>
            )}
            {offered.map((m) => {
              const active = m.id === activeModelId;
              return (
                <button
                  key={m.id}
                  onClick={() => selectModel(m)}
                  className={`w-full text-left px-2 py-1.5 rounded-[4px] text-[12px] flex items-center justify-between gap-2 cursor-pointer ${
                    active
                      ? "bg-raised text-fg"
                      : "text-muted hover:bg-raised hover:text-fg"
                  }`}
                >
                  <span className="truncate">{m.displayName}</span>
                  <span
                    className={`font-mono-tabular text-[10.5px] shrink-0 ${
                      m.lane.includes("QAIRT")
                        ? "text-ok"
                        : m.lane.includes("QNN")
                          ? "text-npu"
                          : "text-muted"
                    }`}
                  >
                    {m.lane.split(" ")[0]}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="pt-2 border-t border-line">
          <div className="text-[11px] text-muted px-1.5 mb-1.5 font-medium flex items-center gap-1.5">
            <FolderOpen className="w-3 h-3" strokeWidth={1.6} />
            RUNTIME PROBE
            <button
              onClick={() => setSetupOpen(true)}
              className="ml-auto px-1.5 py-0.5 rounded bg-raised hover:bg-line text-[10.5px] text-fg cursor-pointer"
            >
              Setup
            </button>
          </div>
          <div className="px-1.5 space-y-1 text-[11.5px] font-mono-tabular">
            {wos === "show" && (
              <div className="flex justify-between">
                <span className="text-muted">geniex CLI</span>
                <span className={(runtime?.geniex.detected ?? hardware?.geniexDetected) ? "text-ok" : "text-warn"}>
                  {hardware?.geniexDetected ? "FOUND" : "NOT FOUND"}
                </span>
              </div>
            )}
            {wos === "dim" && (
              <div className="flex justify-between opacity-50">
                <span className="text-muted">geniex CLI</span>
                <span>{snapdragonOnlyText(ko)}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-muted">x64 Compat</span>
              <span className={(runtime?.x64.ready ?? hardware?.x64RuntimeReady) ? "text-ok" : "text-warn"}>
                {(runtime?.x64.ready ?? hardware?.x64RuntimeReady) ? "READY" : "NOT INSTALLED"}
              </span>
            </div>
          </div>
        </div>
      </div>
    </aside>
  );
}
