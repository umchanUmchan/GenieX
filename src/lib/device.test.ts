import { describe, expect, it } from "vitest";
import type { DxCoreAdapterInfo, HardwareInfo, ModelCatalogEntry, TargetMode } from "../types/studio";
import { deviceChoices, deviceInUse, requestDevice } from "./device";

const adapter = (kind: string): DxCoreAdapterInfo => ({
  name: kind,
  kind,
  isHardware: kind !== "Software",
  supportsCompute: true,
  supportsGraphics: true,
  isDiscreteGpu: kind === "dGPU",
  isIntegratedGpu: kind === "iGPU",
});
const pc = (kinds: string[], isWosArm64 = false) => ({ adapters: kinds.map(adapter), isWosArm64 }) as HardwareInfo;
const models = [
  { id: "qualcomm/Qwen3-4B", category: "aihub" },
  { id: "unsloth/Qwen3-4B-GGUF", category: "gguf" },
] as ModelCatalogEntry[];
const ctx = (hardware: HardwareInfo | null, target: TargetMode = "x64", modelId = "unsloth/Qwen3-4B-GGUF:Q4_0") => ({
  hardware,
  target,
  models,
  modelId,
});

const dell = pc(["iGPU", "Software"]);
const desktop = pc(["iGPU", "dGPU", "Software"]);
const snapdragon = pc(["GPU", "NPU / Compute"], true);

describe("device choices", () => {
  it("lists only what an Intel or AMD PC has", () => {
    expect(deviceChoices(ctx(dell))).toEqual(["auto", "cpu", "igpu"]);
    expect(deviceChoices(ctx(desktop))).toEqual(["auto", "cpu", "dgpu", "igpu"]);
    expect(deviceChoices(ctx(pc(["Software"])))).toEqual(["auto", "cpu"]);
    // An Intel NPU is there, but the engine cannot use it.
    expect(deviceChoices(ctx(pc(["iGPU", "NPU / Compute"])))).not.toContain("npu");
  });

  it("offers the NPU on Snapdragon, and the CPU only for models that can run there", () => {
    expect(deviceChoices(ctx(snapdragon, "wos"))).toEqual(["auto", "npu", "cpu"]);
    expect(deviceChoices(ctx(snapdragon, "wos", "ai-hub-models/Qwen3-4B"))).toEqual(["auto", "npu"]);
    expect(deviceChoices(ctx(snapdragon, "x64"))).toEqual(["auto", "cpu"]);
    expect(deviceChoices(ctx(dell, "wos"))).toEqual(["auto"]);
  });

  it("leaves the device to a remote host", () => {
    expect(deviceChoices(ctx(desktop, "remote"))).toEqual([]);
    expect(deviceInUse("cpu", ctx(desktop, "remote"))).toBe("auto");
    expect(deviceInUse("cpu", ctx(null, "remote"))).toBe("auto");
  });
});

describe("device in use", () => {
  it("keeps a usable choice and treats a missing device as automatic", () => {
    expect(deviceInUse("dgpu", ctx(desktop))).toBe("dgpu");
    // The card was taken out, or the settings came from another PC.
    expect(deviceInUse("dgpu", ctx(dell))).toBe("auto");
  });

  it("does not drop the choice before the hardware is known", () => {
    expect(deviceInUse("cpu", ctx(null))).toBe("cpu");
  });

  it("is decided for each engine and model of a request", () => {
    const store = { device: "cpu" as const, hardware: snapdragon, models };
    expect(requestDevice(store, "wos", "unsloth/Qwen3-4B-GGUF")).toBe("cpu");
    expect(requestDevice(store, "wos", "qualcomm/Qwen3-4B")).toBe("auto");
  });
});
