//! "내 문서": answers from all the documents in the folders the user picked.
//!
//! A task in the background lists the folders, reads new and changed files, and, once the user has
//! downloaded the search model, works out what each passage means. Questions can be asked from the
//! first file on. Nothing here writes to the user's folders or sends anything to another PC.

pub mod embed;
pub mod passages;
mod scan;
pub mod store;

use crate::docs::{self, worker, DocError};
use crate::runtime::backend::LogSink;
use embed::Embedder;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use store::{Folder, Hit, Outcome, Problem, Query, Store, Waiting};
use tokio::sync::Notify;

/// About five hours of work for the search model on an ordinary PC. The newest are kept.
const MAX_FILES: usize = 5_000;
const MAX_PROBLEMS: usize = 200;
/// Files read at the same time, each in a process of its own.
const READERS: usize = 2;
/// Passages the search model gets at once. A question has to wait for them.
const GROUP: usize = 4;
/// A question waits this long for files that were changed just before it.
const CATCH_UP: Duration = Duration::from_millis(1500);
/// Folders that were looked at this recently are not looked at again for a question.
const FRESH: Duration = Duration::from_secs(10);
/// A search model that is starting or busy must not hold up an answer for longer.
const EMBED_WAIT: Duration = Duration::from_secs(20);
/// After the search model has failed.
const AGAIN_AFTER: Duration = Duration::from_secs(300);

/// Tells whether a reply is being written, which goes first.
pub type Busy = Arc<dyn Fn() -> bool + Send + Sync>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Meaning {
    /// There is no engine for the search model on this kind of PC.
    Unavailable,
    NoEngine,
    NoModel,
    Working,
    /// Waits for the PC to be plugged in.
    Battery,
    Failed,
    /// The rest is in folders that the user has paused.
    Paused,
    Ready,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub folders: Vec<Folder>,
    /// Files that were not read, or only in part: how many, and the first of them.
    pub problem_count: i64,
    pub problems: Vec<Problem>,
    pub bytes: u64,
    pub meaning: Meaning,
    pub seconds_left: Option<u64>,
    /// The folders hold more documents than are kept.
    pub too_many: bool,
    pub max_files: usize,
    /// Files are being looked for or read.
    pub reading: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FolderProblem {
    TooBroad,
    Known,
    Missing,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub hits: Vec<Hit>,
    /// Searched by meaning too, and not only by words.
    pub by_meaning: bool,
}

#[derive(Default)]
struct Pace {
    /// Passages in a second, over the last minute or so.
    speed: f64,
    left: i64,
    failed: Option<Instant>,
    looked: Option<Instant>,
}

pub struct Library {
    store: Mutex<Store>,
    embedder: Embedder,
    /// This program, which reads documents in copies of itself.
    reader: PathBuf,
    log: LogSink,
    wake: Notify,
    /// Counts the wishes to look at the folders, and up to which one all is listed and read.
    wanted: AtomicU64,
    listed: AtomicU64,
    settled: AtomicU64,
    asking: AtomicUsize,
    too_many: AtomicBool,
    battery_is_fine: AtomicBool,
    pace: Mutex<Pace>,
}

impl Library {
    /// `dir` is the app's own folder for the index and the search model.
    pub fn open(dir: &Path, engine_dir: PathBuf, reader: PathBuf, log: LogSink) -> Result<Self, String> {
        let store = Store::open(&dir.join("documents.db"))?;
        store.use_model(embed::FILE)?;
        Ok(Self {
            store: Mutex::new(store),
            embedder: Embedder::new(engine_dir, dir.join(embed::FILE), log.clone()),
            reader,
            log,
            wake: Notify::new(),
            wanted: AtomicU64::new(1),
            listed: AtomicU64::new(0),
            settled: AtomicU64::new(0),
            asking: AtomicUsize::new(0),
            too_many: AtomicBool::new(false),
            battery_is_fine: AtomicBool::new(false),
            pace: Mutex::new(Pace::default()),
        })
    }

    fn store(&self) -> MutexGuard<'_, Store> {
        self.store.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn pace(&self) -> MutexGuard<'_, Pace> {
        self.pace.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn embedder(&self) -> &Embedder {
        &self.embedder
    }

    // ---- what the screen asks for ---------------------------------------------------

    pub fn status(&self) -> Result<Status, String> {
        let (folders, (problem_count, problems), bytes) = {
            let store = self.store();
            (store.folders()?, store.problems(MAX_PROBLEMS)?, store.size())
        };
        let active = || folders.iter().filter(|f| !f.paused && !f.missing);
        let done = |f: &store::Folder| f.understood + f.failed == f.total;
        let settled = self.settled.load(Ordering::SeqCst) >= self.wanted.load(Ordering::SeqCst);
        let reading = !settled && active().next().is_some();
        let pace = self.pace();
        let meaning = if cfg!(target_arch = "aarch64") {
            Meaning::Unavailable
        } else if !self.embedder.has_engine() {
            Meaning::NoEngine
        } else if !self.embedder.has_model() {
            Meaning::NoModel
        } else if active().all(done) {
            if folders.iter().all(|f| f.missing || done(f)) { Meaning::Ready } else { Meaning::Paused }
        } else if pace.failed.is_some() {
            Meaning::Failed
        } else if self.waits_for_power() {
            Meaning::Battery
        } else {
            Meaning::Working
        };
        let seconds_left =
            (meaning == Meaning::Working && !reading && pace.speed > 0.0).then(|| (pace.left as f64 / pace.speed).ceil() as u64);
        let too_many = self.too_many.load(Ordering::Relaxed);
        Ok(Status { folders, problem_count, problems, bytes, meaning, seconds_left, too_many, max_files: MAX_FILES, reading })
    }

    pub fn add_folder(&self, path: &Path) -> Result<Option<FolderProblem>, String> {
        if !path.is_dir() {
            return Ok(Some(FolderProblem::Missing));
        }
        let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"));
        if scan::is_too_broad(path, home.as_deref().map(Path::new)) {
            return Ok(Some(FolderProblem::TooBroad));
        }
        if !self.store().add_folder(&path.to_string_lossy())? {
            return Ok(Some(FolderProblem::Known));
        }
        self.look();
        Ok(None)
    }

    pub fn remove_folder(&self, id: i64) -> Result<(), String> {
        self.store().remove_folder(id)?;
        // There may be room now for files of the other folders.
        self.look();
        Ok(())
    }

    pub fn pause_folder(&self, id: i64, paused: bool) -> Result<(), String> {
        self.store().set_paused(id, paused)?;
        self.look();
        Ok(())
    }

    pub fn clear(&self) -> Result<(), String> {
        let mut store = self.store();
        store.clear()?;
        store.use_model(embed::FILE)?;
        self.too_many.store(false, Ordering::Relaxed);
        Ok(())
    }

    /// Tries once more what has failed.
    pub fn retry(&self) -> Result<(), String> {
        self.store().retry()?;
        self.pace().failed = None;
        self.look();
        Ok(())
    }

    pub fn use_battery(&self) {
        self.battery_is_fine.store(true, Ordering::Relaxed);
        self.wake.notify_one();
    }

    /// Looks at the folders again.
    pub fn look(&self) -> u64 {
        let wish = self.wanted.fetch_add(1, Ordering::SeqCst) + 1;
        self.wake.notify_one();
        wish
    }

    /// Looks again unless that was done just now.
    pub fn look_if_old(&self) -> u64 {
        let fresh = self.pace().looked.is_some_and(|at| at.elapsed() < FRESH);
        if fresh { self.wanted.load(Ordering::SeqCst) } else { self.look() }
    }

    pub async fn search(self: &Arc<Self>, mut query: Query) -> Result<Found, String> {
        self.asking.fetch_add(1, Ordering::SeqCst);
        let _asking = Asking(self);
        let wish = self.look_if_old();
        let started = Instant::now();
        while self.settled.load(Ordering::SeqCst) < wish && started.elapsed() < CATCH_UP {
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
        query.vector = self.understand(&query).await;
        let by_meaning = query.vector.is_some();
        let this = self.clone();
        let hits = tokio::task::spawn_blocking(move || this.store().search(&query)).await.map_err(|e| e.to_string())??;
        Ok(Found { hits, by_meaning })
    }

    /// `None` without the search model, or when it does not work: words alone still find a lot.
    async fn understand(&self, query: &Query) -> Option<Vec<f32>> {
        if !self.embedder.has_engine() || !self.embedder.has_model() {
            return None;
        }
        let texts = [embed::for_question(&query.question)];
        match tokio::time::timeout(EMBED_WAIT, self.embedder.embed(&texts)).await {
            Ok(Ok(mut vectors)) => vectors.pop(),
            Ok(Err(e)) => {
                (self.log)("my-documents", &format!("searching by words only: {e}"));
                None
            }
            Err(_) => {
                (self.log)("my-documents", "searching by words only: the search model took too long");
                None
            }
        }
    }

    pub fn forget_model(&self) -> Result<(), String> {
        self.pace().failed = None;
        match std::fs::remove_file(self.embedder.model()) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        }
    }

    // ---- the work in the background --------------------------------------------------

    pub async fn run(self: Arc<Self>, busy: Busy) {
        loop {
            let went_on = match self.step(&busy).await {
                Ok(went_on) => went_on,
                Err(e) => {
                    (self.log)("my-documents", &e);
                    tokio::time::sleep(Duration::from_secs(5)).await;
                    false
                }
            };
            if !went_on {
                self.embedder.stop_if_idle().await;
                // The clock is for the battery, for a model that failed and for the engine.
                let _ = tokio::time::timeout(Duration::from_secs(30), self.wake.notified()).await;
            }
        }
    }

    /// Does the next piece of work. False when there is nothing to do.
    pub async fn step(self: &Arc<Self>, busy: &Busy) -> Result<bool, String> {
        let wish = self.wanted.load(Ordering::SeqCst);
        if self.listed.load(Ordering::SeqCst) < wish {
            self.list_folders().await?;
            self.listed.store(wish, Ordering::SeqCst);
            return Ok(true);
        }
        let waiting = self.store().waiting(READERS)?;
        if !waiting.is_empty() {
            self.while_busy(busy, false).await;
            let outcomes = futures_util::future::join_all(waiting.iter().map(|f| self.read_file(f))).await;
            for (file, (hash, outcome)) in waiting.iter().zip(outcomes) {
                self.store().save_file(file, hash.as_deref(), outcome)?;
            }
            return Ok(true);
        }
        self.settled.fetch_max(wish, Ordering::SeqCst);
        self.understand_passages(busy).await
    }

    async fn list_folders(self: &Arc<Self>) -> Result<(), String> {
        let this = self.clone();
        let work = move || {
            let folders = this.store().folders()?;
            let listings = folders.into_iter().map(|f| (f.id, scan::list(Path::new(&f.path)))).collect();
            let too_many = this.store().take_listing(listings, MAX_FILES)?;
            this.too_many.store(too_many, Ordering::Relaxed);
            this.pace().looked = Some(Instant::now());
            Ok(())
        };
        tokio::task::spawn_blocking(work).await.map_err(|e| e.to_string())?
    }

    async fn read_file(&self, file: &Waiting) -> (Option<String>, Outcome) {
        let failed = |e: DocError| {
            let code = serde_json::to_value(e).ok().and_then(|v| v.as_str().map(String::from));
            Outcome::Failed(code.unwrap_or_else(|| "broken".into()))
        };
        if file.size > docs::MAX_BYTES as i64 {
            return (None, failed(DocError::TooBig));
        }
        let Ok(data) = tokio::fs::read(&file.path).await else {
            return (None, Outcome::Failed(store::UNREADABLE.into()));
        };
        let hash = format!("{:x}", Sha256::digest(&data));
        if file.hash.as_ref() == Some(&hash) {
            return (None, Outcome::Same);
        }
        let outcome = match worker::read_in(&self.reader, &data, None).await {
            Ok(doc) => {
                let name = Path::new(&file.path).file_name().unwrap_or_default().to_string_lossy();
                let (title, passages) = passages::of_document(&name, &doc.blocks);
                Outcome::Read { title, passages, partial: doc.incomplete || !doc.unread_pages.is_empty() }
            }
            Err(e) => failed(e),
        };
        // Without the hash of a file that failed, trying again would really read it again.
        (matches!(outcome, Outcome::Read { .. }).then_some(hash), outcome)
    }

    fn waits_for_power(&self) -> bool {
        !self.battery_is_fine.load(Ordering::Relaxed) && embed::on_battery()
    }

    async fn while_busy(&self, busy: &Busy, for_questions: bool) {
        while busy() || (for_questions && self.asking.load(Ordering::SeqCst) > 0) {
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
    }

    async fn understand_passages(&self, busy: &Busy) -> Result<bool, String> {
        let resting = self.pace().failed.is_some_and(|at| at.elapsed() < AGAIN_AFTER);
        if !self.embedder.has_engine() || !self.embedder.has_model() || resting || self.waits_for_power() {
            return Ok(false);
        }
        let (passages, left) = {
            let store = self.store();
            (store.without_vector(GROUP * 16)?, store.count_without_vector()?)
        };
        if passages.is_empty() {
            return Ok(false);
        }
        self.pace().left = left;
        for group in passages.chunks(GROUP) {
            self.while_busy(busy, true).await;
            // New files, a folder taken out, or the last bit of battery.
            if self.listed.load(Ordering::SeqCst) < self.wanted.load(Ordering::SeqCst) || self.waits_for_power() {
                break;
            }
            let started = Instant::now();
            let texts: Vec<String> = group.iter().map(|(_, title, p)| embed::for_passage(title, &p.head, &p.body())).collect();
            let vectors = match self.embedder.embed(&texts).await {
                Ok(vectors) => vectors,
                Err(e) => {
                    self.pace().failed = Some(Instant::now());
                    return Err(e);
                }
            };
            let made: Vec<_> = group.iter().cloned().zip(vectors).map(|((id, title, p), v)| (id, title, p, v)).collect();
            self.store().save_vectors(&made)?;
            let mut pace = self.pace();
            let speed = group.len() as f64 / started.elapsed().as_secs_f64().max(0.001);
            pace.speed = if pace.speed == 0.0 { speed } else { pace.speed * 0.95 + speed * 0.05 };
            pace.left -= group.len() as i64;
            pace.failed = None;
        }
        Ok(true)
    }
}

struct Asking<'a>(&'a Library);

impl Drop for Asking<'_> {
    fn drop(&mut self) {
        self.0.asking.fetch_sub(1, Ordering::SeqCst);
    }
}
