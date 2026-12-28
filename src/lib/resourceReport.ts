// The text file the monitor window saves: the PC, the speed of every reply, hardware use over time
// and the whole log. Pure.

import type { HardwareInfo, LogLine } from "../types/studio";
import { pcSections } from "./pcInfo";
import {
  adapterMemory,
  adapterNames,
  deviceMemoryLabel,
  deviceTotalMb,
  formatMemory,
  type RecordedSample,
  type ReplyRecord,
} from "./telemetry";

/** `C:\Users\Jane Doe\x` -> `C:\Users\<user>\x`: Windows account names stay out of saved files. */
export function hideUserName(text: string): string {
  return text.replace(/([\\/]Users[\\/]+)[^\\/:*?"<>|\r\n]+(?=[\\/])/gi, "$1<user>");
}

const pad = (n: number) => String(n).padStart(2, "0");

function clock(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function day(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Columns as wide as their longest cell; the first `left` are text, the others align to the right. */
function table(rows: string[][], left = 1): string[] {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((c, i) => (i < left ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join("  ").trimEnd());
}

const NA = "n/a";
const percent = (v: number | null | undefined) => (v === null || v === undefined ? NA : v.toFixed(0));
const mb = (v: number | null | undefined) => (v === null || v === undefined ? NA : v.toFixed(0));

const tps = (v: number | null | undefined, none = NA) => (v ? v.toFixed(1) : none);

export function replyTable(replies: ReplyRecord[]): string[] {
  const count = (v: number | null) => (v === null ? NA : String(v));
  return table(
    [
      [
        "time", "from", "target", "device", "engine", "model",
        "context", "first token ms", "prefill tok/s", "decode tok/s", "prompt tokens", "cached", "reply tokens", "total s", "cut off",
      ],
      ...replies.map((r) => [
        clock(r.tsMs), r.source, r.target, r.device, [r.engine, r.engineBuild].filter(Boolean).join(" "), r.model,
        String(r.contextLength), count(r.ttftMs), tps(r.prefillTps), tps(r.decodeTps),
        count(r.promptTokens), count(r.cachedTokens), String(r.replyTokens), (r.totalMs / 1000).toFixed(1), r.truncated ? "yes" : "no",
      ]),
    ],
    6,
  );
}

export function recordTable(record: RecordedSample[]): string[] {
  const adapters = record.find((s) => s.adapters.length > 0)?.adapters ?? [];
  const names = adapterNames(adapters);
  const head = [
    "time", "target", "CPU %", "engine CPU %", "RAM GB", "engine RAM MB",
    ...names.flatMap((n) => [`${n} %`, `${n} mem MB`, `${n} engine MB`]),
    "prefill tok/s", "decode tok/s",
  ];
  const rows = record.map((s) => [
    clock(s.tsMs),
    s.target,
    percent(s.cpuPercent),
    percent(s.engine?.cpuPercent),
    s.ramUsedGb.toFixed(1),
    mb(s.engine?.rssMb),
    ...names.flatMap((_, i) => {
      const a = s.adapters[i];
      if (!a) return [NA, NA, NA];
      return [a.util.available ? percent(a.util.percent) : NA, mb(adapterMemory(a).usedMb), mb(a.engineMb)];
    }),
    tps(s.throughput?.prefillTps, "-"),
    tps(s.throughput?.decodeTps, "-"),
  ]);
  return table([head, ...rows]);
}

/** The last model memory in the record: the engine may have stopped since. */
function memoryLines(record: RecordedSample[]): string[] {
  const last = [...record].reverse().find((s) => s.engineMemory || s.engineMemoryNote);
  if (!last) return ["No model was loaded."];
  if (!last.engineMemory) return [`Not known: ${last.engineMemoryNote}`];
  const { devices, layersOffloaded } = last.engineMemory;
  return [
    `Read at ${clock(last.tsMs)}`,
    ...table([
      ["device", "model MB", "context MB", "working MB", "total MB"],
      ...devices.map((d) => [
        deviceMemoryLabel(d),
        mb(d.modelMb),
        mb(d.contextMb),
        mb(d.computeMb),
        mb(deviceTotalMb(d)),
      ]),
    ]),
    ...(layersOffloaded ? [`Layers on GPU/NPU: ${layersOffloaded[0]} of ${layersOffloaded[1]}`] : []),
  ];
}

/**
 * Why adapters showed no load, and in how many samples, so that a short gap does not read as a
 * device that was never measured. The first sample after a start never has a load.
 */
function unmeasured(record: RecordedSample[]): string[] {
  const count = new Map<string, number>();
  for (const s of record) {
    const names = adapterNames(s.adapters);
    s.adapters.forEach((a, i) => {
      if (a.util.available || !a.util.reason || a.util.reason.startsWith("collecting")) return;
      const why = `${names[i]} load: ${a.util.reason}`;
      count.set(why, (count.get(why) ?? 0) + 1);
    });
  }
  return [...count].map(([why, n]) => `${why} (${n} of ${record.length} samples)`);
}

export function resourceReport(input: {
  record: RecordedSample[];
  replies: ReplyRecord[];
  logs: LogLine[];
  hardware: HardwareInfo | null;
  version: string | null;
  now: number;
}): string {
  const { record, replies, logs, hardware, version, now } = input;
  const last = record[record.length - 1];
  const section = (title: string, lines: string[]) => ["", `== ${title} ==`, ...lines];
  const adapters = last?.adapters ?? [];
  const names = adapterNames(adapters);
  const lines = [
    `GenieX Studio${version ? ` ${version}` : ""} resource report, ${day(now)} ${clock(now)}`,
    ...(hardware
      ? pcSections(hardware).flatMap((s) => section(s.title, table(s.rows.map(([k, v]) => [`${k}:`, v]), 2)))
      : section("PC", ["not probed"])),
    ...(adapters.length > 0
      ? section("Memory in use now", adapters.map((a, i) => `${names[i]} (${a.name}): ${formatMemory(adapterMemory(a))}`))
      : []),
    ...section(
      `AI speed, ${replies.length} replies`,
      replies.length === 0
        ? ["No reply was finished."]
        : [
            "Prefill is how fast the engine reads the prompt, decode how fast it writes the reply, both in tokens per second.",
            "\"first token\" does not count loading the model, \"total\" does. \"cached\" prompt tokens were still in memory and not read again; prefill does not count them.",
            "",
            ...replyTable(replies),
          ],
    ),
    ...section("Model memory by device, from the engine's log", memoryLines(record)),
    ...section(
      `Hardware use, ${record.length} samples${record.length > 0 ? ` from ${day(record[0].tsMs)} ${clock(record[0].tsMs)}` : ""}`,
      record.length === 0
        ? ["Nothing was recorded."]
        : [
            "Percentages are of the whole PC or device. \"mem\" is what all programs use, \"engine\" only the AI engine.",
            `"${NA}" means that the value could not be measured, not that it was 0. Nothing is recorded while the window is minimized or in Easy mode.`,
            ...unmeasured(record),
            "",
            ...recordTable(record),
          ],
    ),
    ...section(`Log, ${logs.length} lines`, logs.map((l) => `[${l.ts}] [${l.source}] ${l.message}`)),
  ];
  return hideUserName(lines.join("\r\n")) + "\r\n";
}

/** Lines that contain every word of `query`, in any order and any case. */
export function filterLogs(logs: LogLine[], query: string, engineOnly: boolean): LogLine[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return logs.filter((l) => {
    if (engineOnly && l.source !== "llama-server" && l.source !== "geniex") return false;
    const text = `${l.source} ${l.message}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}
