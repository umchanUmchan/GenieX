import { FolderOpen, Play, Trash2, WandSparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { convertProblem, sizeText, sourceProblem, TOOL_DOWNLOAD, TOOL_ON_DISK, type Quant } from "../../lib/ggufConvert";
import { ggufInspect, ggufToolRemove, ggufToolStatus, pickPath } from "../../lib/tauri";
import { useModelStore } from "../../stores/useModelStore";
import { useStudioStore } from "../../stores/useStudioStore";
import type { GgufConvertResult, GgufToolStatus, SourceModel } from "../../types/studio";
import { Block } from "./Block";
import { btn, btnPrimary, field } from "./ui";

const errText = (err: unknown) => String(err).replace(/^Error: /, "");

/** A fine-tuned model (the folder a training tool saved) into a GGUF this app can chat with. */
export function ConvertGguf() {
  const ko = useStudioStore((s) => s.language === "ko");
  const busy = useModelStore((s) => s.transfer !== null);
  const loading = useModelStore((s) => s.loadingKey !== null);
  const { convertGguf, dismissNotice, loadId } = useModelStore.getState();
  const [path, setPath] = useState("");
  const [model, setModel] = useState<SourceModel | null>(null);
  const [name, setName] = useState("");
  const [quant, setQuant] = useState<Quant>("q4_0");
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<GgufConvertResult | null>(null);
  const [tool, setTool] = useState<GgufToolStatus | null>(null);
  const asked = useRef("");

  const refreshTool = () => void ggufToolStatus().then(setTool, () => setTool(null));
  useEffect(refreshTool, [busy]);

  async function look(folder: string) {
    const wanted = folder.trim();
    asked.current = wanted;
    setModel(null);
    setMade(null);
    setError(null);
    // The result of the last folder would look like an answer about this one.
    dismissNotice();
    if (!wanted) return;
    try {
      const found = await ggufInspect(wanted);
      // Another folder may have been picked meanwhile.
      if (asked.current !== wanted) return;
      setModel(found);
      setName(found.name);
    } catch (err) {
      if (asked.current === wanted) setError(convertProblem(errText(err), ko));
    }
  }

  async function browse() {
    try {
      const folder = await pickPath("folder", ko ? "추가 학습한 모델 폴더 고르기" : "Select the fine-tuned model folder", []);
      if (!folder) return;
      setPath(folder);
      await look(folder);
    } catch (err) {
      setError(errText(err));
    }
  }

  async function removeTool() {
    try {
      await ggufToolRemove();
    } catch (err) {
      setError(errText(err));
    }
    refreshTool();
  }

  const problem = model ? sourceProblem(model, ko) : null;
  const size = (q: Quant) => (model ? ` · ${ko ? "약 " : "about "}${sizeText(q === "q4_0" ? model.q4Bytes : model.q8Bytes)}` : "");

  return (
    <Block title={ko ? "내가 추가 학습한 모델을 GGUF로 바꾸기" : "Turn My Fine-Tuned Model into GGUF"} icon={<WandSparkles size={14} className="text-npu" />}>
      <p className="text-muted leading-[1.5]">
        {ko
          ? "학습 도구가 저장한 폴더(config.json과 .safetensors)를 고르면 이 앱에서 대화할 수 있는 GGUF로 바꿉니다. 모델은 이 PC 밖으로 나가지 않습니다."
          : "Pick the folder your training tool saved (config.json and .safetensors) to get a GGUF you can chat with in this app. The model never leaves this PC."}
      </p>
      <div className="flex gap-1.5">
        <input
          className={`${field} flex-1`}
          value={path}
          onChange={(e) => setPath(e.target.value)}
          onBlur={() => path.trim() !== asked.current && void look(path)}
          onKeyDown={(e) => e.key === "Enter" && void look(path)}
          placeholder="C:\models\my-finetuned-model"
          aria-label={ko ? "모델 폴더" : "Model folder"}
          disabled={busy}
        />
        <button className={btn} disabled={busy} onClick={() => void browse()}>
          <FolderOpen size={12} /> {ko ? "폴더 고르기" : "Browse"}
        </button>
      </div>

      {model?.modelType && (
        <p className="text-[11.5px] text-muted">
          <span className="font-mono-tabular text-fg">{model.modelType}</span>
          {model.sizeBytes > 0 && ` · ${sizeText(model.sizeBytes)}`}
          {model.vision && (ko ? " · 사진도 봄" : " · sees pictures")}
        </p>
      )}
      {(problem ?? error) && <p className="text-[11.5px] text-warn leading-[1.5] break-words">{problem ?? error}</p>}

      {model && !problem && (
        <div className="flex flex-wrap items-center gap-2">
          <input
            className={`${field} w-56`}
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-label={ko ? "새 모델 이름" : "New model name"}
            disabled={busy}
          />
          <select
            value={quant}
            onChange={(e) => setQuant(e.target.value as Quant)}
            aria-label={ko ? "크기" : "Size"}
            disabled={busy}
            className="bg-canvas border border-line rounded-[4px] px-1.5 py-[3px] text-[11.5px] text-fg outline-none"
          >
            <option value="q4_0">{(ko ? "작고 빠르게 (Q4_0, 추천)" : "Small and fast (Q4_0, recommended)") + size("q4_0")}</option>
            <option value="q8_0">{(ko ? "더 정확하게 (Q8_0)" : "More accurate (Q8_0)") + size("q8_0")}</option>
          </select>
          <button
            className={btnPrimary}
            disabled={busy}
            onClick={() => {
              setMade(null);
              void convertGguf(path, name, quant).then((r) => r && setMade(r));
            }}
          >
            {ko ? "GGUF로 바꾸기" : "Convert"}
          </button>
          {made && !busy && (
            <button className={btn} disabled={loading} onClick={() => void loadId(made.id, made.label, made.id)}>
              <Play size={12} /> {ko ? `${made.label} 불러오기` : `Load ${made.label}`}
            </button>
          )}
        </div>
      )}

      {model && !problem && /[^\x20-\x7e]/.test(name) && (
        <p className="text-[11.5px] text-warn">
          {ko ? "이름에는 영문, 숫자와 . _ -만 쓸 수 있습니다. 다른 글자는 빠집니다." : "The name can only have English letters, digits and . _ -. Other characters are left out."}
        </p>
      )}

      {tool && !tool.ready && !busy && (
        <p className="text-[11px] text-muted">
          {ko
            ? `처음 한 번만 변환 도구(Python 포함)를 약 ${TOOL_DOWNLOAD} 내려받습니다. 이 앱 안에서만 쓰고 디스크를 약 ${TOOL_ON_DISK} 차지합니다.`
            : `The first time, this downloads the converter with its own Python, about ${TOOL_DOWNLOAD}. Only this app uses it, and it takes about ${TOOL_ON_DISK} on disk.`}
        </p>
      )}
      {tool?.onDisk && !busy && (
        <button className={btn} onClick={() => void removeTool()}>
          <Trash2 size={12} /> {ko ? `변환 도구 지우기 (약 ${TOOL_ON_DISK})` : `Delete the converter (about ${TOOL_ON_DISK})`}
        </button>
      )}
    </Block>
  );
}
