// Tauri-facing half of the Arena: one streamed reply -> RunMetrics.

import { uncachedPrompt, type Lane, type RunMetrics } from "./arena";
import { cancelChat, streamChat } from "./tauri";
import { replyRecorder } from "../stores/useTelemetryStore";
import type { ChatRequestPayload, ComputeDevice, PowerMode } from "../types/studio";

export interface RunSettings {
  prompt: string;
  maxTokens: number;
  contextLength: number;
  powerMode: PowerMode;
  /** The device each lane may use: it depends on the lane's engine and model. */
  deviceFor: (lane: Lane) => ComputeDevice;
}

/**
 * Deterministic request: temperature 0, no history, thinking off, bounded length. `tag`
 * differs per run so no engine can answer from its prompt cache (see uncachedPrompt).
 */
export function arenaRequest(lane: Lane, s: RunSettings, tag: string): ChatRequestPayload {
  return {
    model: lane.modelId,
    prompt: uncachedPrompt(s.prompt, tag),
    history: [],
    images: [],
    temperature: 0,
    nCtx: s.contextLength,
    powerMode: s.powerMode,
    enableThink: false,
    device: s.deviceFor(lane),
    maxTokens: s.maxTokens,
  };
}

export function makeRunOnce(settings: RunSettings) {
  return async (lane: Lane, signal: { cancelled: boolean }, warm: boolean): Promise<RunMetrics> => {
    let ttft: number | null = null;
    let decode: number | null = null;
    let prefill: number | null = null;
    let tokens = 0;
    let error: string | null = null;
    const tag = crypto.randomUUID().slice(0, 8);
    const request = arenaRequest(lane, settings, tag);
    const record = replyRecorder({ source: "arena", target: lane.target, model: lane.modelId, device: request.device, contextLength: request.nCtx });
    await streamChat(lane.target, request, (c) => {
      if (!warm) record(c);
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

/** Cancel flag of the arena run. Shared so the Chat tab's Stop ends the whole run too. */
export const arenaSignal = { cancelled: false };

export async function stopArena(): Promise<void> {
  arenaSignal.cancelled = true;
  await cancelChat();
}
