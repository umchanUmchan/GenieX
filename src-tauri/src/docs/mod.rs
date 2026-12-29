//! Reads an attached document (Word, PDF, HWP, HWPX, text) into headings, paragraphs and tables.
//!
//! A document comes from someone else and may be broken or hostile. It is read in a process of its
//! own (`worker`), and text that its own program would not show is left out: a model believes an
//! instruction hidden in white letters as readily as the text around it.

mod office;
mod pdf;
mod text;
pub mod word;
pub mod worker;

use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

pub const MAX_BYTES: usize = 50 * 1024 * 1024;
/// About 1,000 pages. What comes after is left out, and the reader is told.
const MAX_CHARS: usize = 2_000_000;
const MAX_COLUMNS: usize = 100;
const MAX_CELLS: usize = 100_000;

/// File name extensions offered in the file picker. The content decides how a file is read.
pub const EXTENSIONS: [&str; 7] = ["docx", "doc", "pdf", "hwpx", "hwp", "txt", "md"];

/// Why a document cannot be used. The screen has a text for each.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DocError {
    /// Pictures of pages, without text.
    Scanned,
    NeedsPassword,
    WrongPassword,
    /// A password on a format that can only be opened in its own program.
    Encrypted,
    /// An HWP file its author locked against copying ("배포용 문서").
    LockedHwp,
    /// HWP 3.0 (Hangul 97 and older).
    OldHwp,
    Empty,
    TooBig,
    Unsupported,
    Broken,
    TooSlow,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Block {
    Heading { text: String, page: Option<u32> },
    Text { text: String, page: Option<u32> },
    /// Every row has the same number of cells; a merged cell is repeated in each place it covers.
    Table { rows: Vec<Vec<String>>, page: Option<u32> },
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    /// Not known for every format.
    pub pages: Option<u32>,
    pub blocks: Vec<Block>,
    pub chars: usize,
    /// Characters left out because the document does not show them.
    pub hidden_chars: usize,
    /// Part of the document is missing: too long, or a part of it could not be read.
    pub incomplete: bool,
    /// Pages of a PDF whose text could not be read, or only a part of it: a scanned page, for example.
    pub unread_pages: Vec<u32>,
}

pub fn read(data: &[u8], password: Option<&str>) -> Result<Document, DocError> {
    if data.len() > MAX_BYTES {
        return Err(DocError::TooBig);
    }
    if data.is_empty() {
        return Err(DocError::Empty);
    }
    const OLE: &[u8] = &[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
    let builder = if data[..data.len().min(1024)].windows(5).any(|w| w == b"%PDF-") {
        pdf::read(data, password)?
    } else if data.starts_with(b"PK\x03\x04") || data.starts_with(OLE) {
        office::read(data)?
    } else if data.starts_with(b"HWP Document File") {
        return Err(DocError::OldHwp);
    } else {
        text::read(data)?
    };
    let doc = builder.finish();
    if doc.blocks.is_empty() {
        return Err(DocError::Empty);
    }
    Ok(doc)
}

/// Collects blocks in reading order.
#[derive(Default)]
struct Builder {
    doc: Document,
    page: Option<u32>,
}

/// A table cell with the places it covers.
struct Cell {
    text: String,
    rows: usize,
    columns: usize,
}

impl Builder {
    fn room(&mut self, text: &str) -> bool {
        let chars = text.chars().count();
        if self.doc.chars + chars > MAX_CHARS {
            self.doc.incomplete = true;
            return false;
        }
        self.doc.chars += chars;
        true
    }

    /// Nothing more fits, so the rest of the document need not be looked at.
    fn is_full(&self) -> bool {
        self.doc.chars >= MAX_CHARS || (self.doc.incomplete && self.doc.chars > MAX_CHARS / 2)
    }

    fn paragraph(&mut self, raw: &str, heading: bool) {
        let text = self.clean(raw);
        if text.is_empty() || !self.room(&text) {
            return;
        }
        let page = self.page;
        // A long "heading" is body text set in a heading style.
        let heading = (heading && text.chars().count() <= 120) || looks_like_heading(&text);
        self.doc.blocks.push(if heading { Block::Heading { text, page } } else { Block::Text { text, page } });
    }

    /// `starts` is the column each cell starts in, one list per row.
    fn table(&mut self, cells: Vec<Vec<Cell>>, starts: Vec<Vec<usize>>) {
        let height = cells.len();
        let width = cells
            .iter()
            .zip(&starts)
            .flat_map(|(row, at)| row.iter().zip(at).map(|(c, &x)| x + c.columns.max(1)))
            .max()
            .unwrap_or(0)
            .min(MAX_COLUMNS);
        if width == 0 {
            return;
        }
        // Boxes drawn with a table: one column is text, not data.
        if width == 1 {
            for cell in cells.into_iter().flatten() {
                for line in cell.text.split('\n') {
                    self.paragraph(line, false);
                }
            }
            return;
        }
        if width * height > MAX_CELLS {
            self.doc.incomplete = true;
        }
        let mut grid = vec![vec![String::new(); width]; height.min(MAX_CELLS / width)];
        for (y, (row, at)) in cells.into_iter().zip(starts).enumerate() {
            for (cell, x) in row.into_iter().zip(at) {
                let text = self.clean(&cell.text).replace('\n', " ");
                if text.is_empty() || x >= width {
                    continue;
                }
                // A cell over the whole width is a caption, not a value of every column.
                let columns = if x == 0 && cell.columns >= width { 1 } else { cell.columns.max(1) };
                for line in grid.iter_mut().skip(y).take(cell.rows.max(1)) {
                    for place in line.iter_mut().skip(x).take(columns) {
                        place.clone_from(&text);
                    }
                }
            }
        }
        grid.retain(|row| row.iter().any(|c| !c.is_empty()));
        let used: Vec<bool> = (0..width).map(|x| grid.iter().any(|row| !row[x].is_empty())).collect();
        let mut rows = Vec::new();
        for row in grid {
            if !self.room(&row.concat()) {
                break;
            }
            rows.push(row.into_iter().zip(&used).filter(|(_, u)| **u).map(|(c, _)| c).collect::<Vec<_>>());
        }
        if !rows.is_empty() {
            self.doc.blocks.push(Block::Table { rows, page: self.page });
        }
    }

    /// Composes letters stored in parts (files made on a Mac), so that a search finds them, and
    /// drops characters nobody can see. Tag characters can spell out a whole hidden message.
    fn clean(&mut self, raw: &str) -> String {
        let mut out = String::with_capacity(raw.len());
        for c in raw.nfc() {
            match c {
                '\u{E0000}'..='\u{E007F}' => self.doc.hidden_chars += 1,
                '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{206F}' | '\u{FEFF}' | '\u{AD}' => {}
                '\n' | '\u{B}' | '\u{2028}' | '\u{2029}' => {
                    out.truncate(out.trim_end_matches(' ').len());
                    if !out.is_empty() && !out.ends_with('\n') {
                        out.push('\n');
                    }
                }
                c if c.is_whitespace() || c.is_control() => {
                    if !out.is_empty() && !out.ends_with([' ', '\n']) {
                        out.push(' ');
                    }
                }
                c => out.push(c),
            }
        }
        out.truncate(out.trim_end().len());
        out
    }

    fn hide(&mut self, text: &str) {
        self.doc.hidden_chars += text.chars().filter(|c| !c.is_whitespace()).count();
    }

    fn finish(self) -> Document {
        self.doc
    }
}

/// "제3조 (계약 금액)", "제2장 재택근무", "3. 상품군별 결과": many documents, and every PDF and HWP
/// made without heading styles, mark their sections only this way.
fn looks_like_heading(text: &str) -> bool {
    if text.contains('\n') || text.chars().count() > 40 || text.ends_with(['.', '!', '?', ',', ':', ';', '。']) {
        return false;
    }
    if let Some(rest) = text.strip_prefix('제') {
        let rest = rest.trim_start();
        let digits = rest.chars().take_while(char::is_ascii_digit).count();
        return digits > 0 && rest[digits..].trim_start().starts_with(['장', '절', '조', '편', '관', '부']);
    }
    let digits = text.chars().take_while(|c| c.is_ascii_digit() || *c == '.').count();
    let number = &text[..digits];
    let Some(title) = text[digits..].strip_prefix(' ') else { return false };
    // "2027. 2. 1." is a date and "3.5 GB" a value; "1. 사과를 산다" with a verb is a list item.
    number.starts_with(|c: char| c.is_ascii_digit())
        && number.contains('.')
        && number.split('.').all(|part| part.len() <= 2)
        && title.starts_with(char::is_alphabetic)
        && (number.ends_with('.') || title.chars().count() >= 4)
        && !title.ends_with(['다', '요', '오', '함', '음'])
}

#[cfg(test)]
mod tests;
