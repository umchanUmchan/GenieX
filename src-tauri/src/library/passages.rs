//! Cuts a document into the passages that are searched and shown to the model.
//!
//! The same rules as `attachDocument`, `toPassages` and `terms` in `src/lib/document.ts`, which cut
//! a single attached document on the screen side. `tests/fixtures/passages.json` holds both to them:
//! "ask only this document" finds a passage of one in the other by its place.

use crate::docs::Block;
use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

const PASSAGE_CHARS: usize = 350;
const TABLE_CHARS: usize = 700;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Passage {
    pub head: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rows: Option<Vec<Vec<String>>>,
    pub page: Option<u32>,
}

impl Passage {
    /// What there is to read, a table row by row.
    pub fn body(&self) -> String {
        let rows = self.rows.iter().flatten().map(|r| row_text(r));
        std::iter::once(self.text.clone()).chain(rows).filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n")
    }
}

fn row_text(row: &[String]) -> String {
    row.join(" | ")
}

/// Lengths as JavaScript counts them.
fn len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// "2027. 2. 1." is one date, so a period after a digit does not end a sentence.
fn sentences(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    let mut out = Vec::new();
    let mut part = String::new();
    let mut i = 0;
    while i < chars.len() {
        let ends = i >= 2
            && matches!(chars[i - 1], '.' | '!' | '?' | '。')
            && !chars[i - 2].is_ascii_digit()
            && !chars[i - 2].is_whitespace();
        if ends && chars[i].is_whitespace() {
            while i < chars.len() && chars[i].is_whitespace() {
                i += 1;
            }
            out.push(std::mem::take(&mut part));
            continue;
        }
        if chars[i] == '\n' {
            out.push(std::mem::take(&mut part));
        } else {
            part.push(chars[i]);
        }
        i += 1;
    }
    out.push(part);
    out.retain(|s| !s.trim().is_empty());
    out
}

fn split_long(text: &str) -> Vec<String> {
    if len(text) * 2 <= PASSAGE_CHARS * 3 {
        return vec![text.to_string()];
    }
    let mut parts = Vec::new();
    let mut part = String::new();
    for sentence in sentences(text) {
        let chars: Vec<char> = sentence.chars().collect();
        for piece in chars.chunks(500) {
            let piece: String = piece.iter().collect();
            if !part.is_empty() && len(&part) + len(&piece) > PASSAGE_CHARS {
                parts.push(std::mem::take(&mut part));
            }
            if !part.is_empty() {
                part.push(' ');
            }
            part.push_str(&piece);
        }
    }
    if !part.is_empty() {
        parts.push(part);
    }
    parts
}

#[derive(Default)]
struct Cutter {
    out: Vec<Passage>,
    /// Headings with nothing under them yet.
    heads: Vec<String>,
    head: String,
    text: Vec<String>,
    page: Option<u32>,
}

impl Cutter {
    fn push(&mut self, text: String, rows: Option<Vec<Vec<String>>>, page: Option<u32>) {
        self.out.push(Passage { head: self.head.clone(), text, rows, page });
    }

    fn flush(&mut self) {
        if !self.text.is_empty() {
            let text = std::mem::take(&mut self.text).join("\n");
            self.push(text, None, self.page);
        }
    }

    /// A chapter above its first section, or, when there are many, in truth a list.
    fn settle(&mut self) {
        if self.heads.len() > 2 {
            self.push(self.heads.join("\n"), None, self.page);
        }
        if !self.heads.is_empty() {
            self.head = self.heads[self.heads.len().saturating_sub(2)..].join(" › ");
        }
        self.heads.clear();
    }

    fn table(&mut self, rows: &[Vec<String>], page: Option<u32>) {
        // The few sentences above a table say what it is about, and "(단위: 만 원)" is needed with
        // every part of it.
        let caption = self.text.last().filter(|t| len(t) <= 40).cloned().unwrap_or_default();
        let mut intro = std::mem::take(&mut self.text).join("\n");
        let Some((header, rows)) = rows.split_first() else { return };
        let mut some = vec![header.clone()];
        for row in rows {
            let size = some.iter().chain([row]).map(|r| len(&row_text(r)) + 1).sum::<usize>() - 1;
            if some.len() > 1 && size > TABLE_CHARS {
                let done = std::mem::replace(&mut some, vec![header.clone()]);
                self.push(std::mem::replace(&mut intro, caption.clone()), Some(done), page);
            }
            some.push(row.clone());
        }
        self.push(intro, Some(some), page);
    }
}

pub fn cut(blocks: &[Block]) -> Vec<Passage> {
    let mut c = Cutter::default();
    for block in blocks {
        match block {
            Block::Heading { text, page } => {
                c.flush();
                if c.heads.is_empty() {
                    c.page = *page;
                }
                c.heads.push(text.clone());
            }
            Block::Text { text, page } => {
                c.settle();
                for part in split_long(text) {
                    if len(&c.text.join("\n")) + len(&part) > PASSAGE_CHARS {
                        c.flush();
                    }
                    if c.text.is_empty() {
                        c.page = *page;
                    }
                    c.text.push(part);
                }
            }
            Block::Table { rows, page } => {
                c.settle();
                c.table(rows, *page);
            }
        }
    }
    c.flush();
    if !c.heads.is_empty() {
        c.push(c.heads.join("\n"), None, c.page);
    }
    c.out
}

/// The title of a document and its passages. The first line is the title when it looks like one.
pub fn of_document(name: &str, blocks: &[Block]) -> (String, Vec<Passage>) {
    if let [Block::Heading { text, .. } | Block::Text { text, .. }, rest @ ..] = blocks {
        if len(text) <= 80 && !rest.is_empty() {
            return (text.clone(), cut(rest));
        }
    }
    (stem(name).to_string(), cut(blocks))
}

pub fn stem(name: &str) -> &str {
    match name.rsplit_once('.') {
        Some((stem, ext)) if !ext.is_empty() => stem,
        _ => name,
    }
}

/// Korean by pairs of letters, so that "계약금은" finds "계약금"; other words and numbers whole.
pub fn terms(text: &str) -> Vec<String> {
    #[derive(PartialEq, Clone, Copy)]
    enum Kind {
        Korean,
        Latin,
        Number,
        Other,
    }
    let text = text.nfc().collect::<String>().to_lowercase();
    let mut out = Vec::new();
    let mut word: Vec<char> = Vec::new();
    let mut kind = Kind::Other;
    // The space at the end closes the last word.
    for c in text.chars().chain([' ']) {
        let now = match c {
            '가'..='힣' => Kind::Korean,
            'a'..='z' => Kind::Latin,
            '0'..='9' => Kind::Number,
            '.' | ',' if kind == Kind::Number => Kind::Number,
            _ => Kind::Other,
        };
        if now != kind {
            match kind {
                Kind::Korean if word.len() > 1 => out.extend(word.windows(2).map(|w| w.iter().collect::<String>())),
                Kind::Number => {
                    let number: String = word.iter().filter(|c| **c != ',').collect();
                    out.push(number.trim_end_matches('.').to_string());
                }
                Kind::Korean | Kind::Latin => out.push(word.iter().collect()),
                Kind::Other => {}
            }
            word.clear();
            kind = now;
        }
        word.push(c);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Deserialize)]
    struct Case {
        name: String,
        blocks: Vec<Block>,
        title: String,
        passages: Vec<Passage>,
        terms: Vec<String>,
    }

    /// Written by `src/lib/passages.test.ts`, which checks the same file.
    #[test]
    fn cuts_as_the_screen_does() {
        let cases: Vec<Case> = serde_json::from_str(include_str!("../../tests/fixtures/passages.json")).unwrap();
        assert!(cases.len() >= 5);
        for case in cases {
            let (title, passages) = of_document(&case.name, &case.blocks);
            assert_eq!(title, case.title, "{}", case.name);
            assert_eq!(passages, case.passages, "{}", case.name);
            let all: Vec<String> = passages.iter().flat_map(|p| terms(&format!("{} {}", p.head, p.body()))).collect();
            assert_eq!(all, case.terms, "{}", case.name);
        }
    }
}
