import { Download, FolderOpen, PackageOpen, Radio, Server, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  downloadX64Runtime,
  importX64Zip,
  openModelsDir,
  remoteConnect,
  remoteDisconnect,
  remoteHostStart,
  remoteHostStop,
} from "../lib/tauri";
import { useStudioStore } from "../stores/useStudioStore";
import { SttSection } from "./SttSection";
import type { InstallProgress } from "../types/studio";

function Section({ title, badge, children }: { title: string; badge: ReactNode; children: ReactNode }) {
  return (
    <section className="border border-[#232734] rounded-[6px] bg-[#12141A]">
      <header className="px-3 py-2 border-b border-[#232734] flex items-center justify-between text-[12px] font-semibold">
        <span>{title}</span>
        <span className="font-mono-tabular text-[11px] font-normal">{badge}</span>
      </header>
      <div className="p-3 space-y-2.5 text-[12px]">{children}</div>
    </section>
  );
}

function Status({ ok, yes, no }: { ok: boolean; yes: string; no: string }) {
  return <span className={ok ? "text-[#34D399]" : "text-[#FBBF24]"}>{ok ? yes : no}</span>;
}

const btn =
  "px-2.5 py-1 rounded-[4px] border border-[#232734] bg-[#181B23] hover:bg-[#232734] text-[#E5E7EB] text-[11.5px] flex items-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed";
const field =
  "bg-[#0C0D10] border border-[#232734] rounded-[4px] px-2 py-1 text-[11.5px] font-mono-tabular outline-none focus:border-[#38BDF8] min-w-0";

export function RuntimeSetupModal() {
  const { setupOpen, setSetupOpen, runtime, refreshRuntime, refreshCatalog, appendLog } =
    useStudioStore();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [progress, setProgress] = useState<InstallProgress | null>(null);
  const [zipPath, setZipPath] = useState("");
  const [remoteUrl, setRemoteUrl] = useState("");
  const [remotePin, setRemotePin] = useState("");

  if (!setupOpen) return null;

  async function run(key: string, task: () => Promise<string | void>) {
    setBusy(key);
    setMessage(null);
    try {
      const text = await task();
      if (text) setMessage({ ok: true, text });
    } catch (err) {
      const text = String(err).replace(/^Error: /, "");
      setMessage({ ok: false, text });
      appendLog("runtime_setup", `Failed: ${text}`);
    } finally {
      setBusy(null);
      setProgress(null);
      await refreshRuntime();
      await refreshCatalog();
    }
  }

  const pct =
    progress && progress.total ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100)) : null;

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-3 sm:p-6">
      <div
        role="dialog"
        aria-label="Runtime Setup"
        className="w-[640px] max-w-full max-h-full overflow-y-auto bg-[#0C0D10] border border-[#343A4D] rounded-[8px] shadow-2xl"
      >
        <div className="h-10 px-4 border-b border-[#232734] flex items-center justify-between sticky top-0 bg-[#0C0D10]">
          <span className="font-semibold text-[13px]">Runtime Setup</span>
          <button
            onClick={() => setSetupOpen(false)}
            aria-label="Close"
            className="text-[#8B92A5] hover:text-[#E5E7EB] cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={1.6} />
          </button>
        </div>

        <div className="p-4 space-y-3.5">
          <Section
            title="x64 Compat Engine (llama-server, Vulkan/CPU)"
            badge={<Status ok={!!runtime?.x64.ready} yes="INSTALLED" no="NOT INSTALLED" />}
          >
            <div className="text-[#8B92A5] leading-relaxed">
              Intel/AMD PCs run GGUF models locally through a managed llama.cpp server. It is not
              bundled: download it once (SHA256-verified) or import an offline ZIP.
            </div>
            <div className="font-mono-tabular text-[11px] text-[#8B92A5] break-all">
              {runtime?.x64.runtimeDir}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                className={btn}
                disabled={busy !== null}
                onClick={() =>
                  void run("download", () =>
                    downloadX64Runtime((p) => setProgress(p)),
                  )
                }
              >
                <Download className="w-3.5 h-3.5" strokeWidth={1.6} />
                {busy === "download" ? "Downloading..." : "Download llama-server (Vulkan)"}
              </button>
            </div>
            {progress && (
              <div className="space-y-1">
                <div className="h-1.5 bg-[#12141A] rounded-[3px] border border-[#232734] overflow-hidden">
                  <div
                    className="h-full bg-[#38BDF8]"
                    style={{ width: `${pct ?? (progress.stage === "done" ? 100 : 8)}%` }}
                  />
                </div>
                <div className="font-mono-tabular text-[11px] text-[#8B92A5]">
                  {progress.stage}
                  {pct !== null ? ` ${pct}%` : ""} · {progress.message}
                </div>
              </div>
            )}
            <div className="flex items-center gap-2">
              <input
                className={`${field} flex-1`}
                placeholder="C:\path\to\llama-bXXXX-bin-win-vulkan-x64.zip"
                value={zipPath}
                onChange={(e) => setZipPath(e.target.value)}
              />
              <button
                className={btn}
                disabled={busy !== null || !zipPath.trim()}
                onClick={() => void run("zip", () => importX64Zip(zipPath))}
              >
                <PackageOpen className="w-3.5 h-3.5" strokeWidth={1.6} />
                Import ZIP
              </button>
            </div>
            <div className="pt-1 border-t border-[#232734] flex items-center justify-between gap-2">
              <span className="text-[#8B92A5]">
                GGUF models found:{" "}
                <strong className="text-[#E5E7EB]">{runtime?.x64.ggufs.length ?? 0}</strong>
                <span className="block font-mono-tabular text-[11px] break-all">
                  {runtime?.x64.modelsDir}
                </span>
              </span>
              <button
                className={btn}
                onClick={() => void run("models", async () => void (await openModelsDir()))}
              >
                <FolderOpen className="w-3.5 h-3.5" strokeWidth={1.6} />
                Open folder
              </button>
            </div>
          </Section>

          <SttSection />

          <Section
            title="GenieX Local (Snapdragon, Hexagon NPU)"
            badge={<Status ok={!!runtime?.geniex.detected} yes="FOUND" no="NOT FOUND" />}
          >
            <div className="text-[#8B92A5] leading-relaxed">
              Uses an installed GenieX CLI ({"%LOCALAPPDATA%\\GenieX CLI\\geniex.exe"} or PATH). The
              QAIRT runtime is Qualcomm-licensed and is never redistributed by this app.
            </div>
            <div className="font-mono-tabular text-[11px] text-[#8B92A5] break-all">
              {runtime?.geniex.path ?? "geniex.exe not detected"} ·{" "}
              {runtime?.geniex.serving ? "serve running on 127.0.0.1:18181" : "serve not running"}
            </div>
          </Section>

          <Section
            title="Remote GenieX (use a Snapdragon device from this PC)"
            badge={
              <Status
                ok={!!runtime?.remote.connected}
                yes={runtime?.remote.authenticated ? "CONNECTED (PIN)" : "CONNECTED"}
                no="DISCONNECTED"
              />
            }
          >
            <div className="flex flex-wrap items-center gap-2">
              <input
                className={`${field} flex-1 basis-[180px]`}
                placeholder="10.0.0.5:18182  (or 127.0.0.1:18181 via SSH forward)"
                value={remoteUrl}
                onChange={(e) => setRemoteUrl(e.target.value)}
              />
              <input
                className={`${field} w-[84px]`}
                placeholder="PIN"
                inputMode="numeric"
                maxLength={6}
                value={remotePin}
                onChange={(e) => setRemotePin(e.target.value.replace(/\D/g, ""))}
              />
              <button
                className={btn}
                disabled={busy !== null || !remoteUrl.trim()}
                onClick={() =>
                  void run("remote", async () => {
                    const info = await remoteConnect(remoteUrl, remotePin);
                    return `Connected to ${info.baseUrl}`;
                  })
                }
              >
                Connect
              </button>
              {runtime?.remote.connected && (
                <button className={btn} onClick={() => void run("rdisc", () => remoteDisconnect())}>
                  Disconnect
                </button>
              )}
            </div>
            {runtime?.remote.baseUrl && (
              <div className="font-mono-tabular text-[11px] text-[#8B92A5]">{runtime.remote.baseUrl}</div>
            )}
          </Section>

          <Section
            title="Remote Host Mode (share this device's NPU)"
            badge={<Status ok={!!runtime?.remoteHost.active} yes="ACTIVE" no="OFF" />}
          >
            <div className="text-[#8B92A5] leading-relaxed">
              Exposes this device's <span className="font-mono-tabular">geniex serve</span> to your
              network behind a 6-digit PIN and Bearer tokens. Traffic is unencrypted HTTP: use a
              trusted LAN/VPN, and Windows Firewall may ask to allow the port.
            </div>
            {runtime?.remoteHost.active ? (
              <div className="flex items-center justify-between gap-3">
                <div className="font-mono-tabular text-[11.5px] space-y-0.5">
                  <div>
                    PIN <strong className="text-[#E5E7EB] text-[14px] tracking-[0.2em]">{runtime.remoteHost.pin}</strong>
                  </div>
                  <div className="text-[#8B92A5]">
                    {runtime.remoteHost.addresses.map((a) => `${a}:${runtime.remoteHost.port}`).join("  ") ||
                      `port ${runtime.remoteHost.port}`}
                  </div>
                </div>
                <button className={btn} onClick={() => void run("hstop", () => remoteHostStop())}>
                  Stop sharing
                </button>
              </div>
            ) : (
              <button
                className={btn}
                disabled={busy !== null || !runtime?.geniex.detected}
                title={runtime?.geniex.detected ? "" : "Requires the GenieX CLI on this device"}
                onClick={() =>
                  void run("hstart", async () => {
                    const h = await remoteHostStart();
                    return `Sharing on port ${h.port}`;
                  })
                }
              >
                <Radio className="w-3.5 h-3.5" strokeWidth={1.6} />
                Start Remote Host
              </button>
            )}
          </Section>

          {message && (
            <div
              className={`flex items-start gap-2 text-[12px] px-3 py-2 rounded-[4px] border break-words ${
                message.ok
                  ? "border-[#34D399]/40 text-[#34D399] bg-[#34D399]/5"
                  : "border-[#FBBF24]/40 text-[#FBBF24] bg-[#FBBF24]/5"
              }`}
            >
              <Server className="w-3.5 h-3.5 mt-0.5 shrink-0" strokeWidth={1.6} />
              {message.text}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
