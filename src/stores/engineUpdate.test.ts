import { beforeEach, describe, expect, it, vi } from "vitest";

const engineVersions = vi.fn();
const geniexUpdate = vi.fn();
vi.mock("../lib/tauri", () => ({
  engineVersions: () => engineVersions(),
  geniexUpdate: (cb: unknown) => geniexUpdate(cb),
}));

const { useEngineUpdateStore } = await import("./useEngineUpdateStore");
const { useStudioStore } = await import("./useStudioStore");
const store = () => useEngineUpdateStore.getState();
const OLD = { current: "0.13.0", latest: "0.14.0", newer: true, error: null };
const refreshRuntime = vi.fn(async () => {});
const refreshCatalog = vi.fn(async () => {});

beforeEach(() => {
  engineVersions.mockReset();
  geniexUpdate.mockReset();
  refreshRuntime.mockClear();
  useStudioStore.setState({ refreshRuntime, refreshCatalog });
  useEngineUpdateStore.setState({ geniex: null, aihub: null, phase: "idle", dismissed: false, error: null });
});

describe("engine updates", () => {
  it("offers a newer GenieX CLI and installs nothing by itself", async () => {
    engineVersions.mockResolvedValue({ geniex: OLD, aihub: null });
    await store().check(true);
    expect(store()).toMatchObject({ geniex: OLD, aihub: null, phase: "idle", error: null });
    expect(geniexUpdate).not.toHaveBeenCalled();
  });

  it("shows a failed lookup only when the user asked for it", async () => {
    engineVersions.mockResolvedValue({ geniex: { ...OLD, latest: null, newer: false, error: "offline" }, aihub: null });
    await store().check(true);
    expect(store().error).toBeNull();
    await store().check();
    expect(store().error).toBe("offline");
  });

  it("updates once, then shows the installed version and rescans the engine", async () => {
    await store().updateGeniex();
    expect(geniexUpdate).not.toHaveBeenCalled();
    useEngineUpdateStore.setState({ geniex: OLD });
    geniexUpdate.mockResolvedValue("0.14.0");
    await Promise.all([store().updateGeniex(), store().updateGeniex()]);
    expect(geniexUpdate).toHaveBeenCalledTimes(1);
    expect(store()).toMatchObject({ geniex: { current: "0.14.0", newer: false }, phase: "idle", error: null });
    expect(refreshRuntime).toHaveBeenCalledTimes(1);
  });

  it("keeps the offer and rescans when the update fails", async () => {
    useEngineUpdateStore.setState({ geniex: OLD });
    geniexUpdate.mockRejectedValue("checksum mismatch");
    await store().updateGeniex();
    expect(store()).toMatchObject({ geniex: OLD, phase: "idle", error: "checksum mismatch" });
    expect(refreshRuntime).toHaveBeenCalledTimes(1);
  });
});
