//! Windows Job Object that kills every assigned child process when the last
//! handle to the job closes (i.e. when GenieX Studio exits or crashes).
//! This is what prevents orphaned `llama-server.exe` / `geniex.exe` processes.

#[cfg(windows)]
mod imp {
    use std::ffi::c_void;
    use std::sync::OnceLock;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, IsProcessInJob, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_QUOTA,
        PROCESS_TERMINATE,
    };

    pub struct JobObject(HANDLE);

    // A job HANDLE is just a kernel object id; it is safe to share across threads.
    unsafe impl Send for JobObject {}
    unsafe impl Sync for JobObject {}

    impl JobObject {
        pub fn new() -> Result<Self, String> {
            unsafe {
                let handle = CreateJobObjectW(None, PCWSTR::null())
                    .map_err(|e| format!("CreateJobObjectW failed: {e}"))?;

                let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

                if let Err(e) = SetInformationJobObject(
                    handle,
                    JobObjectExtendedLimitInformation,
                    &info as *const _ as *const c_void,
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                ) {
                    let _ = CloseHandle(handle);
                    return Err(format!("SetInformationJobObject failed: {e}"));
                }
                Ok(Self(handle))
            }
        }

        pub fn assign_pid(&self, pid: u32) -> Result<(), String> {
            unsafe {
                let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
                    .map_err(|e| format!("OpenProcess({pid}) failed: {e}"))?;
                // A child that already belongs to this job (inherited from the app) is covered.
                let mut member = windows::Win32::Foundation::BOOL(0);
                if IsProcessInJob(process, self.0, &mut member).is_ok() && member.as_bool() {
                    eprintln!("[job] pid {pid} was already a member of the kill-on-close job");
                    let _ = CloseHandle(process);
                    return Ok(());
                }
                let result = AssignProcessToJobObject(self.0, process).map_err(|e| {
                    let mut any = windows::Win32::Foundation::BOOL(0);
                    let in_any_job = IsProcessInJob(process, HANDLE::default(), &mut any).is_ok() && any.as_bool();
                    let mut exit = 0u32;
                    let alive = GetExitCodeProcess(process, &mut exit).is_ok() && exit == 259;
                    format!("AssignProcessToJobObject({pid}) failed: {e} (child in another job: {in_any_job}, still running: {alive})")
                });
                let _ = CloseHandle(process);
                result
            }
        }
    }

    impl Drop for JobObject {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }

    static GLOBAL: OnceLock<Result<JobObject, String>> = OnceLock::new();

    pub fn global() -> Result<&'static JobObject, String> {
        GLOBAL
            .get_or_init(JobObject::new)
            .as_ref()
            .map_err(|e| e.clone())
    }
}

#[cfg(not(windows))]
mod imp {
    pub struct JobObject;
    impl JobObject {
        pub fn new() -> Result<Self, String> {
            Ok(Self)
        }
        pub fn assign_pid(&self, _pid: u32) -> Result<(), String> {
            Ok(())
        }
    }
    pub fn global() -> Result<&'static JobObject, String> {
        static G: JobObject = JobObject;
        Ok(&G)
    }
}

#[cfg(test)]
use imp::JobObject;

/// Assigns a child process to the app-wide kill-on-close job.
pub fn assign_to_global_job(pid: u32) -> Result<(), String> {
    imp::global()?.assign_pid(pid)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};
    use std::time::Duration;

    /// Same shape as `spawn_managed`: the process-wide job, a hidden child with piped stdio,
    /// assigned right after spawn, several times in a row.
    #[test]
    fn global_job_accepts_hidden_piped_children_repeatedly() {
        use std::os::windows::process::CommandExt;
        for round in 0..3 {
            let mut child = Command::new("ping")
                .args(["-n", "30", "127.0.0.1"])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .creation_flags(0x0800_0000)
                .spawn()
                .expect("spawn ping");
            let r = assign_to_global_job(child.id());
            let _ = child.kill();
            r.unwrap_or_else(|e| panic!("round {round}: {e}"));
        }
    }

    #[test]
    fn closing_the_job_kills_the_child() {
        let mut child = Command::new("ping")
            .args(["-n", "60", "127.0.0.1"])
            .stdout(Stdio::null())
            .spawn()
            .expect("spawn ping");

        let job = JobObject::new().expect("create job");
        job.assign_pid(child.id()).expect("assign child to job");

        assert!(child.try_wait().unwrap().is_none(), "child should be running");
        drop(job);

        // KILL_ON_JOB_CLOSE terminates the process asynchronously.
        let mut exited = false;
        for _ in 0..50 {
            if child.try_wait().unwrap().is_some() {
                exited = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        if !exited {
            let _ = child.kill();
        }
        assert!(exited, "child must exit once the job handle is closed");
    }
}
