//! What each harness, provider, model and project has of the Sessions that a filter keeps, or how many of them each value
//! of a filter would keep. The Rust counterpart of `runBreakdown` in
//! `packages/usage-store/src/focused-report-query-sqlite.ts`.

mod token_flow;

use ai_usage_domain::json_output::stringify;
use ai_usage_domain::served_row::fnv1a64;
use ai_usage_domain::text::utf16_order;
use ai_usage_store::report_breakdown::selection::selection_groups;
use ai_usage_store::report_breakdown::{GroupFigures, GroupLists, flow_parts, group_lists, project_figures};
use ai_usage_store::report_overview::sums::TimelineDimension;
use ai_usage_store::report_support::stored_support;
use ai_usage_store::served::ServedRevision;
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::{StoreError, StoreSnapshot};
use serde_json::{Map, Value, json};

use crate::scope::ReportScope;
use crate::support::stored::StoredSupport;

pub use ai_usage_store::report_breakdown::ProjectFigures;
pub use ai_usage_store::report_breakdown::selection::SelectionGroup;
pub use token_flow::{TokenFlow, TokenFlowLink};

#[derive(Clone, Debug, PartialEq)]
pub struct BreakdownQuery {
    pub scope: ReportScope,
    /// Asks for the values to choose from in place of the groups: those of the first dimension, then those of the second
    /// one under each of the first. No dimension asks for the values of every one.
    pub levels: Option<Vec<TimelineDimension>>,
    /// Only the values that have it in their name.
    pub wanted: String,
    /// Asks for the tokens between projects and models, and for the groups whatever the levels are.
    pub has_token_flow: bool,
}

impl BreakdownQuery {
    pub fn fingerprint(&self) -> String {
        let mut identity = json!({ "query": self.scope.identity() });
        if let Some(levels) = &self.levels {
            identity["partition"] = levels.iter().map(|level| level.name()).collect();
        }
        if !self.wanted.is_empty() {
            identity["partitionText"] = json!(self.wanted);
        }
        if self.has_token_flow {
            identity["includeObservatory"] = json!(true);
        }
        format!("focused-breakdown-v1:{}", fnv1a64(&stringify(&identity)))
    }
}

/// Costs are in US dollars. Tokens are sums of doubles.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Breakdown {
    /// What the report was published with about its projects, with the names of the answer. It is not of the filter.
    pub context: Map<String, Value>,
    pub groups: BreakdownGroups,
    pub values: Option<Vec<SelectionGroup>>,
    pub token_flow: Option<TokenFlow>,
}

/// Each list goes from the greatest cost to the smallest.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct BreakdownGroups {
    pub harnesses: Vec<BreakdownGroup>,
    pub harness_providers: Vec<BreakdownGroup>,
    pub models: Vec<BreakdownGroup>,
    pub projects: Vec<ProjectFigures>,
    pub providers: Vec<BreakdownGroup>,
}

/// The figures of a group and what follows from them. What has nothing to be made from is `None`.
#[derive(Clone, Debug, PartialEq)]
pub struct BreakdownGroup {
    pub figures: GroupFigures,
    pub lines: f64,
    /// Of the tokens that went in.
    pub cache_hit_percent: f64,
    /// Of the cost of the whole list.
    pub cost_percent: f64,
    pub cost_per_session: Option<f64>,
    pub cost_per_100_lines: Option<f64>,
}

/// `now` is in milliseconds since 1970.
pub fn breakdown(snapshot: &StoreSnapshot, query: &BreakdownQuery, now: i64) -> Result<Breakdown, StoreError> {
    ServedRevision::read(snapshot, Some(query.scope.revision()), now, |revision| {
        let filter = query.scope.filter();
        let values = match &query.levels {
            Some(levels) => Some(selection_groups(revision, filter, levels, &query.wanted)?),
            None => None,
        };
        if values.is_some() && !query.has_token_flow {
            return Ok(Breakdown {
                values,
                ..Breakdown::default()
            });
        }
        let support = StoredSupport::of(stored_support(revision)?)?;
        let GroupLists {
            harnesses,
            harness_providers,
            models,
            providers,
        } = group_lists(revision, filter)?;
        Ok(Breakdown {
            context: support.context_of_projects()?,
            groups: BreakdownGroups {
                harnesses: ranked(harnesses),
                harness_providers: ranked(harness_providers),
                models: ranked(models),
                projects: project_figures(revision, filter)?,
                providers: ranked(providers),
            },
            values,
            token_flow: if query.has_token_flow {
                Some(TokenFlow::of(&flow_parts(revision, filter)?, &TextOrder::new()?)?)
            } else {
                None
            },
        })
    })
}

/// SQLite orders the groups of the same cost by the bytes of their names, which is not the order of the application.
fn ranked(mut groups: Vec<GroupFigures>) -> Vec<BreakdownGroup> {
    groups.sort_by(|left, right| {
        let costs = right.price.known_cost.total_cmp(&left.price.known_cost);
        costs.then_with(|| utf16_order(&left.key, &right.key))
    });
    groups.into_iter().map(BreakdownGroup::of).collect()
}

impl BreakdownGroup {
    fn of(figures: GroupFigures) -> Self {
        #[expect(clippy::cast_precision_loss, reason = "a report has far fewer Sessions")]
        let priced = figures.priced_sessions as f64;
        let lines = figures.lines_added + figures.lines_deleted;
        let tokens_in = figures.tok_in + figures.cache;
        let is_priced = figures.priced_sessions > 0;
        let percent = |part: f64, whole: f64| if whole > 0.0 { part / whole * 100.0 } else { 0.0 };
        Self {
            lines,
            cache_hit_percent: percent(figures.cache, tokens_in),
            cost_percent: percent(figures.price.known_cost, figures.list_cost),
            cost_per_session: is_priced.then(|| figures.priced_cost / priced),
            cost_per_100_lines: (is_priced && lines != 0.0).then(|| figures.priced_cost / lines * 100.0),
            figures,
        }
    }
}
