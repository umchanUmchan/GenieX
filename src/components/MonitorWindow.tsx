import { Activity, Download, X } from "lucide-react";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { pcSections } from "../lib/pcInfo";
import { reportFileName } from "../lib/report";
import { filterLogs, resourceReport } from "../lib/resourceReport";
import {
  adapterMemory,
  adapterNames,
  deviceMemoryLabel,
  deviceTotalMb,
  formatMb,
  formatMemory,
  formatPercent,
  formatSeconds,
  formatTps,
  formatUtil,
  type RecordedSample,
  type ReplyRecord,
} from "../lib/telemetry";
import { saveTextFile } from "../lib/tauri";
import { useStudioStore } from "../stores/useStudioStore";
import { useTelemetryStore, type MonitorTab } from "../stores/useTelemetryStore";
import { useUpdateStore } from "../stores/useUpdateStore";
import { TrendChart } from "./TrendChart";

/** Lines drawn at once; the search and the saved file always cover all of them. */
const SHOWN = 1000;

/** Replies in the window's table; the saved file has all of them. */
const REPLIES_SHOWN = 5;

const RANGES = [
  { label: "3 min", ms: 3 * 60_000 },
  { label: "30 min", ms: 30 * 60_000 },
  { label: "3 h", ms: 3 * 3_600_000 },
];

const TABS: { id: MonitorTab; label: string }[] = [
  { id: "hardware", label: "Speed and hardware use" },
  { id: "pc", label: "This PC" },
  { id: "log", label: "Engine and app log" },
];

const percent = (v: number) => `${Math.round(v)}%`;
const speed = (v: number) => `${formatTps(v)} tok/s`;

const HEADING = "text-[11px] font-semibold text-fg uppercase tracking-[0.06em]";

/** The last replies, newest first. */
function ReplyTable({ replies }: { replies: ReplyRecord[] }) {
  if (replies.length === 0) return <div className="text-muted">Send a message to measure the speed.</div>;
  return (
    <>
      <table className="w-full font-mono-tabular text-[11.5px] text-right">
        <thead className="text-muted">
          <tr className="border-b border-line">
            <th className="py-1 text-left font-normal">Time</th>
            <th className="text-left font-normal">Model</th>
            <th className="font-normal">Prefill</th>
            <th className="font-normal">Decode</th>
            <th className="font-normal">First token</th>
            <th className="font-normal">Prompt</th>
            <th className="font-normal">Reply</th>
            <th className="font-normal">Total</th>
          </tr>
        </thead>
        <tbody className="text-fg">
          {replies.slice(-REPLIES_SHOWN).reverse().map((r, i) => (
            <tr key={`${r.tsMs}-${i}`} className="border-b border-line last:border-0">
              <td className="py-1 text-left">{new Date(r.tsMs).toLocaleTimeString([], { hour12: false })}</td>
              <td className="text-left max-w-[220px] truncate" title={`${r.model}, ${r.engine}, device: ${r.device}, context: ${r.contextLength}`}>
                {r.model.split(/[\\/]/).pop()}
              </td>
              <td>{formatTps(r.prefillTps)}</td>
              <td>{formatTps(r.decodeTps)}</td>
              <td>{formatSeconds(r.ttftMs)}</td>
              <td title={r.cachedTokens ? `${r.cachedTokens} of them were still in memory and not read again` : undefined}>{r.promptTokens ?? "-"}</td>
              <td>{r.replyTokens}</td>
              <td>{formatSeconds(r.totalMs)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="text-[11px] text-muted">
        Prefill (reading the prompt) and decode (writing the reply) in tokens per second; prompt and reply in tokens. Prefill counts only what was not still in memory from the message before. Total includes loading the model.
        {replies.length > REPLIES_SHOWN && ` All ${replies.length} replies are in the saved file.`}
      </div>
    </>
  );
}

function PcTab() {
  const hardware = useStudioStore((s) => s.hardware);
  const version = useUpdateStore((s) => s.current);
  const build = useTelemetryStore((s) => s.replies[s.replies.length - 1]);
  if (!hardware) return <div className="p-4 text-[12px] text-muted">The hardware has not been read yet.</div>;
  const software: [string, string][] = [
    ...(version ? [["GenieX Studio", version] as [string, string]] : []),
    ...(build ? [["Last engine used", [build.engine, build.engineBuild].filter(Boolean).join(" ")] as [string, string]] : []),
  ];
  return (
    <div className="p-4 space-y-4 overflow-y-auto text-[12px]">
      {[...pcSections(hardware), ...(software.length > 0 ? [{ title: "Software", rows: software }] : [])].map((s, i) => (
        <section key={i} className="space-y-1.5">
          <div className="text-[12.5px] font-semibold text-fg">{s.title}</div>
          <dl className="m-0 grid grid-cols-[140px_1fr] gap-y-1">
            {s.rows.map(([label, value]) => (
              <Fragment key={label}>
                <dt className="text-muted">{label}</dt>
                <dd className="m-0 text-fg select-text break-words">{value}</dd>
              </Fragment>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}

function HardwareTab({ record, replies }: { record: RecordedSample[]; replies: ReplyRecord[] }) {
  const [range, setRange] = useState(RANGES[0].ms);
  const latest = record[record.length - 1];
  if (!latest) return <div className="p-4 text-[12px] text-muted">Measuring starts in a moment.</div>;

  const shown = record.filter((s) => s.tsMs >= latest.tsMs - range);
  const series = (pick: (s: RecordedSample) => number | null | undefined) =>
    shown.map((s) => ({ t: s.tsMs, v: pick(s) ?? null }));
  const span = { from: shown[0].tsMs, to: latest.tsMs };
  const shownReplies = replies.filter((r) => r.tsMs >= span.from && r.tsMs <= span.to);
  const lastReply = replies[replies.length - 1];
  const replySeries = (pick: (r: ReplyRecord) => number | null) => shownReplies.map((r) => ({ t: r.tsMs, v: pick(r) }));
  const names = adapterNames(latest.adapters);
  const memory = latest.engineMemory;

  return (
    <div className="p-4 space-y-4 overflow-y-auto">
      <div className="flex items-center justify-between gap-2 text-[11.5px] text-muted">
        <span>Measured every 2 seconds, not while the window is minimized. A gap in a line was not measured.</span>
        <span role="group" aria-label="Time range" className="flex shrink-0 rounded-[4px] border border-line overflow-hidden">
          {RANGES.map((r) => (
            <button
              key={r.ms}
              onClick={() => setRange(r.ms)}
              aria-pressed={range === r.ms}
              className={`px-2.5 py-1 cursor-pointer ${range === r.ms ? "bg-line text-fg" : "bg-raised text-muted hover:text-fg"}`}
            >
              {r.label}
            </button>
          ))}
        </span>
      </div>

      <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(260px,1fr))]">
        <TrendChart title="Decode speed" now={lastReply ? `${formatTps(lastReply.decodeTps)} tok/s` : "-"} note="one dot per reply" format={speed} points={replySeries((r) => r.decodeTps)} dots={span} />
        <TrendChart title="Prefill speed" now={lastReply ? `${formatTps(lastReply.prefillTps)} tok/s` : "-"} note="one dot per reply" format={speed} points={replySeries((r) => r.prefillTps)} dots={span} />
        <TrendChart title="CPU" now={formatPercent(latest.cpuPercent)} note="whole PC" ceiling={100} format={percent} points={series((s) => s.cpuPercent)} />
        <TrendChart title="CPU, engine only" now={formatPercent(latest.engine?.cpuPercent)} note={latest.engine ? latest.engine.name : "no engine is running"} ceiling={100} format={percent} points={series((s) => s.engine?.cpuPercent)} />
        <TrendChart title="RAM" now={`${latest.ramUsedGb} / ${latest.ramTotalGb} GB`} note="whole PC" ceiling={latest.ramTotalGb} format={(v) => `${v.toFixed(1)} GB`} points={series((s) => s.ramUsedGb)} />
        <TrendChart title="RAM, engine only" now={latest.engine ? formatMb(latest.engine.rssMb) : "-"} note={latest.engine ? latest.engine.name : "no engine is running"} format={formatMb} points={series((s) => s.engine?.rssMb)} />
        {latest.adapters.flatMap((a, i) => {
          const mem = adapterMemory(a);
          return [
            <TrendChart
              key={`load-${i}`}
              title={`${names[i]} load`}
              now={formatUtil(a.util)}
              note={a.util.reason ?? a.name}
              ceiling={100}
              format={percent}
              points={series((s) => (s.adapters[i]?.util.available ? s.adapters[i].util.percent : null))}
            />,
            <TrendChart
              key={`memory-${i}`}
              title={`${names[i]} memory`}
              now={formatMemory(mem)}
              note={mem.usedMb === null ? "Windows does not report it" : a.engineMb === null ? "all programs" : `engine ${formatMb(a.engineMb)}`}
              ceiling={mem.totalMb ?? undefined}
              format={formatMb}
              points={series((s) => (s.adapters[i] ? adapterMemory(s.adapters[i]).usedMb : null))}
            />,
          ];
        })}
      </div>

      <section className="space-y-1.5 text-[12px]">
        <div className={HEADING}>Last replies</div>
        <ReplyTable replies={replies} />
      </section>

      <section className="space-y-1.5 text-[12px]">
        <div className={HEADING}>Model memory by device</div>
        {memory ? (
          <>
            <table className="w-full font-mono-tabular text-[11.5px] text-right">
              <thead className="text-muted">
                <tr className="border-b border-line">
                  <th className="py-1 text-left font-normal">Device</th>
                  <th className="font-normal">Model</th>
                  <th className="font-normal">Context</th>
                  <th className="font-normal">Working memory</th>
                  <th className="font-normal">Total</th>
                </tr>
              </thead>
              <tbody className="text-fg">
                {memory.devices.map((d) => (
                  <tr key={d.name} className="border-b border-line last:border-0">
                    <td className="py-1 text-left">{deviceMemoryLabel(d)}</td>
                    <td>{formatMb(d.modelMb)}</td>
                    <td>{formatMb(d.contextMb)}</td>
                    <td>{formatMb(d.computeMb)}</td>
                    <td>{formatMb(deviceTotalMb(d))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="text-[11px] text-muted">
              What the engine set aside when it loaded the model, from its log.
              {memory.layersOffloaded && ` ${memory.layersOffloaded[0]} of ${memory.layersOffloaded[1]} layers run on the GPU or NPU.`}
            </div>
          </>
        ) : (
          <div className="text-muted">{latest.engineMemoryNote ? `Not known: ${latest.engineMemoryNote}.` : "No model is loaded."}</div>
        )}
      </section>
    </div>
  );
}

function LogTab() {
  const logs = useStudioStore((s) => s.logs);
  const [query, setQuery] = useState("");
  const [engineOnly, setEngineOnly] = useState(false);
  const found = useMemo(() => filterLogs(logs, query, engineOnly), [logs, query, engineOnly]);
  const box = useRef<HTMLDivElement>(null);
  /** New lines scroll into view only while the reader is at the end. */
  const follow = useRef(true);
  useLayoutEffect(() => {
    if (follow.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [found]);

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="px-4 py-2 border-b border-line flex items-center gap-3 text-[11.5px] text-muted">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search, for example: buffer size"
          aria-label="Search the log"
          spellCheck={false}
          className="flex-1 min-w-0 bg-canvas border border-line rounded-[4px] px-2 py-1 text-[11.5px] text-fg placeholder:text-muted/60"
        />
        <label className="flex items-center gap-1.5 cursor-pointer shrink-0">
          <input type="checkbox" checked={engineOnly} onChange={(e) => setEngineOnly(e.target.checked)} />
          Engine only
        </label>
        <span className="font-mono-tabular shrink-0">
          {found.length > SHOWN ? `last ${SHOWN} of ${found.length}` : found.length} lines
        </span>
      </div>
      <div
        ref={box}
        tabIndex={0}
        aria-label="Log lines"
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
        className="flex-1 min-h-0 overflow-y-auto px-4 py-2 font-mono-tabular text-[11.5px] leading-[1.6] text-muted break-words select-text"
      >
        {found.slice(-SHOWN).map((l) => (
          <div key={l.id}>
            <span className="text-faint">[{l.ts}]</span> <span className="text-npu">[{l.source}]</span>{" "}
            <span className="text-fg">{l.message}</span>
          </div>
        ))}
        {found.length === 0 && <div>No matching lines.</div>}
      </div>
    </div>
  );
}

/** Reply speed, hardware use over time, the PC and the raw log, for people who want more than the side panel. */
export function MonitorWindow() {
  const { monitor, setMonitor, record, replies } = useTelemetryStore();
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (!monitor) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMonitor(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [monitor, setMonitor]);
  useEffect(() => setNote(null), [monitor]);

  if (!monitor) return null;

  async function save() {
    const { logs, hardware } = useStudioStore.getState();
    const now = new Date();
    const text = resourceReport({ record, replies, logs, hardware, version: useUpdateStore.getState().current || null, now: now.getTime() });
    try {
      const path = await saveTextFile(reportFileName("geniex-studio-log", "txt", now), text);
      setNote(path ? `Saved ${path}` : null);
    } catch (e) {
      setNote(String(e).replace(/^Error: /, ""));
    }
  }

  return (
    <div role="dialog" aria-modal="true" aria-label="Speed, hardware use and log" className="fixed inset-0 z-50 grid place-items-center bg-black/60">
      <div className="w-[1000px] max-w-[94vw] h-[86vh] flex flex-col rounded-[8px] border border-line bg-pane shadow-xl">
        <header className="px-4 py-2.5 border-b border-line flex items-center gap-3 text-[13px] text-fg">
          <Activity className="w-4 h-4 text-npu shrink-0" strokeWidth={1.6} />
          <div role="tablist" className="flex gap-1">
            {TABS.map((t) => (
              <button
                key={t.id}
                role="tab"
                aria-selected={monitor === t.id}
                onClick={() => setMonitor(t.id)}
                className={`px-3 py-1 rounded-[4px] cursor-pointer ${monitor === t.id ? "bg-raised text-fg font-semibold" : "text-muted hover:text-fg"}`}
              >
                {t.label}
              </button>
            ))}
          </div>
          <span role="status" className="flex-1 min-w-0 truncate text-right text-[11.5px] text-muted" title={note ?? undefined}>
            {note}
          </span>
          <button
            onClick={() => void save()}
            title="Reply speed, hardware use, PC details and the whole log in one text file. Your Windows account name is left out; model and attachment file names are in it."
            className="px-2.5 py-1 rounded-[4px] border border-line bg-raised hover:bg-line text-[11.5px] flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <Download className="w-3.5 h-3.5" strokeWidth={1.6} />
            Save as .txt
          </button>
          <button onClick={() => setMonitor(null)} aria-label="Close" className="text-muted hover:text-fg cursor-pointer shrink-0">
            <X className="w-4 h-4" strokeWidth={1.6} />
          </button>
        </header>
        {monitor === "hardware" && <HardwareTab record={record} replies={replies} />}
        {monitor === "pc" && <PcTab />}
        {monitor === "log" && <LogTab />}
      </div>
    </div>
  );
}
