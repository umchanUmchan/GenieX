import { beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, loadSettings, saveSettings } from "../lib/settings";
import type { HardwareInfo } from "../types/studio";

let snapdragon = false;
vi.mock("../lib/tauri", async (original) => ({
  ...(await original<typeof import("../lib/tauri")>()),
  fetchHardwareInfo: async () => ({ isWosArm64: snapdragon, adapters: [] }) as unknown as HardwareInfo,
}));

/** The store as it is after a start on this PC, with what is in the storage now. */
async function start(onSnapdragon: boolean) {
  snapdragon = onSnapdragon;
  vi.resetModules();
  const { useStudioStore } = await import("./useStudioStore");
  return useStudioStore;
}

const localStorage = () => (globalThis as unknown as { window: { localStorage: Storage } }).window.localStorage;

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) },
  });
});

it("starts without thinking on a PC and with it on Snapdragon", async () => {
  for (const onSnapdragon of [false, true]) {
    const store = await start(onSnapdragon);
    await store.getState().refreshHardware();
    expect(store.getState().enableThink).toBe(onSnapdragon);
  }
});

it("turns a saved thinking off once on a plain PC, as 0.4.2 saved it for everyone", async () => {
  saveSettings({ ...DEFAULT_SETTINGS, enableThink: true });
  let store = await start(false);
  await store.getState().refreshHardware();
  expect(store.getState().enableThink).toBe(false);
  expect(loadSettings().enableThink).toBe(false);

  // Turned on again by hand: it stays on from now on.
  store.getState().setEnableThink(true);
  store = await start(false);
  await store.getState().refreshHardware();
  expect(store.getState().enableThink).toBe(true);
});

it("has nothing to turn off on a new install, or after a choice made in this version", async () => {
  let store = await start(false);
  store.getState().setEnableThink(true);
  await store.getState().refreshHardware();
  expect(store.getState().enableThink).toBe(true);
  store = await start(false);
  await store.getState().refreshHardware();
  expect(store.getState().enableThink).toBe(true);
});

it("leaves it on for Snapdragon, which has it on anyway", async () => {
  saveSettings({ ...DEFAULT_SETTINGS, enableThink: true });
  const store = await start(true);
  await store.getState().refreshHardware();
  expect(store.getState().enableThink).toBe(true);
});

it("keeps what was saved in this version, on either PC", async () => {
  localStorage().setItem("geniex-studio.think-reset.v1", "done");
  for (const onSnapdragon of [false, true]) {
    for (const enableThink of [true, false]) {
      saveSettings({ ...DEFAULT_SETTINGS, enableThink });
      const store = await start(onSnapdragon);
      await store.getState().refreshHardware();
      expect(store.getState().enableThink).toBe(enableThink);
    }
  }
});

it("still finds the default of the PC when another setting was saved first", async () => {
  const store = await start(true);
  store.getState().setTheme("light");
  await store.getState().refreshHardware();
  expect(store.getState().enableThink).toBe(true);
  expect(loadSettings().enableThink).toBe(true);
});

it("does not undo a choice made before the PC is known, or when it is looked at again", async () => {
  const store = await start(true);
  store.getState().setEnableThink(false);
  await store.getState().refreshHardware();
  await store.getState().refreshHardware();
  expect(store.getState().enableThink).toBe(false);
});
