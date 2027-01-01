// node wordings2.mjs <base url> <model id> <out.jsonl> [only: start of a picture's file name]
// Compares ways to ask "is this question about the picture or the document?". Sets 1 and 2 are to
// choose with, set 3 is only to check the choice. Nothing is answered here, so each question is short.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const [url, model, out, only = ""] = process.argv.slice(2);
const here = dirname(fileURLToPath(import.meta.url));
const SYS = "Answer in the language of the question. Be clear and do not repeat yourself.";
const HEADS = JSON.parse(readFileSync(join(here, "sort.mjs"), "utf8").match(/const HEADS = (\{.*?\});\n/s)[1]);
const NEW = {"penguin.png": {"pic": ["털은 무슨 색이야?", "다리는 짧아?", "혼자 있어?", "수영 잘해?", "뒤에 뭐 보여?", "입을 벌리고 있어?"], "other": ["비밀 유지는 언제까지야?", "견적서는 누가 써?", "계약을 취소하면 어떻게 돼?", "파일은 어떤 형식으로 줘?", "야간 작업비는 있어?", "보증금이 있어?"]}, "cat.jpg": {"pic": ["이거 고양이야?", "몸집이 커?", "발은 눈에 묻혔어?", "어디를 보고 있어?", "낮이야 밤이야?"], "other": ["지각하면 어떻게 돼?", "휴가비 나와?", "점심시간은 몇 시야?", "명함은 어디서 만들어?", "주말에도 일해?"]}, "car.jpg": {"pic": ["창문은 열려 있어?", "차가 작은 편이야?", "벽에 뭐가 있어?", "바닥은 어때?", "새 차야?"], "other": ["대금은 카드로 내도 돼?", "수정은 몇 번까지 돼?", "디자이너가 바뀌면 어떡해?", "프랑스의 수도는?", "계약서 원본은 누가 보관해?"]}, "table.png": {"pic": ["우산이랑 장화 중에 뭐가 더 팔렸어?", "가격이 제일 싼 건?", "물건이 몇 가지야?", "장화 가격은?", "세 번째 줄은 뭐야?"], "other": ["우산 빌릴 수 있어?", "재직증명서는 어디서 떼?", "경조금은 얼마야?", "정년은 몇 살이야?", "사내 대출 돼?"]}};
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
const MORE = `Is the question about what the picture shows, or about rules, money, work or other matters? Questions like "무슨 색이야?", "몇 개야?", "뭐가 보여?" are about the picture. Questions like "비용은 누가 내?", "언제까지야?" are about other matters. Reply only "picture" or "other".`;
const told = (c) => `First the user asked about the picture: ${c.ask}\nThe answer was: ${c.seen}`;
const ways = {
  english: (c) => [u(`A user talks about a picture and a document.\nThe picture: ${c.seen}\nThe document: ${c.doc}\n\nQuestion: ${c.q}\n\n${EN}`)],
  told: (c) => [u(`A user talks about a picture and a document.\n${told(c)}\nThe document: ${c.doc}\n\nQuestion: ${c.q}\n\n${EN}`)],
  told2: (c) => [u(`A user talks about a picture and a document.\n${told(c)}\nThe document: ${c.doc}\n\nQuestion: ${c.q}\n\n${MORE}`)],
  noDoc2: (c) => [u(`A user talks about a picture.\n${told(c)}\n\nNext question: ${c.q}\n\n${MORE}`)],
  look: (c) => [...c.head, u(`질문: ${c.q}\n\n이 질문은 위 사진 속 대상에 대한 질문입니까? "예" 또는 "아니요"라고만 답하세요.`)],
  look2: (c) => [c.first, { role: "assistant", content: c.seen }, u(`Question: ${c.q}\n\n${MORE}`)],
  look2doc: (c) => [c.first, { role: "assistant", content: c.seen }, u(`There is also a document: ${c.doc}\n\nQuestion: ${c.q}\n\n${MORE}`)],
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
  for (const [way, make] of Object.entries(ways)) for (const kind of ["pic", "other"]) for (const set of [0, 1, 2]) for (const q of [...s[kind], NEW[file][kind]][set]) {
    const t = Date.now();
    const a = await ask(make({ q, ask: s.ask, seen, first, head, doc: HEADS[s.doc] }), 8);
    ms[way] = (ms[way] ?? 0) + Date.now() - t;
    rows.push({ file, set: set + 1, kind, q, way, a, picture: picture(a) });
  }
  writeFileSync(out, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
}
const names = Object.keys(ways);
const said = (way, r) => rows.find((x) => x.way === way && x.file === r.file && x.q === r.q && x.kind === r.kind).picture;
const count = (set, kind, test) => { const of = rows.filter((r) => r.way === "english" && r.set === set && r.kind === kind); return `${of.filter(test).length}/${of.length}`; };
const line = (name, test, time) => console.log(name.padEnd(22), [1, 2, 3].map((n) => `set ${n}: pic ${count(n, "pic", test)} other ${count(n, "other", test)}`.padEnd(32)).join(" "), time);
console.log("\ntaken for a picture question: pic should be all, other should be 0");
const each = (way) => Math.round(ms[way] / rows.filter((r) => r.way === way).length);
for (const w of names) line(w, (r) => said(w, r), `${each(w)} ms`);
console.log("\nonly when both say so:");
for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) line(`${names[i]} + ${names[j]}`, (r) => said(names[i], r) && said(names[j], r), `${each(names[i]) + each(names[j])} ms`);
console.log("\nwhen either says so:");
for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) line(`${names[i]} | ${names[j]}`, (r) => said(names[i], r) || said(names[j], r), `${each(names[i]) + each(names[j])} ms`);
