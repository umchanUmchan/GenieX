import { describe, expect, it } from "vitest";
import type { CloudDevice, CloudJob } from "../types/studio";
import {
  canDownload,
  canImport,
  defaultDevice,
  deviceLabel,
  formatBytes,
  formatJobDate,
  inputRows,
  justFinished,
  kindLabel,
  maskMessage,
  maskText,
  mergeJobs,
  needsShapes,
  parseInputs,
  parseShape,
  statusTone,
} from "./cloudJobs";
import { consentLines, licenseFor } from "./license";

describe("hide names", () => {
  it("masks job ids and saved paths in finished and failed messages", () => {
    expect(maskMessage("Compile job jp4kx93lg failed. Press Why? in its row for the reason.")).toBe(
      "Compile job jp*****lg failed. Press Why? in its row for the reason.",
    );
    expect(maskMessage("Downloaded 48 KB to C:\\Users\\Jane Doe\\AppData\\bundles\\cloud\\jp4kx93lg\\my model.bin")).toBe(
      "Downloaded 48 KB to (path hidden)",
    );
    expect(maskMessage("Imported as job-jp4kx93lg.")).not.toContain("jp4kx93lg");
    expect(maskMessage("Cannot open C:/Users/Jane/model")).toBe("Cannot open (path hidden)");
    expect(maskMessage("See https://aihub.qualcomm.com for help.")).toContain("https://aihub.qualcomm.com");
  });

  it("keeps the reason after a path and masks bare file names", () => {
    const out = maskMessage("C:\\work\\secret\\detector.onnx: not a valid ONNX file. detector.onnx.data is missing.");
    expect(out).toContain("not a valid ONNX file");
    expect(out).not.toContain("secret");
    expect(out).not.toContain("detector");
  });

  it("masks the name in the bridge's sentences about weight files, whatever it looks like", () => {
    const cases = [
      ["The weight file 비밀 고객사 모델.data must be in the same folder as the .onnx file.", "비밀"],
      ["The weight file secretproj_weights must be in the same folder as the .onnx file.", "secretproj"],
      ["This ONNX file points to weights in another folder (../secret-customer/weights.data). Save it again with the weights beside it.", "secret-customer"],
      ["AI Hub cannot combine a .bin weight file with secret plan.encodings. Save the weights as .data instead.", "secret"],
    ];
    for (const [message, secret] of cases) {
      const out = maskMessage(message);
      expect(out).toContain("(name hidden)");
      expect(out).not.toContain(secret);
    }
    const many = maskMessage(
      'AI Hub accepts one weight file named .data or .bin, but this model uses 고객 a, 고객 b. Save it again with onnx.save(model, "model.onnx", location="model.data").',
    );
    expect(many).not.toContain("고객");
    // The example in the app's own advice stays readable.
    expect(many).toContain('"model.onnx"');
  });

  it("masks folders of relative paths", () => {
    expect(maskMessage("Cannot read ../secret-customer/weights.data")).not.toContain("secret");
    expect(maskMessage("Cannot read secret-customer\\weights.data")).not.toContain("secret");
  });

  it("masks job ids that are not on the list and have no digit", () => {
    expect(maskMessage("jgzxwvkqp was not found.")).not.toContain("jgzxwvkqp");
    expect(maskMessage("Job jgoaueiop is not a compile job.")).not.toContain("jgoaueiop");
  });

  it("masks job and file names that are on screen", () => {
    const out = maskMessage("Queued face-detector (face) on AI Hub.", ["face", "face-detector", "a"]);
    expect(out).not.toContain("detector");
    expect(out).not.toContain("face");
    expect(out).toContain("on AI Hub.");
  });

  it("masks the end of the token", () => {
    expect(maskMessage("saved …1234")).toBe("saved …****");
    expect(maskMessage("Token saved (…1234) in the Windows Credential Manager.")).toBe("Token saved (…****) in the Windows Credential Manager.");
  });

  it("leaves ordinary words alone", () => {
    const text = "Connected: 42 devices visible to your account. AI Hub client installed. job(s) judgement";
    expect(maskMessage(text)).toBe(text);
  });
});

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

describe("model conversion helpers", () => {
  const job = (id: string, state: string): CloudJob => ({ id, kind: "link", name: id, device: "d", state, success: state === "SUCCESS", date: "", url: "" });

  it("keeps submitted jobs in the list and reports when they finish", () => {
    const mine = new Set(["a", "b"]);
    const before = [job("a", "LINKING_MODELS"), job("b", "CREATED"), job("other", "CREATED")];
    const after = mergeJobs([job("a", "SUCCESS"), job("other", "SUCCESS")], before, mine);
    expect(after.map((j) => j.id)).toEqual(["b", "a", "other"]);
    expect(justFinished(before, after, mine).map((j) => j.id)).toEqual(["a"]);
    expect(justFinished(after, after, mine)).toEqual([]);
  });

  it("reads shapes the way people write them and refuses open dimensions", () => {
    expect(parseShape("1, 3, 224, 224")).toEqual([1, 3, 224, 224]);
    expect(parseShape("(1,3,)")).toEqual([1, 3]);
    expect(parseShape("1x3x224")).toEqual([1, 3, 224]);
    expect(parseShape("")).toEqual([]);
    for (const bad of ["?, 3", "0, 3", "-1, 3", "1.5", "a"]) expect(parseShape(bad)).toBeNull();
    const rows = inputRows({ inputs: [{ name: "x", shape: [null, 3], dtype: "" }] });
    expect(rows).toEqual([{ name: "x", shape: "?, 3", dtype: "float32" }]);
    expect(parseInputs(rows)).toEqual({ error: expect.stringContaining('"x"') });
    expect(parseInputs([{ ...rows[0], shape: "1, 3" }])).toEqual({ inputs: [{ name: "x", shape: [1, 3], dtype: "float32" }] });
    expect(parseInputs([{ name: " ", shape: "1", dtype: "int8" }])).toHaveProperty("error");
    expect(parseInputs([1, 2].map(() => ({ name: "x", shape: "1", dtype: "int8" })))).toHaveProperty("error");
  });

  it("asks for shapes only when the file cannot give them", () => {
    expect(needsShapes({ kind: "torchscript", inputs: [] })).toBe(true);
    expect(needsShapes({ kind: "onnx", inputs: [{ name: "x", shape: [null], dtype: "float32" }] })).toBe(true);
    expect(needsShapes({ kind: "onnx", inputs: [{ name: "x", shape: [1], dtype: "float32" }] })).toBe(false);
    expect(needsShapes({ kind: "exported", inputs: [] })).toBe(false);
  });

  it("prefers a Snapdragon X Elite PC and offers import only for bundles", () => {
    const dev = (name: string, chipset: string, windows: boolean): CloudDevice => ({ name, os: "11", chipset, hexagon: "v73", windows, fp16: true });
    const list = [dev("phone", "qualcomm-snapdragon-8gen3", false), dev("x2", "qualcomm-snapdragon-x2-elite", true), dev("x", "qualcomm-snapdragon-x-elite", true)];
    expect(defaultDevice(list)?.name).toBe("x");
    expect(defaultDevice(list.slice(0, 2))?.name).toBe("x2");
    expect(defaultDevice([])).toBeUndefined();
    expect(deviceLabel(list[2])).toBe("x (Windows 11 Hexagon v73)");
    expect(canImport({ isZip: true, path: "C:/a/j.zip" })).toBe(true);
    expect(canImport({ isZip: true, path: "C:/a/j.onnx.zip" })).toBe(false);
  });
});

describe("license consent", () => {
  const entry = (name: string, extra: object = {}) => ({ id: `x:${name}`, name, publisher: "Pub", ...extra });

  it("knows the common model families and flags conditional licenses", () => {
    expect(licenseFor(entry("Llama 3.2 3B Instruct")).restricted).toBe(true);
    expect(licenseFor(entry("Gemma 3 4B")).restricted).toBe(true);
    for (const name of ["Gemma 4 E2B", "google/gemma-4-26B-A4B-it", "gemma_4_e4b", "Gemma4-26B"]) {
      expect(licenseFor(entry(name))).toMatchObject({ name: "Apache-2.0", restricted: false });
    }
    for (const name of ["gemma-3-4b-it", "Gemma 4B"]) expect(licenseFor(entry(name)).name).toMatch(/Gemma Terms/);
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
