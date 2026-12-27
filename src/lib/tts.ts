/** Local text-to-speech through the OS voices (Web Speech API; nothing leaves the machine). */

/** Plain text for speech: no code, links, markup or <think> traces. */
export function stripForSpeech(markdown: string): string {
  return markdown
    .replace(/<think>[\s\S]*?<\/think>/gi, " ")
    .replace(/```[\s\S]*?```/g, " code block omitted. ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/[*_~>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function ttsAvailable(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

export function stopSpeaking(): void {
  if (ttsAvailable()) window.speechSynthesis.cancel();
}

/**
 * The language to read `text` in, judged by its script. The UI language only decides when
 * the script does not: Latin text stays with a Latin-script UI language (de, fr, ...).
 */
export function speechLang(text: string, uiLang: string): string {
  const count = (re: RegExp) => text.match(re)?.length ?? 0;
  const hangul = count(/\p{Script=Hangul}/gu);
  const kana = count(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu);
  const han = count(/\p{Script=Han}/gu);
  const latin = count(/\p{Script=Latin}/gu);
  // A CJK character carries far more speech than a Latin letter, so weigh it up.
  const cjk = (hangul + kana + han) * 3;
  if (cjk > 0 && cjk >= latin) {
    if (hangul >= kana + han) return "ko-KR";
    return kana > 0 ? "ja-JP" : "zh-CN";
  }
  if (latin > 0 && /^(ko|ja|zh)/i.test(uiLang)) return "en-US";
  return uiLang;
}

/** A voice for the text's language, else one for the UI language (some voice beats none). */
export function pickVoice<V extends { lang: string }>(voices: V[], text: string, uiLang: string): V | undefined {
  const find = (lang: string) => voices.find((v) => v.lang.slice(0, 2).toLowerCase() === lang.slice(0, 2).toLowerCase());
  return find(speechLang(text, uiLang)) ?? find(uiLang);
}

export function speak(markdown: string): boolean {
  if (!ttsAvailable()) return false;
  const text = stripForSpeech(markdown);
  if (!text) return false;
  stopSpeaking();
  const utterance = new SpeechSynthesisUtterance(text);
  const uiLang = navigator.language || "en-US";
  const voice = pickVoice(window.speechSynthesis.getVoices(), text, uiLang);
  if (voice) utterance.voice = voice;
  utterance.lang = voice?.lang ?? speechLang(text, uiLang);
  window.speechSynthesis.speak(utterance);
  return true;
}
