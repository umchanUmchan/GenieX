/**
 * Small models can fall into repeating one phrase until the token limit. The NPU engine has no
 * working repetition penalty to prevent it, so the app watches for it and stops the reply.
 */

const MIN_PERIOD = 8;
const MAX_PERIOD = 400;
const MIN_REPEATS = 5;
const MIN_LENGTH = 150;
/** Longer than "write 사랑해 100 times" asks for. */
const MIN_LENGTH_SHORT_WORD = 600;

/** Rules, padding and rows of numbers repeat on purpose; a phrase has several different letters. */
function isPhrase(unit: string): boolean {
  return new Set(unit.match(/\p{L}/gu)).size >= 4;
}

/**
 * A word like "흑백의" has too few letters for `isPhrase`, but a model can get stuck on it too.
 * Only scripts without upper and lower case, so that code such as `null, null` is left alone.
 */
function isShortWord(unit: string): boolean {
  return /^[\p{Lo}\s.,]+$/u.test(unit) && new Set(unit.match(/\p{L}/gu)).size >= 2;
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
    if (run >= need && (isPhrase(unit) || (run >= MIN_LENGTH_SHORT_WORD && isShortWord(unit)))) return Math.min(n - run, text.indexOf(unit)) + p;
  }
  return null;
}
