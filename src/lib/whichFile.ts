/**
 * "그 내용은 어느 파일에 있어?" after an answer: a question about the answer, not about the documents.
 * Searched for, its words find a file that has nothing to do with it, the model says its answer again,
 * and that file is shown as the source. The app knows where the answer is from, so it says so itself.
 */
import type { AnswerSources, ChatTurn } from "../types/studio";
import { asText, isAboutDocuments, withoutCitations, wording } from "./document";
import { lastAt, lastReply, questionOf } from "./replies";

const ASKS = new RegExp(
  [
    "(어느|어떤|무슨) ?(파일|문서|자료)",
    "(파일|문서|자료)(의|은|는|이|가)? ?(이름|제목|어디|뭐|무엇|뭔)|(파일|문서|자료)명",
    "출처|근거|원문",
    "어디(에|에서|서)? ?(나와|나온|나오|나왔|적혀|적힌|쓰여|써|찾|본 |봤|보고)",
    "(내용|답|답변)(은|는|이|가)? ?어디",
    "\\b(which|what) (file|document|doc)s?\\b",
    "\\bwhere\\b.*\\b(find|found|from|get|got|say|says|said|written|come|came|mentioned)\\b",
    "\\bsources?\\b|\\b(file|document) ?name\\b|\\bname of the (file|document)\\b",
  ].join("|"),
  "i",
);
/** "어떤 문서가 있어?" asks what there is. */
const ASKS_FOR_LIST = /(파일|문서|자료)들?(이|가|은|는)? ?(더 |또 )?있/;

const END = "(이?야|이?예요|이?에요|인가요?|인지|이?지요?|이?죠|이?니|이?냐|입니까|였어요?|였지|였죠|요)?";
const PARTICLE = "(은|는|이|가|을|를|의|에|에서|에선|서|도|로|으로|만)*";
/** Words that say nothing about what is looked for. */
const EMPTY = new RegExp(
  `^(${[
    "그럼|그러면|그렇다면|그런데|근데|혹시|그래서|그리고|아|음|네|좋아|고마워",
    "그|이|저|위|앞|방금|아까|지금|조금|좀|바로|직전|전|위의|앞의|전의|방금의|전에|앞에서|위에서|정확히|대체|도대체",
    "(말|답|대답|답변|설명|얘기|이야기|언급)(한|하신|했던|해 ?준|해 ?주신)|알려준|알려주신|준|한|주신|했던|보고",
    `(그|이|저|위|앞)?(내용|답|답변|대답|정보|말|얘기|이야기|설명|부분|것|거|건|게|걸|거는)들?${PARTICLE}${END}`,
    `(어느|어떤|무슨|어디|뭐|뭔|뭘|무엇|누구)${PARTICLE}${END}|뭔가요|뭔지|어딨어요?|어딘가요?|어딘지|어딘데`,
    `(그|이|저)?(파일|문서|자료|출처|근거|원문|원본)${PARTICLE}${END}|(파일|문서|자료)?(이름|제목|명)${PARTICLE}${END}`,
    "(있|나와|나오|나온|나왔|적혀|적힌|쓰여|쓰인|써|들어|찾|봤|보여|알려)[가-힣]*|본|말해|줘|줘요|주세요|줄래|줄래요|주실래요|수",
    "so|ok|okay|and|then|which|what|whats|where|wheres|files?|documents?|docs?|sources?|names?|is|was|are|were|does|did|do|has|have|that|thats|this|it|the|your|you|last|previous|above|answer|info|information|from|in|of|find|found|get|got|say|says|said|written|come|came|mentioned|can|could|tell|me|show|please|s",
  ].join("|")})$`,
  "i",
);

/** About one attached document these are for the model: where in it something is, its title, what kind of document it is. */
const WITHIN = new RegExp(
  [
    "^(?!.*(어느|어떤|무슨) ?(파일|문서|자료))(?!.*(출처|근거|원문)).*어디",
    "제목",
    "(어떤|무슨) ?(파일|문서|자료)(이?야|이?예요|이?에요|인가요?|인지|이?지요?|이?죠|이?니|이?냐|입니까)?$",
    "^(?!.*\\b(which|what) (file|document|doc)\\b).*\\bwhere\\b",
    "\\bwhat (file|document|doc) is (this|that|it)$",
  ].join("|"),
  "i",
);

/** The words of a question about an answer that say what it is about: none in "그건 어느 파일에 있어?". Null for other questions. */
function topic(question: string, attached = false): string[] | null {
  const plain = question.normalize("NFC").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  if (!ASKS.test(plain) || ASKS_FOR_LIST.test(plain) || (attached && WITHIN.test(plain))) return null;
  return plain.split(" ").filter((w) => !EMPTY.test(w));
}

/**
 * The question is only about where the answer before is from, and says nothing to search for.
 *
 * @param attached it is asked with one document attached, not about "내 문서"
 */
export const asksOnlyWhere = (question: string, attached = false) => topic(question, attached)?.length === 0;

/** The questions that were about something. Those about a source are no help in finding the next answer. */
export const aboutSomething = (turns: ChatTurn[]) => turns.filter((t) => t.role !== "user" || !asksOnlyWhere(t.content));

/**
 * The place of the question a user is not content with, who asks "어느 파일에 있어?" again: the one before
 * it that was about something. -1 when `question` is about something itself, or no document was asked.
 */
export function questionMeant(question: string, turns: ChatTurn[], attached = false): number {
  if (!asksOnlyWhere(question, attached)) return -1;
  const at = lastAt(turns, (t) => t.role === "user" && !asksOnlyWhere(t.content));
  return at >= 0 && isAboutDocuments(turns[at].attachmentLabel) ? at : -1;
}

/** What is left of "요금은" is in "주차 요금이 얼마야?" too. */
const stem = (word: string) => word.replace(/(?<=..)(은|는|이|가|을|를|의|도|에)$/, "").toLowerCase();

/**
 * The reply to a question about where the answer before it is from. Null when it is another question,
 * which is to be searched for.
 */
export function whichFile(question: string, turns: ChatTurn[], attached = false): { content: string; sources?: AnswerSources } | null {
  const words = topic(question, attached);
  const reply = lastReply(turns, false);
  if (!words || !reply) return null;
  // The document was attached after that reply, so the question may be about the document.
  if (attached && !reply.sources) return null;
  const before = reply.sources;
  const known = before && before.passages.length > 0 && (before.basis === "cited" || before.basis === "similar") ? before : null;
  const t = wording(question).library;
  const files = new Map<string, { name: string; place: string; numbers: string }>();
  for (const { file, n } of known?.passages ?? []) {
    const key = file?.path ?? "";
    const entry = files.get(key) ?? { name: file?.name ?? known!.name, place: file?.place ?? "", numbers: "" };
    files.set(key, { ...entry, numbers: `${entry.numbers} [${n}]` });
  }
  if (words.length) {
    // "주차 요금은 어느 파일에 있어?" is about the answer when that was about the same and from one file.
    const asked = questionOf(turns, turns.indexOf(reply))?.content ?? "";
    const said = `${asked}\n${withoutCitations(reply.content)}`.normalize("NFC").toLowerCase();
    if (known?.basis !== "cited" || files.size !== 1 || !words.every((w) => said.includes(stem(w)))) return null;
  }
  if (!known) return { content: t.noFile };
  const list = [...files.values()].map(({ name, place, numbers }) => `- **${asText(name)}**${place ? ` (${asText(place)})` : ""}${numbers}`);
  const { name, path, basis, passages, library } = known;
  return {
    content: `${basis === "cited" ? t.fromFile(list.length) : t.likeFile}\n\n${list.join("\n")}`,
    sources: {
      name,
      ...(path ? { path } : {}),
      basis,
      passages,
      claim: known.claim ?? reply.content,
      ...(library ? { library: { others: library.others } } : {}),
    },
  };
}
