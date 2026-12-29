use super::{Builder, Cell, DocError};
use unpdf::model::{Block, Document, InlineContent, Page, Paragraph, Table, UnseenText};

pub(super) fn read(data: &[u8], password: Option<&str>) -> Result<Builder, DocError> {
    let mut options = unpdf::ParseOptions::new().lenient().with_resources(false);
    if let Some(p) = password {
        options = options.with_password(p);
    }
    let pdf = unpdf::parse_bytes_with_options(data, options).map_err(|e| match e {
        unpdf::Error::Encrypted if password.is_none() => DocError::NeedsPassword,
        unpdf::Error::Encrypted | unpdf::Error::InvalidPassword => {
            if password.is_none() { DocError::NeedsPassword } else { DocError::WrongPassword }
        }
        _ => DocError::Broken,
    })?;
    let mut out = collect(&pdf);
    if out.doc.blocks.is_empty() && (pdf.extraction_quality.is_scan_pdf || pdf.pages.iter().any(|p| p.image_op_count > 0)) {
        return Err(DocError::Scanned);
    }
    out.doc.pages = Some(pdf.pages.len() as u32);
    out.doc.incomplete |= pdf.extraction_quality.pages_incomplete;
    out.doc.unread_pages = pdf.pages.iter().filter(|p| is_unread(p)).map(|p| p.number).collect();
    Ok(out)
}

/// Whether a question about this page could go wrong: a picture of text, or a good part of the text
/// in a font without letters. Most long PDFs have a bullet, a sign or a drawn line here and there
/// that cannot be read, which is no reason for a warning.
fn is_unread(page: &Page) -> bool {
    let read = page.painted_text_chars + page.invisible_text_chars;
    page.undecodable_content_streams > 0
        || page.suppressed_text_codes * 3 > read.max(60)
        || (read == 0 && page.image_op_count > 0)
}

fn collect(pdf: &Document) -> Builder {
    let mut out = Builder::default();
    for page in &pdf.pages {
        if out.is_full() {
            out.doc.incomplete = true;
            break;
        }
        out.page = Some(page.number);
        let mut unseen = Unseen::new(&page.unseen_text);
        for block in &page.elements {
            match block {
                Block::Paragraph(p) => {
                    let text = unseen.take_from(&plain(p), &mut out);
                    out.paragraph(&join_units(&text), p.is_heading());
                }
                Block::Table(t) => table(t, &mut unseen, &mut out),
                Block::Code { content } | Block::Raw { content } => {
                    let text = unseen.take_from(content, &mut out);
                    for line in text.lines() {
                        out.paragraph(line, false);
                    }
                }
                _ => {}
            }
        }
    }
    out
}

fn plain(p: &Paragraph) -> String {
    let mut text = String::new();
    // The number or bullet is kept apart from the text.
    if let Some(marker) = p.style.list_info.as_ref().and_then(|l| l.marker_text.as_ref()) {
        text.push_str(marker);
        text.push(' ');
    }
    for part in &p.content {
        match part {
            InlineContent::LineBreak => text.push('\n'),
            InlineContent::Text(run) => text.push_str(&run.text),
            InlineContent::Link { text: link, .. } => text.push_str(link),
            InlineContent::Image { .. } => {}
        }
    }
    text
}

/// "2027 년 2 월" back to "2027년 2월": a PDF has no spaces of its own, and the reader takes the
/// change of font between figures and Korean letters for one.
fn join_units(text: &str) -> String {
    const UNITS: &str = "년월일원만억조천개건명회분시장절항호쪽배";
    let chars: Vec<char> = text.chars().collect();
    let extra = |i: usize| {
        chars[i] == ' '
            && i > 0
            && chars[i - 1].is_ascii_digit()
            && chars.get(i + 1).is_some_and(|c| UNITS.contains(*c))
    };
    (0..chars.len()).filter(|&i| !extra(i)).map(|i| chars[i]).collect()
}

fn table(t: &Table, unseen: &mut Unseen, out: &mut Builder) {
    let cells = t
        .rows
        .iter()
        .map(|row| {
            row.cells
                .iter()
                .map(|c| {
                    let text = c.content.iter().map(plain).collect::<Vec<_>>().join("\n");
                    Cell { text: join_units(&unseen.take_from(&text, out)), rows: c.rowspan.into(), columns: c.colspan.into() }
                })
                .collect()
        })
        .collect();
    out.table(cells, t.cell_columns());
}

/// Text the page draws but does not show. The reader leaves it among the rest.
struct Unseen {
    /// Without spaces, as the reader sets those by the distance between letters.
    left: Vec<Vec<char>>,
}

impl Unseen {
    fn new(unseen: &[UnseenText]) -> Self {
        let squeeze = |u: &UnseenText| u.text.chars().filter(|c| !c.is_whitespace()).collect::<Vec<_>>();
        // A letter or two matches anywhere, and says nothing by itself.
        Self { left: unseen.iter().map(squeeze).filter(|t| t.len() >= 4).collect() }
    }

    fn take_from(&mut self, text: &str, out: &mut Builder) -> String {
        if self.left.is_empty() {
            return text.to_string();
        }
        let mut chars: Vec<char> = text.chars().collect();
        self.left.retain_mut(|hidden| {
            let at: Vec<usize> = (0..chars.len()).filter(|&i| !chars[i].is_whitespace()).collect();
            let squeezed: Vec<char> = at.iter().map(|&i| chars[i]).collect();
            if let Some(start) = find(&squeezed, hidden) {
                chars.drain(at[start]..=at[start + hidden.len() - 1]);
                out.hide(&hidden.iter().collect::<String>());
                return false;
            }
            // The hidden text goes over several lines or cells: this one is part of it.
            if squeezed.len() >= 4 {
                if let Some(start) = find(hidden, &squeezed) {
                    chars.clear();
                    out.hide(&squeezed.iter().collect::<String>());
                    hidden.drain(start..start + squeezed.len());
                    return hidden.len() >= 4;
                }
            }
            true
        });
        chars.into_iter().collect()
    }
}

fn find(text: &[char], part: &[char]) -> Option<usize> {
    text.windows(part.len()).position(|w| w == part)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_few_unreadable_signs_do_not_make_a_page_unread() {
        let page = |read, lost, images| {
            let mut page = Page::new(1, 595.0, 842.0);
            (page.painted_text_chars, page.suppressed_text_codes, page.image_op_count) = (read, lost, images);
            is_unread(&page)
        };
        assert!(!page(2437, 2, 0) && !page(1027, 225, 0) && !page(0, 0, 0) && !page(30, 0, 4));
        assert!(page(200, 900, 0) && page(0, 80, 0) && page(0, 0, 1));
    }

    #[test]
    fn figures_get_their_units_back() {
        assert_eq!(join_units("2027 년 2 월 1 일부터 12 억 4,800 만 원, 제 3 조"), "2027년 2월 1일부터 12억 4,800만 원, 제 3조");
        assert_eq!(join_units("3 of 5 표 2 참고"), "3 of 5 표 2 참고");
    }

    #[test]
    fn hidden_text_is_found_across_lines_and_whatever_the_spaces() {
        let mut out = Builder::default();
        let mut unseen = Unseen { left: vec!["숨긴지시문입니다".chars().collect()] };
        assert_eq!(unseen.take_from("보이는 글. 숨긴 지시문 입니다", &mut out), "보이는 글. ");
        assert_eq!(unseen.take_from("숨긴 지시문 입니다", &mut out), "숨긴 지시문 입니다", "left out once");
        let mut unseen = Unseen { left: vec!["첫줄은이렇고둘째줄은저렇다".chars().collect()] };
        assert_eq!(unseen.take_from("첫 줄은 이렇고", &mut out) + &unseen.take_from("둘째 줄은 저렇다", &mut out), "");
        assert_eq!(out.doc.hidden_chars, 8 + 13);
    }
}
