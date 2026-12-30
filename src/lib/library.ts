/**
 * Questions about "내 문서", all documents in the folders the user picked. The app has searched them;
 * here the passages it found become a request like one about a single document, and a reply gets
 * its sources, each with the file it is from.
 */
import type { AnswerSources, AttachedDocument, ChatTurn, LibraryFile, LibraryFound, LibraryHit, LibraryStatus, Passage } from "../types/studio";
import { ASK_TOKENS, NONE, answerSources, cost, forModel, passageText, questionBefore, searchWords, taskOf, withoutCitations, wording, type DocumentRequest } from "./document";

/** Tried with 130 questions: the right passage was among the first eight for 127 of them. */
const MAX_PASSAGES = 8;
/** A reply has at most this many of the other files that were found beside it. */
const MAX_OTHERS = 2;
/** How much less close than the passage of the reply such a file may be. */
const CLOSE = 0.09;
/** Below this, the files that come next in the order have nothing to do with the question. */
const FAR = 0.4;
/** Passages to read when nothing answers the question. */
const NEAREST = 3;

export interface LibraryRequest extends DocumentRequest {
  hits: LibraryHit[];
}

/** Files that can be searched now. */
export const searchable = (status: LibraryStatus | null) => status?.folders.reduce((sum, f) => sum + f.read - f.failed, 0) ?? 0;

/**
 * "얼마야?" and "급속은?" mean nothing without the question before. With it, a longer question about
 * something new was found less well: tried with 18 that go on and 10 that do not.
 */
const SHORT = 10;

export function libraryQuery(question: string, turns: ChatTurn[], tries = 0, path: string | null = null) {
  const goesOn = question.replace(/\s/g, "").length <= SHORT;
  return {
    question: goesOn ? `${questionBefore(turns)} ${question}`.trim() : question,
    words: searchWords(question),
    before: searchWords(questionBefore(turns)),
    path,
    limit: MAX_PASSAGES * (tries + 1),
  };
}

const plain = ({ head, text, rows, page, file }: LibraryHit): Passage => ({ head, text, ...(rows ? { rows } : {}), page, file });

/** @param tries replies the question has had already: each one more lets the model read further */
export function libraryRequest(found: LibraryFound, question: string, nCtx: number, tries = 0): LibraryRequest {
  const { library: t, open, close, question: ask, rules } = wording(question);
  let room = tries ? nCtx * 0.6 : Math.min(ASK_TOKENS, nCtx / 4);
  const hits = found.hits.filter((h, i) => {
    const c = cost(h);
    if (i && c > room) return false;
    room -= c;
    return true;
  });
  const leftOut: string[] = [];
  const line = (s: string) => s.replace(/\s+/g, " ").replace(/\[(\d+)\]/g, "($1)");
  const body = hits.map((h, i) => {
    const head = [t.document + line(h.title), line(h.head)].filter(Boolean).join(" › ");
    return `[${i + 1}] ${head}\n${forModel(h, leftOut)}`;
  });
  const task = taskOf(question);
  const document: AttachedDocument = {
    name: t.name,
    title: hits.map((h) => h.title).join("\n"),
    pages: null,
    chars: 0,
    hiddenChars: 0,
    incomplete: false,
    unreadPages: [],
    passages: hits.map(plain),
  };
  return {
    system: t.system,
    prompt: `${open}\n${body.join("\n\n")}\n${close}\n\n${ask}${question}\n\n${rules[task]}`,
    document,
    question,
    task,
    shown: hits.map((_, i) => i),
    leftOut,
    hits,
  };
}

/** What to reply without asking the model when no document has anything like the question. */
export const nothingFound = (question: string) => wording(question).library.none;

/**
 * One sentence that says in the model's own words that the documents do not have the answer, often
 * with the number of a passage behind it.
 */
const NOT_THERE =
  /^[^.\n]*((내용|정보|언급|기록|금액|가격|조건|규정|기준|설명|안내|번호|답)\S{0,4}\s?([^.\n]{0,20}\s)?(없습니다|없음|없다)|(포함|언급|명시|기재|기록|제시|표시|안내|설명|나와|나타나|적혀|쓰여)(되어|돼)?\s?있지\s?(않습니다|않다|않아요))[^가-힣a-z]*$|^[^.\n]*\b(does not|do not|doesn't|don't|no) (contain|mention|include|say|have|provide|information|mention of)\b[^.\n]*\W*$/i;

/** After telling what the passages are about instead, the reply ends with the words it was given. */
const SAID = `((문서|문단)에 (답이 )?${NONE}|not in the document)`;
const ENDS_NOT_THERE = new RegExp(`(^|[.\\n\\]])\\s*["“[(]?${SAID}[.\\s"”\\])]*$`, "i");

export function saysNotThere(answer: string, question: string): boolean {
  if (ENDS_NOT_THERE.test(withoutCitations(answer))) return true;
  const plain = withoutCitations(answer).replace(new RegExp(`[["“]*${SAID}[.\\s"”\\]]*$`, "i"), "").trim();
  // With a figure that was not asked about, the sentence may well give an answer first.
  const told = (plain.match(/\d+/g) ?? []).filter((f) => !question.includes(f));
  return !told.length && NOT_THERE.test(plain);
}

export function librarySources(request: LibraryRequest, answer: string): AnswerSources {
  const { hits, leftOut, task } = request;
  const none = task === "ask" && saysNotThere(answer, request.question) ? nothingFound(request.question) : answer;
  const { readAll: _all, otherLanguage: _other, ...sources } = answerSources(request, none);
  const missing = sources.basis === "missing";
  const from = leftOut.length ? hits.find((h) => passageText(h).includes(leftOut[0]))?.file.name : undefined;
  return {
    ...sources,
    // The search has put them in order already, by more than their words.
    passages: missing ? hits.slice(0, NEAREST).map((h, i) => ({ ...plain(h), n: i + 1 })) : sources.passages,
    library: {
      others: missing ? [] : othersLike(hits, sources.passages),
      ...(from ? { leftOutFrom: from } : {}),
      ...(task === "summary" ? { summary: true } : {}),
    },
  };
}

/**
 * Contracts and rules come in many versions that say almost the same, and the model does not notice
 * when it answers from the wrong one. The user can, when the others are named.
 */
function othersLike(hits: LibraryHit[], used: Passage[]): Passage[] {
  const files = new Set(used.map((p) => p.file?.path));
  const closeness = Math.max(...hits.filter((h) => files.has(h.file.path)).map((h) => h.closeness ?? 0));
  const others: Passage[] = [];
  for (const h of hits) {
    if (others.length === MAX_OTHERS) break;
    if (files.has(h.file.path) || h.closeness === null || h.closeness < Math.max(FAR, closeness - CLOSE)) continue;
    files.add(h.file.path);
    others.push(plain(h));
  }
  return others;
}

/** Where the passages found in one file are in the same file as it was attached. */
export function placesIn(doc: AttachedDocument, found: LibraryFound): number[] {
  if (!found.byMeaning) return [];
  // The file may have changed since it was attached.
  return found.hits.filter((h) => doc.passages[h.seq] && passageText(doc.passages[h.seq]) === passageText(h)).map((h) => h.seq);
}

/** The files a reply rests on, each once. */
export function filesOf(passages: Passage[]): LibraryFile[] {
  const files = new Map(passages.flatMap((p) => (p.file ? [[p.file.path, p.file] as const] : [])));
  return [...files.values()];
}
