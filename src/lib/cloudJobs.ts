// Pure helpers for the AI Hub cloud jobs table.

import type { CloudJob } from "../types/studio";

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

/** Customer demos: hide identifying parts of job ids and names but keep the rows recognisable. */
export function maskText(s: string, keep = 2): string {
  if (!s) return "";
  if (s.length <= keep * 2) return "*".repeat(s.length);
  return `${s.slice(0, keep)}${"*".repeat(Math.min(8, s.length - keep * 2))}${s.slice(-keep)}`;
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

/** Only successful jobs have an output to download. */
export function canDownload(job: Pick<CloudJob, "success">): boolean {
  return job.success;
}
