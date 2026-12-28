import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script without types
import { appVersion, manifest } from "../../scripts/release-files.mjs";

const file = (key: string, arch: string) => ({ key, name: `GenieX-Studio_0.2.0_${arch}-setup.exe`, signature: "sig" });
const both = [file("windows-x86_64", "x64"), file("windows-aarch64", "arm64")];
const make = (files: object[]) => manifest({ version: "0.2.0", notes: "", date: "2026-12-28T00:00:00Z", files });

describe("release files", () => {
  it("has one version in every file that carries it", () => {
    expect(appVersion(".")).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("points both kinds of PC at their own installer", () => {
    const m = make(both);
    expect(m.platforms["windows-aarch64"].url).toBe(
      "https://github.com/umchanUmchan/GenieX/releases/download/v0.2.0/GenieX-Studio_0.2.0_arm64-setup.exe",
    );
    expect(m.platforms["windows-x86_64"].url).toContain("_x64-setup.exe");
  });

  it("refuses an incomplete release", () => {
    expect(() => make(both.slice(0, 1))).toThrow("windows-aarch64");
    expect(() => make([both[0], { ...both[1], signature: "" }])).toThrow("incomplete");
  });
});
