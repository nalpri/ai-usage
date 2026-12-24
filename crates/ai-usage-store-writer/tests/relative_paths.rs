//! Paths from the current directory, also those that SQLite would read as a URI. The current directory belongs to the
//! whole process, so this is the only test of its file.

mod older_stores;

use std::fs;
use std::path::Path;

use ai_usage_platform::clock::Clock;
use ai_usage_store_writer::{StoreWriter, back_up};
use older_stores::{OlderStores, contents_of};
use tempfile::TempDir;

#[test]
fn a_path_is_the_one_of_a_file_whatever_it_looks_like() {
    let stores = OlderStores::load();
    let old = stores.released("88b45743");
    let clock = Clock::frozen(stores.now.parse().unwrap());
    let root = TempDir::new().unwrap();
    let root = root.path().canonicalize().unwrap();
    std::env::set_current_dir(&root).unwrap();

    for prefix in ["", "file:", "file:%2e%2f", "./file:?mode=memory&"] {
        let store = Path::new(&format!("{prefix}store")).join("usage-store.sqlite");
        let before = stores.build(old, &root.join(&store));
        drop(StoreWriter::open(&store, &clock).unwrap());
        let migrated = stores.migrated(old, &before);
        assert_eq!(contents_of(&root.join(&store)), migrated, "{prefix}");
        let snapshot = "backups/pre-migration/usage-store-20261205T100000000Z-schema4-pre-migration.sqlite";
        assert_eq!(
            contents_of(&root.join(&store).with_file_name(snapshot)),
            before,
            "{prefix}"
        );

        // The destination does not exist yet, nor does the directory above it.
        let destination = Path::new(&format!("{prefix}copies")).join("of today");
        let copy = back_up(&store, &destination, &clock).unwrap();
        assert_eq!(
            contents_of(&root.join(&destination).join(copy.file)).rows,
            migrated.rows,
            "{prefix}"
        );
    }

    // Nothing came to the places that the URIs name.
    let mut names: Vec<_> = fs::read_dir(&root)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    assert_eq!(
        names,
        [
            "copies",
            "file:%2e%2fcopies",
            "file:%2e%2fstore",
            "file:?mode=memory&copies",
            "file:?mode=memory&store",
            "file:copies",
            "file:store",
            "store",
        ]
    );
}
