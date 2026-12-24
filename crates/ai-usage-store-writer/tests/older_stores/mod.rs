//! The older stores of the golden files, and what the TypeScript store made of them. Shared by the tests of this crate.
#![allow(
    clippy::indexing_slicing,
    clippy::unwrap_used,
    reason = "the helpers of these tests fail with the test"
)]
#![allow(dead_code, unreachable_pub, reason = "each test program uses a part of it")]

use std::collections::BTreeMap;
use std::fs;
use std::os::unix::fs::PermissionsExt as _;
use std::path::Path;

use rusqlite::Connection;
use rusqlite::config::DbConfig;
use serde::Deserialize;

pub type Rows = BTreeMap<String, Vec<String>>;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
pub struct Definition {
    #[serde(rename = "type")]
    pub kind: String,
    pub name: String,
    pub table: String,
    pub sql: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReleasedStore {
    commit: String,
    user_version: i64,
    schema: Vec<usize>,
    rows: Rows,
}

#[derive(Deserialize)]
struct ReleasedStores {
    definitions: Vec<Definition>,
    stores: Vec<ReleasedStore>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Case {
    pub name: String,
    store: usize,
    change: Option<String>,
    /// The manifest of the copy from before, without what depends on the bytes of the copy.
    pub snapshot: Option<serde_json::Value>,
    #[serde(default)]
    schema: Vec<usize>,
    #[serde(default)]
    changed_rows: Rows,
    pub failure: Option<Failure>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Failure {
    pub reason: String,
    pub message: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Migrations {
    now: String,
    added_definitions: Vec<Definition>,
    without_table: BTreeMap<String, serde_json::Value>,
    cases: Vec<Case>,
}

pub struct OlderStores {
    pub now: String,
    pub cases: Vec<Case>,
    /// For each table of the current schema, what becomes of a store without it: whether a copy is kept from before, or
    /// the message of the failure.
    pub without_table: BTreeMap<String, serde_json::Value>,
    definitions: Vec<Definition>,
    stores: Vec<ReleasedStore>,
}

/// Everything a store holds: its version, its objects in the order they were created, and its rows as SQL literals.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Contents {
    pub user_version: i64,
    pub schema: Vec<Definition>,
    pub rows: Rows,
}

impl OlderStores {
    pub fn load() -> Self {
        let released: ReleasedStores = serde_json::from_str(include_str!("../golden/released-stores.json")).unwrap();
        let migrations: Migrations = serde_json::from_str(include_str!("../golden/migrations.json")).unwrap();
        let mut definitions = released.definitions;
        definitions.extend(migrations.added_definitions);
        Self {
            now: migrations.now,
            cases: migrations.cases,
            without_table: migrations.without_table,
            definitions,
            stores: released.stores,
        }
    }

    /// The case with the store that a released version made.
    pub fn released(&self, commit: &str) -> &Case {
        self.cases
            .iter()
            .find(|case| case.change.is_none() && self.stores[case.store].commit == commit)
            .unwrap()
    }

    /// The cases with the store of a released version as it made it.
    pub fn released_ones(&self) -> impl Iterator<Item = &Case> {
        self.cases.iter().filter(|case| case.change.is_none())
    }

    /// Makes the store of a case, in a private directory of its own.
    pub fn build(&self, case: &Case, path: &Path) -> Contents {
        let directory = path.parent().unwrap();
        fs::create_dir_all(directory).unwrap();
        fs::set_permissions(directory, fs::Permissions::from_mode(0o700)).unwrap();
        fs::write(path, "").unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o600)).unwrap();
        let store = &self.stores[case.store];
        let connection = Connection::open(path).unwrap();
        connection
            .set_db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_FKEY, false)
            .unwrap();
        let make = |is_table: bool| {
            for definition in self.definitions_at(&store.schema) {
                if (definition.kind == "table") == is_table {
                    connection.execute_batch(&definition.sql).unwrap();
                }
            }
        };
        connection.execute_batch("BEGIN").unwrap();
        make(true);
        for (table, literals) in &store.rows {
            for values in literals {
                connection
                    .execute_batch(&format!("INSERT INTO {table} VALUES ({values})"))
                    .unwrap();
            }
        }
        make(false);
        connection
            .pragma_update(None, "user_version", store.user_version)
            .unwrap();
        connection.execute_batch("COMMIT").unwrap();
        connection
            .execute_batch(case.change.as_deref().unwrap_or_default())
            .unwrap();
        drop(connection);
        contents_of(path)
    }

    /// What the TypeScript store made of it.
    pub fn migrated(&self, case: &Case, before: &Contents) -> Contents {
        let mut rows = before.rows.clone();
        rows.extend(case.changed_rows.clone());
        rows.retain(|_, rows| !rows.is_empty());
        Contents {
            user_version: 5,
            schema: self.definitions_at(&case.schema).cloned().collect(),
            rows,
        }
    }

    fn definitions_at<'a>(&'a self, places: &'a [usize]) -> impl Iterator<Item = &'a Definition> {
        places.iter().map(|place| &self.definitions[*place])
    }
}

pub fn contents_of(path: &Path) -> Contents {
    let connection = ai_usage_store::connect_read_only(path).unwrap();
    let schema: Vec<Definition> = connection
        .prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY rowid")
        .unwrap()
        .query_map([], |row| {
            Ok(Definition {
                kind: row.get(0)?,
                name: row.get(1)?,
                table: row.get(2)?,
                sql: row.get(3)?,
            })
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let mut rows = Rows::new();
    for table in schema.iter().filter(|definition| definition.kind == "table") {
        let columns = ai_usage_store::schema::columns_of(&connection, &table.name).unwrap();
        let values: Vec<String> = columns.iter().map(|name| format!("quote({name})")).collect();
        // Without an order, SQLite takes whichever index it likes best, and another version likes another one.
        let order = if table.sql.contains("WITHOUT ROWID") {
            columns.join(", ")
        } else {
            "rowid".to_owned()
        };
        let literals: Vec<String> = connection
            .prepare(&format!(
                "SELECT {} FROM {} ORDER BY {order}",
                values.join(" || ', ' || "),
                table.name
            ))
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        if !literals.is_empty() {
            rows.insert(table.name.clone(), literals);
        }
    }
    Contents {
        user_version: ai_usage_store::schema::version_of(&connection).unwrap(),
        schema,
        rows,
    }
}
