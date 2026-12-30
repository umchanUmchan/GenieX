use super::*;

struct Dir(PathBuf);

impl Dir {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("geniex-store-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    fn db(&self) -> PathBuf {
        self.0.join("documents.db")
    }

    fn open(&self) -> Store {
        Store::open(&self.db()).unwrap()
    }

    /// Whether the files of the index still have these letters somewhere.
    fn holds(&self, text: &str) -> bool {
        ["", "-wal"].iter().any(|end| {
            let bytes = std::fs::read(format!("{}{end}", self.db().display())).unwrap_or_default();
            bytes.windows(text.len()).any(|w| w == text.as_bytes())
        })
    }
}

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn root(name: &str) -> String {
    std::env::temp_dir().join(name).to_string_lossy().to_string()
}

fn file(folder: &str, inner: &str, modified: i64) -> Found {
    let path = inner.split('/').fold(PathBuf::from(folder), |p, part| p.join(part));
    Found {
        name: path.file_name().unwrap().to_string_lossy().to_string(),
        path: path.to_string_lossy().to_string(),
        size: 100 + inner.len() as i64,
        modified,
        cloud_only: false,
    }
}

fn listing(files: &[Found]) -> Option<Listing> {
    Some(Listing { files: files.to_vec(), closed: Vec::new() })
}

fn passage(head: &str, text: &str) -> Passage {
    Passage { head: head.into(), text: text.into(), rows: None, page: None }
}

fn read(title: &str, texts: &[&str]) -> Outcome {
    Outcome::Read { title: title.into(), passages: texts.iter().map(|t| passage("", t)).collect(), partial: false }
}

/// A store with one folder, and its files with their text.
fn filled(dir: &Dir, files: &[(&str, &[&str])]) -> (Store, i64, Vec<Found>) {
    let mut store = dir.open();
    assert!(store.add_folder(&root("업무")).unwrap());
    let id = store.folders().unwrap()[0].id;
    let found: Vec<Found> = files.iter().enumerate().map(|(i, (name, _))| file(&root("업무"), name, 1000 - i as i64)).collect();
    store.take_listing(vec![(id, listing(&found))], 100).unwrap();
    for (waiting, (name, texts)) in store.waiting(100).unwrap().iter().zip(files) {
        store.save_file(waiting, Some(name), read(name, texts)).unwrap();
    }
    (store, id, found)
}

fn ask(store: &Store, words: &str) -> Vec<String> {
    let hits = store.search(&Query { words: words.into(), limit: 8, ..Default::default() }).unwrap();
    hits.into_iter().map(|h| h.passage.text).collect()
}

/// A vector for every passage: the direction is given by its text.
fn understand(store: &mut Store, direction: impl Fn(&str) -> Vec<f32>) {
    let made: Vec<_> = store
        .without_vector(100)
        .unwrap()
        .into_iter()
        .map(|(id, title, p)| {
            let v = direction(&p.text);
            (id, title, p, v)
        })
        .collect();
    store.save_vectors(&made).unwrap();
}

#[test]
fn finds_words_as_they_are_written() {
    let dir = Dir::new("words");
    let (store, _, _) = filled(
        &dir,
        &[("a.docx", &["계약금은 1,540만 원이다.", "임대인은 수리한다."]), ("인사/안내.pdf", &["버전 3.5 배포 안내", "GX-200 점검"])],
    );
    assert_eq!(ask(&store, "계약금"), ["계약금은 1,540만 원이다."]);
    assert_eq!(ask(&store, "1540"), ["계약금은 1,540만 원이다."]);
    assert_eq!(ask(&store, "3.5 버전은?"), ["버전 3.5 배포 안내"]);
    assert_eq!(ask(&store, "gx 200"), ["GX-200 점검"]);
    // Every word a user can type is only a word.
    assert!(ask(&store, "\"AND NOT* (^t:").is_empty());
    assert!(ask(&store, "?!").is_empty());
    let hits = store.search(&Query { words: "점검".into(), limit: 8, ..Default::default() }).unwrap();
    assert_eq!((hits[0].file.place.as_str(), hits[0].file.name.as_str(), hits[0].seq), ("업무 › 인사", "안내.pdf", 1));
    // One file only.
    let path = hits[0].file.path.clone();
    let only = |path: &str| {
        let q = Query { words: "계약금 점검".into(), path: Some(path.into()), limit: 8, ..Default::default() };
        store.search(&q).unwrap().len()
    };
    assert_eq!((only(&path), only("elsewhere")), (1, 0));
    // The question before counts, but less.
    let q = Query { words: "수리는?".into(), before: "계약금".into(), limit: 8, ..Default::default() };
    let texts: Vec<String> = store.search(&q).unwrap().into_iter().map(|h| h.passage.text).collect();
    assert_eq!(texts, ["임대인은 수리한다.", "계약금은 1,540만 원이다."]);
}

#[test]
fn what_is_taken_out_is_gone_from_the_disk() {
    let dir = Dir::new("gone");
    let (mut store, id, found) = filled(&dir, &[("a.txt", &["secretword 하나"]), ("b.txt", &["otherword 둘"]), ("c.txt", &["thirdword 셋"])]);
    assert!(dir.holds("secretword") && dir.holds("otherword"));
    // Deleted by the user.
    store.take_listing(vec![(id, listing(&found[1..]))], 100).unwrap();
    assert!(!dir.holds("secretword") && !dir.holds("a.txt") && dir.holds("otherword"));
    assert!(ask(&store, "secretword").is_empty());
    // The folder taken out.
    store.remove_folder(id).unwrap();
    assert!(!dir.holds("otherword") && !dir.holds("thirdword") && !dir.holds("b.txt"));
    assert!(store.folders().unwrap().is_empty());
    drop(store);
    let (mut store, _, _) = filled(&dir, &[("a.txt", &["secretword 하나"])]);
    store.clear().unwrap();
    assert!(!dir.holds("secretword") && store.folders().unwrap().is_empty());
}

#[test]
fn a_changed_file_is_read_again_and_keeps_its_vectors() {
    let dir = Dir::new("changed");
    let (mut store, id, mut found) = filled(&dir, &[("a.txt", &["첫째 문단", "둘째 문단"]), ("b.txt", &["다른 파일"])]);
    understand(&mut store, |_| vec![1.0, 0.0]);
    assert_eq!(store.count_without_vector().unwrap(), 0);
    assert!(store.waiting(9).unwrap().is_empty());
    found[0].modified += 5000;
    found[0].size += 1;
    store.take_listing(vec![(id, listing(&found))], 100).unwrap();
    let waiting = store.waiting(9).unwrap();
    assert_eq!(waiting.len(), 1);
    // The old text is found until the new one is there.
    assert_eq!(ask(&store, "둘째").len(), 1);
    store.save_file(&waiting[0], Some("new"), read("a.txt", &["첫째 문단", "바뀐 내용"])).unwrap();
    assert!(ask(&store, "둘째").is_empty());
    assert_eq!(ask(&store, "바뀐"), ["바뀐 내용"]);
    assert_eq!(store.count_without_vector().unwrap(), 1);
    let folder = &store.folders().unwrap()[0];
    assert_eq!((folder.total, folder.read, folder.understood), (2, 2, 1));
    // A vector of the text before is not taken for the new one.
    let (row, title, _) = store.without_vector(1).unwrap().remove(0);
    store.save_vectors(&[(row, title, passage("", "둘째 문단"), vec![1.0, 0.0])]).unwrap();
    assert_eq!(store.count_without_vector().unwrap(), 1);
}

#[test]
fn a_very_long_file_does_not_hold_back_the_others() {
    let dir = Dir::new("long");
    let lines: Vec<String> = (0..150).map(|i| format!("기록 {i}")).collect();
    let lines: Vec<&str> = lines.iter().map(String::as_str).collect();
    let (store, ..) = filled(&dir, &[("log.txt", &lines), ("b.txt", &["내용"])]);
    let order: Vec<String> = store.without_vector(200).unwrap().into_iter().map(|(_, _, p)| p.text).collect();
    assert_eq!((order.len(), order[99].as_str(), order[100].as_str(), order[101].as_str()), (151, "기록 99", "내용", "기록 100"));
}

#[test]
fn a_renamed_file_is_not_read_again() {
    let dir = Dir::new("renamed");
    let (mut store, id, found) = filled(&dir, &[("a.txt", &["내용 하나"])]);
    let mut renamed = file(&root("업무"), "인사/b.txt", found[0].modified);
    renamed.size = found[0].size;
    store.take_listing(vec![(id, listing(&[renamed]))], 100).unwrap();
    assert!(store.waiting(9).unwrap().is_empty());
    let hits = store.search(&Query { words: "내용".into(), limit: 8, ..Default::default() }).unwrap();
    assert_eq!((hits.len(), hits[0].file.name.as_str()), (1, "b.txt"));
}

#[test]
fn what_cannot_be_seen_now_is_kept() {
    let dir = Dir::new("away");
    let (mut store, id, found) = filled(&dir, &[("a.txt", &["내용 하나"]), ("비밀/b.txt", &["내용 둘"])]);
    // The drive is unplugged.
    store.take_listing(vec![(id, None)], 100).unwrap();
    assert!(store.folders().unwrap()[0].missing);
    assert_eq!(ask(&store, "내용").len(), 2);
    // One folder cannot be looked into.
    let closed = vec![Path::new(&root("업무")).join("비밀")];
    store.take_listing(vec![(id, Some(Listing { files: vec![found[0].clone()], closed }))], 100).unwrap();
    assert!(!store.folders().unwrap()[0].missing);
    assert_eq!(ask(&store, "내용").len(), 2);
    // And is there again, as before.
    store.take_listing(vec![(id, listing(&found))], 100).unwrap();
    assert_eq!((ask(&store, "내용").len(), store.waiting(9).unwrap().len()), (2, 0));
}

#[test]
fn files_that_cannot_be_read_are_named() {
    let dir = Dir::new("failed");
    let (mut store, id, mut found) = filled(&dir, &[("a.txt", &["내용 하나"]), ("b.txt", &["내용 둘"]), ("c.txt", &["내용 셋"])]);
    for f in &mut found {
        f.modified += 1;
    }
    found[2].cloud_only = true;
    store.take_listing(vec![(id, listing(&found))], 100).unwrap();
    let waiting = store.waiting(9).unwrap();
    assert_eq!(waiting.len(), 2);
    store.save_file(&waiting[0], None, Outcome::Failed("needsPassword".into())).unwrap();
    // Open in another program: what is known of it stays.
    store.save_file(&waiting[1], None, Outcome::Failed(UNREADABLE.into())).unwrap();
    assert_eq!(ask(&store, "내용"), ["내용 둘"]);
    let (count, problems) = store.problems(9).unwrap();
    let codes: Vec<(&str, &str)> = problems.iter().map(|p| (p.name.as_str(), p.error.as_str())).collect();
    assert_eq!(count, 3);
    assert_eq!(codes, [("c.txt", CLOUD_ONLY), ("a.txt", "needsPassword"), ("b.txt", UNREADABLE)]);
    let folder = &store.folders().unwrap()[0];
    assert_eq!((folder.read, folder.failed), (3, 3));
    // The next look tries the busy one again, and "다시 읽기" the other.
    found[2].cloud_only = false;
    store.take_listing(vec![(id, listing(&found))], 100).unwrap();
    assert_eq!(store.waiting(9).unwrap().len(), 2);
    store.retry().unwrap();
    assert_eq!(store.waiting(9).unwrap().len(), 3);
}

#[test]
fn folders_in_folders_count_once() {
    let dir = Dir::new("nested");
    let mut store = dir.open();
    let outer = root("업무");
    let inner = Path::new(&outer).join("인사").to_string_lossy().to_string();
    assert!(store.add_folder(&inner).unwrap());
    let id = store.folders().unwrap()[0].id;
    store.take_listing(vec![(id, listing(&[file(&inner, "a.txt", 1)]))], 100).unwrap();
    let waiting = store.waiting(9).unwrap();
    store.save_file(&waiting[0], Some("h"), read("a", &["내용"])).unwrap();
    assert!(!store.add_folder(&inner).unwrap());
    assert!(store.add_folder(&outer).unwrap());
    assert!(!store.add_folder(&inner).unwrap());
    let folders = store.folders().unwrap();
    assert_eq!((folders.len(), folders[0].total, folders[0].read), (1, 1, 1));
    assert_eq!(ask(&store, "내용").len(), 1);
    // A name that only begins the same is another folder.
    assert!(store.add_folder(&root("업무2")).unwrap());
}

#[test]
fn only_the_newest_are_kept() {
    let dir = Dir::new("most");
    let mut store = dir.open();
    store.add_folder(&root("업무")).unwrap();
    let id = store.folders().unwrap()[0].id;
    let files: Vec<Found> = (0..5).map(|i| file(&root("업무"), &format!("{i}.txt"), i)).collect();
    assert!(store.take_listing(vec![(id, listing(&files))], 3).unwrap());
    let names: Vec<String> = store.waiting(9).unwrap().into_iter().map(|w| w.path[w.path.len() - 5..].to_string()).collect();
    assert_eq!(names, ["4.txt", "3.txt", "2.txt"]);
    store.set_paused(id, true).unwrap();
    assert!(store.waiting(9).unwrap().is_empty());
}

#[test]
fn meaning_leads_and_the_best_word_is_third() {
    assert_eq!(merge(&[1, 2, 3, 4], &[9, 1], |_| false), [1, 2, 9, 3, 4]);
    assert_eq!(merge(&[1, 2, 3, 4], &[3, 4], |_| false), [1, 2, 3, 4]);
    assert_eq!(merge(&[1, 2, 3, 4], &[4], |_| false), [1, 2, 4, 3]);
    assert_eq!(merge(&[1], &[9], |_| false), [1, 9]);
    assert_eq!(merge(&[], &[9, 8], |_| false), [9, 8]);
    // 9 and 8 have no vector yet.
    assert_eq!(merge(&[1, 2, 3], &[9, 2, 8], |id| id > 5), [1, 9, 2, 8, 3]);
}

#[test]
fn searches_by_meaning_and_shows_a_copy_once() {
    let dir = Dir::new("meaning");
    let same: &[&str] = &["연차는 15일이다."];
    let (mut store, _, _) = filled(&dir, &[("a.txt", same), ("b.txt", &["출장비 규정", "휴무 안내"])]);
    let id = store.folders().unwrap()[0].id;
    let files = [file(&root("업무"), "a.txt", 1000), file(&root("업무"), "b.txt", 999), file(&root("업무"), "copy.txt", 5)];
    store.take_listing(vec![(id, listing(&files))], 100).unwrap();
    let waiting = store.waiting(9).unwrap();
    store.save_file(&waiting[0], Some("h"), read("a.txt", same)).unwrap();
    understand(&mut store, |t| if t.contains("연차") { vec![0.9, 0.1] } else if t.contains("휴무") { vec![0.7, 0.3] } else { vec![0.0, 1.0] });
    let q = Query { words: "휴가".into(), vector: Some(vec![1.0, 0.0]), limit: 8, ..Default::default() };
    let hits = store.search(&q).unwrap();
    let texts: Vec<&str> = hits.iter().map(|h| h.passage.text.as_str()).collect();
    assert_eq!(texts, ["연차는 15일이다.", "휴무 안내", "출장비 규정"]);
    assert!(hits[0].closeness.unwrap() > 0.99 && hits[2].closeness.unwrap() < 0.05);
    // Another model: its vectors are not like these.
    store.use_model("another").unwrap();
    assert_eq!(store.count_without_vector().unwrap(), 4);
}

#[test]
fn an_index_that_cannot_be_used_is_made_anew() {
    let dir = Dir::new("broken");
    let (store, _, _) = filled(&dir, &[("a.txt", &["내용 하나"])]);
    drop(store);
    // Opened again as it was.
    let store = dir.open();
    assert_eq!(ask(&store, "내용").len(), 1);
    store.db.execute_batch("PRAGMA user_version = 99").unwrap();
    drop(store);
    let store = dir.open();
    let folders = store.folders().unwrap();
    assert_eq!((folders.len(), folders[0].total, folders[0].path.clone()), (1, 0, root("업무")));
    drop(store);
    std::fs::write(dir.db(), b"not a database at all, whatever it was before").unwrap();
    assert!(dir.open().folders().unwrap().is_empty());
}
