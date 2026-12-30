//! "내 문서" from the folder to the answer of a search, with the real reader.

use geniex_studio_lib::library::embed::Engine;
use geniex_studio_lib::library::store::Query;
use geniex_studio_lib::library::{Busy, FolderProblem, Library, Meaning};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

struct Dir(PathBuf);

impl Dir {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("geniex-library-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("자료/인사")).unwrap();
        Self(dir)
    }

    fn put(&self, name: &str, data: impl AsRef<[u8]>) {
        std::fs::write(self.0.join("자료").join(name), data).unwrap();
    }

    fn library(&self) -> Arc<Library> {
        self.library_with(Engine::OfChats(self.0.join("no-engine")))
    }

    fn library_with(&self, engine: Engine) -> Arc<Library> {
        let app = PathBuf::from(env!("CARGO_BIN_EXE_geniex-studio"));
        Arc::new(Library::open(&self.0.join("search"), engine, app, Arc::new(|_, _| {})).unwrap())
    }
}

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn sample(name: &str) -> Vec<u8> {
    std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/documents").join(name)).unwrap()
}

fn not_busy() -> Busy {
    Arc::new(|| false)
}

async fn settle(library: &Arc<Library>) {
    while library.step(&not_busy()).await.unwrap() {}
}

async fn names(library: &Arc<Library>, question: &str) -> Vec<String> {
    let found = library.search(Query { words: question.into(), limit: 8, ..Default::default() }).await.unwrap();
    assert!(!found.by_meaning);
    let mut names: Vec<String> = found.hits.into_iter().map(|h| h.file.name).collect();
    names.dedup();
    names
}

#[tokio::test]
async fn reads_a_folder_and_follows_its_changes() {
    let dir = Dir::new("folder");
    dir.put("계약.hwpx", sample("contract.hwpx"));
    dir.put("인사/잠김.pdf", sample("contract_password.pdf"));
    dir.put("인사/메모.txt", "회의는 매주 목요일 오전 10시에 한다.");
    let library = dir.library();
    assert_eq!(library.add_folder(&dir.0.join("자료")).unwrap(), None);
    assert_eq!(library.add_folder(&dir.0.join("자료/인사")).unwrap(), Some(FolderProblem::Known));
    assert_eq!(library.add_folder(&dir.0.join("없음")).unwrap(), Some(FolderProblem::Missing));
    assert!(library.status().unwrap().reading);
    settle(&library).await;

    let status = library.status().unwrap();
    assert!(!status.reading && !status.too_many);
    assert_eq!((status.folders[0].total, status.folders[0].read, status.folders[0].failed), (3, 3, 1));
    assert_eq!((status.problem_count, status.problems[0].error.as_str()), (1, "needsPassword"));
    assert_eq!((status.meaning, status.engine_too), (Meaning::NoEngine, false));
    assert_eq!(names(&library, "회의는 언제 하나요?").await, ["메모.txt"]);

    // The app is running: a file saved just before the question is in the answer.
    let running = tokio::spawn(library.clone().run(not_busy()));
    dir.put("인사/메모.txt", "회의는 매주 수요일 오후 2시에 한다. 장소는 소회의실이다.");
    dir.put("출장.md", "출장비는 돌아온 뒤 5일 안에 청구한다.");
    library.look();
    assert_eq!(names(&library, "출장비 청구").await, ["출장.md"]);
    let found = library.search(Query { words: "회의".into(), limit: 8, ..Default::default() }).await.unwrap();
    assert!(found.hits[0].passage.text.contains("수요일"));
    std::fs::remove_file(dir.0.join("자료/출장.md")).unwrap();
    library.look();
    assert!(names(&library, "출장비 청구").await.is_empty());
    running.abort();

    library.clear().unwrap();
    assert!(library.status().unwrap().folders.is_empty());
    assert!(dir.0.join("자료/인사/메모.txt").exists());
}

#[tokio::test]
async fn a_paused_folder_is_not_ready() {
    let dir = Dir::new("paused");
    dir.put("메모.txt", "회의는 목요일에 한다.");
    let library = dir.library();
    library.add_folder(&dir.0.join("자료")).unwrap();
    settle(&library).await;
    // They only have to be there.
    let engine = dir.0.join("no-engine");
    std::fs::create_dir_all(&engine).unwrap();
    std::fs::write(engine.join(if cfg!(windows) { "llama-server.exe" } else { "llama-server" }), "").unwrap();
    std::fs::write(library.embedder().model(), "").unwrap();
    if cfg!(target_arch = "aarch64") {
        return;
    }
    assert_ne!(library.status().unwrap().meaning, Meaning::Ready);
    library.pause_folder(library.status().unwrap().folders[0].id, true).unwrap();
    assert_eq!(library.status().unwrap().meaning, Meaning::Paused);
}

#[tokio::test]
async fn waits_while_a_reply_is_written_but_not_for_long_at_a_question() {
    let dir = Dir::new("busy");
    dir.put("메모.txt", "회의는 목요일에 한다.");
    let library = dir.library();
    library.add_folder(&dir.0.join("자료")).unwrap();
    let running = tokio::spawn(library.clone().run(Arc::new(|| true)));
    let search = library.search(Query { words: "회의".into(), limit: 8, ..Default::default() });
    let found = tokio::time::timeout(Duration::from_secs(5), search).await.expect("a question is answered").unwrap();
    assert!(found.hits.is_empty());
    running.abort();
}

#[test]
fn offers_the_engine_together_with_the_model_where_the_chats_have_none() {
    let dir = Dir::new("own-engine");
    let status = dir.library_with(Engine::Own(dir.0.join("engine"))).status().unwrap();
    assert_eq!((status.meaning, status.engine_too), (Meaning::NoModel, true));
}
