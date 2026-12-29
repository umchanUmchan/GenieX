import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import { expect, it } from "vitest";
import { REMARK_PLUGINS } from "./markdown";

const html = (text: string) => renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: REMARK_PLUGINS }, text));

it("keeps ranges written with one tilde", () => {
  expect(html("1일 5~10만 원, 3일 기준 15~30만 원")).toBe("<p>1일 5~10만 원, 3일 기준 15~30만 원</p>");
});

it("still strikes out text between two tildes", () => {
  expect(html("~~지운 글~~")).toBe("<p><del>지운 글</del></p>");
});
