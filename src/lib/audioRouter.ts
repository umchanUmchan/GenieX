import type { ModelCaps, SttStatus } from "../types/studio";

/**
 * Hybrid audio router.
 *  - native: the model has a Conformer audio encoder (GGUF with an audio mmproj), so the
 *    clip goes in as an `input_audio` part.
 *  - stt: everything else (QAIRT bundles, text-only GGUFs) is transcribed on this
 *    machine by whisper.cpp first and the text joins the prompt.
 *  - blocked: neither is possible; the UI says why and how to fix it.
 */
export type AudioRoute =
  | { kind: "native"; label: string }
  | { kind: "stt"; label: string }
  | { kind: "blocked"; reason: string };

export function routeAudio(caps: ModelCaps | null, stt: Pick<SttStatus, "ready"> | null): AudioRoute {
  if (caps?.audio === true) {
    return { kind: "native", label: "Native audio (input_audio)" };
  }
  if (stt?.ready) {
    return { kind: "stt", label: "STT-assisted (whisper.cpp)" };
  }
  const why =
    caps?.audio === false
      ? "This model has no audio encoder."
      : "Audio support of this model could not be confirmed.";
  return {
    kind: "blocked",
    reason: `${why} Install the whisper.cpp runtime and a model in Runtime Setup to transcribe the audio locally first.`,
  };
}

/** Why the image controls are disabled, or null when images are allowed. */
export function imageBlockReason(caps: ModelCaps | null): string | null {
  return caps?.vision === false
    ? `This model has no vision encoder (${caps.reason}). Pick a VLM to attach images.`
    : null;
}

export function formatSeconds(s: number): string {
  return s < 10 ? `${s.toFixed(1)} s` : `${Math.round(s)} s`;
}

/** Short label stored with the user message and shown in its header. */
export function attachmentLabel(opts: {
  images: number;
  audio?: { route: "native" | "stt"; seconds: number } | null;
}): string | undefined {
  const parts: string[] = [];
  if (opts.images > 0) parts.push(`IMAGE x${opts.images}`);
  if (opts.audio) {
    parts.push(
      opts.audio.route === "native"
        ? `AUDIO ${formatSeconds(opts.audio.seconds)} (native)`
        : `AUDIO ${formatSeconds(opts.audio.seconds)} (whisper.cpp STT)`,
    );
  }
  return parts.length ? parts.join(" + ") : undefined;
}
