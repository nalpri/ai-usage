//! A change of the home file. Each one touches its own section, and everything beside it stays as it is, with the members
//! this version does not know.

use serde_json::{Map, Value, json};

use crate::catalogue::SourceId;
use crate::config::Config;
use crate::error::ConfigError;
use crate::vocabulary::trimmed;

const CAMPAIGN_LABELS: &str = "campaignLabelOverrides";
const SOURCE_POLICIES: &str = "sourcePolicies";

/// Why the home file was not changed.
#[derive(Debug, thiserror::Error)]
pub enum UpdateError<Refusal> {
    /// What the caller said once it saw the file as it is now. Nothing was written.
    #[error("the update of the configuration was refused")]
    Refused(Refusal),
    #[error(transparent)]
    Config(#[from] ConfigError),
}

/// A section that is only replaced as a whole.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Section {
    Delegation,
    ProjectAliases,
    ProjectGroups,
    Routing,
    /// Goes through [`crate::sections::skills::parse`] first, which leaves out what this version does not know.
    Skills,
}

impl Section {
    const fn name(self) -> &'static str {
        match self {
            Self::Delegation => "delegation",
            Self::ProjectAliases => "projectAliases",
            Self::ProjectGroups => "projectGroups",
            Self::Routing => "routing",
            Self::Skills => "skills",
        }
    }
}

/// The home file while every other writer waits. What is put in it is checked before it is written.
#[derive(Debug)]
pub struct HomeDraft {
    current: Config,
    document: Map<String, Value>,
}

impl HomeDraft {
    pub(crate) fn new(current: Config) -> Self {
        let document = current.document().clone();
        Self { current, document }
    }

    pub(crate) fn into_document(self) -> Map<String, Value> {
        self.document
    }

    /// What the file says before this change.
    pub fn current(&self) -> &Config {
        &self.current
    }

    pub fn replace(&mut self, section: Section, value: Value) {
        self.document.insert(section.name().to_owned(), value);
    }

    /// Names a campaign, or takes its name back with `None`. A name keeps its place in the list.
    pub fn set_campaign_label(&mut self, campaign_key: &str, label: Option<&str>) {
        let mut entries = match self.document.get_mut(CAMPAIGN_LABELS).map(Value::take) {
            Some(Value::Array(entries)) => entries,
            _ => Vec::new(),
        };
        let is_of_campaign = |entry: &Value| entry.get("campaignKey").and_then(Value::as_str) == Some(campaign_key);
        match label {
            None => entries.retain(|entry| !is_of_campaign(entry)),
            Some(label) => {
                let named = json!({ "campaignKey": campaign_key, "label": trimmed(label) });
                match entries.iter_mut().find(|entry| is_of_campaign(entry)) {
                    Some(entry) => *entry = named,
                    None => entries.push(named),
                }
            }
        }
        if entries.is_empty() {
            self.document.shift_remove(CAMPAIGN_LABELS);
        } else {
            self.document.insert(CAMPAIGN_LABELS.to_owned(), Value::Array(entries));
        }
    }

    /// Pauses or resumes a source. Only what differs from the default of the source is written.
    pub fn set_source_enabled(&mut self, source: SourceId, is_enabled: bool) {
        let mut policies = match self.document.get_mut(SOURCE_POLICIES).map(Value::take) {
            Some(Value::Object(policies)) => policies,
            _ => Map::new(),
        };
        if is_enabled == source.definition().is_enabled_by_default {
            policies.shift_remove(source.as_str());
        } else {
            policies.insert(source.as_str().to_owned(), json!({ "enabled": is_enabled }));
        }
        if policies.is_empty() {
            self.document.shift_remove(SOURCE_POLICIES);
        } else {
            self.document
                .insert(SOURCE_POLICIES.to_owned(), Value::Object(policies));
        }
    }
}
