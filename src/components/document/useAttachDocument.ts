import { useRef, useState } from "react";
import { attachDocument } from "../../lib/document";
import { documentPick, documentReadBytes, documentReadPath } from "../../lib/tauri";
import { useStudioStore } from "../../stores/useStudioStore";
import type { DocErrorCode } from "../../types/studio";
import type { ChatText } from "../../lib/chatText";

/** A file from the picker has a path; one dropped into the window only has its bytes. */
export type DocumentFile = { name: string; path: string } | File;

export interface DocumentProblem {
  code: DocErrorCode;
  file: DocumentFile;
}

const MAX_BYTES = 50 * 1024 * 1024;

export function useAttachDocument(t: ChatText) {
  const [reading, setReading] = useState<string | null>(null);
  const [problem, setProblem] = useState<DocumentProblem | null>(null);
  /** The newest file wins: an earlier one may take long to read. */
  const ticket = useRef(0);
  const picking = useRef(false);
  const { setDocument, appendLog } = useStudioStore();

  async function read(file: DocumentFile, password?: string) {
    const mine = ++ticket.current;
    setProblem(null);
    setReading(file.name);
    const path = "path" in file ? file.path : undefined;
    // A file read by its path fails before it is opened only when it is gone.
    let code: DocErrorCode | null = path === undefined ? "broken" : "missing";
    try {
      let result;
      if (path !== undefined) result = await documentReadPath(path, password);
      else if ((file as File).size > MAX_BYTES) result = { document: null, error: "tooBig" as const };
      else result = await documentReadBytes(await (file as File).arrayBuffer(), password);
      if (mine !== ticket.current) return;
      code = result.error;
      if (result.document) {
        setDocument(attachDocument(file.name, result.document, path));
        appendLog("attachment", `Document read: ${result.document.blocks.length} blocks, ${result.document.chars} characters`);
      }
    } catch (err) {
      if (mine !== ticket.current) return;
      appendLog("attachment", `Cannot read the document: ${String(err)}`);
    }
    setReading(null);
    if (code) setProblem({ code, file });
  }

  async function pick() {
    if (picking.current) return;
    picking.current = true;
    try {
      const file = await documentPick(t.documentPickTitle, t.documentFilter);
      if (file) await read(file);
    } catch (err) {
      appendLog("attachment", `File picker failed: ${String(err)}`);
    } finally {
      picking.current = false;
    }
  }

  function cancel() {
    ticket.current++;
    setReading(null);
    setProblem(null);
  }

  return { reading, problem, read, pick, cancel };
}
