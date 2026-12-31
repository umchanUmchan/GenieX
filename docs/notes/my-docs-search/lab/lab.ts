import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { readFileSync } from "node:fs";
export function lab(dir = "<work>/w/lab/search", engine = "<work>/w/lab/engine") {
  const p = spawn("<work>/w/lab/target/release/lab", [dir, engine, "<work>/GenieX/src-tauri/target/debug/geniex-studio"], { stdio: ["pipe", "pipe", "inherit"] });
  const wait: ((v: any) => void)[] = [];
  createInterface({ input: p.stdout }).on("line", (l) => wait.shift()!(JSON.parse(l)));
  const call = (m: object) => new Promise<any>((r) => { wait.push(r); p.stdin.write(JSON.stringify(m) + "\n"); });
  const ready = async () => { for (;;) { const s = (await call({ do: "status" })).r; if (!s.reading && ["ready", "noModel", "noEngine"].includes(s.meaning) && s.folders.length) return s; await new Promise((r) => setTimeout(r, 200)); } };
  return { call, ready, end: () => p.stdin.end() };
}
const T = "docs/notes/";
export interface Q { kind: string; doc: string; q: string; ev: string }
export function questions(): Q[] {
  const a = readFileSync(T + "my-docs-search/test/queries.txt", "utf8").trim().split("\n").map((l) => { const [kind, doc, q, ...ev] = l.split("|"); return { kind, doc, q, ev: ev.join("|") }; });
  const b = JSON.parse(readFileSync(T + "doc-attach/test/data.json", "utf8")).qa.filter((x: any) => x.ev).map((x: any) => ({ kind: "old", doc: x.doc, q: x.q, ev: x.ev }));
  return [...a, ...b];
}
export const isRight = (q: Q, h: any) => {
  if (!h.file || h.file.name.replace(/\.\w+$/, "") !== q.doc) return false;
  const t = [h.head, h.text, ...(h.rows ?? []).map((r: string[]) => r.join(" | "))].join(" ");
  return q.ev.includes("|") ? new RegExp(q.ev).test(t) : t.includes(q.ev);
};
