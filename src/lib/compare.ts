/** The same question on the NPU and on the CPU of this PC: rules and arithmetic, no UI. */
import type { HardwareInfo, ModelCatalogEntry, TargetMode, UsageTotals } from "../types/studio";
import { SAMPLE_GUIDE } from "./compareSample";
import { deviceChoices } from "./device";
import { modelsForTarget, replacementModel } from "./storeLogic";

/** Both sides write this much, so that their times and energy can be compared. */
export const REPLY_TOKENS = 100;
/** Room for the guide and the reply. */
export const MIN_CONTEXT = 4096;

/**
 * The only model this was tried with again and again. After another one (Qwen3.5 4B) the NPU of the
 * test PC answered nothing until the PC was restarted. Try a model there many times before adding it.
 */
const TRIED = /^unsloth\/Qwen3-4B-Instruct-2507-GGUF(:Q4_0)?$/i;

export const COMPARE_PROMPT = `다음 안내서를 읽고 중요한 내용을 열 문장으로 요약해 줘.\n\n${SAMPLE_GUIDE}`;

export type Side = "npu" | "cpu";

export interface SideResult {
  /** From sending the question to the first and to the last token. The model was loaded before. */
  firstMs: number;
  totalMs: number;
  tokens: number;
  /** Use of the whole processor, and power of the whole PC. Null: this PC does not measure it. */
  cpuPercent: number | null;
  watts: number | null;
}

export interface Comparison {
  at: number;
  model: string;
  npu: SideResult;
  cpu: SideResult;
}

/**
 * The model of the chat, if the comparison was tried with it and both can run it. It never opens
 * another model than that one.
 */
export function modelToCompare(s: {
  hardware: HardwareInfo | null;
  target: TargetMode;
  models: ModelCatalogEntry[];
  activeModelId: string;
}): string | null {
  if (s.target !== "wos") return null;
  const [model, here] = [s.activeModelId, modelsForTarget(s.models, s.target)];
  if (!TRIED.test(model) || here.length === 0 || replacementModel(model, here)) return null;
  const choices = deviceChoices({ hardware: s.hardware, target: s.target, models: s.models, modelId: model });
  return choices.includes("npu") && choices.includes("cpu") ? model : null;
}

/** What the PC used between the first and the last of these readings. */
export function usage(readings: UsageTotals[]): Pick<SideResult, "cpuPercent" | "watts"> {
  let cpuPercent: number | null = null;
  const [a, b] = [readings[0], readings[readings.length - 1]];
  if (a && b && a.cpuAllMs !== null && b.cpuAllMs !== null && a.cpuIdleMs !== null && b.cpuIdleMs !== null) {
    const all = b.cpuAllMs - a.cpuAllMs;
    if (all > 0) cpuPercent = Math.min(100, Math.max(0, 100 * (1 - (b.cpuIdleMs - a.cpuIdleMs) / all)));
  }
  // The meter moves about once a second. Its last step before the start still belongs to the time
  // before, so counting begins at the first step after it.
  const steps = readings.filter((r, i) => r.meterMs !== null && r.energyJ !== null && i > 0 && r.meterMs !== readings[i - 1].meterMs && readings[i - 1].meterMs !== null);
  let watts: number | null = null;
  if (steps.length >= 2) {
    const [first, last] = [steps[0], steps[steps.length - 1]];
    const seconds = (last.meterMs! - first.meterMs!) / 1000;
    const joules = last.energyJ! - first.energyJ!;
    // Two seconds, or one step more or less changes the result too much.
    if (seconds >= 2 && joules > 0) watts = joules / seconds;
  }
  return { cpuPercent, watts };
}

export interface Verdict {
  /** Null when one side wrote less, so that the times say nothing. */
  faster: Side | "same" | null;
  /** How many times as long the slower side took. */
  times: number;
  /** Energy for this answer: which side needed less, and that as a part of the other's. */
  thriftier: Side | null;
  part: number;
}

/** One run each: a smaller difference than this can be chance. */
const CLEAR = 1.15;

export function verdict(c: Pick<Comparison, "npu" | "cpu">): Verdict {
  const { npu, cpu } = c;
  if (Math.min(npu.tokens, cpu.tokens) < 0.9 * Math.max(npu.tokens, cpu.tokens)) {
    return { faster: null, times: 1, thriftier: null, part: 1 };
  }
  const ratio = cpu.totalMs / npu.totalMs;
  const faster = ratio >= CLEAR ? "npu" : ratio <= 1 / CLEAR ? "cpu" : "same";
  const energy = npu.watts !== null && cpu.watts !== null ? (cpu.watts * cpu.totalMs) / (npu.watts * npu.totalMs) : 1;
  const thriftier = energy >= CLEAR ? "npu" : energy <= 1 / CLEAR ? "cpu" : null;
  return { faster, times: Math.max(ratio, 1 / ratio), thriftier, part: Math.min(energy, 1 / energy) };
}

/** 3.2, and 11 from ten on. */
export function shortNumber(n: number): string {
  return n < 9.95 ? n.toFixed(1).replace(/\.0$/, "") : String(Math.round(n));
}

const KEY = "geniex-studio.npu-compare.v1";

const isSide = (v: unknown): v is SideResult => {
  const s = v as SideResult | null;
  const measured = (x: unknown) => x === null || (typeof x === "number" && x >= 0);
  return !!s && s.firstMs > 0 && s.totalMs > 0 && s.tokens > 0 && measured(s.cpuPercent) && measured(s.watts);
};

/** The last result on this PC. It holds numbers and the name of the model, no text of a chat. */
export function loadComparison(store?: Pick<Storage, "getItem">): Comparison | null {
  try {
    const c = JSON.parse((store ?? localStorage).getItem(KEY) ?? "null") as Comparison | null;
    return c && typeof c.model === "string" && typeof c.at === "number" && isSide(c.npu) && isSide(c.cpu) ? c : null;
  } catch {
    return null;
  }
}

export function saveComparison(c: Comparison, store?: Pick<Storage, "setItem">): void {
  try {
    (store ?? localStorage).setItem(KEY, JSON.stringify(c));
  } catch {
    // Storage is full or blocked: the result still shows until the app closes.
  }
}

const STUCK_KEY = "geniex-studio.npu-compare.stuck";

/** The NPU stopped answering after a comparison on this PC, so it is not offered here again. */
export function wasStuck(store?: Pick<Storage, "getItem">): boolean {
  try {
    return (store ?? localStorage).getItem(STUCK_KEY) !== null;
  } catch {
    return false;
  }
}

export function rememberStuck(store?: Pick<Storage, "setItem">): void {
  try {
    (store ?? localStorage).setItem(STUCK_KEY, String(Date.now()));
  } catch {
    // Storage is full or blocked: not offered until the app closes.
  }
}
