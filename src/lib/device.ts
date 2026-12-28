/** Which part of the PC runs the model: what this PC can offer, and what a request may ask for. */
import type { ComputeDevice, HardwareInfo, ModelCatalogEntry, TargetMode } from "../types/studio";
import { canonicalModelName } from "./storeLogic";

/** Qualcomm AI Hub bundles are compiled for the NPU; GenieX ignores any other device for them. */
function npuOnly(models: ModelCatalogEntry[], modelId: string): boolean {
  const key = (id: string) => canonicalModelName(id.split(":")[0]).toLowerCase();
  return models.some((m) => m.category === "aihub" && key(m.id) === key(modelId));
}

export interface DeviceContext {
  hardware: HardwareInfo | null;
  target: TargetMode;
  models: ModelCatalogEntry[];
  modelId: string;
}

/** The choices that work here, "auto" first. Empty for a remote host, which decides this itself. */
export function deviceChoices({ hardware, target, models, modelId }: DeviceContext): ComputeDevice[] {
  if (target === "remote") return [];
  const out: ComputeDevice[] = ["auto"];
  const adapters = hardware?.adapters ?? [];
  if (target === "x64") {
    out.push("cpu");
    if (adapters.some((a) => a.isDiscreteGpu)) out.push("dgpu");
    if (adapters.some((a) => a.isIntegratedGpu)) out.push("igpu");
  } else if (hardware?.isWosArm64) {
    if (adapters.some((a) => a.isHardware && a.kind.includes("NPU"))) out.push("npu");
    if (!npuOnly(models, modelId)) out.push("cpu");
  }
  return out;
}

/** The saved choice, or "auto" while this PC, engine or model cannot use it. */
export function deviceInUse(saved: ComputeDevice, ctx: DeviceContext): ComputeDevice {
  // Not probed yet: keep the choice, the engine refuses what it cannot do.
  if (!ctx.hardware && ctx.target !== "remote") return saved;
  return deviceChoices(ctx).includes(saved) ? saved : "auto";
}

/** `deviceInUse` for a request, read from the studio store. */
export function requestDevice(
  s: { device: ComputeDevice; hardware: HardwareInfo | null; models: ModelCatalogEntry[] },
  target: TargetMode,
  modelId: string,
): ComputeDevice {
  return deviceInUse(s.device, { hardware: s.hardware, models: s.models, target, modelId });
}
