//! A bounded answer about a checkout, explicit worktrees, or a project name.
mod projection;
mod threads;

use crate::{
    attention::{self, Selection},
    issues::Here,
};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::text::{is_longer, trimmed};
use ai_usage_domain::work_link::is_branch_name;
use ai_usage_store::{StoreErrorReason, StoreSnapshot};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum Scope {
    Checkout {
        checkout_path: String,
        branch: Option<String>,
    },
    Checkouts {
        checkout_paths: Vec<String>,
        branches: Option<Vec<String>>,
    },
    ProjectLabel {
        project_label: String,
    },
}

struct Applied {
    scope: Value,
    paths: Vec<String>,
    branches: Vec<String>,
}

fn normalize(path: &str, branch: Option<&str>) -> Result<String, &'static str> {
    if path.is_empty() || is_longer(path, 4096) {
        return Err("checkoutPath must be 1 to 4096 characters");
    }
    if !path.starts_with('/') || path.contains('\0') {
        return Err("checkoutPath must be an absolute path");
    }
    if branch.is_some_and(|b| !is_branch_name(b)) {
        return Err("branch must be a Git branch name of 1 to 255 characters");
    }
    let mut parts = vec![];
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            _ => parts.push(part),
        }
    }
    Ok(format!("/{}", parts.join("/")))
}

impl Scope {
    fn apply(&self) -> Result<Applied, &'static str> {
        let mut paths = Vec::new();
        let mut names = Vec::new();
        let mut scope = json!({});
        match self {
            Self::Checkout { checkout_path, branch } => {
                let path = normalize(checkout_path, branch.as_deref())?;
                if let Some(b) = branch {
                    names.push(b.clone());
                    scope["branch"] = json!(b);
                }
                scope["checkoutPath"] = json!(path);
                scope["kind"] = json!("checkout");
                scope["match"] = json!("same-or-inside");
                paths.push(path);
            }
            Self::Checkouts {
                checkout_paths,
                branches,
            } => {
                if !(1..=10).contains(&checkout_paths.len()) {
                    return Err("checkoutPaths must contain 1 to 10 explicit paths");
                }
                if branches.as_ref().is_some_and(|b| b.len() != checkout_paths.len()) {
                    return Err("branches must name one branch per checkout path, in the same order");
                }
                for (i, p) in checkout_paths.iter().enumerate() {
                    let b = branches.as_ref().and_then(|b| b.get(i));
                    let path = normalize(p, b.map(String::as_str))?;
                    if let Some(j) = paths.iter().position(|v| v == &path) {
                        if names.get(j) != b {
                            return Err("a checkout path given twice must name the same branch");
                        }
                    } else {
                        paths.push(path);
                        names.extend(b.cloned());
                    }
                }
                if branches.is_some() {
                    scope["branches"] = json!(names);
                }
                scope["checkoutPaths"] = json!(paths);
                scope["kind"] = json!("checkouts");
                scope["match"] = json!("same-or-inside");
            }
            Self::ProjectLabel { project_label } => {
                if trimmed(project_label).is_empty() || is_longer(project_label, 256) {
                    return Err("projectLabel must be 1 to 256 characters");
                }
                if project_label.contains(['\0', '/']) {
                    return Err("projectLabel is a directory name; pass a checkout path to scope by path");
                }
                scope = json!({
                    "kind": "project-label",
                    "match": "exact",
                    "projectLabel": project_label,
                });
            }
        }
        Ok(Applied {
            scope,
            paths,
            branches: names,
        })
    }
}

fn failure(code: &str, message: &str) -> Value {
    json!({ "failure": { "code": code, "message": message }, "kind": "error" })
}

fn failed(reason: StoreErrorReason) -> Value {
    match reason {
        StoreErrorReason::InvalidInput => failure("invalid-input", "The Work context query bounds are invalid."),
        StoreErrorReason::StoreMissing => failure(
            "store-missing",
            "No usage store exists yet; the usage engine creates it on its first run.",
        ),
        StoreErrorReason::SchemaTooOld => failure(
            "store-not-upgraded",
            "The usage store has not been upgraded for this version yet; the engine upgrades it when \
             it next starts.",
        ),
        StoreErrorReason::SchemaTooNew | StoreErrorReason::Corrupt => failure(
            "incompatible-store",
            "The usage store is not compatible with this version of ai-usage.",
        ),
        StoreErrorReason::Busy
        | StoreErrorReason::MachineUnavailable
        | StoreErrorReason::MigrationFailure
        | StoreErrorReason::PreviewStale
        | StoreErrorReason::PreviewUnavailable
        | StoreErrorReason::RevisionExpired
        | StoreErrorReason::RevisionUnavailable
        | StoreErrorReason::SelfImport
        | StoreErrorReason::StorageFailure => failure(
            "unavailable",
            "The Work context could not be read from the usage store.",
        ),
    }
}

fn too_large() -> Value {
    failure(
        "scope-too-large",
        "The Work context scope is too large to answer within its output bound; pass fewer or \
         shorter checkout paths, or no branches.",
    )
}

/// Validate even the smallest possible answer before opening the store.
pub fn read(path: &Path, scope: &Scope, here: Here<'_>, now: Instant, since_days: Option<i64>) -> Value {
    read_until(path, scope, here, now, since_days, || false)
}

/// The caller may withdraw a request before the read or while SQLite is working.
pub fn read_until(
    path: &Path,
    scope: &Scope,
    here: Here<'_>,
    now: Instant,
    since_days: Option<i64>,
    cancelled: impl Fn() -> bool + Clone + Send + 'static,
) -> Value {
    let applied = match scope.apply() {
        Ok(s) => s,
        Err(why) => return failure("invalid-input", &format!("The Work context scope is invalid: {why}.")),
    };
    let withdrawn = || failure("cancelled", "The Work context read was cancelled.");
    if cancelled() {
        return withdrawn();
    }
    let mut query = attention::Query::new(here, now);
    query.limit = attention::MAX_ROOTS;
    query.scope = match scope {
        Scope::ProjectLabel { project_label } => Selection::Project(project_label),
        Scope::Checkout { .. } | Scope::Checkouts { .. } => Selection::Checkouts(&applied.paths),
    };
    if let Some(days) = since_days {
        query.since_days = days;
    }
    let Ok(since) = query.since() else {
        return failed(StoreErrorReason::InvalidInput);
    };
    if projection::project(&attention::smallest(query, since), &applied, threads::empty(&applied)).is_none() {
        return too_large();
    }
    let result = StoreSnapshot::open(path).and_then(|mut snapshot| {
        snapshot.interrupt_when(cancelled.clone())?;
        let dataset = attention::read_in(&snapshot, query, since)?;
        let tasks = threads::read(&snapshot, here, &applied)?;
        Ok(projection::project(&dataset, &applied, tasks))
    });
    if cancelled() {
        return withdrawn();
    }
    match result {
        Ok(Some(value)) => json!({ "kind": "success", "value": value }),
        Ok(None) => too_large(),
        Err(e) => failed(e.reason()),
    }
}

#[cfg(test)]
mod tests {
    use super::{Scope, normalize};
    #[test]
    fn checkout_normalization_is_lexical_and_stops_at_root() {
        assert_eq!(normalize("/../x///./y/../", None), Ok("/x".into()));
        assert!(normalize("x", None).is_err());
        assert!(normalize("/x", Some("HEAD")).is_err());
    }

    #[test]
    fn the_same_directory_cannot_name_two_branches() {
        let scope = Scope::Checkouts {
            checkout_paths: vec!["/one".into(), "/one/".into()],
            branches: Some(vec!["main".into(), "other".into()]),
        };
        assert_eq!(
            scope.apply().err(),
            Some("a checkout path given twice must name the same branch")
        );
    }

    #[test]
    fn oversized_scope_is_refused_before_opening_a_missing_store() {
        let home = tempfile::tempdir().unwrap();
        let paths = (0..10).map(|i| format!("/{i}{}", "文".repeat(4000))).collect();
        let scope = Scope::Checkouts {
            checkout_paths: paths,
            branches: None,
        };
        let here = super::Here {
            machine: None,
            zone: &jiff::tz::TimeZone::UTC,
        };
        let result = super::read(
            &home.path().join("missing.sqlite"),
            &scope,
            here,
            super::Instant::from_ms(0).unwrap(),
            None,
        );
        assert_eq!(result["failure"]["code"], "scope-too-large");
    }
}
