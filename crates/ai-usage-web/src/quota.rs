//! `quota.history` and `quota.announcements`.

use ai_usage_contract::number::{Count, Percent, Seconds};
use ai_usage_contract::quota as contract;
use ai_usage_contract::refusal::{Family, Refusal};
use ai_usage_contract::request::EmptyRequest;
use ai_usage_contract::text::{Instant, Name};
use ai_usage_domain::quota::history::{QuotaCoverage, QuotaHistory, QuotaHistoryPoint};
use ai_usage_domain::quota::observation::{
    QuotaConfidence, QuotaSource, QuotaSourceMode, QuotaState, ResetCreditStatus,
};
use ai_usage_domain::quota::status::{ProviderResetCredit, ProviderStatus, ProviderStatusSource};
use ai_usage_domain::quota::window::{QuotaWindow, QuotaWindowScope};
use ai_usage_reports::quota::{QuotaHistoryQuestion, quota_history};
use ai_usage_store::quota_read::QuotaFilter;

use crate::operation::{Answer, Encoded, Failure};
use crate::services::Services;

impl Answer<contract::Announcements> for Services {
    async fn answer(&self, _request: EmptyRequest) -> Result<Encoded<contract::Announcements>, Failure> {
        let announcements = self.announcements.read().await.map_err(|error| {
            Failure::new(
                Refusal::of_operation::<contract::Announcements>(
                    Family::Unavailable,
                    "Public reset announcements are unavailable.",
                    None,
                ),
                error,
            )
        })?;
        Encoded::of(&announcements)
    }
}

impl Answer<contract::History> for Services {
    async fn answer(&self, request: contract::QuotaHistoryRequest) -> Result<Encoded<contract::History>, Failure> {
        let (clock, zone) = (self.clock, self.zone.clone());
        let unavailable = Refusal::of_operation::<contract::History>(
            Family::Unavailable,
            "Provider quota history is temporarily unavailable.",
            None,
        );
        self.read_store(unavailable, move |snapshot| {
            let question = QuotaHistoryQuestion {
                from: request.from.as_str(),
                to: request.to.as_str(),
                filter: QuotaFilter {
                    machine_id: request.machine_id.as_ref().map(Name::trimmed),
                    provider_key: request.provider_key.as_ref().map(Name::trimmed),
                },
                maximum_points: request.maximum_points.unwrap_or_default().get() as usize,
                zone: &zone,
            };
            let history = quota_history(snapshot, question, || clock.now())?;
            let answer = answer_of(history).map_err(|member| {
                Failure::new(
                    Refusal::invalid_answer(),
                    format!("the store holds a value that its answer does not allow as {member}"),
                )
            });
            Ok(answer.and_then(|answer| Encoded::of(&answer)))
        })
        .await?
    }
}

/// The member that an answer has no value for.
type Unanswerable = &'static str;

fn answer_of(history: QuotaHistory) -> Result<contract::QuotaHistory, Unanswerable> {
    Ok(contract::QuotaHistory {
        coverage: history
            .coverage
            .into_iter()
            .map(coverage_of)
            .collect::<Result<_, _>>()?,
        generated_at: instant(&history.generated_at, "generatedAt")?,
        latest: history.latest.into_iter().map(status_of).collect::<Result<_, _>>()?,
        points: history.points.into_iter().map(point_of).collect::<Result<_, _>>()?,
        skipped: count(history.skipped, "skipped")?,
        truncated: history.truncated,
    })
}

fn coverage_of(coverage: QuotaCoverage) -> Result<contract::QuotaCoverage, Unanswerable> {
    Ok(contract::QuotaCoverage {
        account_scope: coverage.account_scope,
        first_observed_at: instant(&coverage.first_observed_at, "firstObservedAt")?,
        last_observed_at: instant(&coverage.last_observed_at, "lastObservedAt")?,
        largest_gap_ms: count(coverage.largest_gap_ms.ok_or("largestGapMs")?, "largestGapMs")?,
        machine_id: name(&coverage.machine_id, "machineId")?,
        point_count: count(coverage.point_count, "pointCount")?,
        provider_key: name(&coverage.provider_key, "providerKey")?,
        source_confidence: confidence_of(coverage.source_confidence),
        source_key: name(&coverage.source_key, "sourceKey")?,
        window_id: name(&coverage.window_id, "windowId")?,
    })
}

fn point_of(point: QuotaHistoryPoint) -> Result<contract::QuotaHistoryPoint, Unanswerable> {
    Ok(contract::QuotaHistoryPoint {
        resumed: point.resumed.then_some(contract::Resumed),
        account_scope: point.account_scope,
        blocked: point.blocked,
        first_observed_at: instant(&point.first_observed_at, "firstObservedAt")?,
        group: optional(point.group.as_deref(), |text| name(text, "group"))?,
        last_observed_at: instant(&point.last_observed_at, "lastObservedAt")?,
        limit_seconds: optional(point.limit_seconds, seconds)?,
        machine_id: name(&point.machine_id, "machineId")?,
        machine_label: point.machine_label,
        plan: point.plan,
        provider_key: name(&point.provider_key, "providerKey")?,
        provider_label: name(&point.provider_label, "providerLabel")?,
        reset_at: optional(point.reset_at.as_deref(), |text| instant(text, "resetAt"))?,
        source: source_of(&point.source)?,
        used_percent: optional(point.used_percent, percent)?,
        window_id: name(&point.window_id, "windowId")?,
        window_label: name(&point.window_label, "windowLabel")?,
    })
}

fn source_of(source: &QuotaSource) -> Result<contract::QuotaSource, Unanswerable> {
    Ok(contract::QuotaSource {
        confidence: confidence_of(source.confidence),
        key: name(&source.key, "source")?,
        mode: match source.mode {
            QuotaSourceMode::Poll => contract::QuotaSourceMode::Poll,
            QuotaSourceMode::Push => contract::QuotaSourceMode::Push,
            QuotaSourceMode::Backfill => contract::QuotaSourceMode::Backfill,
        },
    })
}

fn confidence_of(confidence: QuotaConfidence) -> contract::QuotaConfidence {
    match confidence {
        QuotaConfidence::Authoritative => contract::QuotaConfidence::Authoritative,
        QuotaConfidence::Derived => contract::QuotaConfidence::Derived,
        QuotaConfidence::Historical => contract::QuotaConfidence::Historical,
    }
}

fn status_of(status: ProviderStatus) -> Result<contract::ProviderStatus, Unanswerable> {
    Ok(contract::ProviderStatus {
        generated_at: instant(&status.generated_at, "generatedAt")?,
        key: name(&status.key, "key")?,
        label: name(&status.label, "label")?,
        machine_id: name(&status.machine_id, "machineId")?,
        machine_label: optional(status.machine_label.as_deref(), |text| name(text, "machineLabel"))?,
        plan: status.plan,
        reset_credits_available: optional(status.reset_credits_available, |available| {
            count(available, "resetCreditsAvailable")
        })?,
        reset_credits: optional(status.reset_credits, |credits| {
            credits.iter().map(credit_of).collect::<Result<_, _>>()
        })?,
        source: match status.source {
            ProviderStatusSource::LocalHistory => contract::ProviderStatusSource::LocalHistory,
            ProviderStatusSource::LiveApi => contract::ProviderStatusSource::LiveApi,
            ProviderStatusSource::Manual => contract::ProviderStatusSource::Manual,
            ProviderStatusSource::Unsupported => contract::ProviderStatusSource::Unsupported,
        },
        state: match status.state {
            QuotaState::Ok => contract::ProviderState::Ok,
            QuotaState::Partial => contract::ProviderState::Partial,
            QuotaState::AuthRequired => contract::ProviderState::AuthRequired,
            QuotaState::Unsupported => contract::ProviderState::Unsupported,
            QuotaState::Stale => contract::ProviderState::Stale,
            QuotaState::Error => contract::ProviderState::Error,
        },
        windows: status.windows.into_iter().map(window_of).collect::<Result<_, _>>()?,
    })
}

fn credit_of(credit: &ProviderResetCredit) -> Result<contract::ResetCredit, Unanswerable> {
    Ok(contract::ResetCredit {
        expires_at: optional(credit.expires_at.as_deref(), |text| instant(text, "expiresAt"))?,
        granted_at: optional(credit.granted_at.as_deref(), |text| instant(text, "grantedAt"))?,
        status: match credit.status {
            ResetCreditStatus::Available => contract::ResetCreditStatus::Available,
            ResetCreditStatus::Redeeming => contract::ResetCreditStatus::Redeeming,
            ResetCreditStatus::Redeemed => contract::ResetCreditStatus::Redeemed,
            ResetCreditStatus::Unknown => contract::ResetCreditStatus::Unknown,
        },
        days_left: optional(credit.days_left, |days| count(days, "daysLeft"))?,
        title: credit.title.to_owned(),
    })
}

fn window_of(window: QuotaWindow) -> Result<contract::QuotaWindow, Unanswerable> {
    Ok(contract::QuotaWindow {
        blocked: window.blocked,
        group: optional(window.group.as_deref(), |text| name(text, "group"))?,
        id: name(&window.id, "id")?,
        label: name(&window.label, "label")?,
        limit_seconds: optional(window.limit_seconds, seconds)?,
        remaining_percent: optional(window.remaining_percent, percent)?,
        resets_at: window.resets_at,
        scope: match window.scope {
            QuotaWindowScope::Global => contract::QuotaWindowScope::Global,
            QuotaWindowScope::Model => contract::QuotaWindowScope::Model,
            QuotaWindowScope::Provider => contract::QuotaWindowScope::Provider,
            QuotaWindowScope::Unknown => contract::QuotaWindowScope::Unknown,
        },
        used_percent: optional(window.used_percent, percent)?,
    })
}

fn optional<T, U>(
    value: Option<T>,
    convert: impl FnOnce(T) -> Result<U, Unanswerable>,
) -> Result<Option<U>, Unanswerable> {
    value.map(convert).transpose()
}

fn instant(text: &str, member: Unanswerable) -> Result<Instant, Unanswerable> {
    Instant::parse(text).ok_or(member)
}

fn name(text: &str, member: Unanswerable) -> Result<Name, Unanswerable> {
    Name::parse(text).ok_or(member)
}

fn count(value: u64, member: Unanswerable) -> Result<Count, Unanswerable> {
    Count::new(value).ok_or(member)
}

fn percent(value: f64) -> Result<Percent, Unanswerable> {
    Percent::new(value).ok_or("a share")
}

fn seconds(value: f64) -> Result<Seconds, Unanswerable> {
    Seconds::new(value).ok_or("limitSeconds")
}
