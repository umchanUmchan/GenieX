import { FileDown, Play, Square, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ARENA_PROMPT,
  runArena,
  validateConfig,
  modeFor,
  type ArenaConfig,
  type ArenaOutcome,
  type ArenaProgress,
  type Lane,
  type LaneStats,
} from "../lib/arena";
import { requestDevice } from "../lib/device";
import { arenaSignal, makeRunOnce, stopArena } from "../lib/arenaRunner";
import { arenaToMarkdown, reportFileName } from "../lib/report";
import { modelsForTarget } from "../lib/storeLogic";
import { runDelete, runList, runSave, saveTextFile } from "../lib/tauri";
import { useStudioStore } from "../stores/useStudioStore";
import type { RunRow, TargetMode } from "../types/studio";
import { BenchPanel, BenchResults } from "./BenchPanel";
import { snapdragonOnlyText, useSnapdragonGate } from "./SnapdragonOnly";
import { BarChart } from "./BarChart";

type SubTab = "arena" | "bench" | "history";

const field =
  "bg-canvas border border-line rounded-[4px] px-2 py-1 text-[11.5px] text-fg font-mono-tabular";
const btn =
  "px-2.5 py-1 rounded-[4px] border border-line bg-raised hover:bg-line text-fg text-[11.5px] flex items-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed";

const TARGETS: { id: TargetMode; label: string }[] = [
  { id: "x64", label: "x64 Compat" },
  { id: "wos", label: "WoS NPU (geniex)" },
  { id: "remote", label: "Remote GenieX" },
];

const shortName = (id: string) => id.split(/[\\/]/).pop()?.replace(/\.gguf$/i, "") ?? id;
const laneLabel = (target: TargetMode, modelId: string) => `${shortName(modelId)} · ${target}`;

function StatLine({ label, stat, digits = 1 }: { label: string; stat: LaneStats["decodeTps"]; digits?: number }) {
  return (
    <div className="flex justify-between">
      <span className="text-muted">{label}</span>
      <span className="text-fg">
        {stat ? `${stat.median.toFixed(digits)}${stat.stdev > 0 ? ` ± ${stat.stdev.toFixed(digits)}` : ""}` : "-"}
      </span>
    </div>
  );
}

function LaneCard({
  id,
  lane,
  stats,
  errors,
  win,
  live,
}: {
  id: "A" | "B";
  lane: Lane;
  stats: LaneStats | null;
  errors: string[];
  win: boolean;
  live: ArenaProgress | null;
}) {
  return (
    <div className={`rounded-[6px] border bg-pane p-3.5 space-y-2 ${win ? "border-ok/60" : "border-line"}`}>
      <div className="flex justify-between gap-2 font-mono-tabular text-[11.5px]">
        <span className={`font-semibold truncate ${win ? "text-ok" : "text-fg"}`} title={lane.label}>
          LANE {id} · {lane.label}
        </span>
        {win && <span className="text-ok shrink-0">WINNER</span>}
      </div>
      {live && (
        <div className="font-mono-tabular text-[11px] text-warn">
          {live.phase === "warmup" ? "warm-up" : "run"} {live.index}/{live.total}
        </div>
      )}
      {stats ? (
        <div className="font-mono-tabular text-[12.5px] space-y-1">
          <StatLine label="TTFT (ms)" stat={stats.ttftMs} digits={0} />
          <StatLine label="Prefill (tok/s)" stat={stats.prefillTps} />
          <StatLine label="Decode (tok/s)" stat={stats.decodeTps} />
          <div className="flex justify-between text-[11px] text-muted">
            <span>measured runs</span>
            <span>
              {stats.runs}
              {stats.failures ? ` (+${stats.failures} failed)` : ""}
            </span>
          </div>
        </div>
      ) : (
        <div className="font-mono-tabular text-[11.5px] text-muted">Not run yet.</div>
      )}
      {errors.length > 0 && (
        <div className="text-[11px] text-brand font-mono-tabular break-words">{errors[0]}</div>
      )}
    </div>
  );
}

function ArenaPane({ onSaved }: { onSaved: () => void }) {
  const { models, target, activeModelId, contextLength, powerMode, device, hardware, appendLog, isStreaming } = useStudioStore();
  const installed = useMemo(() => models.filter((m) => m.installed), [models]);
  const wos = useSnapdragonGate();
  const ko = useStudioStore((s) => s.language === "ko");
  const [a, setA] = useState<{ target: TargetMode; modelId: string }>({ target, modelId: activeModelId });
  // Same engine as lane A by default: the engine of the other side may not run these models at all.
  const [b, setB] = useState<{ target: TargetMode; modelId: string }>({ target, modelId: "" });
  const [prompt, setPrompt] = useState(ARENA_PROMPT);
  const [warmup, setWarmup] = useState(1);
  const [runs, setRuns] = useState(3);
  const [maxTokens, setMaxTokens] = useState(96);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<Record<"A" | "B", ArenaProgress | null>>({ A: null, B: null });
  const [outcome, setOutcome] = useState<{ cfg: ArenaConfig; out: ArenaOutcome } | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (!b.modelId) {
      const other = modelsForTarget(installed, b.target).find((m) => m.id !== a.modelId);
      if (other) setB((x) => ({ ...x, modelId: other.id }));
    }
  }, [installed, a.modelId, b.modelId, b.target]);

  const lanes: [Lane, Lane] = [
    { id: "A", target: a.target, modelId: a.modelId, label: laneLabel(a.target, a.modelId) },
    { id: "B", target: b.target, modelId: b.modelId, label: laneLabel(b.target, b.modelId) },
  ];
  const cfg: ArenaConfig = { lanes, prompt, warmup, runs, maxTokens };
  const problem = validateConfig(cfg);
  const mode = modeFor(lanes[0], lanes[1]);

  async function start() {
    if (problem || running) return;
    setRunning(true);
    setOutcome(null);
    setMessage(null);
    arenaSignal.cancelled = false;
    setProgress({ A: null, B: null });
    // Lock the shared engines: no chat or model swap while lanes are measuring.
    useStudioStore.setState({ isStreaming: true });
    appendLog("arena", `A/B ${mode}: ${lanes[0].label} vs ${lanes[1].label} (${warmup} warm-up + ${runs} runs)`);
    try {
      const out = await runArena(cfg, {
        signal: arenaSignal,
        runOnce: makeRunOnce({
          prompt,
          maxTokens,
          contextLength,
          powerMode,
          deviceFor: (lane) => requestDevice({ device, hardware, models }, lane.target, lane.modelId),
        }),
        onProgress: (p) => setProgress((s) => ({ ...s, [p.lane]: p })),
      });
      setOutcome({ cfg, out });
      appendLog("arena", `A/B done: ${out.verdict.reason}${out.cancelled ? " (stopped)" : ""}`);
      if (!out.cancelled && (out.stats.A.runs > 0 || out.stats.B.runs > 0)) {
        await runSave({
          id: `arena-${crypto.randomUUID()}`,
          kind: "arena",
          title: `${lanes[0].label}  vs  ${lanes[1].label}`,
          config: cfg,
          result: out,
          createdAt: 0,
        });
        setMessage({ ok: true, text: "Saved to run history." });
        onSaved();
      }
    } catch (e) {
      setMessage({ ok: false, text: String(e).replace(/^Error: /, "") });
    } finally {
      useStudioStore.setState({ isStreaming: false });
      setRunning(false);
      setProgress({ A: null, B: null });
    }
  }

  async function stop() {
    await stopArena();
  }

  async function exportMd() {
    if (!outcome) return;
    try {
      const path = await saveTextFile(reportFileName("arena", "md"), arenaToMarkdown(outcome.cfg, outcome.out));
      setMessage({ ok: true, text: path ? `Saved ${path}` : "Export cancelled." });
    } catch (e) {
      setMessage({ ok: false, text: String(e).replace(/^Error: /, "") });
    }
  }

  // A render helper, not a component: a component type created here would remount (and lose
  // input focus) on every keystroke.
  const laneEditor = (
    id: "A" | "B",
    v: { target: TargetMode; modelId: string },
    set: (x: { target: TargetMode; modelId: string }) => void,
  ) => (
    <div className="flex flex-wrap items-center gap-2">
      <span className="font-mono-tabular text-[11.5px] text-muted w-[46px]">LANE {id}</span>
      <select
        value={v.target}
        onChange={(e) => set({ ...v, target: e.target.value as TargetMode })}
        disabled={running}
        className={field}
        aria-label={`Lane ${id} target`}
      >
        {TARGETS.map((t) => {
          const gate = t.id === "wos" && v.target !== "wos" ? wos : "show";
          return gate === "hide" ? null : (
            <option key={t.id} value={t.id} disabled={gate === "dim"}>
              {gate === "dim" ? `${t.label} (${snapdragonOnlyText(ko)})` : t.label}
            </option>
          );
        })}
      </select>
      <input
        list={`arena-models-${id}`}
        value={v.modelId}
        onChange={(e) => set({ ...v, modelId: e.target.value })}
        disabled={running}
        placeholder="model id"
        aria-label={`Lane ${id} model`}
        className={`${field} flex-1 min-w-[220px]`}
      />
      <datalist id={`arena-models-${id}`}>
        {installed.map((m) => (
          <option key={m.id} value={m.id}>
            {m.displayName}
          </option>
        ))}
      </datalist>
    </div>
  );

  const win = outcome?.out.verdict.winner ?? null;
  const num = (set: (n: number) => void) => (e: React.ChangeEvent<HTMLInputElement>) => set(parseInt(e.target.value || "0", 10));

  return (
    <div className="space-y-4">
      <p className="text-[12px] text-muted m-0">
        {mode === "sequential"
          ? "Both lanes use the same engine or machine, so they run one after the other: no memory, core or thermal contention skews the comparison."
          : "One lane runs on the remote host, so the lanes run in parallel on separate machines."}{" "}
        Temperature 0, thinking off, capped length; warm-up runs are discarded. Each run starts with
        a short unique tag so no engine answers from its prompt cache.
      </p>

      <div className="rounded-[6px] border border-line bg-pane p-3 space-y-2.5">
        {laneEditor("A", a, setA)}
        {laneEditor("B", b, setB)}
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          disabled={running}
          rows={2}
          aria-label="Arena prompt"
          className="w-full bg-canvas border border-line rounded-[4px] px-2 py-1.5 text-[12px] text-fg resize-y"
        />
        <div className="flex flex-wrap items-end gap-3">
          {(
            [
              ["Warm-up", warmup, setWarmup],
              ["Measured runs", runs, setRuns],
              ["Max tokens", maxTokens, setMaxTokens],
            ] as const
          ).map(([label, v, set]) => (
            <label key={label} className="space-y-1">
              <div className="text-[11px] text-muted">{label}</div>
              <input type="number" value={v} min={0} disabled={running} onChange={num(set)} className={`${field} w-[88px]`} />
            </label>
          ))}
          {running ? (
            <button className={btn} onClick={() => void stop()}>
              <Square className="w-3.5 h-3.5" strokeWidth={1.6} />
              Stop
            </button>
          ) : (
            <button
              onClick={() => void start()}
              disabled={Boolean(problem) || isStreaming}
              title={problem ?? (isStreaming ? "A reply is being generated" : undefined)}
              className="px-3 py-1 rounded-[4px] bg-brand text-white text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <Play className="w-3.5 h-3.5" strokeWidth={1.6} />
              Run A/B
            </button>
          )}
          {outcome && (
            <button className={btn} onClick={() => void exportMd()}>
              <FileDown className="w-3.5 h-3.5" strokeWidth={1.6} />
              Markdown
            </button>
          )}
          {problem && !running && <span className="text-[11px] text-warn">{problem}</span>}
        </div>
      </div>

      {outcome && (
        <div className="font-mono-tabular text-[11.5px] px-3 py-2 rounded-[5px] bg-pane border border-line flex flex-wrap justify-between gap-2">
          <span className="text-muted">
            {outcome.out.mode} · {outcome.out.cancelled ? "stopped" : "complete"}
          </span>
          <span className={win ? "text-ok" : "text-warn"}>
            {win
              ? `Winner: lane ${win} (${outcome.out.verdict.ratio?.toFixed(2)}x decode${
                  outcome.out.verdict.ttftRatio ? `, ${outcome.out.verdict.ttftRatio.toFixed(2)}x TTFT` : ""
                })`
              : outcome.out.verdict.reason}
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <LaneCard id="A" lane={lanes[0]} stats={outcome?.out.stats.A ?? null} errors={outcome?.out.errors.A ?? []} win={win === "A"} live={progress.A} />
        <LaneCard id="B" lane={lanes[1]} stats={outcome?.out.stats.B ?? null} errors={outcome?.out.errors.B ?? []} win={win === "B"} live={progress.B} />
      </div>

      {outcome && (outcome.out.stats.A.decodeTps || outcome.out.stats.B.decodeTps) && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
          <BarChart
            title="Decode"
            unit="tokens/s (higher is better)"
            color="var(--status-ok)"
            items={(["A", "B"] as const).map((id) => ({
              label: `${id} · ${outcome.cfg.lanes[id === "A" ? 0 : 1].label}`,
              value: outcome.out.stats[id].decodeTps?.median ?? null,
              err: outcome.out.stats[id].decodeTps?.stdev ?? 0,
            }))}
          />
          <BarChart
            title="Time to first token"
            unit="ms (lower is better)"
            color="var(--status-warn)"
            decimals={0}
            items={(["A", "B"] as const).map((id) => ({
              label: `${id} · ${outcome.cfg.lanes[id === "A" ? 0 : 1].label}`,
              value: outcome.out.stats[id].ttftMs?.median ?? null,
              err: outcome.out.stats[id].ttftMs?.stdev ?? 0,
            }))}
          />
        </div>
      )}
      {message && (
        <div className={`text-[11.5px] font-mono-tabular ${message.ok ? "text-ok" : "text-brand"}`}>{message.text}</div>
      )}
    </div>
  );
}

function HistoryPane({ version }: { version: number }) {
  const [rows, setRows] = useState<RunRow[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [arena, bench] = await Promise.all([runList("arena", 50), runList("bench", 50)]);
      setRows([...arena, ...bench].sort((x, y) => y.createdAt - x.createdAt));
      setError(null);
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load, version]);

  async function remove(id: string) {
    await runDelete(id);
    if (open === id) setOpen(null);
    await load();
  }

  if (error) return <div className="text-[12px] text-brand">{error}</div>;
  if (rows.length === 0)
    return <div className="text-[12px] text-muted">No saved runs yet. Arena runs are saved when they finish; bench results with “Save to history”.</div>;

  return (
    <ul className="m-0 p-0 list-none space-y-2">
      {rows.map((r) => {
        const result = r.result as { cells?: import("../types/studio").BenchCell[]; stats?: unknown };
        const cfg = r.config as ArenaConfig;
        const isOpen = open === r.id;
        return (
          <li key={r.id} className="rounded-[6px] border border-line bg-pane">
            <div className="px-3 py-2 flex items-center justify-between gap-2">
              <button className="text-left min-w-0 cursor-pointer" onClick={() => setOpen(isOpen ? null : r.id)}>
                <div className="text-[12px] text-fg truncate">{r.title}</div>
                <div className="text-[11px] text-muted font-mono-tabular">
                  {r.kind.toUpperCase()} · {new Date(r.createdAt).toLocaleString()}
                </div>
              </button>
              <button title="Delete run" className="text-muted hover:text-brand cursor-pointer" onClick={() => void remove(r.id)}>
                <Trash2 className="w-3.5 h-3.5" strokeWidth={1.6} />
              </button>
            </div>
            {isOpen && (
              <div className="px-3 pb-3">
                {r.kind === "bench" && result.cells ? (
                  <BenchResults cells={result.cells} />
                ) : (
                  <pre className="m-0 p-2 rounded-[4px] bg-canvas border border-line text-[11px] font-mono-tabular text-muted whitespace-pre-wrap">
                    {arenaToMarkdown(cfg, r.result as ArenaOutcome)}
                  </pre>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function ArenaView() {
  const [tab, setTab] = useState<SubTab>("arena");
  const [version, setVersion] = useState(0);
  const bump = () => setVersion((v) => v + 1);
  const shown = useStudioStore((s) => s.activeTab === "arena");
  // Bench stays mounted once opened, so a running measurement and its results are not lost.
  const [benchOpened, setBenchOpened] = useState(false);
  if (tab === "bench" && !benchOpened) setBenchOpened(true);

  const TABS: { id: SubTab; label: string }[] = [
    { id: "arena", label: "A/B Arena" },
    { id: "bench", label: "Bench" },
    { id: "history", label: "History" },
  ];

  return (
    <div className="flex-1 overflow-y-auto p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[14px] font-semibold text-fg m-0">A/B Benchmark Arena &amp; Bench</h2>
          <p className="text-[12px] text-muted m-0 mt-0.5">
            Measure the same prompt on two models or engines, or run the vendor benchmark tools.
          </p>
        </div>
        <div className="flex items-center gap-1" role="tablist" aria-label="Arena sections">
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className={`px-2.5 py-1 rounded-[4px] border text-[11.5px] cursor-pointer ${
                tab === t.id
                  ? "border-npu bg-npu/10 text-fg"
                  : "border-line bg-pane text-muted hover:text-fg"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>
      <div hidden={tab !== "arena"}>
        <ArenaPane onSaved={bump} />
      </div>
      {benchOpened && (
        <div hidden={tab !== "bench"}>
          <BenchPanel onSaved={bump} visible={shown && tab === "bench"} />
        </div>
      )}
      {tab === "history" && <HistoryPane version={version} />}
    </div>
  );
}
