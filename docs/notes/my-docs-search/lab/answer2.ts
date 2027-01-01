import { writeFileSync, readFileSync } from "node:fs";
import { lab, questions, isRight } from "./lab";
import { libraryQuery, libraryRequest, librarySources } from "<work>/GenieX/src/lib/library";
import { documentHistory } from "<work>/GenieX/src/lib/document";
const [out, which] = process.argv.slice(2);
const DEV = ['대금은 며칠','하자 보증 기간','책상 살 돈','노트북을 잃어버리면 몇 시간','카페 와이파이','집세 낸 것도','주차비는 한 달','제일 빨리 끝나는','강아지','세탁기 E4','주차장은 한 달','구내식당','신입 사원 연봉','자동차 보험 사고','전세 대출','작년 4분기','형제가 결혼','호주 출장','낮잠을 60분','야간 촬영','나무가 밤에는','납기를 못','고양이','손해배상'];
const none = readFileSync("docs/notes/my-docs-search/test/none.txt", "utf8").trim().split("\n").map((q) => ({ kind: "none", doc: "", q, ev: "\u0000" }));
const all = [...questions(), ...none]; const dev = (q: string) => DEV.some((d) => q.startsWith(d));
const qs = which === "dev" ? all.filter((x) => dev(x.q)) : all.filter((x) => !dev(x.q)).filter((_, i) => i % 4 === Number(which));
const l = lab(); await l.call({ do: "add", path: "<work>/w/lab/docs" }); await l.ready(); const rows: any[] = [];
for (const q of qs) {
  const found = (await l.call({ do: "search", ...libraryQuery(q.q, []) })).r;
  const req = libraryRequest(found, q.q, 4096); if (process.env.NONAME) req.prompt = req.prompt.replace(/\n- 답은 그 내용이 있는 문서 이름으로[^\n]*/, '').replace(/\n- Begin with the name of[^\n]*/, ''); const t = Date.now();
  const messages = [...documentHistory(req, [], false, 4096), { role: "user", content: req.prompt }];
  const r = await (await fetch("http://127.0.0.1:8099/v1/chat/completions", { method: "POST", body: JSON.stringify({ messages, temperature: 0, max_tokens: 300, chat_template_kwargs: { enable_thinking: false } }) })).json();
  const a = r.choices[0].message.content.trim(); const s = librarySources(req, a);
  rows.push({ ...q, a, had: req.hits.some((h) => isRight(q, h)), basis: s.basis, src: s.passages.map((p) => p.file!.name + "›" + p.head), right: s.passages.some((p) => isRight(q, p)), others: s.library!.others.map((p) => p.file!.name), rightOther: s.library!.others.some((p) => isRight(q, p)), top: found.hits.map((h: any) => [h.file.name, +(h.closeness ?? 0).toFixed(3)]), unfound: s.unfound, s: (Date.now() - t) / 1000 });
  writeFileSync(out, rows.map((x) => JSON.stringify(x)).join("\n"));
}
for (const x of rows) console.log(`${x.kind}|${x.doc}|${x.q}\n   -> ${x.a.replace(/\n/g, " / ")}\n   had=${x.had} ${x.basis} right=${x.right} ${x.src.join(", ")} others=${x.others.join(", ")} ${x.unfound ?? ""} ${x.s}s ev=${x.ev}`);
l.end();
