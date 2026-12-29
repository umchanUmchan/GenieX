/** Parts of the app that only work on a Snapdragon PC: whether to show them on this one. */
import type { HardwareInfo } from "../types/studio";

/** "dim": shown greyed out and marked, because the user asked to see what this PC cannot use. */
export type Gate = "show" | "hide" | "dim";

/** Nothing is hidden before the PC is probed, so a failed probe cannot take features away. */
export function snapdragonGate(hardware: HardwareInfo | null, showUnsupported: boolean): Gate {
  if (!hardware || hardware.isWosArm64) return "show";
  return showUnsupported ? "dim" : "hide";
}
