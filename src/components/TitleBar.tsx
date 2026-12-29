import { Sprout } from "lucide-react";
import { noModelFor } from "../lib/storeLogic";
import { engineState, formatMb } from "../lib/telemetry";
import { useStudioStore } from "../stores/useStudioStore";
import { useTelemetryStore } from "../stores/useTelemetryStore";
import { snapdragonOnlyText, useSnapdragonGate } from "./SnapdragonOnly";
import type { TargetMode } from "../types/studio";

const TARGET_OPTIONS: { id: TargetMode; label: string }[] = [
  { id: "wos", label: "WoS NPU" },
  { id: "remote", label: "Remote PIN" },
  { id: "x64", label: "x64 Compat" },
];

export function TitleBar() {
  const {
    target,
    setTarget,
    activeModelId,
    activeModelLane,
    models,
    catalogLoaded,
    setActiveTab,
    hardware,
    backendMode,
    setBackendMode,
    isStreaming,
    setUiMode,
    language,
  } = useStudioStore();
  const easyMode = language === "ko" ? "쉬운 모드" : "Easy mode";
  const noModel = noModelFor({ models, catalogLoaded, live: backendMode === "live" }, target);
  const latest = useTelemetryStore((t) => t.latest);
  const wos = useSnapdragonGate();
  const eng = engineState(latest);
  const engColor =
    eng === "busy" ? "text-ok" : eng === "loading" ? "text-warn" : eng === "idle" ? "text-npu" : "text-muted";

  return (
    <header className="h-10 shrink-0 bg-rail border-b border-line px-3 flex items-center justify-between gap-3 select-none">
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="font-semibold text-[12.5px] tracking-tight text-fg whitespace-nowrap">
          GenieX Studio
        </span>
        <button
          onClick={() => setUiMode("beginner")}
          disabled={isStreaming}
          title={isStreaming ? "Available when the current run ends" : "Switch to the simple screen"}
          aria-label={easyMode}
          className="shrink-0 text-[11px] px-1.5 py-0.5 rounded bg-raised hover:bg-line border border-line text-npu whitespace-nowrap flex items-center gap-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
        >
          <Sprout className="w-3 h-3" strokeWidth={1.6} />
          <span className="hidden md:inline">{easyMode}</span>
        </button>
        {hardware && (
          <span className="hidden lg:inline font-mono-tabular text-[11px] text-muted truncate">
            {hardware.arch.toUpperCase()}
          </span>
        )}
      </div>

      <div className="flex-1 max-w-[500px] h-7 bg-pane border border-line rounded-[5px] px-2.5 flex items-center justify-between gap-2 min-w-0">
        {noModel ? (
          <span className="text-[12px] text-muted truncate">No model yet</span>
        ) : (
          <span title={activeModelId} className="font-mono-tabular text-[12px] text-fg truncate">
            {activeModelId} <span className="text-muted">({activeModelLane})</span>
          </span>
        )}
        <button
          onClick={() => setActiveTab("models")}
          className="shrink-0 bg-raised hover:bg-line text-muted hover:text-fg px-2 py-0.5 rounded-[3px] text-[11px] cursor-pointer transition-colors"
        >
          Swap<span className="hidden md:inline"> Model</span>
        </button>
      </div>

      <div className="flex items-center gap-1.5">
      <span
        title="Engine process for this target (from telemetry)"
        className={`hidden lg:inline font-mono-tabular text-[11px] px-1.5 py-0.5 rounded border border-line bg-pane ${engColor}`}
      >
        ENGINE {eng.toUpperCase()}
        {latest?.engine ? ` · ${formatMb(latest.engine.rssMb)}` : ""}
      </span>
      {/* The simulator is a development aid: a release build only shows the way out of it. */}
      {(import.meta.env.DEV || backendMode === "mock") && (
      <button
        onClick={() => setBackendMode(backendMode === "live" ? "mock" : "live")}
        disabled={isStreaming}
        title={
          backendMode === "live"
            ? "Live runtimes. Click to switch to the M0 mock simulator."
            : "Mock simulator (no real inference). Click to go live."
        }
        className={`px-2 py-1 rounded-[4px] text-[11px] font-mono-tabular border cursor-pointer disabled:opacity-45 ${
          backendMode === "live"
            ? "border-ok/50 bg-ok/10 text-ok"
            : "border-warn/50 bg-warn/10 text-warn"
        }`}
      >
        {backendMode === "live" ? "LIVE" : "MOCK"}
      </button>
      )}
      <div className="flex items-center gap-1" role="group" aria-label="Target Mode">
        {TARGET_OPTIONS.map((opt) => {
          const active = target === opt.id;
          // Kept while it is the chosen target, so the choice is never out of sight.
          const gate = opt.id === "wos" && !active ? wos : "show";
          if (gate === "hide") return null;
          return (
            <button
              key={opt.id}
              onClick={() => setTarget(opt.id)}
              disabled={gate === "dim"}
              title={gate === "dim" ? snapdragonOnlyText(language === "ko") : undefined}
              className={`px-1.5 md:px-2.5 py-1 rounded-[4px] text-[11.5px] whitespace-nowrap font-medium border cursor-pointer transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${
                active
                  ? "border-npu bg-npu/10 text-fg"
                  : "border-line bg-pane text-muted hover:text-fg"
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
      </div>
    </header>
  );
}
