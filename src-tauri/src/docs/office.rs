//! Word (undoc) and Hangul (unhwp) files. Both come in a ZIP or an OLE container.

use super::{Builder, Cell, DocError};

/// Letters this small, in points, are not meant to be read.
const TINY_POINTS: f32 = 2.0;

pub(super) fn read(data: &[u8]) -> Result<Builder, DocError> {
    match undoc::detect_format_from_bytes(data) {
        Ok(undoc::FormatType::Docx | undoc::FormatType::Doc) => word::read(data),
        Ok(_) => Err(DocError::Unsupported),
        Err(undoc::Error::Encrypted) => Err(DocError::Encrypted),
        Err(_) => hangul::read(data),
    }
}

fn is_white(color: Option<&String>) -> bool {
    color.is_some_and(|c| c.trim_start_matches('#').eq_ignore_ascii_case("ffffff"))
}

mod word {
    use super::*;
    use undoc::model::{Block, Paragraph, RevisionType, RowVisibility, Table, TextRun};

    pub(super) fn read(data: &[u8]) -> Result<Builder, DocError> {
        let doc = undoc::parse_bytes(data).map_err(|e| match e {
            undoc::Error::Encrypted => DocError::Encrypted,
            _ => DocError::Broken,
        })?;
        let mut out = Builder::default();
        out.doc.pages = doc.metadata.page_count.filter(|n| *n > 0);
        for block in doc.sections.iter().flat_map(|s| &s.content) {
            if out.is_full() {
                out.doc.incomplete = true;
                break;
            }
            match block {
                Block::Paragraph(p) => {
                    let text = plain(p, false, &mut out);
                    out.paragraph(&text, p.is_heading());
                }
                Block::Table(t) => table(t, &mut out, 0),
                // Comments are remarks about the document, not part of it.
                Block::Note { label, content, comment: None } => {
                    let text: Vec<String> = content.iter().map(|p| plain(p, false, &mut out)).collect();
                    let text = text.join(" ");
                    if !text.trim().is_empty() {
                        out.paragraph(&format!("({label}) {text}"), false);
                    }
                }
                _ => {}
            }
        }
        Ok(out)
    }

    /// White letters in a table are usually a dark header row, whose color comes from the table's
    /// style and is not known here.
    fn unseen(run: &TextRun, in_table: bool) -> bool {
        let s = &run.style;
        s.hidden
            || s.size.is_some_and(|half_points| half_points as f32 / 2.0 <= TINY_POINTS)
            || (!in_table && s.highlight.is_none() && is_white(s.color.as_ref()))
    }

    fn plain(p: &Paragraph, in_table: bool, out: &mut Builder) -> String {
        let mut text = String::new();
        if let Some(marker) = p.list_info.as_ref().and_then(|l| l.marker_text.as_ref()) {
            text.push_str(marker);
            text.push(' ');
        }
        for run in &p.runs {
            if run.revision == RevisionType::Deleted {
                continue;
            }
            if unseen(run, in_table) {
                out.hide(&run.text);
                continue;
            }
            text.push_str(&run.text);
            if run.line_break || run.page_break {
                text.push('\n');
            }
        }
        text
    }

    fn table(t: &Table, out: &mut Builder, depth: usize) {
        let mut nested = Vec::new();
        let mut cells = Vec::new();
        let mut starts = Vec::new();
        for (row, at) in t.rows.iter().zip(t.cell_columns()) {
            let hidden = row.visibility != RowVisibility::Visible;
            let line = row.cells.iter().map(|c| {
                let text = c.content.iter().map(|p| plain(p, true, out)).collect::<Vec<_>>().join("\n");
                nested.extend(&c.nested_tables);
                if hidden {
                    out.hide(&text);
                }
                Cell { text: if hidden { String::new() } else { text }, rows: c.row_span as usize, columns: c.col_span as usize }
            });
            cells.push(line.collect());
            starts.push(at);
        }
        out.table(cells, starts);
        for t in nested {
            if depth < 16 {
                table(t, out, depth + 1);
            }
        }
    }
}

mod hangul {
    use super::*;
    use unhwp::model::{Block, InlineContent, Paragraph, Table, TextStyle};

    pub(super) fn read(data: &[u8]) -> Result<Builder, DocError> {
        let options = unhwp::ParseOptions::new().lenient().without_resources();
        let doc = unhwp::parse_bytes_with_options(data, &options).map_err(|e| match e {
            unhwp::Error::Encrypted => DocError::Encrypted,
            unhwp::Error::DistributionRestricted => DocError::LockedHwp,
            unhwp::Error::UnknownFormat | unhwp::Error::UnsupportedFormat(_) | unhwp::Error::MissingComponent(_) => {
                DocError::Unsupported
            }
            _ => DocError::Broken,
        })?;
        // Read without an error, but all there is in it is a notice.
        if doc.metadata.is_distribution {
            return Err(DocError::LockedHwp);
        }
        let mut out = Builder::default();
        out.doc.incomplete = !doc.skipped_sections.is_empty();
        if doc.sections.is_empty() && out.doc.incomplete {
            return Err(DocError::Broken);
        }
        for block in doc.sections.iter().flat_map(|s| &s.content) {
            if out.is_full() {
                out.doc.incomplete = true;
                break;
            }
            match block {
                Block::Paragraph(p) => {
                    let mut notes = Vec::new();
                    let text = plain(p, false, &mut notes, &mut out);
                    out.paragraph(&text, p.style.is_heading());
                    for note in notes {
                        out.paragraph(&note, false);
                    }
                }
                Block::Table(t) => table(t, &mut out, 0),
            }
        }
        Ok(out)
    }

    fn unseen(s: &TextStyle, in_table: bool) -> bool {
        s.font_size.is_some_and(|points| points <= TINY_POINTS)
            || (!in_table && s.background_color.is_none() && is_white(s.color.as_ref()))
    }

    fn plain(p: &Paragraph, in_table: bool, notes: &mut Vec<String>, out: &mut Builder) -> String {
        let mut text = String::new();
        for part in &p.content {
            match part {
                InlineContent::Text(run) if unseen(&run.style, in_table) => out.hide(&run.text),
                InlineContent::Text(run) => text.push_str(&run.text),
                InlineContent::LineBreak => text.push('\n'),
                InlineContent::Link { text: link, .. } => text.push_str(link),
                InlineContent::Equation(eq) => text.push_str(&eq.script),
                InlineContent::Footnote(note) => notes.push(note.clone()),
                InlineContent::Image(_) | InlineContent::Comment(_) => {}
            }
        }
        text
    }

    fn table(t: &Table, out: &mut Builder, depth: usize) {
        let mut nested = Vec::new();
        let mut notes = Vec::new();
        let mut cells = Vec::new();
        for row in &t.rows {
            let line = row.cells.iter().map(|c| {
                let text = c.content.iter().map(|p| plain(p, true, &mut notes, out)).collect::<Vec<_>>().join("\n");
                nested.extend(&c.nested_tables);
                Cell { text, rows: c.rowspan as usize, columns: c.colspan as usize }
            });
            cells.push(line.collect());
        }
        out.table(cells, t.cell_columns());
        for note in notes {
            out.paragraph(&note, false);
        }
        for t in nested {
            if depth < 16 {
                table(t, out, depth + 1);
            }
        }
    }
}
