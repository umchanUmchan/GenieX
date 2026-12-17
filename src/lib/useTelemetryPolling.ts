import { isTauri } from "@tauri-apps/api/core";
import { useEffect } from "react";
import { useStudioStore } from "../stores/useStudioStore";
import { useTelemetryStore } from "../stores/useTelemetryStore";
import { telemetrySample } from "./tauri";

export const POLL_MS = 2000;

/** Polls the backend sampler while the window is visible; restarts when the target changes. */
export function useTelemetryPolling() {
  const target = useStudioStore((s) => s.target);

  useEffect(() => {
    if (!isTauri()) return;
    const { push, fail, reset } = useTelemetryStore.getState();
    reset();
    let alive = true;
    let busy = false;

    const tick = async () => {
      if (!alive || busy || document.hidden) return;
      busy = true;
      try {
        const sample = await telemetrySample(target);
        if (alive) push(sample);
      } catch (e) {
        if (alive) fail(String(e).replace(/^Error: /, ""));
      } finally {
        busy = false;
      }
    };

    void tick();
    const id = window.setInterval(() => void tick(), POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [target]);
}
