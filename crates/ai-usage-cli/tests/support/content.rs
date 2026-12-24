//! What the reference published in a synthetic store. The tests of the program and of its modules both make such stores.

use std::path::Path;

use ai_usage_platform::clock::Clock;
use ai_usage_store_writer::StoreWriter;
use rusqlite::Connection;
use serde::Deserialize;

/// What a store holds beside its tables.
#[derive(Deserialize)]
pub struct Content {
    statements: Vec<String>,
    version: i64,
}

/// Its directory is there already.
pub fn make(database: &Path, content: &Content, clock: &Clock) {
    drop(StoreWriter::open(database, clock).unwrap());
    let mut store = Connection::open(database).unwrap();
    // A damaged store may lack what its rows belong to.
    store.pragma_update(None, "foreign_keys", false).unwrap();
    let writing = store.transaction().unwrap();
    for statement in &content.statements {
        writing.execute_batch(statement).unwrap();
    }
    writing.pragma_update(None, "user_version", content.version).unwrap();
    writing.commit().unwrap();
}
