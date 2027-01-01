"""CPU against NPU on a Snapdragon PC: speed, CPU use and power of the same questions.

Standard library only, no admin rights, nothing is installed or changed.
  python measure.py list              what this PC says about its power (any PC)
  python measure.py run  [--model ID] the comparison (GenieX Studio must be closed)
Writes measure-<pc>.json next to itself.
"""
import argparse, ctypes, json, os, platform, shutil, statistics as st, subprocess, sys, threading, time, urllib.error, urllib.request
from ctypes import wintypes as w

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = 18199
WIN = sys.platform == "win32"
sys.stdout.reconfigure(encoding="utf-8")

# ---- power ----------------------------------------------------------------------


class Value(ctypes.Structure):
    _fields_ = [("status", ctypes.c_uint32), ("value", ctypes.c_double)]


class Item(ctypes.Structure):
    _fields_ = [("name", ctypes.c_wchar_p), ("v", Value)]


class Meters:
    """Windows' "Energy Meter" counters by their English names (works on a Korean Windows)."""

    def __init__(self):
        self.q, self.c = ctypes.c_void_p(), {}
        if not WIN:
            return
        self.pdh = ctypes.WinDLL("pdh")
        self.pdh.PdhAddEnglishCounterW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_size_t, ctypes.POINTER(ctypes.c_void_p)]
        self.pdh.PdhCollectQueryData.argtypes = [ctypes.c_void_p]
        self.pdh.PdhGetFormattedCounterArrayW.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.POINTER(ctypes.c_uint32), ctypes.POINTER(ctypes.c_uint32), ctypes.c_void_p]
        self.pdh.PdhOpenQueryW(None, ctypes.c_size_t(0), ctypes.byref(self.q))
        self.errors = {}
        for n in ("Power", "Energy", "Time"):
            h = ctypes.c_void_p()
            r = self.pdh.PdhAddEnglishCounterW(self.q, f"\\Energy Meter(*)\\{n}", 0, ctypes.byref(h)) & 0xFFFFFFFF
            if r == 0:
                self.c[n] = h
            else:
                self.errors[n] = hex(r)

    def read(self):
        """{counter: {channel: value}}"""
        out = {}
        if not self.c or self.pdh.PdhCollectQueryData(self.q) != 0:
            return out
        for n, h in self.c.items():
            size, count = ctypes.c_uint32(0), ctypes.c_uint32(0)
            self.pdh.PdhGetFormattedCounterArrayW(h, 0x200, ctypes.byref(size), ctypes.byref(count), None)
            if not size.value:
                continue
            buf = ctypes.create_string_buffer(size.value)
            if self.pdh.PdhGetFormattedCounterArrayW(h, 0x200, ctypes.byref(size), ctypes.byref(count), buf) & 0xFFFFFFFF:
                continue
            items = ctypes.cast(buf, ctypes.POINTER(Item))
            out[n] = {items[i].name: items[i].v.value for i in range(count.value) if items[i].v.status in (0, 1)}
        return out


class Battery(ctypes.Structure):
    _fields_ = [("ac", ctypes.c_ubyte), ("present", ctypes.c_ubyte), ("charging", ctypes.c_ubyte), ("discharging", ctypes.c_ubyte),
                ("spare", ctypes.c_ubyte * 3), ("tag", ctypes.c_ubyte), ("max", ctypes.c_uint32), ("remaining", ctypes.c_uint32),
                ("rate", ctypes.c_int32), ("estimated", ctypes.c_uint32), ("alert1", ctypes.c_uint32), ("alert2", ctypes.c_uint32)]


def battery():
    if not WIN:
        return None
    b = Battery()
    ctypes.WinDLL("powrprof").CallNtPowerInformation(5, None, 0, ctypes.byref(b), ctypes.sizeof(b))
    return {"on_ac": bool(b.ac), "present": bool(b.present), "charging": bool(b.charging), "rate_mw": b.rate, "remaining_mwh": b.remaining, "max_mwh": b.max}


def cpu_times():
    if not WIN:
        return (0, 0)
    t = [w.FILETIME() for _ in range(3)]
    ctypes.windll.kernel32.GetSystemTimes(*[ctypes.byref(x) for x in t])
    idle, kernel, user = [(x.dwHighDateTime << 32) + x.dwLowDateTime for x in t]
    return idle, kernel + user


class Sampler:
    """Reads the meters twice a second until stopped."""

    def __init__(self, meters):
        self.m, self.rows, self.stop = meters, [], threading.Event()

    def __enter__(self):
        self.m.read()
        self.t0, self.cpu0 = time.perf_counter(), cpu_times()
        self.th = threading.Thread(target=self.loop, daemon=True)
        self.th.start()
        return self

    def loop(self):
        while not self.stop.wait(0.5):
            b = battery() or {}
            self.rows.append({"t": round(time.perf_counter() - self.t0, 2), "battery_mw": b.get("rate_mw"), **self.m.read()})

    def __exit__(self, *_):
        self.stop.set()
        self.th.join()
        self.seconds = time.perf_counter() - self.t0
        idle, total = (b - a for a, b in zip(self.cpu0, cpu_times()))
        self.cpu = 100 * (1 - idle / total) if total else None

    def summary(self):
        chans = {}
        for r in self.rows:
            for k, v in r.get("Power", {}).items():
                chans.setdefault(k, []).append(v)
        batt = [r["battery_mw"] for r in self.rows if r["battery_mw"] is not None]
        return {"seconds": round(self.seconds, 2), "cpu_percent": self.cpu and round(self.cpu, 1),
                "power_mean": {k: round(st.mean(v), 1) for k, v in chans.items()},
                "battery_mw_mean": round(st.mean(batt)) if batt else None, "rows": self.rows}


# ---- the comparison ----------------------------------------------------------------

DOC = open(os.path.join(HERE, "handbook.txt"), encoding="utf-8").read()[:3800]
WORK = {
    "short": ("인공지능을 처음 쓰는 직장 동료에게 보낼 안내 메일을 열 문장으로 써 줘.", 250),
    "document": (f"다음 문서를 읽고 질문에 답해 줘.\n\n{DOC}\n\n질문: 재택근무는 일주일에 며칠까지 할 수 있고, 언제까지 등록해야 해?", 120),
}


def geniex():
    p = shutil.which("geniex") or os.path.join(os.environ.get("LOCALAPPDATA", ""), "GenieX CLI", "geniex.exe")
    if not os.path.isfile(p):
        sys.exit("geniex.exe not found")
    return p


def alive(port):
    try:
        urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=2)
        return True
    except urllib.error.HTTPError:
        return True
    except OSError:
        return False


def ask(model, prompt, max_tokens):
    body = {"model": model, "messages": [{"role": "user", "content": prompt}] if prompt else [], "nctx": 4096, "power_mode": "balanced"}
    if prompt:
        body |= {"stream": True, "temperature": 0, "max_tokens": max_tokens, "enable_think": False,
                 "reasoning_format": "deepseek", "stream_options": {"include_usage": True}}
    req = urllib.request.Request(f"http://127.0.0.1:{PORT}/v1/chat/completions", json.dumps(body).encode(), {"Content-Type": "application/json"})
    t0, first, text, end = time.perf_counter(), None, "", {}
    with urllib.request.urlopen(req, timeout=900) as r:
        if not prompt:
            r.read()
            return None
        for line in r:
            line = line.decode("utf-8", "replace").strip()
            if not line.startswith("data:") or line[5:].strip() == "[DONE]":
                continue
            d = json.loads(line[5:].strip())
            for c in d.get("choices") or []:
                piece = (c.get("delta") or {}).get("content") or ""
                if piece and first is None:
                    first = time.perf_counter() - t0
                text += piece
            if d.get("timings"):
                end["timings"] = d["timings"]
            if d.get("usage"):
                end["usage"] = d["usage"]
    return {"first_s": first and round(first, 3), "total_s": round(time.perf_counter() - t0, 2), **end, "text": text}


def run(a, meters, out):
    if alive(18181) or alive(PORT):
        sys.exit("A geniex server is running. Close GenieX Studio first, then run this again.")
    exe = geniex()
    with Sampler(meters) as s:
        time.sleep(a.rest)
    out["idle"] = s.summary()
    print("idle", {k: v for k, v in out["idle"].items() if k != "rows"})
    out["runs"] = []
    for rnd, device in enumerate(["npu", "cpu"] * a.rounds):
        env = dict(os.environ)
        if device == "cpu":
            env["GENIEX_VIT_COMPUTE"] = "CPU"
        log = open(os.path.join(HERE, "geniex-log.txt"), "ab")
        p = subprocess.Popen([exe, "serve", "--skip-update", "--metrics", "--host", f"127.0.0.1:{PORT}", "--compute", device], env=env, stdout=log, stderr=log)
        try:
            for _ in range(120):
                if alive(PORT):
                    break
                time.sleep(0.5)
            ask(a.model, None, 0)
            ask(a.model, "안녕", 8)
            status = json.load(urllib.request.urlopen(f"http://127.0.0.1:{PORT}/status", timeout=5))
            for name, (prompt, limit) in WORK.items():
                for rep in range(a.reps):
                    time.sleep(a.rest)
                    tag = os.urandom(4).hex()  # so that nothing is answered from the prompt cache
                    with Sampler(meters) as s:
                        r = ask(a.model, f"[{tag}] {prompt}", limit)
                    row = {"round": rnd, "device": device, "ran_on": status.get("models"), "work": name, **r, **s.summary()}
                    out["runs"].append(row)
                    t = r.get("timings") or {}
                    print(device, name, "first", r["first_s"], "total", r["total_s"], "read", t.get("prompt_n"), "at", t.get("prompt_per_second"),
                          "write", t.get("predicted_n"), "at", t.get("predicted_per_second"), "| cpu%", row["cpu_percent"], "|", row["power_mean"], "battery", row["battery_mw_mean"], flush=True)
        finally:
            p.terminate()
            p.wait(20)
            log.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("what", choices=["list", "run"])
    ap.add_argument("--model", default="unsloth/Qwen3-4B-Instruct-2507-GGUF:Q4_0")
    ap.add_argument("--rounds", type=int, default=2)
    ap.add_argument("--reps", type=int, default=2)
    ap.add_argument("--rest", type=float, default=15)
    a = ap.parse_args()
    meters = Meters()
    out = {"pc": platform.node(), "machine": platform.machine(), "windows": platform.version(), "model": a.model, "battery": battery(), "meter_errors": getattr(meters, "errors", None)}
    print(json.dumps(out, ensure_ascii=False))
    if a.what == "list":
        for _ in range(4):
            r = meters.read()
            time.sleep(1)
        out["meters"] = r
        print(json.dumps(r, indent=1, ensure_ascii=False))
        if WIN:
            ps = "Get-CimClass -ClassName 'Win32_Perf*' | ? CimClassName -match 'Energy|Power' | % CimClassName; Get-PnpDevice -PresentOnly | ? FriendlyName -match 'energy|power meter' | % { $_.FriendlyName + ' ' + $_.Status }"
            print(subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True, errors="replace").stdout)
    else:
        try:
            run(a, meters, out)
        finally:
            out["battery_after"] = battery()
            path = os.path.join(HERE, f"measure-{platform.node()}.json")
            json.dump(out, open(path, "w", encoding="utf-8"), ensure_ascii=False)
            print("saved", path)


main()
