// 사용법: npx vite-node again.ts <이름> <포트> <온도 목록> [틀린 것만 볼 이전 결과] [씨앗 수] [think|-] [다시 묻는 횟수] [문서 하나만]
// "다시 답하기"가 문서 질문에서 얼마나 도움이 되는지: 같은 질문을 온도별로 다시 묻고 채점한다.
import fs from "node:fs";
import { answerSources, documentHistory, documentRequest, quoteFor } from "<work>/GenieX/src/lib/document";
const T = "docs/notes/doc-attach/test/";
const [name, port, temps, onlyWrong, seeds = "1", think = "", tries = "0", only = ""] = process.argv.slice(2);
const sets = ["data.json", "data-short.json"].map((f) => JSON.parse(fs.readFileSync(T + f, "utf8")));
const pages = sets[0].passages;
const doc = (k: string): any => ({ name: k, title: pages[k][0].title, pages: 1, chars: pages[k].reduce((n: number, p: any) => n + p.text.length, 0), hiddenChars: 0, incomplete: false, unreadPages: [], passages: pages[k].map((p: any) => ({ head: p.head, text: p.text, page: null })) });
const docs = Object.fromEntries(Object.keys(pages).map((k) => [k, doc(k)]));
const wrong = onlyWrong && onlyWrong !== "all" ? new Set(JSON.parse(fs.readFileSync(`/tmp/ev/again-${onlyWrong}.json`, "utf8")).filter((o: any) => !o.good).map((o: any) => o.doc + o.q)) : null;
const out: any[] = [];
for (const temperature of temps.split(",").map(Number)) for (let seed = 1; seed <= +seeds; seed++) {
  let ok = 0, n = 0, none = 0, un = 0;
  for (const q of sets.flatMap((s) => s.qa)) {
    if (only && q.doc !== only) continue;
    if (wrong && !wrong.has(q.doc + q.q)) continue;
    const r = documentRequest(docs[q.doc], q.q, [], 4096, +tries); const t = performance.now();
    const res = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messages: [...documentHistory(r, [], false, 4096), { role: "user", content: r.prompt }], temperature, seed: seed * 17, max_tokens: think === "think" ? 2500 : 500, reasoning_format: "deepseek", chat_template_kwargs: { enable_thinking: think === "think" } }) });
    const j: any = await res.json(); if (!res.ok) throw new Error(JSON.stringify(j));
    const raw = j.choices[0].message.content.trim(); const a = quoteFor(r, raw) ?? raw; const s = answerSources(r, a);
    const good = q.answer?.length ? q.answer.every((p: string) => new RegExp(p).test(a)) : s.basis === "missing";
    if (q.answer?.length) { n++; ok += +good; } else { un++; none += +good; }
    out.push({ temperature, seed, doc: q.doc, q: q.q, good, a, ms: Math.round(performance.now() - t), made: j.usage?.completion_tokens, answerable: !!q.answer?.length });
  }
  const ms = out.map((o) => o.ms).sort((a, b) => a - b);
  console.log(`${name} t=${temperature} seed=${seed}: right ${ok}/${n}, said missing ${none}/${un}, median ${ms[ms.length >> 1]} ms`);
  fs.writeFileSync(`/tmp/ev/again-${name}.json`, JSON.stringify(out, null, 1));
}
