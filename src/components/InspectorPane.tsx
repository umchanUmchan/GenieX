import { Cpu, RefreshCw, ScrollText, Sliders } from "lucide-react";
import { useState } from "react";
import { deviceChoices, deviceInUse } from "../lib/device";
import { adapterLabel, layerOffload } from "../lib/telemetry";
import { ttsAvailable } from "../lib/tts";
import { useEngineUpdateStore } from "../stores/useEngineUpdateStore";
import { useStudioStore } from "../stores/useStudioStore";
import { useTelemetryStore } from "../stores/useTelemetryStore";
import { useUpdateStore } from "../stores/useUpdateStore";
import { AdvancedSection } from "./AdvancedSection";
import { LicensesModal } from "./LicensesModal";
import { TelemetryPanel } from "./TelemetryPanel";
import type { ComputeDevice, PowerMode, Theme } from "../types/studio";

const DEVICE_LABELS: Record<ComputeDevice, string> = {
  auto: "Automatic",
  cpu: "CPU only",
  dgpu: "dGPU only",
  igpu: "iGPU only (experimental)",
  npu: "NPU only",
};

const DEVICE_NOTES: Partial<Record<ComputeDevice, string>> = {
  dgpu: "A model larger than the graphics memory will not load. Automatic shares it with the CPU.",
  igpu: "Often slower than the CPU. Garbled replies or a frozen screen mean the driver cannot do it: go back to Automatic.",
};

export function InspectorPane() {
  const {
    hardware,
    target,
    powerMode,
    setPowerMode,
    device: savedDevice,
    setDevice,
    models,
    activeModelId,
    temperature,
    setTemperature,
    contextLength,
    setContextLength,
    refreshHardware,
    enableThink,
    setEnableThink,
    ttsEnabled,
    setTtsEnabled,
    backendMode,
    openPane,
    autoUpdateCheck,
    setAutoUpdateCheck,
    theme,
    setTheme,
    language,
    showUnsupported,
    setShowUnsupported,
  } = useStudioStore();

  const [licensesOpen, setLicensesOpen] = useState(false);
  const update = useUpdateStore();
  const engine = useEngineUpdateStore();
  const isStreaming = useStudioStore((s) => s.isStreaming);
  const updating = update.phase !== "idle" || engine.phase !== "idle";
  const gpuSplit = useTelemetryStore((t) => t.latest?.gpuSplit ?? false);
  const deviceContext = { hardware, target, models, modelId: activeModelId };
  const choices = deviceChoices(deviceContext);
  const device = deviceInUse(savedDevice, deviceContext);
  const offload = layerOffload(target, (hardware?.adapters ?? []).some((a) => a.isDiscreteGpu), gpuSplit, device);

  return (
    <aside
      aria-label="Runtime Inspector"
      className={`${
        openPane === "inspector"
          ? "flex fixed right-0 top-10 bottom-6 z-40 border-l border-line shadow-2xl xl:static xl:border-l-0 xl:shadow-none"
          : "hidden xl:flex"
      } w-[292px] shrink-0 bg-pane flex-col min-h-0 overflow-y-auto`}
    >
      <div className="h-[34px] shrink-0 px-3 border-b border-line flex items-center justify-between text-[11px] uppercase tracking-[0.06em] text-muted font-semibold">
        <span>Runtime Inspector</span>
        <button
          onClick={() => void refreshHardware()}
          title="Re-probe hardware"
          className="text-muted hover:text-fg flex items-center gap-1 font-mono-tabular cursor-pointer"
        >
          <RefreshCw className="w-3 h-3" strokeWidth={1.6} />
          PROBE
        </button>
      </div>

      {/* Live Host Hardware Probe */}
      <div className="p-3 border-b border-line space-y-2 text-[12px]">
        <div className="text-[11px] text-muted font-semibold flex items-center gap-1.5">
          <Cpu className="w-3.5 h-3.5" strokeWidth={1.6} />
          HOST HARDWARE (LIVE)
        </div>
        {hardware ? (
          <div className="space-y-1.5 text-[11.5px]">
            <div className="text-fg font-medium leading-snug">{hardware.cpuBrand}</div>
            <div className="flex justify-between text-muted font-mono-tabular">
              <span>OS / Arch</span>
              <span className="text-fg">
                {hardware.osName} ({hardware.arch})
              </span>
            </div>
            <div className="flex justify-between text-muted font-mono-tabular">
              <span>RAM Usage</span>
              <span className="text-fg">
                {hardware.usedRamGb} / {hardware.totalRamGb} GB
              </span>
            </div>
            <div className="pt-1 space-y-1">
              <div className="text-[11px] text-muted">DXCore Adapters ({hardware.adapters.length})</div>
              {hardware.adapters.map((a, i) => (
                <div
                  key={`${a.name}-${i}`}
                  className="px-2 py-1 rounded-[4px] bg-canvas border border-line flex items-center justify-between gap-2"
                >
                  <span className="truncate text-[11px] text-fg">{a.name}</span>
                  <span
                    className={`font-mono-tabular text-[10.5px] shrink-0 ${
                      a.kind.includes("NPU") ? "text-ok" : "text-npu"
                    }`}
                  >
                    {adapterLabel(a)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="text-muted font-mono-tabular text-[11.5px]">Probing system...</div>
        )}
      </div>

      <TelemetryPanel />

      {/* Compute device & layer offload */}
      <div className="p-3 border-b border-line space-y-2 text-[12px]">
        {choices.length > 1 && (
          <label className="flex justify-between items-center gap-2">
            <span className="text-muted" title="Applies when the next message loads the model">
              Compute Device
            </span>
            <select
              value={device}
              onChange={(e) => setDevice(e.target.value as ComputeDevice)}
              className="bg-canvas border border-line rounded-[4px] px-2 py-1 text-[11.5px] min-w-0"
            >
              {choices.map((d) => (
                <option key={d} value={d}>
                  {DEVICE_LABELS[d]}
                </option>
              ))}
            </select>
          </label>
        )}
        {choices.includes(device) && DEVICE_NOTES[device] && (
          <div className="text-[11px] text-muted leading-snug">{DEVICE_NOTES[device]}</div>
        )}
        <div className="flex justify-between items-center">
          <span className="text-muted">Layer Offload</span>
          <strong className="font-mono-tabular text-npu">{offload.label}</strong>
        </div>
        {offload.percent !== null && (
          <div className="h-1.5 bg-canvas rounded-[3px] border border-line overflow-hidden">
            <div className="h-full bg-npu" style={{ width: `${offload.percent}%` }} />
          </div>
        )}
      </div>

      {/* Sampling & Power */}
      <div className="p-3 border-b border-line space-y-2.5 text-[12px]">
        <div className="text-[11px] text-muted font-semibold flex items-center gap-1.5">
          <Sliders className="w-3.5 h-3.5" strokeWidth={1.6} />
          SAMPLING &amp; POWER
        </div>
        <div className="flex justify-between items-center">
          <span className="text-muted">Power Mode</span>
          <select
            value={powerMode}
            onChange={(e) => setPowerMode(e.target.value as PowerMode)}
            className="bg-canvas border border-line rounded-[4px] px-2 py-1 text-[11.5px]"
          >
            <option value="burst">Burst</option>
            <option value="balanced">Balanced</option>
            <option value="efficiency">Efficiency</option>
          </select>
        </div>
        <label className="flex justify-between items-center cursor-pointer">
          <span className="text-muted">
            Thinking (enable_think)
            <span className="block text-[11px]">Not used in chats with a picture</span>
          </span>
          <input
            type="checkbox"
            checked={enableThink}
            onChange={(e) => setEnableThink(e.target.checked)}
            className="accent-brand"
          />
        </label>
        <label className="flex justify-between items-center cursor-pointer">
          <span className="text-muted" title="Reads finished replies aloud with the Windows voices, offline">
            Read replies aloud (local TTS)
          </span>
          <input
            type="checkbox"
            checked={ttsEnabled}
            disabled={!ttsAvailable()}
            onChange={(e) => setTtsEnabled(e.target.checked)}
            className="accent-brand"
          />
        </label>
        <div>
          <div className="flex justify-between text-muted mb-1">
            <span>Temperature</span>
            <span className="font-mono-tabular text-fg">{temperature.toFixed(1)}</span>
          </div>
          <input
            type="range"
            min={0}
            max={1}
            step={0.1}
            value={temperature}
            onChange={(e) => setTemperature(parseFloat(e.target.value))}
            className="w-full accent-brand"
          />
        </div>
        <div>
          <div className="flex justify-between text-muted mb-1">
            <span>Context (nctx)</span>
            <span className="font-mono-tabular text-fg">{contextLength}</span>
          </div>
          <input
            type="range"
            min={1024}
            max={8192}
            step={1024}
            value={contextLength}
            onChange={(e) => setContextLength(parseInt(e.target.value, 10))}
            className="w-full accent-brand"
          />
        </div>
      </div>

      <AdvancedSection />

      {/* AppData Runtime Store */}
      <div className="p-3 font-mono-tabular text-[11px] text-muted space-y-1">
        <div>DB: rusqlite (bundled) · {backendMode === "live" ? "live" : "mock"}</div>
        <div className="truncate" title={hardware?.x64RuntimeDir}>
          Runtime Dir: {hardware?.x64RuntimeDir ?? "%LOCALAPPDATA%\\GenieXStudio\\runtimes"}
        </div>
        <button
          onClick={() => setLicensesOpen(true)}
          className="inline-flex items-center gap-1 text-muted hover:text-fg cursor-pointer"
        >
          <ScrollText className="w-3 h-3" strokeWidth={1.6} />
          Licenses &amp; notices
        </button>
        <div className="flex items-center justify-between gap-2 pt-1">
          <span>Version {update.current || "-"}</span>
          <button
            onClick={() => void Promise.all([update.check(), engine.check()])}
            disabled={updating}
            className="hover:text-fg underline underline-offset-2 cursor-pointer disabled:opacity-45"
          >
            {update.phase === "checking" ? "Checking..." : "Check for updates"}
          </button>
        </div>
        {update.error && <div className="text-warn break-words">{update.error}</div>}
        {update.upToDate && <div>This is the latest version.</div>}
        {engine.geniex && (
          <div className="flex items-center justify-between gap-2">
            <span title="Updated with the official `geniex update`. It closes every running geniex process.">
              GenieX CLI {engine.geniex.current || "-"}
              {engine.geniex.newer ? ` -> ${engine.geniex.latest}` : ""}
            </span>
            {engine.phase === "installing" ? (
              <span>{engine.stage}...</span>
            ) : (
              engine.geniex.newer && (
                <button
                  onClick={() => void engine.updateGeniex()}
                  disabled={updating || isStreaming}
                  className="hover:text-fg underline underline-offset-2 cursor-pointer disabled:opacity-45"
                >
                  Update
                </button>
              )
            )}
          </div>
        )}
        {engine.error && <div className="text-warn break-words">GenieX CLI: {engine.error}</div>}
        <label className="flex items-center gap-1.5 cursor-pointer">
          <input type="checkbox" checked={autoUpdateCheck} onChange={(e) => setAutoUpdateCheck(e.target.checked)} />
          Check at start
        </label>
        <label className="flex items-center justify-between gap-2">
          Theme
          <select
            value={theme}
            onChange={(e) => setTheme(e.target.value as Theme)}
            className="bg-canvas border border-line rounded-[4px] px-1.5 py-0.5 text-fg outline-none focus:border-npu"
          >
            <option value="light">Light</option>
            <option value="dark">Dark</option>
            <option value="system">Same as Windows</option>
          </select>
        </label>
        {hardware && !hardware.isWosArm64 && (
          <label className="flex items-center gap-1.5 pt-1 cursor-pointer">
            <input type="checkbox" checked={showUnsupported} onChange={(e) => setShowUnsupported(e.target.checked)} />
            {language === "ko" ? "이 PC에서 쓸 수 없는 기능도 보기" : "Also show features this PC cannot use"}
          </label>
        )}
      </div>
      {licensesOpen && <LicensesModal onClose={() => setLicensesOpen(false)} />}
    </aside>
  );
}
