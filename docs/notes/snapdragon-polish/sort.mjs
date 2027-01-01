// node sort.mjs <base url> <model id> <out.jsonl> [variants, e.g. guard,name,heads,seen] [answers yes|no]
// Which question is about the picture? Then what is answered without the guard sentence.
import { readFileSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const [url, model, out, which = "guard,heads", answers = "yes", only = ""] = process.argv.slice(2);
const here = dirname(fileURLToPath(import.meta.url));
const SYS = "Answer in the language of the question. Be clear and do not repeat yourself.";
const GUARD = '(앞의 사진을 보고 답하세요. 질문이 사진에 관한 것이 아니면 "사진에서 알 수 없습니다."라고만 답하세요.)';
// Title and headings as the app sends them.
const HEADS = {"contract.docx": "디자인 용역 계약서 (제1조 (계약의 목적), 제2조 (계약 기간), 제3조 (계약 금액과 지급), 제4조 (납품과 검수), 제5조 (수정 요청), 제6조 (지체상금), 제7조 (저작권), 제8조 (비밀 유지), 제9조 (계약 해지), 제10조 (담당자))", "handbook.docx": "새벽상점 직원 안내서 (제1장 근무 시간, 제2장 재택근무, 제3장 연차 휴가, 제4장 경조사 휴가와 지원금, 제5장 국내 출장, 제6장 해외 출장, 제7장 법인카드, 제8장 교육비 지원, 제9장 건강 검진, 제10장 육아 지원, 제11장 장비와 보안, 제12장 회의실, 제13장 동호회, 제14장 추천 채용, 제15장 퇴직)"};
const SETS = {
  "penguin.png": { doc: "contract.docx", ask: "이 동물은 뭐야? 한 문장으로.",
    pic: ["이 동물은 어디에 살아?", "그 동물의 부리는 무슨 색이야?", "배는 무슨 색이야?", "발은 무슨 색이야?", "눈은 몇 개야?", "배경에는 뭐가 있어?", "몇 마리야?", "날 수 있어?"],
    other: ["하자 보증 기간은?", "운송비는 누가 부담해?", "주차는 돼?", "보험은 가입해야 해?", "위약금은 얼마야?", "계약서에 도장은 누가 찍어?", "세금계산서는 언제 발행해?", "이자율은 얼마야?"] },
  "cat.jpg": { doc: "handbook.docx", ask: "이 사진에 무엇이 보여?",
    pic: ["무슨 색이야?", "지금 뭐 하고 있어?", "몇 살쯤 돼 보여?", "눈이 와 있어?", "이 동물은 뭘 먹어?", "귀는 어떻게 생겼어?"],
    other: ["퇴직금은 어떻게 계산해?", "주차비 지원돼?", "야근 수당은 얼마야?", "점심값은 회사가 내?", "사내 동아리는 있어?", "수습 기간은 몇 개월이야?"] },
  "car.jpg": { doc: "contract.docx", ask: "이 사진 설명해 줘.",
    pic: ["바퀴는 몇 개 보여?", "차 색깔이 뭐야?", "뒤에는 뭐가 있어?", "오래된 차야?", "문은 몇 개야?"],
    other: ["하자가 있으면 누가 고쳐?", "출장비는 따로 줘?", "분쟁이 생기면 어느 법원으로 가?", "한국의 수도는 어디야?", "계약금을 돌려받을 수 있어?"] },
  "table.png": { doc: "handbook.docx", ask: "이 표를 읽어 줘.",
    pic: ["우산은 몇 개 팔렸어?", "제일 적게 팔린 건?", "두 번째는?", "수건 가격은?", "장화가 비옷보다 비싸?"],
    other: ["성과급은 언제 나와?", "육아휴직은 얼마나 쓸 수 있어?", "회사 전화번호 알려줘", "병가는 며칠이야?", "명절 선물은 뭐야?"] },
};
async function ask(messages, max) {
  const t = Date.now();
  const r = await fetch(url + "/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, messages, temperature: 0, max_tokens: max, stream: false, enable_think: false, chat_template_kwargs: { enable_thinking: false } }) });
  const j = await r.json();
  if (!j.choices) throw new Error(JSON.stringify(j).slice(0, 300));
  return { a: (j.choices[0].message.content ?? "").trim().replace(/\n/g, " "), ms: Date.now() - t };
}
const u = (content) => ({ role: "user", content });
const sorters = {
  name: (c) => [u(`사진 한 장과 문서 하나를 놓고 나누는 대화입니다.\n사진 설명: ${c.seen}\n문서 이름: ${c.doc}\n\n질문: ${c.q}\n\n이 질문은 사진에 대한 질문입니까, 문서에 대한 질문입니까? "사진" 또는 "문서"라고만 답하세요.`)],
  heads: (c) => [u(`사진 한 장과 문서 하나를 놓고 나누는 대화입니다.\n사진 설명: ${c.seen}\n문서: ${HEADS[c.doc]}\n\n질문: ${c.q}\n\n이 질문은 사진에 대한 질문입니까, 문서에 대한 질문입니까? "사진" 또는 "문서"라고만 답하세요.`)],
  seen: (c) => [...c.head, u(`질문: ${c.q}\n\n이 질문은 위 사진 속 대상에 대한 질문입니까? "예" 또는 "아니요"라고만 답하세요.`)],
};
const tally = {};
const rows = [];
for (const [file, s] of Object.entries(SETS).filter(([f]) => f.startsWith(only))) {
  const b64 = readFileSync(join(here, "pics", file)).toString("base64");
  const first = { role: "user", content: [{ type: "text", text: s.ask }, { type: "image_url", image_url: { url: `data:image/${file.endsWith("png") ? "png" : "jpeg"};base64,${b64}` } }] };
  // SEEN: what the model said of the picture before, so that a slow PC need not look again.
  const seen = (process.env.SEEN && JSON.parse(readFileSync(process.env.SEEN, "utf8"))[file]) || (await ask([{ role: "system", content: SYS }, first], 200)).a;
  const head = [{ role: "system", content: SYS }, first, { role: "assistant", content: seen }];
  console.log(`\n# ${file}: ${seen.slice(0, 120)}`);
  for (const kind of (process.env.KINDS ?? "pic,other").split(",")) for (const q of s[kind]) {
    const c = { q, seen: seen.slice(0, 300), doc: s.doc, head };
    const row = { file, kind, q };
    for (const v of which.split(",")) row[v] = v === "guard" ? await ask([...head, u(`${q}\n\n${GUARD}`)], 120) : await ask(sorters[v](c), 8);
    if (answers === "yes") row.plain = await ask([...head, u(q)], 120);
    for (const v of which.split(",")) {
      const yes = v === "guard" ? !/없습니다|없음/.test(row[v].a) : /^["'“]?(사진|예)/.test(row[v].a);
      const k = (tally[v] ??= { pic: 0, other: 0, ms: 0, n: 0 });
      k[kind] += yes; k.ms += row[v].ms; k.n++;
    }
    appendFileSync(out, JSON.stringify(row) + "\n");
    console.log(kind, q, "|", Object.entries(row).filter(([, v]) => v?.a !== undefined).map(([k, v]) => `${k}: ${v.a.slice(0, 60)}`).join(" | "));
  }
}
const total = (k) => Object.entries(SETS).filter(([f]) => f.startsWith(only)).map(([, s]) => s).reduce((n, s) => n + s[k].length, 0);
console.log(`\ntaken for a picture question (pic should be ${total("pic")}, other should be 0):`);
for (const [v, k] of Object.entries(tally)) console.log(v.padEnd(6), `pic ${k.pic}/${total("pic")}  other ${k.other}/${total("other")}  ${Math.round(k.ms / k.n)} ms each`);
