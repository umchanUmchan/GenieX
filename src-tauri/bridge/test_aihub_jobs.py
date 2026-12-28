"""Runs aihub_jobs.py against a fake `qai_hub` package (no token, no network).

    python src-tauri/bridge/test_aihub_jobs.py
"""
import json
import os
import subprocess
import sys
import tempfile
import unittest
import zipfile

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "aihub_jobs.py")

# Same names and shapes as qai-hub 0.61. Every submit is written to calls.json.
FAKE_CLIENT = r'''
import enum, json, os
CALLS = os.environ["FAKE_CALLS"]
def _log(*call):
    calls = json.load(open(CALLS)) if os.path.exists(CALLS) else []
    json.dump(calls + [call], open(CALLS, "w"))
class JobType(enum.Enum):
    COMPILE = 1; LINK = 2; PROFILE = 3
class SourceModelType(enum.Enum):
    QNN_DLC = 1; TFLITE = 2
class Device:
    def __init__(s, name="", os="", attributes=()): s.name, s.os, s.attributes = name, os, list(attributes)
class _Status:
    def __init__(s, code, message=None): s.code, s.success, s.message = code, code == "SUCCESS", message
class _Model:
    def __init__(s, id, type=SourceModelType.QNN_DLC): s.model_id, s.model_type = id, type
class _Job:
    date = ""; options = ""
    def __init__(s, id, type, device, state="CREATED", message=None, out=SourceModelType.QNN_DLC):
        s.job_id, s._job_type, s.device, s.name, s.url = id, type, device, "n", "https://hub/" + id
        s._status, s._target = _Status(state, message), _Model("m-" + id, out)
    @property
    def job_type(s): return s._job_type.name.lower()
    def get_status(s): return s._status
    def get_target_model(s): return s._target
_X = Device("X Elite", "11", ["framework:qnn", "hexagon:v73", "os:windows", "htp-supports-fp16:true", "chipset:qualcomm-snapdragon-x-elite"])
_P = Device("Phone", "13", ["framework:qnn", "hexagon:v68", "os:android"])
_JOBS = {
    "jgood1": _Job("jgood1", JobType.COMPILE, _X, "SUCCESS"), "jrun1": _Job("jrun1", JobType.COMPILE, _X, "OPTIMIZING_MODEL"),
    "jphone1": _Job("jphone1", JobType.COMPILE, _P, "SUCCESS"), "jfail1": _Job("jfail1", JobType.COMPILE, _X, "FAILED", "no such op"),
    "jtfl1": _Job("jtfl1", JobType.COMPILE, _X, "SUCCESS", out=SourceModelType.TFLITE), "jlink1": _Job("jlink1", JobType.LINK, _X, "SUCCESS"),
}
def set_verbose(v=True): pass
def get_devices(): return [_P, _X, Device("Old", "9", ["framework:tflite"])]
def get_job(i): return _JOBS[i]
def submit_compile_job(model, device, name=None, input_specs=None, options=""):
    sent = sorted(os.listdir(model)) if os.path.isdir(model) else os.path.basename(model)
    _log("compile", os.path.basename(model), sent, device.name, name, input_specs, options)
    return _Job("jnewc1", JobType.COMPILE, device)
def submit_link_job(models, device, name=None, options=""):
    if os.environ.get("FAKE_LINK_ERROR"): raise Exception(os.environ["FAKE_LINK_ERROR"])
    _log("link", [m if isinstance(m, str) else m.model_id for m in models], device.name, name, options)
    return _Job("jnewl1", JobType.LINK, device)
'''


def field(number, payload):
    """One protobuf field: bytes are length-delimited, ints are varints."""
    def varint(n):
        out = b""
        while n > 127:
            out, n = out + bytes([n & 127 | 128]), n >> 7
        return out + bytes([n])

    if isinstance(payload, int):
        return varint(number << 3) + varint(payload)
    return varint(number << 3 | 2) + varint(len(payload)) + payload


def value_info(name, dims, elem=1):
    shape = b"".join(field(1, field(1, d) if isinstance(d, int) else field(2, d.encode())) for d in dims)
    return field(1, name.encode()) + field(2, field(1, field(1, elem) + field(2, shape)))


def onnx(inputs, location=None):
    weight = field(1, 8) + field(2, 1) + field(8, b"w")
    if location:
        weight += field(13, field(1, b"location") + field(2, location.encode())) + field(14, 1)
    graph = b"".join(field(11, i) for i in inputs + [value_info("w", [8])]) + field(5, weight)
    return field(1, 8) + field(7, graph)


class Bridge(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = tmp.name
        self.calls = self.path("calls.json")
        self.write("site/qai_hub/__init__.py", FAKE_CLIENT.encode())

    def path(self, name):
        return os.path.join(self.dir, *name.split("/"))

    def write(self, name, data):
        os.makedirs(os.path.dirname(self.path(name)), exist_ok=True)
        with open(self.path(name), "wb") as f:
            f.write(data)
        return self.path(name)

    def run_bridge(self, *args, client=True, **env):
        env = {**os.environ, "FAKE_CALLS": self.calls, "PYTHONUTF8": "1", **env}
        env["PYTHONPATH"] = self.path("site") if client else ""
        out = subprocess.run([sys.executable, SCRIPT, *args], env=env, capture_output=True, text=True, encoding="utf-8")
        return json.loads(out.stdout.strip().splitlines()[-1])

    def submit(self, command="submit", env=None, **request):
        request = {"device": "X Elite", "deviceOs": "11", "name": "job", "output": "context_binary", "inputs": [],
                   "compileOptions": "--target_runtime qnn_dlc", "linkOptions": "", **request}
        path = self.write("request.json", json.dumps(request).encode())
        result = self.run_bridge(command, path, **(env or {}))
        calls = []
        if os.path.exists(self.calls):
            with open(self.calls) as f:
                calls = json.load(f)
        return result, calls

    def test_inspect_reads_inputs_without_the_client(self):
        p = self.write("a.onnx", onnx([value_info("image", ["batch", 3, 224]), value_info("ids", [1], 7)]))
        r = self.run_bridge("inspect", p, client=False)
        self.assertEqual(r["inputs"], [
            {"name": "image", "shape": [None, 3, 224], "dtype": "float32"},
            {"name": "ids", "shape": [1], "dtype": "int64"},
        ])
        self.assertEqual((r["kind"], [f["name"] for f in r["files"]]), ("onnx", ["a.onnx"]))

    def test_only_the_weights_of_the_model_travel_with_it(self):
        p = self.write("m/a.onnx", onnx([value_info("x", [1])], "a.data"))
        self.assertIn("must be in the same folder", self.run_bridge("inspect", p)["error"])
        self.write("m/a.data", b"w" * 9)
        self.write("m/private.txt", b"no")
        r, calls = self.submit(path=p)
        self.assertEqual(calls[0][:3], ["compile", "a.onnx", ["a.data", "a.onnx"]])
        self.assertIsNone(r["linkError"])
        self.write("m/a.encodings", b"{}")
        self.assertEqual(self.run_bridge("inspect", p)["bytes"], os.path.getsize(p) + 9 + 2)

    def test_a_model_cannot_pull_in_files_from_elsewhere(self):
        self.write("secret.data", b"s")
        for location in ("../secret.data", "..\\secret.data", "C:secret.data", "/etc/hosts"):
            p = self.write("m/a.onnx", onnx([value_info("x", [1])], location))
            self.assertIn("another folder", self.run_bridge("inspect", p)["error"], location)

    def test_files_that_cannot_be_converted_say_why(self):
        self.write("m/a.onnx_data", b"w")
        with zipfile.ZipFile(self.path("weights.pt"), "w") as z:
            z.writestr("weights/data.pkl", "x")
        cases = {
            self.write("junk.onnx", b"<html>not a model</html>"): "not a valid ONNX",
            self.write("empty.onnx", b""): "empty",
            self.write("m/a.onnx", onnx([], "a.onnx_data")): "one weight file",
            self.path("weights.pt"): "only weights",
            self.write("chat.gguf", b"GGUF"): "Chat models",
            self.write("x.tflite", b"x"): "not .tflite",
            self.path("missing.onnx"): "exists on this PC",
        }
        for p, text in cases.items():
            self.assertIn(text, self.run_bridge("inspect", p)["error"], p)

    def test_context_binary_is_compile_then_link(self):
        p = self.write("a.onnx", onnx([value_info("x", ["n", 3])]))
        r, calls = self.submit(path=p, inputs=[{"name": "x", "shape": [1, 3], "dtype": "float32"}], linkOptions="--l")
        self.assertEqual(calls, [
            ["compile", "a.onnx", "a.onnx", "X Elite", "job", {"x": [[1, 3], "float32"]}, "--target_runtime qnn_dlc"],
            ["link", ["m-jnewc1"], "X Elite", "job", "--l"],
        ])
        self.assertEqual((r["compileJob"]["id"], r["linkJob"]["id"], r["linkJob"]["state"]), ("jnewc1", "jnewl1", "CREATED"))

    def test_dlc_output_stops_after_compile_and_dlc_input_only_links(self):
        r, calls = self.submit(path=self.write("a.onnx", onnx([value_info("x", [1])])), output="dlc")
        self.assertEqual((r["linkJob"], [c[0] for c in calls]), (None, ["compile"]))
        os.remove(self.calls)
        r, calls = self.submit(path=self.write("a.dlc", b"x"))
        self.assertEqual((r["compileJob"], [c[0] for c in calls]), (None, ["link"]))

    def test_a_refused_link_still_reports_the_compile_job(self):
        r, _ = self.submit(path=self.write("a.onnx", onnx([value_info("x", [1])])), env={"FAKE_LINK_ERROR": "quota reached"})
        self.assertEqual((r["compileJob"]["id"], r["linkJob"], r["linkError"]), ("jnewc1", None, "quota reached"))

    def test_link_checks_the_selected_jobs(self):
        r, calls = self.submit("link", jobIds=["jgood1", "jrun1"])
        self.assertEqual(calls, [["link", ["m-jgood1", "m-jrun1"], "X Elite", "job", ""]])
        self.assertEqual(r["linkJob"]["kind"], "link")
        for ids, text in ((["jgood1", "jphone1"], "different devices"), (["jfail1"], "failed"), (["jtfl1"], "did not compile to a DLC"),
                          (["jlink1"], "not a compile job"), (["../x"], "valid job id")):
            self.assertIn(text, self.submit("link", jobIds=ids)[0]["error"])

    def test_devices_and_failure_reason(self):
        rows = self.run_bridge("devices")["devices"]
        self.assertEqual([(d["name"], d["hexagon"], d["windows"], d["fp16"]) for d in rows],
                         [("X Elite", "v73", True, True), ("Phone", "v68", False, False)])
        self.assertEqual(self.run_bridge("detail", "jfail1")["job"]["message"], "no such op")


if __name__ == "__main__":
    unittest.main()
