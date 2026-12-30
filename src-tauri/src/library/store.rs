//! The search index: one SQLite file apart from the chats. It holds a second copy of the text of
//! the user's documents, so what is taken out of it must be gone from the file too.
//!
//! Everything in it can be made again from the documents. A file that cannot be opened, or that an
//! other version of the app made, is replaced; only the list of folders is carried over.

use super::passages::{stem, terms, Passage};
use super::scan::{Found, Listing};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

const VERSION: i64 = 1;

/// `words` holds no text, only which passage has which word. Its words come from `passages::terms`:
/// SQLite's own way to find parts of words (trigram) does not find Korean words of two letters.
const SCHEMA: &str = "
CREATE TABLE folders (
    id      INTEGER PRIMARY KEY,
    path    TEXT NOT NULL UNIQUE,
    paused  INTEGER NOT NULL DEFAULT 0,
    missing INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE files (
    id        INTEGER PRIMARY KEY,
    folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    path      TEXT NOT NULL UNIQUE,
    name      TEXT NOT NULL,
    size      INTEGER NOT NULL,
    modified  INTEGER NOT NULL,
    hash      TEXT,
    waiting   INTEGER NOT NULL DEFAULT 1,
    error     TEXT,
    title     TEXT NOT NULL DEFAULT ''
);
CREATE INDEX files_waiting ON files(modified DESC) WHERE waiting;
CREATE TABLE passages (
    id      INTEGER PRIMARY KEY,
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    seq     INTEGER NOT NULL,
    hash    BLOB NOT NULL,
    content TEXT NOT NULL
);
CREATE INDEX passages_file ON passages(file_id, seq);
CREATE TABLE vectors (
    passage_id INTEGER PRIMARY KEY REFERENCES passages(id) ON DELETE CASCADE,
    vector     BLOB NOT NULL
);
CREATE VIRTUAL TABLE words USING fts5(
    t, content='', contentless_delete=1,
    tokenize=\"unicode61 remove_diacritics 0 tokenchars '.'\"
);
CREATE TABLE facts (name TEXT PRIMARY KEY, value TEXT NOT NULL);
";

/// Read, but not all of it: pages that are pictures, or a very long document.
pub const PARTIAL: &str = "partial";
pub const CLOUD_ONLY: &str = "cloudOnly";
/// Open in another program, or not allowed.
pub const UNREADABLE: &str = "unreadable";

/// Passages, about 25 pages.
const BEGINNING: i64 = 100;
/// What the two ways of searching look at.
const CANDIDATES: usize = 100;

pub struct Store {
    path: PathBuf,
    db: Connection,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub id: i64,
    pub path: String,
    pub name: String,
    pub paused: bool,
    /// Not there now: unplugged, moved or deleted.
    pub missing: bool,
    pub total: i64,
    /// Files that need no more reading, those that cannot be read included.
    pub read: i64,
    pub failed: i64,
    /// Files that can be found by their meaning.
    pub understood: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Problem {
    pub name: String,
    pub path: String,
    pub error: String,
}

#[derive(Debug, Clone)]
pub struct Waiting {
    pub id: i64,
    pub path: String,
    pub size: i64,
    pub hash: Option<String>,
}

/// A file as the reader found it.
pub enum Outcome {
    /// Saved again without a change.
    Same,
    Read { title: String, passages: Vec<Passage>, partial: bool },
    Failed(String),
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FileInfo {
    pub id: i64,
    pub name: String,
    pub path: String,
    /// The folder and the folders in it that lead to the file.
    pub place: String,
    pub modified: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    #[serde(flatten)]
    pub passage: Passage,
    /// Its place in the document.
    pub seq: i64,
    pub title: String,
    pub file: FileInfo,
    /// How close its meaning is to the question, up to 1. Not known without the search model.
    pub closeness: Option<f32>,
}

#[derive(Debug, Default)]
pub struct Query {
    /// As it was asked, for the search model.
    pub question: String,
    /// The question without words such as "문서에서 찾아 줘".
    pub words: String,
    /// The same of the question before: "그럼 잔금은요?" says little by itself.
    pub before: String,
    pub vector: Option<Vec<f32>>,
    /// Only this file.
    pub path: Option<String>,
    pub limit: usize,
}

type Result<T> = std::result::Result<T, String>;

fn text(e: rusqlite::Error) -> String {
    format!("search index: {e}")
}

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let there = path.exists();
        if there {
            if let Ok(db) = connect(path) {
                let version = db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0));
                let sound = db.query_row("PRAGMA quick_check(1)", [], |r| r.get::<_, String>(0));
                if version == Ok(VERSION) && sound.as_deref() == Ok("ok") {
                    return Ok(Self { path: path.to_path_buf(), db });
                }
            }
        }
        let folders = if there { folders_of(path) } else { Vec::new() };
        let store = Self::create(path)?;
        for folder in folders {
            store.db.execute("INSERT OR IGNORE INTO folders (path) VALUES (?1)", [folder]).map_err(text)?;
        }
        Ok(store)
    }

    fn create(path: &Path) -> Result<Self> {
        for end in ["", "-wal", "-shm"] {
            let file = PathBuf::from(format!("{}{end}", path.display()));
            if file.exists() {
                std::fs::remove_file(&file).map_err(|e| format!("cannot replace the search index: {e}"))?;
            }
        }
        let db = connect(path).map_err(text)?;
        db.execute_batch(&format!("BEGIN; {SCHEMA} PRAGMA user_version = {VERSION}; COMMIT;")).map_err(text)?;
        Ok(Self { path: path.to_path_buf(), db })
    }

    /// Bytes on disk.
    pub fn size(&self) -> u64 {
        ["", "-wal"].iter().filter_map(|end| std::fs::metadata(format!("{}{end}", self.path.display())).ok()).map(|m| m.len()).sum()
    }

    // ---- folders ------------------------------------------------------------------

    pub fn folders(&self) -> Result<Vec<Folder>> {
        let mut found = self
            .db
            .prepare_cached(
                "SELECT d.id, d.path, d.paused, d.missing, COUNT(f.id), COALESCE(SUM(NOT f.waiting), 0),
                        COALESCE(SUM(NOT f.waiting AND f.error IS NOT NULL AND f.error != ?1), 0)
                 FROM folders d LEFT JOIN files f ON f.folder_id = d.id GROUP BY d.id ORDER BY d.id",
            )
            .map_err(text)?;
        let rows = found
            .query_map([PARTIAL], |r| {
                let path: String = r.get(1)?;
                Ok(Folder {
                    id: r.get(0)?,
                    name: folder_name(&path),
                    path,
                    paused: r.get(2)?,
                    missing: r.get(3)?,
                    total: r.get(4)?,
                    read: r.get(5)?,
                    failed: r.get(6)?,
                    understood: 0,
                })
            })
            .map_err(text)?;
        let mut folders = rows.collect::<rusqlite::Result<Vec<_>>>().map_err(text)?;
        // Files that still have a passage without a vector.
        let mut open = self
            .db
            .prepare_cached(
                "SELECT f.folder_id, COUNT(DISTINCT f.id) FROM passages p JOIN files f ON f.id = p.file_id
                 WHERE NOT f.waiting AND p.id NOT IN (SELECT passage_id FROM vectors) GROUP BY f.folder_id",
            )
            .map_err(text)?;
        let rows = open.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))).map_err(text)?;
        let open: HashMap<i64, i64> = rows.collect::<rusqlite::Result<_>>().map_err(text)?;
        for folder in &mut folders {
            folder.understood = folder.read - folder.failed - open.get(&folder.id).copied().unwrap_or(0);
        }
        Ok(folders)
    }

    /// False when the folder is in one that is searched already.
    pub fn add_folder(&mut self, path: &str) -> Result<bool> {
        let new = Path::new(path);
        let known = self.folders()?;
        if known.iter().any(|f| new.starts_with(&f.path)) {
            return Ok(false);
        }
        let tx = self.db.transaction().map_err(text)?;
        tx.execute("INSERT INTO folders (path) VALUES (?1)", [path]).map_err(text)?;
        let id = tx.last_insert_rowid();
        for inner in known.iter().filter(|f| Path::new(&f.path).starts_with(new)) {
            tx.execute("UPDATE files SET folder_id = ?1 WHERE folder_id = ?2", [id, inner.id]).map_err(text)?;
            tx.execute("DELETE FROM folders WHERE id = ?1", [inner.id]).map_err(text)?;
        }
        tx.commit().map_err(text)?;
        Ok(true)
    }

    pub fn remove_folder(&mut self, id: i64) -> Result<()> {
        let tx = self.db.transaction().map_err(text)?;
        tx.execute(
            "DELETE FROM words WHERE rowid IN (SELECT p.id FROM passages p JOIN files f ON f.id = p.file_id WHERE f.folder_id = ?1)",
            [id],
        )
        .map_err(text)?;
        tx.execute("DELETE FROM folders WHERE id = ?1", [id]).map_err(text)?;
        tx.commit().map_err(text)?;
        self.compact()
    }

    /// Writes the file anew, without what was deleted.
    fn compact(&self) -> Result<()> {
        self.db
            .execute_batch("INSERT INTO words(words) VALUES('optimize'); VACUUM; PRAGMA wal_checkpoint(TRUNCATE);")
            .map_err(text)
    }

    pub fn set_paused(&self, id: i64, paused: bool) -> Result<()> {
        self.db.execute("UPDATE folders SET paused = ?2 WHERE id = ?1", params![id, paused]).map(|_| ()).map_err(text)
    }

    /// Everything, the list of folders too.
    pub fn clear(&mut self) -> Result<()> {
        // Windows does not delete an open file.
        self.db = Connection::open_in_memory().map_err(text)?;
        *self = Self::create(&self.path)?;
        Ok(())
    }

    // ---- files --------------------------------------------------------------------

    /// Takes over what the folders hold now. `None` for a folder that is not there: its files stay.
    /// Only the `most` newest files are kept; true when there were more.
    pub fn take_listing(&mut self, listings: Vec<(i64, Option<Listing>)>, most: usize) -> Result<bool> {
        struct Known {
            id: i64,
            folder: i64,
            size: i64,
            modified: i64,
            waiting: bool,
            error: Option<String>,
        }
        let tx = self.db.transaction().map_err(text)?;
        let mut known: HashMap<String, Known> = {
            let mut all = tx.prepare("SELECT path, id, folder_id, size, modified, waiting, error FROM files").map_err(text)?;
            let rows = all
                .query_map([], |r| {
                    let (id, folder, size) = (r.get(1)?, r.get(2)?, r.get(3)?);
                    Ok((r.get(0)?, Known { id, folder, size, modified: r.get(4)?, waiting: r.get(5)?, error: r.get(6)? }))
                })
                .map_err(text)?;
            rows.collect::<rusqlite::Result<_>>().map_err(text)?
        };

        let mut found: Vec<(i64, Found)> = Vec::new();
        // Where a file that was not found can still be.
        let (mut closed, mut away) = (Vec::new(), Vec::new());
        for (folder, listing) in listings {
            tx.execute("UPDATE folders SET missing = ?2 WHERE id = ?1", params![folder, listing.is_none()]).map_err(text)?;
            match listing {
                Some(listing) => {
                    closed.extend(listing.closed);
                    found.extend(listing.files.into_iter().map(|f| (folder, f)));
                }
                None => away.push(folder),
            }
        }
        found.sort_by(|a, b| b.1.modified.cmp(&a.1.modified).then_with(|| a.1.path.cmp(&b.1.path)));
        let more = found.len() > most;
        found.truncate(most);

        let mut new = Vec::new();
        for (folder, file) in found {
            let Some(old) = known.remove(&file.path) else {
                new.push((folder, file));
                continue;
            };
            let same = old.size == file.size && old.modified == file.modified;
            // These two can pass by themselves.
            let again = matches!(old.error.as_deref(), Some(UNREADABLE | CLOUD_ONLY)) && !file.cloud_only;
            if same && !again {
                if old.folder != folder {
                    tx.execute("UPDATE files SET folder_id = ?2 WHERE id = ?1", [old.id, folder]).map_err(text)?;
                }
                // A file whose text is known stays known when OneDrive takes it off the PC.
                if !(old.waiting && file.cloud_only) {
                    continue;
                }
            }
            if file.cloud_only {
                forget_text(&tx, old.id).map_err(text)?;
            }
            tx.execute(
                "UPDATE files SET folder_id = ?2, size = ?3, modified = ?4, waiting = ?5, error = COALESCE(?6, error) WHERE id = ?1",
                params![old.id, folder, file.size, file.modified, !file.cloud_only, file.cloud_only.then_some(CLOUD_ONLY)],
            )
            .map_err(text)?;
        }
        known.retain(|path, k| !away.contains(&k.folder) && !closed.iter().any(|dir| Path::new(path).starts_with(dir)));
        for (folder, file) in new {
            // Moved or renamed: the same size and the same time to the millisecond.
            let mut twins = known.iter().filter(|(path, k)| {
                k.size == file.size && k.modified == file.modified && k.error.is_none() && ending(path) == ending(&file.path)
            });
            let moved = match (twins.next(), twins.next()) {
                (Some((path, _)), None) => Some(path.clone()),
                _ => None,
            };
            if let Some(old) = moved.and_then(|path| known.remove(&path)) {
                tx.execute(
                    "UPDATE files SET folder_id = ?2, path = ?3, name = ?4 WHERE id = ?1",
                    params![old.id, folder, file.path, file.name],
                )
                .map_err(text)?;
                continue;
            }
            tx.execute(
                "INSERT INTO files (folder_id, path, name, size, modified, waiting, error) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    folder, file.path, file.name, file.size, file.modified,
                    !file.cloud_only, file.cloud_only.then_some(CLOUD_ONLY)
                ],
            )
            .map_err(text)?;
        }
        let gone = !known.is_empty();
        for old in known.values() {
            forget_text(&tx, old.id).map_err(text)?;
            tx.execute("DELETE FROM files WHERE id = ?1", [old.id]).map_err(text)?;
        }
        tx.commit().map_err(text)?;
        if gone {
            self.compact()?;
        }
        Ok(more)
    }

    /// The newest files that have to be read.
    pub fn waiting(&self, most: usize) -> Result<Vec<Waiting>> {
        let mut found = self
            .db
            .prepare_cached(
                "SELECT f.id, f.path, f.size, f.hash FROM files f JOIN folders d ON d.id = f.folder_id
                 WHERE f.waiting AND NOT d.paused AND NOT d.missing ORDER BY f.modified DESC LIMIT ?1",
            )
            .map_err(text)?;
        let rows = found
            .query_map([most as i64], |r| Ok(Waiting { id: r.get(0)?, path: r.get(1)?, size: r.get(2)?, hash: r.get(3)? }))
            .map_err(text)?;
        rows.collect::<rusqlite::Result<_>>().map_err(text)
    }

    /// Does nothing when the file was taken out meanwhile.
    pub fn save_file(&mut self, file: &Waiting, hash: Option<&str>, outcome: Outcome) -> Result<()> {
        let tx = self.db.transaction().map_err(text)?;
        let there = tx
            .query_row("SELECT name FROM files WHERE id = ?1 AND path = ?2", params![file.id, file.path], |r| r.get::<_, String>(0))
            .optional()
            .map_err(text)?;
        let Some(name) = there else { return Ok(()) };
        let mut title = None;
        let error = match outcome {
            Outcome::Same => None,
            // Its old text is better than none: the file is only busy.
            Outcome::Failed(error) if error == UNREADABLE => Some(error),
            Outcome::Failed(error) => {
                forget_text(&tx, file.id).map_err(text)?;
                Some(error)
            }
            Outcome::Read { title: new, passages, partial } => {
                write_passages(&tx, file.id, &name, &new, &passages).map_err(text)?;
                title = Some(new);
                partial.then(|| PARTIAL.to_string())
            }
        };
        // The same content read before keeps what was said about it.
        let same = title.is_none() && error.is_none();
        tx.execute(
            "UPDATE files SET waiting = 0, error = CASE WHEN ?5 THEN NULLIF(error, ?6) ELSE ?2 END,
                              title = COALESCE(?3, title), hash = COALESCE(?4, hash) WHERE id = ?1",
            params![file.id, error, title, hash, same, UNREADABLE],
        )
        .map_err(text)?;
        tx.commit().map_err(text)
    }

    /// Reads the failed files once more.
    pub fn retry(&self) -> Result<()> {
        self.db
            .execute("UPDATE files SET waiting = 1, hash = NULL WHERE error IS NOT NULL AND error NOT IN (?1, ?2)", [PARTIAL, CLOUD_ONLY])
            .map(|_| ())
            .map_err(text)
    }

    pub fn problems(&self, most: usize) -> Result<(i64, Vec<Problem>)> {
        let count = self.db.query_row("SELECT COUNT(*) FROM files WHERE error IS NOT NULL", [], |r| r.get(0)).map_err(text)?;
        let mut found = self
            .db
            .prepare_cached("SELECT name, path, error FROM files WHERE error IS NOT NULL ORDER BY error, modified DESC LIMIT ?1")
            .map_err(text)?;
        let rows = found
            .query_map([most as i64], |r| Ok(Problem { name: r.get(0)?, path: r.get(1)?, error: r.get(2)? }))
            .map_err(text)?;
        Ok((count, rows.collect::<rusqlite::Result<_>>().map_err(text)?))
    }

    // ---- vectors ------------------------------------------------------------------

    /// A vector means something only next to those of the same model.
    pub fn use_model(&self, model: &str) -> Result<()> {
        let known: Option<String> =
            self.db.query_row("SELECT value FROM facts WHERE name = 'model'", [], |r| r.get(0)).optional().map_err(text)?;
        if known.as_deref() == Some(model) {
            return Ok(());
        }
        self.db.execute("DELETE FROM vectors", []).map_err(text)?;
        self.db.execute("INSERT OR REPLACE INTO facts VALUES ('model', ?1)", [model]).map(|_| ()).map_err(text)
    }

    /// Passages without a vector, of the newest files first: id, title and passage. What comes after
    /// the beginning of a very long file waits for the other files: a log of a few MB takes minutes.
    pub fn without_vector(&self, most: usize) -> Result<Vec<(i64, String, Passage)>> {
        let mut found = self
            .db
            .prepare_cached(&format!(
                "SELECT p.id, f.title, p.content FROM passages p JOIN files f ON f.id = p.file_id JOIN folders d ON d.id = f.folder_id
                 WHERE NOT d.paused AND p.id NOT IN (SELECT passage_id FROM vectors)
                 ORDER BY p.seq >= {BEGINNING}, f.modified DESC, p.id LIMIT ?1",
            ))
            .map_err(text)?;
        let rows = found
            .query_map([most as i64], |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, String>(2)?)))
            .map_err(text)?;
        let rows = rows.collect::<rusqlite::Result<Vec<_>>>().map_err(text)?;
        Ok(rows.into_iter().filter_map(|(id, title, p)| Some((id, title, serde_json::from_str(&p).ok()?))).collect())
    }

    pub fn count_without_vector(&self) -> Result<i64> {
        self.db
            .query_row(
                "SELECT COUNT(*) FROM passages p JOIN files f ON f.id = p.file_id JOIN folders d ON d.id = f.folder_id
                 WHERE NOT d.paused AND p.id NOT IN (SELECT passage_id FROM vectors)",
                [],
                |r| r.get(0),
            )
            .map_err(text)
    }

    /// `title` and `passage` have to be what the vector was made of: the row may be another by now.
    pub fn save_vectors(&mut self, made: &[(i64, String, Passage, Vec<f32>)]) -> Result<()> {
        let tx = self.db.transaction().map_err(text)?;
        for (id, title, passage, vector) in made {
            tx.execute(
                "INSERT OR REPLACE INTO vectors SELECT id, ?2 FROM passages WHERE id = ?1 AND hash = ?3",
                params![id, small(vector), hash_of(title, passage).as_slice()],
            )
            .map_err(text)?;
        }
        tx.commit().map_err(text)
    }

    // ---- searching ----------------------------------------------------------------

    pub fn search(&self, q: &Query) -> Result<Vec<Hit>> {
        let file: Option<i64> = match &q.path {
            None => None,
            Some(path) => {
                let id = self.db.query_row("SELECT id FROM files WHERE path = ?1", [path], |r| r.get(0)).optional().map_err(text)?;
                // Not in the index (any more), so nothing in it is found.
                Some(id.unwrap_or(-1))
            }
        };
        let words = self.by_words(q, file)?;
        let (meaning, unknown) = match &q.vector {
            Some(v) => self.by_meaning(v, file)?,
            None => (Vec::new(), HashSet::new()),
        };
        let closeness: HashMap<i64, f32> = meaning.iter().copied().collect();
        let order = merge(&meaning.iter().map(|m| m.0).collect::<Vec<_>>(), &words, |id| unknown.contains(&id));

        let mut hits: Vec<Hit> = Vec::new();
        let mut seen = HashSet::new();
        for id in order {
            if hits.len() == q.limit {
                break;
            }
            let (hash, hit) = self.hit(id, closeness.get(&id).copied())?;
            // Copies of a file ("계약서 (1).docx") would take the places of other documents.
            if seen.insert(hash) {
                hits.extend(hit);
            }
        }
        Ok(hits)
    }

    fn hit(&self, id: i64, closeness: Option<f32>) -> Result<(Vec<u8>, Option<Hit>)> {
        self.db
            .prepare_cached(
                "SELECT p.hash, p.content, p.seq, f.title, f.id, f.name, f.path, f.modified, d.path
                 FROM passages p JOIN files f ON f.id = p.file_id JOIN folders d ON d.id = f.folder_id WHERE p.id = ?1",
            )
            .and_then(|mut one| {
                one.query_row([id], |r| {
                    let path: String = r.get(6)?;
                    let folder: String = r.get(8)?;
                    let content: String = r.get(1)?;
                    let file = FileInfo { id: r.get(4)?, name: r.get(5)?, place: place(&folder, &path), path, modified: r.get(7)? };
                    let hit = serde_json::from_str(&content).ok();
                    let (seq, title) = (r.get(2)?, r.get(3)?);
                    Ok((r.get(0)?, hit.map(|passage| Hit { passage, seq, title, file, closeness })))
                })
            })
            .map_err(text)
    }

    /// Passages that share words with the question, the best first.
    fn by_words(&self, q: &Query, file: Option<i64>) -> Result<Vec<i64>> {
        let mut score: HashMap<i64, f64> = HashMap::new();
        for (part, weight) in [(&q.words, 1.0), (&q.before, 0.3)] {
            let words: HashSet<String> = terms(part).into_iter().collect();
            if words.is_empty() {
                continue;
            }
            let wanted = words.iter().map(|w| format!("\"{w}\"")).collect::<Vec<_>>().join(" OR ");
            let mut found = self
                .db
                .prepare_cached(
                    "SELECT rowid, bm25(words) FROM words
                     WHERE words MATCH ?1 AND (?2 IS NULL OR rowid IN (SELECT id FROM passages WHERE file_id = ?2))
                     ORDER BY bm25(words) LIMIT ?3",
                )
                .map_err(text)?;
            let rows = found
                .query_map(params![wanted, file, CANDIDATES as i64], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, f64>(1)?)))
                .map_err(text)?;
            for row in rows {
                let (id, bm25) = row.map_err(text)?;
                // SQLite gives the better match the lower number.
                *score.entry(id).or_default() -= bm25 * weight;
            }
        }
        let mut order: Vec<(i64, f64)> = score.into_iter().collect();
        order.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
        Ok(order.into_iter().map(|o| o.0).collect())
    }

    /// The passages closest in meaning, and those that cannot be compared yet.
    fn by_meaning(&self, wanted: &[f32], file: Option<i64>) -> Result<(Vec<(i64, f32)>, HashSet<i64>)> {
        let mut all = self
            .db
            .prepare_cached(
                "SELECT p.id, v.vector FROM passages p LEFT JOIN vectors v ON v.passage_id = p.id WHERE ?1 IS NULL OR p.file_id = ?1",
            )
            .map_err(text)?;
        let mut rows = all.query([file]).map_err(text)?;
        let (mut close, mut unknown) = (Vec::new(), HashSet::new());
        while let Some(row) = rows.next().map_err(text)? {
            let id: i64 = row.get(0).map_err(text)?;
            match row.get_ref(1).map_err(text)?.as_blob_or_null().ok().flatten() {
                Some(vector) if vector.len() == wanted.len() => close.push((id, cosine(wanted, vector))),
                _ => {
                    unknown.insert(id);
                }
            }
        }
        close.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
        close.truncate(CANDIDATES);
        Ok((close, unknown))
    }
}

fn connect(path: &Path) -> rusqlite::Result<Connection> {
    let db = Connection::open(path)?;
    db.busy_timeout(std::time::Duration::from_secs(5))?;
    db.execute_batch(
        "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;",
    )?;
    Ok(db)
}

/// What can still be learned from an index that is being replaced.
fn folders_of(path: &Path) -> Vec<String> {
    let read = || {
        let db = connect(path)?;
        let mut all = db.prepare("SELECT path FROM folders")?;
        let rows = all.query_map([], |r| r.get(0))?;
        rows.collect::<rusqlite::Result<Vec<String>>>()
    };
    read().unwrap_or_default()
}

fn forget_text(db: &Connection, file: i64) -> rusqlite::Result<()> {
    db.execute("DELETE FROM words WHERE rowid IN (SELECT id FROM passages WHERE file_id = ?1)", [file])?;
    db.execute("DELETE FROM passages WHERE file_id = ?1", [file])?;
    db.execute("UPDATE files SET hash = NULL WHERE id = ?1", [file])?;
    Ok(())
}

fn write_passages(db: &Connection, file: i64, name: &str, title: &str, passages: &[Passage]) -> rusqlite::Result<()> {
    // Most of a document that was changed is as before, and vectors take long to make.
    let kept: HashMap<Vec<u8>, Vec<u8>> = db
        .prepare_cached("SELECT p.hash, v.vector FROM passages p JOIN vectors v ON v.passage_id = p.id WHERE p.file_id = ?1")?
        .query_map([file], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    forget_text(db, file)?;
    for (seq, passage) in passages.iter().enumerate() {
        let hash = hash_of(title, passage);
        let content = serde_json::to_string(passage).expect("a passage is plain text");
        db.prepare_cached("INSERT INTO passages (file_id, seq, hash, content) VALUES (?1, ?2, ?3, ?4)")?
            .execute(params![file, seq as i64, hash.as_slice(), content])?;
        let id = db.last_insert_rowid();
        let words = terms(&format!("{} {title} {} {}", stem(name), passage.head, passage.body())).join(" ");
        db.prepare_cached("INSERT INTO words (rowid, t) VALUES (?1, ?2)")?.execute(params![id, words])?;
        if let Some(vector) = kept.get(hash.as_slice()) {
            db.prepare_cached("INSERT INTO vectors VALUES (?1, ?2)")?.execute(params![id, vector])?;
        }
    }
    Ok(())
}

fn hash_of(title: &str, passage: &Passage) -> [u8; 16] {
    let mut h = Sha256::new();
    for part in [title, &passage.head, &passage.body()] {
        h.update((part.len() as u64).to_le_bytes());
        h.update(part);
    }
    h.finalize()[..16].try_into().expect("a hash of 32 bytes")
}

/// One byte for each number. Tried with 130 questions, the passages found were the same.
fn small(vector: &[f32]) -> Vec<u8> {
    let most = vector.iter().fold(f32::MIN_POSITIVE, |m, x| m.max(x.abs()));
    vector.iter().map(|x| (x / most * 127.0).round() as i8 as u8).collect()
}

fn cosine(a: &[f32], small: &[u8]) -> f32 {
    let (mut dot, mut aa, mut bb) = (0f32, 0f32, 0f32);
    for (x, y) in a.iter().zip(small) {
        let y = *y as i8 as f32;
        dot += x * y;
        aa += x * x;
        bb += y * y;
    }
    dot / (aa * bb).sqrt().max(f32::MIN_POSITIVE)
}

/// The order of meaning, with the best match by words put third: a part number or a name has to be
/// found as it is written. Mixing the two orders half and half lost every Korean question about an
/// English document. Passages that have no vector yet take turns with the others.
fn merge(meaning: &[i64], words: &[i64], unknown: impl Fn(i64) -> bool) -> Vec<i64> {
    let mut order: Vec<i64> = Vec::new();
    let mut open = words.iter().copied().filter(|id| unknown(*id));
    let mut close = meaning.iter().copied();
    loop {
        let (a, b) = (close.next(), open.next());
        if a.is_none() && b.is_none() {
            break;
        }
        order.extend(a);
        order.extend(b);
    }
    if order.is_empty() {
        return words.to_vec();
    }
    if let Some(best) = words.first() {
        if !order.iter().take(3).any(|id| id == best) {
            order.retain(|id| id != best);
            order.insert(order.len().min(2), *best);
        }
    }
    order
}

fn ending(path: &str) -> String {
    Path::new(path).extension().unwrap_or_default().to_string_lossy().to_lowercase()
}

fn folder_name(path: &str) -> String {
    Path::new(path).file_name().map_or_else(|| path.to_string(), |n| n.to_string_lossy().to_string())
}

/// "업무 자료 › 인사"
fn place(folder: &str, path: &str) -> String {
    let inner = Path::new(path).strip_prefix(folder).ok().and_then(Path::parent);
    let inner = inner.into_iter().flat_map(|p| p.iter()).map(|p| p.to_string_lossy().to_string());
    std::iter::once(folder_name(folder)).chain(inner).collect::<Vec<_>>().join(" › ")
}

#[cfg(test)]
#[path = "store_tests.rs"]
mod tests;
