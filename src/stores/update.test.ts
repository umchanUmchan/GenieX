import { beforeEach, describe, expect, it, vi } from "vitest";

const updateCheck = vi.fn();
const updateInstall = vi.fn();
vi.mock("../lib/tauri", () => ({
  updateCheck: () => updateCheck(),
  updateInstall: (cb: unknown) => updateInstall(cb),
  appVersion: async () => "0.2.0",
}));

const { useUpdateStore } = await import("./useUpdateStore");
const store = () => useUpdateStore.getState();
const NEW = { version: "0.3.0", currentVersion: "0.2.0", notes: "" };

beforeEach(() => {
  updateCheck.mockReset();
  updateInstall.mockReset();
  useUpdateStore.setState({ phase: "idle", available: null, upToDate: false, dismissed: false, error: null });
});

describe("app updates", () => {
  it("offers a newer version and downloads nothing by itself", async () => {
    updateCheck.mockResolvedValue(NEW);
    await store().check(true);
    expect(store()).toMatchObject({ available: NEW, upToDate: false, phase: "idle" });
    expect(updateInstall).not.toHaveBeenCalled();
  });

  it("says so when this is the latest version", async () => {
    updateCheck.mockResolvedValue(null);
    await store().check();
    expect(store()).toMatchObject({ available: null, upToDate: true });
  });

  it("shows a failed check only when the user asked for it", async () => {
    updateCheck.mockRejectedValue("offline");
    await store().check(true);
    expect(store()).toMatchObject({ error: null, upToDate: false, phase: "idle" });
    await store().check();
    expect(store().error).toBe("offline");
  });

  it("installs once and keeps the offer when it fails", async () => {
    await store().install();
    expect(updateInstall).not.toHaveBeenCalled();
    useUpdateStore.setState({ available: NEW });
    updateInstall.mockRejectedValue("bad signature");
    await Promise.all([store().install(), store().install()]);
    expect(updateInstall).toHaveBeenCalledTimes(1);
    expect(store()).toMatchObject({ available: NEW, error: "bad signature", phase: "idle" });
  });
});
