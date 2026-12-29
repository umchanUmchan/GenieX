use super::{Builder, Cell, DocError};
use encoding_rs::{Encoding, UTF_8};

pub(super) fn read(data: &[u8]) -> Result<Builder, DocError> {
    let text = decode(data).ok_or(DocError::Unsupported)?;
    let mut out = Builder::default();
    let mut lines = text.lines().peekable();
    let mut fence = false;
    while let Some(line) = lines.next() {
        if out.is_full() {
            out.doc.incomplete = true;
            break;
        }
        if line.trim_start().starts_with("```") {
            fence = !fence;
            continue;
        }
        // Lines copied out of a spreadsheet or a table.
        if line.trim().contains('\t') {
            let mut rows = vec![row(line)];
            while let Some(next) = lines.next_if(|l| l.trim().contains('\t')) {
                rows.push(row(next));
            }
            if rows.len() > 1 {
                let starts = rows.iter().map(|r| (0..r.len()).collect()).collect();
                out.table(rows, starts);
                continue;
            }
        }
        let hashes = line.chars().take_while(|c| *c == '#').count();
        match line[hashes..].strip_prefix(' ') {
            Some(title) if !fence && (1..=6).contains(&hashes) => out.paragraph(title, true),
            _ => out.paragraph(line, false),
        }
    }
    Ok(out)
}

fn row(line: &str) -> Vec<Cell> {
    line.split('\t').map(|c| Cell { text: c.to_string(), rows: 1, columns: 1 }).collect()
}

/// `None` for a file that is not text.
fn decode(data: &[u8]) -> Option<String> {
    let encoding = if let Some((bom, _)) = Encoding::for_bom(data) {
        bom
    } else if std::str::from_utf8(data).is_ok() {
        UTF_8
    } else {
        let mut detector = chardetng::EncodingDetector::new(chardetng::Iso2022JpDetection::Deny);
        detector.feed(data, true);
        // "ko": bytes that fit several encodings are taken for the one used in Korea.
        detector.guess(Some(b"kr"), chardetng::Utf8Detection::Deny)
    };
    let (text, _, _) = encoding.decode(data);
    let odd = text.chars().filter(|c| *c == '\u{FFFD}' || (c.is_control() && !c.is_whitespace())).count();
    // Pictures, programs and the like turn into this whatever the encoding.
    (odd * 50 <= text.chars().count()).then(|| text.into_owned())
}
