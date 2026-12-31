// node exp.mjs <name> <port> <variant> <temp> <seeds> <tries> [docs,...] [file: data|short|all] [regex on question]
import fs from "node:fs";
import { answerSources, documentHistory, documentRequest, quoteFor } from "<work>/GenieX/src/lib/document";
const T = "docs/notes/doc-attach/test/";
const [name, port, variant, temp, seeds = "1", tries = "1", only = "", set = "all", match = ""] = process.argv.slice(2);
const sets = ["data.json", "data-short.json"].map((f) => JSON.parse(fs.readFileSync(T + f, "utf8")));
const pages = sets[0].passages;
const docs: any = Object.fromEntries(Object.keys(pages).map((k) => [k, { name: k, title: pages[k][0].title, pages: 1, chars: pages[k].reduce((n: number, p: any) => n + p.text.length, 0), hiddenChars: 0, incomplete: false, unreadPages: [], passages: pages[k].map((p: any) => ({ head: p.head, text: p.text, page: null })) }]));
const V = JSON.parse(fs.readFileSync("/tmp/ag/x/variants.json", "utf8"))[variant] ?? {};
const out: any[] = [];
for (let seed = 1; seed <= +seeds; seed++) for (const q of (set === "data" ? [sets[0]] : set === "short" ? [sets[1]] : sets).flatMap((s: any) => s.qa)) {
  if (only && !only.split(",").includes(q.doc)) continue;
  if (match && !new RegExp(match).test(q.q)) continue;
  const r = documentRequest(docs[q.doc], q.q, [], 4096, +tries); const t = performance.now();
  let prompt = r.prompt;
  if (V.rules) { const at = prompt.indexOf("위 문단에"); prompt = prompt.slice(0, at) + V.rules; }
  if (V.add) prompt += V.add;
  const body: any = { messages: [...documentHistory(r, [], false, 4096), { role: "user", content: prompt }], temperature: +temp, max_tokens: 900, reasoning_format: "deepseek", chat_template_kwargs: { enable_thinking: !!V.think } };
  if (+temp) body.seed = seed * 17;
  if (V.think) body.thinking_budget_tokens = V.think;
  const res = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j: any = await res.json(); if (!res.ok) throw new Error(JSON.stringify(j));
  const m = j.choices[0].message; const raw = m.content.trim();
  const said = V.answer ? (raw.match(new RegExp(V.answer))?.[1] ?? raw).trim() : raw;
  const a = quoteFor(r, said) ?? said; const s = answerSources(r, a);
  const good = q.answer?.length ? q.answer.every((p: string) => new RegExp(p).test(a)) : s.basis === "missing";
  out.push({ temperature: +temp, seed, doc: q.doc, q: q.q, good, a, raw, thought: m.reasoning_content, ms: Math.round(performance.now() - t), made: j.usage?.completion_tokens, answerable: !!q.answer?.length });
  fs.writeFileSync(`/tmp/ev/again-${name}.json`, JSON.stringify(out, null, 1));
}
const c = (f: any) => out.filter(f); const ms = out.map((o) => o.ms).sort((a, b) => a - b); const made = out.map((o) => o.made).sort((a, b) => a - b);
console.log(`${name}: right ${c((o: any) => o.answerable && o.good).length}/${c((o: any) => o.answerable).length}, said missing ${c((o: any) => !o.answerable && o.good).length}/${c((o: any) => !o.answerable).length}, median ${ms[ms.length >> 1]} ms, tokens ${made[made.length >> 1]} most ${made.at(-1)}`);
for (const o of out) if (!o.good) console.log("X", o.answerable ? "" : "(없음)", o.doc, o.q, "=>", o.a.replace(/\s+/g, " ").slice(0, 110));
