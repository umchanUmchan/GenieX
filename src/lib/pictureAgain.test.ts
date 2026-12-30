import { expect, it } from "vitest";
import { attachDocument, documentRequest } from "./document";
import { cannotTell, fromPictureSources, notInDocument, pictureOnly, saysPicture, sortsFirst, whichOne, withoutDocumentQuestions } from "./pictureAgain";

const doc = attachDocument(
  "계약서.hwpx",
  { pages: null, chars: 60, hiddenChars: 0, incomplete: false, unreadPages: [], blocks: [{ kind: "text", text: "계약 금액은 38,500,000원으로 한다.", page: null }] },
  "C:\\계약서.hwpx",
);
const ask = (q: string) => documentRequest(doc, q, [], 4096);

it("sees when a reply says the document does not have it", () => {
  for (const reply of ["문서에 없습니다.", "문서에 이 동물이 어디에서 사는지 설명하는 내용이 없습니다. [1]", "문서에 출근 차량에 대한 규정은 없습니다. [1]"]) {
    expect(notInDocument(ask("이 동물은 어디에서 살아?"), reply), reply).toBe(true);
  }
  expect(notInDocument(ask("계약 금액은?"), "38,500,000원입니다. [1]")).toBe(false);
  // Qwen3-VL takes its words from "문단" in what it is told, and often leaves the sentence short.
  for (const reply of ["문단에 답이 없음.", "문단에 답이 없음. [1]", "문단에 없습니다.", "문서에 없음", "위 문단에는 동물에 대한 내용이 없음. [1]", "주어진 문단에 답이 없어요."]) {
    expect(notInDocument(ask("이 동물은 어디에서 살아?"), reply), reply).toBe(true);
  }
  for (const reply of ["문서에 따르면 결석이 없다면 수당을 준다. [1]", "문서에 따르면 위약금은 없다고 합니다.", "문단에 따르면 추가 비용은 없습니다만 5만 원이 듭니다. [1]"]) {
    expect(notInDocument(ask("위약금은?"), reply), reply).toBe(false);
  }
  expect(notInDocument(ask("요약해 줘"), "문서에 없습니다.")).toBe(false);
});

it("takes a reply that declines in other words as declined", () => {
  for (const reply of [
    "",
    "사진에서 알 수 없습니다.",
    "사진에서 이자율을 확인할 수 없습니다.",
    "사진에서 세금계산서 발행 날짜는 알 수 없습니다.",
    "이 사진은 동물을 보여주고 있습니다. 사진에는 운송비와 관련된 정보가 없습니다.",
    "The picture does not tell.",
    "문서에 없습니다.",
  ]) {
    expect(cannotTell(reply), reply).toBe(true);
  }
  for (const reply of ["바퀴는 4개 보입니다.", "번호판은 보이지 않습니다.", "눈이 쌓인 것으로 보아 추운 날씨임을 알 수 있습니다.", "It is yellow."]) {
    expect(cannotTell(reply), reply).toBe(false);
  }
});

it("asks in the language of the question, and marks the reply", () => {
  expect(pictureOnly("무슨 색이야?")).toContain("사진에서 알 수 없습니다");
  expect(pictureOnly("What color is it?")).toContain("picture does not tell");
  expect(fromPictureSources(ask("무슨 색이야?"))).toEqual({ name: "계약서.hwpx", path: "C:\\계약서.hwpx", basis: "none", passages: [], fromPicture: true });
});

it("sorts the question first only on Snapdragon, and not for the model that keeps to the words", () => {
  expect(sortsFirst("wos", "ai-hub-models/Qwen3-VL-4B-Instruct")).toBe(true);
  expect(sortsFirst("wos", "unsloth/Qwen3.5-4B-GGUF:Q4_0")).toBe(false);
  expect(sortsFirst("x64", "local-gguf/unsloth__Qwen3-VL-2B-Instruct-GGUF/Qwen3-VL-2B-Instruct-Q4_K_M.gguf")).toBe(false);
});

it("asks which one a question is about, with the picture in words", () => {
  const view = [
    { role: "system", content: "Answer." },
    { role: "user", content: "뭐야?", images: ["data:image/png;base64,AA"] },
    { role: "assistant", content: "펭귄입니다." + "가".repeat(400) },
  ];
  const [short, long] = whichOne("부리는 무슨 색이야?", view, ask("부리는?"));
  expect(short).toContain("The picture: 펭귄입니다.가");
  expect(long).toContain("First the user asked about the picture: 뭐야?\nThe answer was: 펭귄입니다.가");
  for (const asked of [short, long]) {
    expect(asked).not.toContain("가".repeat(300));
    expect(asked).toContain("The document: 계약서\n\nQuestion: 부리는 무슨 색이야?");
  }
  for (const reply of ["picture", '"Picture"', "The picture.", "**picture**"]) expect(saysPicture(reply), reply).toBe(true);
  for (const reply of ["", "other", "Other.", "picture or other", "document", "사진", "모르겠습니다"]) expect(saysPicture(reply), reply).toBe(false);
});

it("leaves the questions about a document out of a look at the picture", () => {
  const turn = (id: string, role: "user" | "assistant", sources?: object) => ({ id, role, content: id, sources }) as never;
  const none = { name: "계약서.hwpx", basis: "none", passages: [] };
  const turns = [
    turn("q1", "user"), turn("a1", "assistant"),
    turn("q2", "user"), turn("a2", "assistant", { ...none, basis: "missing" }),
    turn("q3", "user"), turn("a3", "assistant", { ...none, fromPicture: true }),
  ];
  expect(withoutDocumentQuestions(turns).map((t) => t.id)).toEqual(["q1", "a1", "q3", "a3"]);
});
