import type { ChatTurn, HistoryMessage } from "../types/studio";

/** Messages replayed to the model on each turn (older ones are dropped to protect nctx). */
export const MAX_HISTORY_MESSAGES = 12;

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
 * What the model gets to see of the chat so far.
 *
 * A picture starts a new context: with a longer text chat in front of it, Qwen3-VL-4B went on
 * repeating its earlier replies instead of looking at the picture. Follow-up questions send the
 * latest picture again, as a model asked without it makes the answer up.
 *
 * @param hasImage the new message carries pictures itself
 * @param vision `false` when the model cannot take pictures: then the chat is replayed as text
 */
export function chatHistory(turns: ChatTurn[], hasImage: boolean, vision: boolean | null | undefined): HistoryMessage[] {
  if (hasImage) return [INSTRUCTION];
  // Errors and empty replies are skipped.
  const usable = turns.filter((t) => !t.error && t.content.trim());
  const text = (t: ChatTurn): HistoryMessage => ({ role: t.role, content: t.content });

  const at = vision === false ? -1 : usable.map((t) => Boolean(t.images?.length)).lastIndexOf(true);
  if (at === -1) {
    const replay = usable.slice(-MAX_HISTORY_MESSAGES).map(text);
    return vision ? [INSTRUCTION, ...replay] : replay;
  }

  // The picture and its reply always stay; the oldest turns after them go first.
  const pinned = usable.slice(at, at + 2);
  const later = usable.slice(at + 2).slice(-(MAX_HISTORY_MESSAGES - 2));
  const replay = [...pinned, ...later].map((t) => (t.images?.length ? { ...text(t), images: t.images } : text(t)));
  return [INSTRUCTION, ...replay];
}
