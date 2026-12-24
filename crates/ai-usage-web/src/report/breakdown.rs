//! `report.focusedBreakdown`.

use ai_usage_contract::choice::Is;
use ai_usage_contract::number::Percent;
use ai_usage_contract::refusal::{Family, Refusal};
use ai_usage_contract::report as contract;
use ai_usage_reports::breakdown::{
    Breakdown, BreakdownGroup, BreakdownGroups, BreakdownQuery, ProjectFigures, SelectionGroup, TokenFlow,
    TokenFlowLink, breakdown,
};
use ai_usage_reports::scope::ReportScope;
use ai_usage_store::report_overview::sums::TimelineDimension;
use serde_json::Value;

use super::figures::{Described, Unanswerable, all, amount, count, dimension_of, part_of, price, told};
use super::unanswerable;
use crate::operation::{Answer, Encoded, Failure};
use crate::question::{Question, filter_of};
use crate::services::Services;

type Id = contract::FocusedBreakdown;

impl Answer<Id> for Services {
    async fn answer(&self, request: contract::BreakdownRequest) -> Result<Encoded<Id>, Failure> {
        let contract::BreakdownRequest {
            include_observatory,
            partition,
            partition_text,
            query,
        } = request;
        let query = BreakdownQuery {
            scope: ReportScope::new(
                query.revision.as_str().to_owned(),
                filter_of(query.filters, query.range),
            ),
            levels: partition.map(|levels| levels.into_iter().map(dimension_of).collect()),
            wanted: partition_text.unwrap_or_default(),
            has_token_flow: include_observatory.is_some(),
        };
        self.answer_from_revision(
            Question::new(query.fingerprint(), query.scope.revision()),
            move |snapshot, now| Ok(breakdown(snapshot, &query, now)?),
            described,
            contract::BreakdownResult::Failed,
            Refusal::of_operation::<Id>(
                Family::IncompatibleStore,
                "The requested report breakdown is unavailable.",
                None,
            ),
        )
        .await
    }
}

fn described(read: Breakdown, question: &Question) -> Result<contract::BreakdownResult, Failure> {
    let read_breakdown = |data| {
        contract::BreakdownResult::Read(contract::ReadBreakdown {
            data: Box::new(data),
            ok: Is,
            request_fingerprint: question.fingerprint.clone(),
            revision: question.revision.clone(),
        })
    };
    told::<Id, _>(
        breakdown_of(read, question),
        question,
        read_breakdown,
        contract::BreakdownResult::Failed,
    )
}

fn breakdown_of(read: Breakdown, question: &Question) -> Described<contract::Breakdown> {
    let Breakdown {
        context,
        groups,
        values,
        token_flow,
    } = read;
    let BreakdownGroups {
        harnesses,
        harness_providers,
        models,
        projects,
        providers,
    } = groups;
    Ok(contract::Breakdown {
        context: serde_json::from_value(Value::Object(context)).map_err(|error| unanswerable(&error.to_string()))?,
        groups: contract::BreakdownGroups {
            harnesses: all(harnesses, group_of)?,
            harness_providers: all(harness_providers, group_of)?,
            models: all(models, group_of)?,
            projects: all(projects, project_of)?,
            providers: all(providers, group_of)?,
        },
        partitions: values.map(|values| all(values, value_of)).transpose()?,
        request_fingerprint: question.fingerprint.clone(),
        revision: question.revision.clone(),
        token_flow: token_flow.map(token_flow_of).transpose()?,
    })
}

fn group_of(group: BreakdownGroup) -> Described<contract::BreakdownGroup> {
    let BreakdownGroup {
        figures,
        lines,
        cache_hit_percent,
        cost_percent,
        cost_per_session,
        cost_per_100_lines,
    } = group;
    // Tokens without a price belong to a Session without one.
    if figures.unpriced_sessions == 0 && figures.unpriced_fresh_tokens > 0 {
        return Err(Unanswerable::OutOfBounds);
    }
    let percent = |value| Percent::new(value).ok_or(Unanswerable::OutOfBounds);
    let known = |value: Option<f64>| value.map(amount).transpose();
    Ok(contract::BreakdownGroup {
        ambiguous: count(figures.ambiguous_sessions)?,
        cache: amount(figures.cache)?,
        cache_hit_pct: percent(cache_hit_percent)?,
        cost_per_100_lines: known(cost_per_100_lines)?,
        cost_percent: percent(cost_percent)?,
        cost_per_session: known(cost_per_session)?,
        cost_sum: amount(figures.price.known_cost)?,
        fresh: amount(figures.fresh)?,
        harness: figures.harness,
        inp: amount(figures.tok_in)?,
        key: figures.key,
        line_count: amount(lines)?,
        lines_a: amount(figures.lines_added)?,
        lines_d: amount(figures.lines_deleted)?,
        median_cost: known(figures.median_cost)?,
        priced: count(figures.priced_sessions)?,
        price_measurement: price(figures.price)?,
        provider: figures.provider,
        sessions: count(figures.sessions)?,
        tools: amount(figures.tools)?,
        turns: amount(figures.turns)?,
        unmeasured_sessions: part_of(figures.unmeasured_sessions, figures.sessions)?,
        unpriced: count(figures.unpriced_sessions)?,
        unpriced_fresh_tokens: count(figures.unpriced_fresh_tokens)?,
        usage_unavailable: count(figures.usage_unavailable)?,
    })
}

fn project_of(project: ProjectFigures) -> Described<contract::ProjectBreakdown> {
    Ok(contract::ProjectBreakdown {
        cache: amount(project.cache)?,
        cost: amount(project.price.known_cost)?,
        fresh: amount(project.fresh)?,
        key: project.key,
        label: project.label,
        line_measurement: contract::LineMeasurement {
            measured_sessions: part_of(project.counted_line_sessions, project.sessions)?,
            total_sessions: count(project.sessions)?,
        },
        lines_added: amount(project.lines_added)?,
        lines_deleted: amount(project.lines_deleted)?,
        priced: count(project.priced_sessions)?,
        price_measurement: price(project.price)?,
        sessions: count(project.sessions)?,
        tools: amount(project.tools)?,
        turns: amount(project.turns)?,
        unmeasured_sessions: part_of(project.unmeasured_sessions, project.sessions)?,
    })
}

fn value_of(group: SelectionGroup) -> Described<contract::SelectionGroup> {
    Ok(contract::SelectionGroup {
        dimension: told_dimension(group.dimension),
        key: group.key,
        label: group.label,
        parent: group.parent,
        sessions: count(group.sessions)?,
    })
}

const fn told_dimension(dimension: TimelineDimension) -> contract::ReportDimension {
    match dimension {
        TimelineDimension::Campaign => contract::ReportDimension::Campaign,
        TimelineDimension::Harness => contract::ReportDimension::Harness,
        TimelineDimension::Machine => contract::ReportDimension::Machine,
        TimelineDimension::Model => contract::ReportDimension::Model,
        TimelineDimension::Origin => contract::ReportDimension::Origin,
        TimelineDimension::Provider => contract::ReportDimension::Provider,
        TimelineDimension::Project => contract::ReportDimension::Project,
    }
}

fn token_flow_of(flow: TokenFlow) -> Described<contract::TokenFlow> {
    Ok(contract::TokenFlow {
        links: all(flow.links, link_of)?,
        partial_sessions: part_of(flow.partial_sessions, flow.sessions)?,
        sessions: count(flow.sessions)?,
        total: count(flow.total)?,
    })
}

fn link_of(link: TokenFlowLink) -> Described<contract::TokenFlowLink> {
    Ok(contract::TokenFlowLink {
        cache_read: count(link.cache_read)?,
        cache_write: count(link.cache_write)?,
        input: count(link.input)?,
        model: link.model,
        output: count(link.output)?,
        project_key: link.project_key,
        project_label: link.project_label,
    })
}
