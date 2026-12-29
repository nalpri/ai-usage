//! The project groups that a page saves. No path comes from a page. It names each source by a reference, and only the
//! revision of the report that it was made from tells what a reference stands for.

use std::collections::HashMap;
use std::path::Path;

use ai_usage_config::sections::project_groups::ProjectGroup;
use ai_usage_control::command::ProjectGroupReference;
use ai_usage_control::identity::{ProjectSourceReference, PublicationRevision};
use ai_usage_domain::json_output::{sha256_hex, stringify};
use ai_usage_store::report_support::whole_support;
use ai_usage_store::served::ServedRevision;
use ai_usage_store::{StoreError, StoreErrorReason, StoreFailure, StoreSnapshot};
use serde::Deserialize;
use serde_json::{Map, Value, json};

use super::ConfigurationError;

/// The groups of a page, as the configuration writes them.
pub(super) struct Resolved {
    pub(super) groups: Value,
    /// The groups that the page showed before the operator changed them.
    pub(super) read: Vec<ProjectGroup>,
}

/// Looks up what the page was made from. A revision that is gone, and a reference that it does not know, are of a page that
/// has to be read again. `now` is in milliseconds since 1970.
pub(super) fn resolve(
    database: &Path,
    revision: &PublicationRevision,
    groups: &[ProjectGroupReference],
    now: impl FnOnce() -> i64,
) -> Result<Resolved, ConfigurationError> {
    let published = Published::read(database, revision, now).map_err(|error| {
        let gone = [StoreErrorReason::RevisionExpired, StoreErrorReason::RevisionUnavailable];
        if gone.contains(&error.reason()) {
            ConfigurationError::GroupsChanged
        } else {
            ConfigurationError::Store(error.into())
        }
    })?;
    let groups = groups.iter().map(|group| published.written(group));
    let groups = groups
        .collect::<Option<Value>>()
        .ok_or(ConfigurationError::GroupsChanged)?;
    // Two groups may have a source in common.
    ProjectGroup::read_all(&groups).map_err(|_| ConfigurationError::Unusable)?;
    Ok(Resolved {
        groups,
        read: published.groups,
    })
}

/// What a revision says of the project groups. It holds more, which is judged by whoever serves it.
struct Published {
    /// The ones that were configured.
    groups: Vec<ProjectGroup>,
    /// What each reference stands for.
    selectors: HashMap<String, Value>,
}

/// A project of the report.
#[derive(Deserialize)]
struct Project {
    sources: Vec<Source>,
}

/// Where Sessions of the project come from. What is not known is empty.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    git_remote: String,
    machine_id: String,
    project: String,
    source_path: String,
}

impl Published {
    fn read(database: &Path, revision: &PublicationRevision, now: impl FnOnce() -> i64) -> Result<Self, StoreError> {
        let snapshot = StoreSnapshot::open(database)?;
        ServedRevision::read_when(&snapshot, Some(revision.as_str()), now, |served| {
            Self::of_support(&whole_support(served)?.stored_value())
        })
    }

    fn of_support(support: &Value) -> Result<Self, StoreFailure> {
        let support = support
            .as_object()
            .ok_or_else(|| StoreFailure::corrupt("Report revision contains an invalid support context"))?;
        let configured = support.get("projectGroupConfigs");
        let groups = configured.map(ProjectGroup::read_all).transpose();
        let groups = groups.map_err(|error| StoreFailure::corrupt(error.to_string()))?;
        // A selector keeps what this version does not know of it.
        let configured = configured.into_iter().filter_map(Value::as_array).flatten();
        let selectors = configured
            .filter_map(|group| group.get("sources")?.as_array())
            .flatten();
        let mut selectors: HashMap<String, Value> = selectors
            .map(|selector| (reference_of(selector), selector.clone()))
            .collect();
        if let Some(projects) = support.get("projectGroups") {
            let projects = Vec::<Project>::deserialize(projects)
                .map_err(|_| StoreFailure::corrupt("Report revision has a project without its sources"))?;
            let sources = projects.into_iter().flat_map(|project| project.sources);
            // A source that is configured too is written as the report has it.
            selectors.extend(sources.map(|source| {
                let selector = source.selector();
                (reference_of(&selector), selector)
            }));
        }
        Ok(Self {
            groups: groups.unwrap_or_default(),
            selectors,
        })
    }

    /// The group with what its references stand for. `None` when one of them is unknown.
    fn written(&self, group: &ProjectGroupReference) -> Option<Value> {
        let selector = |reference: &ProjectSourceReference| self.selectors.get(reference.as_str());
        let sources = group.sources.iter().map(selector).collect::<Option<Vec<&Value>>>()?;
        Some(json!({ "id": group.id, "name": group.name, "sources": sources }))
    }
}

impl Source {
    /// How a group names it.
    fn selector(self) -> Value {
        let place = if self.source_path.is_empty() {
            ("project", self.project)
        } else {
            ("sourcePath", self.source_path)
        };
        let git_remote = Some(("gitRemote", self.git_remote)).filter(|(_, address)| !address.is_empty());
        let members = [("machineId", self.machine_id), place].into_iter().chain(git_remote);
        let members = members.map(|(name, value)| (name.to_owned(), Value::from(value)));
        Value::Object(members.collect::<Map<_, _>>())
    }
}

/// What a page calls a selector. It makes the same out of what it shows, in
/// `apps/web/src/lib/features/report/project-group-control.ts`.
fn reference_of(selector: &Value) -> String {
    let member = |name: &str| selector.get(name).and_then(Value::as_str).unwrap_or_default();
    let key = json!([
        member("machineId"),
        member("sourcePath"),
        member("project").to_lowercase(),
        member("gitRemote"),
    ]);
    format!("project-source:{}", sha256_hex(&stringify(&key)))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Each digest is what `projectSourceReferenceForSelector` of the page made of the selector in Bun.
    #[test]
    fn a_reference_is_the_one_that_a_page_makes() {
        for (selector, digest) in [
            (
                json!({ "machineId": "10000000-0000-4000-8000-000000000001", "sourcePath": "/work/one" }),
                "99aa5bcdcb0c8615db2cad689975d577ce429f73c10c4c489de83d7e30ede8b9",
            ),
            (
                json!({
                    "machineId": "m",
                    "project": "Été İstanbul ΟΔΥΣΣΕΥΣ ẞ \u{212a}",
                    "gitRemote": "git@example.com:Garden/One.git",
                }),
                "7ac314c052ad9329969d3c27ba0ed45999b335dc72fc1f76f06bfc67fa974502",
            ),
            (
                json!({ "sourcePath": "/a \"b\" \\ \u{1f680} \u{1}\t\u{7f}\u{2028}/" }),
                "605480977e84bbb4957bbb9ca7c2836a29fcc0704250f94eb6d5c48148fc635a",
            ),
            (
                json!({ "project": "ONE" }),
                "392654bd05cb2f750de52558b09ff372d01e50793bcfdd1e0fb81e0ad4c26031",
            ),
            (
                json!({ "gitRemote": "ONE" }),
                "20c36f111fc54f1540f28fb22d4c12d5f5d0734874b2a83d11f02a156eec200b",
            ),
        ] {
            assert_eq!(
                reference_of(&selector),
                format!("project-source:{digest}"),
                "{selector}"
            );
        }
    }
}
