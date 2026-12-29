import { describe, expect, it } from "vitest";
import { loopCut } from "./replyLoop";

describe("reply loops", () => {
  it("keeps the text up to the first repeat", () => {
    const start = "이 그림에는 글자가 있습니다. ";
    const unit = "**“ZE BRA 4271”**이라고 읽는 ";
    const text = start + unit.repeat(20) + unit.slice(0, 7);
    const cut = loopCut(text)!;
    expect(cut).toBeGreaterThanOrEqual(start.length);
    expect(text.slice(0, cut)).toContain("ZE BRA 4271");
    expect(cut).toBeLessThanOrEqual(start.length + unit.length + 7);
  });

  it("cuts at the first repeat even when a letter in between came out garbled", () => {
    const unit = "푸른 고래가 바다를 헤엄친다\n";
    const text = unit.repeat(9) + unit.replace("다\n", "да\n") + unit.repeat(20);
    expect(text.slice(0, loopCut(text)!)).toBe(unit);
  });

  it("stops a short phrase after about ten repeats", () => {
    const text = "후아유는 정해진 단어가 " + "**“후아유”**라는 단어를 ".repeat(10);
    expect(text.slice(0, loopCut(text)!).match(/라는/g)).toHaveLength(1);
  });

  it("stops a single short word that goes on and on", () => {
    for (const word of ["흑백의 ", "고래 ", "바다, "]) {
      const text = "이 사진에는 " + word.repeat(300);
      expect(text.slice(0, loopCut(text)!).length).toBeLessThan(30);
    }
  });

  it("leaves a word that was asked for 100 times, and rows of code", () => {
    for (const text of ["사랑해 ".repeat(100), "null, ".repeat(300), "<td></td>".repeat(200), "하하 ".repeat(300)]) {
      expect(loopCut(text)).toBeNull();
    }
  });

  it("finds a loop of whole paragraphs", () => {
    const unit = "저는 **대형 언어 모델**입니다.  \n**Qwen**라는 이름으로 알려져 있으며, **Alibaba**에서 개발했습니다.  \n\n";
    expect(loopCut("안녕하세요!\n" + unit.repeat(6))).not.toBeNull();
    expect(loopCut("안녕하세요!\n" + unit.repeat(3))).toBeNull();
  });

  it("leaves ordinary repetition alone", () => {
    const list = Array.from({ length: 60 }, (_, i) => `- item number ${i} costs ${i * 7} won\n`).join("");
    const table = "| Name | Price |\n|" + "-".repeat(400) + "|\n";
    for (const text of ["", "short", list, table, "0, ".repeat(300), "=".repeat(500), "하하 ".repeat(30)]) {
      expect(loopCut(text)).toBeNull();
    }
  });
});
