/**
 * Small models can fall into repeating one phrase until the token limit. The NPU engine has no
 * working repetition penalty to prevent it, so the app watches for it and stops the reply.
 */

const MIN_PERIOD = 8;
const MAX_PERIOD = 400;
const MIN_REPEATS = 5;
const MIN_LENGTH = 150;

/** Rules, padding and rows of numbers repeat on purpose; a phrase has several different letters. */
function isPhrase(unit: string): boolean {
  return new Set(unit.match(/\p{L}/gu)).size >= 4;
}

/**
 * When `text` ends in the same phrase over and over, the length to keep: everything up to the
 * end of its first occurrence. Otherwise null.
 */
export function loopCut(text: string): number | null {
  const n = text.length;
  for (let p = MIN_PERIOD; p <= MAX_PERIOD; p++) {
    const need = Math.max(p * MIN_REPEATS, MIN_LENGTH);
    if (need > n) return null;
    let run = p;
    while (run < n && text[n - 1 - run] === text[n - 1 - run + p]) run++;
    const unit = text.slice(n - p);
    // One garbled letter interrupts the run, so also look for the phrase further up.
    if (run >= need && isPhrase(unit)) return Math.min(n - run, text.indexOf(unit)) + p;
  }
  return null;
}
