//! A Session as the reports serve it: its stored row with the project and the campaign it belongs to, and what a list shows,
//! searches and sorts of it. The Rust counterpart of `packages/report-core/src/session-presentation.ts`.

use serde::Serialize;
use serde::ser::{SerializeMap, Serializer};
use serde_json::{Value, json};

use crate::instant::Instant;
use crate::json_output::{stringify, to_string};
use crate::model_identity::group_key;
use crate::text::is_blank;
use crate::usage_row::UsageRow;
use crate::usage_row::members::{SourceMembers, write_derived, write_facts};

const UNKNOWN_PROJECT: &str = "(unknown)";

#[derive(Clone, Debug, PartialEq)]
pub struct ServedRow {
    pub row: UsageRow,
    /// What [`root_session_ids`](crate::lineage::root_session_ids) says of the Session.
    pub root_source_session_id: Option<String>,
    pub project: ProjectAssignment,
}

/// The project that the configuration gives a Session.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ProjectAssignment {
    pub name: String,
    pub group_id: String,
    pub source_id: String,
    /// What the Session itself says.
    pub raw: String,
}

/// The columns that a list of Sessions is sorted by, in the order of `sessionSortFields`.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum SortField {
    Date,
    Session,
    Harness,
    Machine,
    Provider,
    Project,
    Model,
    TokIn,
    TokOut,
    Cache,
    TokCw,
    Fresh,
    Total,
    RtkSaved,
    Cost,
    Actual,
    Quota,
    Duration,
    Calls,
    Turns,
    Tools,
    Lines,
    Subagent,
    Partial,
    Ambiguous,
}

/// What a column sorts a row by. Texts are ordered as `localeCompare` does.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum SortValue<'a> {
    /// An unknown cost is below every other one.
    Number(f64),
    Text(&'a str),
}

impl SortField {
    pub const ALL: [Self; 25] = [
        Self::Date,
        Self::Session,
        Self::Harness,
        Self::Machine,
        Self::Provider,
        Self::Project,
        Self::Model,
        Self::TokIn,
        Self::TokOut,
        Self::Cache,
        Self::TokCw,
        Self::Fresh,
        Self::Total,
        Self::RtkSaved,
        Self::Cost,
        Self::Actual,
        Self::Quota,
        Self::Duration,
        Self::Calls,
        Self::Turns,
        Self::Tools,
        Self::Lines,
        Self::Subagent,
        Self::Partial,
        Self::Ambiguous,
    ];
    /// The ones whose values are texts.
    pub const TEXTS: [Self; 6] = [
        Self::Session,
        Self::Harness,
        Self::Machine,
        Self::Provider,
        Self::Project,
        Self::Model,
    ];

    /// Its name in a request and in the store.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Date => "date",
            Self::Session => "session",
            Self::Harness => "harness",
            Self::Machine => "machine",
            Self::Provider => "provider",
            Self::Project => "project",
            Self::Model => "model",
            Self::TokIn => "tokIn",
            Self::TokOut => "tokOut",
            Self::Cache => "cache",
            Self::TokCw => "tokCw",
            Self::Fresh => "fresh",
            Self::Total => "total",
            Self::RtkSaved => "rtkSaved",
            Self::Cost => "cost",
            Self::Actual => "actual",
            Self::Quota => "quota",
            Self::Duration => "duration",
            Self::Calls => "calls",
            Self::Turns => "turns",
            Self::Tools => "tools",
            Self::Lines => "lines",
            Self::Subagent => "subagent",
            Self::Partial => "partial",
            Self::Ambiguous => "ambiguous",
        }
    }

    pub fn parse(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|field| field.as_str() == name)
    }
}

impl ServedRow {
    /// The text of the row before it is presented, which the store calls `source_row_json`.
    pub fn to_json(&self) -> Result<String, serde_json::Error> {
        to_string(self)
    }

    pub fn present(&self) -> PresentedRow<'_> {
        let Self { row, project, .. } = self;
        let named = row.models.as_deref().filter(|models| !models.is_empty());
        let model_label = named.map_or_else(|| row.model.clone(), |models| models.join(" → "));
        let model_key = group_key(&row.model);
        let project_label = if project.name.is_empty() {
            UNKNOWN_PROJECT
        } else {
            &project.name
        };
        let provider_display = provider_display(&row.provider);
        let machine_label = row.source.machine_label.as_deref().unwrap_or_default();
        let searched = [
            &row.name,
            &project.name,
            &project.raw,
            project_label,
            &model_label,
            &row.provider,
            &provider_display,
            &row.harness,
            machine_label,
        ];
        PresentedRow {
            row_id: self.row_id(),
            search_text: searched.join(" ").to_lowercase(),
            sort_harness: row.harness.to_lowercase(),
            sort_machine: machine_label.to_lowercase(),
            sort_project: project_label.to_lowercase(),
            sort_provider: provider_display.to_lowercase(),
            sort_session: row.name.to_lowercase(),
            sort_model: model_key.to_lowercase(),
            project_label: project_label.to_owned(),
            model_label,
            model_key,
            provider_display,
            served: self,
        }
    }

    /// Names the row in links and in lists. It never changes for the same content.
    fn row_id(&self) -> String {
        let Self { row, project, .. } = self;
        let source = &row.source;
        let active_at = row.active_at().map(|at| at.to_string());
        let identity: Value = json!([
            source.machine_id.as_deref().unwrap_or_default(),
            source.source_session_id.as_deref().unwrap_or_default(),
            project.source_id,
            source.path().unwrap_or_default(),
            source.artifact().unwrap_or_default(),
            active_at.unwrap_or_default(),
            row.harness,
            row.provider,
            row.model,
            row.models.as_deref().unwrap_or_default(),
            project.name,
        ]);
        let identity = stringify(&identity);
        let before_the_name = identity.strip_suffix(']').unwrap_or(&identity);
        format!(
            "session-row-v1:{}",
            fnv1a64(&format!("{before_the_name},{}]", row.name_json()))
        )
    }

    fn write<M: SerializeMap>(&self, to: &mut M) -> Result<(), M::Error> {
        let Self { row, project, .. } = self;
        write_facts(to, row, &project.name)?;
        let source = SourceMembers {
            source: &row.source,
            resolved_root: Some(self.root_source_session_id.as_deref()),
        };
        to.serialize_entry("source", &source)?;
        if let Some(rtk) = &row.rtk {
            to.serialize_entry("rtkCommandCount", &rtk.command_count)?;
            to.serialize_entry("rtkInputTokens", &rtk.input_tokens)?;
            to.serialize_entry("rtkOutputTokens", &rtk.output_tokens)?;
            to.serialize_entry("rtkSavedTokens", &rtk.saved_tokens)?;
        }
        to.serialize_entry("projectGroupId", &project.group_id)?;
        to.serialize_entry("projectSourceId", &project.source_id)?;
        to.serialize_entry("rawProject", &project.raw)?;
        write_derived(to, row)
    }
}

impl Serialize for ServedRow {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut to = serializer.serialize_map(None)?;
        self.write(&mut to)?;
        to.end()
    }
}

/// A served row with what a list needs of it.
#[derive(Clone, Debug)]
pub struct PresentedRow<'a> {
    served: &'a ServedRow,
    row_id: String,
    model_key: String,
    model_label: String,
    project_label: String,
    provider_display: String,
    search_text: String,
    sort_harness: String,
    sort_machine: String,
    sort_model: String,
    sort_project: String,
    sort_provider: String,
    sort_session: String,
}

impl PresentedRow<'_> {
    pub const fn served(&self) -> &ServedRow {
        self.served
    }

    pub fn row_id(&self) -> &str {
        &self.row_id
    }

    /// When the Session was last active.
    pub fn active_at(&self) -> Option<Instant> {
        self.served.row.active_at()
    }

    pub fn model_key(&self) -> &str {
        &self.model_key
    }

    pub fn model_label(&self) -> &str {
        &self.model_label
    }

    pub fn project_key(&self) -> &str {
        &self.served.project.group_id
    }

    pub fn project_label(&self) -> &str {
        &self.project_label
    }

    pub fn provider_display(&self) -> &str {
        &self.provider_display
    }

    /// Everything that a search looks in, in lower case.
    pub fn search_text(&self) -> &str {
        &self.search_text
    }

    #[expect(clippy::cast_precision_loss, reason = "a stored counter is an exact double")]
    pub fn sort_value(&self, field: SortField) -> SortValue<'_> {
        let row = &self.served.row;
        let flag = |value: Option<bool>| f64::from(u8::from(value == Some(true)));
        let number = match field {
            SortField::Session => return SortValue::Text(&self.sort_session),
            SortField::Harness => return SortValue::Text(&self.sort_harness),
            SortField::Machine => return SortValue::Text(&self.sort_machine),
            SortField::Provider => return SortValue::Text(&self.sort_provider),
            SortField::Project => return SortValue::Text(&self.sort_project),
            SortField::Model => return SortValue::Text(&self.sort_model),
            SortField::Date => self.sort_date() as f64,
            SortField::TokIn => row.tok_in as f64,
            SortField::TokOut => row.tok_out as f64,
            SortField::Cache => row.tok_cr as f64,
            SortField::TokCw => row.tok_cw as f64,
            SortField::Fresh => row.fresh_tokens() as f64,
            SortField::Total => row.token_total() as f64,
            SortField::RtkSaved => row
                .rtk
                .filter(|rtk| rtk.input_tokens > 0)
                .map_or(0.0, |rtk| rtk.saved_tokens as f64 / rtk.input_tokens as f64 * 100.0),
            SortField::Cost if row.cost_known || row.cost_approx > 0.0 => row.cost_approx,
            SortField::Cost => f64::NEG_INFINITY,
            SortField::Actual => row.cost_actual.unwrap_or(f64::NEG_INFINITY),
            SortField::Quota => row.cost_quota.flatten().unwrap_or(0.0),
            SortField::Duration => row.duration_ms.unwrap_or(0.0),
            SortField::Calls => row.calls as f64,
            SortField::Turns => row.turns as f64,
            SortField::Tools => row.tools as f64,
            SortField::Lines => row.line_delta().unwrap_or(0) as f64,
            SortField::Subagent => flag(row.subagent),
            SortField::Partial => flag(row.partial),
            SortField::Ambiguous => flag(row.ambiguous),
        };
        SortValue::Number(number)
    }

    fn sort_date(&self) -> i64 {
        self.active_at().map_or(0, Instant::ms)
    }

    /// The text of the row in a report, which the store calls `row_json`.
    pub fn to_json(&self) -> Result<String, serde_json::Error> {
        to_string(self)
    }
}

impl Serialize for PresentedRow<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut to = serializer.serialize_map(None)?;
        self.served.write(&mut to)?;
        to.serialize_entry("activeTime", &self.active_at().map(Instant::ms))?;
        to.serialize_entry("modelLabel", &self.model_label)?;
        to.serialize_entry("modelKey", &self.model_key)?;
        to.serialize_entry("projectLabel", &self.project_label)?;
        to.serialize_entry("projectKey", self.project_key())?;
        to.serialize_entry("providerDisplay", &self.provider_display)?;
        to.serialize_entry("rowId", &self.row_id)?;
        to.serialize_entry("searchText", &self.search_text)?;
        to.serialize_entry("sortDate", &self.sort_date())?;
        to.serialize_entry("sortHarness", &self.sort_harness)?;
        to.serialize_entry("sortMachine", &self.sort_machine)?;
        to.serialize_entry("sortModel", &self.sort_model)?;
        to.serialize_entry("sortProject", &self.sort_project)?;
        to.serialize_entry("sortProvider", &self.sort_provider)?;
        to.serialize_entry("sortSession", &self.sort_session)?;
        to.end()
    }
}

/// The collector of OpenCode writes the provider it goes through with a mark.
fn provider_display(provider: &str) -> String {
    match provider.trim_end_matches(is_blank).strip_suffix("(OC)") {
        Some(name) => format!("{} · via OpenCode", name.trim_end_matches(is_blank)),
        None => provider.to_owned(),
    }
}

/// FNV-1a over whole characters where the usual one goes over bytes, as 16 hexadecimal digits. Links and cursors hold it,
/// so what it makes of a text never changes.
pub fn fnv1a64(text: &str) -> String {
    let hash = text.chars().fold(0xcbf2_9ce4_8422_2325_u64, |hash, character| {
        (hash ^ u64::from(u32::from(character))).wrapping_mul(0x0100_0000_01b3)
    });
    format!("{hash:016x}")
}
