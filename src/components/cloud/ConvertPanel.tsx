import { ChevronDown, ChevronRight, Cpu, FolderOpen, Plus, Upload, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import {
  defaultDevice,
  deviceKey,
  deviceLabel,
  formatBytes,
  INPUT_DTYPES,
  inputRows,
  maskMessage,
  maskText,
  needsShapes,
  parseInputs,
  stem,
  type InputRow,
} from "../../lib/cloudJobs";
import { aihubConvert, aihubDevices, aihubModelInspect, pickPath } from "../../lib/tauri";
import type { CloudDevice, InstallProgress, ModelInspection, SubmittedJobs } from "../../types/studio";
import { btn, btnPrimary, field } from "../store/ui";

const KIND: Record<ModelInspection["kind"], string> = {
  onnx: "ONNX",
  exported: "PyTorch export",
  torchscript: "TorchScript",
  dlc: "QNN DLC",
};

const select = "bg-canvas border border-line rounded-[4px] px-1.5 py-[3px] text-[11.5px] text-fg outline-none";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
      <span className="w-[92px] shrink-0 text-muted pt-[3px]">{label}</span>
      <div className="flex-1 min-w-[240px] space-y-1.5">{children}</div>
    </div>
  );
}

interface Props {
  ready: boolean;
  busy: string | null;
  hideNames: boolean;
  /** The file and job names on screen, for masking them in messages. */
  onModelNames: (names: string[]) => void;
  run: <T>(key: string, task: () => Promise<T>) => Promise<T | undefined>;
  onProgress: (p: InstallProgress) => void;
  onSubmitted: (s: SubmittedJobs) => void;
}

/** Model file on this PC -> upload -> compile (DLC) -> link (context binary) on the user's AI Hub account. */
export function ConvertPanel({ ready, busy, hideNames, onModelNames, run, onProgress, onSubmitted }: Props) {
  const [path, setPath] = useState("");
  const [model, setModel] = useState<ModelInspection | null>(null);
  /** The file name last chosen, also when it could not be read: the message about it may name it. */
  const [chosen, setChosen] = useState("");
  const [devices, setDevices] = useState<CloudDevice[]>([]);
  const [target, setTarget] = useState("");
  const [output, setOutput] = useState<"context_binary" | "dlc">("context_binary");
  const [name, setName] = useState("");
  const [rows, setRows] = useState<InputRow[]>([]);
  const [advanced, setAdvanced] = useState(false);
  const [qairt, setQairt] = useState("");
  const [compileOptions, setCompileOptions] = useState("");
  const [linkOptions, setLinkOptions] = useState("");
  const [agreed, setAgreed] = useState(false);

  useEffect(() => {
    const files = model ? [name, stem(model.files[0].name), ...model.files.map((f) => f.name)] : [];
    onModelNames(chosen ? [...files, chosen, stem(chosen)] : files);
  }, [model, name, chosen, onModelNames]);

  const locked = busy !== null || !ready;
  const device = devices.find((d) => deviceKey(d) === target);
  const isDlc = model?.kind === "dlc";
  const binary = isDlc || output === "context_binary";
  const shapesNeeded = model !== null && needsShapes(model);
  const original = model ? inputRows(model) : [];
  // Shapes are sent only when they add something: unchanged ones are already in the file.
  const shapesSent = !isDlc && (shapesNeeded || JSON.stringify(rows) !== JSON.stringify(original));
  const parsed = shapesSent ? parseInputs(rows) : { inputs: [] };
  const problem =
    "error" in parsed
      ? parsed.error
      : model?.kind === "torchscript" && rows.length === 0
        ? "TorchScript files do not say what their inputs are: add each input with its shape."
        : null;

  const loadDevices = async () => {
    const list = await run("devices", aihubDevices);
    if (!list) return;
    setDevices(list);
    const first = defaultDevice(list);
    setTarget((t) => (list.some((d) => deviceKey(d) === t) ? t : first ? deviceKey(first) : ""));
  };

  const browse = async () => {
    const picked = await run("inspect", async () => {
      const p = await pickPath("file", "Select a model to convert", ["onnx", "pt2", "pt", "pth", "dlc"]);
      if (!p) return null;
      setChosen(p.split(/[\\/]/).pop() ?? "");
      return { p, m: await aihubModelInspect(p) };
    });
    if (!picked) return;
    setPath(picked.p);
    setModel(picked.m);
    setRows(picked.m.kind === "torchscript" ? [{ name: "", shape: "", dtype: "float32" }] : inputRows(picked.m));
    setName(stem(picked.m.files[0].name));
    // Consent is for the files on screen, so a new file asks again.
    setAgreed(false);
    if (devices.length === 0) await loadDevices();
  };

  const convert = async () => {
    if (!model || !device || "error" in parsed) return;
    const s = await run("convert", () =>
      aihubConvert(
        {
          path,
          device: device.name,
          deviceOs: device.os,
          name,
          output,
          inputs: parsed.inputs,
          qairtVersion: qairt,
          compileOptions: isDlc ? "" : compileOptions,
          linkOptions: binary ? linkOptions : "",
        },
        onProgress,
      ),
    );
    if (!s) return;
    setAgreed(false);
    onSubmitted(s);
  };

  const setRow = (i: number, change: Partial<InputRow>) => setRows((r) => r.map((x, k) => (k === i ? { ...x, ...change } : x)));

  const inputsEditor = (
    <Row label="Inputs">
      {rows.map((r, i) => (
        <div key={i} className="flex flex-wrap gap-1.5">
          <input className={`${field} w-[150px]`} value={r.name} onChange={(e) => setRow(i, { name: e.target.value })} placeholder="name" aria-label={`Input ${i + 1} name`} />
          <input
            className={`${field} w-[170px] ${r.shape.includes("?") ? "border-warn" : ""}`}
            value={r.shape}
            onChange={(e) => setRow(i, { shape: e.target.value })}
            placeholder="1, 3, 224, 224"
            aria-label={`Input ${i + 1} shape`}
          />
          <select className={select} value={r.dtype} onChange={(e) => setRow(i, { dtype: e.target.value })} aria-label={`Input ${i + 1} type`}>
            {INPUT_DTYPES.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
          {model?.kind !== "onnx" && (
            <button className={btn} onClick={() => setRows((x) => x.filter((_, k) => k !== i))} aria-label={`Remove input ${i + 1}`}>
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
      ))}
      {model?.kind !== "onnx" && (
        <button className={btn} onClick={() => setRows((r) => [...r, { name: "", shape: "", dtype: "float32" }])}>
          <Plus className="w-3 h-3" /> Add input
        </button>
      )}
      {model?.kind === "onnx" && shapesNeeded && (
        <p className="m-0 text-[11px] text-muted">The NPU needs fixed shapes: replace each ? with a number.</p>
      )}
    </Row>
  );

  return (
    <section className="rounded-[6px] border border-line bg-pane">
      <header className="px-3 py-2 border-b border-line flex items-center gap-1.5 text-[12px] font-semibold">
        <Cpu className="w-3.5 h-3.5" strokeWidth={1.6} />
        Convert my model for the NPU
      </header>
      <div className="p-3 space-y-3 text-[12px]">
        <Row label="Model file">
          <div className="flex flex-wrap items-center gap-2">
            <button className={model ? btn : btnPrimary} disabled={locked} onClick={() => void browse()}>
              <FolderOpen className="w-3.5 h-3.5" strokeWidth={1.6} />
              {busy === "inspect" ? "Reading..." : model ? "Change" : "Choose file"}
            </button>
            {model ? (
              <span className="font-mono-tabular text-[11.5px] break-all" title={hideNames ? "" : path}>
                {KIND[model.kind]}, {formatBytes(model.bytes)}: {model.files.map((f) => (hideNames ? maskText(f.name) : f.name)).join(" + ")}
              </span>
            ) : (
              <span className="text-[11px] text-muted">
                {!ready && "Finish the two setup steps above first. "}
                Accepts ONNX, PyTorch (.pt2 or TorchScript .pt) and DLC files. Chat models (GGUF, safetensors) are not supported here.
              </span>
            )}
          </div>
        </Row>

        {model && (
          <>
            <Row label="Target device">
              {devices.length > 0 ? (
                <select className={`${select} max-w-full`} value={target} onChange={(e) => setTarget(e.target.value)} disabled={busy !== null} aria-label="Target device">
                  {[true, false].map((win) => {
                    const group = devices.filter((d) => d.windows === win);
                    return group.length ? (
                      <optgroup key={String(win)} label={win ? "Snapdragon PCs" : "Phones and other devices"}>
                        {group.map((d) => (
                          <option key={deviceKey(d)} value={deviceKey(d)}>
                            {deviceLabel(d)}
                          </option>
                        ))}
                      </optgroup>
                    ) : null;
                  })}
                </select>
              ) : (
                <button className={btn} disabled={locked} onClick={() => void loadDevices()}>
                  {busy === "devices" ? "Loading devices..." : "Load devices"}
                </button>
              )}
              {device && !device.fp16 && <p className="m-0 text-[11px] text-warn">This NPU runs quantized models only.</p>}
            </Row>

            {!isDlc && (
              <Row label="Result">
                <select className={select} value={output} onChange={(e) => setOutput(e.target.value as typeof output)} disabled={busy !== null} aria-label="Result">
                  <option value="context_binary">Context binary (.bin): compile, then link</option>
                  <option value="dlc">DLC (.dlc): compile only, link later</option>
                </select>
              </Row>
            )}

            {shapesNeeded && inputsEditor}

            <button
              className="flex items-center gap-1 text-[11.5px] text-muted hover:text-fg cursor-pointer bg-transparent border-0 p-0"
              onClick={() => setAdvanced((a) => !a)}
              aria-expanded={advanced}
            >
              {advanced ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
              Advanced
            </button>
            {advanced && (
              <div className="space-y-3">
                <Row label="Job name">
                  <input className={`${field} w-[280px]`} value={hideNames ? maskText(name) : name} readOnly={hideNames} onChange={(e) => setName(e.target.value)} maxLength={100} aria-label="Job name" />
                </Row>
                {!isDlc && !shapesNeeded && inputsEditor}
                <Row label="QAIRT version">
                  <input className={`${field} w-[120px]`} value={qairt} onChange={(e) => setQairt(e.target.value)} placeholder="default" aria-label="QAIRT version" />
                </Row>
                {!isDlc && (
                  <Row label="Compile options">
                    <input className={`${field} w-full`} value={compileOptions} onChange={(e) => setCompileOptions(e.target.value)} placeholder="--truncate_64bit_io" aria-label="Compile options" />
                  </Row>
                )}
                {binary && (
                  <Row label="Link options">
                    <input
                      className={`${field} w-full`}
                      value={linkOptions}
                      onChange={(e) => setLinkOptions(e.target.value)}
                      placeholder="--qnn_options default_graph_htp_optimizations=O=3"
                      aria-label="Link options"
                    />
                  </Row>
                )}
              </div>
            )}

            <div className="border-t border-line pt-3 space-y-2">
              {problem && <p className="m-0 text-[11.5px] text-warn">{hideNames ? maskMessage(problem) : problem}</p>}
              <label className="flex items-start gap-2 cursor-pointer">
                <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} disabled={busy !== null} className="accent-brand mt-[2px]" />
                <span>
                  Send {model.files.length === 1 ? "this file" : `these ${model.files.length} files`} ({formatBytes(model.bytes)}) to Qualcomm AI Hub.
                  <span className="text-muted"> I have the right to share this model. People in my AI Hub organization can see its jobs.</span>
                </span>
              </label>
              <button className={btnPrimary} disabled={locked || !agreed || !device || problem !== null || !name.trim()} onClick={() => void convert()}>
                <Upload className="w-3.5 h-3.5" strokeWidth={1.6} />
                {busy === "convert" ? "Uploading..." : "Upload and convert"}
              </button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
