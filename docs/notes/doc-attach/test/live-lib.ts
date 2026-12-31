import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { attachDocument, documentRequest, documentHistory, answerSources, citations, quoteFor } from "<work>/GenieX/src/lib/document";
const S = "docs/notes/doc-attach/"; const [ext, name, only, ctx = "4096"] = process.argv.slice(2);
export const load = (f: string) => attachDocument(f.split("/").pop()!, JSON.parse(execFileSync("<work>/GenieX/src-tauri/target/debug/geniex-studio", ["--read-document"], { input: Buffer.concat([Buffer.alloc(4), fs.readFileSync(f)]), maxBuffer: 1e9 }).toString()).Ok);
export async function ask(d: any, q: string, turns: any[] = []) {
  const r = documentRequest(d, q, turns, +ctx); const t = performance.now();
  const res = await fetch("http://127.0.0.1:8099/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messages: [...documentHistory(r, turns, false, +ctx), { role: "user", content: r.prompt }], temperature: r.task === "write" ? 0.6 : 0, seed: 1, max_tokens: 700, reasoning_format: "deepseek", chat_template_kwargs: { enable_thinking: false } }) });
  const j: any = await res.json(); if (!res.ok) throw new Error(JSON.stringify(j));
  const raw = j.choices[0].message.content.trim(); const a = quoteFor(r, raw) ?? raw; return { a, raw, r, s: answerSources(r, a), ms: Math.round(performance.now() - t), read: j.timings.prompt_n, cached: j.timings.cache_n, made: j.timings.predicted_n };
}
