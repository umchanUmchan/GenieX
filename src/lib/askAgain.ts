/** "This answer looks wrong": asking the last question again, and which model could do better. */
import type { ChatTurn, ModelCatalogEntry, StoreSnapshot, TargetMode } from "../types/studio";
import { modelPicks } from "./beginner";
import { lastAt } from "./replies";
import { fitsMemory, modelBillions, modelsForTarget, replacementModel } from "./storeLogic";

/**
 * A model answers the same question in the same way when nothing is left to chance, and answers
 * about a document are asked for that way.
 */
export const AGAIN_TEMPERATURE = 0.4;

export interface LastQuestion {
  turn: ChatTurn;
  /** Its place in the chat. */
  at: number;
  /** Its own pictures, or for a follow-up question the ones the chat is about. */
  images: string[];
  /** Name and, when it was picked from a folder, path of the document the question was about. */
  document: { name: string; path?: string } | null;
  /** Something the question was about is not kept with a saved chat. */
  lost: "image" | "audio" | null;
}

const PICTURE = /IMAGE x\d/;

/** @param textOnly the model takes no pictures, so it is not shown those of earlier questions */
export function lastQuestion(turns: ChatTurn[], textOnly = false): LastQuestion | null {
  const at = lastAt(turns, (t) => t.role === "user");
  if (at === -1) return null;
  const turn = turns[at];
  const label = turn.attachmentLabel ?? "";
  if (label.startsWith("DOC ")) {
    const path = turns[lastAt(turns, (t) => t.sources?.name === label.slice(4) && t.sources.path)]?.sources?.path;
    return { turn, at, images: [], document: { name: label.slice(4), ...(path ? { path } : {}) }, lost: null };
  }
  const hasPicture = (t: ChatTurn) => t.images?.length || PICTURE.test(t.attachmentLabel ?? "");
  const picture = turns[lastAt(turns, (t) => hasPicture(t) && (!textOnly || t === turn))];
  const images = picture?.images ?? [];
  const lost = picture && !images.length ? "image" : label.includes("(native)") && !turn.audios?.length ? "audio" : null;
  return { turn, at, images, document: null, lost };
}

export type BiggerModel =
  | { kind: "ready"; model: ModelCatalogEntry }
  /** Not on this PC yet: the Models screen offers it. */
  | { kind: "get"; name: string }
  | { kind: "checking" }
  | { kind: "none" };

/** From about 4B to 8B: less of a step hardly changes the answers. */
const STEP = 1.5;

/** The next larger model for a question. Nothing is downloaded here. */
export function biggerModel(s: {
  models: ModelCatalogEntry[];
  activeModelId: string;
  target: TargetMode;
  ramGb: number | null;
  /** Null until it was read. */
  snapshot: StoreSnapshot | null;
  vision: boolean;
}): BiggerModel {
  // What a remote host has, and how much memory, is not known here.
  if (s.target === "remote") return { kind: "none" };
  const mine = modelsForTarget(s.models, s.target);
  const current = mine.find((m) => !replacementModel(s.activeModelId, [m]));
  // The size of a Q4_0 file says it too, when the name does not.
  const billions = (m: ModelCatalogEntry) => modelBillions(m.id) ?? m.estRamGb / 0.6;
  const least = STEP * (current ? billions(current) : (modelBillions(s.activeModelId) ?? Infinity));
  const model = mine
    .filter((m) => billions(m) >= least && fitsMemory(m.estRamGb, s.ramGb))
    .filter((m) => !/coder/i.test(m.id) && (!s.vision || m.capabilities.includes("Vision")))
    .sort((a, b) => billions(a) - billions(b) || a.estRamGb - b.estRamGb)[0];
  if (model) return { kind: "ready", model };
  if (!s.snapshot) return { kind: "checking" };
  const pick = modelPicks(s.snapshot, s.target, s.ramGb).find(
    ({ entry }) => entry.paramsB >= least && (!s.vision || entry.capabilities.includes("image")),
  );
  return pick ? { kind: "get", name: pick.entry.name } : { kind: "none" };
}
