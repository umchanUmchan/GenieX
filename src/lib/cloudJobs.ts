// Pure helpers for the AI Hub cloud jobs table.

import type { CloudDevice, CloudJob, Downloaded, ModelInspection } from "../types/studio";

export type Tone = "ok" | "run" | "bad" | "idle";

/** Workbench job states: terminal success/failure, otherwise still in the queue or running. */
export function statusTone(job: Pick<CloudJob, "state" | "success">): Tone {
  if (job.success) return "ok";
  const s = job.state.toLowerCase();
  if (/fail|error|cancel|timeout|reject/.test(s)) return "bad";
  if (!s || s === "unknown") return "idle";
  return "run";
}

export function kindLabel(kind: string): string {
  return kind === "compile" ? "Compile" : kind === "link" ? "Link" : kind || "Job";
}

/** "Hide names": hide identifying parts of job ids and names but keep the rows recognisable. */
export function maskText(s: string, keep = 2): string {
  if (!s) return "";
  if (s.length <= keep * 2) return "*".repeat(s.length);
  return `${s.slice(0, keep)}${"*".repeat(Math.min(8, s.length - keep * 2))}${s.slice(-keep)}`;
}

// The sentences of src-tauri/bridge/aihub_jobs.py that carry a file name. The name can be anything,
// with spaces and without an extension, so it is found by its place in the sentence.
const NAME_SLOTS: [before: string, after: string][] = [
  ["This ONNX file points to weights in another folder (", "). Save it again with the weights beside it."],
  ["The weight file ", " must be in the same folder as the .onnx file."],
  ["but this model uses ", ". Save it again with onnx.save("],
  ["AI Hub cannot combine a .bin weight file with ", ". Save the weights as .data instead."],
];

// A colon, quote or line end cannot be part of a Windows path, so the reason after a path stays.
const WINDOWS_PATH = /(?:\b[A-Za-z]:[\\/]|\\\\|\.{1,2}[\\/])[^:"<>|?*\r\n]*/g;
/** The last characters of the API token, shown to tell one token from another. */
const TOKEN_END = /(\bsaved \(?)…\S{4}/g;
/** With the folders in front of it, when written as a relative path. */
const MODEL_FILE = /(?:[^\s\\/:"'()<>]+[\\/])*[^\s\\/:"'()<>]+\.(?:onnx|data|encodings|pt2|pth|pt|dlc|bin|zip|so)\b/gi;
/**
 * AI Hub job ids ("jp4kx93lg"): a "j" and then a digit somewhere, or no vowel at all, or the word
 * "job" in front. Anything looser would mask ordinary words.
 */
const JOB_ID = /\bj(?:(?=[a-z0-9]*\d)[a-z0-9]{7,11}|[b-df-hj-np-tv-xz]{7,11})\b/g;
const NAMED_JOB_ID = /\b([Jj]ob[ -])(j[a-z0-9]{7,11})\b/g;

/**
 * "Hide names" for a sentence: folder paths, file names and job ids are masked, and so are the
 * names in `known` (job and file names on screen), which may look like ordinary words.
 */
export function maskMessage(text: string, known: string[] = []): string {
  for (const [before, after] of NAME_SLOTS) {
    const from = text.indexOf(before);
    const to = from < 0 ? -1 : text.indexOf(after, from + before.length);
    // What is around the name is the app's own wording, with example file names to keep.
    if (to >= 0) return `${text.slice(0, from + before.length)}(name hidden)${text.slice(to)}`;
  }
  let out = text.replace(WINDOWS_PATH, "(path hidden)").replace(TOKEN_END, "$1…****");
  // Longest first, so a name is not cut up by a shorter one inside it.
  for (const name of [...new Set(known)].filter((n) => n.length >= 3).sort((a, b) => b.length - a.length)) {
    out = out.split(name).join(maskText(name));
  }
  return out
    .replace(MODEL_FILE, (f) => maskText(f))
    .replace(NAMED_JOB_ID, (_, job: string, id: string) => job + maskText(id))
    .replace(JOB_ID, (id) => maskText(id));
}

export function formatJobDate(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso || "-";
  const mins = Math.round((now - t) / 60000);
  if (mins >= 0 && mins < 60) return `${Math.max(mins, 0)} min ago`;
  if (mins >= 60 && mins < 24 * 60) return `${Math.round(mins / 60)} h ago`;
  // Local time: a timestamp without a zone is read as local, one with a zone is converted.
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export const isRunning = (job: Pick<CloudJob, "state" | "success">) => statusTone(job) === "run";

/** A GenieX bundle is a ZIP, but so is an ONNX model that AI Hub packs with its weights. */
export function canImport(d: Pick<Downloaded, "isZip" | "path">): boolean {
  return d.isZip && !/\.onnx\.zip$/i.test(d.path);
}

/**
 * The list covers the whole AI Hub organization and is cut at a limit, so a job submitted here
 * may be missing from a fresh copy: keep it, newest first.
 */
export function mergeJobs(fresh: CloudJob[], known: CloudJob[], mine: ReadonlySet<string>): CloudJob[] {
  const ids = new Set(fresh.map((j) => j.id));
  return [...known.filter((j) => mine.has(j.id) && !ids.has(j.id)), ...fresh];
}

/** Jobs submitted here that were running in `before` and are not any more. */
export function justFinished(before: CloudJob[], after: CloudJob[], mine: ReadonlySet<string>): CloudJob[] {
  const running = new Set(before.filter(isRunning).map((j) => j.id));
  return after.filter((j) => mine.has(j.id) && running.has(j.id) && !isRunning(j));
}

// ---- convert form ---------------------------------------------------------------

export interface InputRow {
  name: string;
  /** Text such as "1, 3, 224, 224"; "?" marks a dynamic dimension that needs a number. */
  shape: string;
  dtype: string;
}

export const INPUT_DTYPES = ["float32", "float16", "int8", "int16", "int32", "int64", "uint8", "uint16", "bool"];

export function inputRows(m: Pick<ModelInspection, "inputs">): InputRow[] {
  return m.inputs.map((i) => ({
    name: i.name,
    shape: i.shape.map((d) => d ?? "?").join(", "),
    dtype: i.dtype || "float32",
  }));
}

/** The NPU needs fixed shapes, and TorchScript files do not carry any. */
export function needsShapes(m: Pick<ModelInspection, "kind" | "inputs">): boolean {
  return m.kind === "torchscript" || m.inputs.some((i) => i.shape.includes(null));
}

export function parseShape(text: string): number[] | null {
  const t = text.trim().replace(/^[[(]|[\])]$/g, "").replace(/,\s*$/, "");
  if (!t.trim()) return [];
  const dims = t.split(/[,x\s]+/).filter(Boolean);
  return dims.every((d) => /^[1-9]\d{0,8}$/.test(d)) ? dims.map(Number) : null;
}

export function parseInputs(rows: InputRow[]): { inputs: { name: string; shape: number[]; dtype: string }[] } | { error: string } {
  const inputs: { name: string; shape: number[]; dtype: string }[] = [];
  for (const r of rows) {
    const name = r.name.trim();
    if (!name) return { error: "Give every model input its name." };
    if (inputs.some((i) => i.name === name)) return { error: `The input "${name}" is listed twice.` };
    const shape = parseShape(r.shape);
    if (!shape) return { error: `Fill in the shape of "${name}" with whole numbers, such as 1, 3, 224, 224.` };
    inputs.push({ name, shape, dtype: r.dtype });
  }
  return { inputs };
}

export const deviceKey = (d: Pick<CloudDevice, "name" | "os">) => `${d.name}\n${d.os}`;

export function deviceLabel(d: CloudDevice): string {
  return `${d.name} (${[d.windows ? "Windows" : "", d.os, `Hexagon ${d.hexagon}`].filter(Boolean).join(" ")})`;
}

/** This app is for Snapdragon PCs: prefer the X Elite, then any Windows device. */
export function defaultDevice(devices: CloudDevice[]): CloudDevice | undefined {
  return devices.find((d) => d.windows && d.chipset.endsWith("snapdragon-x-elite")) ?? devices.find((d) => d.windows) ?? devices[0];
}

export const stem = (fileName: string) => fileName.replace(/\.[^.]+$/, "");

/** Only successful jobs have an output to download. */
export function canDownload(job: Pick<CloudJob, "success">): boolean {
  return job.success;
}
