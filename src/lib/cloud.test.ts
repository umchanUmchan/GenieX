import { describe, expect, it } from "vitest";
import { canDownload, formatBytes, formatJobDate, kindLabel, maskText, statusTone } from "./cloudJobs";
import { consentLines, licenseFor } from "./license";

describe("cloud job helpers", () => {
  it("classifies states", () => {
    expect(statusTone({ state: "SUCCESS", success: true })).toBe("ok");
    expect(statusTone({ state: "FAILED", success: false })).toBe("bad");
    expect(statusTone({ state: "ERROR_CODE", success: false })).toBe("bad");
    expect(statusTone({ state: "OPTIMIZING_MODEL", success: false })).toBe("run");
    expect(statusTone({ state: "", success: false })).toBe("idle");
    expect(canDownload({ success: true })).toBe(true);
    expect(canDownload({ success: false })).toBe(false);
  });

  it("labels kinds and formats sizes and dates", () => {
    expect(kindLabel("compile")).toBe("Compile");
    expect(kindLabel("link")).toBe("Link");
    expect(kindLabel("")).toBe("Job");
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(5 * 1024 ** 3)).toBe("5.0 GB");
    const now = Date.parse("2026-12-18T12:00:00Z");
    expect(formatJobDate("2026-12-18T11:30:00Z", now)).toBe("30 min ago");
    expect(formatJobDate("2026-12-18T07:00:00Z", now)).toBe("5 h ago");
    expect(formatJobDate("2026-12-01T10:00:00", now)).toBe("2026-12-01 10:00");
    expect(formatJobDate("garbage", now)).toBe("garbage");
  });

  it("masks identifiers for demos without losing the shape", () => {
    expect(maskText("jg9x4m2kp")).toBe("jg*****kp");
    expect(maskText("ab")).toBe("**");
    expect(maskText("")).toBe("");
    expect(maskText("Qwen3-4B-Instruct-2507-long-name")).not.toContain("Instruct");
  });
});

describe("license consent", () => {
  const entry = (name: string, extra: object = {}) => ({ id: `x:${name}`, name, publisher: "Pub", ...extra });

  it("knows the common model families and flags conditional licenses", () => {
    expect(licenseFor(entry("Llama 3.2 3B Instruct")).restricted).toBe(true);
    expect(licenseFor(entry("Gemma 4 E2B")).name).toMatch(/Gemma/);
    expect(licenseFor(entry("Qwen3 4B")).restricted).toBe(false);
    expect(licenseFor(entry("Mystery model")).name).toBeNull();
  });

  it("prefers an explicit license field", () => {
    const l = licenseFor(entry("Llama thing", { license: "Apache-2.0" }));
    expect(l.name).toBe("Apache-2.0");
    expect(l.restricted).toBe(false);
    expect(licenseFor(entry("x", { license: "Research-only terms" })).restricted).toBe(true);
  });

  it("always says where the weights come from and what to read", () => {
    const e = entry("Llama 3.2 3B");
    const lines = consentLines(e, licenseFor(e));
    expect(lines[0]).toContain("does not include model weights");
    expect(lines.join(" ")).toContain("Llama Community License");
    expect(lines.join(" ")).toContain("customer demos");
    const unknown = consentLines(entry("Mystery"), licenseFor(entry("Mystery")));
    expect(unknown.join(" ")).toContain("read its license");
  });
});
