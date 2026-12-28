import { describe, expect, it } from "vitest";
import css from "../index.css?raw";
import { shownTheme } from "./theme";

/** The variables of one theme block in index.css. */
function colors(theme: string): Record<string, string> {
  const block = css.slice(css.indexOf(`[data-theme="${theme}"] {`)).split("}")[0];
  return Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6})/g)].map((m) => [m[1], m[2]]));
}

function contrast(a: string, b: string): number {
  const light = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe("theme", () => {
  it("follows Windows only when asked to", () => {
    expect([shownTheme("system", true), shownTheme("system", false)]).toEqual(["light", "dark"]);
    expect([shownTheme("dark", true), shownTheme("light", false)]).toEqual(["dark", "light"]);
  });

  it("defines the same colors in both themes", () => {
    expect(Object.keys(colors("light")).length).toBeGreaterThan(10);
    expect(Object.keys(colors("light")).sort()).toEqual(Object.keys(colors("dark")).sort());
  });

  it("keeps light text readable on every light background", () => {
    const c = colors("light");
    for (const bg of ["--bg-canvas", "--bg-rail", "--bg-pane", "--bg-elevated"]) {
      for (const text of ["--fg-primary", "--fg-muted", "--fg-faint", "--accent-qcom", "--accent-npu", "--status-ok", "--status-warn", "--status-danger"]) {
        expect(contrast(c[text], c[bg]), `${text} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(contrast("#ffffff", c["--accent-qcom"])).toBeGreaterThanOrEqual(4.5);
  });
});
