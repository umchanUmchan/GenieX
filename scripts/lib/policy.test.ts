import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script helpers
import { attributionFor, evaluate, forbiddenReason, needsNote, nsiFiles } from "./policy.mjs";

describe("license policy", () => {
  it("accepts permissive licenses and OR choices", () => {
    expect(evaluate("MIT").ok).toBe(true);
    expect(evaluate("MIT OR Apache-2.0").ok).toBe(true);
    expect(evaluate("MIT/Apache-2.0").ok).toBe(true);
    expect(evaluate("(MIT OR Apache-2.0) AND Unicode-3.0").ok).toBe(true);
    expect(evaluate("Apache-2.0 WITH LLVM-exception").ok).toBe(true);
    expect(evaluate("GPL-3.0-only OR MIT").ok).toBe(true);
  });

  it("rejects copyleft, unknown and missing licenses", () => {
    expect(evaluate("GPL-3.0-only").ok).toBe(false);
    expect(evaluate("AGPL-3.0-or-later").reason).toContain("copyleft");
    expect(evaluate("LGPL-2.1-or-later").ok).toBe(false);
    expect(evaluate("MIT AND GPL-2.0+").ok).toBe(false);
    expect(evaluate("Some-Custom-License").ok).toBe(false);
    expect(evaluate("").ok).toBe(false);
    expect(evaluate(undefined).reason).toBe("no license declared");
  });

  it("accepts IJG but records the attribution it requires", () => {
    expect(evaluate("(MIT OR Apache-2.0) AND IJG").ok).toBe(true);
    expect(attributionFor("(MIT OR Apache-2.0) AND IJG")[0]).toContain("Independent JPEG Group");
    expect(attributionFor("MIT")).toEqual([]);
    expect(attributionFor("IJGX")).toEqual([]);
  });

  it("flags weak copyleft for the notices only when it is the sole option", () => {
    expect(evaluate("MPL-2.0").ok).toBe(true);
    expect(needsNote("MPL-2.0")).toBe(true);
    expect(needsNote("MIT OR MPL-2.0")).toBe(false);
    expect(needsNote("MIT")).toBe(false);
  });
});

describe("files that must not ship", () => {
  it("catches QAIRT, Genie and Hexagon runtime files", () => {
    for (const p of [
      "C:\\x\\QnnHtp.dll", "libQnnHtpV73Skel.so", "bin/QnnSystem.dll", "libQnnHtpV73.cat", "Genie.dll",
      "libGenie.so", "libcalculator_skel.so", "hexagon-v73/x.bin", "geniex.exe", "dir/geniex-bench.exe",
    ]) {
      expect(forbiddenReason(p), p).not.toBeNull();
    }
  });

  it("lets ordinary app files through", () => {
    for (const p of ["geniex-studio.exe", "WebView2Loader.dll", "THIRD_PARTY_NOTICES.md", "icons/icon.ico", "uninstall.exe", "qnn-notes.md"]) {
      expect(forbiddenReason(p), p).toBeNull();
    }
  });

  it("extracts file paths from NSIS File lines", () => {
    const nsi = [
      'File "C:\\build\\geniex-studio.exe"',
      '  File /a "/oname=THIRD_PARTY_NOTICES.md" "C:\\build\\THIRD_PARTY_NOTICES.md"',
      "!define X 1",
      'File "C:\\build\\QnnHtp.dll"',
    ].join("\r\n");
    const files = nsiFiles(nsi);
    expect(files).toContain("C:\\build\\geniex-studio.exe");
    expect(files).toContain("THIRD_PARTY_NOTICES.md");
    expect(files.filter((f: string) => forbiddenReason(f))).toEqual(["C:\\build\\QnnHtp.dll"]);
  });
});
