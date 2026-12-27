import { create } from "zustand";
import { pushSample } from "../lib/telemetry";
import type { TelemetrySample } from "../types/studio";

interface TelemetryState {
  samples: TelemetrySample[];
  latest: TelemetrySample | null;
  error: string | null;
  push: (s: TelemetrySample) => void;
  fail: (message: string) => void;
  reset: () => void;
}

export const useTelemetryStore = create<TelemetryState>((set) => ({
  samples: [],
  latest: null,
  error: null,
  push: (s) => set((st) => ({ samples: pushSample(st.samples, s), latest: s, error: null })),
  fail: (message) => set({ error: message }),
  reset: () => set({ samples: [], latest: null, error: null }),
}));
