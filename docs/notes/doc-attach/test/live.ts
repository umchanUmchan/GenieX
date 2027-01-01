import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { attachDocument, documentRequest, documentHistory, answerSources, citations, quoteFor } from "<work>/GenieX/src/lib/document";
const S = "docs/notes/doc-attach/"; const [ext, name, only, ctx = "4096", set = "data.json"] = process.argv.slice(2);
const load = (f: string) => attachDocument(f.split("/").pop()!, JSON.parse(execFileSync("<work>/GenieX/src-tauri/target/debug/geniex-studio", ["--read-document"], { input: Buffer.concat([Buffer.alloc(4), fs.readFileSync(f)]), maxBuffer: 1e9 }).toString()).Ok);
export async function ask(d: any, q: string, turns: any[] = []) {
  const r = documentRequest(d, q, turns, +ctx); const t = performance.now();
  const res = await fetch("http://127.0.0.1:8099/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messages: [...documentHistory(r, turns, false, +ctx), { role: "user", content: r.prompt }], temperature: r.task === "write" ? 0.6 : 0, seed: 1, max_tokens: 700, reasoning_format: "deepseek", chat_template_kwargs: { enable_thinking: false } }) });
  const j: any = await res.json(); if (!res.ok) throw new Error(JSON.stringify(j));
  const raw = j.choices[0].message.content.trim(); const a = quoteFor(r, raw) ?? raw; return { a, raw, r, s: answerSources(r, a), ms: Math.round(performance.now() - t), read: j.timings.prompt_n, cached: j.timings.cache_n, made: j.timings.predicted_n };
}
const { qa } = JSON.parse(fs.readFileSync(S + "test/" + set, "utf8")); const docs: any = {}; const out: any[] = [];
let bare = 0, ok = 0, n = 0, none = 0, un = 0, cite = 0, srcOk = 0, swapped = 0; const sq = (s: string) => s.replace(/\s/g, "");
for (const q of qa.filter((q: any) => !only || only.split(",").includes(q.doc))) {
  const d = (docs[q.doc] ??= load(`${S}samples/${q.doc}.${ext}`)); const x = await ask(d, q.q);
  const good = q.answer?.length ? q.answer.every((p: string) => new RegExp(p).test(x.a)) : x.s.basis === "missing";
  if (q.answer?.length) { n++; ok += +good; if (good) { cite += +(x.s.basis === "cited"); srcOk += +x.s.passages.some((p: any) => sq(p.text + (p.rows ?? []).map((r: any) => r.join(" | ")).join("\n")).includes(sq(q.ev))); swapped += +x.s.passages.some((p: any) => p.n && d.passages[x.r.shown[p.n - 1]] && d.passages[x.r.shown[p.n - 1]].text !== p.text); } } else { un++; none += +good; }
  const only1 = !x.raw.replace(/\[[^\]]*\]|[\s.]/g, ""); bare += +only1;
  const named = x.s.passages.map((p: any) => p.head); const srcGood = !q.ev || x.s.passages.some((p: any) => sq(p.text + (p.rows ?? []).map((r: any) => r.join(" | ")).join("\n")).includes(sq(q.ev)));
  out.push({ named, srcGood, raw: x.raw, q: q.q, doc: q.doc, ev: q.ev, a: x.a, ms: x.ms, good, basis: x.s.basis, unfound: x.s.unfound });
  if (!good || only1 || !srcGood || x.s.unfound || x.s.basis === "similar") console.log(good ? "note" : "WRONG", q.doc, "|", q.q, "=>", x.a.replace(/\s+/g, " ").slice(0, 200), x.s.basis, srcGood ? "" : "BADSRC " + named.join(" / "), x.s.unfound ?? "");
}
const ms = out.map((o) => o.ms).sort((a, b) => a - b);
console.log(`${name} ${ext}: only numbers ${bare}, right ${ok}/${n}, said missing ${none}/${un}, cited ${cite}/${ok}, source right ${srcOk}/${ok}, swapped ${swapped}, median ${ms[ms.length >> 1]} ms`);
fs.writeFileSync(`/tmp/ev/live-${name}.json`, JSON.stringify(out, null, 1));
