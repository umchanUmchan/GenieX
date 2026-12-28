"""GenieX Studio bridge to the Qualcomm AI Hub Workbench client (`qai-hub`).

Runs inside the app's isolated virtual environment, never the user's own Python.
The client reads its API token from ~/.qai_hub/client.ini; the app points HOME at
a private, short-lived directory before starting this script, so the token is not
written into the user's real profile.

Usage: aihub_jobs.py check | devices | list <limit> | detail <job_id>
                     | download <job_id> <out_dir>
                     | inspect <model_path> | submit <request.json> | link <request.json>
`inspect` only reads the local file: no token, no network. `submit` uploads the model.
Prints exactly one JSON object as its last line: the result, or {"error": "..."}.
"""
import json
import mmap
import os
import re
import shutil
import sys
import tempfile
import zipfile


def emit(obj, code=0):
    sys.stdout.write("\n" + json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()
    sys.exit(code)


def fail(message):
    emit({"error": str(message)[:500]}, 2)


hub = None


def load_client():
    global hub
    try:
        import qai_hub
    except Exception as exc:  # ImportError, or a broken install
        fail("The qai-hub client is not installed in the bridge environment (%s)." % exc)
    hub = qai_hub


def explain(exc):
    # The client draws some messages inside a text box; keep only the words.
    text = " ".join(re.sub("[\u2500-\u257f|]+", " ", str(exc)).split())
    low = text.lower()
    if "401" in low or "unauthor" in low or "api token" in low or "api_token" in low or "credentials" in low:
        return "AI Hub rejected the API token. Check it in AI Hub: Account, Settings, API Token."
    if "connection" in low or "timed out" in low or "resolve" in low or "ssl" in low:
        return "Could not reach AI Hub (%s). Check the network or proxy." % text[:160]
    return text[:400]


def kind_of(job):
    jt = getattr(job, "job_type", None)
    if jt is None:
        jt = getattr(job, "_job_type", None)
    name = getattr(jt, "name", None) or str(jt or "")
    return name.split(".")[-1].lower()


def status_of(job):
    # A job summary (what the bulk listing returns) carries `status`; a full Job has `get_status()`.
    st = getattr(job, "status", None)
    if st is None or callable(st):
        st = job.get_status()
    code = getattr(st, "code", None)
    state = getattr(code, "name", None) or str(code if code is not None else getattr(st, "state", ""))
    return state.split(".")[-1], bool(getattr(st, "success", False))


def describe(job):
    state, ok = status_of(job)
    date = getattr(job, "date", None)
    # Summaries have `device_name` (a string); full jobs have `device.name`.
    device = getattr(job, "device_name", None) or getattr(getattr(job, "device", None), "name", "") or ""
    return {
        "id": str(getattr(job, "job_id", "")),
        "kind": kind_of(job),
        "name": str(getattr(job, "name", "") or ""),
        "device": str(device),
        "state": state,
        "success": ok,
        "date": date.isoformat() if hasattr(date, "isoformat") else str(date or ""),
        "url": str(getattr(job, "url", "") or ""),
    }


def cmd_check():
    devices = hub.get_devices()
    emit({"ok": True, "devices": len(devices)})


def _stamp(job):
    date = getattr(job, "date", None)
    try:
        return date.timestamp()
    except Exception:
        return 0.0


def list_jobs(limit):
    """Compile and link jobs, newest first.

    The real client (checked against qai-hub 0.61) has no `get_jobs`: bulk listing is
    `get_job_summaries(offset, limit, creator, state, type, project)`. Older clients
    exposed `get_jobs`, which is still tried when `get_job_summaries` is absent.
    """
    if hasattr(hub, "get_job_summaries"):
        job_type = getattr(hub, "JobType", None)
        found = []
        for name in ("COMPILE", "LINK"):
            wanted = getattr(job_type, name, None)
            try:
                found.extend(hub.get_job_summaries(limit=limit, type=wanted) if wanted is not None else hub.get_job_summaries(limit=limit))
            except TypeError:
                found.extend(hub.get_job_summaries(limit=limit))
        seen, unique = set(), []
        for job in found:
            key = str(getattr(job, "job_id", id(job)))
            if key not in seen:
                seen.add(key)
                unique.append(job)
        unique.sort(key=_stamp, reverse=True)
        return unique
    try:
        return list(hub.get_jobs(limit=limit))
    except TypeError:
        return list(hub.get_jobs())


def cmd_list(limit):
    jobs = list_jobs(limit)
    rows = []
    for job in jobs:
        if kind_of(job) in ("compile", "link"):
            rows.append(describe(job))
        if len(rows) >= limit:
            break
    emit({"jobs": rows})


def get_job(job_id):
    if not re.fullmatch(r"[A-Za-z0-9_\-]{3,64}", str(job_id)):
        fail("That is not a valid job id.")
    return hub.get_job(job_id)


def show_progress():
    # Off by default (`configure --no-verbose`); the app reads the percentages of the bars.
    if hasattr(hub, "set_verbose"):
        hub.set_verbose(True)


def cmd_detail(job_id):
    """One job with the reason it failed, which the bulk listing does not carry."""
    job = get_job(job_id)
    row = describe(job)
    status = job.get_status()
    row["message"] = str(getattr(status, "message", "") or "")[:2000]
    row["options"] = str(getattr(job, "options", "") or "")
    emit({"job": row})


def cmd_download(job_id, out_dir):
    job = get_job(job_id)
    state, ok = status_of(job)
    if not ok:
        fail("Job %s has not finished successfully (state: %s)." % (job_id, state))
    model = job.get_target_model()
    os.makedirs(out_dir, exist_ok=True)
    # Without an extension the client adds the real one (.bin, .dlc, .onnx.zip, ...).
    target = os.path.join(out_dir, job_id)
    show_progress()
    saved = model.download(target)
    path = str(saved or target)
    if not os.path.exists(path):
        fail("The download finished but the file is missing.")
    emit({"path": os.path.abspath(path), "bytes": os.path.getsize(path)})


# ---- devices --------------------------------------------------------------------


def attribute(attrs, prefix):
    return next((a[len(prefix):] for a in attrs if a.startswith(prefix)), "")


def cmd_devices():
    """Devices a context binary can be built for: the QNN framework on a Hexagon NPU."""
    rows = []
    for d in hub.get_devices():
        attrs = d.attributes
        attrs = [attrs] if isinstance(attrs, str) else list(attrs)
        hexagon = attribute(attrs, "hexagon:")
        if "framework:qnn" not in attrs or not hexagon:
            continue
        rows.append({
            "name": d.name,
            "os": str(d.os),
            "chipset": attribute(attrs, "chipset:"),
            "hexagon": hexagon,
            "windows": "os:windows" in attrs,
            "fp16": "htp-supports-fp16:true" in attrs,
        })
    rows.sort(key=lambda r: (not r["windows"], r["name"].lower(), r["os"]))
    emit({"devices": rows})


# ---- reading a local model file ---------------------------------------------------

ONNX_DTYPES = {
    1: "float32", 2: "uint8", 3: "int8", 4: "uint16", 5: "int16",
    6: "int32", 7: "int64", 9: "bool", 10: "float16",
}


class BadModel(Exception):
    """The file cannot be converted; the text is shown to the user as it is."""


def varint(buf, pos, end):
    value = shift = 0
    while True:
        if pos >= end or shift > 63:
            raise ValueError("truncated varint")
        byte = buf[pos]
        pos += 1
        value |= (byte & 0x7F) << shift
        if not byte & 0x80:
            return value, pos
        shift += 7


def fields(buf, pos, end):
    """Protobuf fields in buf[pos:end]: (number, varint value) or (number, (start, stop))."""
    while pos < end:
        key, pos = varint(buf, pos, end)
        number, wire = key >> 3, key & 7
        if wire == 0:
            value, pos = varint(buf, pos, end)
            yield number, value
            continue
        if wire == 2:
            size, pos = varint(buf, pos, end)
        elif wire in (1, 5):
            size = 8 if wire == 1 else 4
        else:
            raise ValueError("unknown wire type")
        if number == 0 or pos + size > end:
            raise ValueError("field runs past the end")
        yield number, (pos, pos + size)
        pos += size


def pick(buf, span, number):
    return [v for n, v in fields(buf, *span) if n == number]


def text_of(buf, span):
    return bytes(buf[span[0]:span[1]]).decode("utf-8", "replace")


def onnx_input(buf, span):
    """ValueInfoProto -> name, shape (None for a dynamic dimension) and dtype."""
    name = "".join(text_of(buf, v) for v in pick(buf, span, 1))
    dtype, shape = "", []
    for type_proto in pick(buf, span, 2):
        for tensor in pick(buf, type_proto, 1):
            dtype = ONNX_DTYPES.get(next(iter(pick(buf, tensor, 1)), 0), "")
            for shape_proto in pick(buf, tensor, 2):
                for dim in pick(buf, shape_proto, 1):
                    size = next(iter(pick(buf, dim, 1)), 0)
                    shape.append(size if 0 < size < 2 ** 31 else None)
    return {"name": name, "shape": shape, "dtype": dtype}


def onnx_external_files(buf):
    """Names in every `external_data` entry: StringStringEntryProto{key: "location"}."""
    marker, names, pos = b"\x0a\x08location\x12", set(), 0
    while True:
        pos = buf.find(marker, pos)
        if pos < 0:
            return sorted(names)
        pos += len(marker)
        size, start = varint(buf, pos, len(buf))
        names.add(text_of(buf, (start, min(start + size, len(buf)))))


def read_onnx(path):
    if os.path.getsize(path) == 0:
        raise BadModel("This file is empty.")
    with open(path, "rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as buf:
        try:
            graphs = pick(buf, (0, len(buf)), 7)
            if len(graphs) != 1:
                raise ValueError("no graph")
            values, weights = [], set()
            for number, value in fields(buf, *graphs[0]):
                if number == 11:
                    values.append(onnx_input(buf, value))
                elif number == 5:
                    weights.update(text_of(buf, v) for v in pick(buf, value, 8))
            external = onnx_external_files(buf)
        except (ValueError, TypeError):
            raise BadModel("This is not a valid ONNX file. It may be damaged or only partly downloaded.")
    # Old exporters list the weights as inputs too.
    return [v for v in values if v["name"] not in weights], external


def onnx_companions(path, external):
    """Files that must travel with the .onnx. AI Hub takes one .data or .bin, and one .encodings."""
    folder = os.path.dirname(path)
    found = []
    for name in external:
        # A model file must not be able to pull unrelated files of this PC into the upload.
        if name in ("", ".", "..") or re.search(r"[\\/:]", name):
            raise BadModel("This ONNX file points to weights in another folder (%s). Save it again with the weights beside it." % name[:120])
        if not os.path.isfile(os.path.join(folder, name)):
            raise BadModel("The weight file %s must be in the same folder as the .onnx file." % name[:120])
        found.append(name)
    if len(found) > 1 or (found and not found[0].endswith((".data", ".bin"))):
        raise BadModel(
            "AI Hub accepts one weight file named .data or .bin, but this model uses %s. Save it again with "
            'onnx.save(model, "model.onnx", save_as_external_data=True, all_tensors_to_one_file=True, '
            'location="model.data").' % ", ".join(n[:60] for n in found[:3])
        )
    encodings = os.path.splitext(os.path.basename(path))[0] + ".encodings"
    if os.path.isfile(os.path.join(folder, encodings)):
        if found and found[0].endswith(".bin"):
            raise BadModel("AI Hub cannot combine a .bin weight file with %s. Save the weights as .data instead." % encodings)
        found.append(encodings)
    return found


def torch_entries(path):
    try:
        with zipfile.ZipFile(path) as z:
            return z.namelist()
    except (zipfile.BadZipFile, OSError):
        return []


def inspect_model(path):
    if os.path.isdir(path) or not os.path.isfile(path):
        raise BadModel("Choose a model file that exists on this PC.")
    ext = os.path.splitext(path)[1].lower()
    inputs, companions = [], []
    if ext == ".onnx":
        kind = "onnx"
        inputs, external = read_onnx(path)
        companions = onnx_companions(path, external)
    elif ext in (".pt", ".pth"):
        kind = "torchscript"
        if not any("/code/" in n for n in torch_entries(path)):
            raise BadModel(
                "This PyTorch file holds only weights or is not TorchScript, so AI Hub cannot compile it. "
                "Export the model with torch.export (.pt2) or to ONNX first."
            )
    elif ext == ".pt2":
        kind = "exported"
        if not torch_entries(path):
            raise BadModel("This is not a valid .pt2 file. Save it with torch.export.save.")
    elif ext == ".dlc":
        kind = "dlc"
    elif ext in (".gguf", ".safetensors"):
        raise BadModel(
            "Chat models in %s format cannot be converted here. Load a GGUF directly in the Models tab, "
            "or get a ready-made NPU bundle from the AI Hub Store." % ext
        )
    else:
        raise BadModel("AI Hub can convert .onnx, .pt2, TorchScript .pt and .dlc files, not %s." % (ext or "this file"))
    folder = os.path.dirname(path)
    files = [{"name": n, "bytes": os.path.getsize(os.path.join(folder, n))} for n in [os.path.basename(path)] + companions]
    return {"kind": kind, "files": files, "bytes": sum(f["bytes"] for f in files), "inputs": inputs}


def upload_source(path, info, work_dir):
    """What to hand to the client: the file, or a folder with exactly the listed files."""
    if len(info["files"]) == 1:
        return path
    # The client's naming: .aimet for ONNX with quantization encodings, .onnx otherwise.
    suffix = ".aimet" if any(f["name"].endswith(".encodings") for f in info["files"]) else ".onnx"
    stage = os.path.join(work_dir, os.path.splitext(os.path.basename(path))[0] + suffix)
    os.makedirs(stage)
    for f in info["files"]:
        source, target = os.path.join(os.path.dirname(path), f["name"]), os.path.join(stage, f["name"])
        try:
            os.link(source, target)
        except OSError:  # another drive, or a file system without hard links
            shutil.copyfile(source, target)
    return stage


# ---- submitting jobs ---------------------------------------------------------------


def read_request(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def submitted(job):
    try:
        return describe(job)
    except Exception:  # the job exists; only reading it back failed
        return {"id": str(getattr(job, "job_id", "")), "kind": kind_of(job), "name": str(getattr(job, "name", "") or ""),
                "device": "", "state": "CREATED", "success": False, "date": "", "url": ""}


def cmd_submit(req):
    """Uploads a model, compiles it to a DLC and, for a context binary, links that DLC.

    A link job accepts the output of a compile job that is still running, so both are
    queued on AI Hub right away and the app does not have to stay open.
    """
    path = req["path"]
    info = inspect_model(path)
    device = hub.Device(req["device"], req.get("deviceOs") or "")
    name = req["name"]
    show_progress()
    if info["kind"] == "dlc":
        link = hub.submit_link_job([path], device=device, name=name, options=req.get("linkOptions", ""))
        emit({"compileJob": None, "linkJob": submitted(link), "linkError": None})
    specs = {i["name"]: (tuple(i["shape"]), i["dtype"]) for i in req.get("inputs") or []} or None
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as work_dir:
        compile_job = hub.submit_compile_job(
            upload_source(path, info, work_dir),
            device=device,
            name=name,
            input_specs=specs,
            options=req["compileOptions"],
        )
    link, link_error = None, None
    if req["output"] == "context_binary":
        try:
            link = hub.submit_link_job([compile_job.get_target_model()], device=device, name=name, options=req.get("linkOptions", ""))
        except Exception as exc:
            link_error = explain(exc)
    emit({
        "compileJob": submitted(compile_job),
        "linkJob": submitted(link) if link is not None else None,
        "linkError": link_error,
    })


def cmd_link(req):
    """Links the DLCs of finished or running compile jobs into one context binary."""
    models, devices = [], {}
    for job_id in req["jobIds"]:
        job = get_job(job_id)
        if kind_of(job) != "compile":
            fail("Job %s is not a compile job." % job_id)
        state, _ = status_of(job)
        if state == "FAILED":
            fail("Compile job %s failed, so it has nothing to link." % job_id)
        model = job.get_target_model()
        model_type = getattr(getattr(model, "model_type", None), "name", "")
        if model is None or model_type != "QNN_DLC":
            fail("Job %s did not compile to a DLC, which linking needs (its output is %s)." % (job_id, model_type or "unknown"))
        models.append(model)
        devices[(job.device.name, str(job.device.os))] = job.device
    if len(devices) != 1:
        fail("The selected jobs were compiled for different devices. Link jobs for one device at a time.")
    link = hub.submit_link_job(models, device=next(iter(devices.values())), name=req["name"], options=req.get("linkOptions", ""))
    emit({"compileJob": None, "linkJob": submitted(link), "linkError": None})


def main(argv):
    if not argv:
        fail("missing command")
    command, args = argv[0], argv[1:]
    try:
        if command == "inspect" and len(args) == 1:
            emit(inspect_model(args[0]))
        load_client()
        if command == "check":
            cmd_check()
        elif command == "devices":
            cmd_devices()
        elif command == "list" and len(args) == 1:
            cmd_list(max(1, min(200, int(args[0]))))
        elif command == "detail" and len(args) == 1:
            cmd_detail(args[0])
        elif command == "download" and len(args) == 2:
            cmd_download(args[0], args[1])
        elif command == "submit" and len(args) == 1:
            cmd_submit(read_request(args[0]))
        elif command == "link" and len(args) == 1:
            cmd_link(read_request(args[0]))
        else:
            fail("unknown command")
    except SystemExit:
        raise
    except BadModel as exc:
        fail(exc)
    except Exception as exc:
        fail(explain(exc))


main(sys.argv[1:])
