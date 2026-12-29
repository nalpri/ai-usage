//! The checkouts that the settings let a review run in, and the one that a session worked in. Both are told from texts
//! alone: no file is looked at here.

use serde::Serialize;
use serde_json::Value;

use crate::delegation::request::{MAX_CHECKOUT_PATH, checkout_path};
use crate::delegation::rules::is_below;
use crate::issues::{Issue, Issues, LOST_TEXT, has_lost_text, printable, record, unknown_members};

const MAX_ENTRIES: usize = 32;
/// In UTF-16 units.
const MAX_LABEL: usize = 256;

/// A checkout, with everything that is below it.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewTarget {
    pub checkout_path: String,
    pub label: Option<String>,
}

impl ReviewTarget {
    /// The entries of `routing.reviewTargets`, and what is wrong with the others. Of what is wrong with one entry, only the
    /// first thing is told.
    pub fn read_all(entries: &[Value]) -> (Vec<Self>, Vec<Issue>) {
        let mut issues = Issues::default();
        let mut kept: Vec<(usize, Self)> = Vec::new();
        for (index, entry) in entries.iter().enumerate() {
            let path = format!("routing.reviewTargets[{index}]");
            if index >= MAX_ENTRIES {
                issues.add(path, format!("exceeds the {MAX_ENTRIES}-entry bound; ignored"));
                continue;
            }
            let target = match Self::read(entry) {
                Ok(target) => target,
                Err((member, reason)) => {
                    issues.add(format!("{path}{member}"), reason);
                    continue;
                }
            };
            let same = kept
                .iter()
                .find(|(_, other)| other.checkout_path == target.checkout_path);
            if let Some((first, _)) = same {
                issues.add(
                    path,
                    format!("duplicates reviewTargets[{first}] (same checkoutPath); ignored"),
                );
                continue;
            }
            kept.push((index, target));
        }
        (kept.into_iter().map(|(_, target)| target).collect(), issues.into_vec())
    }

    /// `Err` has the member that is wrong, and why. A path that lost a character could admit another place than the one that
    /// was meant, so it admits none. A label admits nothing, and is shown as it is read.
    fn read(entry: &Value) -> Result<Self, (&'static str, String)> {
        let members = record(entry).ok_or_else(|| ("", "must be an object with a checkoutPath".to_owned()))?;
        if let Some(unknown) = unknown_members(members, &["checkoutPath", "label"]) {
            return Err(("", format!("unknown field(s): {unknown}")));
        }
        let path = members.get("checkoutPath");
        if path.is_some_and(has_lost_text) {
            return Err((".checkoutPath", LOST_TEXT.to_owned()));
        }
        let path = path.and_then(checkout_path).ok_or_else(|| {
            let reason =
                format!("must be an absolute path of at most {MAX_CHECKOUT_PATH} characters without . or .. segments");
            (".checkoutPath", reason)
        })?;
        let label = match members.get("label") {
            None | Some(Value::Null) => None,
            Some(label) => Some(printable(label, MAX_LABEL).ok_or_else(|| {
                let reason = format!("must be a non-empty string of at most {MAX_LABEL} characters");
                (".label", reason)
            })?),
        };
        Ok(Self {
            checkout_path: path,
            label: label.map(str::to_owned),
        })
    }

    /// Whether a checkout is this one, or below it. `path` is written as [`checkout_of`] gives it.
    pub fn admits(&self, path: &str) -> bool {
        is_below(path, &self.checkout_path)
    }
}

/// Where a session worked, and which fact says it. `facts` is what the store has of the session
/// ([`query_review_target_resolution`](ai_usage_store::reviews::query_review_target_resolution)). The first of its places
/// that can be a checkout counts.
pub fn checkout_of(facts: &Value) -> Option<(String, &'static str)> {
    let desktop = &facts["desktop"];
    let places = [
        (&desktop["worktreePath"], "desktop-worktree"),
        (&desktop["cwd"], "desktop-cwd"),
        (&facts["session"]["sourcePath"], "served-session"),
    ];
    places
        .into_iter()
        .find_map(|(place, origin)| Some((checkout_path(place)?, origin)))
}
