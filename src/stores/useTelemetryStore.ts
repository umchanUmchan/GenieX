import { create } from "zustand";
import { MAX_RECORD, MAX_REPLIES, pushSample, replyRecord, type RecordedSample, type ReplyRecord, type ReplyRequest } from "../lib/telemetry";
import type { StreamChunk, TargetMode, TelemetrySample } from "../types/studio";

export type MonitorTab = "hardware" | "pc" | "log";

interface TelemetryState {
  /** The last minutes of the current target, for the small charts. */
  samples: TelemetrySample[];
  latest: TelemetrySample | null;
  /** Everything measured since the app started, for the monitor window and the saved file. */
  record: RecordedSample[];
  /** Speed of every reply since the app started. */
  replies: ReplyRecord[];
  error: string | null;
  /** The tab the monitor window shows, or null while it is closed. */
  monitor: MonitorTab | null;
  setMonitor: (tab: MonitorTab | null) => void;
  push: (target: TargetMode, s: TelemetrySample) => void;
  fail: (message: string) => void;
  /** Starts the small charts over; the record stays. */
  reset: () => void;
}

export const useTelemetryStore = create<TelemetryState>((set) => ({
  samples: [],
  latest: null,
  record: [],
  replies: [],
  error: null,
  monitor: null,
  setMonitor: (monitor) => set({ monitor }),
  push: (target, s) =>
    set((st) => ({
      samples: pushSample(st.samples, s),
      latest: s,
      record: pushSample(st.record, { ...s, target }, MAX_RECORD),
      error: null,
    })),
  fail: (message) => set({ error: message }),
  reset: () => set({ samples: [], latest: null, error: null }),
}));

/** Call it when a request is sent, and pass every chunk to what it returns. */
export function replyRecorder(request: ReplyRequest): (chunk: StreamChunk) => void {
  const started = Date.now();
  return (chunk) => {
    const reply = replyRecord(request, started, Date.now(), chunk);
    if (reply) useTelemetryStore.setState((s) => ({ replies: pushSample(s.replies, reply, MAX_REPLIES) }));
  };
}
