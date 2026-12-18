import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogEntry } from "../types/studio";

const get = vi.fn();
const save = vi.fn();
vi.mock("../lib/tauri", async (orig) => ({
  ...(await orig<typeof import("../lib/tauri")>()),
  licenseConsentGet: (...a: unknown[]) => get(...a),
  licenseConsentSave: (...a: unknown[]) => save(...a),
}));

const { useModelStore } = await import("./useModelStore");

const qwen = { id: "gguf:qwen3-0.6b", name: "Qwen3 0.6B", publisher: "Qwen", source: "gguf", kind: "llm", paramsB: 0.6, capabilities: [], note: "" } as unknown as CatalogEntry;
const other = { ...qwen, id: "gguf:other", name: "Other" } as CatalogEntry;
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("license consent gate", () => {
  beforeEach(() => {
    get.mockReset();
    save.mockReset();
    save.mockResolvedValue(undefined);
    useModelStore.setState({ consent: null });
  });

  it("passes silently when the model was accepted before", async () => {
    get.mockResolvedValue({ modelId: qwen.id, license: "Apache-2.0", acceptedAt: "2026-12-01T00:00:00Z" });
    await expect(useModelStore.getState().ensureConsent(qwen)).resolves.toBe(true);
    expect(useModelStore.getState().consent).toBeNull();
    expect(save).not.toHaveBeenCalled();
  });

  it("asks first and downloads nothing when the user cancels", async () => {
    get.mockResolvedValue(null);
    const p = useModelStore.getState().ensureConsent(qwen);
    await flush();
    expect(useModelStore.getState().consent?.entry.id).toBe(qwen.id);
    useModelStore.getState().answerConsent(false);
    await expect(p).resolves.toBe(false);
    expect(save).not.toHaveBeenCalled();
    expect(useModelStore.getState().consent).toBeNull();
  });

  it("records the acceptance with the license name before continuing", async () => {
    get.mockResolvedValue(null);
    const p = useModelStore.getState().ensureConsent(qwen);
    await flush();
    useModelStore.getState().answerConsent(true);
    await expect(p).resolves.toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0]).toBe(qwen.id);
    expect(String(save.mock.calls[0][1])).toMatch(/Apache-2\.0/);
  });

  it("still asks when the record cannot be read", async () => {
    get.mockRejectedValue(new Error("db locked"));
    const p = useModelStore.getState().ensureConsent(qwen);
    await flush();
    expect(useModelStore.getState().consent).not.toBeNull();
    useModelStore.getState().answerConsent(false);
    await expect(p).resolves.toBe(false);
  });

  it("declines the first question when a second one arrives", async () => {
    get.mockResolvedValue(null);
    const first = useModelStore.getState().ensureConsent(qwen);
    await flush();
    const second = useModelStore.getState().ensureConsent(other);
    await expect(first).resolves.toBe(false);
    await flush();
    expect(useModelStore.getState().consent?.entry.id).toBe(other.id);
    useModelStore.getState().answerConsent(true);
    await expect(second).resolves.toBe(true);
  });
});
