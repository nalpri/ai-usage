//! The file of the installation. It is data where the TypeScript application ran a module, and it has an editor schema,
//! `ai-usage.config.schema.json` of this crate. What it does not know is refused with its place: nothing reads it, and
//! a misspelt setting would otherwise pass for one that is in force.

use std::path::Path;

use ai_usage_domain::json_input::is_out_of_range;
use serde_json::{Map, Value};

use super::{invalid, parse_config, parse_document};
use crate::config::Config;
use crate::error::ConfigFault;
use crate::field::{InvalidField, below, shown};

/// What says how a project, an account or a machine is used belongs to the operator, never to an installation.
const HOME_ONLY: [&str; 6] = [
    "campaignLabelOverrides",
    "delegation",
    "github",
    "jira",
    "routing",
    "sourcePolicies",
];
/// Names the schema for an editor and configures nothing.
const SCHEMA: &str = "$schema";

/// What may be written at a place.
enum Known {
    Anything,
    /// An object with these members.
    Members(&'static [(&'static str, Known)]),
    /// A list.
    Each(&'static Known),
    /// An object whose members have any name.
    Named(&'static Known),
}

const INSTALLATION: &[(&str, Known)] = &[
    (
        "cursor",
        Known::Members(&[
            ("clusterGapMs", Known::Anything),
            ("maxSessionSpanMs", Known::Anything),
            ("reconcileWindowMs", Known::Anything),
            ("usageExportDir", Known::Anything),
            ("usageExportPaths", Known::Anything),
            ("user", Known::Anything),
        ]),
    ),
    (
        "projectAliases",
        Known::Each(&Known::Members(&[
            ("match", Known::Anything),
            ("name", Known::Anything),
        ])),
    ),
    (
        "projectGroups",
        Known::Each(&Known::Members(&[
            ("id", Known::Anything),
            ("name", Known::Anything),
            (
                "sources",
                Known::Each(&Known::Members(&[
                    ("gitRemote", Known::Anything),
                    ("machineId", Known::Anything),
                    ("project", Known::Anything),
                    ("sourcePath", Known::Anything),
                ])),
            ),
        ])),
    ),
    (
        "skills",
        Known::Members(&[
            (
                "connectors",
                Known::Named(&Known::Members(&[
                    ("consumesTargets", Known::Anything),
                    ("enabled", Known::Anything),
                ])),
            ),
            ("ignoredTargetFindings", Known::Anything),
            ("projectPaths", Known::Anything),
            ("projectsRootPath", Known::Anything),
            ("sourceRepoPath", Known::Anything),
            (
                "targets",
                Known::Named(&Known::Members(&[
                    ("enabled", Known::Anything),
                    ("kind", Known::Anything),
                    ("path", Known::Anything),
                    ("scope", Known::Anything),
                ])),
            ),
            (
                "tokenThresholds",
                Known::Members(&[
                    ("referenceFile", THRESHOLD),
                    ("skillMd", THRESHOLD),
                    ("totalSkill", THRESHOLD),
                ]),
            ),
        ]),
    ),
];
const THRESHOLD: Known = Known::Members(&[("high", Known::Anything), ("warn", Known::Anything)]);

pub(super) fn parse(text: &str, path: &Path) -> Result<Config, ConfigFault> {
    let mut document = parse_document(text, path)?;
    if let Some(section) = HOME_ONLY.into_iter().find(|name| document.contains_key(*name)) {
        return Err(ConfigFault::HomeOnly(section));
    }
    if document.shift_remove(SCHEMA).is_some_and(|schema| !schema.is_string()) {
        return Err(invalid(path, InvalidField(SCHEMA.to_owned())));
    }
    // First, because a misspelt member often leaves its object without a required one.
    if let Some(place) = unknown_members(INSTALLATION, &document, "") {
        return Err(ConfigFault::UnknownField(place));
    }
    parse_config(document, path)
}

/// The place of the first member that is not known. A value of another type than the one described is left to the parser.
fn unknown_members(known: &[(&str, Known)], members: &Map<String, Value>, path: &str) -> Option<String> {
    members.iter().enumerate().find_map(|(position, (name, value))| {
        match known.iter().find(|(known, _)| known == name) {
            Some((_, known)) => unknown_below(known, value, &below(path, name)),
            None => Some(shown(path, name, position)),
        }
    })
}

fn unknown_below(known: &Known, value: &Value, path: &str) -> Option<String> {
    if is_out_of_range(value) {
        return None;
    }
    match (known, value) {
        (Known::Members(known), Value::Object(members)) => unknown_members(known, members, path),
        (Known::Named(known), Value::Object(entries)) => entries
            .iter()
            .enumerate()
            .find_map(|(position, (name, entry))| unknown_below(known, entry, &shown(path, name, position))),
        (Known::Each(known), Value::Array(entries)) => entries
            .iter()
            .enumerate()
            .find_map(|(index, entry)| unknown_below(known, entry, &format!("{path}[{index}]"))),
        (Known::Anything | Known::Members(_) | Known::Each(_) | Known::Named(_), _) => None,
    }
}
