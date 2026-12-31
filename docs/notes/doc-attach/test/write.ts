import { ask, load } from "./live-lib";
import { chatText } from "<work>/GenieX/src/lib/chatText";
const P = "docs/notes/doc-attach/samples/"; const b = chatText("beginner", "ko").documentCards.write.prompt;
for (const [f, q] of [["contract", b], ["report", b], ["contract", "이 문서 내용으로 답장 메일을 써 줘"], ["report", "이 문서 내용으로 답장 메일을 써 줘"], ["handbook", b], ["contract", "납품일을 일주일 미뤄 달라는 메일 써 줘"], ["english", chatText("beginner", "en").documentCards.write.prompt]]) {
  const x = await ask(load(`${P}${f}.docx`), q); console.log(`\n## ${f} | ${q} (${x.ms} ms, ${x.made} tokens)\n${x.a}\nunfound=${x.s.unfound ?? ""}`);
}
