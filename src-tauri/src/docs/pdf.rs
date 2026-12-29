use super::{Builder, Cell, DocError};
use unpdf::model::{Block, Document, InlineContent, Paragraph, Table, UnseenText};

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
    out.doc.incomplete |= pdf.extraction_quality.pages_incomplete || pdf.extraction_quality.suppressed_text_runs > 0;
    Ok(out)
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
                    out.paragraph(&text, p.is_heading());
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

fn table(t: &Table, unseen: &mut Unseen, out: &mut Builder) {
    let cells = t
        .rows
        .iter()
        .map(|row| {
            row.cells
                .iter()
                .map(|c| {
                    let text = c.content.iter().map(plain).collect::<Vec<_>>().join("\n");
                    Cell { text: unseen.take_from(&text, out), rows: c.rowspan.into(), columns: c.colspan.into() }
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
