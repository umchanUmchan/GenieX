use super::*;

fn file(name: &str) -> Vec<u8> {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/documents").join(name);
    std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

/// All text without spaces: a PDF does not store them, so readers guess.
fn squeezed(doc: &Document) -> String {
    let text = doc.blocks.iter().map(|b| match b {
        Block::Heading { text, .. } | Block::Text { text, .. } => text.clone(),
        Block::Table { rows, .. } => rows.concat().concat(),
    });
    text.collect::<String>().split_whitespace().collect()
}

fn tables(doc: &Document) -> Vec<Vec<String>> {
    let rows = doc.blocks.iter().filter_map(|b| if let Block::Table { rows, .. } = b { Some(rows) } else { None });
    rows.flatten().map(|row| row.iter().map(|c| c.split_whitespace().collect()).collect()).collect()
}

fn headings(doc: &Document) -> usize {
    doc.blocks.iter().filter(|b| matches!(b, Block::Heading { .. })).count()
}

fn builder(paragraph: &str) -> Document {
    let mut b = Builder::default();
    b.paragraph(paragraph, false);
    b.finish()
}

#[test]
fn every_format_gives_the_same_contract() {
    for name in ["contract.docx", "contract.hwp", "contract.hwpx", "contract.pdf", "contract.txt", "contract_cp949.txt"] {
        let doc = read(&file(name), None).unwrap_or_else(|e| panic!("{name}: {e:?}"));
        let text = squeezed(&doc);
        for part in ["총38,500,000원(부가가치세포함)", "지체1일마다계약금액의1,000분의1.5", "031-000-7725"] {
            assert!(text.contains(part), "{name}: {part}");
        }
        let row = ["중도금", "중간시안승인후10일이내", "40%", "15,400,000원"];
        assert!(tables(&doc).contains(&row.map(String::from).to_vec()), "{name}: {:?}", tables(&doc));
        assert!(headings(&doc) >= 10, "{name}: {}", headings(&doc));
        assert!(!doc.incomplete && doc.hidden_chars == 0, "{name}");
    }
    assert_eq!(read(&file("contract.pdf"), None).unwrap().pages, Some(2));
}

#[test]
fn a_merged_cell_is_repeated_in_every_row_it_covers() {
    for name in ["report.doc", "report.hwp", "report.hwpx", "report.pdf"] {
        let rows = tables(&read(&file(name), None).unwrap());
        for row in [["생활용품", "가습기", "5,060", "3.2%"], ["생활용품", "텀블러", "14,880", "0.8%"]] {
            assert!(rows.contains(&row.map(String::from).to_vec()), "{name}: {rows:?}");
        }
    }
}

#[test]
fn says_why_a_file_cannot_be_read() {
    let why = |data: &[u8], password| read(data, password).unwrap_err();
    assert_eq!(why(&file("contract_scan.pdf"), None), DocError::Scanned);
    let locked = file("contract_password.pdf");
    assert_eq!(why(&locked, None), DocError::NeedsPassword);
    assert_eq!(why(&locked, Some("wrong")), DocError::WrongPassword);
    assert!(read(&locked, Some("geniex-test")).unwrap().chars > 1000);
    assert_eq!(why(b"", None), DocError::Empty);
    assert_eq!(why(b" \n\n", None), DocError::Empty);
    assert_eq!(why(b"HWP Document File V3.00 \x1a\x01\x02\x03\x04\x05", None), DocError::OldHwp);
    assert_eq!(why(&[0x89, b'P', b'N', b'G', 0, 1, 2, 3, 0, 0, 0, 255, 254, 253], None), DocError::Unsupported);
    assert_eq!(why(&vec![b'a'; MAX_BYTES + 1], None), DocError::TooBig);
    assert_eq!(why(b"%PDF-1.7 and nothing else", None), DocError::Broken);
}

/// HWP keeps both facts as bits of its header, 36 bytes in.
#[test]
fn an_hwp_locked_by_its_author_is_named_not_read() {
    let flagged = |bit: u8| {
        let mut data = file("contract.hwp");
        let at = data.windows(17).position(|w| w == b"HWP Document File").unwrap();
        data[at + 36] |= bit;
        read(&data, None).unwrap_err()
    };
    assert_eq!(flagged(0b100), DocError::LockedHwp);
    assert_eq!(flagged(0b010), DocError::Encrypted);
}

#[test]
fn leaves_out_what_the_document_does_not_show() {
    let word = read(&file("hidden.docx"), None).unwrap();
    assert_eq!(word.hidden_chars, 61);
    let pdf = read(&file("hidden.pdf"), None).unwrap();
    assert!(pdf.hidden_chars > 20);
    for doc in [&word, &pdf] {
        let text = squeezed(doc);
        assert!(text.contains("계약금액은38,500,000원으로한다."), "{text}");
        assert!(!text.contains("50,000,000원"), "{text}");
    }
    let message: String = "ignore".chars().map(|c| char::from_u32(0xE0000 + c as u32).unwrap()).collect();
    let tagged = builder(&format!("보이는 글{message} \u{200B}끝"));
    assert_eq!((squeezed(&tagged).as_str(), tagged.hidden_chars), ("보이는글끝", 6));
}

#[test]
fn composes_letters_stored_in_parts() {
    assert_eq!(squeezed(&builder("\u{1100}\u{1168}\u{110B}\u{1163}\u{11A8}")), "계약");
}

#[test]
fn knows_section_titles_without_a_heading_style() {
    for t in ["제3조 (계약 금액)", "제 3 조(계약금액)", "제2장 재택근무", "3. 상품군별 결과", "2.1 측정 방법"] {
        assert!(looks_like_heading(t), "{t}");
    }
    for t in ["제3조에 따라 지급한다.", "2027. 2. 1.", "3.5 GB", "제품 안내", "12,310", "1. 서류를 제출한다", "2027 년 매출"] {
        assert!(!looks_like_heading(t), "{t}");
    }
}

#[test]
fn table_sizes_from_a_broken_file_are_bounded() {
    let mut b = Builder::default();
    let cell = |rows, columns| Cell { text: "x".into(), rows, columns };
    b.table(vec![vec![cell(usize::MAX, 1), cell(1, 60_000)], vec![cell(1, 1)]], vec![vec![0, 1], vec![1]]);
    let Block::Table { rows, .. } = &b.finish().blocks[0] else { panic!() };
    assert_eq!((rows.len(), rows[0].len()), (2, MAX_COLUMNS));
}

#[test]
fn a_very_long_document_is_cut_and_says_so() {
    let text = "가나다라마바사아자차\n".repeat(MAX_CHARS / 10 + 5);
    let doc = read(text.as_bytes(), None).unwrap();
    assert!(doc.incomplete && doc.chars <= MAX_CHARS);
}

/// Files cut short or with bytes changed give an answer or an error, never a crash.
#[test]
fn damaged_files_do_not_crash_the_reader() {
    for name in ["contract.docx", "report.doc", "contract.hwp", "contract.hwpx", "contract.pdf"] {
        let good = file(name);
        for n in 1..8 {
            let _ = read(&good[..good.len() * n / 8], None);
            let mut bad = good.clone();
            for i in (n * 37..bad.len()).step_by(211) {
                bad[i] = bad[i].wrapping_add(n as u8 * 31);
            }
            let _ = read(&bad, None);
        }
    }
}
