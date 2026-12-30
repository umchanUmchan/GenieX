/**
 * In a chat with a document and a picture, a follow-up question is asked about the document first. A
 * question about the picture then gets "not in the document", so it is asked once more about the
 * picture alone. Going by the words of the question instead would take one about the document in
 * other words for one about the picture, and the model would make the answer up.
 *
 * Tried with Qwen3.5 4B: with these words it declined all 23 questions about a document and answered
 * 22 of 25 about a picture. Asked without them it answered the former from general knowledge.
 */
import type { AnswerSources } from "../types/studio";
import type { DocumentRequest } from "./document";
import { answerSources } from "./document";
import { librarySources, saysNotThere, type LibraryRequest } from "./library";

/** Goes after the question. */
export const pictureOnly = (question: string) =>
  /[가-힣]/.test(question)
    ? '(앞의 사진을 보고 답하세요. 질문이 사진에 관한 것이 아니면 "사진에서 알 수 없습니다."라고만 답하세요.)'
    : '(Answer from the picture above. If the question is not about the picture, reply only "The picture does not tell.")';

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
