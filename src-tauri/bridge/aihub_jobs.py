"""GenieX Studio bridge to the Qualcomm AI Hub Workbench client (`qai-hub`).

Runs inside the app's isolated virtual environment, never the user's own Python.
The client reads its API token from ~/.qai_hub/client.ini; the app points HOME at
a private, short-lived directory before starting this script, so the token is not
written into the user's real profile.

Usage: aihub_jobs.py check | list <limit> | download <job_id> <out_dir>
Prints exactly one JSON object as its last line: the result, or {"error": "..."}.
"""
import json
import os
import re
import sys


def emit(obj, code=0):
    sys.stdout.write("\n" + json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()
    sys.exit(code)


def fail(message):
    emit({"error": str(message)[:500]}, 2)


try:
    import qai_hub as hub
except Exception as exc:  # ImportError, or a broken install
    fail("The qai-hub client is not installed in the bridge environment (%s)." % exc)


def explain(exc):
    text = str(exc)
    low = text.lower()
    if "401" in low or "unauthor" in low or "api token" in low or "api_token" in low or "credentials" in low:
        return "AI Hub rejected the API token. Check it in AI Hub: Settings, API Token."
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


def cmd_download(job_id, out_dir):
    if not re.fullmatch(r"[A-Za-z0-9_\-]{3,64}", job_id):
        fail("That is not a valid job id.")
    job = hub.get_job(job_id)
    state, ok = status_of(job)
    if not ok:
        fail("Job %s has not finished successfully (state: %s)." % (job_id, state))
    model = job.get_target_model()
    os.makedirs(out_dir, exist_ok=True)
    target = os.path.join(out_dir, "%s.bin" % job_id)
    saved = model.download(target)
    path = str(saved or target)
    if not os.path.exists(path):
        fail("The download finished but the file is missing.")
    emit({"path": os.path.abspath(path), "bytes": os.path.getsize(path)})


def main(argv):
    if not argv:
        fail("missing command")
    try:
        if argv[0] == "check":
            cmd_check()
        elif argv[0] == "list" and len(argv) == 2:
            cmd_list(max(1, min(200, int(argv[1]))))
        elif argv[0] == "download" and len(argv) == 3:
            cmd_download(argv[1], argv[2])
        else:
            fail("unknown command")
    except SystemExit:
        raise
    except Exception as exc:
        fail(explain(exc))


main(sys.argv[1:])
