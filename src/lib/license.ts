// Model license consent: what to show before a model is downloaded, and when asking is
// needed. The app cannot judge a license, so it shows the one it knows and records that
// the user agreed to read and follow it. Weights are never bundled with the app.

import type { CatalogEntry } from "../types/studio";

export interface LicenseInfo {
  /** Short name as printed on the model card, or null when the catalog does not say. */
  name: string | null;
  url: string | null;
  /** True when the terms are unusual enough that a plain "I have read it" is not enough. */
  restricted: boolean;
}

const KNOWN: { match: RegExp; name: string; url: string; restricted: boolean }[] = [
  { match: /llama/i, name: "Llama Community License", url: "https://www.llama.com/llama3_2/license/", restricted: true },
  { match: /gemma/i, name: "Gemma Terms of Use", url: "https://ai.google.dev/gemma/terms", restricted: true },
  { match: /qwen/i, name: "Apache-2.0 (most Qwen models; check the card for Qwen-licensed sizes)", url: "https://www.apache.org/licenses/LICENSE-2.0", restricted: false },
  { match: /whisper/i, name: "MIT (OpenAI Whisper weights)", url: "https://github.com/openai/whisper/blob/main/LICENSE", restricted: false },
  { match: /phi/i, name: "MIT (Microsoft Phi models)", url: "https://opensource.org/license/mit", restricted: false },
];

/** License facts for a store entry: an explicit `license` field wins over name-based guesses. */
export function licenseFor(entry: Pick<CatalogEntry, "id" | "name" | "publisher"> & { license?: string }): LicenseInfo {
  if (entry.license) {
    return { name: entry.license, url: null, restricted: /community|terms|research|non-?commercial|gated/i.test(entry.license) };
  }
  const hay = `${entry.id} ${entry.name}`;
  const hit = KNOWN.find((k) => k.match.test(hay));
  return hit ? { name: hit.name, url: hit.url, restricted: hit.restricted } : { name: null, url: null, restricted: false };
}

/** Consent text for the dialog, always ending with the source of the weights. */
export function consentLines(entry: Pick<CatalogEntry, "name" | "publisher">, info: LicenseInfo): string[] {
  const lines = [`"${entry.name}" is published by ${entry.publisher}. GenieX Studio does not include model weights: they are downloaded from the publisher on your request.`];
  lines.push(
    info.name
      ? `License as listed: ${info.name}.`
      : "No license is recorded for this model here. Open the model card and read its license before use.",
  );
  if (info.restricted) {
    lines.push("This license has conditions (for example acceptable-use rules or attribution). You are responsible for following them, including in customer demos.");
  }
  return lines;
}

export function needsConsent(consented: boolean): boolean {
  return !consented;
}
