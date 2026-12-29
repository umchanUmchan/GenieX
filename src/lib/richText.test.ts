import { expect, it } from "vitest";
import { fileNameFor, toBlocks, toMailHtml, toPlainText } from "./richText";

const reply = `## 계약 요약

중도금은 **15,400,000원**이고 *10일* 안에 냅니다. 5~10만 원, 20~30만 원

1. 첫째
2. 둘째
   - 안쪽

| 구분 | 금액 |
|---|---|
| 잔금 | 11,550,000원 |

> 인용

\`\`\`
a < b
\`\`\``;

it("knows headings, lists, tables and formatting", () => {
  const b = toBlocks(reply);
  expect(b.map((x) => x.kind)).toEqual(["heading", "text", "item", "item", "item", "table", "quote", "code"]);
  expect(b[1]).toMatchObject({ runs: [{ text: "중도금은 " }, { text: "15,400,000원", bold: true }, {}, { italic: true }, {}] });
  expect(b.slice(2, 5)).toMatchObject([
    { number: 1, level: 0 },
    { number: 2, level: 0 },
    { number: null, level: 1 },
  ]);
});

it("reads without Markdown signs as plain text", () => {
  const text = toPlainText(toBlocks(reply));
  expect(text).toContain("중도금은 15,400,000원이고 10일 안에 냅니다. 5~10만 원, 20~30만 원");
  expect(text).toContain("1. 첫째\n2. 둘째\n  - 안쪽\n\n구분\t금액\n잔금\t11,550,000원");
  expect(text).not.toMatch(/\*\*|##|\|/);
});

it("carries nothing active into a mail", () => {
  const html = toMailHtml(
    toBlocks(`<img src=x onerror=alert(1)> [여기](javascript:alert(1)) ![그림](https://a.example/x.png) [사이트](https://a.example/?q="><b>)\n\n<script>x</script>`),
  );
  expect(html).not.toMatch(/<(img|script|a)\b/i);
  // Where a link goes can be read.
  expect(html).toContain("사이트 (https://a.example/");
  expect(toMailHtml(toBlocks(reply))).toMatch(/<table .*<th [^>]*>구분<\/th>.*<td [^>]*>11,550,000원<\/td>/);
});

it("names the file after the heading or the question", () => {
  expect(fileNameFor(toBlocks(reply), "질문")).toBe("계약 요약.docx");
  expect(fileNameFor(toBlocks("답"), '계약금/잔금은 "얼마"인가요?')).toBe("계약금 잔금은 얼마 인가요.docx");
  expect(fileNameFor([], " . ")).toBe("GenieX.docx");
});
