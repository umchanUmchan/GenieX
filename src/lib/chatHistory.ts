import type { ChatTurn, HistoryMessage } from "../types/studio";
import { withoutReplaced } from "./replies";
import { isOneForAll } from "./storeLogic";

/** Messages replayed to the model on each turn, if they also fit in the context. */
export const MAX_HISTORY_MESSAGES = 12;

/** Measured with Qwen3-VL-2B: about 510 tokens for 960x551 and 1600 for 1280x1280. */
const IMAGE_TOKENS = 1000;

/** Kept of the reply to a picture even when a long new message takes the room. */
const MIN_REPLY_TOKENS = 100;

/**
 * A rough token count, on the high side. Measured with the Qwen3 tokenizer, a token is 3.2 bytes
 * or more in Korean, English, code, Japanese, Chinese and Russian, but every digit is one.
 */
export function textTokens(text: string): number {
  const digits = text.match(/\d/g)?.length ?? 0;
  return Math.ceil((new TextEncoder().encode(text).length - digits) / 3) + digits;
}

/** The end of a reply, at most `room` tokens of it. */
function endOf(reply: ChatTurn, room: number): ChatTurn {
  const tokens = textTokens(reply.content);
  if (tokens <= room) return reply;
  // Cut by code points: half a surrogate pair makes the IPC call fail.
  const chars = Array.from(reply.content);
  const keep = Math.floor((chars.length * room) / tokens);
  return { ...reply, content: keep > 0 ? chars.slice(-keep).join("") : "" };
}

/**
 * The newest exchanges that fit in `room` tokens. The last one may take `lastRoom`, and if it is
 * longer still only the end of its reply is kept, so that "go on" has something to go on from.
 * Starts with a question: some chat templates reject a chat that starts with a reply.
 */
function newestThatFit(turns: ChatTurn[], room: number, lastRoom: number): ChatTurn[] {
  let start = turns.length;
  let used = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    used += textTokens(turns[i].content);
    if (used > (start === turns.length ? lastRoom : room)) break;
    if (turns[i].role === "user") start = i;
  }
  if (start < turns.length) return turns.slice(start);

  const [question, reply] = turns.slice(-2);
  if (question?.role !== "user" || !reply) return [];
  const end = endOf(reply, lastRoom - textTokens(question.content));
  return end.content ? [question, end] : [];
}

/**
 * Sent ahead of every chat with a model that takes pictures. Without it Qwen3-VL-4B often went on
 * repeating a phrase until the token limit, in Korean text chats too; with it, it answered and
 * stopped. Other models were not measured, so they are left as they are.
 */
export const INSTRUCTION: HistoryMessage = {
  role: "system",
  content: "Answer in the language of the question. Be clear and do not repeat yourself.",
};

/**
 * For Qwen3.5 4B when no picture is about. Asked in Korean about 20 kings, books, places and
 * functions that do not exist, it made up all 20 answers with the words above and 10 to 12 with these;
 * the same said in English helped far less there. The sentence on writing has to come first:
 * without it the model would not advertise a café it had not heard of.
 */
const CAREFUL = {
  ko: "질문한 언어로, 분명하게, 같은 말을 되풀이하지 않고 답하세요. 글쓰기, 이름 짓기, 요약, 번역은 부탁받은 대로 해 주세요. 사실을 묻는 질문에서는, 질문에 나온 사람, 책, 영화, 장소, 회사, 제품, 법, 기능을 들어 본 적이 없으면 꾸며 내지 말고, 그것을 모른다고 먼저 말하세요. 잘 아는 것은 그대로 답하세요.",
  en: "Answer in the language of the question, clearly and without repeating yourself. Do writing, naming, summaries and translations as you are asked. When a question asks for facts about a person, book, film, place, company, product, law or feature that you have never heard of, do not make anything up: say first that you do not know it. Answer what you know well as usual.",
};

/** The words sent ahead of a text chat with a model that also takes pictures. */
function instructionFor(model: string, said: string[]): HistoryMessage {
  if (!isOneForAll(model)) return INSTRUCTION;
  // By the whole chat, not the last message: other words in front make the engine read it all again.
  return { role: "system", content: said.some((text) => /[가-힣]/.test(text)) ? CAREFUL.ko : CAREFUL.en };
}

/**
 * What the model gets to see of the chat so far.
 *
 * Of several replies to one question it sees only the newest one that worked.
 *
 * A picture starts a new context: with a longer text chat in front of it, Qwen3-VL-4B went on
 * repeating its earlier replies instead of looking at the picture. Follow-up questions send the
 * latest picture again, as a model asked without it makes the answer up.
 *
 * Half of the context is left for the new reply; the oldest messages go first. An engine refuses
 * a request longer than its context, so without this a long chat could not go on at all.
 *
 * @param hasImage the new message carries pictures itself
 * @param vision `false` when the model cannot take pictures: then the chat is replayed as text
 * @param prompt the new message
 * @param nCtx the context length of the engine, in tokens
 * @param model the id of the model that is asked
 */
export function chatHistory(
  turns: ChatTurn[],
  hasImage: boolean,
  vision: boolean | null | undefined,
  prompt: string,
  nCtx: number,
  model = "",
): HistoryMessage[] {
  if (hasImage) return [INSTRUCTION];
  // Errors and empty replies are skipped, and so is a message that was too long to be read.
  const chat = withoutReplaced(turns);
  const usable = chat.filter(
    (t, i) => !t.error && t.content.trim() && !chat[i + 1]?.error?.startsWith("CONTEXT_FULL"),
  );
  const room = nCtx / 2 - textTokens(prompt);
  const lastRoom = room + nCtx / 4;
  const text = (t: ChatTurn): HistoryMessage => ({ role: t.role, content: t.content });

  const at = vision === false ? -1 : usable.map((t) => Boolean(t.images?.length)).lastIndexOf(true);
  if (at === -1) {
    const replay = newestThatFit(usable.slice(-MAX_HISTORY_MESSAGES), room, lastRoom).map(text);
    if (!vision) return replay;
    const said = [...usable.filter((t) => t.role === "user").map((t) => t.content), prompt];
    return [instructionFor(model, said), ...replay];
  }

  // The picture always stays, with its reply; the oldest turns after them go first. A reply that
  // filled the context keeps only its end, and leaves half of the room to a newer exchange.
  const cost = (t: ChatTurn) => textTokens(t.content) + (t.images?.length ?? 0) * IMAGE_TOKENS;
  const [picture, reply] = usable.slice(at, at + 2);
  const after = usable.slice(at + 2).slice(-(MAX_HISTORY_MESSAGES - 2));
  const free = lastRoom - cost(picture);
  const pinned = [picture];
  if (reply) {
    const replyRoom = Math.max(after.length ? free / 2 : free, MIN_REPLY_TOKENS);
    pinned.push(reply.role === "assistant" ? endOf(reply, replyRoom) : reply);
  }
  const taken = pinned.reduce((sum, t) => sum + cost(t), 0);
  const later = newestThatFit(after, room - taken, lastRoom - taken);
  const replay = [...pinned, ...later].map((t) => (t.images?.length ? { ...text(t), images: t.images } : text(t)));
  return [INSTRUCTION, ...replay];
}
