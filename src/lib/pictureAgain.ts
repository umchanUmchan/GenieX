/**
 * In a chat with a document and a picture, a follow-up question is asked about the document first. A
 * question about the picture then gets "not in the document", so it is asked once more about the
 * picture alone. Going by the words of the question instead would take one about the document in
 * other words for one about the picture, and the model would make the answer up.
 *
 * Tried with Qwen3.5 4B: with these words it declined all 23 questions about a document and answered
 * 22 of 25 about a picture. Asked without them it answered the former from general knowledge.
 */
import type { AnswerSources, ChatTurn, HistoryMessage, TargetMode } from "../types/studio";
import type { DocumentRequest } from "./document";
import { answerSources } from "./document";
import { librarySources, saysNotThere, type LibraryRequest } from "./library";
import { isOneForAll } from "./storeLogic";

/** Goes after the question. */
export const pictureOnly = (question: string) =>
  /[가-힣]/.test(question)
    ? '(앞의 사진을 보고 답하세요. 질문이 사진에 관한 것이 아니면 "사진에서 알 수 없습니다."라고만 답하세요.)'
    : '(Answer from the picture above. If the question is not about the picture, reply only "The picture does not tell.")';

/**
 * On the Snapdragon NPU, Qwen3-VL-4B took the words above for the answer: it declined 10 of 10
 * questions about a picture. Without them it answers, but makes things up for the other questions.
 * So there it is first asked whether a question is about the picture, and then the question alone.
 */
export function sortsFirst(target: TargetMode, model: string): boolean {
  return target === "wos" && !isOneForAll(model);
}

/** Longer descriptions are cut: what a picture shows, and what a document is, is said at the start. */
const DESCRIBED_CHARS = 300;
const described = (text: string) => Array.from(text).slice(0, DESCRIBED_CHARS).join("");

/** The title and the headings: with a file name alone, more questions were taken for one about a picture. */
function whatItIs(about: DocumentRequest): string {
  const { title, passages } = about.document;
  const heads = [...new Set(passages.map((p) => p.head).filter(Boolean))].join(", ");
  return described(heads ? `${title} (${heads})` : title);
}

/**
 * Two ways to ask whether a question is about the picture. It is, when the reply to either says so.
 * The picture is described in the words of the model's own reply to it, so that it need not be read
 * again.
 *
 * Tried on the Snapdragon NPU with 67 questions about a picture and 67 about other things: Qwen3-VL-4B
 * saw 44 of the former and mistook 1 of the latter. In Korean, about "사진" or "문서", it mistook 12 of
 * 46, and with the picture before it more than half. A picture question that is missed keeps "not in
 * the document"; one that is mistaken gets a made-up reply, so missing some is the better of the two.
 *
 * @param view the chat the model would answer from, with the picture in it
 */
export function whichOne(question: string, view: HistoryMessage[], about: DocumentRequest): string[] {
  const at = view.map((m) => Boolean(m.images?.length)).lastIndexOf(true);
  const seen = described(view[at + 1]?.content ?? "");
  const ask = (picture: string) =>
    `A user talks about a picture and a document.\n${picture}\nThe document: ${whatItIs(about)}\n\nQuestion: ${question}\n\nIs the question about what the picture shows, or about rules, money, work or other matters? Reply only "picture" or "other".`;
  return [ask(`The picture: ${seen}`), ask(`First the user asked about the picture: ${described(view[at]?.content ?? "")}\nThe answer was: ${seen}`)];
}

/** Anything but a clear "picture" counts as something else: then "not in the document" stays. */
export const saysPicture = (reply: string) => /^[^\p{L}]*(the )?picture/iu.test(reply) && !/other|document/i.test(reply);

/**
 * The chat without the questions that a document was asked. A model that has just said twice that
 * something is not there goes on saying so.
 */
export function withoutDocumentQuestions(turns: ChatTurn[]): ChatTurn[] {
  const document = (t?: ChatTurn) => Boolean(t?.sources && !t.sources.fromPicture);
  return turns.filter((t, i) => !document(t) && !(t.role === "user" && document(turns[i + 1])));
}

/**
 * The reply declines. It does so in other words too ("사진에서 이자율을 확인할 수 없습니다"), and a
 * doubtful one counts as declined: then "not in the document" stays, as before.
 */
const CANNOT =
  /(알|확인할|판단할|파악할)\s?수(가|는)?\s?없|(정보|내용)[은는이가]?\s?([^.\n]{0,20}\s)?(없|포함되(어 있)?지 않)|(문서|문단)에(는)?\s?(답이\s)?없|not in the document|picture does not tell|(cannot|can't|can not) (be )?(tell|told|know|known|determined?)|no (such )?information/i;

export const cannotTell = (answer: string) => !answer.trim() || CANNOT.test(answer);

/** The reply to a question about documents says that they do not have the answer. */
export function notInDocument(about: DocumentRequest | LibraryRequest, reply: string): boolean {
  if (about.task !== "ask") return false;
  // "내 문서" had nothing close, so the model was not asked.
  if (!about.shown.length) return true;
  const found = "hits" in about ? librarySources(about, reply) : answerSources(about, reply);
  return found.basis === "missing" || saysNotThere(reply, about.question);
}

/** The sources of the reply that took its place: none, and a word that says where it is from. */
export function fromPictureSources(about: DocumentRequest | LibraryRequest): AnswerSources {
  const none = { basis: "none" as const, passages: [], fromPicture: true };
  if ("hits" in about) return { name: about.document.name, ...none, library: { others: [] } };
  const { name, path } = about.document;
  return { name, ...(path ? { path } : {}), ...none };
}
