import { Download, Mic, PackageOpen } from "lucide-react";
import { useEffect, useState } from "react";
import { sttDownloadModel, sttDownloadRuntime, sttImportZip } from "../lib/tauri";
import { useStudioStore } from "../stores/useStudioStore";
import type { InstallProgress } from "../types/studio";

const btn =
  "px-2.5 py-1 rounded-[4px] border border-[#232734] bg-[#181B23] hover:bg-[#232734] text-[#E5E7EB] text-[11.5px] flex items-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed";

/** Speech-to-text (whisper.cpp) setup: stage 1 of the hybrid audio router. */
export function SttSection() {
  const { stt, refreshStt, refreshCaps, appendLog } = useStudioStore();
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<InstallProgress | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [zipPath, setZipPath] = useState("");

  useEffect(() => {
    void refreshStt();
  }, [refreshStt]);

  async function run(key: string, task: () => Promise<string>) {
    setBusy(key);
    setMessage(null);
    try {
      setMessage({ ok: true, text: await task() });
    } catch (err) {
      const text = String(err).replace(/^Error: /, "");
      setMessage({ ok: false, text });
      appendLog("stt", `Failed: ${text}`);
    } finally {
      setBusy(null);
      setProgress(null);
      await refreshStt();
      await refreshCaps();
    }
  }

  const pct =
    progress && progress.total ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100)) : null;
  const installed = (name: string) => stt?.models.some((m) => m.name === name) ?? false;

  return (
    <section className="border border-[#232734] rounded-[6px] bg-[#12141A]">
      <header className="px-3 py-2 border-b border-[#232734] flex items-center justify-between text-[12px] font-semibold">
        <span className="flex items-center gap-1.5">
          <Mic className="w-3.5 h-3.5" strokeWidth={1.6} />
          Speech-to-text (whisper.cpp)
        </span>
        <span className={`font-mono-tabular text-[11px] font-normal ${stt?.ready ? "text-[#34D399]" : "text-[#FBBF24]"}`}>
          {stt?.ready ? "READY" : "NOT READY"}
        </span>
      </header>
      <div className="p-3 space-y-2.5 text-[12px]">
        <div className="text-[#8B92A5] leading-relaxed">
          Models without a native audio encoder (NPU bundles, text-only GGUFs) get voice input
          through local transcription: the recording is turned into text on this PC and added to
          your prompt. Nothing is bundled; the runtime ZIP and a model are downloaded when you click,
          each verified against its published SHA256.
        </div>
        <div className="font-mono-tabular text-[11px] text-[#8B92A5] break-all">
          {stt?.runtimeFound ? "runtime found" : "runtime missing"} · {stt?.runtimeDir}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            className={btn}
            disabled={busy !== null}
            onClick={() => void run("runtime", () => sttDownloadRuntime(setProgress))}
          >
            <Download className="w-3.5 h-3.5" strokeWidth={1.6} />
            {busy === "runtime" ? "Downloading..." : stt?.runtimeFound ? "Reinstall whisper.cpp" : "Download whisper.cpp"}
          </button>
          {(["base", "small", "tiny"] as const).map((name) => (
            <button
              key={name}
              className={btn}
              disabled={busy !== null || installed(name)}
              onClick={() => void run(`model-${name}`, () => sttDownloadModel(name, setProgress))}
            >
              <Download className="w-3.5 h-3.5" strokeWidth={1.6} />
              {installed(name) ? `ggml-${name} installed` : busy === `model-${name}` ? "Downloading..." : `Model: ${name}`}
            </button>
          ))}
        </div>
        {progress && (
          <div className="space-y-1">
            <div className="h-1.5 bg-[#0C0D10] rounded-[3px] border border-[#232734] overflow-hidden">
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
            className="flex-1 bg-[#0C0D10] border border-[#232734] rounded-[4px] px-2 py-1 text-[11.5px] font-mono-tabular outline-none focus:border-[#38BDF8] min-w-0"
            placeholder="C:\path\to\whisper-bin-x64.zip (offline import)"
            value={zipPath}
            onChange={(e) => setZipPath(e.target.value)}
          />
          <button
            className={btn}
            disabled={busy !== null || !zipPath.trim()}
            onClick={() => void run("zip", () => sttImportZip(zipPath))}
          >
            <PackageOpen className="w-3.5 h-3.5" strokeWidth={1.6} />
            Import ZIP
          </button>
        </div>
        {message && (
          <div className={`text-[11.5px] break-words ${message.ok ? "text-[#34D399]" : "text-[#FBBF24]"}`}>
            {message.text}
          </div>
        )}
      </div>
    </section>
  );
}
