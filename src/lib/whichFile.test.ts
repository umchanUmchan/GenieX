import { describe, expect, it } from "vitest";
import type { AnswerSources, ChatTurn, LibraryFile } from "../types/studio";
import { evidence, linkCitations, withoutCitations } from "./document";
import { libraryQuery } from "./library";
import { asksOnlyWhere, whichFile } from "./whichFile";

const file = (name: string, place = "업무"): LibraryFile => ({ id: 1, name, path: `C:\\${place}\\${name}`, place, modified: 0 });
const passage = (n: number, name: string, text = "처음 30분은 무료이다. 그 뒤로 10분마다 500원을 낸다.") => ({ head: "방문객", text, page: null, n, file: file(name) });
const sources = (more: Partial<AnswerSources> = {}): AnswerSources => ({
  name: "내 문서",
  basis: "cited",
  passages: [passage(2, "parking.docx")],
  unfound: ["30"],
  library: { others: [passage(3, "잠긴 파일.txt")], summary: true },
  ...more,
});
const chat = (s?: AnswerSources, asked = "방문객 주차 요금은 어떻게 돼?", content = "10분마다 500원을 냅니다. [2]"): ChatTurn[] => [
  { id: "u", role: "user", content: asked },
  { id: "a", role: "assistant", content, sources: s },
];

describe("a question about where the answer is from", () => {
  it.each([
    "그럼 그 내용은 어느 파일에 있어?", "방금 말한 내용은 어느 문서에 나와?", "어느 파일이야?", "어떤 문서에서 찾았어?", "그건 무슨 파일에 적혀 있어?",
    "그 파일 이름이 뭐야?", "파일 이름 알려줘", "파일명 알려 주세요", "출처가 어디야?", "근거가 뭐야?", "원문 보여줘", "어디에 나와 있어?", "그 내용은 어디에 있어?",
    "앞에서 말한 답은 어느 문서를 보고 한 거야?", "이거 어느 파일에서 나온 내용이에요?", "그 정보가 어떤 자료에 들어 있나요?", "어디서 찾은 거야?", "출처는?",
    "Which file is that in?", "What's the source?", "Where did you find that?", "what document is this from", "Where does it say that?",
  ])("is known: %s", (q) => {
    expect(asksOnlyWhere(q)).toBe(true);
    const reply = whichFile(q, chat(sources()))!;
    expect(reply.content).toContain("- **parking.docx** (업무) [2]");
    expect(reply.sources).toMatchObject({ basis: "cited", passages: [{ n: 2, file: { name: "parking.docx" } }], claim: "10분마다 500원을 냅니다. [2]" });
  });

  it.each([
    "어떤 문서가 있어?", "무슨 파일들이 있어?", "보험 약관은 어느 파일에 있어?", "수당은 어느 문서에 나와?", "보고서는 어느 파일이야?", "본사 주소는 어디에 나와 있어?",
    "다른 문서에도 있어?", "어느 문서가 제일 최근 거야?", "그 문서 요약해 줘", "어디에 있어?", "얼마야?", "프린터는 어디에 있어?", "근거 법령이 뭐야?",
    "확인서는 어느 파일에 있어?", "What does the document say?", "What files are there?", "Where is the office?", "Which file has the lease?",
  ])("is told from another: %s", (q) => expect(whichFile(q, chat(sources()))).toBeNull());

  it("may name what the answer was about", () => {
    for (const q of ["주차 요금은 어느 파일에 있어?", "500원은 어느 문서에 나와?"]) expect(whichFile(q, chat(sources()))?.content).toContain("parking.docx");
    // With more than one file, or none, a search tells more.
    const two = sources({ passages: [passage(1, "a.docx"), passage(2, "b.docx")] });
    for (const s of [two, sources({ basis: "similar" }), sources({ basis: "missing" }), undefined]) expect(whichFile("주차 요금은 어느 파일에 있어?", chat(s))).toBeNull();
  });

  it("lists every file once", () => {
    const { content } = whichFile("어느 파일이야?", chat(sources({ passages: [passage(1, "a.docx"), passage(4, "b.docx"), passage(5, "a.docx")] })))!;
    expect(content).toBe("앞의 답은 이 파일들에서 찾은 내용입니다.\n\n- **a.docx** (업무) [1] [5]\n- **b.docx** (업무) [4]");
  });

  it("does not take a part of a file name for a passage number", () => {
    const { content, sources: s } = whichFile("어느 파일이야?", chat(sources({ passages: [passage(2, "견적[2]_*최종*.docx")] })))!;
    expect(withoutCitations(content)).toContain("견적\\[2\\]\\_\\*최종\\*.docx");
    expect(linkCitations(content, s!).match(/#source-1/g)).toHaveLength(1);
  });

  it("says so when there is no file to show", () => {
    for (const s of [undefined, sources({ basis: "missing" }), sources({ basis: "none", passages: [], fromPicture: true })]) {
      expect(whichFile("어느 파일이야?", chat(s))).toEqual({ content: expect.stringContaining("파일이 없습니다") });
    }
    expect(whichFile("어느 파일이야?", chat(sources({ basis: "similar" })))?.content).toContain("근거 번호가 없습니다");
    // Without an answer before it there is nothing it could be about.
    expect(whichFile("어느 파일이야?", [])).toBeNull();
  });

  it("goes by the reply that worked, when asking again failed", () => {
    const turns = [...chat(sources()), { id: "b", role: "assistant" as const, content: "", error: "x" }];
    expect(whichFile("어느 파일이야?", turns)?.content).toContain("parking.docx");
  });

  it("knows an answer about an attached document", () => {
    const attached = sources({ name: "계약서.pdf", path: "C:\\계약서.pdf", library: undefined, passages: [{ head: "", text: "", page: 1, n: 1 }, { head: "", text: "", page: 2, n: 3 }] });
    const reply = whichFile("어느 파일이야?", chat(attached))!;
    expect(reply.content).toContain("- **계약서.pdf** [1] [3]");
    expect(reply.sources).toMatchObject({ name: "계약서.pdf", path: "C:\\계약서.pdf" });
  });

  it("leaves to the model what is about one attached document itself", () => {
    const attached = chat(sources({ name: "계약서.pdf", library: undefined, passages: [{ head: "", text: "", page: 1, n: 1 }] }));
    for (const q of ["그 내용은 어느 파일에 있어?", "어느 파일이야?", "어떤 문서에서 찾았어?", "출처가 어디야?", "근거가 뭐야?", "파일 이름이 뭐야?", "Which file is that in?", "what document is this from"]) {
      expect(whichFile(q, attached, true)?.content, q).toContain("계약서.pdf");
    }
    for (const q of ["어디에 나와 있어?", "그 내용은 문서 어디에 있어?", "이건 어떤 문서야?", "이거 무슨 파일인가요?", "문서 제목이 뭐야?", "Where does it say that?", "What document is this?", "지체상금은 얼마야?"]) {
      expect(whichFile(q, attached, true), q).toBeNull();
    }
    // Attached after a reply that was about nothing of the kind.
    expect(whichFile("어느 파일이야?", chat(undefined), true)).toBeNull();
  });

  it("can be asked twice, and the next question goes on from the one before", () => {
    const first = chat(sources());
    const reply = whichFile("어느 파일이야?", first)!;
    const turns: ChatTurn[] = [...first, { id: "u2", role: "user", content: "어느 파일이야?" }, { id: "a2", role: "assistant", ...reply }];
    const again = whichFile("출처가 어디야?", turns)!;
    expect(again).toEqual(reply);
    // The text beside it is marked where the answer is from.
    expect(evidence(again.sources!.passages[0], again.sources!.claim!).sentence).toBe(1);
    expect(libraryQuery("얼마야?", turns).question).toBe("방문객 주차 요금은 어떻게 돼? 얼마야?");
  });
});
