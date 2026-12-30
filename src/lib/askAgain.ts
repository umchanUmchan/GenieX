/** "This answer looks wrong": asking the last question again, and which model could do better. */
import type { ChatTurn, ModelCatalogEntry, StoreSnapshot, TargetMode } from "../types/studio";
import { modelPicks } from "./beginner";
import { isAboutDocuments } from "./document";
import { lastAt } from "./replies";
import { fitsMemory, isOneForAll, modelBillions, modelFamily, modelsForTarget, replacementModel } from "./storeLogic";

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
  /** The question was about all of "내 문서". */
  library: boolean;
  /** What to check, when the model has read all of the document and would find nothing new in it. */
  check: { path?: string; passages: boolean } | null;
  /** Something the question was about is not kept with a saved chat. */
  lost: "image" | "audio" | null;
}

const PICTURE = /IMAGE x\d/;

/** A picture was sent with this message. A saved chat keeps only its label. */
export const hasPicture = (t: ChatTurn) => Boolean(t.images?.length) || PICTURE.test(t.attachmentLabel ?? "");

/** @param textOnly the model takes no pictures, so it is not shown those of earlier questions */
export function lastQuestion(turns: ChatTurn[], textOnly = false): LastQuestion | null {
  const at = lastAt(turns, (t) => t.role === "user");
  if (at === -1) return null;
  const turn = turns[at];
  const label = turn.attachmentLabel ?? "";
  if (label.startsWith("DOC ")) {
    const path = turns[lastAt(turns, (t) => t.sources?.name === label.slice(4) && t.sources.path)]?.sources?.path;
    const place = path ? { path } : {};
    const sources = turns[turns.length - 1].sources;
    const check = sources?.readAll ? { ...place, passages: sources.basis !== "missing" && sources.passages.length > 0 } : null;
    return { turn, at, images: [], document: { name: label.slice(4), ...place }, library: false, check, lost: null };
  }
  if (isAboutDocuments(label)) return { turn, at, images: [], document: null, library: true, check: null, lost: null };
  const picture = turns[lastAt(turns, (t) => hasPicture(t) && (!textOnly || t === turn))];
  const images = picture?.images ?? [];
  const lost = picture && !images.length ? "image" : label.includes("(native)") && !turn.audios?.length ? "audio" : null;
  return { turn, at, images, document: null, library: false, check: null, lost };
}

/** The chat with its last question about this document, or about none, instead of the one it was about. */
export function aboutOther(turns: ChatTurn[], document: string | null): ChatTurn[] {
  const at = lastAt(turns, (t) => t.role === "user");
  const attachmentLabel = document === null ? undefined : `DOC ${document}`;
  return turns.map((t, i) => (i === at && isAboutDocuments(t.attachmentLabel) ? { ...t, attachmentLabel } : t));
}

export type BiggerModel =
  | { kind: "ready"; model: ModelCatalogEntry }
  /** Not on this PC yet: the Models screen offers it. */
  | { kind: "get"; name: string }
  | { kind: "checking" }
  /** There are larger ones, but of another series, and the question is about a document. */
  | { kind: "unlike" }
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
  document: boolean;
}): BiggerModel {
  // What a remote host has, and how much memory, is not known here.
  if (s.target === "remote") return { kind: "none" };
  const mine = modelsForTarget(s.models, s.target);
  const current = mine.find((m) => !replacementModel(s.activeModelId, [m]));
  // The size of a Q4_0 file says it too, when the name does not.
  const billions = (m: ModelCatalogEntry) => modelBillions(m.id) ?? m.estRamGb / 0.6;
  const least = STEP * (current ? billions(current) : (modelBillions(s.activeModelId) ?? Infinity));
  // Larger is not better at documents by itself: Gemma 4 E4B got 19 of 30 answers right where
  // Qwen3 4B got 28, and mostly said that what was there was not. Qwen3.5 4B did well (59 of 62).
  const family = modelFamily(s.activeModelId);
  const suits = (name: string) => !s.document || isOneForAll(name) || (family !== null && modelFamily(name) === family);
  // The small ones made for pictures are poor at other questions: Qwen3-VL-2B calls Busan the capital.
  const fitsQuestion = (m: ModelCatalogEntry) => (m.capabilities.includes("Vision") ? s.vision || billions(m) >= 3 : !s.vision);
  const larger = mine
    .filter((m) => billions(m) >= least && fitsMemory(m.estRamGb, s.ramGb))
    .filter((m) => !/coder/i.test(m.id) && fitsQuestion(m))
    .sort((a, b) => billions(a) - billions(b) || a.estRamGb - b.estRamGb);
  const model = larger.find((m) => suits(m.id));
  if (model) return { kind: "ready", model };
  if (!s.snapshot) return { kind: "checking" };
  const picks = modelPicks(s.snapshot, s.target, s.ramGb).filter(
    ({ entry }) => entry.paramsB >= least && (!s.vision || entry.capabilities.includes("image")),
  );
  const pick = picks.find(({ entry }) => suits(entry.name));
  if (pick) return { kind: "get", name: pick.entry.name };
  return { kind: larger.length || picks.length ? "unlike" : "none" };
}
