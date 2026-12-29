import { Download, FileDown, Play, Plus, Save, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { requestDevice } from "../lib/device";
import { benchToCsv, benchToJson, benchToMarkdown, reportFileName } from "../lib/report";
import {
  benchDownloadGeniex,
  benchImportGeniexZip,
  benchRunGeniex,
  benchRunLlama,
  benchStatus,
  pickPath,
  runSave,
  saveTextFile,
} from "../lib/tauri";
import { useStudioStore } from "../stores/useStudioStore";
import type { BenchCell, BenchStatus, InstallProgress, MatrixRow } from "../types/studio";
import { BarChart } from "./BarChart";
import { SnapdragonOnly } from "./SnapdragonOnly";

const btn =
  "px-2.5 py-1 rounded-[4px] border border-line bg-raised hover:bg-line text-fg text-[11.5px] flex items-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed";
const field =
  "bg-canvas border border-line rounded-[4px] px-2 py-1 text-[11.5px] text-fg font-mono-tabular";

const cellLabel = (c: BenchCell) => `${c.model.replace(/\.gguf$/i, "")} · ${c.plugin}/${c.device}`;

export function BenchResults({ cells, onSaved }: { cells: BenchCell[]; onSaved?: () => void }) {
  const { appendLog } = useStudioStore();
  const [note, setNote] = useState<string | null>(null);

  async function exportAs(ext: "csv" | "md" | "json") {
    const body = ext === "csv" ? benchToCsv(cells) : ext === "md" ? benchToMarkdown(cells) : benchToJson(cells);
    try {
      const path = await saveTextFile(reportFileName("bench", ext), body);
      setNote(path ? `Saved ${path}` : "Export cancelled.");
      if (path) appendLog("bench", `Exported ${ext.toUpperCase()} to ${path}`);
    } catch (e) {
      setNote(String(e).replace(/^Error: /, ""));
    }
  }

  async function saveHistory() {
    try {
      await runSave({
        id: `bench-${crypto.randomUUID()}`,
        kind: "bench",
        title: `Bench · ${cells.length} cell${cells.length === 1 ? "" : "s"} · ${cells[0]?.tool ?? ""}`,
        config: { tool: cells[0]?.tool },
        result: { cells },
        createdAt: 0,
      });
      setNote("Saved to run history.");
      onSaved?.();
    } catch (e) {
      setNote(String(e).replace(/^Error: /, ""));
    }
  }

  const row = (pick: (c: BenchCell) => { median: number; stdev: number } | null) =>
    cells.map((c) => ({ label: cellLabel(c), value: pick(c)?.median ?? null, err: pick(c)?.stdev ?? 0 }));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <button className={btn} onClick={() => void exportAs("csv")}>
          <FileDown className="w-3.5 h-3.5" strokeWidth={1.6} />
          CSV
        </button>
        <button className={btn} onClick={() => void exportAs("md")}>
          <FileDown className="w-3.5 h-3.5" strokeWidth={1.6} />
          Markdown
        </button>
        <button className={btn} onClick={() => void exportAs("json")}>
          <FileDown className="w-3.5 h-3.5" strokeWidth={1.6} />
          JSON
        </button>
        <button className={btn} onClick={() => void saveHistory()}>
          <Save className="w-3.5 h-3.5" strokeWidth={1.6} />
          Save to history
        </button>
        {note && <span className="text-[11px] text-muted font-mono-tabular truncate">{note}</span>}
      </div>
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
        <BarChart title="Decode" unit="tokens/s (higher is better)" items={row((c) => c.decodeTps)} color="var(--status-ok)" />
        <BarChart title="Prefill" unit="tokens/s (higher is better)" items={row((c) => c.prefillTps)} color="var(--accent-npu)" />
        <BarChart title="Time to first token" unit="ms (lower is better)" items={row((c) => c.ttftMs)} color="var(--status-warn)" decimals={0} />
      </div>
      <div className="overflow-x-auto rounded-[6px] border border-line">
        <table className="w-full text-[11.5px] font-mono-tabular">
          <thead className="bg-pane text-muted">
            <tr>
              {["Cell", "Tool", "Device", "TTFT ms", "Prefill t/s", "Decode t/s", "Reps"].map((h) => (
                <th key={h} className="text-left font-normal px-2 py-1.5 border-b border-line">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {cells.map((c) => (
              <tr key={c.cellId + c.device} className="border-b border-line last:border-0">
                <td className="px-2 py-1.5 text-fg">{c.cellId}</td>
                <td className="px-2 py-1.5">{c.tool}</td>
                <td className="px-2 py-1.5">{c.plugin}/{c.device}</td>
                <td className="px-2 py-1.5">{c.ttftMs ? c.ttftMs.median.toFixed(0) : "-"}</td>
                <td className="px-2 py-1.5">{c.prefillTps ? c.prefillTps.median.toFixed(1) : "-"}</td>
                <td className="px-2 py-1.5 text-ok">{c.decodeTps ? c.decodeTps.median.toFixed(1) : "-"}</td>
                <td className="px-2 py-1.5">{c.repetitions ?? "-"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const NEW_ROW: MatrixRow = { cellId: "", plugin: "llama_cpp", device: "npu", model: "" };

export function BenchPanel({ onSaved, visible = true }: { onSaved?: () => void; visible?: boolean }) {
  const { models, device, hardware, appendLog, language } = useStudioStore();
  const ggufs = useMemo(() => models.filter((m) => m.category === "local"), [models]);
  const [status, setStatus] = useState<BenchStatus | null>(null);
  const [model, setModel] = useState("");
  const [nPrompt, setNPrompt] = useState(512);
  const [nGen, setNGen] = useState(128);
  const [reps, setReps] = useState(3);
  const [rows, setRows] = useState<MatrixRow[]>([{ ...NEW_ROW, cellId: "cell-1" }]);
  const [busy, setBusy] = useState<string | null>(null);
  const [cells, setCells] = useState<BenchCell[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [progress, setProgress] = useState<InstallProgress | null>(null);

  const refresh = () => benchStatus().then(setStatus).catch((e) => setMsg({ ok: false, text: String(e).replace(/^Error: /, "") }));
  // The panel stays mounted while hidden: re-check on return (a runtime may have been installed).
  useEffect(() => {
    if (visible) void refresh();
  }, [visible]);
  useEffect(() => {
    if (ggufs[0] && !ggufs.some((m) => m.id === model)) setModel(ggufs[0].id);
  }, [ggufs, model]);

  async function run(key: string, task: () => Promise<BenchCell[]>) {
    setBusy(key);
    setMsg(null);
    setCells([]);
    try {
      const out = await task();
      setCells(out);
      setMsg({ ok: true, text: `${out.length} cell(s) measured.` });
    } catch (e) {
      const text = String(e).replace(/^Error: /, "");
      setMsg({ ok: false, text });
      appendLog("bench", `Failed: ${text}`);
    } finally {
      setBusy(null);
    }
  }

  async function install(key: string, task: () => Promise<string>) {
    setBusy(key);
    setMsg(null);
    try {
      setMsg({ ok: true, text: await task() });
    } catch (e) {
      setMsg({ ok: false, text: String(e).replace(/^Error: /, "") });
    } finally {
      setBusy(null);
      setProgress(null);
      void refresh();
    }
  }

  const updateRow = (i: number, patch: Partial<MatrixRow>) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const pct = progress?.total ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100)) : null;

  return (
    <div className="space-y-4">
      {/* llama-bench */}
      <section className="rounded-[6px] border border-line bg-pane">
        <header className="px-3 py-2 border-b border-line flex items-center justify-between text-[12px] font-semibold">
          <span>llama-bench · GGUF on this machine</span>
          <span className={`font-mono-tabular text-[11px] font-normal ${status?.llamaBench.found ? "text-ok" : "text-warn"}`}>
            {status?.llamaBench.found ? "READY" : "RUNTIME MISSING"}
          </span>
        </header>
        <div className="p-3 space-y-2.5 text-[12px]">
          <div className="text-muted leading-relaxed">
            Prompt processing and token generation speed straight from llama.cpp, no chat overhead. The
            loaded chat model is unloaded first so the run does not compete for memory.
            {!status?.llamaBench.found && " Install the x64 runtime in Runtime Setup: llama-bench ships in the same ZIP."}
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <label className="space-y-1">
              <div className="text-[11px] text-muted">Model</div>
              <select value={model} onChange={(e) => setModel(e.target.value)} className={`${field} max-w-[260px]`}>
                {ggufs.length === 0 && <option value="">no GGUF installed</option>}
                {ggufs.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName}
                  </option>
                ))}
              </select>
            </label>
            {(
              [
                ["Prompt tokens", nPrompt, setNPrompt],
                ["Generated tokens", nGen, setNGen],
                ["Repetitions", reps, setReps],
              ] as const
            ).map(([label, v, set]) => (
              <label key={label} className="space-y-1">
                <div className="text-[11px] text-muted">{label}</div>
                <input
                  type="number"
                  value={v}
                  min={1}
                  onChange={(e) => set(parseInt(e.target.value || "1", 10))}
                  className={`${field} w-[96px]`}
                />
              </label>
            ))}
            <button
              className={`${btn} !bg-brand !border-brand text-white font-semibold`}
              disabled={busy !== null || !model || !status?.llamaBench.found}
              onClick={() => void run("llama", () => benchRunLlama(model, nPrompt, nGen, reps, requestDevice({ device, hardware, models }, "x64", model)))}
            >
              <Play className="w-3.5 h-3.5" strokeWidth={1.6} />
              {busy === "llama" ? "Running..." : "Run llama-bench"}
            </button>
          </div>
        </div>
      </section>

      {/* geniex-bench */}
      <SnapdragonOnly>
      <section className="rounded-[6px] border border-line bg-pane">
        <header className="px-3 py-2 border-b border-line flex items-center justify-between text-[12px] font-semibold">
          <span>geniex-bench · NPU / hybrid / CPU matrix</span>
          <span
            className={`font-mono-tabular text-[11px] font-normal ${
              !status?.geniexBench.supported ? "text-muted" : status.geniexBench.found ? "text-ok" : "text-warn"
            }`}
          >
            {!status?.geniexBench.supported ? "ARM64 ONLY" : status.geniexBench.found ? "READY" : "NOT INSTALLED"}
          </span>
        </header>
        <div className="p-3 space-y-2.5 text-[12px]">
          {hardware?.isWosArm64 && (
            <div className="leading-relaxed">
              {language === "ko"
                ? "같은 모델을 스냅드래곤의 NPU, CPU, GPU에서 돌려 어느 쪽이 빠른지 표로 비교합니다."
                : "Compares how fast the same model runs on the Snapdragon NPU, CPU and GPU."}
            </div>
          )}
          <div className="text-muted leading-relaxed">{status?.geniexBench.note}</div>
          {status?.geniexBench.supported && !status.geniexBench.found && (
            <div className="space-y-2">
              <div className="text-warn leading-relaxed">
                Qualcomm publishes no checksum for this download, so it cannot be verified here. Download only
                if you trust the source, or import a ZIP you obtained yourself.
              </div>
              <div className="flex gap-2">
                <button
                  className={btn}
                  disabled={busy !== null}
                  onClick={() => void install("dl", () => benchDownloadGeniex(setProgress))}
                >
                  <Download className="w-3.5 h-3.5" strokeWidth={1.6} />
                  {busy === "dl" ? `Downloading${pct !== null ? ` ${pct}%` : "..."}` : "Download geniex-bench"}
                </button>
                <button
                  className={btn}
                  disabled={busy !== null}
                  onClick={() =>
                    void install("zip", async () => {
                      const p = await pickPath("file", "geniex-bench ZIP", ["zip"]);
                      if (!p) throw new Error("No file chosen.");
                      return benchImportGeniexZip(p);
                    })
                  }
                >
                  Import ZIP
                </button>
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            {rows.map((r, i) => (
              <div key={i} className="flex flex-wrap items-center gap-1.5">
                <input
                  value={r.cellId}
                  onChange={(e) => updateRow(i, { cellId: e.target.value })}
                  placeholder="cell id"
                  aria-label="cell id"
                  className={`${field} w-[130px]`}
                />
                <select value={r.plugin} onChange={(e) => updateRow(i, { plugin: e.target.value })} className={field}>
                  <option value="llama_cpp">llama_cpp</option>
                  <option value="qairt">qairt</option>
                </select>
                <select value={r.device} onChange={(e) => updateRow(i, { device: e.target.value })} className={field}>
                  {["npu", "hybrid", "gpu", "cpu"].map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
                <input
                  value={r.model}
                  onChange={(e) => updateRow(i, { model: e.target.value })}
                  placeholder="model path or id (e.g. qualcomm/qwen3_4b)"
                  aria-label="model path or id"
                  className={`${field} flex-1 min-w-[200px]`}
                />
                <button
                  title="Remove row"
                  className="text-muted hover:text-brand cursor-pointer"
                  onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}
                >
                  <Trash2 className="w-3.5 h-3.5" strokeWidth={1.6} />
                </button>
              </div>
            ))}
            <div className="flex gap-2">
              <button
                className={btn}
                onClick={() => setRows((rs) => [...rs, { ...NEW_ROW, cellId: `cell-${rs.length + 1}` }])}
              >
                <Plus className="w-3.5 h-3.5" strokeWidth={1.6} />
                Add row
              </button>
              <button
                className={`${btn} !bg-brand !border-brand text-white font-semibold`}
                disabled={busy !== null || !status?.geniexBench.supported || !status.geniexBench.found || rows.length === 0}
                onClick={() => void run("geniex", () => benchRunGeniex(rows))}
              >
                <Play className="w-3.5 h-3.5" strokeWidth={1.6} />
                {busy === "geniex" ? "Running matrix..." : "Run matrix"}
              </button>
            </div>
          </div>
        </div>
      </section>
      </SnapdragonOnly>

      {msg && (
        <div className={`text-[11.5px] font-mono-tabular ${msg.ok ? "text-ok" : "text-brand"}`}>{msg.text}</div>
      )}
      {cells.length > 0 && <BenchResults cells={cells} onSaved={onSaved} />}
    </div>
  );
}
