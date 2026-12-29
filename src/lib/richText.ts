/** A reply as formatted text for a mail or a Word file, instead of its Markdown. */
import type { PhrasingContent, Root, RootContent } from "mdast";
import remarkParse from "remark-parse";
import { unified } from "unified";
import type { WordBlock, WordRun } from "../types/studio";
import { REMARK_PLUGINS } from "./markdown";

const parser = unified().use(remarkParse).use(REMARK_PLUGINS);

type Marks = Omit<WordRun, "text">;

function runs(nodes: PhrasingContent[], marks: Marks = {}): WordRun[] {
  return nodes.flatMap((n): WordRun[] => {
    switch (n.type) {
      case "text":
        return [{ ...marks, text: n.value }];
      case "inlineCode":
        return [{ ...marks, code: true, text: n.value }];
      case "strong":
        return runs(n.children, { ...marks, bold: true });
      case "emphasis":
        return runs(n.children, { ...marks, italic: true });
      case "delete":
        return runs(n.children, { ...marks, strike: true });
      case "break":
        return [{ ...marks, text: "\n" }];
      case "link": {
        // The address is written out: a link that hides where it goes is not for a mail.
        const inside = runs(n.children, marks);
        const shown = inside.map((r) => r.text).join("");
        const same = n.url.replace(/^mailto:/, "") === shown || n.url.startsWith("#");
        return same ? inside : [...inside, { ...marks, text: ` (${n.url})` }];
      }
      case "image":
        return [{ ...marks, text: n.alt ?? "" }];
      case "html":
        return /^<br\s*\/?>$/i.test(n.value) ? [{ ...marks, text: "\n" }] : [{ ...marks, text: n.value }];
      default:
        return "children" in n ? runs(n.children as PhrasingContent[], marks) : [];
    }
  });
}

export function toBlocks(markdown: string): WordBlock[] {
  const out: WordBlock[] = [];
  let lists = 0;
  const walk = (nodes: RootContent[], level: number, quote: boolean) => {
    for (const n of nodes) {
      if (n.type === "heading") out.push({ kind: "heading", level: Math.min(n.depth, 3), runs: runs(n.children) });
      else if (n.type === "paragraph") out.push({ kind: quote ? "quote" : "text", runs: runs(n.children) });
      else if (n.type === "code") out.push({ kind: "code", runs: [{ text: n.value }] });
      else if (n.type === "html") out.push({ kind: "text", runs: [{ text: n.value }] });
      else if (n.type === "blockquote") walk(n.children, level, true);
      else if (n.type === "table") {
        out.push({ kind: "table", rows: n.children.map((r) => r.children.map((c) => runs(c.children))) });
      } else if (n.type === "list") {
        const list = ++lists;
        n.children.forEach((item, i) => {
          const [first, ...rest] = item.children;
          const paragraph = first?.type === "paragraph";
          out.push({
            kind: "item",
            level: Math.min(level, 8),
            list,
            number: n.ordered ? (n.start ?? 1) + i : null,
            runs: [
              ...(typeof item.checked === "boolean" ? [{ text: item.checked ? "☑ " : "☐ " }] : []),
              ...(paragraph ? runs(first.children) : []),
            ],
          });
          walk(paragraph ? rest : item.children, level + 1, quote);
        });
      }
    }
  };
  walk((parser.parse(markdown) as Root).children, 0, false);
  return out;
}

const textOf = (r: WordRun[]) => r.map((x) => x.text).join("");

export function toPlainText(blocks: WordBlock[]): string {
  let text = "";
  blocks.forEach((b, i) => {
    const before = blocks[i - 1];
    // Items of a list stay together; everything else has an empty line before it.
    if (before) text += before.kind === "item" && b.kind === "item" ? "\n" : "\n\n";
    if (b.kind === "table") text += b.rows.map((row) => row.map(textOf).join("\t")).join("\n");
    else if (b.kind === "item") text += `${"  ".repeat(b.level)}${b.number === null ? "-" : `${b.number}.`} ${textOf(b.runs)}`;
    else text += textOf(b.runs);
  });
  return text;
}

const escape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/\n/g, "<br>");

function runsHtml(list: WordRun[]): string {
  return list
    .map((r) => {
      let h = escape(r.text);
      if (r.code) h = `<span style="font-family:Consolas,monospace">${h}</span>`;
      if (r.strike) h = `<s>${h}</s>`;
      if (r.italic) h = `<i>${h}</i>`;
      return r.bold ? `<b>${h}</b>` : h;
    })
    .join("");
}

/**
 * Simple HTML with the styles on each element: mail programs drop style sheets, and each of them
 * indents real lists in its own way.
 */
export function toMailHtml(blocks: WordBlock[]): string {
  const p = (style: string, html: string) => `<p style="margin:0 0 ${style}">${html}</p>`;
  return blocks
    .map((b, i) => {
      if (b.kind === "table") {
        const cell = (tag: string, r: WordRun[]) =>
          `<${tag} style="border:1px solid #bfc4cc;padding:4px 8px;text-align:left${tag === "th" ? ";background:#eef0f4" : ""}">${runsHtml(r)}</${tag}>`;
        const rows = b.rows.map((r, y) => `<tr>${r.map((c) => cell(y ? "td" : "th", c)).join("")}</tr>`).join("");
        return `<table style="border-collapse:collapse;margin:0 0 12px">${rows}</table>`;
      }
      if (b.kind === "item") {
        const gap = blocks[i + 1]?.kind === "item" ? 4 : 12;
        return p(`${gap}px ${b.level * 20 + 8}px`, `${b.number === null ? "•" : `${b.number}.`} ${runsHtml(b.runs)}`);
      }
      if (b.kind === "heading") return p(`8px;font-size:${[20, 18, 16][b.level - 1]}px`, `<b>${runsHtml(b.runs)}</b>`);
      if (b.kind === "code") return p("12px;font-family:Consolas,monospace;white-space:pre-wrap", runsHtml(b.runs));
      if (b.kind === "quote") return p("12px;padding-left:10px;border-left:3px solid #bfc4cc", runsHtml(b.runs));
      return p("12px", runsHtml(b.runs));
    })
    .join("");
}

/** A file name from what the text is about; Windows does not take some characters. */
export function fileNameFor(blocks: WordBlock[], fallback: string): string {
  const heading = blocks.find((b) => b.kind === "heading");
  const name = (heading && "runs" in heading ? textOf(heading.runs) : fallback)
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40)
    .replace(/[. ]+$/, "");
  return `${name || "GenieX"}.docx`;
}
