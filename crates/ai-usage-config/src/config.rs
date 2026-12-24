//! A configuration that was checked: the settings with their types, beside the document they were read from.
//!
//! The document is what counts for the fingerprint of a report and for what is written back, so it keeps the members
//! this version does not know. Nothing here changes one without the other.

use serde_json::{Map, Value};

use crate::field::{InvalidField, Members, Parsed, read};
use crate::sections::campaign_labels::{self, CampaignLabel};
use crate::sections::cursor::{self, CursorSettings};
use crate::sections::github::{self, GithubSettings};
use crate::sections::jira::{self, JiraSettings};
use crate::sections::project_aliases::{self, ProjectAlias};
use crate::sections::project_groups::{self, ProjectGroup};
use crate::sections::routing::{self, RoutingSettings};
use crate::sections::source_policies::{self, SourcePolicies};
use crate::sections::{delegation, skills};

/// A section that is absent is `None`, which is not always the same as an empty one.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Config {
    pub campaign_labels: Vec<CampaignLabel>,
    pub cursor: Option<CursorSettings>,
    /// The section as it was written. Its shape was checked and its entries were not.
    pub delegation: Option<Value>,
    pub github: Option<GithubSettings>,
    pub jira: Option<JiraSettings>,
    pub project_aliases: Vec<ProjectAlias>,
    pub project_groups: Vec<ProjectGroup>,
    pub routing: Option<RoutingSettings>,
    /// The settings of Skills, without the members this version does not know.
    pub skills: Option<Map<String, Value>>,
    pub source_policies: SourcePolicies,
    document: Map<String, Value>,
}

impl Config {
    pub(crate) fn parse(document: Map<String, Value>) -> Parsed<Self> {
        let members = Members::of_document(&document);
        let raw = |name: &str| document.get(name);
        Ok(Self {
            campaign_labels: read(members.optional("campaignLabelOverrides"), campaign_labels::parse)?
                .unwrap_or_default(),
            project_aliases: read(members.optional("projectAliases"), project_aliases::parse)?.unwrap_or_default(),
            project_groups: read(members.optional("projectGroups"), project_groups::parse)?.unwrap_or_default(),
            cursor: read(members.optional("cursor"), cursor::parse)?,
            skills: raw("skills")
                .map(skills::parse)
                .transpose()
                .map_err(|refused| InvalidField(refused.place_below("skills")))?,
            source_policies: read(members.optional("sourcePolicies"), source_policies::parse)?.unwrap_or_default(),
            routing: read(members.optional("routing"), routing::parse)?,
            delegation: members
                .optional("delegation")
                .zip(raw("delegation"))
                .map(|(field, value)| delegation::parse(&field, value))
                .transpose()?,
            github: read(members.optional("github"), github::parse)?,
            jira: read(members.optional("jira"), jira::parse)?,
            document,
        })
    }

    /// Everything the configuration says, with the members this version does not know. `ai_usage_domain::json_output` writes
    /// it as JavaScript does, also where a number was out of range.
    pub fn document(&self) -> &Map<String, Value> {
        &self.document
    }

    /// What the home and the installation say together. The installation has the last word, member by member in `cursor`,
    /// `skills`, `skills.targets` and `skills.connectors`, and section by section elsewhere.
    pub(crate) fn merge(home: Self, installation: Self) -> Parsed<Self> {
        let skills = match (home.skills, installation.skills) {
            (Some(home), Some(installation)) => Some(skills::merge(home, installation)),
            (home, installation) => home.or(installation),
        };
        let mut document = home.document;
        for (name, value) in installation.document {
            match (document.get_mut(&name), value) {
                (Some(Value::Object(members)), Value::Object(added)) if name == "cursor" => members.extend(added),
                (_, value) => {
                    document.insert(name, value);
                }
            }
        }
        if let Some(skills) = skills {
            document.insert("skills".to_owned(), Value::Object(skills));
        }
        Self::parse(document)
    }
}
