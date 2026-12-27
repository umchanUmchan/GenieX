import { describe, expect, it } from "vitest";
import { encodeWav, floatToPcm16, wavDurationSeconds, arrayBufferToDataUrl } from "./audio";
import { attachmentLabel, imageBlockReason, routeAudio } from "./audioRouter";
import { fitWithin, selectionToSource } from "./image";
import { pickVoice, speechLang, stripForSpeech } from "./tts";
import type { ModelCaps } from "../types/studio";

const caps = (vision: boolean | null, audio: boolean | null): ModelCaps => ({ vision, audio, reason: "test" });

describe("wav encoding", () => {
  it("writes a 16 kHz mono PCM16 RIFF header", () => {
    const samples = new Float32Array(16000).fill(0.5);
    const wav = encodeWav(samples);
    const v = new DataView(wav);
    const tag = (o: number) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
    expect([tag(0), tag(8), tag(12), tag(36)]).toEqual(["RIFF", "WAVE", "fmt ", "data"]);
    expect(v.getUint16(20, true)).toBe(1); // PCM
    expect(v.getUint16(22, true)).toBe(1); // mono
    expect(v.getUint32(24, true)).toBe(16000);
    expect(v.getUint16(34, true)).toBe(16);
    expect(v.getUint32(4, true)).toBe(wav.byteLength - 8);
    expect(v.getUint32(40, true)).toBe(32000);
    expect(wav.byteLength).toBe(44 + 32000);
    expect(wavDurationSeconds(wav)).toBeCloseTo(1, 5);
  });

  it("clamps and scales samples asymmetrically like PCM16", () => {
    const pcm = floatToPcm16(new Float32Array([0, 1, -1, 2, -2, 0.5]));
    expect(Array.from(pcm)).toEqual([0, 32767, -32768, 32767, -32768, 16384]);
  });

  it("builds a Base64 data URL that round-trips", () => {
    const wav = encodeWav(new Float32Array([0, 0.25, -0.25]));
    const url = arrayBufferToDataUrl(wav, "audio/wav");
    expect(url.startsWith("data:audio/wav;base64,")).toBe(true);
    const back = Uint8Array.from(atob(url.split(",")[1]), (c) => c.charCodeAt(0));
    expect(Array.from(back)).toEqual(Array.from(new Uint8Array(wav)));
  });

  it("handles clips larger than one base64 chunk", () => {
    const wav = encodeWav(new Float32Array(48000).fill(0.1)); // ~96 KB
    expect(arrayBufferToDataUrl(wav, "audio/wav").length).toBeGreaterThan(128000);
  });
});

describe("hybrid audio router", () => {
  it("sends audio natively when the model has an audio encoder, even with STT installed", () => {
    expect(routeAudio(caps(true, true), { ready: true }).kind).toBe("native");
    expect(routeAudio(caps(true, true), null).kind).toBe("native");
  });
  it("falls back to whisper.cpp for QAIRT and text-only models", () => {
    expect(routeAudio(caps(true, false), { ready: true }).kind).toBe("stt");
    expect(routeAudio(caps(false, false), { ready: true }).kind).toBe("stt");
    expect(routeAudio(caps(null, null), { ready: true }).kind).toBe("stt");
  });
  it("blocks with an actionable reason when neither route works", () => {
    const r = routeAudio(caps(true, false), { ready: false });
    expect(r.kind).toBe("blocked");
    expect(r.kind === "blocked" && r.reason).toContain("no audio encoder");
    expect(r.kind === "blocked" && r.reason).toContain("Runtime Setup");
    const unknown = routeAudio(null, null);
    expect(unknown.kind === "blocked" && unknown.reason).toContain("could not be confirmed");
  });
  it("blocks images only when the model is known to lack vision", () => {
    expect(imageBlockReason(caps(false, false))).toContain("no vision encoder");
    expect(imageBlockReason(caps(true, false))).toBeNull();
    expect(imageBlockReason(caps(null, null))).toBeNull();
    expect(imageBlockReason(null)).toBeNull();
  });
  it("labels attachments", () => {
    expect(attachmentLabel({ images: 0 })).toBeUndefined();
    expect(attachmentLabel({ images: 2 })).toBe("IMAGE x2");
    expect(attachmentLabel({ images: 1, audio: { route: "native", seconds: 12.3 } })).toBe("IMAGE x1 + AUDIO 12 s (native)");
    expect(attachmentLabel({ images: 0, audio: { route: "stt", seconds: 3.14 } })).toBe("AUDIO 3.1 s (whisper.cpp STT)");
  });
});

describe("image helpers", () => {
  it("fits within the longer side without enlarging", () => {
    expect(fitWithin(4000, 2000, 1280)).toEqual({ width: 1280, height: 640 });
    expect(fitWithin(800, 600, 1280)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(1, 5000, 1536)).toEqual({ width: 1, height: 1536 });
  });
  it("maps a dragged selection to source pixels, in any drag direction, clamped", () => {
    const display = { w: 800, h: 450 };
    const natural = { w: 1920, h: 1080 };
    expect(selectionToSource({ x: 100, y: 50, w: 200, h: 100 }, display, natural)).toEqual({ x: 240, y: 120, w: 480, h: 240 });
    expect(selectionToSource({ x: 300, y: 150, w: -200, h: -100 }, display, natural)).toEqual({ x: 240, y: 120, w: 480, h: 240 });
    expect(selectionToSource({ x: 700, y: 400, w: 400, h: 400 }, display, natural)).toEqual({ x: 1680, y: 960, w: 240, h: 120 });
    expect(selectionToSource({ x: 10, y: 10, w: 2, h: 2 }, display, natural)).toBeNull();
  });
});

describe("speech text", () => {
  it("drops code, links, markup and reasoning traces", () => {
    const md = "<think>hidden</think>## Title\n- **bold** item with `code` and [a link](http://x.y)\n```js\nconsole.log(1)\n```\nDone.";
    const out = stripForSpeech(md);
    expect(out).toContain("Title");
    expect(out).toContain("bold item with code and a link");
    expect(out).toContain("code block omitted");
    expect(out).not.toMatch(/hidden|console|http|\*\*|```/);
  });

  it("reads a reply in the language of its script, not of the UI", () => {
    expect(speechLang("대한민국의 수도는 서울입니다.", "en-US")).toBe("ko-KR");
    expect(speechLang("Hello, how are you today?", "ko")).toBe("en-US");
    expect(speechLang("Guten Tag, wie geht es dir?", "de-DE")).toBe("de-DE");
    expect(speechLang("東京は日本の首都です。", "en-US")).toBe("ja-JP");
    expect(speechLang("北京是中国的首都。", "en-US")).toBe("zh-CN");
    // A few Korean words in an English reply do not switch the voice, and vice versa.
    expect(speechLang("The Korean word for hello is 안녕, a casual greeting used among friends.", "en-US")).toBe("en-US");
    expect(speechLang("GenieX는 Snapdragon의 NPU에서 모델을 실행합니다.", "en-US")).toBe("ko-KR");
    expect(speechLang("42", "ko")).toBe("ko");
  });

  it("falls back to the UI-language voice when the text's language has none", () => {
    const ko = { lang: "ko-KR" };
    const en = { lang: "en-US" };
    expect(pickVoice([ko, en], "Hello there.", "ko")).toBe(en);
    expect(pickVoice([en, ko], "안녕하세요.", "en-US")).toBe(ko);
    expect(pickVoice([ko], "Hello there.", "ko")).toBe(ko);
    expect(pickVoice([], "Hello there.", "ko")).toBeUndefined();
  });
});
