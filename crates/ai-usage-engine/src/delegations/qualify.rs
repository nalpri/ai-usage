//! Who could do a piece of work, and who had best review a session. Nothing is started for either answer. The clients are
//! looked at right before, by the source that does so at its cadence, so that both rest on what is true now.

use std::sync::Arc;

use ai_usage_control::command::{QualificationPurpose, ReviewTarget};
use ai_usage_control::output::{DelegationQualification, Output};
use ai_usage_control::routing::{Executors, ExecutorsOutcome};
use ai_usage_control::source_control::{Availability, LastOutcome, Policy, SourceEntry};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_output::{canonical, sha256_hex};
use ai_usage_domain::text::cut;
use ai_usage_platform::time_zone;
use ai_usage_store::executors::latest_observations;
use ai_usage_store::reviews::query_review_target_resolution;
use ai_usage_store_writer::delegations::{RecordQualification, record_delegation_qualification};
use ai_usage_work::delegation::qualification::Refusal;
use ai_usage_work::delegation::request::{Request, SCHEMA_VERSION};
use ai_usage_work::delegation::settings::without_prototypes;
use ai_usage_work::routing::candidates::Known;
use ai_usage_work::routing::recommendation::Recommendation;
use ai_usage_work::routing::{Target, TargetKind};
use serde_json::{Map, Value, json};
use uuid::Uuid;

use super::policy::quotas;
use super::{Answer, Delegations, unread};
use crate::commands::CommandFailure;

/// Of a text that a request that cannot be read is told with, in UTF-16 units.
const MAX_TEXT: usize = 300;

impl Delegations {
    /// Judges every route for a request, and keeps the answer: only a job that names it can start. `source` is the one that
    /// looked at the clients.
    pub(crate) async fn qualify(
        &self,
        purpose: QualificationPurpose,
        request: &Map<String, Value>,
        source: Option<&SourceEntry>,
    ) -> Answer {
        let raw = Value::Object(request.clone());
        let request = match Request::read(&raw) {
            Ok(request) => request,
            Err(why) => return self.refuse_to_qualify(purpose, &raw, unread(why)).await,
        };
        let machine_id = self.host.machine.current().id;
        let now = self.host.now();
        let qualified = self.host.assess(&machine_id, &request, purpose, now).await?;
        let qualified = qualified.qualification;
        let answer = serde_json::to_value(&qualified).map_err(|_| CommandFailure::NotAnswered)?;
        let record = RecordQualification {
            machine_id,
            request_digest: request.digest(),
            purpose,
            qualification: answer.clone().try_into().map_err(|_| CommandFailure::NotAnswered)?,
        };
        let line = format!(
            "usage-engine delegation=qualified id={} purpose={} outcome={} routes={}/{} executors={}",
            qualified.qualification_id,
            purpose.as_str(),
            qualified.outcome,
            qualified.admissible_route_ids.len(),
            qualified.routes.len(),
            source.map_or(LastOutcome::NotRun, |source| source.last_outcome),
        );
        let host = Arc::clone(&self.host);
        let recording = self.host.store.write(move |writer| {
            let recorded = record_delegation_qualification(writer, &record)?;
            // It is told by whoever writes it, for the command may be stopped by then.
            host.tell(format_args!(
                "{line} inserted={} pruned={}",
                recorded["inserted"], recorded["pruned"]
            ));
            Ok(())
        });
        recording.await?;
        qualification(answer)
    }

    /// Nothing was looked at for a request that cannot be read, and nothing is kept of it.
    async fn refuse_to_qualify(&self, purpose: QualificationPurpose, raw: &Value, refusal: Refusal) -> Answer {
        let rules = self.host.rules().await?;
        let now = self.host.now().to_string();
        let said = |name: &str| match raw[name].as_str() {
            Some(text) if !text.is_empty() => cut(text, MAX_TEXT).into_owned(),
            Some(_) | None => "unknown".to_owned(),
        };
        qualification(json!({
            "admissibleRouteIds": [],
            "appliedRules": [],
            "assumptions": [],
            "checkout": null,
            "checkoutFacts": null,
            "omittedRoutes": 0,
            "outcome": "refused",
            "purpose": purpose.as_str(),
            "qualificationId": Uuid::new_v4().to_string(),
            "qualifiedAt": now,
            "refusal": { "message": cut(&refusal.message, MAX_TEXT), "reason": refusal.reason.as_str() },
            "request": {
                "action": said("action"),
                "digest": sha256_hex(&canonical(&without_prototypes(raw))),
                "taskCategory": said("taskCategory"),
            },
            "routes": [],
            "schemaVersion": SCHEMA_VERSION,
            "scope": null,
            "validUntil": now,
            "versions": {
                "catalogRevision": rules.catalog_revision,
                "policyRevision": rules.policy_revision,
                "qualifier": "delegation-qualifier/1",
                "selectorContract": "delegation-selection/1",
            },
        }))
    }

    /// Recommends a route for the review of a session. `source` is the one that looked at the clients, some time after
    /// `since`.
    pub(crate) async fn recommend(
        &self,
        session: &ReviewTarget,
        source: Option<&SourceEntry>,
        since: Instant,
    ) -> Answer {
        let machine_id = self.host.machine.current().id;
        let rules = self.host.rules().await?;
        let (here, wanted) = (machine_id.clone(), session.clone());
        let facts = self.host.look(move |store| {
            let zone = time_zone::of_host();
            let (harness, id) = (&wanted.harness, &wanted.source_session_id);
            let desktop = wanted.desktop_session_id.as_deref();
            let executors = latest_observations(store, Some(&here), &zone)?.observations;
            let quotas = quotas(store, &here, &zone)?;
            let found = query_review_target_resolution(store, &here, harness, id, desktop)?;
            Ok((
                executors,
                quotas,
                found["session"]["projectLabel"].as_str().map(str::to_owned),
            ))
        });
        let (executors, quotas, project) = facts.await?;
        let target = Target {
            kind: TargetKind::Session {
                harness: session.harness.clone(),
                session_id: session.source_session_id.clone(),
            },
            machine_id,
            project,
        };
        let known = Known {
            declarations: &rules.declarations,
            executors: &executors,
            now: self.host.now(),
            quotas: &quotas,
        };
        Ok(Output::RoutingQualification {
            qualification: Recommendation::of(known, &target).tell(how_it_ended(source, since)),
        })
    }
}

fn qualification(document: Value) -> Answer {
    let Value::Object(document) = document else {
        return Err(CommandFailure::NotAnswered);
    };
    let qualification = DelegationQualification::parse(document).map_err(|_| CommandFailure::NotAnswered)?;
    Ok(Output::DelegationQualification { qualification })
}

/// How the look at the clients ended, and whether what is known of them is from that look.
fn how_it_ended(source: Option<&SourceEntry>, since: Instant) -> Executors {
    let not_looked = |outcome| Executors {
        outcome,
        refreshed: false,
    };
    let Some(source) = source else {
        return not_looked(ExecutorsOutcome::NotRun);
    };
    if source.policy == Policy::Disabled {
        return not_looked(ExecutorsOutcome::Disabled);
    }
    if source.availability == Availability::NotDetected {
        return not_looked(ExecutorsOutcome::NotDetected);
    }
    let (outcome, has_looked) = match source.last_outcome {
        LastOutcome::Success => (ExecutorsOutcome::Success, true),
        LastOutcome::Warning => (ExecutorsOutcome::Warning, true),
        LastOutcome::NotRun => (ExecutorsOutcome::NotRun, false),
        LastOutcome::Failed => (ExecutorsOutcome::Failed, false),
        LastOutcome::Skipped => (ExecutorsOutcome::Skipped, false),
        LastOutcome::TimedOut => (ExecutorsOutcome::TimedOut, false),
    };
    let ended = source.last_finished_at.as_ref();
    let ended = ended.and_then(|ended| Instant::parse(ended.as_str()));
    Executors {
        outcome,
        refreshed: has_looked && ended.is_some_and(|ended| ended >= since),
    }
}
