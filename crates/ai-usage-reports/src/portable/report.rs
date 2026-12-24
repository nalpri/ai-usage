//! The report of the Sessions that machines exported, as if this one had read them. The Rust counterpart of
//! `assembleMergedUsageReport` of `packages/report-data/src/portable-report.ts`.

use std::borrow::Cow;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input::ExactJson;
use ai_usage_domain::json_output::stringify;
use ai_usage_domain::time_zone::ReportTimeZone;
use ai_usage_domain::usage_row::UsageRow;
use ai_usage_store::StoreFailure;
use ai_usage_store::projects::{Projects, Sources};
use ai_usage_store::text_order::TextOrder;
use indexmap::IndexSet;
use serde_json::Value;

use super::projects::{Repositories, project_of};
use super::rows::{Assigned, FileRows, Parts};
use super::settings::{ProjectSettings, aliases_of, groups_of};
use super::{Kept, MergeWarning, Merged};
use crate::report::{FileReport, Report, ReportError, ReportQuery, WrittenWarning};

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
        let beside = format!(
            r#"{{"generatedAt":{},"timeZone":{},"projectGroups":{},"projectGroupConfigs":{}}}"#,
            stringify(&generated_at.to_string().into()),
            stringify(&zone.name().into()),
            json(&groups),
            settings.groups,
        );
        let warnings = self.warnings.into_iter().map(MergeWarning::written);
        let warnings: Result<Vec<_>, _> = warnings.collect();
        let mut warnings = warnings.map_err(|error| corrupt(&error))?;
        let of_the_projects = projects.warnings.iter();
        warnings.extend(of_the_projects.map(|warning| WrittenWarning::of(&texts.exact, warning)));
        let assigned = projects.assignments.iter();
        let assigned = assigned.map(|project| Assigned::of(project, &texts.exact)).collect();
        let files = FileReport {
            rows: FileRows::new(self.rows.into_values().map(|row| row.json), source_of, assigned),
            support: beside,
            warnings,
            datasets: self.datasets.json(),
        };
        Ok(Report::of_files(query, files, order)?)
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
        // The files leave a mark for the names that were cut, so this is about the settings.
        let exact = ExactJson::read(&json)
            .map_err(|_| StoreFailure::corrupt("The project settings cannot be read beside these files"))?;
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

/// The row was judged when its file was read.
fn usage_of(json: &str) -> Result<UsageRow, StoreFailure> {
    UsageRow::from_stored(json).map_err(|error| corrupt(&error))
}

fn corrupt(error: &serde_json::Error) -> StoreFailure {
    StoreFailure::corrupt(error.to_string())
}
