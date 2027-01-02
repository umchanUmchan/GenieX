import { Download, ExternalLink, EyeOff, KeyRound, Link2, PackageOpen, RefreshCw, Shield, Trash2, X } from "lucide-react";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import {
  canDownload,
  canImport,
  formatBytes,
  formatJobDate,
  isRunning,
  justFinished,
  kindLabel,
  maskMessage,
  maskText,
  mergeJobs,
  statusTone,
  type Tone,
} from "../lib/cloudJobs";
import {
  aihubCloudCheck,
  aihubCloudSetup,
  aihubCloudStatus,
  aihubJobDetail,
  aihubJobDownload,
  aihubJobs,
  aihubLink,
  aihubTokenClear,
  aihubTokenSave,
  geniexImportBundle,
  openAihubAccount,
  openBundlesDir,
  storeCancelTransfer,
} from "../lib/tauri";
import { useModelStore } from "../stores/useModelStore";
import { useStudioStore } from "../stores/useStudioStore";
import type { CloudJob, CloudStatus, Downloaded, InstallProgress, SubmittedJobs } from "../types/studio";
import { ConvertPanel } from "./cloud/ConvertPanel";
import { snapdragonOnlyText, useSnapdragonGate } from "./SnapdragonOnly";
import { btn, btnPrimary, field } from "./store/ui";

const TONE: Record<Tone, string> = {
  ok: "text-ok",
  run: "text-warn",
  bad: "text-brand",
  idle: "text-muted",
};

/** How often the list is read again while a job submitted here is running. */
const POLL_MS = 30_000;

type Msg = { ok: boolean; text: string } | null;
const clean = (e: unknown) => String(e).replace(/^Error: /, "");

export function CloudByomView() {
  const { appendLog } = useStudioStore();
  const visible = useStudioStore((s) => s.activeTab === "cloud");
  const [status, setStatus] = useState<CloudStatus | null>(null);
  const [token, setToken] = useState("");
  const [jobs, setJobs] = useState<CloudJob[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [progress, setProgress] = useState<InstallProgress | null>(null);
  const [hideNames, setHideNames] = useState(false);
  /** Names of the chosen model files, to mask them in messages too. */
  const [modelNames, setModelNames] = useState<string[]>([]);
  const ko = useStudioStore((s) => s.language === "ko");
  /** Importing a bundle into GenieX works on a Snapdragon PC only. */
  const wos = useSnapdragonGate();
  const [downloads, setDownloads] = useState<Record<string, Downloaded>>({});
  const [picked, setPicked] = useState<string[]>([]);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  /** Jobs submitted from this window: only these are followed without a button press. */
  const mine = useRef(new Set<string>());

  const refresh = useCallback(async () => {
    try {
      setStatus(await aihubCloudStatus());
    } catch (e) {
      setMsg({ ok: false, text: clean(e) });
    }
  }, []);
  // The view stays mounted while hidden: re-read the status on return.
  useEffect(() => {
    if (visible) void refresh();
  }, [visible, refresh]);

  async function run<T>(key: string, task: () => Promise<T>, okText?: (r: T) => string): Promise<T | undefined> {
    setBusy(key);
    setMsg(null);
    try {
      const r = await task();
      if (okText) setMsg({ ok: true, text: okText(r) });
      return r;
    } catch (e) {
      const cancelled = clean(e) === "cancelled";
      const text = cancelled && key === "convert" ? "Cancelled. A job that was already queued keeps running: press Sync jobs to see it." : clean(e);
      setMsg({ ok: false, text });
      appendLog("aihub", cancelled ? "Cancelled" : `Failed: ${clean(e)}`);
      return undefined;
    } finally {
      setBusy(null);
      setProgress(null);
      void refresh();
    }
  }

  const saveToken = async () => {
    const t = token;
    // The field is cleared at once: the secret should not sit in the UI after it is stored.
    setToken("");
    await run("token", () => aihubTokenSave(t), (s) => `Token saved (${s.hint}) in the ${s.storage}.`);
  };

  const download = async (job: CloudJob) => {
    const d = await run(`dl:${job.id}`, () => aihubJobDownload(job.id, setProgress), (r) => `Downloaded ${formatBytes(r.bytes)} to ${r.path}`);
    if (d) setDownloads((m) => ({ ...m, [job.id]: d }));
  };

  const showRows = (rows: CloudJob[]) => {
    const before = jobs ?? [];
    const next = mergeJobs(rows, before, mine.current);
    setJobs(next);
    const done = justFinished(before, next, mine.current);
    // A failed compile job also fails the link job after it: point at the one with the reason.
    const bad = done.filter((j) => !j.success);
    const failed = bad.find((j) => j.kind === "compile") ?? bad[0];
    const link = done.find((j) => j.success && j.kind === "link") ?? done.find((j) => j.success);
    if (failed) setMsg({ ok: false, text: `${kindLabel(failed.kind)} job ${failed.id} failed. Press Why? in its row for the reason.` });
    else if (link) setMsg({ ok: true, text: `${kindLabel(link.kind)} job ${link.id} is finished. Press Download in its row.` });
  };

  const waiting = visible && (jobs ?? []).some((j) => mine.current.has(j.id) && isRunning(j));
  const showRowsRef = useRef(showRows);
  showRowsRef.current = showRows;
  useEffect(() => {
    if (!waiting) return;
    let stopped = false;
    let timer: number | undefined;
    const next = () => {
      timer = window.setTimeout(async () => {
        try {
          const rows = await aihubJobs(50);
          if (!stopped) showRowsRef.current(rows);
        } catch (e) {
          // Often a short network break: the jobs run on AI Hub either way, so try again later.
          appendLog("aihub", `Could not update the job list: ${clean(e)}`);
        }
        if (!stopped) next();
      }, POLL_MS);
    };
    next();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [waiting, appendLog]);

  const onSubmitted = (s: SubmittedJobs) => {
    const added = [s.linkJob, s.compileJob].filter((j): j is CloudJob => j !== null);
    for (const j of added) mine.current.add(j.id);
    setJobs((old) => [...added, ...(old ?? [])]);
    if (s.linkError) setMsg({ ok: false, text: `The compile job is queued, but the link job was refused: ${s.linkError} Select the compile job below and press Link to try again.` });
    else setMsg({ ok: true, text: "Queued on AI Hub. You may close the app; while this tab is open the list below updates by itself." });
  };

  const linkPicked = async () => {
    const first = jobs?.find((j) => j.id === picked[0]);
    const s = await run("link", () => aihubLink(picked, first?.name || "linked", setProgress));
    if (!s) return;
    setPicked([]);
    onSubmitted(s);
  };

  const explain = async (job: CloudJob) => {
    const d = await run(`why:${job.id}`, () => aihubJobDetail(job.id));
    if (d) setReasons((r) => ({ ...r, [job.id]: d.message || "AI Hub gave no reason. Open the job on the AI Hub website for its logs." }));
  };

  const importBundle = async (job: CloudJob, d: Downloaded) => {
    // The bundle comes from the user's own AI Hub job, so there is no catalog license to ask for.
    const name = `job-${job.id}`;
    const r = await run(`imp:${job.id}`, () => geniexImportBundle(d.path, name, null, () => {}), (n) => `Imported as ${n}.`);
    if (r) void useModelStore.getState().refresh();
  };

  const mask = (s: string) => (hideNames ? maskText(s) : s);
  const known = [...(jobs ?? []).flatMap((j) => [j.id, j.name]), ...modelNames];
  const maskSentence = (s: string) => (hideNames ? maskMessage(s, known) : s);
  const ready = status?.clientReady && status.tokenSaved;
  const stepsDone = [status?.clientReady, status?.tokenSaved].filter(Boolean).length;

  return (
    <div className="flex-1 overflow-y-auto p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[14px] font-semibold text-fg m-0">Convert models on Qualcomm AI Hub</h2>
          <p className="text-[12px] text-muted m-0 mt-0.5 flex items-center gap-1.5">
            <Shield className="w-3.5 h-3.5 text-ok shrink-0" strokeWidth={1.6} />
            Turn your own model into a file for the Snapdragon NPU. Your API token stays in the Windows Credential Manager.
          </p>
        </div>
        <label className="flex items-center gap-2 text-[12px] text-muted cursor-pointer" title={ko ? "화면을 보여 줄 때 작업 ID와 이름, 파일 이름, 저장 경로, 토큰 끝자리를 가립니다" : "Hide job ids, names, file names, folders and the end of the token while others see your screen"}>
          <EyeOff className="w-3.5 h-3.5" strokeWidth={1.6} />
          {ko ? "이름 가리기" : "Hide names"}
          <input type="checkbox" checked={hideNames} onChange={(e) => setHideNames(e.target.checked)} className="accent-brand" />
        </label>
      </div>

      {/* Setup */}
      <section className="rounded-[6px] border border-line bg-pane">
        <header className="px-3 py-2 border-b border-line flex items-center justify-between text-[12px] font-semibold">
          <span className="flex items-center gap-1.5">
            <KeyRound className="w-3.5 h-3.5" strokeWidth={1.6} />
            Connection
          </span>
          <span className={`font-mono-tabular text-[11px] font-normal ${ready ? "text-ok" : "text-warn"}`}>
            {ready ? "READY" : `SETUP ${stepsDone}/2`}
          </span>
        </header>
        <div className="p-3 space-y-3 text-[12px]">
          <div className="flex flex-wrap items-center gap-3">
            <span className="w-[20px] font-mono-tabular text-muted">1</span>
            <span className="text-fg w-[190px]">AI Hub client</span>
            <span className={`font-mono-tabular text-[11px] w-[88px] ${status?.clientReady ? "text-ok" : "text-muted"}`}>
              {status?.clientReady ? "installed" : "not installed"}
            </span>
            {!status?.clientReady && (
              <button
                className={btn}
                disabled={busy !== null}
                title="Installs Qualcomm's official qai-hub package for this app only. Your own Python packages are not changed."
                onClick={() => void run("setup", () => aihubCloudSetup(setProgress), () => "AI Hub client installed.")}
              >
                <PackageOpen className="w-3.5 h-3.5" strokeWidth={1.6} />
                {busy === "setup" ? "Installing..." : "Set up client"}
              </button>
            )}
          </div>
          {busy === "setup" && progress && (
            <div className="font-mono-tabular text-[11px] text-muted truncate pl-[32px]">{maskSentence(progress.message)}</div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <span className="w-[20px] font-mono-tabular text-muted">2</span>
            <span className="text-fg w-[190px]">API token</span>
            <span className={`font-mono-tabular text-[11px] w-[88px] ${status?.tokenSaved ? "text-ok" : "text-muted"}`}>
              {status?.tokenSaved ? maskSentence(`saved ${status.tokenHint ?? ""}`) : "not saved"}
            </span>
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="paste your token here"
              aria-label="AI Hub API token"
              className={`${field} w-[280px]`}
            />
            <button className={btn} disabled={busy !== null || token.trim().length < 8} onClick={() => void saveToken()}>
              Save
            </button>
            {status?.tokenSaved && (
              <button
                className={btn}
                disabled={busy !== null}
                title="Remove the token from the Windows Credential Manager"
                onClick={() => void run("clear", () => aihubTokenClear(), () => "Token removed.")}
              >
                <Trash2 className="w-3.5 h-3.5" strokeWidth={1.6} />
                Remove
              </button>
            )}
          </div>
          {status && !status.tokenSaved && (
            <div className="flex flex-wrap items-center gap-2 pl-[32px]">
              <button
                className={btn}
                title="Opens workbench.aihub.qualcomm.com/account in your browser"
                onClick={() => void openAihubAccount().catch((e) => setMsg({ ok: false, text: clean(e) }))}
              >
                <ExternalLink className="w-3.5 h-3.5" strokeWidth={1.6} />
                Get a token
              </button>
              <span className="text-[11px] text-muted">Sign in with your Qualcomm ID, then copy it from Account, Settings, API Token.</span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 pl-[32px]">
            <button
              className={btn}
              disabled={busy !== null || !ready}
              onClick={() => void run("check", () => aihubCloudCheck(), (n) => `Connected: ${n} devices visible to your account.`)}
            >
              {busy === "check" ? "Checking..." : "Test connection"}
            </button>
            <span className="text-[11px] text-muted">Contacts Qualcomm AI Hub with your token. Nothing runs until you press a button.</span>
          </div>
        </div>
      </section>

      <ConvertPanel ready={Boolean(ready)} busy={busy} hideNames={hideNames} onModelNames={setModelNames} run={run} onProgress={setProgress} onSubmitted={onSubmitted} />

      {(busy === "convert" || busy === "link" || busy?.startsWith("dl:")) && (
        <div className="flex items-center gap-3 text-[11.5px]" role="status">
          <div className="flex-1 h-[3px] bg-line rounded-full overflow-hidden">
            <div className="h-full bg-npu transition-[width]" style={{ width: `${progress?.downloaded ?? 0}%` }} />
          </div>
          <span className="font-mono-tabular text-muted truncate max-w-[50%]">
            {progress ? `${hideNames ? "" : `${progress.message} `}${progress.downloaded}%` : "Contacting AI Hub..."}
          </span>
          <button className={btn} onClick={() => void storeCancelTransfer()}>
            <X className="w-3 h-3" /> Cancel
          </button>
        </div>
      )}

      {msg && <div className={`text-[11.5px] font-mono-tabular break-words ${msg.ok ? "text-ok" : "text-brand"}`}>{maskSentence(msg.text)}</div>}

      {/* Jobs */}
      <section className="rounded-[6px] border border-line bg-pane overflow-hidden">
        <header className="px-3 py-2 border-b border-line flex items-center justify-between text-[12px] font-semibold">
          <span>Compile / Link jobs</span>
          <div className="flex gap-1.5">
          {picked.length > 0 && (
            <button className={btnPrimary} disabled={busy !== null || !ready} onClick={() => void linkPicked()} title="Link the DLCs of the selected compile jobs into one context binary">
              <Link2 className="w-3.5 h-3.5" strokeWidth={1.6} />
              {busy === "link" ? "Linking..." : `Link ${picked.length} selected`}
            </button>
          )}
          <button
            className={btn}
            disabled={busy !== null || !ready}
            onClick={async () => {
              const rows = await run("jobs", () => aihubJobs(50), (r) => `${r.length} compile/link job(s) found.`);
              if (rows) showRows(rows);
            }}
          >
            <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.6} />
            {busy === "jobs" ? "Loading..." : "Sync jobs"}
          </button>
          </div>
        </header>
        {jobs === null ? (
          <div className="p-3 text-[12px] text-muted">
            {ready ? "Press Sync jobs to list your jobs." : "Finish the two setup steps above, then sync."}
          </div>
        ) : jobs.length === 0 ? (
          <div className="p-3 text-[12px] text-muted">No compile or link jobs on this account.</div>
        ) : (
          <table className="w-full border-collapse text-[12px] font-mono-tabular">
            <thead>
              <tr className="bg-raised text-muted border-b border-line text-left">
                {["", "Job ID", "Kind", "Name", "Target device", "Status", "When", ""].map((h, i) => (
                  <th key={i} className="py-2 px-3 font-normal">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => {
                const d = downloads[j.id];
                return (
                  <Fragment key={j.id}>
                  <tr className="border-b border-line last:border-0">
                    <td className="py-2 pl-3">
                      {j.kind === "compile" && statusTone(j) !== "bad" && (
                        <input
                          type="checkbox"
                          className="accent-brand cursor-pointer"
                          checked={picked.includes(j.id)}
                          onChange={(e) => setPicked((p) => (e.target.checked ? [...p, j.id] : p.filter((x) => x !== j.id)))}
                          title="Select to link into a context binary"
                          aria-label={`Select job ${mask(j.id)} for linking`}
                        />
                      )}
                    </td>
                    <td className="py-2 px-3" title={hideNames ? "" : j.url}>{mask(j.id)}</td>
                    <td className="py-2 px-3">{kindLabel(j.kind)}</td>
                    <td className="py-2 px-3 font-sans">{mask(j.name)}</td>
                    <td className="py-2 px-3 font-sans">{j.device || "-"}</td>
                    <td className={`py-2 px-3 ${TONE[statusTone(j)]}`}>{j.state || "-"}</td>
                    <td className="py-2 px-3 text-muted">{formatJobDate(j.date)}</td>
                    <td className="py-2 px-3">
                      <div className="flex gap-1.5 justify-end">
                        {statusTone(j) === "bad" && (
                          <button className={btn} disabled={busy !== null} onClick={() => void explain(j)}>
                            {busy === `why:${j.id}` ? "Asking..." : "Why?"}
                          </button>
                        )}
                        {d && canImport(d) && wos !== "hide" && (
                          <button className={btn} disabled={busy !== null || wos === "dim"} onClick={() => void importBundle(j, d)} title={wos === "dim" ? snapdragonOnlyText(ko) : "Register the downloaded bundle with geniex (geniex pull --local-path)"}>
                            Import into GenieX
                          </button>
                        )}
                        {d && (!canImport(d) || wos !== "show") && (
                          <button className={btn} onClick={() => void openBundlesDir()} title="The downloaded file is kept in the bundles folder">
                            Show folder
                          </button>
                        )}
                        <button
                          className={btn}
                          disabled={busy !== null || !canDownload(j)}
                          title={canDownload(j) ? "Download this job's output" : "Only finished, successful jobs have an output"}
                          onClick={() => void download(j)}
                        >
                          <Download className="w-3.5 h-3.5" strokeWidth={1.6} />
                          {busy === `dl:${j.id}` ? "Downloading..." : "Download"}
                        </button>
                      </div>
                    </td>
                  </tr>
                  {reasons[j.id] && (
                    <tr className="border-b border-line last:border-0">
                      <td />
                      <td colSpan={7} className="pb-2 px-3 text-[11.5px] text-brand whitespace-pre-wrap break-words">
                        {hideNames ? (ko ? "이름 가리기를 켠 동안에는 숨깁니다." : "Hidden while names are hidden.") : reasons[j.id]}
                      </td>
                    </tr>
                  )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
      <p className="text-[11px] text-muted m-0 leading-relaxed">
        A context binary (.bin) is for your own app with the QNN SDK or ONNX Runtime; the chat in this app cannot run it.
        Chat needs a GenieX bundle ZIP. You can bake one from a chat model on Qualcomm's list outside this app, with the qai-hub-models package
        (checked with 0.70.0; x64 Python 3.11 to 3.13) and your AI Hub token:{" "}
        <span className="font-mono-tabular">
          qai-hub-models export qwen3_0_6b --checkpoint DEFAULT_W4A16 --runtime geniex_qairt --device &quot;Snapdragon X Elite CRD&quot; --skip-inferencing --zip-assets
        </span>
        . Change the model and the device to yours, then{" "}
        {wos === "show" ? "use Import Local Bundle in the AI Hub Store" : "copy it to a Snapdragon PC and import it in this app there"}. Weights you fine-tuned yourself must first go through Qualcomm's quantize step, which needs a large NVIDIA GPU; to chat with them here, turn them into GGUF instead (AI Hub Store, Import). Downloads go to the bundles folder; QAIRT runtime files are never bundled by this app.
      </p>
    </div>
  );
}
