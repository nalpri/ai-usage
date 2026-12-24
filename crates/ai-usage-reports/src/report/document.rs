//! The report as JSON for other programs: the list of its Sessions, or the payload with everything that is known of them.
//! The Rust counterpart of `serializeUsageRow` and `createUsageReportPayload` of `packages/report-core`.

use std::io::Write;

use ai_usage_domain::json_input::ExactJson;
use ai_usage_domain::json_output::{pretty, stringify, to_vec};
use ai_usage_store::StoreFailure;
use serde_json::{Map, Value, json};

use super::analytics::Calculation;
use super::groups::project_groups;
use super::{Report, ReportError, ReportRow, generated_at};

/// The members that follow from others, or from the configuration of the projects.
pub(crate) const DERIVED: [&str; 8] = [
    "activeDate",
    "freshTokens",
    "lineDelta",
    "projectGroupId",
    "projectSourceId",
    "rawProject",
    "sessionLabel",
    "tokenTotal",
];
/// The ones of them that a row ends with, whether it was published or comes from a file.
const OF_A_PUBLISHED_PROJECT: [&str; 3] = ["rawProject", "projectGroupId", "projectSourceId"];
const OF_A_PROJECT_OF_FILES: [&str; 3] = ["projectGroupId", "projectSourceId", "rawProject"];

/// The members that a payload no longer has. Older revisions still do.
const RETIRED_DATASET: &str = "cursorCommitAttribution";
const RETIRED_FACET: (&str, &str) = ("cursor", "commitAttribution");

impl Report<'_> {
    /// Writes all the Sessions as `JSON.stringify(rows, null, 2)`, whatever a table is limited to.
    pub fn write_json(&mut self, out: &mut impl Write) -> Result<(), ReportError> {
        if self.is_empty() {
            return Ok(out.write_all(b"[]")?);
        }
        let mut separator = "[\n  ";
        self.visit(usize::MAX, |row| {
            let (json, members) = row.members(row.entry.root.as_deref())?;
            // No text holds an end of line in JSON.
            let lines = json.spelled(&pretty(&members)).replace('\n', "\n  ");
            out.write_all(separator.as_bytes())?;
            out.write_all(lines.as_bytes())?;
            separator = ",\n  ";
            Ok(())
        })?;
        Ok(out.write_all(b"\n]")?)
    }

    /// Writes the payload as `JSON.stringify(payload)`. `since` is what was asked for.
    pub fn write_payload(&mut self, out: &mut impl Write) -> Result<(), ReportError> {
        let time_zone = stringify(self.support.value().get("timeZone").unwrap_or(&Value::Null));
        let generated_at = generated_at(&self.support)?;
        let filters = json!({
            "since": self.query.since,
            "project": self.query.project,
            "limit": self.query.limit,
            "minTokens": self.query.min_tokens,
            "sort": self.query.sort.as_str(),
        });
        // Before anything is written, since it reads the store as well.
        let groups = project_groups(self)?;
        write!(
            out,
            r#"{{"generatedAt":{},"filters":{},"rows":["#,
            stringify(&generated_at.to_string().into()),
            stringify(&filters)
        )?;
        let mut calculation = Calculation::at(generated_at);
        self.write_rows(usize::MAX, out, |row| Ok(calculation.add(&row.usage()?)?))?;
        out.write_all(br#"],"tableRows":["#)?;
        let shown = self.shown();
        self.write_rows(shown, out, |_| Ok(()))?;
        let analytics = to_vec(&calculation.finish()).map_err(|error| StoreFailure::corrupt(error.to_string()))?;
        write!(
            out,
            r#"],"timeZone":{},"omittedRows":{},"analytics":"#,
            time_zone,
            self.len() - shown
        )?;
        out.write_all(&analytics)?;
        for (name, value) in self.other_members(groups) {
            write!(out, r#","{name}":{}"#, self.support.spelled(&stringify(&value)))?;
        }
        Ok(out.write_all(b"}")?)
    }

    fn write_rows(
        &mut self,
        count: usize,
        out: &mut impl Write,
        mut also: impl FnMut(&ReportRow<'_>) -> Result<(), ReportError>,
    ) -> Result<(), ReportError> {
        let mut separator = "";
        self.visit(count, |row| {
            let (json, mut members) = row.members(row.entry.root_of_harness.as_deref())?;
            for name in ["activeDate", "sessionLabel", "tokenTotal", "freshTokens", "lineDelta"] {
                // Older versions added signs to the label, which is the name.
                let source = if name == "sessionLabel" { "name" } else { name };
                if let Some(value) = json.value().get(source) {
                    members.insert(name.to_owned(), value.clone());
                }
            }
            out.write_all(separator.as_bytes())?;
            out.write_all(json.spelled(&stringify(&Value::Object(members))).as_bytes())?;
            separator = ",";
            also(row)
        })
    }

    /// The members that a payload only has when there is something to say.
    fn other_members(&self, groups: Option<Vec<Value>>) -> Vec<(&'static str, Value)> {
        let support = self.support.value();
        let warnings = (!self.warnings.is_empty()).then(|| Value::Array(self.warnings.clone()));
        let members = [
            ("projectGroups", groups.map(Value::Array)),
            ("projectGroupConfigs", support.get("projectGroupConfigs").cloned()),
            ("warnings", warnings),
            ("datasets", datasets_in(support)),
            ("facets", facets_in(support)),
        ];
        let known = members.into_iter().filter_map(|(name, value)| Some((name, value?)));
        known.collect()
    }
}

/// The datasets that were published, without the retired one. `None` when nothing is left.
pub(crate) fn datasets_in(support: &Value) -> Option<Value> {
    let mut datasets = support.get("datasets")?.clone();
    let members = datasets.as_object_mut()?;
    members.shift_remove(RETIRED_DATASET);
    (!members.is_empty()).then_some(datasets)
}

/// The same for the facets.
pub(crate) fn facets_in(support: &Value) -> Option<Value> {
    let mut facets = support.get("facets")?.clone();
    let (holder, retired) = RETIRED_FACET;
    let members = facets.as_object_mut()?;
    if let Some(facet) = members.get_mut(holder).and_then(Value::as_object_mut)
        && facet.shift_remove(retired).is_some()
        && facet.is_empty()
    {
        members.shift_remove(holder);
    }
    (!members.is_empty()).then_some(facets)
}

impl ReportRow<'_> {
    /// The members of the row without the derived ones, and the text that they were read from.
    fn members(&self, root: Option<&str>) -> Result<(ExactJson, Map<String, Value>), StoreFailure> {
        let invalid = || StoreFailure::corrupt("Served report revision contains an invalid serialized row");
        let json = ExactJson::read(self.json).map_err(|_| invalid())?;
        let row = json.value().as_object().ok_or_else(invalid)?;
        let own = row.iter().filter(|(name, _)| !DERIVED.contains(&name.as_str()));
        let mut members: Map<String, Value> = own.map(|(name, value)| (name.clone(), value.clone())).collect();
        if let Some(source) = members.get_mut("source").and_then(Value::as_object_mut) {
            source.insert("rootSourceSessionId".to_owned(), root_value(&json, source, root));
        }
        let of_the_project = if self.is_published {
            OF_A_PUBLISHED_PROJECT
        } else {
            OF_A_PROJECT_OF_FILES
        };
        for name in of_the_project {
            if let Some(value) = row.get(name) {
                members.insert(name.to_owned(), value.clone());
            }
        }
        Ok((json, members))
    }
}

/// The root as a value of this row, which spells its own id as it was stored.
fn root_value(json: &ExactJson, source: &Map<String, Value>, root: Option<&str>) -> Value {
    let Some(root) = root else {
        return Value::Null;
    };
    let own = source.get("sourceSessionId");
    let is_own = own.and_then(Value::as_str).is_some_and(|own| json.stored(own) == root);
    match own {
        Some(own) if is_own => own.clone(),
        _ => json.adopted(root.into()),
    }
}
