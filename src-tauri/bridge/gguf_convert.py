"""Turns a fine-tuned chat model (Hugging Face safetensors folder) into GGUF.

Runs llama.cpp's own converter, which lies next to this file (see gguf-converter.md), and adds
three things to it:

- Q4_0 in one pass. The converter itself stops at 8 bits, and going through a 16-bit file would
  need several times the disk space. The embedding and output tables stay at 8 bits.
- Code inside the model folder is never run. The converter would allow a tokenizer to bring its own.
- Nothing is looked up online.

Usage: gguf_convert.py <model folder> <out folder> <file stem> <q4_0|q8_0>
       gguf_convert.py --check
The last line is a JSON object: {"files": [...], "warning": ...} or {"error": ..., "detail": ...}.
"""

import json
import logging
import os
import sys
from pathlib import Path

for _name in ("HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE", "HF_HUB_DISABLE_TELEMETRY"):
    os.environ[_name] = "1"

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE / "gguf-py")]


class Refused(Exception):
    """`code` is what the app turns into words."""

    def __init__(self, code, detail=""):
        super().__init__(detail or code)
        self.code = code
        self.detail = detail


# Set for the second try of a tokenizer that llama.cpp did not recognise, see `convert`.
tokenizer_as_saved = False


def never_run_model_code():
    """Every `from_pretrained` the converter uses, with the model's own code switched off."""
    import transformers

    for name in ("AutoTokenizer", "AutoConfig", "AutoProcessor", "AutoImageProcessor", "AutoFeatureExtractor", "AutoModel"):
        try:
            cls = getattr(transformers, name)
            original = cls.from_pretrained
        except (AttributeError, ImportError):  # needs a package that is not installed, so it cannot run either
            continue

        def guarded(*args, _original=original, _name=name, **kwargs):
            kwargs["trust_remote_code"] = False
            if _name == "AutoTokenizer" and tokenizer_as_saved:
                return transformers.PreTrainedTokenizerFast.from_pretrained(*args, **kwargs)
            return _original(*args, **kwargs)

        cls.from_pretrained = guarded


def as_q4_0(model_class, gguf):
    """Makes `model_class` write its weight tables as Q4_0 where it would write Q8_0."""
    original = model_class.tensor_force_quant
    q4_0 = gguf.GGMLQuantizationType.Q4_0
    keep = [
        getattr(gguf.MODEL_TENSOR, n)
        for n in ("TOKEN_EMBD", "PER_LAYER_TOKEN_EMBD", "OUTPUT", "ALTUP_ROUTER", "LAUREL_L", "LAUREL_R")
        if hasattr(gguf.MODEL_TENSOR, n)
    ]

    def force(self, name, new_name, bid, n_dims):
        wanted = original(self, name, new_name, bid, n_dims)
        if not isinstance(wanted, bool) or n_dims < 2:
            return wanted
        if wanted is False and self._tensor_requires_f32(new_name, bid, n_dims):
            return wanted
        if any(self.match_model_tensor_name(new_name, key, bid) for key in keep):
            return wanted
        return q4_0

    model_class.tensor_force_quant = force


def convert(model_dir, out_dir, stem, quant):
    global tokenizer_as_saved
    never_run_model_code()
    import gguf
    import torch
    from conversion import ModelBase, ModelType, get_model_architecture, get_model_class

    def export(model_type, ftype, path, q4=False):
        hparams = ModelBase.load_hparams(model_dir, False)
        arch = get_model_architecture(hparams, model_type)
        try:
            model_class = get_model_class(arch, mmproj=model_type == ModelType.MMPROJ)
        except NotImplementedError as e:
            raise Refused("arch", str(arch)) from e
        if q4:
            as_q4_0(model_class, gguf)
        model = model_class(model_dir, ftype, path)
        if q4:
            label = model.gguf_writer.add_file_type
            model.gguf_writer.add_file_type = lambda _: label(gguf.LlamaFileType.MOSTLY_Q4_0)
        model.write()
        if not path.is_file():
            raise Refused("no-output")

    files, warning = [], None
    config = json.loads((model_dir / "config.json").read_text(encoding="utf-8"))
    with torch.inference_mode():
        out = out_dir / f"{stem}-{quant.upper()}.gguf"
        q4 = quant == "q4_0"
        try:
            export(ModelType.TEXT, gguf.LlamaFileType.MOSTLY_Q8_0, out, q4)
        except NotImplementedError as e:
            # transformers 5 rebuilds some older tokenizers by its own rules (HyperCLOVA X SEED).
            # tokenizer.json has the rules the model was trained with.
            if "pre-tokenizer was not recognized" not in str(e) or not (model_dir / "tokenizer.json").is_file():
                raise
            logging.info("reading the tokenizer as it was saved")
            tokenizer_as_saved = True
            export(ModelType.TEXT, gguf.LlamaFileType.MOSTLY_Q8_0, out, q4)
        files.append(out.name)
        if config.get("vision_config"):
            # Without this part the model still chats, it just cannot see.
            # The app and GenieX both look for this name beside the model.
            part = out_dir / "mmproj.gguf"
            try:
                export(ModelType.MMPROJ, gguf.LlamaFileType.MOSTLY_F16, part)
                files.append(part.name)
            except Exception as e:  # noqa: BLE001
                logging.exception("the picture part could not be converted")
                part.unlink(missing_ok=True)
                warning = f"vision: {e}"
    return {"files": files, "warning": warning}


def explain(e):
    """The app's word for what went wrong, and the original message for the log."""
    text = f"{type(e).__name__}: {e}"
    if isinstance(e, Refused):
        return {"error": e.code, "detail": e.detail}
    if "trust_remote_code" in text:
        return {"error": "own-code", "detail": text}
    if "pre-tokenizer was not recognized" in text:
        return {"error": "tokenizer", "detail": text}
    if isinstance(e, (MemoryError,)) or "not enough memory" in text.lower():
        return {"error": "memory", "detail": text}
    if isinstance(e, OSError) and e.errno == 28:
        return {"error": "disk", "detail": text}
    if isinstance(e, OSError) and ("DLL" in text or "WinError 126" in text):
        return {"error": "vc-runtime", "detail": text}
    return {"error": "failed", "detail": text}


def main(argv):
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    try:
        if argv == ["--check"]:
            never_run_model_code()
            import conversion  # noqa: F401
            import torch

            result = {"files": [], "warning": None, "torch": torch.__version__}
        else:
            model_dir, out_dir, stem, quant = argv
            if quant not in ("q4_0", "q8_0"):
                raise Refused("failed", f"unknown precision {quant}")
            result = convert(Path(model_dir), Path(out_dir), stem, quant)
    except Exception as e:  # noqa: BLE001
        if not isinstance(e, Refused):
            logging.exception("conversion failed")
        result = explain(e)
    sys.stderr.flush()
    print(json.dumps(result), flush=True)
    return 1 if "error" in result else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
