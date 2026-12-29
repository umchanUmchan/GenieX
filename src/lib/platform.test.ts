import { describe, expect, it } from "vitest";
import type { HardwareInfo } from "../types/studio";
import { snapdragonGate } from "./platform";

const pc = (isWosArm64: boolean) => ({ isWosArm64 }) as HardwareInfo;

describe("Snapdragon-only parts", () => {
  it("shows them on a Snapdragon PC, whatever the checkbox says", () => {
    expect(snapdragonGate(pc(true), false)).toBe("show");
    expect(snapdragonGate(pc(true), true)).toBe("show");
  });

  it("hides them elsewhere, or greys them out when asked for", () => {
    expect(snapdragonGate(pc(false), false)).toBe("hide");
    expect(snapdragonGate(pc(false), true)).toBe("dim");
  });

  it("hides nothing while the PC is unknown", () => {
    expect(snapdragonGate(null, false)).toBe("show");
  });
});
