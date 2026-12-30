import { useEffect } from "react";
import { create } from "zustand";
import {
  libraryAddFolder,
  libraryClear,
  libraryPauseFolder,
  libraryRemoveFolder,
  libraryRetry,
  libraryStatus,
  libraryUseBattery,
} from "../lib/tauri";
import type { FolderProblem, LibraryStatus } from "../types/studio";

interface LibraryState {
  /** Null until it was read for the first time. */
  status: LibraryStatus | null;
  /** Why the folder picked last was not added. */
  folderProblem: FolderProblem | null;
  /** The last thing that did not work, as the app gives it. */
  error: string | null;
  /** With `look` the folders are looked at for new and changed files too. */
  refresh: (look?: boolean) => Promise<void>;
  /** True when a folder was added. `title` is that of the dialog. */
  addFolder: (title: string) => Promise<boolean>;
  removeFolder: (id: number) => Promise<void>;
  pauseFolder: (id: number, paused: boolean) => Promise<void>;
  clear: () => Promise<void>;
  /** Forgets what went wrong. */
  dismiss: () => void;
  retry: () => Promise<void>;
  goOnWithBattery: () => Promise<void>;
}

/** What the user told the app about "내 문서", and how far it is. The search itself is in the app. */
export const useLibraryStore = create<LibraryState>((set, get) => {
  async function change(work: () => Promise<unknown>) {
    set({ error: null, folderProblem: null });
    try {
      await work();
    } catch (err) {
      set({ error: String(err).replace(/^Error: /, "") });
    }
    await get().refresh();
  }
  let picking = false;

  return {
    status: null,
    folderProblem: null,
    error: null,
    refresh: async (look = false) => {
      try {
        set({ status: await libraryStatus(look) });
      } catch (err) {
        set({ error: String(err).replace(/^Error: /, "") });
      }
    },
    addFolder: async (title) => {
      if (picking) return false;
      picking = true;
      let added = false;
      await change(async () => {
        const { path, problem } = await libraryAddFolder(title);
        set({ folderProblem: problem });
        added = path !== null && problem === null;
      });
      picking = false;
      return added;
    },
    removeFolder: (id) => change(() => libraryRemoveFolder(id)),
    pauseFolder: (id, paused) => change(() => libraryPauseFolder(id, paused)),
    clear: () => change(libraryClear),
    dismiss: () => set({ error: null, folderProblem: null }),
    retry: () => change(libraryRetry),
    goOnWithBattery: () => change(libraryUseBattery),
  };
});

/** Keeps the status fresh while `on`, and looks for changed files at the start. */
export function useLibraryStatus(on: boolean): LibraryStatus | null {
  const refresh = useLibraryStore((s) => s.refresh);
  useEffect(() => {
    if (!on) return;
    void refresh(true);
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 1500);
    return () => clearInterval(timer);
  }, [on, refresh]);
  return useLibraryStore((s) => s.status);
}
