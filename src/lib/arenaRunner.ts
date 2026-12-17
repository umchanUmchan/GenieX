// Tauri-facing half of the Arena: one streamed reply -> RunMetrics.

import type { Lane, RunMetrics } from "./arena";
import { cancelChat, streamChat } from "./tauri";
import type { ChatRequestPayload, PowerMode } from "../types/studio";

export interface RunSettings {
  prompt: string;
  maxTokens: number;
  contextLength: number;
  powerMode: PowerMode;
}

/** Deterministic request: temperature 0, no history, thinking off, bounded length. */
export function arenaRequest(lane: Lane, s: RunSettings): ChatRequestPayload {
  return {
    model: lane.modelId,
    prompt: s.prompt,
    history: [],
    images: [],
    temperature: 0,
    nCtx: s.contextLength,
    powerMode: s.powerMode,
    enableThink: false,
    maxTokens: s.maxTokens,
  };
}

export function makeRunOnce(settings: RunSettings) {
  return async (lane: Lane, signal: { cancelled: boolean }): Promise<RunMetrics> => {
    let ttft: number | null = null;
    let decode: number | null = null;
    let prefill: number | null = null;
    let tokens = 0;
    let error: string | null = null;
    await streamChat(lane.target, arenaRequest(lane, settings), (c) => {
      if (c.error) error = c.error;
      if (c.ttftMs !== null && c.ttftMs !== undefined) ttft = c.ttftMs;
      if (c.decodeTps !== null && c.decodeTps !== undefined) decode = c.decodeTps;
      if (c.promptTps !== null && c.promptTps !== undefined) prefill = c.promptTps;
      if (c.totalTokens) tokens = c.totalTokens;
    });
    if (signal.cancelled) throw new Error("cancelled");
    if (error) throw new Error(error);
    if (decode === null && ttft === null) throw new Error("the engine reported no timings");
    return { ttftMs: ttft, prefillTps: prefill, decodeTps: decode, tokens };
  };
}

export const stopArena = cancelChat;
