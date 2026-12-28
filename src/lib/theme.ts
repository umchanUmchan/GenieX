import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { Theme } from "../types/studio";

const LIGHT = "(prefers-color-scheme: light)";

export function shownTheme(theme: Theme, systemIsLight: boolean): "dark" | "light" {
  if (theme === "system") return systemIsLight ? "light" : "dark";
  return theme;
}

/** Shows `theme` and, for "system", follows Windows until the returned function is called. */
export function applyTheme(theme: Theme): () => void {
  const system = window.matchMedia(LIGHT);
  const show = () => {
    document.documentElement.dataset.theme = shownTheme(theme, system.matches);
  };
  show();
  // The title bar belongs to Windows; null hands it back to the Windows setting.
  if (isTauri()) {
    getCurrentWindow()
      .setTheme(theme === "system" ? null : theme)
      .catch((err) => console.warn("window theme", err));
  }
  system.addEventListener("change", show);
  return () => system.removeEventListener("change", show);
}
