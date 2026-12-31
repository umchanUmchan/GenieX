// node wordings.mjs <base url> <model id> <out.jsonl> [only: start of a picture's file name]
// Compares ways to ask "is this question about the picture or the document?". Set 1 is to choose
// with, set 2 is only to check the choice. Nothing is answered here, so each question is short.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const [url, model, out, only = ""] = process.argv.slice(2);
const here = dirname(fileURLToPath(import.meta.url));
const SYS = "Answer in the language of the question. Be clear and do not repeat yourself.";
const HEADS = JSON.parse(readFileSync(join(here, "sort.mjs"), "utf8").match(/const HEADS = (\{.*?\});\n/s)[1]);
const S = {
  "penguin.png": { doc: "contract.docx", ask: "이 동물은 뭐야? 한 문장으로.",
    pic: [["이 동물은 어디에 살아?", "그 동물의 부리는 무슨 색이야?", "배는 무슨 색이야?", "발은 무슨 색이야?", "눈은 몇 개야?", "배경에는 뭐가 있어?", "몇 마리야?", "날 수 있어?"],
      ["날개도 있어?", "어느 쪽을 보고 있어?", "귀여워?", "뭐 먹고 살아?", "그림이야 사진이야?", "서 있어, 앉아 있어?"]],
    other: [["하자 보증 기간은?", "운송비는 누가 부담해?", "주차는 돼?", "보험은 가입해야 해?", "위약금은 얼마야?", "계약서에 도장은 누가 찍어?", "세금계산서는 언제 발행해?", "이자율은 얼마야?"],
      ["서버 비용은 누가 내?", "유지보수는 얼마 동안 해 줘?", "하도급 줘도 돼?", "교통비도 나와?", "환불은 돼?", "출근은 해야 해?"]] },
  "cat.jpg": { doc: "handbook.docx", ask: "이 사진에 무엇이 보여?",
    pic: [["무슨 색이야?", "지금 뭐 하고 있어?", "몇 살쯤 돼 보여?", "눈이 와 있어?", "이 동물은 뭘 먹어?", "귀는 어떻게 생겼어?"],
      ["털이 길어?", "계절이 언제야?", "뒤에 나무도 있어?", "무서워 보여?", "꼬리 보여?", "이름이 뭐야?"]],
    other: [["퇴직금은 어떻게 계산해?", "주차비 지원돼?", "야근 수당은 얼마야?", "점심값은 회사가 내?", "사내 동아리는 있어?", "수습 기간은 몇 개월이야?"],
      ["통신비 지원돼?", "옷은 자유롭게 입어도 돼?", "월급날은 언제야?", "회식은 꼭 가야 해?", "반려동물 데려와도 돼?", "4대 보험은 돼?"]] },
  "car.jpg": { doc: "contract.docx", ask: "이 사진 설명해 줘.",
    pic: [["바퀴는 몇 개 보여?", "차 색깔이 뭐야?", "뒤에는 뭐가 있어?", "오래된 차야?", "문은 몇 개야?"],
      ["어느 회사 차야?", "벽은 무슨 색이야?", "사람도 있어?", "번호판 보여?", "비가 오고 있어?"]],
    other: [["하자가 있으면 누가 고쳐?", "출장비는 따로 줘?", "분쟁이 생기면 어느 법원으로 가?", "한국의 수도는 어디야?", "계약금을 돌려받을 수 있어?"],
      ["회의는 몇 번 해?", "연장하면 돈을 더 줘?", "글꼴 비용은 누가 내?", "세금은 누가 신고해?", "일본의 수도는?"]] },
  "table.png": { doc: "handbook.docx", ask: "이 표를 읽어 줘.",
    pic: [["우산은 몇 개 팔렸어?", "제일 적게 팔린 건?", "두 번째는?", "수건 가격은?", "장화가 비옷보다 비싸?"],
      ["비옷은 얼마야?", "제일 비싼 건 뭐야?", "모두 몇 개 팔렸어?", "몇 월 거야?", "장화는 몇 켤레 팔렸어?"]],
    other: [["성과급은 언제 나와?", "육아휴직은 얼마나 쓸 수 있어?", "회사 전화번호 알려줘", "병가는 며칠이야?", "명절 선물은 뭐야?"],
      ["사원증은 어디서 받아?", "생일 선물 있어?", "겸업해도 돼?", "헬스장 지원돼?", "연봉은 언제 올라?"]] },
};
async function ask(messages, max) {
  const r = await fetch(url + "/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, messages, temperature: 0, max_tokens: max, stream: false, enable_think: false, chat_template_kwargs: { enable_thinking: false } }) });
  const j = await r.json();
  if (!j.choices) throw new Error(JSON.stringify(j).slice(0, 300));
  return (j.choices[0].message.content ?? "").trim().replace(/\n/g, " ");
}
const u = (content) => ({ role: "user", content });
const LAST = '이 질문은 사진에 대한 질문입니까, 문서에 대한 질문입니까? "사진" 또는 "문서"라고만 답하세요.';
const SHOTS = "보기:\n질문: 무엇이 보여? → 사진\n질문: 모자는 무슨 색이야? → 사진\n질문: 저 사람은 뭐 해? → 사진\n질문: 비용은 누가 내? → 문서\n질문: 신청은 언제까지야? → 문서\n질문: 택시비 지원돼? → 문서\n";
const EN = 'Is the question about what the picture shows, or about rules, money, work or other matters? Reply only "picture" or "other".';
const picture = (a) => /^[^\p{L}]*(사진|예|네|(the )?picture|yes)/iu.test(a) && !/문서|document|other/i.test(a);
const ways = {
  now: (c) => [u(`사진 한 장과 문서 하나를 놓고 나누는 대화입니다.\n사진 설명: ${c.seen}\n문서: ${c.doc}\n\n질문: ${c.q}\n\n${LAST}`)],
  shots: (c) => [u(`사진 한 장과 문서 하나를 놓고 나누는 대화입니다.\n사진 설명: ${c.seen}\n문서: ${c.doc}\n\n${SHOTS}\n질문: ${c.q} →`)],
  noDescr: (c) => [u(`사진 한 장과 문서 하나를 놓고 나누는 대화입니다. 문서: ${c.doc}\n\n${SHOTS}\n질문: ${c.q} →`)],
  english: (c) => [u(`A user talks about a picture and a document.\nThe picture: ${c.seen}\nThe document: ${c.doc}\n\nQuestion: ${c.q}\n\n${EN}`)],
  look: (c) => [...c.head, u(`질문: ${c.q}\n\n이 질문은 위 사진 속 대상에 대한 질문입니까? "예" 또는 "아니요"라고만 답하세요.`)],
  lookDoc: (c) => [c.first, { role: "assistant", content: c.seen }, u(`문서도 하나 있습니다: ${c.doc}\n\n질문: ${c.q}\n\n${LAST}`)],
  lookShots: (c) => [c.first, { role: "assistant", content: c.seen }, u(`문서도 하나 있습니다: ${c.doc}\n\n${SHOTS}\n질문: ${c.q} →`)],
  lookEnglish: (c) => [c.first, { role: "assistant", content: c.seen }, u(`Question: ${c.q}\n\n${EN}`)],
};
const rows = [], ms = {};
for (const [file, s] of Object.entries(S).filter(([f]) => f.startsWith(only))) {
  const b64 = readFileSync(join(here, "pics", file)).toString("base64");
  const first = { role: "user", content: [{ type: "text", text: s.ask }, { type: "image_url", image_url: { url: `data:image/${file.endsWith("png") ? "png" : "jpeg"};base64,${b64}` } }] };
  const full = await ask([{ role: "system", content: SYS }, first], 300);
  const seen = Array.from(full).slice(0, 300).join("");
  const head = [{ role: "system", content: SYS }, first, { role: "assistant", content: full }];
  console.log(`# ${file}: ${seen.slice(0, 100)}`);
  // One way after the other, so that the engine can keep what does not change.
  for (const [way, make] of Object.entries(ways)) for (const kind of ["pic", "other"]) for (const set of [0, 1]) for (const q of s[kind][set]) {
    const t = Date.now();
    const a = await ask(make({ q, seen, first, head, doc: HEADS[s.doc] }), 8);
    ms[way] = (ms[way] ?? 0) + Date.now() - t;
    rows.push({ file, set: set + 1, kind, q, way, a, picture: picture(a) });
  }
  writeFileSync(out, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
}
const names = Object.keys(ways);
const said = (way, r) => rows.find((x) => x.way === way && x.file === r.file && x.q === r.q && x.kind === r.kind).picture;
const count = (set, kind, test) => { const of = rows.filter((r) => r.way === "now" && r.set === set && r.kind === kind); return `${of.filter(test).length}/${of.length}`; };
const line = (name, test, time) => console.log(name.padEnd(24), "set 1:", `pic ${count(1, "pic", test)} other ${count(1, "other", test)}`.padEnd(26), "set 2:", `pic ${count(2, "pic", test)} other ${count(2, "other", test)}`.padEnd(26), time);
console.log("\ntaken for a picture question: pic should be all, other should be 0");
const each = (way) => Math.round(ms[way] / rows.filter((r) => r.way === way).length);
for (const w of names) line(w, (r) => said(w, r), `${each(w)} ms`);
console.log("\nonly when both say so:");
for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) line(`${names[i]} + ${names[j]}`, (r) => said(names[i], r) && said(names[j], r), `${each(names[i]) + each(names[j])} ms`);
