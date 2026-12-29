/** Several replies to one question: which of them counts, and how the others are shown. */
import type { ChatTurn } from "../types/studio";

/** The last place where `test` holds, or -1. */
export function lastAt(turns: ChatTurn[], test: (t: ChatTurn) => unknown): number {
  let i = turns.length - 1;
  while (i >= 0 && !test(turns[i])) i--;
  return i;
}

/**
 * Asking again adds a reply right after the earlier ones. For every turn, the place of the turn
 * that counts in its stead: the newest reply that worked, or the turn itself.
 */
function countingPlaces(turns: ChatTurn[], isStreaming: boolean): number[] {
  const places = turns.map((_, i) => i);
  for (let from = 0; from < turns.length; from++) {
    let end = from;
    while (turns[end]?.role === "assistant") end++;
    if (end - from < 2) continue;
    const replies = turns.slice(from, end);
    const written = lastAt(replies, (t) => t.content.trim());
    const worked = lastAt(replies, (t) => t.content.trim() && !t.error);
    const newest = replies.length - 1;
    const running = isStreaming && end === turns.length;
    const at = running ? newest : worked !== -1 ? worked : written !== -1 ? written : newest;
    places.fill(from + at, from, end);
    from = end - 1;
  }
  return places;
}

export type TurnView = "shown" | "folded" | "hidden";

/** Earlier replies stay in the chat, folded. A failed newer one says why; an empty one, nothing. */
export function turnViews(turns: ChatTurn[], isStreaming: boolean): TurnView[] {
  const places = countingPlaces(turns, isStreaming);
  return turns.map((t, i) => {
    if (places[i] === i) return "shown";
    if (i > places[i]) return t.error ? "shown" : "hidden";
    return t.content.trim() ? "folded" : "hidden";
  });
}

/** The reply that counts for the last question, while it is being written too. */
export function lastReply(turns: ChatTurn[], isStreaming: boolean): ChatTurn | undefined {
  const turn = turns[countingPlaces(turns, isStreaming)[turns.length - 1]];
  return turn?.role === "assistant" ? turn : undefined;
}

/** The chat as the model gets to see it: one reply to each question. */
export function withoutReplaced(turns: ChatTurn[]): ChatTurn[] {
  const places = countingPlaces(turns, false);
  return turns.filter((_, i) => places[i] === i);
}

/** The question a reply belongs to. */
export function questionOf(turns: ChatTurn[], reply: number): ChatTurn | undefined {
  return turns[lastAt(turns.slice(0, reply), (t) => t.role === "user")];
}
