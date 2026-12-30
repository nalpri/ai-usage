//! Whether a review may begin, as far as its session, the declarations and what was observed say. The sentences and their
//! order are those of `decideReviewLaunch` in `packages/report-core`.
//!
//! Nothing here allows a review by itself: [`policy`](super::policy) comes after it.

use std::fmt;
use std::path::{Path, PathBuf};
use std::ptr;

use ai_usage_control::command::ReviewTarget;
use ai_usage_control::output::{AttemptRefusal, Refused};
use ai_usage_control::routing::{IdentityState, RecommendationKind};
use ai_usage_domain::executor::ExecutorHarness;
use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_output::sha256_hex;
use ai_usage_domain::text::{cut, is_blank, is_longer};
use ai_usage_work::delegation::request::ACTION;
use ai_usage_work::routing::candidates::{Candidate, Known, candidates};
use ai_usage_work::routing::declarations::{Declaration, DeclaredTarget};
use ai_usage_work::routing::evaluation::evaluate;
use ai_usage_work::routing::recommendation::Recommendation;
use ai_usage_work::routing::{Target, TargetKind};
use serde_json::{Map, Value, json};

/// In UTF-16 units, as every length of a text here.
const MAX_ID: usize = 512;
const MAX_PATH: usize = 4096;
const MAX_LABEL: usize = 256;
const MAX_REASON: usize = 512;
/// Of the checkouts that may be reviewed.
const MAX_TARGETS: usize = 32;
/// Of the processes that a sentence names.
const MAX_NAMED: usize = 4;

pub(super) type Refusal = Refused<AttemptRefusal>;

pub(super) fn refusal(reason: AttemptRefusal, message: impl Into<String>) -> Refusal {
    let message = message.into();
    Refused { message, reason }
}

/// Whether the rules can be asked about a machine of this name.
pub(super) fn is_machine_id(id: &str) -> bool {
    !id.chars().all(is_blank) && !is_longer(id, MAX_ID)
}

/// The checkout that a session leads to.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct NamedCheckout {
    /// What names it, in a word of the store.
    pub(super) origin: &'static str,
    pub(super) path: String,
}

impl NamedCheckout {
    /// From what the store knows of the session. The first place that is a path counts.
    pub(super) fn of(session: &Value) -> Option<Self> {
        let places = [
            (&session["desktop"]["worktreePath"], "desktop-worktree"),
            (&session["desktop"]["cwd"], "desktop-cwd"),
            (&session["session"]["sourcePath"], "served-session"),
        ];
        places.into_iter().find_map(|(place, origin)| {
            let path = plain_path(place.as_str()?)?;
            Some(Self { origin, path })
        })
    }
}

/// An absolute path without the slashes that say nothing. One with `.` or `..` is none, because whether it may be reviewed
/// is told from its text.
fn plain_path(text: &str) -> Option<String> {
    let parts: Vec<&str> = text.split('/').filter(|part| !part.is_empty()).collect();
    let is_plain =
        text.starts_with('/') && is_shown(text, MAX_PATH) && parts.iter().all(|part| !matches!(*part, "." | ".."));
    is_plain.then(|| format!("/{}", parts.join("/")))
}

fn is_shown(text: &str, maximum: usize) -> bool {
    !text.chars().all(is_blank) && !is_longer(text, maximum) && !text.chars().any(char::is_control)
}

/// Tells the review of a session from any other one, so that asking for it again finds it.
pub(super) fn idempotency_key(machine_id: &str, session: &ReviewTarget, checkout: Option<&NamedCheckout>) -> String {
    let path = checkout.map_or("", |checkout| checkout.path.as_str());
    sha256_hex(&[machine_id, ACTION, &session.harness, &session.source_session_id, path].join("|"))
}

/// The directories that may be reviewed with everything below them, from `routing.reviewTargets`. A wrong entry is left
/// out alone.
///
/// So is a path with U+FFFD, which is also what half of a character reads as: it may name another directory than the one
/// that was meant.
pub(super) fn review_targets(entries: &[Value]) -> Vec<PathBuf> {
    entries.iter().take(MAX_TARGETS).filter_map(review_target).collect()
}

fn review_target(entry: &Value) -> Option<PathBuf> {
    let entry = entry.as_object()?;
    let is_known = entry.keys().all(|name| name == "checkoutPath" || name == "label");
    let is_labelled = match entry.get("label") {
        None | Some(Value::Null) => true,
        Some(label) => label.as_str().is_some_and(|label| is_shown(label, MAX_LABEL)),
    };
    let path = entry.get("checkoutPath")?.as_str()?;
    let is_whole = !path.contains(char::REPLACEMENT_CHARACTER);
    let path = plain_path(path).filter(|_| is_known && is_labelled && is_whole)?;
    Some(PathBuf::from(path))
}

/// A lost review that still holds its place, and what looking for its process gave.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct Unresolved {
    pub(super) attempt_id: String,
    /// When contact with it was lost.
    pub(super) lost_at: Option<String>,
    /// What its process would be found by.
    pub(super) marker: Option<String>,
    /// The processes that carry it. `None` when nobody can say whether there is one.
    pub(super) pids: Option<Vec<u32>>,
}

impl fmt::Display for Unresolved {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        const DECLARE: &str = "If no such review is still running, use “Declare the review ended” on that attempt in the \
                               Work view: the release is recorded as your declaration, with its time; nothing is stopped \
                               or adopted, and the engine never assumes an end from age.";
        write!(formatter, "attempt {} lost contact", self.attempt_id)?;
        if let Some(lost_at) = &self.lost_at {
            write!(formatter, " at {lost_at}")?;
        }
        match (&self.pids, &self.marker) {
            (Some(pids), marker) => {
                formatter.write_str(", and a process carrying ")?;
                match marker {
                    Some(marker) => write!(formatter, "--session-id {marker}")?,
                    None => formatter.write_str("its launch marker")?,
                }
                write!(
                    formatter,
                    " still runs (pid {}). The engine neither adopts nor stops a process it no longer owns: end that review \
                     in the harness; a review is accepted again once no process carries that marker.",
                    named(pids)
                )
            }
            (None, None) => write!(
                formatter,
                ", and no independently verifiable process marker is available for this harness, so its end cannot be \
                 established. {DECLARE}"
            ),
            (None, Some(_)) => write!(
                formatter,
                ", and this machine offers no process listing the engine can read, so it cannot tell whether its harness \
                 process still runs. {DECLARE}"
            ),
        }
    }
}

impl Unresolved {
    pub(super) fn refusal(&self) -> Refusal {
        let message = cut(&self.to_string(), MAX_REASON).into_owned();
        refusal(AttemptRefusal::AttemptUnresolved, message)
    }
}

/// The first processes of a list, as a sentence names them.
pub(super) fn named(pids: &[u32]) -> String {
    let pids: Vec<String> = pids.iter().take(MAX_NAMED).map(u32::to_string).collect();
    pids.join(", ")
}

/// What a decision rests on.
#[derive(Clone, Copy)]
pub(super) struct Question<'a> {
    pub(super) candidate_id: &'a str,
    pub(super) checkout: Option<&'a NamedCheckout>,
    /// Of the clients, the last observation of each.
    pub(super) known: Known<'a>,
    /// A review of the same session that goes on under another identity, such as another checkout.
    pub(super) live_attempt: Option<&'a str>,
    pub(super) review_targets: &'a [PathBuf],
    pub(super) target: &'a Target,
    pub(super) unresolved: Option<&'a Unresolved>,
}

/// Whom a review is asked of, and where.
#[derive(Clone, Debug)]
pub(super) struct Chosen {
    /// As the session names it.
    pub(super) checkout: String,
    pub(super) declaration: Declaration,
    /// One of those that the account declares. `None` is whatever the client takes by itself.
    pub(super) model: Option<String>,
}

/// Tells the first thing that stands in the way, from what lasts longest to what may be over in a moment.
pub(super) fn decide(question: Question<'_>) -> Result<Chosen, Refusal> {
    use AttemptRefusal::{
        AttemptAlreadyLive, ExecutorUnavailable, NoDeclaration, RecommendationNotReal, TargetNotAllowed,
    };
    let Question {
        candidate_id,
        checkout,
        known,
        target,
        ..
    } = question;
    let machine = &target.machine_id;
    if let Some(attempt) = question.live_attempt {
        let message = format!("a review is already running (attempt {attempt}); wait for it to end");
        return Err(refusal(AttemptAlreadyLive, message));
    }
    if let Some(unresolved) = question.unresolved {
        return Err(unresolved.refusal());
    }
    if !known
        .declarations
        .iter()
        .any(|declaration| declaration.machine_id == *machine)
    {
        let message =
            format!("no routing.executors[] declaration exists for machine {machine}; add one before launching");
        return Err(refusal(NoDeclaration, message));
    }
    let candidates = candidates(known, target);
    let candidate = candidates.iter().find(|candidate| candidate.id == candidate_id);
    let Some((candidate, declaration)) = candidate.and_then(|candidate| Some((candidate, candidate.declaration?)))
    else {
        let message = format!("candidate {candidate_id} is not a declared executor on machine {machine}");
        return Err(refusal(NoDeclaration, message));
    };
    let is_confirmed = candidate.identity.state == IdentityState::Confirmed && candidate.model.is_some();
    if candidate.harness == ExecutorHarness::Codex && !is_confirmed {
        let message = "Codex needs a confirmed account fingerprint and an explicit model before launch";
        return Err(refusal(ExecutorUnavailable, message));
    }
    let Some(NamedCheckout { path, .. }) = checkout else {
        let message = "the target session names no checkout (no Desktop worktree or cwd, no served session path); nothing \
                       to review";
        return Err(refusal(TargetNotAllowed, message));
    };
    if !question
        .review_targets
        .iter()
        .any(|admitted| Path::new(path).starts_with(admitted))
    {
        return Err(refusal(
            TargetNotAllowed,
            format!("add routing.reviewTargets for {path}"),
        ));
    }
    if let Some(availability) = why_not_available(candidate, known.now) {
        let message = format!(
            "the {} CLI is not observed available on machine {machine} ({availability})",
            candidate.harness.as_str()
        );
        return Err(refusal(ExecutorUnavailable, message));
    }
    let evaluations = evaluate(&candidates, target, known.now).unwrap_or_default();
    let eligible = || {
        let judged = candidates.iter().zip(&evaluations);
        judged
            .filter(|(_, evaluation)| evaluation.is_eligible())
            .map(|(candidate, _)| candidate)
    };
    if !eligible().any(|candidate| candidate.id == candidate_id) {
        let others: Vec<&Declaration> = eligible().filter_map(|candidate| candidate.declaration).collect();
        let message = match what_is_missing(known, target, &others) {
            Some(missing) => format!(
                "recommendation is conditional (missing: {missing}); a conditional simulation never permits a launch"
            ),
            None => "no real recommendation selects this candidate; see the missing facts and exclusions".to_owned(),
        };
        return Err(refusal(RecommendationNotReal, message));
    }
    Ok(Chosen {
        checkout: path.clone(),
        declaration: declaration.clone(),
        model: candidate.model.map(str::to_owned),
    })
}

/// Why the client of a route cannot be used now, in the word of the reference. A route only tells it by the sentence that
/// stands against it, so it is judged alone, for a session that is one.
fn why_not_available(candidate: &Candidate<'_>, now: Instant) -> Option<&'static str> {
    let any_session = Target {
        kind: TargetKind::Session {
            harness: "any".to_owned(),
            session_id: "any".to_owned(),
        },
        machine_id: candidate.machine_id.to_owned(),
        project: None,
    };
    let evaluations = evaluate(std::slice::from_ref(candidate), &any_session, now).unwrap_or_default();
    let stands_against = |sentence: &str| {
        let mut reasons = evaluations.iter().flat_map(|evaluation| &evaluation.exclusions);
        reasons.any(|reason| reason == sentence)
    };
    if stands_against("Candidate is unavailable.") {
        Some("unavailable")
    } else if stands_against("Candidate availability is not established.") {
        Some("unknown")
    } else {
        None
    }
}

/// The one fact that is missing so that some route could be taken. The routes of `others` could be, and were not asked
/// for: they are forbidden here, since the recommendation would only name one of them.
fn what_is_missing(known: Known<'_>, target: &Target, others: &[&Declaration]) -> Option<String> {
    let is_other = |declaration: &Declaration| others.iter().any(|other| ptr::eq(*other, declaration));
    let declarations: Vec<Declaration> = known
        .declarations
        .iter()
        .map(|declaration| Declaration {
            is_allowed: declaration.is_allowed && !is_other(declaration),
            ..declaration.clone()
        })
        .collect();
    let known = Known {
        declarations: &declarations,
        ..known
    };
    let assessed = Recommendation::of(known, target).assess();
    assessed
        .missing
        .filter(|_| assessed.kind == RecommendationKind::Conditional)
}

/// A declaration as it is stored beside the review that it allowed.
pub(super) fn snapshot(declaration: &Declaration) -> Value {
    let mut snapshot = Map::new();
    let mut add = |name: &str, value: Value| drop(snapshot.insert(name.to_owned(), value));
    if let Some(fingerprint) = &declaration.account_fingerprint {
        add("accountFingerprint", json!(fingerprint));
    }
    add("accountScope", json!(declaration.account_scope));
    if !declaration.alternate_models.is_empty() {
        add("alternateModels", json!(declaration.alternate_models));
    }
    add(
        "authorization",
        json!(if declaration.is_allowed { "allowed" } else { "forbidden" }),
    );
    add(
        "capabilities",
        if declaration.can_review {
            json!([ACTION])
        } else {
            json!([])
        },
    );
    add("declaredAt", json!(declaration.declared_at));
    add("effort", json!(declaration.effort));
    add("harness", json!(declaration.harness));
    add("machineId", json!(declaration.machine_id));
    add("model", json!(declaration.model));
    add("quality", json!("review-capable"));
    add(
        "subscription",
        json!(if declaration.is_subscription { "verified" } else { "api" }),
    );
    let targets = declaration.targets.iter().map(|target| match target {
        DeclaredTarget::AnyLocalSession => json!({ "kind": "any-local-session" }),
        DeclaredTarget::Project(project) => json!({ "kind": "project", "projectLabel": project }),
    });
    add("targets", targets.collect());
    Value::Object(snapshot)
}

#[cfg(test)]
mod tests {
    use std::sync::LazyLock;

    use ai_usage_domain::executor::{AuthState, ExecutorObservation, ObservationOutcome};
    use ai_usage_domain::json_input;
    use ai_usage_domain::json_output::stringify;
    use ai_usage_domain::quota::observation::QuotaState;
    use ai_usage_domain::quota::status::{ProviderStatus, ProviderStatusSource};
    use ai_usage_domain::quota::window::{QuotaWindow, QuotaWindowScope};
    use ai_usage_work::issues::Here;
    use jiff::tz::TimeZone;

    use super::*;

    /// What the TypeScript application says, from `make-review-decisions.js`.
    static REFERENCE: LazyLock<Value> =
        LazyLock::new(|| serde_json::from_str(include_str!("../../tests/golden/review-decisions.json")).unwrap());

    const HERE: &str = "machine-one";

    fn each<T>(list: &Value, read: impl FnMut(&Value) -> T) -> Vec<T> {
        list.as_array().unwrap().iter().map(read).collect()
    }

    fn text(value: &Value) -> Option<String> {
        value.as_str().map(str::to_owned)
    }

    fn one(value: &Value) -> String {
        text(value).unwrap()
    }

    fn instant(value: &Value) -> Instant {
        Instant::parse(value.as_str().unwrap()).unwrap()
    }

    fn observation(value: &Value, harness: ExecutorHarness) -> ExecutorObservation {
        ExecutorObservation {
            account_fingerprint: text(&value["accountFingerprint"]),
            auth_evidence: one(&value["authEvidence"]),
            auth_method: text(&value["authMethod"]),
            auth_state: AuthState::parse(&one(&value["authState"])).unwrap(),
            binary_path: text(&value["binaryPath"]),
            harness,
            machine_id: one(&value["machineId"]),
            observed_at: instant(&value["observedAt"]),
            outcome: ObservationOutcome::parse(&one(&value["outcome"])).unwrap(),
            version: text(&value["version"]),
        }
    }

    fn status(value: &Value, key: String) -> ProviderStatus {
        ProviderStatus {
            generated_at: one(&value["generatedAt"]),
            key,
            label: one(&value["label"]),
            machine_id: one(&value["machineId"]),
            machine_label: text(&value["machineLabel"]),
            plan: text(&value["plan"]),
            reset_credits: None,
            reset_credits_available: None,
            source: ProviderStatusSource::parse(&one(&value["source"])).unwrap(),
            state: QuotaState::parse(&one(&value["state"])).unwrap(),
            windows: each(&value["windows"], |window| QuotaWindow {
                blocked: window["blocked"] == true,
                group: text(&window["group"]),
                id: one(&window["id"]),
                label: one(&window["label"]),
                limit_seconds: window["limitSeconds"].as_f64(),
                remaining_percent: window["remainingPercent"].as_f64(),
                resets_at: text(&window["resetsAt"]),
                scope: QuotaWindowScope::parse(&one(&window["scope"])).unwrap(),
                used_percent: window["usedPercent"].as_f64(),
            }),
        }
    }

    /// What the settings, the observations and the readings of the limits say of one route and of another account.
    struct Sources {
        candidate_id: String,
        declarations: Vec<Declaration>,
        executors: Vec<ExecutorObservation>,
        quotas: Vec<ProviderStatus>,
    }

    impl Sources {
        fn of(route: &Value, seen: &Value, limits: &Value, other: &Value) -> Self {
            let declaration = &route[0];
            let name = declaration["harness"].as_str().unwrap();
            let (harness, provider) = match name {
                "codex" => (ExecutorHarness::Codex, "codex"),
                "claude-code" => (ExecutorHarness::ClaudeCode, "claude"),
                // No client that could be seen, and no limits that would be anybody's.
                name => (ExecutorHarness::ClaudeCode, name),
            };
            let mut entries = vec![declaration.clone()];
            let mut quotas = Vec::new();
            let account = |scope: &Value| format!("{provider}:{}", scope.as_str().unwrap());
            if limits.is_object() {
                quotas.push(status(limits, account(&declaration["accountScope"])));
            }
            if other.is_object() {
                let mut besides = REFERENCE["routes"][0][0].clone();
                besides["accountScope"] = other["accountScope"].clone();
                besides["harness"] = declaration["harness"].clone();
                if other["authorization"].is_string() {
                    besides["authorization"] = other["authorization"].clone();
                }
                entries.push(besides);
                if other["limits"].is_object() {
                    quotas.push(status(&other["limits"], account(&other["accountScope"])));
                }
            }
            let here = Here {
                machine: Some(HERE),
                zone: &TimeZone::UTC,
            };
            let machine = declaration["machineId"].as_str().unwrap_or(HERE);
            let id = stringify(&json!([machine, name, declaration["accountScope"]]));
            Self {
                candidate_id: format!("declared:{id}{}", route[1].as_str().unwrap()),
                declarations: Declaration::read_all(&entries, here).0,
                executors: seen
                    .is_object()
                    .then(|| observation(seen, harness))
                    .into_iter()
                    .filter(|_| name == harness.as_str())
                    .collect(),
                quotas,
            }
        }

        fn known(&self) -> Known<'_> {
            Known {
                declarations: &self.declarations,
                executors: &self.executors,
                now: instant(&REFERENCE["now"]),
                quotas: &self.quotas,
            }
        }
    }

    fn session(value: &Value) -> Target {
        Target {
            kind: TargetKind::Session {
                harness: one(&value["harness"]),
                session_id: one(&value["sourceSessionId"]),
            },
            machine_id: one(&value["machineId"]),
            project: text(&value["projectLabel"]),
        }
    }

    /// How a request ends, in the text of the reference.
    fn ends(question: Question<'_>) -> String {
        match decide(question) {
            Ok(chosen) => {
                let allowed = json!([chosen.model, chosen.checkout, snapshot(&chosen.declaration)]);
                format!("allowed {}", stringify(&allowed))
            }
            Err(Refused { message, reason }) => format!("{reason}: {message}"),
        }
    }

    #[test]
    fn a_request_ends_as_in_the_reference_whatever_is_known() {
        let list = |name: &str| REFERENCE[name].as_array().unwrap();
        let checkout = NamedCheckout {
            origin: "desktop-cwd",
            path: "/work/checkout".to_owned(),
        };
        let (target, reviewed) = (session(&REFERENCE["target"]), [PathBuf::from("/work")]);
        let mut asked = list("asked").iter();
        for route in list("routes") {
            for seen in list("observations") {
                for limits in list("limits") {
                    for other in list("others") {
                        let sources = Sources::of(route, seen, limits, other);
                        let found = ends(Question {
                            candidate_id: &sources.candidate_id,
                            checkout: Some(&checkout),
                            known: sources.known(),
                            live_attempt: None,
                            review_targets: &reviewed,
                            target: &target,
                            unresolved: None,
                        });
                        let expected = usize::try_from(asked.next().unwrap().as_u64().unwrap()).unwrap();
                        assert_eq!(found, REFERENCE["told"][expected], "{route} {seen} {limits} {other}");
                    }
                }
            }
        }
        assert!(asked.next().is_none());
    }

    #[test]
    fn the_first_thing_in_the_way_is_told_in_the_words_of_the_reference() {
        let unresolved = |lost: &Value| Unresolved {
            attempt_id: one(&lost["attemptId"]),
            lost_at: text(&lost["lostAt"]),
            marker: text(&lost["launchSessionId"]),
            pids: (lost["evidence"] == "process-running")
                .then(|| each(&lost["pids"], |pid| u32::try_from(pid.as_u64().unwrap()).unwrap())),
        };
        let nothing = Value::Null;
        let sources = Sources::of(
            &REFERENCE["routes"][1],
            &REFERENCE["observations"][0],
            &REFERENCE["limits"][0],
            &nothing,
        );
        for case in REFERENCE["single"].as_array().unwrap() {
            let changed = |name: &str| case[0].get(name);
            let checkout = match changed("checkout") {
                Some(Value::Null) => None,
                changed => Some(changed.map_or_else(|| "/work/checkout".to_owned(), |to| one(&to["checkoutPath"]))),
            };
            let checkout = checkout.map(|path| NamedCheckout {
                origin: "desktop-cwd",
                path,
            });
            let live = changed("otherLiveAttempt").map(|live| one(&live["attemptId"]));
            let candidate = changed("candidateId").map(one);
            let lost = changed("unresolvedAttempt").map(unresolved);
            let reviewed = [PathBuf::from("/work")];
            let found = ends(Question {
                candidate_id: candidate.as_deref().unwrap_or(&sources.candidate_id),
                checkout: checkout.as_ref(),
                known: sources.known(),
                live_attempt: live.as_deref(),
                review_targets: if changed("reviewTargets").is_some() {
                    &[]
                } else {
                    &reviewed
                },
                target: &session(changed("target").unwrap_or(&REFERENCE["target"])),
                unresolved: lost.as_ref(),
            });
            let expected = usize::try_from(case[1].as_u64().unwrap()).unwrap();
            assert_eq!(found, REFERENCE["told"][expected], "{}", case[0]);
        }
    }

    /// Two requests are the same when their numbers are, whichever application made them.
    #[test]
    fn a_session_leads_to_the_checkout_and_the_key_of_the_reference() {
        let session = ReviewTarget {
            desktop_session_id: Some("another".to_owned()),
            harness: "claude".to_owned(),
            source_session_id: "cli-1".to_owned(),
        };
        for case in REFERENCE["places"].as_array().unwrap() {
            let checkout = NamedCheckout::of(&case[0]);
            let found = checkout
                .as_ref()
                .map(|checkout| json!({ "checkoutPath": checkout.path, "origin": checkout.origin }));
            assert_eq!(json!(found), case[1], "{}", case[0]);
            assert_eq!(
                idempotency_key(HERE, &session, checkout.as_ref()),
                case[2],
                "{}",
                case[0]
            );
        }
    }

    #[test]
    fn the_settings_let_the_same_checkouts_be_reviewed_as_in_the_reference() {
        let reviewed = each(&REFERENCE["reviewed"], one);
        for case in REFERENCE["admitted"].as_array().unwrap() {
            let targets = review_targets(case[0].as_array().unwrap());
            let found = reviewed
                .iter()
                .filter(|checkout| targets.iter().any(|admitted| Path::new(checkout).starts_with(admitted)));
            assert_eq!(json!(found.collect::<Vec<_>>()), case[1], "{}", case[0]);
        }
    }

    /// The reference keeps half of a character, which is the name of no directory. Here it reads as a sign that can be in
    /// the name of one.
    #[test]
    fn a_name_that_is_not_whole_lets_nothing_be_reviewed() {
        for name in [r"\ud800", r"\udfff", r"\ufffd", "\u{fffd}"] {
            let entries = format!(r#"[{{ "checkoutPath": "/work/{name}" }}, {{ "checkoutPath": "/work/other" }}]"#);
            let entries: Vec<Value> = json_input::from_str(&entries).unwrap();
            assert_eq!(review_targets(&entries), [PathBuf::from("/work/other")]);
        }
    }

    #[test]
    fn a_machine_has_a_name_that_the_rules_can_hold() {
        for (name, is_one) in [
            ("machine-one".to_owned(), true),
            ("é".repeat(MAX_ID), true),
            ("é".repeat(MAX_ID + 1), false),
            (String::new(), false),
            (" \u{feff}".to_owned(), false),
        ] {
            assert_eq!(is_machine_id(&name), is_one, "{name}");
        }
    }
}
