//! Until it is ported, the program refuses plainly and leaves nothing behind.

use std::process::Command;

#[test]
fn refuses_and_writes_nothing() {
    let home = tempfile::tempdir().unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_ai-usage-engine"))
        .env_clear()
        .env("HOME", home.path())
        .current_dir(home.path())
        .output()
        .unwrap();

    assert_eq!(output.status.code(), Some(64));
    assert_eq!(output.stdout, b"");
    assert_eq!(
        String::from_utf8(output.stderr).unwrap(),
        "The Rust usage engine is not available yet. Use the TypeScript application.\n"
    );
    assert_eq!(home.path().read_dir().unwrap().count(), 0);
}
