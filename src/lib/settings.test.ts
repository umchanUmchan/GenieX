import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, loadSettings, saveSettings, settingsChanged, systemLanguage, thinkIsSaved } from "./settings";

function memory(initial?: string) {
  const data = new Map<string, string>();
  const store = {
    getItem: (k: string) => data.get(k) ?? initial ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
  return { store, raw: () => [...data.values()].join("") };
}

describe("language", () => {
  it("is Korean only on a Korean system until the user picks one", () => {
    expect(["ko", "ko-KR", "KO-kr"].map(systemLanguage)).toEqual(["ko", "ko", "ko"]);
    expect(["en-US", "ja-JP", "kok-IN", ""].map(systemLanguage)).toEqual(["en", "en", "en", "en"]);
  });
  it("keeps the picked language and ignores an unknown one", () => {
    const { store } = memory();
    for (const language of ["ko", "en"] as const) {
      saveSettings({ ...DEFAULT_SETTINGS, language }, store);
      expect(loadSettings(store).language).toBe(language);
    }
    expect(loadSettings(memory(JSON.stringify({ language: "fr" })).store).language).toBe(DEFAULT_SETTINGS.language);
  });
});

describe("theme", () => {
  it("stays dark until another one is picked, and ignores an unknown one", () => {
    const { store } = memory();
    expect(loadSettings(store).theme).toBe("dark");
    for (const theme of ["light", "system", "dark"] as const) {
      saveSettings({ ...DEFAULT_SETTINGS, theme }, store);
      expect(loadSettings(store).theme).toBe(theme);
    }
    expect(loadSettings(memory(JSON.stringify({ theme: "pink" })).store).theme).toBe("dark");
  });
});

describe("compute device", () => {
  it("is automatic until one is picked, and ignores an unknown one", () => {
    const { store } = memory();
    expect(loadSettings(store).device).toBe("auto");
    for (const device of ["cpu", "dgpu", "igpu", "npu", "auto"] as const) {
      saveSettings({ ...DEFAULT_SETTINGS, device }, store);
      expect(loadSettings(store).device).toBe(device);
    }
    expect(loadSettings(memory(JSON.stringify({ device: "tpu" })).store).device).toBe("auto");
  });
});

describe("thinking first", () => {
  it("is off on a fresh install and keeps what an earlier version saved", () => {
    const { store } = memory();
    expect([loadSettings(store).enableThink, thinkIsSaved(store)]).toEqual([false, false]);
    for (const enableThink of [true, false]) {
      saveSettings({ ...DEFAULT_SETTINGS, enableThink }, store);
      expect([loadSettings(store).enableThink, thinkIsSaved(store)]).toEqual([enableThink, true]);
    }
    expect(thinkIsSaved(memory(JSON.stringify({ enableThink: "no" })).store)).toBe(false);
  });
});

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
    expect(settingsChanged(DEFAULT_SETTINGS, { ...DEFAULT_SETTINGS, enableThink: true })).toBe(true);
  });
});
