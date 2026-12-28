import { Sprout } from "lucide-react";
import { engineState, formatMb } from "../lib/telemetry";
import { useStudioStore } from "../stores/useStudioStore";
import { useTelemetryStore } from "../stores/useTelemetryStore";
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
    setActiveTab,
    hardware,
    backendMode,
    setBackendMode,
    isStreaming,
    setUiMode,
    language,
  } = useStudioStore();
  const easyMode = language === "ko" ? "쉬운 모드" : "Easy mode";
  const latest = useTelemetryStore((t) => t.latest);
  const eng = engineState(latest);
  const engColor =
    eng === "busy" ? "text-[#34D399]" : eng === "loading" ? "text-[#FBBF24]" : eng === "idle" ? "text-[#38BDF8]" : "text-[#8B92A5]";

  return (
    <header className="h-10 shrink-0 bg-[#090A0D] border-b border-[#232734] px-3 flex items-center justify-between gap-3 select-none">
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="font-semibold text-[12.5px] tracking-tight text-[#E5E7EB] whitespace-nowrap">
          GenieX Studio
        </span>
        <button
          onClick={() => setUiMode("beginner")}
          disabled={isStreaming}
          title={isStreaming ? "Available when the current run ends" : "Switch to the simple screen"}
          aria-label={easyMode}
          className="shrink-0 text-[11px] px-1.5 py-0.5 rounded bg-[#181B23] hover:bg-[#232734] border border-[#232734] text-[#38BDF8] whitespace-nowrap flex items-center gap-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
        >
          <Sprout className="w-3 h-3" strokeWidth={1.6} />
          <span className="hidden md:inline">{easyMode}</span>
        </button>
        {hardware && (
          <span className="hidden lg:inline font-mono-tabular text-[11px] text-[#8B92A5] truncate">
            {hardware.arch.toUpperCase()}
          </span>
        )}
      </div>

      <div className="flex-1 max-w-[500px] h-7 bg-[#12141A] border border-[#232734] rounded-[5px] px-2.5 flex items-center justify-between gap-2 min-w-0">
        <span title={activeModelId} className="font-mono-tabular text-[12px] text-[#E5E7EB] truncate">
          {activeModelId} <span className="text-[#8B92A5]">({activeModelLane})</span>
        </span>
        <button
          onClick={() => setActiveTab("models")}
          className="shrink-0 bg-[#181B23] hover:bg-[#232734] text-[#8B92A5] hover:text-[#E5E7EB] px-2 py-0.5 rounded-[3px] text-[11px] cursor-pointer transition-colors"
        >
          Swap<span className="hidden md:inline"> Model</span>
        </button>
      </div>

      <div className="flex items-center gap-1.5">
      <span
        title="Engine process for this target (from telemetry)"
        className={`hidden lg:inline font-mono-tabular text-[11px] px-1.5 py-0.5 rounded border border-[#232734] bg-[#12141A] ${engColor}`}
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
            ? "border-[#34D399]/50 bg-[#34D399]/10 text-[#34D399]"
            : "border-[#FBBF24]/50 bg-[#FBBF24]/10 text-[#FBBF24]"
        }`}
      >
        {backendMode === "live" ? "LIVE" : "MOCK"}
      </button>
      )}
      <div className="flex items-center gap-1" role="group" aria-label="Target Mode">
        {TARGET_OPTIONS.map((opt) => {
          const active = target === opt.id;
          return (
            <button
              key={opt.id}
              onClick={() => setTarget(opt.id)}
              className={`px-1.5 md:px-2.5 py-1 rounded-[4px] text-[11.5px] whitespace-nowrap font-medium border cursor-pointer transition-colors ${
                active
                  ? "border-[#38BDF8] bg-[#38BDF8]/10 text-[#E5E7EB]"
                  : "border-[#232734] bg-[#12141A] text-[#8B92A5] hover:text-[#E5E7EB]"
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
