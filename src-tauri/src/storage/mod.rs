//! Local persistence (sessions, messages + per-message metrics) in SQLite via
//! `rusqlite` with the bundled engine: no system SQLite dependency.

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Mutex;

pub struct Storage {
    conn: Mutex<Connection>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRow {
    pub id: String,
    pub title: String,
    pub model_id: String,
    pub target: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub message_count: i64,
    pub last_ttft_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageRow {
    pub id: String,
    pub session_id: String,
    pub role: String,
    pub content: String,
    #[serde(default)]
    pub reasoning: Option<String>,
    #[serde(default)]
    pub attachment_label: Option<String>,
    #[serde(default)]
    pub engine_badge: Option<String>,
    #[serde(default)]
    pub ttft_ms: Option<i64>,
    #[serde(default)]
    pub decode_tps: Option<f64>,
    #[serde(default)]
    pub total_tokens: Option<i64>,
    /// The document passages an answer rests on (JSON of the screen's own shape).
    #[serde(default)]
    pub sources: Option<String>,
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS sessions (
    id          TEXT PRIMARY KEY,
    title       TEXT NOT NULL,
    model_id    TEXT NOT NULL DEFAULT '',
    target      TEXT NOT NULL DEFAULT '',
    created_at  INTEGER NOT NULL DEFAULT (CAST(strftime('%s','now') AS INTEGER) * 1000),
    updated_at  INTEGER NOT NULL DEFAULT (CAST(strftime('%s','now') AS INTEGER) * 1000)
);
CREATE TABLE IF NOT EXISTS messages (
    seq              INTEGER PRIMARY KEY AUTOINCREMENT,
    id               TEXT NOT NULL UNIQUE,
    session_id       TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    role             TEXT NOT NULL,
    content          TEXT NOT NULL,
    reasoning        TEXT,
    attachment_label TEXT,
    engine_badge     TEXT,
    ttft_ms          INTEGER,
    decode_tps       REAL,
    total_tokens     INTEGER,
    created_at       INTEGER NOT NULL DEFAULT (CAST(strftime('%s','now') AS INTEGER) * 1000)
);
CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, seq);
CREATE TABLE IF NOT EXISTS message_sources (
    message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    data       TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
    id         TEXT PRIMARY KEY,
    kind       TEXT NOT NULL,
    title      TEXT NOT NULL,
    config     TEXT NOT NULL DEFAULT '{}',
    result     TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s','now') AS INTEGER) * 1000)
);
CREATE INDEX IF NOT EXISTS idx_runs_kind ON runs(kind, created_at DESC);
CREATE TABLE IF NOT EXISTS license_consents (
    model_id    TEXT PRIMARY KEY,
    license     TEXT NOT NULL,
    accepted_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s','now') AS INTEGER) * 1000)
);
";

/// The user's recorded agreement to a model's license, asked once per model.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConsentRow {
    pub model_id: String,
    pub license: String,
    pub accepted_at: i64,
}

/// An A/B arena or benchmark run: the settings that produced it and what it measured.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RunRow {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub config: serde_json::Value,
    pub result: serde_json::Value,
    #[serde(default)]
    pub created_at: i64,
}

impl Storage {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
        }
        let conn = Connection::open(path).map_err(|e| format!("cannot open database: {e}"))?;
        Self::init(conn)
    }

    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, String> {
        Self::init(Connection::open_in_memory().map_err(|e| e.to_string())?)
    }

    fn init(conn: Connection) -> Result<Self, String> {
        conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;")
            .and_then(|_| conn.execute_batch(SCHEMA))
            .map_err(|e| format!("database init failed: {e}"))?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    fn with<T>(&self, f: impl FnOnce(&Connection) -> rusqlite::Result<T>) -> Result<T, String> {
        let conn = self.conn.lock().map_err(|_| "database lock poisoned".to_string())?;
        f(&conn).map_err(|e| e.to_string())
    }

    pub fn create_session(
        &self,
        id: &str,
        title: &str,
        model_id: &str,
        target: &str,
    ) -> Result<(), String> {
        self.with(|c| {
            c.execute(
                "INSERT OR IGNORE INTO sessions (id, title, model_id, target) VALUES (?1, ?2, ?3, ?4)",
                params![id, title, model_id, target],
            )
            .map(|_| ())
        })
    }

    pub fn list_sessions(&self) -> Result<Vec<SessionRow>, String> {
        self.with(|c| {
            let mut stmt = c.prepare(
                "SELECT s.id, s.title, s.model_id, s.target, s.created_at, s.updated_at,
                        (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id),
                        (SELECT m.ttft_ms FROM messages m
                           WHERE m.session_id = s.id AND m.role = 'assistant' AND m.ttft_ms IS NOT NULL
                           ORDER BY m.seq DESC LIMIT 1)
                 FROM sessions s ORDER BY s.updated_at DESC, s.created_at DESC",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok(SessionRow {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    model_id: r.get(2)?,
                    target: r.get(3)?,
                    created_at: r.get(4)?,
                    updated_at: r.get(5)?,
                    message_count: r.get(6)?,
                    last_ttft_ms: r.get(7)?,
                })
            })?;
            rows.collect()
        })
    }

    pub fn rename_session(&self, id: &str, title: &str) -> Result<(), String> {
        self.with(|c| {
            c.execute("UPDATE sessions SET title = ?2 WHERE id = ?1", params![id, title])
                .map(|_| ())
        })
    }

    pub fn delete_session(&self, id: &str) -> Result<(), String> {
        self.with(|c| c.execute("DELETE FROM sessions WHERE id = ?1", params![id]).map(|_| ()))
    }

    /// Inserts or updates a message (assistant messages are saved again when streaming ends).
    pub fn save_message(&self, m: &MessageRow) -> Result<(), String> {
        self.with(|c| {
            c.execute(
                "INSERT INTO messages (id, session_id, role, content, reasoning, attachment_label,
                                       engine_badge, ttft_ms, decode_tps, total_tokens)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT(id) DO UPDATE SET
                    content = excluded.content, reasoning = excluded.reasoning,
                    attachment_label = excluded.attachment_label,
                    engine_badge = excluded.engine_badge, ttft_ms = excluded.ttft_ms,
                    decode_tps = excluded.decode_tps, total_tokens = excluded.total_tokens",
                params![
                    m.id,
                    m.session_id,
                    m.role,
                    m.content,
                    m.reasoning,
                    m.attachment_label,
                    m.engine_badge,
                    m.ttft_ms,
                    m.decode_tps,
                    m.total_tokens
                ],
            )?;
            if let Some(data) = &m.sources {
                c.execute(
                    "INSERT INTO message_sources (message_id, data) VALUES (?1, ?2)
                     ON CONFLICT(message_id) DO UPDATE SET data = excluded.data",
                    params![m.id, data],
                )?;
            }
            c.execute(
                "UPDATE sessions SET updated_at = CAST(strftime('%s','now') AS INTEGER) * 1000 WHERE id = ?1",
                params![m.session_id],
            )
            .map(|_| ())
        })
    }

    pub fn load_messages(&self, session_id: &str) -> Result<Vec<MessageRow>, String> {
        self.with(|c| {
            let mut stmt = c.prepare(
                "SELECT id, session_id, role, content, reasoning, attachment_label, engine_badge,
                        ttft_ms, decode_tps, total_tokens,
                        (SELECT data FROM message_sources WHERE message_id = messages.id)
                 FROM messages WHERE session_id = ?1 ORDER BY seq ASC",
            )?;
            let rows = stmt.query_map(params![session_id], |r| {
                Ok(MessageRow {
                    id: r.get(0)?,
                    session_id: r.get(1)?,
                    role: r.get(2)?,
                    content: r.get(3)?,
                    reasoning: r.get(4)?,
                    attachment_label: r.get(5)?,
                    engine_badge: r.get(6)?,
                    ttft_ms: r.get(7)?,
                    decode_tps: r.get(8)?,
                    total_tokens: r.get(9)?,
                    sources: r.get(10)?,
                })
            })?;
            rows.collect()
        })
    }

    pub fn save_run(&self, r: &RunRow) -> Result<(), String> {
        if !["arena", "bench"].contains(&r.kind.as_str()) {
            return Err(format!("unknown run kind \"{}\"", r.kind));
        }
        let (config, result) = (r.config.to_string(), r.result.to_string());
        self.with(|c| {
            c.execute(
                "INSERT INTO runs (id, kind, title, config, result) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(id) DO UPDATE SET title = ?3, config = ?4, result = ?5",
                params![r.id, r.kind, r.title, config, result],
            )?;
            Ok(())
        })
    }

    pub fn list_runs(&self, kind: &str, limit: u32) -> Result<Vec<RunRow>, String> {
        self.with(|c| {
            let mut stmt = c.prepare(
                "SELECT id, kind, title, config, result, created_at FROM runs
                 WHERE kind = ?1 ORDER BY created_at DESC, rowid DESC LIMIT ?2",
            )?;
            let rows = stmt.query_map(params![kind, limit], |r| {
                let parse = |s: String| serde_json::from_str(&s).unwrap_or(serde_json::Value::Null);
                Ok(RunRow {
                    id: r.get(0)?,
                    kind: r.get(1)?,
                    title: r.get(2)?,
                    config: parse(r.get(3)?),
                    result: parse(r.get(4)?),
                    created_at: r.get(5)?,
                })
            })?;
            rows.collect()
        })
    }

    pub fn save_consent(&self, model_id: &str, license: &str) -> Result<(), String> {
        if model_id.trim().is_empty() || model_id.len() > 300 || license.len() > 400 {
            return Err("invalid license consent".into());
        }
        self.with(|c| {
            c.execute(
                "INSERT INTO license_consents (model_id, license) VALUES (?1, ?2)
                 ON CONFLICT(model_id) DO UPDATE SET license = ?2,
                   accepted_at = CAST(strftime('%s','now') AS INTEGER) * 1000",
                params![model_id, license],
            )?;
            Ok(())
        })
    }

    pub fn get_consent(&self, model_id: &str) -> Result<Option<ConsentRow>, String> {
        self.with(|c| {
            let mut stmt = c.prepare("SELECT model_id, license, accepted_at FROM license_consents WHERE model_id = ?1")?;
            let mut rows = stmt.query_map(params![model_id], |r| {
                Ok(ConsentRow { model_id: r.get(0)?, license: r.get(1)?, accepted_at: r.get(2)? })
            })?;
            rows.next().transpose()
        })
    }

    pub fn list_consents(&self) -> Result<Vec<ConsentRow>, String> {
        self.with(|c| {
            let mut stmt = c.prepare("SELECT model_id, license, accepted_at FROM license_consents ORDER BY accepted_at DESC, rowid DESC")?;
            let rows = stmt.query_map([], |r| {
                Ok(ConsentRow { model_id: r.get(0)?, license: r.get(1)?, accepted_at: r.get(2)? })
            })?;
            rows.collect()
        })
    }

    pub fn delete_run(&self, id: &str) -> Result<(), String> {
        self.with(|c| {
            c.execute("DELETE FROM runs WHERE id = ?1", params![id])?;
            Ok(())
        })
    }

    #[cfg(test)]
    pub fn session_exists(&self, id: &str) -> Result<bool, String> {
        use rusqlite::OptionalExtension;
        self.with(|c| {
            c.query_row("SELECT 1 FROM sessions WHERE id = ?1", params![id], |_| Ok(()))
                .optional()
                .map(|o| o.is_some())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn msg(id: &str, session: &str, role: &str, content: &str) -> MessageRow {
        MessageRow {
            id: id.into(),
            session_id: session.into(),
            role: role.into(),
            content: content.into(),
            reasoning: None,
            attachment_label: None,
            engine_badge: None,
            ttft_ms: None,
            decode_tps: None,
            total_tokens: None,
            sources: None,
        }
    }

    #[test]
    fn sessions_messages_roundtrip_and_upsert() {
        let db = Storage::open_in_memory().unwrap();
        db.create_session("s1", "첫 세션", "m", "x64").unwrap();
        db.create_session("s1", "ignored duplicate", "m", "x64").unwrap();

        db.save_message(&msg("u1", "s1", "user", "안녕")).unwrap();
        let mut a = msg("a1", "s1", "assistant", "");
        db.save_message(&a).unwrap();

        // Streaming finished: same id is updated, order is preserved.
        a.content = "반갑습니다".into();
        a.reasoning = Some("thinking".into());
        a.ttft_ms = Some(118);
        a.decode_tps = Some(47.4);
        a.total_tokens = Some(12);
        db.save_message(&a).unwrap();

        let msgs = db.load_messages("s1").unwrap();
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[0].id, "u1");
        assert_eq!(msgs[1].content, "반갑습니다");
        assert_eq!(msgs[1].reasoning.as_deref(), Some("thinking"));

        let sessions = db.list_sessions().unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].title, "첫 세션");
        assert_eq!(sessions[0].message_count, 2);
        assert_eq!(sessions[0].last_ttft_ms, Some(118));
    }

    #[test]
    fn runs_roundtrip_filter_by_kind_and_upsert() {
        let st = Storage::open_in_memory().unwrap();
        let run = |id: &str, kind: &str, title: &str, v: i64| RunRow {
            id: id.into(),
            kind: kind.into(),
            title: title.into(),
            config: serde_json::json!({ "runs": 3 }),
            result: serde_json::json!({ "winner": "a", "ratio": v }),
            created_at: 0,
        };
        st.save_run(&run("r1", "arena", "first", 2)).unwrap();
        st.save_run(&run("r2", "bench", "other kind", 9)).unwrap();
        st.save_run(&run("r3", "arena", "second", 3)).unwrap();
        st.save_run(&run("r1", "arena", "first (edited)", 5)).unwrap();

        let arena = st.list_runs("arena", 10).unwrap();
        assert_eq!(arena.len(), 2);
        let first = arena.iter().find(|r| r.id == "r1").unwrap();
        assert_eq!((first.title.as_str(), first.result["ratio"].as_i64()), ("first (edited)", Some(5)));
        assert_eq!(first.config["runs"], 3);
        assert_eq!(st.list_runs("arena", 1).unwrap().len(), 1);
        assert_eq!(st.list_runs("bench", 10).unwrap().len(), 1);
        assert!(st.save_run(&run("x", "weird", "t", 1)).unwrap_err().contains("unknown run kind"));
        st.delete_run("r1").unwrap();
        assert_eq!(st.list_runs("arena", 10).unwrap().len(), 1);
    }

    #[test]
    fn license_consent_is_recorded_once_per_model_and_updatable() {
        let st = Storage::open_in_memory().unwrap();
        assert_eq!(st.get_consent("aihub:qwen3_4b").unwrap(), None);
        st.save_consent("aihub:qwen3_4b", "Apache-2.0").unwrap();
        st.save_consent("hf:gemma", "Gemma Terms of Use").unwrap();
        let c = st.get_consent("aihub:qwen3_4b").unwrap().unwrap();
        assert_eq!((c.license.as_str(), c.model_id.as_str()), ("Apache-2.0", "aihub:qwen3_4b"));
        assert!(c.accepted_at > 0);
        st.save_consent("aihub:qwen3_4b", "Apache-2.0 (rev 2)").unwrap();
        assert_eq!(st.list_consents().unwrap().len(), 2, "same model upserts");
        assert_eq!(st.get_consent("aihub:qwen3_4b").unwrap().unwrap().license, "Apache-2.0 (rev 2)");
        assert!(st.save_consent("  ", "x").is_err());
    }

    #[test]
    fn deleting_a_session_cascades_to_messages() {
        let db = Storage::open_in_memory().unwrap();
        db.create_session("s1", "t", "m", "x64").unwrap();
        db.save_message(&msg("u1", "s1", "user", "hi")).unwrap();
        db.rename_session("s1", "renamed").unwrap();
        assert_eq!(db.list_sessions().unwrap()[0].title, "renamed");
        db.delete_session("s1").unwrap();
        assert!(db.load_messages("s1").unwrap().is_empty());
        assert!(!db.session_exists("s1").unwrap());
    }

    #[test]
    fn a_question_saved_again_can_stop_being_about_a_document() {
        let db = Storage::open_in_memory().unwrap();
        db.create_session("s1", "t", "m", "x64").unwrap();
        let mut u = msg("u1", "s1", "user", "어디에서 살아?");
        u.attachment_label = Some("DOC 계약서.pdf".into());
        db.save_message(&u).unwrap();
        u.attachment_label = None;
        db.save_message(&u).unwrap();
        assert_eq!(db.load_messages("s1").unwrap()[0].attachment_label, None);
    }

    #[test]
    fn the_sources_of_an_answer_live_and_die_with_it() {
        let db = Storage::open_in_memory().unwrap();
        db.create_session("s1", "t", "m", "x64").unwrap();
        let mut a = msg("a1", "s1", "assistant", "15,400,000원 [1]");
        a.sources = Some(r#"{"name":"계약서.hwpx"}"#.into());
        db.save_message(&msg("u1", "s1", "user", "중도금은?")).unwrap();
        db.save_message(&a).unwrap();
        let rows = db.load_messages("s1").unwrap();
        assert_eq!((rows[0].sources.as_deref(), rows[1].sources.clone()), (None, a.sources));
        db.delete_session("s1").unwrap();
        let left: i64 = db.with(|c| c.query_row("SELECT COUNT(*) FROM message_sources", [], |r| r.get(0))).unwrap();
        assert_eq!(left, 0);
    }

    #[test]
    fn messages_require_an_existing_session() {
        let db = Storage::open_in_memory().unwrap();
        assert!(db.save_message(&msg("u1", "ghost", "user", "hi")).is_err());
    }
}
