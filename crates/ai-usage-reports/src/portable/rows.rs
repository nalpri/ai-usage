//! The Sessions of files as a report reads them: each as its machine exported it, with the project that it has here.
//!
//! The name of a project comes from one Session of a place and is given to all of them, so a row is only put together
//! where it is written. With the names in all rows, a file of 6 MB came to 1 GB.

use ai_usage_domain::json_input::ExactJson;
use ai_usage_domain::json_output::stringify;
use ai_usage_domain::json_parts::members;
use ai_usage_domain::served_row::{ProjectAssignment, ServedRow};
use ai_usage_domain::usage_row::UsageRow;
use ai_usage_store::StoreFailure;
use serde_json::Value;

use crate::report::usage_of;

/// What a row takes from an exported one, in the order of `deserializeSnapshotRow`.
const FACTS: [&str; 35] = [
    "date",
    "endDate",
    "harness",
    "provider",
    "name",
    "origin",
    "originProvenance",
    "model",
    "modelSegments",
    "models",
    "project",
    "tokIn",
    "tokOut",
    "tokCr",
    "tokCw",
    "costActual",
    "costQuota",
    "costApprox",
    "costKnown",
    "calls",
    "durationMs",
    "turns",
    "tools",
    "linesAdded",
    "linesDeleted",
    "rtkSavedTokens",
    "rtkInputTokens",
    "rtkOutputTokens",
    "rtkCommandCount",
    "subagent",
    "partial",
    "usageUnavailable",
    "ambiguous",
    "titleSource",
    "source",
];
/// What follows from the facts, which was judged in the exported row.
const DERIVED: [&str; 5] = ["activeDate", "sessionLabel", "tokenTotal", "freshTokens", "lineDelta"];

#[derive(Debug)]
pub(crate) struct FileRows {
    /// The exported rows, and the place of the project of each.
    rows: Vec<(String, usize)>,
    projects: Vec<Assigned>,
}

/// One of them.
#[derive(Clone, Copy, Debug)]
pub(crate) struct FileRow<'a> {
    exported: &'a str,
    project: &'a Assigned,
}

/// The project that the Sessions of a source belong to.
#[derive(Debug)]
pub(super) struct Assigned {
    /// Its texts as the store would hold them.
    project: ProjectAssignment,
    /// As JSON: its name, the id of the project and the one of the source.
    texts: [String; 3],
}

impl FileRows {
    /// `project_of` has a place in `projects` for each row, whose rows were judged.
    pub(super) fn new(exported: impl Iterator<Item = String>, project_of: Vec<usize>, projects: Vec<Assigned>) -> Self {
        Self {
            rows: exported.zip(project_of).collect(),
            projects,
        }
    }

    pub(crate) fn len(&self) -> usize {
        self.rows.len()
    }

    pub(crate) fn get(&self, ordinal: i64) -> Result<FileRow<'_>, StoreFailure> {
        let row = usize::try_from(ordinal).ok().and_then(|ordinal| self.rows.get(ordinal));
        let row = row.and_then(|(exported, project)| {
            let project = self.projects.get(*project)?;
            Some(FileRow { exported, project })
        });
        row.ok_or_else(|| StoreFailure::corrupt("The report has no such row"))
    }

    /// The exported rows. Beside each, what was said of the name of its project, which is asked for once.
    pub(crate) fn beside(&self, is_wanted: impl Fn(&str) -> bool) -> impl Iterator<Item = (&str, bool)> {
        let wanted: Vec<bool> = self
            .projects
            .iter()
            .map(|project| is_wanted(&project.project.name))
            .collect();
        self.rows
            .iter()
            .map(move |(exported, project)| (exported.as_str(), wanted.get(*project) == Some(&true)))
    }
}

impl FileRow<'_> {
    /// As a revision would hold it.
    pub(crate) fn json(&self) -> Result<String, StoreFailure> {
        let row = Parts::of(self.exported)?;
        let [name, group_id, source_id] = &self.project.texts;
        let length = self.exported.len() + name.len() + group_id.len() + source_id.len() + 128;
        let mut json = String::with_capacity(length);
        let mut separator = '{';
        let mut push = |name: &str, value: &str| {
            json.push(separator);
            json.push('"');
            json.push_str(name);
            json.push_str("\":");
            json.push_str(value);
            separator = ',';
        };
        for fact in FACTS {
            if let Some(value) = row.get(fact) {
                push(fact, if fact == "project" { name } else { value });
            }
        }
        push("projectGroupId", group_id);
        push("projectSourceId", source_id);
        push("rawProject", row.get("project").unwrap_or_default());
        for name in DERIVED {
            if let Some(value) = row.get(name) {
                push(name, value);
            }
        }
        json.push('}');
        Ok(json)
    }

    pub(crate) fn usage(&self) -> Result<UsageRow, StoreFailure> {
        let mut usage = usage_of(self.exported)?;
        usage.project.clone_from(&self.project.project.name);
        Ok(usage)
    }

    /// What names the Session in a store. Nobody has to ask for one that has an id of its harness.
    pub(crate) fn row_id(&self) -> Result<String, StoreFailure> {
        let served = ServedRow {
            row: usage_of(self.exported)?,
            root_source_session_id: None,
            project: self.project.project.clone(),
        };
        Ok(served.present().row_id().to_owned())
    }
}

impl Assigned {
    /// The texts of the project are parts of this JSON.
    pub(super) fn of(project: &ProjectAssignment, exact: &ExactJson) -> Self {
        let texts = [&project.name, &project.group_id, &project.source_id];
        let [name, group_id, source_id] = texts.map(|text| exact.stored(text).into_owned());
        Self {
            project: ProjectAssignment {
                name,
                group_id,
                source_id,
                raw: String::new(),
            },
            texts: texts.map(|text| exact.spelled(&stringify(&Value::from(text.as_str()))).into_owned()),
        }
    }
}

/// The members of an object as they are written. The rows are as `JSON.stringify` writes them, so nothing has to be parsed
/// to be written again or to be compared.
pub(super) struct Parts<'a>(Vec<(String, &'a str)>);

impl<'a> Parts<'a> {
    pub(super) fn of(json: &'a str) -> Result<Self, StoreFailure> {
        let parts = members(json).map(Self);
        parts.ok_or_else(|| StoreFailure::corrupt("The exported row is no object"))
    }

    pub(super) fn get(&self, name: &str) -> Option<&'a str> {
        let mut members = self.0.iter();
        members.find_map(|(known, value)| (known == name).then_some(*value))
    }
}
