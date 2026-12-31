// 사용법: node run.mjs <llama-server 주소> <결과 이름> <plain|strict|expand>
// 문서 문단을 고른 뒤 모델에게 묻고, 답과 걸린 시간을 out-<이름>.json에 남긴다.
import fs from "node:fs";
const [base, name, mode] = process.argv.slice(2);
const here = new URL(".", import.meta.url);
const { passages, qa } = JSON.parse(fs.readFileSync(new URL("data.json", here), "utf8"));

const tokens = (s) => { const d = (s.match(/\d/g) ?? []).length; return Math.ceil((Buffer.byteLength(s) - d) / 3) + d; };
const terms = (s) => [...s.toLowerCase().matchAll(/[가-힣]+|[a-z]+|\d[\d,.]*/g)].flatMap(([w]) => {
  if (!/^[가-힣]/.test(w)) return [w.replaceAll(",", "").replace(/\.+$/, "")];
  return w.length < 2 ? [w] : Array.from({ length: w.length - 1 }, (_, i) => w.slice(i, i + 2));
});
function rank(ps, query) {
  const docs = ps.map((p) => { const m = new Map(); for (const t of terms(`${p.title} ${p.head} ${p.text}`)) m.set(t, (m.get(t) ?? 0) + 1); return m; });
  const len = docs.map((m) => [...m.values()].reduce((a, b) => a + b, 0)), avg = len.reduce((a, b) => a + b, 0) / len.length;
  const words = new Set(terms(query)), n = docs.length;
  const score = docs.map((m, i) => { let s = 0; for (const w of words) { const f = m.get(w); if (!f) continue;
    const df = docs.filter((d) => d.has(w)).length; s += Math.log(1 + (n - df + 0.5) / (df + 0.5)) * f * 2.2 / (f + 1.2 * (0.25 + 0.75 * len[i] / avg)); } return s; });
  return ps.map((_, i) => i).sort((a, b) => score[b] - score[a]);
}
async function chat(messages, max_tokens) {
  const t = performance.now();
  const r = await fetch(`${base}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ messages, max_tokens, temperature: 0, seed: 1, reasoning_format: "deepseek", chat_template_kwargs: { enable_thinking: false } }) });
  const j = await r.json(); if (!r.ok) throw new Error(JSON.stringify(j));
  return { text: j.choices[0].message.content.trim(), ms: Math.round(performance.now() - t), usage: j.usage, timings: j.timings };
}
const RULES = {
  plain: "아래 문서 내용을 참고해서 질문에 한국어로 짧게 답하세요.",
  strict: "당신은 문서 도우미입니다. 아래 [번호] 문단에 적힌 내용만으로 질문에 한국어로 짧게 답하세요.\n" +
    "- 답 끝에 근거로 쓴 문단 번호를 [1]처럼 붙이세요.\n- 숫자, 날짜, 조건은 문단에 적힌 그대로 옮기세요.\n" +
    "- 문단에 답이 없으면 추측하지 말고 \"문서에 없습니다.\"라고만 답하세요.",
};
const file = new URL(`out-${name}.json`, here);
const out = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : []; // 이어서 실행
for (const item of qa) {
  if (out.some((o) => o.id === item.id)) continue;
  const ps = passages[item.doc]; let query = item.q, expand = null;
  if (mode === "expand") {
    const lang = item.doc === "english" ? "영어" : "한국어";
    expand = await chat([{ role: "user", content: `"${ps[0].title}" 문서에서 아래 질문의 답을 찾으려고 합니다. 문서에 쓰여 있을 만한 ${lang} 검색어를 6개만 쉼표로 이어서 쓰세요. 다른 말은 쓰지 마세요.\n질문: ${item.q}` }], 60);
    query += " " + expand.text;
  }
  const picked = []; let room = 900;
  for (const i of rank(ps, query).slice(0, 5)) { const c = tokens(ps[i].text) + 20; if (c > room) continue; room -= c; picked.push(i); }
  picked.sort((a, b) => a - b); // 문서 순서대로
  const body = picked.map((i, n) => `[${n + 1}] ${ps[i].head}\n${ps[i].text}`).join("\n\n");
  const a = await chat([{ role: "system", content: RULES[mode === "plain" ? "plain" : "strict"] },
    { role: "user", content: `문서: ${ps[0].title}\n\n${body}\n\n질문: ${item.q}` }], 200);
  const evidence = item.ev ? picked.findIndex((i) => ps[i].text.includes(item.ev)) + 1 : 0;
  out.push({ id: item.id, doc: item.doc, q: item.q, expect: item.answer, evidence, picked: picked.length, expand: expand && { text: expand.text, ms: expand.ms }, answer: a.text, ms: a.ms, prompt: a.usage?.prompt_tokens, made: a.usage?.completion_tokens, timings: a.timings });
  fs.writeFileSync(new URL(`out-${name}.json`, here), JSON.stringify(out, null, 1));
  console.log(`${out.length}/${qa.length} ${a.ms}ms ${item.q} => ${a.text.replace(/\s+/g, " ").slice(0, 100)}`);
}
