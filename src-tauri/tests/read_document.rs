//! The document reader as the app uses it: in a second copy of the program.

use geniex_studio_lib::docs::{worker::read_in, DocError};
use std::path::Path;

const APP: &str = env!("CARGO_BIN_EXE_geniex-studio");

fn file(name: &str) -> Vec<u8> {
    std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/documents").join(name)).unwrap()
}

#[tokio::test]
async fn reads_a_document_in_another_process() {
    let doc = read_in(Path::new(APP), &file("contract.hwpx"), None).await.unwrap();
    assert!(doc.blocks.len() > 20 && doc.chars > 1000);
    let locked = file("contract_password.pdf");
    assert_eq!(read_in(Path::new(APP), &locked, None).await, Err(DocError::NeedsPassword));
    assert_eq!(read_in(Path::new(APP), &locked, Some("비밀 번호")).await, Err(DocError::WrongPassword));
}

#[tokio::test]
async fn a_reader_that_dies_is_an_error() {
    assert_eq!(read_in(Path::new("no-such-program"), b"text", None).await, Err(DocError::Broken));
    // Any program that ends without an answer.
    #[cfg(unix)]
    assert_eq!(read_in(Path::new("/bin/false"), b"text", None).await, Err(DocError::Broken));
}
