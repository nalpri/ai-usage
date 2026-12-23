//! The file of the installation. It is data where the TypeScript application ran a module, and it has an editor schema,
//! `ai-usage.config.schema.json` of this crate. What it does not know is refused with its place: nothing reads it, and
//! a misspelt setting would otherwise pass for one that is in force.

use std::path::Path;

use serde_json::{Map, Value};

use super::{invalid, parse_config, parse_document};
use crate::config::Config;
use crate::error::ConfigFault;
use crate::field::InvalidField;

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
    /// A list, or an object whose members have any name.
    Each(&'static Known),
}

const INSTALLATION: Known = Known::Members(&[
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
                Known::Each(&Known::Members(&[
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
                Known::Each(&Known::Members(&[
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
]);
const THRESHOLD: Known = Known::Members(&[("high", Known::Anything), ("warn", Known::Anything)]);

pub(super) fn parse(text: &str, path: &Path) -> Result<Config, ConfigFault> {
    let mut document = parse_document(text, path)?;
    if let Some(section) = HOME_ONLY.into_iter().find(|name| document.contains_key(*name)) {
        return Err(ConfigFault::HomeOnly(section));
    }
    if document.shift_remove(SCHEMA).is_some_and(|schema| !schema.is_string()) {
        return Err(invalid(path, InvalidField(SCHEMA.to_owned())));
    }
    let config = parse_config(document, path)?;
    match unknown_member(&INSTALLATION, config.document()) {
        Some(place) => Err(ConfigFault::UnknownField(place)),
        None => Ok(config),
    }
}

/// The place of the first member that is not known. Values were judged before, so another type is not met here.
fn unknown_member(known: &Known, members: &Map<String, Value>) -> Option<String> {
    let Known::Members(names) = known else {
        return None;
    };
    members
        .iter()
        .find_map(|(name, value)| match names.iter().find(|(known, _)| known == name) {
            Some((_, known)) => unknown_below(known, value).map(|rest| format!("{name}{rest}")),
            None => Some(name.clone()),
        })
}

fn unknown_below(known: &Known, value: &Value) -> Option<String> {
    match (known, value) {
        (Known::Members(_), Value::Object(members)) => unknown_member(known, members).map(|rest| format!(".{rest}")),
        (Known::Each(known), Value::Object(entries)) => entries
            .iter()
            .find_map(|(name, entry)| unknown_below(known, entry).map(|rest| format!(".{name}{rest}"))),
        (Known::Each(known), Value::Array(entries)) => entries
            .iter()
            .enumerate()
            .find_map(|(index, entry)| unknown_below(known, entry).map(|rest| format!("[{index}]{rest}"))),
        (Known::Anything | Known::Members(_) | Known::Each(_), _) => None,
    }
}
