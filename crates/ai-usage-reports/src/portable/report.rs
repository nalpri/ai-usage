//! The report of the Sessions that machines exported, as if this one had read them. The Rust counterpart of
//! `assembleMergedUsageReport` of `packages/report-data/src/portable-report.ts`.

use std::borrow::Cow;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input::ExactJson;
use ai_usage_domain::json_output::stringify;
use ai_usage_domain::served_row::{ProjectAssignment, ServedRow};
use ai_usage_domain::time_zone::ReportTimeZone;
use ai_usage_domain::usage_row::UsageRow;
use ai_usage_store::StoreFailure;
use ai_usage_store::projects::{Projects, Sources};
use ai_usage_store::text_order::TextOrder;
use indexmap::IndexSet;
use serde_json::Value;

use super::parts::members;
use super::projects::{Repositories, project_of};
use super::settings::{ProjectSettings, aliases_of, groups_of};
use super::{Kept, MergeWarning, Merged};
use crate::report::{FileRow, Report, ReportError, ReportQuery};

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

impl Merged {
    /// The harness that the query names says which histories are read. Here none is read, so all Sessions are in the report.
    pub fn into_report(
        self,
        query: ReportQuery,
        settings: &ProjectSettings,
        (generated_at, zone): (Instant, &ReportTimeZone),
        order: &TextOrder,
    ) -> Result<Report<'static>, ReportError> {
        let texts = ProjectTexts::of(self.rows.values().map(|row| row.json.as_str()), settings)?;
        let mut sources = Sources::default();
        let mut source_of = Vec::with_capacity(self.rows.len());
        let mut repositories = Repositories::default();
        for (Kept { is_local, json, .. }, place) in self.rows.values().zip(&texts.place_of) {
            let mut row = usage_of(json)?;
            texts.put_into(&mut row, *place);
            let own = [row.project.as_str(), row.source.path().unwrap_or_default()];
            let repository = is_local.then(|| repositories.of_worktree(&texts.exact, own)).flatten();
            if let Some([project, path]) = repository {
                row.project = project;
                row.source.source_path = Some(Some(path));
            }
            // From here on a path is only a name, as it is for the Sessions of another machine.
            source_of.push(sources.add(&row, false)?);
        }
        let configs = texts.member("groups");
        let mut aliases = aliases_of(texts.member("aliases"));
        for pattern in aliases.iter_mut().flat_map(|alias| &mut alias.matches) {
            // As with the name of a directory, the reference loses the halves of characters in a pattern.
            *pattern = texts.exact.stored(pattern).into_owned();
        }
        let projects = Projects::of(sources, &groups_of(configs), configs, &aliases, order);

        let json = |value: &Value| texts.exact.spelled(&stringify(value)).into_owned();
        let groups = serde_json::to_value(&projects.projects).map_err(|error| corrupt(&error))?;
        let of_the_files = self.warnings.iter().map(MergeWarning::json);
        let warnings: Vec<String> = of_the_files.chain(projects.warnings.iter().map(json)).collect();
        let beside = format!(
            r#"{{"generatedAt":{},"timeZone":{},"projectGroups":{},"projectGroupConfigs":{},"warnings":[{}],"datasets":{}}}"#,
            stringify(&generated_at.to_string().into()),
            stringify(&zone.name().into()),
            json(&groups),
            settings.groups,
            warnings.join(","),
            self.datasets.json(),
        );
        let assigned = projects
            .assignments
            .iter()
            .map(|project| Assigned::of(project, &texts.exact));
        let assigned: Vec<Assigned> = assigned.collect();
        let rows = self
            .rows
            .into_values()
            .zip(source_of)
            .filter_map(|(Kept { json, .. }, source)| {
                let project = assigned.get(source)?;
                Some(project.row(&json))
            });
        let rows: Vec<FileRow> = rows.collect::<Result<_, _>>()?;
        Ok(Report::of_files(query, rows, &beside, order)?)
    }
}

/// Every text that tells which project a Session belongs to. They come from several files and are compared with each other,
/// which only the texts of one JSON can be.
struct ProjectTexts {
    exact: ExactJson,
    /// Where each row finds its own.
    place_of: Vec<usize>,
}

impl ProjectTexts {
    fn of<'a>(rows: impl Iterator<Item = &'a str>, settings: &ProjectSettings) -> Result<Self, StoreFailure> {
        let mut places: IndexSet<String> = IndexSet::new();
        let mut place_of = Vec::new();
        for json in rows {
            let row = Parts::of(json)?;
            let source = Parts::of(row.get("source").unwrap_or("{}"))?;
            let path = source.get("sourcePath").unwrap_or("null");
            let project = match row.get("project") {
                Some(r#""""#) => Cow::Owned(name_of_directory(path)?),
                project => Cow::Borrowed(project.unwrap_or("null")),
            };
            let [harness, machine_id, machine_label] =
                [row.get("harness"), source.get("machineId"), source.get("machineLabel")]
                    .map(|text| text.unwrap_or("null"));
            let texts = format!("[{project},{harness},{machine_id},{machine_label},{path}]");
            let (place, _) = places.insert_full(texts);
            place_of.push(place);
        }
        let places: Vec<String> = places.into_iter().collect();
        let json = format!(
            r#"{{"places":[{}],"aliases":{},"groups":{}}}"#,
            places.join(","),
            settings.aliases,
            settings.groups
        );
        let exact = ExactJson::read(&json).map_err(|error| corrupt(&error))?;
        Ok(Self { exact, place_of })
    }

    fn member(&self, name: &str) -> &Value {
        self.exact.value().get(name).unwrap_or(&Value::Null)
    }

    /// Gives the row its texts as they are here.
    fn put_into(&self, row: &mut UsageRow, place: usize) {
        let text = |index: usize| {
            let text = self.member("places").get(place)?.get(index)?.as_str();
            text.map(str::to_owned)
        };
        row.project = text(0).unwrap_or_default();
        row.harness = text(1).unwrap_or_default();
        row.source.machine_id = text(2);
        row.source.machine_label = text(3);
        row.source.source_path = Some(text(4));
    }
}

/// The name of a project that has none, as JSON.
fn name_of_directory(path: &str) -> Result<String, StoreFailure> {
    let path = ExactJson::read(path).map_err(|error| corrupt(&error))?;
    let path = path.stored(path.value().as_str().unwrap_or_default());
    Ok(stringify(&project_of(String::new(), &path).into()))
}

/// The members of an object as they are written. The rows are as `JSON.stringify` writes them, so nothing has to be parsed
/// to be written again or to be compared.
struct Parts<'a>(Vec<(String, &'a str)>);

impl<'a> Parts<'a> {
    fn of(json: &'a str) -> Result<Self, StoreFailure> {
        let parts = members(json).map(Self);
        parts.ok_or_else(|| StoreFailure::corrupt("The exported row is no object"))
    }

    fn get(&self, name: &str) -> Option<&'a str> {
        let mut members = self.0.iter();
        members.find_map(|(known, value)| (known == name).then_some(*value))
    }
}

/// The project that the Sessions of a source belong to.
struct Assigned {
    /// Its texts as the store would hold them.
    project: ProjectAssignment,
    /// As JSON: its name, the id of the project and the one of the source.
    texts: [String; 3],
}

impl Assigned {
    fn of(project: &ProjectAssignment, exact: &ExactJson) -> Self {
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

    /// The row of a Session of this project.
    fn row(&self, exported: &str) -> Result<FileRow, StoreFailure> {
        let row = Parts::of(exported)?;
        let [name, group_id, source_id] = &self.texts;
        let mut json = String::with_capacity(exported.len() + name.len() + group_id.len() + source_id.len() + 128);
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
        let source = Parts::of(row.get("source").unwrap_or("{}"))?;
        let has_id = !matches!(source.get("sourceSessionId"), None | Some("null" | r#""""#));
        Ok(FileRow {
            // Whoever has an id of its harness is never told by another.
            row_id: if has_id { String::new() } else { self.row_id(exported)? },
            json,
        })
    }

    fn row_id(&self, exported: &str) -> Result<String, StoreFailure> {
        let served = ServedRow {
            row: usage_of(exported)?,
            root_source_session_id: None,
            project: self.project.clone(),
        };
        Ok(served.present().row_id().to_owned())
    }
}

/// The row was judged when its file was read.
fn usage_of(json: &str) -> Result<UsageRow, StoreFailure> {
    UsageRow::from_stored(json).map_err(|error| corrupt(&error))
}

fn corrupt(error: &serde_json::Error) -> StoreFailure {
    StoreFailure::corrupt(error.to_string())
}
