//! Writes a reply as a small Word file: headings, lists, tables and plain formatting.

use serde::Deserialize;
use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::io::{Cursor, Write as _};

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct Run {
    pub text: String,
    pub bold: bool,
    pub italic: bool,
    pub strike: bool,
    pub code: bool,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Block {
    Heading { level: u8, runs: Vec<Run> },
    Text { runs: Vec<Run> },
    Quote { runs: Vec<Run> },
    Code { runs: Vec<Run> },
    /// `list` tells one list from the next; `number` is null for bullets.
    Item { level: u8, list: u32, number: Option<u32>, runs: Vec<Run> },
    Table { rows: Vec<Vec<Vec<Run>>> },
}

const MAIN: &str = r#"xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main""#;
const HEAD: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#;
/// Between the margins of an A4 page, in twentieths of a point.
const PAGE_WIDTH: usize = 9026;

const TYPES: &str = r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>"#;
const RELS: &str = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#;
const DOCUMENT_RELS: &str = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>"#;

/// XML text without the control characters that XML cannot hold.
fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\t' => out.push(c),
            c if c.is_control() || matches!(c, '\u{fffe}' | '\u{ffff}') => {}
            c => out.push(c),
        }
    }
    out
}

fn runs_xml(runs: &[Run]) -> String {
    let mut out = String::new();
    for r in runs {
        let mut marks = String::new();
        if r.code {
            marks += r#"<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>"#;
        }
        for (on, tag) in [(r.bold, "<w:b/>"), (r.italic, "<w:i/>"), (r.strike, "<w:strike/>")] {
            if on {
                marks += tag;
            }
        }
        let text = r.text.split('\n').map(|l| format!(r#"<w:t xml:space="preserve">{}</w:t>"#, escape(l))).collect::<Vec<_>>();
        let _ = write!(out, "<w:r><w:rPr>{marks}</w:rPr>{}</w:r>", text.join("<w:br/>"));
    }
    out
}

fn paragraph(settings: &str, runs: &[Run]) -> String {
    format!("<w:p><w:pPr>{settings}</w:pPr>{}</w:p>", runs_xml(runs))
}

fn table(rows: &[Vec<Vec<Run>>]) -> String {
    let columns = rows.iter().map(Vec::len).max().unwrap_or(0).max(1);
    let width = PAGE_WIDTH / columns;
    let mut out = format!(
        r#"<w:tbl><w:tblPr><w:tblStyle w:val="Table"/><w:tblW w:w="{}" w:type="dxa"/></w:tblPr><w:tblGrid>{}</w:tblGrid>"#,
        width * columns,
        format!(r#"<w:gridCol w:w="{width}"/>"#).repeat(columns)
    );
    for (y, row) in rows.iter().enumerate() {
        out += if y == 0 { "<w:tr><w:trPr><w:tblHeader/></w:trPr>" } else { "<w:tr>" };
        for x in 0..columns {
            let shade = if y == 0 { r#"<w:shd w:val="clear" w:color="auto" w:fill="EEF0F4"/>"# } else { "" };
            let style = if y == 0 { r#"<w:pStyle w:val="TableHead"/>"# } else { r#"<w:pStyle w:val="TableText"/>"# };
            let cell = row.get(x).map(Vec::as_slice).unwrap_or_default();
            let _ = write!(out, r#"<w:tc><w:tcPr><w:tcW w:w="{width}" w:type="dxa"/>{shade}</w:tcPr>{}</w:tc>"#, paragraph(style, cell));
        }
        out += "</w:tr>";
    }
    // Word needs a paragraph between two tables and after the last one.
    out + r#"</w:tbl><w:p><w:pPr><w:pStyle w:val="TableText"/></w:pPr></w:p>"#
}

fn styles() -> String {
    let style = |id: &str, name: &str, paragraph: &str, run: &str| {
        format!(
            r#"<w:style w:type="paragraph" w:styleId="{id}"><w:name w:val="{name}"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr>{paragraph}</w:pPr><w:rPr>{run}</w:rPr></w:style>"#
        )
    };
    let border = |side: &str| format!(r#"<w:{side} w:val="single" w:sz="4" w:space="0" w:color="BFC4CC"/>"#);
    let borders: String = ["top", "left", "bottom", "right", "insideH", "insideV"].map(border).concat();
    [
        format!("{HEAD}<w:styles {MAIN}>"),
        // Malgun Gothic comes with every Windows; the size is in half points.
        r#"<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Malgun Gothic" w:hAnsi="Malgun Gothic" w:eastAsia="Malgun Gothic" w:cs="Malgun Gothic"/><w:sz w:val="21"/><w:szCs w:val="21"/><w:lang w:val="en-US" w:eastAsia="ko-KR"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>"#.into(),
        r#"<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>"#.into(),
        style("Heading1", "heading 1", r#"<w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="0"/>"#, r#"<w:b/><w:sz w:val="32"/>"#),
        style("Heading2", "heading 2", r#"<w:keepNext/><w:spacing w:before="200" w:after="100"/><w:outlineLvl w:val="1"/>"#, r#"<w:b/><w:sz w:val="27"/>"#),
        style("Heading3", "heading 3", r#"<w:keepNext/><w:spacing w:before="160" w:after="80"/><w:outlineLvl w:val="2"/>"#, r#"<w:b/><w:sz w:val="23"/>"#),
        style("Quote", "Quote", r#"<w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="BFC4CC"/></w:pBdr><w:ind w:left="240"/>"#, ""),
        style("Code", "Code", r#"<w:shd w:val="clear" w:color="auto" w:fill="F4F5F7"/><w:spacing w:line="260" w:lineRule="auto"/>"#, r#"<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="19"/>"#),
        style("ListItem", "List Item", r#"<w:spacing w:after="60"/>"#, ""),
        style("TableText", "Table Text", r#"<w:spacing w:before="40" w:after="40" w:line="264" w:lineRule="auto"/>"#, r#"<w:sz w:val="20"/>"#),
        style("TableHead", "Table Head", r#"<w:spacing w:before="40" w:after="40" w:line="264" w:lineRule="auto"/>"#, r#"<w:b/><w:sz w:val="20"/>"#),
        style("Note", "Note", r#"<w:spacing w:before="240"/>"#, r#"<w:color w:val="6B7280"/><w:sz w:val="18"/>"#),
        format!(r#"<w:style w:type="table" w:styleId="Table"><w:name w:val="Table"/><w:tblPr><w:tblBorders>{borders}</w:tblBorders><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>"#),
        "</w:styles>".into(),
    ]
    .concat()
}

/// Real Word lists, so that Enter goes on with the next number. `starts` has the first number of
/// each numbered list and level.
fn numbering(starts: &BTreeMap<u32, BTreeMap<u8, u32>>) -> String {
    let levels = |numbered: bool| {
        (0..9)
            .map(|l| {
                let (format, text) = if numbered { ("decimal", format!("%{}.", l + 1)) } else { ("bullet", ["•", "◦", "▪"][l % 3].to_string()) };
                format!(
                    r#"<w:lvl w:ilvl="{l}"><w:start w:val="1"/><w:numFmt w:val="{format}"/><w:lvlText w:val="{text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="{}" w:hanging="360"/></w:pPr></w:lvl>"#,
                    420 * (l + 1)
                )
            })
            .collect::<String>()
    };
    let mut out = format!(
        r#"{HEAD}<w:numbering {MAIN}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>{}</w:abstractNum><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>{}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>"#,
        levels(false),
        levels(true)
    );
    for (list, levels) in starts {
        let _ = write!(out, r#"<w:num w:numId="{}"><w:abstractNumId w:val="1"/>"#, list + 1);
        for (level, start) in levels {
            let _ = write!(out, r#"<w:lvlOverride w:ilvl="{level}"><w:startOverride w:val="{start}"/></w:lvlOverride>"#);
        }
        out += "</w:num>";
    }
    out + "</w:numbering>"
}

/// `note` is a small grey line at the end, such as where the text comes from.
pub fn write(blocks: &[Block], note: Option<&str>) -> Result<Vec<u8>, String> {
    let mut starts: BTreeMap<u32, BTreeMap<u8, u32>> = BTreeMap::new();
    let mut body = String::new();
    for block in blocks {
        body += &match block {
            Block::Heading { level, runs } => paragraph(&format!(r#"<w:pStyle w:val="Heading{}"/>"#, (*level).clamp(1, 3)), runs),
            Block::Text { runs } => paragraph("", runs),
            Block::Quote { runs } => paragraph(r#"<w:pStyle w:val="Quote"/>"#, runs),
            Block::Code { runs } => paragraph(r#"<w:pStyle w:val="Code"/>"#, runs),
            Block::Table { rows } => table(rows),
            Block::Item { level, list, number, runs } => {
                let level = (*level).min(8);
                if let Some(n) = number {
                    starts.entry(*list).or_default().entry(level).or_insert(*n);
                }
                let id = if number.is_some() { list + 1 } else { 1 };
                paragraph(&format!(r#"<w:pStyle w:val="ListItem"/><w:numPr><w:ilvl w:val="{level}"/><w:numId w:val="{id}"/></w:numPr>"#), runs)
            }
        };
    }
    if let Some(note) = note {
        body += &paragraph(r#"<w:pStyle w:val="Note"/>"#, &[Run { text: note.into(), ..Default::default() }]);
    }
    let page = r#"<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>"#;

    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default();
    for (name, xml) in [
        ("[Content_Types].xml", format!("{HEAD}{TYPES}")),
        ("_rels/.rels", format!("{HEAD}{RELS}")),
        ("word/document.xml", format!("{HEAD}<w:document {MAIN}><w:body>{body}{page}</w:body></w:document>")),
        ("word/_rels/document.xml.rels", format!("{HEAD}{DOCUMENT_RELS}")),
        ("word/styles.xml", styles()),
        ("word/numbering.xml", numbering(&starts)),
    ] {
        zip.start_file(name, options).map_err(|e| e.to_string())?;
        zip.write_all(xml.as_bytes()).map_err(|e| e.to_string())?;
    }
    Ok(zip.finish().map_err(|e| e.to_string())?.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_file_reads_back_as_it_was_written() {
        let blocks: Vec<Block> = serde_json::from_str(
            r##"[
            {"kind":"heading","level":1,"runs":[{"text":"회의 <요약> & 할 일"}]},
            {"kind":"text","runs":[{"text":"총액은 "},{"text":"38,500,000원","bold":true},{"text":"입니다.\u0007\n둘째 줄"}]},
            {"kind":"item","level":0,"list":1,"number":3,"runs":[{"text":"세 번째부터"}]},
            {"kind":"item","level":1,"list":2,"number":null,"runs":[{"text":"안쪽"}]},
            {"kind":"table","rows":[[[{"text":"구분"}],[{"text":"금액"}]],[[{"text":"잔금"}],[{"text":"11,550,000원"}]],[[{"text":"칸이 모자란 줄"}]]]},
            {"kind":"quote","runs":[{"text":"인용"}]},
            {"kind":"code","runs":[{"text":"a < b\nc"}]}
        ]"##,
        )
        .unwrap();
        let file = write(&blocks, Some("근거: 계약서.hwpx")).unwrap();
        if let Ok(path) = std::env::var("KEEP_WORD_FILE") {
            std::fs::write(path, &file).unwrap();
        }
        let read = serde_json::to_string(&crate::docs::read(&file, None).unwrap()).unwrap();
        for part in ["회의 <요약> & 할 일", "총액은 38,500,000원입니다.", "세 번째부터", "11,550,000원", "근거: 계약서.hwpx", "a < b"] {
            assert!(read.contains(part), "{part} is missing in {read}");
        }
        assert!(read.contains(r#""kind":"heading""#) && read.contains(r#""kind":"table""#), "{read}");
    }
}
