//! A change of the home file. Each one touches its own section, and everything beside it stays as it is, with the members
//! this version does not know.

use ai_usage_domain::json_input::ExactJson;
use serde_json::{Map, Value, json};

use crate::catalogue::SourceId;
use crate::config::Config;
use crate::error::ConfigError;
use crate::files::{NAMES_DECIDE, members_of, text_of};
use crate::sections::campaign_labels::{InvalidCampaignKey, check_key};
use crate::sections::skills;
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

/// A section that can be replaced as a whole.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Section {
    Delegation,
    ProjectAliases,
    ProjectGroups,
    Routing,
    /// Is written without what this version does not know.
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
    /// The file as it was, whose cut texts are told apart in `document`.
    exact: ExactJson,
    document: Map<String, Value>,
}

impl HomeDraft {
    pub(crate) fn new(current: Config, exact: ExactJson) -> Self {
        let document = members_of(&exact);
        Self {
            current,
            exact,
            document,
        }
    }

    pub(crate) fn into_text(self) -> String {
        self.exact.spelled(&text_of(&self.document)).into_owned()
    }

    /// What the file says before this change. A page can send the names in `delegation` and `routing` back.
    /// The original file tells which private characters stand for halves in those names.
    pub fn current(&self) -> &Config {
        &self.current
    }

    pub fn replace(&mut self, section: Section, value: Value) {
        let value = match section {
            // What is refused here is refused with its place when the whole file is checked.
            Section::Skills => skills::parse(&value).map_or(value, Value::Object),
            Section::Delegation | Section::ProjectAliases | Section::ProjectGroups | Section::Routing => value,
        };
        let value = if NAMES_DECIDE.contains(&section.name()) {
            self.exact.adopted_from_apart(value, &NAMES_DECIDE)
        } else {
            self.exact.adopted(value)
        };
        self.document.insert(section.name().to_owned(), value);
    }

    /// Restore the names in each list the page sent. Keep any other list from the file.
    pub fn set_routing(&mut self, executors: Option<Vec<Value>>, review_targets: Option<Vec<Value>>) {
        if executors.is_none() && review_targets.is_none() {
            return;
        }
        let Value::Object(routing) = self
            .document
            .entry(Section::Routing.name())
            .or_insert_with(|| json!({ "executors": [] }))
        else {
            // A whole section replaced earlier in this draft will fail the file check.
            return;
        };
        for (name, entries) in [("executors", executors), ("reviewTargets", review_targets)] {
            if let Some(entries) = entries {
                let value = self.exact.adopted_from_apart(Value::Array(entries), &NAMES_DECIDE);
                routing.insert(name.to_owned(), value);
            }
        }
    }

    /// Names a campaign, or takes its name back with `None`. A name keeps its place in the list. Each entry of the list is
    /// written with its key first, whatever order somebody gave it by hand.
    pub fn set_campaign_label(&mut self, campaign_key: &str, label: Option<&str>) -> Result<(), InvalidCampaignKey> {
        check_key(campaign_key)?;
        let named = |entry: &Value| json!({ "campaignKey": entry["campaignKey"], "label": entry["label"] });
        let mut entries: Vec<Value> = match self.document.get(CAMPAIGN_LABELS) {
            Some(Value::Array(entries)) => entries.iter().map(named).collect(),
            _ => Vec::new(),
        };
        let exact = &self.exact;
        let is_of_campaign = |entry: &Value| {
            let key = entry.get("campaignKey").and_then(Value::as_str);
            key.is_some_and(|key| exact.stored(key) == campaign_key)
        };
        match label {
            None => entries.retain(|entry| !is_of_campaign(entry)),
            Some(label) => {
                let label = exact.adopted(Value::from(trimmed(label)));
                match entries.iter_mut().find(|entry| is_of_campaign(entry)) {
                    // The key stays as it was written.
                    Some(entry) => *entry = json!({ "campaignKey": entry["campaignKey"], "label": label }),
                    None => {
                        let campaign_key = exact.adopted(Value::from(campaign_key));
                        entries.push(json!({ "campaignKey": campaign_key, "label": label }));
                    }
                }
            }
        }
        if entries.is_empty() {
            self.document.shift_remove(CAMPAIGN_LABELS);
        } else {
            self.document.insert(CAMPAIGN_LABELS.to_owned(), Value::Array(entries));
        }
        Ok(())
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
