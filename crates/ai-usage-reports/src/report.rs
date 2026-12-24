//! The report that a person asks for on the command line: the Sessions of a harness, a project or a period, in one order,
//! and what is calculated of them. The Rust counterpart of `createServedUsageReport` of `apps/cli` and of the parts of
//! `packages/report-core/src/report-data.ts` that it uses.
//!
//! A report may hold 50,000 Sessions. Only what orders them and tells their campaigns is kept of each. The rows are read
//! again, one at a time, by whoever writes them.

pub mod analytics;
pub mod csv;
pub mod document;
pub mod gaps;
mod groups;
mod ids;
mod number;

use std::borrow::Cow;
use std::cmp::Ordering;
use std::io;
use std::sync::Arc;

use ai_usage_domain::campaigns::{CampaignFact, OrphanReview};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input::{ExactJson, from_str};
use ai_usage_domain::json_output::stringify;
use ai_usage_domain::lineage::{LineageFact, root_session_ids};
use ai_usage_domain::provenance::InvalidPrice;
use ai_usage_domain::usage_row::{RtkSavings, UsageRow};
use ai_usage_store::StoreFailure;
use ai_usage_store::report_support::whole_support;
use ai_usage_store::served::ServedRevision;
use ai_usage_store::source_row::{SourceRow, SourceRows, visit_source_rows};
use ai_usage_store::text_order::TextOrder;
use serde::Deserialize;
use serde_json::Value;

use crate::portable::rows::{FileRow, FileRows};
use crate::support::stored::StoredSupport;
use analytics::{Analytics, Calculation};
use gaps::Gaps;
use ids::Ids;
pub use number::fixed;

const CURSOR: &str = "cursor";
/// The beginning of a row that says nothing of where it was read, for a [`UsageRow`], which always says something.
const OF_NO_SOURCE: &str = r#"{"source":{"harnessKey":""},"#;
/// The harnesses that a warning can be about.
const HARNESSES: [&str; 4] = ["claude", "codex", "opencode", CURSOR];

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ReportSort {
    /// The Session that was active last comes first.
    Date,
    Tokens,
    Cost,
}

impl ReportSort {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Date => "date",
            Self::Tokens => "tokens",
            Self::Cost => "cost",
        }
    }
}

/// The harnesses whose Sessions a person asks for.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Selection {
    /// The key of the only one, such as `codex`.
    pub harness: Option<&'static str>,
    pub has_cursor: bool,
}

/// Which Sessions a person asks for, and in which order.
#[derive(Clone, Debug, PartialEq)]
pub struct ReportQuery {
    pub selection: Selection,
    pub since: Option<Instant>,
    /// A part of the name of the project, in lower case.
    pub project: Option<String>,
    /// How many Sessions a table shows. Everything else is of all of them.
    pub limit: Option<f64>,
    /// A Session with fewer tokens is left out, unless nobody counted them.
    pub min_tokens: f64,
    pub sort: ReportSort,
}

/// Why a report was not made whole.
#[derive(Debug, thiserror::Error)]
pub enum ReportError {
    #[error(transparent)]
    Campaign(#[from] OrphanReview),
    #[error(transparent)]
    Price(#[from] InvalidPrice),
    #[error(transparent)]
    Store(#[from] StoreFailure),
    /// Nobody takes the document any more, or it cannot be written.
    #[error(transparent)]
    Write(#[from] io::Error),
}

/// The Sessions that were asked for.
pub struct Report<'a> {
    query: ReportQuery,
    rows: Vec<Entry>,
    origin: Origin<'a>,
    /// What there is beside the Sessions, with its texts as they were published.
    support: ExactJson,
    warnings: Vec<WrittenWarning>,
}

/// Where the Sessions are read again.
enum Origin<'a> {
    Published {
        rows: SourceRows<'a>,
        /// The Sessions of the harness that are in a project group, whatever else was asked for.
        grouped: Vec<Membership>,
    },
    /// The support says what their project groups come to.
    Files {
        rows: FileRows,
        /// The object with what the files say beside their Sessions, as `JSON.stringify` writes it.
        datasets: Option<String>,
    },
}

/// A report of Sessions that are in no store.
pub(crate) struct FileReport {
    pub(crate) rows: FileRows,
    /// JSON of what a revision has beside its rows, except for what is here and for what is calculated again.
    pub(crate) support: String,
    pub(crate) warnings: Vec<WrittenWarning>,
    pub(crate) datasets: Option<String>,
}

/// What a source or the publication said against a report.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Warning {
    /// Empty when it is about none.
    pub harness: String,
    pub message: String,
}

impl Warning {
    /// Of one that was judged, and is a part of this JSON.
    pub(crate) fn of(json: &ExactJson, warning: &Value) -> Self {
        let text = |name: &str| {
            let text = warning.get(name).and_then(Value::as_str).unwrap_or_default();
            json.stored(text).into_owned()
        };
        Self {
            harness: text("harness"),
            message: text("message"),
        }
    }
}

/// A warning, and how a payload spells it.
#[derive(Debug)]
pub(crate) struct WrittenWarning {
    pub(crate) said: Warning,
    /// As `JSON.stringify` writes it.
    pub(crate) json: String,
}

impl WrittenWarning {
    /// Of one that was judged, and is a part of this JSON.
    pub(crate) fn of(json: &ExactJson, warning: &Value) -> Self {
        Self {
            said: Warning::of(json, warning),
            json: json.spelled(&stringify(warning)).into_owned(),
        }
    }

    /// Of one that was judged.
    pub(crate) fn read(json: &str) -> Result<Self, serde_json::Error> {
        let json = ExactJson::read(json)?;
        Ok(Self::of(&json, json.value()))
    }
}

/// What is kept of a row.
struct Entry {
    ordinal: i64,
    /// The root of its campaign among all the Sessions of the harness.
    root_of_harness: Option<Arc<str>>,
    /// Its root among the Sessions of this report.
    root: Option<Arc<str>>,
    identity: Identity,
}

/// What names a Session among the others.
struct Identity {
    row_id: String,
    /// `None` for a row that says nothing of where it was read.
    machine_id: Option<String>,
    /// The key of the harness, or its name in such a row.
    harness: String,
    session_id: Option<String>,
    /// Whether it is an automated review.
    is_classifier: bool,
}

/// The place of a Session in the project groups of the publication.
struct Membership {
    ordinal: i64,
    group: String,
    source: Option<String>,
}

/// What the order and the campaigns are made from.
struct Candidate {
    ordinal: i64,
    active_at: Option<Instant>,
    tokens: f64,
    cost: f64,
    is_kept: bool,
    /// The name of its root among all the Sessions, once that is known.
    first_root: Option<String>,
    identity: Identity,
    /// With the short names of [`Ids`].
    lineage: LineageFact,
}

/// One Session of a report.
pub struct ReportRow<'a> {
    text: RowText<'a>,
    entry: &'a Entry,
}

enum RowText<'a> {
    /// The row as it was published.
    Published(String),
    File(FileRow<'a>),
}

/// What a table says below its rows.
#[derive(Debug)]
pub struct Summary {
    pub analytics: Analytics,
    pub gaps: Gaps,
}

impl<'a> Report<'a> {
    /// Reads every row of the revision and judges it, so that nothing is said of a report that is damaged. `warnings` come
    /// after the ones that were published.
    pub fn read(
        revision: &'a ServedRevision<'_>,
        query: ReportQuery,
        warnings: &[Value],
    ) -> Result<Self, StoreFailure> {
        let support = whole_support(revision)?;
        StoredSupport::of_report(&support)?;
        let mut candidates = Vec::new();
        let mut ids = Ids::default();
        let mut grouped = Vec::new();
        visit_source_rows(revision, &TextOrder::new()?, |row| {
            let harness = row.source_text("harnessKey");
            if query.selection.has_harness(harness.as_deref().unwrap_or_default()) {
                let named = |name: &str| row.text(name).filter(|name| !name.is_empty());
                grouped.extend(named("projectGroupId").map(|group| Membership {
                    ordinal: row.ordinal,
                    group,
                    source: named("projectSourceId"),
                }));
                let is_in_project = query.has_project(&row.text("project").unwrap_or_default());
                candidates.push(Candidate::of(&row, &query, is_in_project, &mut ids));
            }
        })?;
        let warnings = selected_warnings(&support, warnings, query.selection)?;
        Ok(Self {
            rows: entries_of(candidates, &ids, query.sort, Lineage::OfThoseLeft),
            query,
            origin: Origin::Published {
                rows: SourceRows::of(revision)?,
                grouped,
            },
            support,
            warnings,
        })
    }

    /// All of these are in the report, whatever harness the query names.
    pub(crate) fn of_files(query: ReportQuery, files: FileReport, order: &TextOrder) -> Result<Self, StoreFailure> {
        let FileReport {
            rows,
            support,
            warnings,
            datasets,
        } = files;
        let support = ExactJson::read(&support).map_err(|error| StoreFailure::corrupt(error.to_string()))?;
        let mut ids = Ids::default();
        let mut candidates = Vec::with_capacity(rows.len());
        let beside = rows.beside(|project| query.has_project(project));
        for (ordinal, (exported, is_in_project)) in (0..).zip(beside) {
            // An exported row says of the Session what its row here says, except for the project.
            let row = SourceRow::parse(ordinal, String::new(), exported, order)?;
            candidates.push(Candidate::of(&row, &query, is_in_project, &mut ids));
        }
        Ok(Self {
            rows: entries_of(candidates, &ids, query.sort, Lineage::OfAll),
            query,
            origin: Origin::Files { rows, datasets },
            support,
            warnings,
        })
    }

    pub fn len(&self) -> usize {
        self.rows.len()
    }

    pub fn is_empty(&self) -> bool {
        self.rows.is_empty()
    }

    /// How many of its Sessions a table shows.
    pub fn shown(&self) -> usize {
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "a limit is whole and positive, and none is too large to be all"
        )]
        let limit = self.query.limit.map(|limit| limit as usize);
        limit.unwrap_or(usize::MAX).min(self.len())
    }

    pub fn warnings(&self) -> impl Iterator<Item = &Warning> {
        self.warnings.iter().map(|warning| &warning.said)
    }

    /// Shows the rows of a table, and calculates what stands below it from all the Sessions.
    pub fn summarize(&mut self, now: Instant, mut show: impl FnMut(&UsageRow)) -> Result<Summary, ReportError> {
        let shown = self.shown();
        let mut calculation = Calculation::at(now);
        let mut gaps = self.gaps()?;
        let mut position = 0;
        self.visit(usize::MAX, |row| {
            let usage = row.usage()?;
            if position < shown {
                show(&usage);
            }
            calculation.add(&usage)?;
            gaps.add(position, &usage)?;
            position += 1;
            Ok(())
        })?;
        Ok(Summary {
            analytics: calculation.finish(),
            gaps: gaps.finish(),
        })
    }

    /// Knows the campaigns, and no Session yet. Each fact has a copy of the id of a root, which many Sessions can share, so
    /// they are never there together.
    fn gaps(&self) -> Result<gaps::Tally, ReportError> {
        let mut unread = Ok(());
        let facts = self.rows.iter().map(|entry| {
            let mut fact = entry.campaign_fact();
            // A store gives each Session a name, which only matters for one without an id of its harness.
            if let Origin::Files { rows, .. } = &self.origin
                && fact.source_session_id.is_none()
            {
                match rows.get(entry.ordinal).and_then(|row| row.row_id()) {
                    Ok(row_id) => fact.row_id = row_id,
                    Err(error) => unread = Err(error),
                }
            }
            fact
        });
        let gaps = gaps::Tally::of(facts);
        unread?;
        Ok(gaps?)
    }

    /// Reads the first rows again, in the order of the report.
    fn visit(
        &mut self,
        count: usize,
        mut visit: impl FnMut(&ReportRow<'_>) -> Result<(), ReportError>,
    ) -> Result<(), ReportError> {
        for entry in self.rows.iter().take(count) {
            let text = self.origin.read(entry.ordinal)?;
            visit(&ReportRow { text, entry })?;
        }
        Ok(())
    }
}

impl Origin<'_> {
    fn read(&mut self, ordinal: i64) -> Result<RowText<'_>, StoreFailure> {
        match self {
            Self::Published { rows, .. } => rows.read(ordinal).map(RowText::Published),
            Self::Files { rows, .. } => rows.get(ordinal).map(RowText::File),
        }
    }
}

impl ReportRow<'_> {
    fn json(&self) -> Result<Cow<'_, str>, StoreFailure> {
        match &self.text {
            RowText::Published(json) => Ok(Cow::Borrowed(json)),
            RowText::File(row) => row.json().map(Cow::Owned),
        }
    }

    pub fn usage(&self) -> Result<UsageRow, StoreFailure> {
        match &self.text {
            RowText::Published(json) => usage_of(json),
            RowText::File(row) => row.usage(),
        }
    }
}

/// The row was judged when the report was read.
pub(crate) fn usage_of(json: &str) -> Result<UsageRow, StoreFailure> {
    let corrupt = |error: serde_json::Error| StoreFailure::corrupt(error.to_string());
    let read = UsageRow::from_stored(json).or_else(|error| {
        // A row with two sources is none, so a row that has its own fails as before.
        UsageRow::from_stored(&json.replacen('{', OF_NO_SOURCE, 1)).map_err(|_| error)
    });
    let mut row = read.map_err(corrupt)?;
    // A published row has the savings among its members, unlike the row that it was made from.
    if json.contains("\"rtkSavedTokens\"") {
        row.rtk = Some(from_str::<Savings>(json).map_err(corrupt)?.into());
    }
    Ok(row)
}

/// The savings of a published row. Each of them stands alone there, and one that is missing counts nothing.
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Savings {
    rtk_command_count: f64,
    rtk_input_tokens: f64,
    rtk_output_tokens: f64,
    rtk_saved_tokens: f64,
}

impl From<Savings> for RtkSavings {
    fn from(savings: Savings) -> Self {
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "a whole counter, which was judged"
        )]
        let count = |counter: f64| counter as u64;
        Self {
            command_count: count(savings.rtk_command_count),
            input_tokens: count(savings.rtk_input_tokens),
            output_tokens: count(savings.rtk_output_tokens),
            saved_tokens: count(savings.rtk_saved_tokens),
        }
    }
}

impl Selection {
    pub(crate) fn has_harness(&self, key: &str) -> bool {
        self.harness.is_none_or(|harness| key == harness) && (self.has_cursor || key != CURSOR)
    }

    /// A warning that names no harness is for everybody.
    fn has_warning(&self, warning: &Warning) -> bool {
        let named = warning.harness.to_lowercase();
        !HARNESSES.contains(&named.as_str()) || self.has_harness(&named)
    }
}

/// The warnings of a support and the ones that came since, about the harnesses that were asked for.
pub(crate) fn selected_warnings(
    support: &ExactJson,
    since: &[Value],
    selection: Selection,
) -> Result<Vec<WrittenWarning>, StoreFailure> {
    let published = support.value().get("warnings").and_then(Value::as_array);
    let published = published.into_iter().flatten();
    let mut all: Vec<WrittenWarning> = published.map(|warning| WrittenWarning::of(support, warning)).collect();
    for warning in since {
        let warning = WrittenWarning::read(&stringify(warning));
        all.push(warning.map_err(|error| StoreFailure::corrupt(error.to_string()))?);
    }
    all.retain(|warning| selection.has_warning(&warning.said));
    Ok(all)
}

/// When the report was made that a support belongs to.
pub(crate) fn generated_at(support: &ExactJson) -> Result<Instant, StoreFailure> {
    let written = support.value().get("generatedAt").and_then(Value::as_str);
    written
        .and_then(Instant::parse)
        .ok_or_else(|| StoreFailure::corrupt("Report revision has no date"))
}

impl ReportQuery {
    fn has_project(&self, name: &str) -> bool {
        self.project
            .as_ref()
            .is_none_or(|part| name.to_lowercase().contains(part))
    }
}

impl Entry {
    fn campaign_fact(&self) -> CampaignFact {
        let identity = &self.identity;
        CampaignFact {
            machine_id: identity.machine_id.clone(),
            harness_key: identity.harness.clone(),
            source_session_id: identity.session_id.clone(),
            root_source_session_id: self.root.as_deref().map(str::to_owned),
            row_id: identity.row_id.clone(),
            is_classifier: identity.is_classifier,
        }
    }
}

impl Candidate {
    fn of(row: &SourceRow, query: &ReportQuery, is_in_project: bool, ids: &mut Ids) -> Self {
        // Adding zero takes the sign from a negative one, which is no less than the other.
        let number = |name: &str| row.member(name).and_then(Value::as_f64).unwrap_or_default() + 0.0;
        let active_at = row.text("activeDate").as_deref().and_then(Instant::parse);
        let tokens = number("tokenTotal");
        let is_measured = row.member("usageUnavailable") != Some(&Value::Bool(true));
        let harness_key = row.source_text("harnessKey");
        let identity = Identity {
            row_id: row.row_id.clone(),
            machine_id: row.source_text("machineId"),
            harness: harness_key.or_else(|| row.text("harness")).unwrap_or_default(),
            session_id: row.source_text("sourceSessionId"),
            is_classifier: row.member("origin").and_then(Value::as_str) == Some("classifier"),
        };
        let mut name_of = |id: Option<String>| id.map(|id| ids.name(id));
        let lineage = LineageFact {
            machine_id: identity.machine_id.clone().unwrap_or_default(),
            harness_key: identity.harness.clone(),
            source_session_id: name_of(identity.session_id.clone()),
            parent: name_of(row.source_text("parentSourceSessionId")),
            declared_root: name_of(row.source_text("rootSourceSessionId")),
        };
        Self {
            ordinal: row.ordinal,
            active_at,
            tokens,
            cost: number("costApprox"),
            is_kept: !(tokens < query.min_tokens && is_measured)
                && query.since.is_none_or(|since| active_at.is_some_and(|at| at >= since))
                && is_in_project,
            first_root: None,
            identity,
            lineage,
        }
    }

    /// The order of a report. Sessions that are equal stay in the order they were published in.
    fn compare(&self, other: &Self, sort: ReportSort) -> Ordering {
        let time = |row: &Self| row.active_at.map_or(0, Instant::ms);
        match sort {
            ReportSort::Date => time(other).cmp(&time(self)),
            ReportSort::Tokens => other.tokens.total_cmp(&self.tokens),
            ReportSort::Cost => other.cost.total_cmp(&self.cost),
        }
    }
}

/// Among which Sessions the campaigns are resolved again.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Lineage {
    OfAll,
    /// A Session whose parent is gone is a root of its own.
    OfThoseLeft,
}

/// The Sessions of the report, in its order.
///
/// Their campaigns are resolved twice, as the reference does. The first time a Session finds its root among all the ones of
/// the harness, which is what a payload says.
fn entries_of(mut candidates: Vec<Candidate>, ids: &Ids, sort: ReportSort, again: Lineage) -> Vec<Entry> {
    resolve_roots(&mut candidates);
    for candidate in &mut candidates {
        candidate.first_root.clone_from(&candidate.lineage.declared_root);
    }
    if again == Lineage::OfAll {
        resolve_roots(&mut candidates);
    }
    candidates.retain(|candidate| candidate.is_kept);
    candidates.sort_by(|left, right| left.compare(right, sort));
    if again == Lineage::OfThoseLeft {
        resolve_roots(&mut candidates);
    }
    let id_of = |name: &Option<String>| ids.id(name.as_deref()?);
    let entries = candidates.into_iter().map(|candidate| Entry {
        ordinal: candidate.ordinal,
        root_of_harness: id_of(&candidate.first_root),
        root: id_of(&candidate.lineage.declared_root),
        identity: candidate.identity,
    });
    entries.collect()
}

/// Puts the root that each Session has among these in the place of the one that it names.
fn resolve_roots(candidates: &mut [Candidate]) {
    let lineage = candidates
        .iter_mut()
        .map(|candidate| std::mem::take(&mut candidate.lineage));
    let lineage: Vec<LineageFact> = lineage.collect();
    let roots = root_session_ids(&lineage)
        .into_iter()
        .map(|root| root.map(str::to_owned));
    let roots: Vec<Option<String>> = roots.collect();
    for ((candidate, lineage), declared_root) in candidates.iter_mut().zip(lineage).zip(roots) {
        candidate.lineage = LineageFact {
            declared_root,
            ..lineage
        };
    }
}
