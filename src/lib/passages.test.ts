import { describe, expect, it } from "vitest";
import type { DocBlock, DocContent } from "../types/studio";
import { attachDocument, passageText, terms } from "./document";

/**
 * "내 문서" cuts documents in Rust (`src-tauri/src/library/passages.rs`), and a single attached
 * document is cut here. Both check this file, so that a passage has the same place in both. To
 * write it anew after a change: `pnpm vitest run passages -u`, then `cargo test`.
 */
const text = (text: string, page: number | null = null): DocBlock => ({ kind: "text", text, page });
const heading = (text: string, page: number | null = null): DocBlock => ({ kind: "heading", text, page });
const table = (rows: string[][], page: number | null = null): DocBlock => ({ kind: "table", rows, page });

const long = "갑은 2027. 2. 1. 까지 잔금을 지급한다. 을은 이를 확인하고 3.5% 이자를 더한다! Is it so? 네。 그렇다. ";

const DOCUMENTS: Record<string, DocBlock[]> = {
  "계약서.hwpx": [
    heading("임대차 계약서", 1),
    heading("제1장 총칙", 1),
    heading("제1조 (목적)", 1),
    text("이 계약은 사무실의 임대차에 관한 것이다.", 1),
    text(long.repeat(9), 2),
    heading("제2조 (금액)", 2),
    text("아래 금액은 부가세를 뺀 것이다.", 2),
    text("(단위: 만 원)", 2),
    table([["구분", "금액", "비고"], ...Array.from({ length: 40 }, (_, i) => [`${i + 1}월 임대료`, `${(i + 1) * 1540},000`, "매월 말일까지 지급한다"])], 3),
    heading("끝에 남은 제목", 4),
  ],
  "목차.docx": [heading("차례"), heading("하나"), heading("둘"), heading("셋"), text("본문"), heading("넷"), heading("다섯"), heading("여섯")],
  "제목 없는 글.v2.txt": [text("이 줄은 여든 자가 넘으므로 제목이 될 수 없다. ".repeat(4)), text("한\n줄\n\n씩"), text("가".repeat(1300)), text("😀 이모지와 ＡＢＣ 전각. ".repeat(30))],
  "표만.pdf": [table([["이름", "전화"], ["김하나", "02-123-4567"]], 1), table([["머리만"]], 2), text("짧은 끝말", 2)],
  "한 줄.md": [text("한 줄뿐인 문서 GX-200 v1.2.3, 1,234.50원...")],
  "빈 것.txt": [],
  "decomposed.txt": [text("한글 자모와 Café"), text("End.\u00a0Next one.\u3000셋째 문장. 넷째")],
};

const content = (blocks: DocBlock[]): DocContent => ({ blocks, pages: null, chars: 0, hiddenChars: 0, incomplete: false, unreadPages: [] });

describe("passages", () => {
  const made = Object.entries(DOCUMENTS).map(([name, blocks]) => {
    const { title, passages } = attachDocument(name, content(blocks));
    return { name, blocks, title, passages, terms: passages.flatMap((p) => terms(`${p.head} ${passageText(p)}`)) };
  });

  it("are cut as the app does it for a folder", async () => {
    await expect(`${JSON.stringify(made, null, 1)}\n`).toMatchFileSnapshot("../../src-tauri/tests/fixtures/passages.json");
  });
});
