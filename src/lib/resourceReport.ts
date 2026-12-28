// The text file the monitor window saves: hardware use over time and the whole log. Pure.

import type { HardwareInfo, LogLine } from "../types/studio";
import {
  adapterMemory,
  adapterNames,
  deviceMemoryLabel,
  deviceTotalMb,
  formatMemory,
  type RecordedSample,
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

/** Columns as wide as their longest cell, all but the first aligned to the right. */
function table(rows: string[][]): string[] {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((c, i) => (i === 0 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join("  "));
}

const NA = "n/a";
const percent = (v: number | null | undefined) => (v === null || v === undefined ? NA : v.toFixed(0));
const mb = (v: number | null | undefined) => (v === null || v === undefined ? NA : v.toFixed(0));

export function recordTable(record: RecordedSample[]): string[] {
  const adapters = record.find((s) => s.adapters.length > 0)?.adapters ?? [];
  const names = adapterNames(adapters);
  const head = [
    "time", "target", "CPU %", "engine CPU %", "RAM GB", "engine RAM MB",
    ...names.flatMap((n) => [`${n} %`, `${n} mem MB`, `${n} engine MB`]),
    "tok/s",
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
    s.throughput?.decodeTps ? s.throughput.decodeTps.toFixed(1) : "-",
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

/** Reasons why adapters showed no load, each once. */
function unmeasured(record: RecordedSample[]): string[] {
  const out = new Set<string>();
  for (const s of record) {
    const names = adapterNames(s.adapters);
    s.adapters.forEach((a, i) => {
      if (!a.util.available && a.util.reason && !a.util.reason.startsWith("collecting")) out.add(`${names[i]}: ${a.util.reason}`);
    });
  }
  return [...out];
}

export function resourceReport(input: {
  record: RecordedSample[];
  logs: LogLine[];
  hardware: HardwareInfo | null;
  version: string | null;
  now: number;
}): string {
  const { record, logs, hardware, version, now } = input;
  const last = record[record.length - 1];
  const section = (title: string, lines: string[]) => ["", `== ${title} ==`, ...lines];
  const adapters = last?.adapters ?? [];
  const names = adapterNames(adapters);
  const lines = [
    `GenieX Studio${version ? ` ${version}` : ""} resource report, ${day(now)} ${clock(now)}`,
    ...section("PC", [
      ...(hardware
        ? [`${hardware.osName} (${hardware.arch})`, `${hardware.cpuBrand}, ${hardware.logicalCores} threads`, `RAM ${hardware.totalRamGb} GB`]
        : ["not probed"]),
      ...adapters.map((a, i) => `${names[i]}: ${a.name}, memory in use ${formatMemory(adapterMemory(a))}`),
    ]),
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
