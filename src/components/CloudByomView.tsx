import { Download, EyeOff, KeyRound, PackageOpen, RefreshCw, Shield, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { canDownload, formatBytes, formatJobDate, kindLabel, maskText, statusTone, type Tone } from "../lib/cloudJobs";
import {
  aihubCloudCheck,
  aihubCloudSetup,
  aihubCloudStatus,
  aihubJobDownload,
  aihubJobs,
  aihubTokenClear,
  aihubTokenSave,
  geniexImportBundle,
  openBundlesDir,
} from "../lib/tauri";
import { useModelStore } from "../stores/useModelStore";
import { useStudioStore } from "../stores/useStudioStore";
import type { CloudJob, CloudStatus, Downloaded, InstallProgress } from "../types/studio";
import { btn, btnPrimary, field } from "./store/ui";

const TONE: Record<Tone, string> = {
  ok: "text-[#34D399]",
  run: "text-[#FBBF24]",
  bad: "text-[#E31837]",
  idle: "text-[#8B92A5]",
};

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
  const [demo, setDemo] = useState(false);
  const [downloads, setDownloads] = useState<Record<string, Downloaded>>({});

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
      setMsg({ ok: false, text: clean(e) });
      appendLog("aihub", `Failed: ${clean(e)}`);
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
    const d = await run(`dl:${job.id}`, () => aihubJobDownload(job.id), (r) => `Downloaded ${formatBytes(r.bytes)} to ${r.path}`);
    if (d) setDownloads((m) => ({ ...m, [job.id]: d }));
  };

  const importBundle = async (job: CloudJob, d: Downloaded) => {
    // The bundle comes from the user's own AI Hub job, so there is no catalog license to ask for.
    const name = `job-${job.id}`;
    const r = await run(`imp:${job.id}`, () => geniexImportBundle(d.path, name, null, () => {}), (n) => `Imported as ${n}.`);
    if (r) void useModelStore.getState().refresh();
  };

  const mask = (s: string) => (demo ? maskText(s) : s);
  const ready = status?.clientReady && status.tokenSaved;
  const stepsDone = [status?.clientReady, status?.tokenSaved].filter(Boolean).length;

  return (
    <div className="flex-1 overflow-y-auto p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[14px] font-semibold text-[#E5E7EB] m-0">Qualcomm AI Hub Cloud Bridge (BYOM)</h2>
          <p className="text-[12px] text-[#8B92A5] m-0 mt-0.5 flex items-center gap-1.5">
            <Shield className="w-3.5 h-3.5 text-[#34D399] shrink-0" strokeWidth={1.6} />
            Your own Compile and Link jobs. The API token lives in the Windows Credential Manager and is handed to the
            isolated qai-hub client only for each call.
          </p>
        </div>
        <label className="flex items-center gap-2 text-[12px] text-[#8B92A5] cursor-pointer" title="Hide job ids and names, for customer demos">
          <EyeOff className="w-3.5 h-3.5" strokeWidth={1.6} />
          Demo mode
          <input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} className="accent-[#E31837]" />
        </label>
      </div>

      {/* Setup */}
      <section className="rounded-[6px] border border-[#232734] bg-[#12141A]">
        <header className="px-3 py-2 border-b border-[#232734] flex items-center justify-between text-[12px] font-semibold">
          <span className="flex items-center gap-1.5">
            <KeyRound className="w-3.5 h-3.5" strokeWidth={1.6} />
            Connection
          </span>
          <span className={`font-mono-tabular text-[11px] font-normal ${ready ? "text-[#34D399]" : "text-[#FBBF24]"}`}>
            {ready ? "READY" : `SETUP ${stepsDone}/2`}
          </span>
        </header>
        <div className="p-3 space-y-3 text-[12px]">
          <div className="flex flex-wrap items-center gap-3">
            <span className="w-[20px] font-mono-tabular text-[#8B92A5]">1</span>
            <span className="text-[#E5E7EB] w-[190px]">qai-hub client (isolated venv)</span>
            <span className={`font-mono-tabular text-[11px] w-[88px] ${status?.clientReady ? "text-[#34D399]" : "text-[#8B92A5]"}`}>
              {status?.clientReady ? "installed" : "not installed"}
            </span>
            {!status?.clientReady && (
              <button
                className={btn}
                disabled={busy !== null}
                title="Creates the app's Python environment if needed and installs the official qai-hub package from PyPI"
                onClick={() => void run("setup", () => aihubCloudSetup(setProgress), () => "qai-hub client installed.")}
              >
                <PackageOpen className="w-3.5 h-3.5" strokeWidth={1.6} />
                {busy === "setup" ? "Installing..." : "Set up client"}
              </button>
            )}
          </div>
          {busy === "setup" && progress && (
            <div className="font-mono-tabular text-[11px] text-[#8B92A5] truncate pl-[32px]">{progress.message}</div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <span className="w-[20px] font-mono-tabular text-[#8B92A5]">2</span>
            <span className="text-[#E5E7EB] w-[190px]">API token</span>
            <span className={`font-mono-tabular text-[11px] w-[88px] ${status?.tokenSaved ? "text-[#34D399]" : "text-[#8B92A5]"}`}>
              {status?.tokenSaved ? `saved ${status.tokenHint ?? ""}` : "not saved"}
            </span>
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="paste from AI Hub: Settings, API Token"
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

          <div className="flex flex-wrap items-center gap-2 pl-[32px]">
            <button
              className={btn}
              disabled={busy !== null || !ready}
              onClick={() => void run("check", () => aihubCloudCheck(), (n) => `Connected: ${n} devices visible to your account.`)}
            >
              {busy === "check" ? "Checking..." : "Test connection"}
            </button>
            <span className="text-[11px] text-[#8B92A5]">Contacts Qualcomm AI Hub with your token. Nothing runs until you press a button.</span>
          </div>
        </div>
      </section>

      {msg && <div className={`text-[11.5px] font-mono-tabular break-words ${msg.ok ? "text-[#34D399]" : "text-[#E31837]"}`}>{msg.text}</div>}

      {/* Jobs */}
      <section className="rounded-[6px] border border-[#232734] bg-[#12141A] overflow-hidden">
        <header className="px-3 py-2 border-b border-[#232734] flex items-center justify-between text-[12px] font-semibold">
          <span>Compile / Link jobs</span>
          <button
            className={btnPrimary}
            disabled={busy !== null || !ready}
            onClick={async () => {
              const rows = await run("jobs", () => aihubJobs(50), (r) => `${r.length} compile/link job(s) found.`);
              if (rows) setJobs(rows);
            }}
          >
            <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.6} />
            {busy === "jobs" ? "Loading..." : "Sync jobs"}
          </button>
        </header>
        {jobs === null ? (
          <div className="p-3 text-[12px] text-[#8B92A5]">
            {ready ? "Press Sync jobs to list your jobs." : "Finish the two setup steps above, then sync."}
          </div>
        ) : jobs.length === 0 ? (
          <div className="p-3 text-[12px] text-[#8B92A5]">No compile or link jobs on this account.</div>
        ) : (
          <table className="w-full border-collapse text-[12px] font-mono-tabular">
            <thead>
              <tr className="bg-[#181B23] text-[#8B92A5] border-b border-[#232734] text-left">
                {["Job ID", "Kind", "Name", "Target device", "Status", "When", ""].map((h) => (
                  <th key={h} className="py-2 px-3 font-normal">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => {
                const d = downloads[j.id];
                return (
                  <tr key={j.id} className="border-b border-[#232734] last:border-0">
                    <td className="py-2 px-3" title={demo ? "" : j.url}>{mask(j.id)}</td>
                    <td className="py-2 px-3">{kindLabel(j.kind)}</td>
                    <td className="py-2 px-3 font-sans">{mask(j.name)}</td>
                    <td className="py-2 px-3 font-sans">{j.device || "-"}</td>
                    <td className={`py-2 px-3 ${TONE[statusTone(j)]}`}>{j.state || "-"}</td>
                    <td className="py-2 px-3 text-[#8B92A5]">{formatJobDate(j.date)}</td>
                    <td className="py-2 px-3">
                      <div className="flex gap-1.5 justify-end">
                        {d?.isZip && (
                          <button className={btn} disabled={busy !== null} onClick={() => void importBundle(j, d)} title="Register the downloaded bundle with geniex (geniex pull --local-path)">
                            Import into GenieX
                          </button>
                        )}
                        {d && !d.isZip && (
                          <button className={btn} onClick={() => void openBundlesDir()} title="The output is not a GenieX bundle ZIP; it is kept in the bundles folder">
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
                );
              })}
            </tbody>
          </table>
        )}
      </section>
      <p className="text-[11px] text-[#8B92A5] m-0 leading-relaxed">
        A job output is only importable when it is a GenieX bundle ZIP. Export a full bundle with{" "}
        <span className="font-mono-tabular">qai_hub_models.models.&lt;model&gt;.export --target-runtime geniex_qairt</span>, then use
        Import Local Bundle in the AI Hub Store. Downloads go to the bundles folder; QAIRT runtime files are never bundled by this app.
      </p>
    </div>
  );
}
