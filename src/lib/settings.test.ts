import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, loadSettings, saveSettings, settingsChanged } from "./settings";

function memory(initial?: string) {
  const data = new Map<string, string>();
  const store = {
    getItem: (k: string) => data.get(k) ?? initial ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
  return { store, raw: () => [...data.values()].join("") };
}

describe("saved settings", () => {
  it("restores what was saved", () => {
    const { store } = memory();
    const mine = { ...DEFAULT_SETTINGS, temperature: 0.2, contextLength: 8192, ttsEnabled: true, drawerCollapsed: false };
    saveSettings(mine, store);
    expect(loadSettings(store)).toEqual(mine);
  });

  it("replaces only the damaged values", () => {
    const { store } = memory(
      JSON.stringify({ temperature: 7, contextLength: 5000, powerMode: "turbo", enableThink: "no", ttsEnabled: true, activeModelId: "" }),
    );
    expect(loadSettings(store)).toEqual({ ...DEFAULT_SETTINGS, ttsEnabled: true });
  });

  it("falls back to the defaults without readable storage", () => {
    expect(loadSettings(null)).toEqual(DEFAULT_SETTINGS);
    for (const bad of ["{not json", "null", "[]", "3"]) {
      expect(loadSettings(memory(bad).store)).toEqual(DEFAULT_SETTINGS);
    }
    const blocked = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("full"); } };
    expect(loadSettings(blocked)).toEqual(DEFAULT_SETTINGS);
    expect(() => saveSettings(DEFAULT_SETTINGS, blocked)).not.toThrow();
  });

  it("writes nothing but the listed fields", () => {
    const { store, raw } = memory();
    saveSettings({ ...DEFAULT_SETTINGS, token: "secret-value", pin: "123456" } as typeof DEFAULT_SETTINGS, store);
    expect(raw()).not.toMatch(/secret-value|123456/);
  });

  it("notices a changed field", () => {
    expect(settingsChanged(DEFAULT_SETTINGS, { ...DEFAULT_SETTINGS })).toBe(false);
    expect(settingsChanged(DEFAULT_SETTINGS, { ...DEFAULT_SETTINGS, enableThink: false })).toBe(true);
  });
});
