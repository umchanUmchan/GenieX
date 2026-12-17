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

export function speak(markdown: string): boolean {
  if (!ttsAvailable()) return false;
  const text = stripForSpeech(markdown);
  if (!text) return false;
  stopSpeaking();
  const utterance = new SpeechSynthesisUtterance(text);
  const lang = navigator.language || "en-US";
  utterance.lang = lang;
  const voice = window.speechSynthesis
    .getVoices()
    .find((v) => v.lang.toLowerCase().startsWith(lang.slice(0, 2).toLowerCase()));
  if (voice) utterance.voice = voice;
  window.speechSynthesis.speak(utterance);
  return true;
}
