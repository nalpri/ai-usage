//! The routes of a review and of a delegation, a choice among them, what a reviewer is told and what its answer is worth,
//! as the TypeScript application has them.
//!
//! `golden/make-delegation-routes.js` made the documents and what came of them.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

mod vectors;
#[path = "delegation/views.rs"]
mod views;

use ai_usage_control::command::QualificationPurpose;
use ai_usage_control::output::JobRefusal;
use ai_usage_control::routing::{Executors, ExecutorsOutcome};
use ai_usage_domain::delegation::{FileCoverage, FrozenBase, RouteBlocker};
use ai_usage_domain::executor::{AuthState, ExecutorHarness, ExecutorObservation, ObservationOutcome};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input::from_str;
use ai_usage_domain::quota::observation::{QuotaState, ResetCreditStatus};
use ai_usage_domain::quota::status::{ProviderResetCredit, ProviderStatus, ProviderStatusSource};
use ai_usage_domain::quota::window::{QuotaWindow, QuotaWindowScope};
use ai_usage_domain::text::utf16_order;
use ai_usage_domain::vocabulary::Vocabulary as _;
use ai_usage_work::delegation::prompt::Task;
use ai_usage_work::delegation::qualification::{
    AccountChange, Asked, Checkout, Controls, Decision, Qualification, Question, Refusal, Reservations,
    TargetReservation, decide,
};
use ai_usage_work::delegation::request::Request;
use ai_usage_work::delegation::result::{Output, output_schema};
use ai_usage_work::delegation::revision::{ExecutedFile, ExecutedScope, FrozenScope};
use ai_usage_work::delegation::selection::Selection;
use ai_usage_work::delegation::settings::Settings;
use ai_usage_work::issues::{Here, Issue};
use ai_usage_work::routing::candidates::{Known, candidates};
use ai_usage_work::routing::declarations::{Declaration, DeclaredTarget};
use ai_usage_work::routing::evaluation::evaluate;
use ai_usage_work::routing::recommendation::Recommendation;
use ai_usage_work::routing::review_targets::ReviewTarget;
use ai_usage_work::routing::{Target, TargetKind};
use jiff::tz::TimeZone;
use serde_json::{Value, json};
use vectors::one;

const MACHINE: &str = "machine-one";
const VECTORS: &str = include_str!("golden/delegation-routes.json");

/// The sentences that keep a route from being taken, in the order in which they are told. `*` is what the facts put there.
/// A vector has each of them without any other.
const RULES: &[&str] = &[
    // Of the question.
    "Routing accepts at most 128 candidates; no subset was silently selected.",
    "The request must name one exact session or checkout and require a review-capable read-only review.",
    // Of any review.
    "Candidate identity is invalid or duplicated.",
    "Candidate machine cannot access this machine-scoped session.",
    "Read-only review is forbidden for this candidate.",
    "Authorization bound to a target is not established.",
    "Authorization belongs to a different target.",
    "API billing observed from the CLI sign-in contradicts the declared subscription; outside the subscription-only policy.",
    "API billing is outside the subscription-only policy.",
    "Candidate is unavailable.",
    "Candidate availability is not established.",
    "Read-only review capability is not established.",
    "Candidate evidence is dated after the reference time.",
    "Quota scope is attributed to multiple candidates; attribution is ambiguous.",
    "Account identity contradicts the declaration: the CLI reports account *.",
    "Account identity observation for the pinned account is not established.",
    "Account identity * is observed but not pinned by the declaration; nothing ties the signed-in account to this route.",
    "Quota observation is not established.",
    "Quota observation is invalid or exceeds the window budget.",
    "Valid quota observation time is not established.",
    "Quota observation is dated after the reference time.",
    "Quota provider does not match the candidate harness.",
    "Quota machine does not match the candidate machine.",
    "Known account scope for quota attribution is not established.",
    "Quota account scope does not match the candidate account.",
    "Quota source is not an observed provider or session-log reading.",
    "Quota observation is partial; current capacity is not established.",
    "Quota observation is auth-required; current capacity is not established.",
    "Quota observation is unsupported; current capacity is not established.",
    "Quota observation is stale; current capacity is not established.",
    "Quota observation is error; current capacity is not established.",
    "Usable quota windows is not established.",
    "Quota observation contains duplicate window identities.",
    "Quota window * applicability to this model is not established.",
    "Quota window * capacity is not established.",
    "Quota window * is exhausted or blocked.",
    "Quota window * has contradictory used and remaining percentages.",
    "Quota window * reset time is not established.",
    "Quota window * has crossed its observed reset; a new observation is required.",
    // Of a delegation, before any route is looked at.
    "Checkout * (or an ancestor) to routing.reviewTargets in the home config.",
    "The resolved checkout path is not canonical *",
    "*; follow it with delegation status instead of starting another.",
    "*; follow it in the Work view instead of starting another.",
    // Of a route of a delegation.
    "Declare the context (professional or personal) of this route in Delegation › Routes",
    "Forbidden by rule *",
    "Outside the restriction of rule *",
    "Incompatible rules *: no route satisfies both restrictions",
    "Policy requires an observed account identity; this route's identity is *.",
    "Quota window *% reserve.",
    "Quota observed *; a new quota observation is required.",
    "Pool * reserving job(s); the limit is *.",
    "The retry chain of * attempt(s); the limit is *.",
    // Of a choice.
    "No qualification * is known on this machine; qualify first.",
    "The cited qualification was a simulation; a launch needs a qualification made for delegation.",
    "The cited qualification was made for another request or is not the one the selection names.",
    "The cited qualification expired at *; qualify again.",
    "Route * was not offered by the cited qualification.",
    "The routing or delegation configuration changed since the qualification; qualify again.",
    "The revisions no longer resolve to the frozen scope of the qualification; qualify again.",
    "Route * is no longer listed for this request.",
    "Route * is no longer admissible: *",
];
/// Those that always come with others, in the TypeScript application as well. A machine without an id is another one than
/// the target's. An account that nobody declared lacks everything that a declaration says. The words about where a route
/// comes from are only too long, and its date is only missing, with the date of the limits. A fact that is not settled
/// has a sentence of the review before it.
const RULES_WITH_OTHERS: &[&str] = &[
    "Candidate machine is not established.",
    "Review authorization is not established.",
    "Verified subscription billing is not established.",
    "Review-capable quality is not established.",
    "Candidate evidence source is not established.",
    "Candidate evidence observation time is not established.",
    "Missing or stale: *.",
    "Not declared in routing.executors[]; a quota observation alone never authorizes.",
];

#[test]
fn what_the_vectors_hold_comes_out_alike() {
    vectors::compare(VECTORS, read);
}

#[test]
fn a_vector_has_each_rule_by_itself() {
    let vectors = vectors::all(VECTORS);
    let told: Vec<Vec<&str>> = vectors.iter().flat_map(|vector| sentences(&vector.expected)).collect();
    let of_rule = |rule: &str| {
        let pattern = regex::escape(rule).replace(r"\*", ".*");
        regex::Regex::new(&format!("(?s)^{pattern}$")).unwrap()
    };
    let is_alone = |rule: &str| {
        let rule = of_rule(rule);
        let mut told = told.iter().filter(|told| !told.is_empty());
        told.any(|told| told.iter().all(|sentence| rule.is_match(sentence)))
    };
    let missing: Vec<&&str> = RULES.iter().filter(|rule| !is_alone(rule)).collect();
    assert!(missing.is_empty(), "without a vector: {missing:#?}");
    for rule in RULES_WITH_OTHERS {
        let rule = of_rule(rule);
        assert!(told.iter().flatten().any(|sentence| rule.is_match(sentence)), "{rule}");
    }

    let of_kind = |kind: &'static str| vectors.iter().filter(move |vector| vector.kind == kind);
    let blockers: Vec<&Value> = of_kind("qualification")
        .flat_map(|vector| vector.expected["routes"].as_array().unwrap())
        .map(|route| &route["blockers"])
        .collect();
    for blocker in RouteBlocker::ALL {
        // An account that is not tied to the route is not settled either.
        let expected = if matches!(blocker, RouteBlocker::Identity | RouteBlocker::UnsettledFact) {
            json!(["identity", "unsettled-fact"])
        } else {
            json!([blocker])
        };
        assert!(blockers.contains(&&expected), "{expected}");
    }
    for reason in [
        "attempts-exhausted",
        "checkout-not-admitted",
        "identity-changed",
        "pool-busy",
        "scope-unavailable",
    ] {
        assert!(
            of_kind("decision").any(|vector| vector.expected["reason"] == reason),
            "{reason}"
        );
    }
    assert!(of_kind("decision").any(|vector| vector.expected["kind"] == "abstained"));
}

/// The sentences against each thing that a result tells of.
fn sentences(result: &Value) -> Vec<Vec<&str>> {
    match result {
        Value::Array(items) => items.iter().flat_map(sentences).collect(),
        Value::Object(members) => {
            let each = members.iter().flat_map(|(name, value)| match (name.as_str(), value) {
                ("exclusionReasons" | "exclusions" | "reasons", Value::Array(list)) => {
                    vec![list.iter().filter_map(Value::as_str).collect()]
                }
                ("message" | "refused", Value::String(sentence)) => vec![vec![sentence.as_str()]],
                _ => sentences(value),
            });
            each.collect()
        }
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => Vec::new(),
    }
}

/// The document of a kind that nothing is wrong with, which is the first one.
fn sound(kind: &str) -> Value {
    let vector = vectors::all(VECTORS).into_iter().find(|vector| vector.kind == kind);
    vector.unwrap().document
}

#[test]
fn what_is_allowed_for_one_target_is_not_for_another() {
    let mut question = sound("evaluation");
    assert_eq!(evaluation(&question)[0]["eligible"], true);
    let is_refused = |question: &Value| {
        let reasons = evaluation(question)[0]["exclusionReasons"].take();
        assert_eq!(
            reasons,
            json!(["Authorization belongs to a different target."]),
            "{question}"
        );
    };
    question["asked"]["checkoutPath"] = json!("/home/operator/projects/beta");
    is_refused(&question);
    // A session never admits a checkout, and the reverse.
    let session = json!({ "harness": "codex", "kind": "session", "machineId": MACHINE, "sourceSessionId": "one" });
    question["asked"] = question["target"].clone();
    question["target"] = session;
    is_refused(&question);
    question["asked"] = question["target"].clone();
    question["target"] = sound("evaluation")["target"].clone();
    is_refused(&question);
}

#[test]
fn a_checkout_has_an_absolute_path_that_is_written_in_one_way() {
    let mut question = sound("evaluation");
    let sources = Sources::of(&question);
    let known = sources.known(instant(&question["now"]));
    let mut ask = |path: &str| {
        question["target"]["checkoutPath"] = json!(path);
        Recommendation::of(known, &target(&question["target"]))
    };
    let chosen = ask("/home/operator/projects/alpha").chosen().unwrap().id.clone();
    for path in ["relative/path", "/trailing/", "/double//slash", "/with/../parent", ""] {
        let recommendation = ask(path);
        assert!(recommendation.chosen().is_none(), "{path}");
        assert_eq!(recommendation.route(&chosen).unwrap().1, None, "{path}");
        let reasons = recommendation.reasons().join(" ");
        assert!(reasons.contains("exact session or checkout"), "{path}: {reasons}");
    }
}

#[test]
fn a_choice_begins_for_its_own_request_and_in_its_time() {
    let document = sound("decision");
    let (cited, fresh) = (qualify(&document["cited"]), qualify(&document["fresh"]));
    let selection = Selection::read(&document["selection"]).unwrap();
    let decided = |digest: &str, now: &str| match decide(&selection, Some(&cited), &fresh, digest, instant(&json!(now)))
    {
        Decision::Abstained => panic!("nobody abstained"),
        Decision::Allowed(_) => None,
        Decision::Refused(refusal) => Some(refusal.reason),
    };
    let digest = &cited.request.digest;
    assert_eq!(cited.valid_until.to_string(), "2026-10-21T12:10:00.000Z");
    assert_eq!(decided(digest, "2026-10-21T12:05:00.000Z"), None);
    assert_eq!(decided(digest, "2026-10-21T12:10:00.000Z"), None);
    assert_eq!(
        decided(digest, "2026-10-21T12:10:00.001Z"),
        Some(JobRefusal::QualificationExpired)
    );
    assert_eq!(
        decided(&"b".repeat(64), "2026-10-21T12:05:00.000Z"),
        Some(JobRefusal::QualificationMismatch)
    );
}

/// Half of a character reads as U+FFFD, and so does the one that the TypeScript application tells apart from it.
const CUT: [&str; 4] = [r"\ud800", r"\udc00x", r"\ufffd", "\u{fffd}"];
const ROUTE: &str = r#"{"accountScope":"work","context":"professional","harness":"claude-code"}"#;

fn settings_of(section: &str) -> (Settings, Vec<Issue>) {
    let zone = TimeZone::get("Europe/Paris").unwrap();
    let here = Here {
        machine: Some(MACHINE),
        zone: &zone,
    };
    Settings::read(Some(&from_str(section).unwrap()), here)
}

/// The account of the first declaration, with these texts in place of its name.
fn accounts_like(declaration: &Value, names: impl IntoIterator<Item = String>) -> Vec<Value> {
    let own = declaration.to_string();
    let like = |name: String| from_str(&own.replace("\"work\"", &format!("\"{name}\""))).unwrap();
    names.into_iter().map(like).collect()
}

/// Nobody knows which account a cut name means, or forbids.
#[test]
fn settings_with_a_name_that_was_cut_allow_no_account() {
    let mut question = sound("qualification");
    assert!(!qualify(&question).admissible_route_ids.is_empty());
    for cut in CUT {
        let named = ROUTE.replace("work", &format!("work{cut}"));
        let forbids = format!(r#"{{"id":"no","effect":"forbid","routes":{{"accountScopes":["work{cut}"]}}}}"#);
        let model = format!(
            r#"{{"id":"one","nativeId":"one{cut}","provider":"anthropic","declaredAt":"2026-10-01T00:00:00Z"}}"#
        );
        for section in [
            format!(r#"{{"routes":[{named}]}}"#),
            format!(r#"{{"routes":[{ROUTE}],"rules":[{forbids}]}}"#),
            format!(r#"{{"routes":[{ROUTE}],"models":[{model}]}}"#),
            format!(r#"{{"routes":[{ROUTE}],"preferences":{{"models":["one{cut}"]}}}}"#),
        ] {
            // With another text in its place it is read.
            let (settings, issues) = settings_of(&section.replace(cut, "x"));
            assert_eq!((settings.routes.len(), issues.len()), (1, 0), "{section}");
            let (settings, issues) = settings_of(&section);
            assert_eq!(settings, Settings::default(), "{section}");
            assert_eq!(issues.len(), 1, "{section}");
        }
        // With one of two accounts left out the limits would be taken for those of the other.
        let two = accounts_like(&question["declarations"][0], ["work".to_owned(), format!("work{cut}")]);
        let (declarations, issues) = declared(&two);
        assert_eq!((declarations.len(), issues.len()), (0, 1), "{cut}");
        // Two checkouts may have this name.
        let one = from_str(&format!(r#"{{"checkoutPath":"/one{cut}"}}"#)).unwrap();
        let (targets, issues) = ReviewTarget::read_all(&[one, json!({ "checkoutPath": "/two" })]);
        assert_eq!((targets.len(), issues.len()), (1, 1), "{cut}");
    }
    question["settings"] = json!({});
    assert!(qualify(&question).admissible_route_ids.is_empty());
}

/// The TypeScript application leaves these out for what else is wrong with them, and keeps the others.
#[test]
fn a_cut_name_has_no_say_in_what_is_left_out_anyway() {
    let many = |count: usize, last: &str| {
        let mut routes: Vec<_> = (0..count)
            .map(|number| ROUTE.replace("work", &format!("work-{number}")))
            .collect();
        routes.push(ROUTE.replace("work", last));
        routes.join(",")
    };
    let names = |count: usize, last: &str| {
        let mut names: Vec<_> = (0..count).map(|number| format!(r#""one-{number}""#)).collect();
        names.push(format!(r#""{last}""#));
        names.join(",")
    };
    let account = &sound("qualification")["declarations"][0];
    for cut in CUT {
        let sections = |last: &str| {
            let unknown = ROUTE.replace("work", last).replace('{', r#"{"other":1,"#);
            [
                format!(r#"{{"routes":[{}]}}"#, many(64, last)),
                format!(r#"{{"routes":[{ROUTE},{unknown}]}}"#),
                format!(r#"{{"routes":[{ROUTE}],"rules":[{{"id":"no {last}","effect":"forbid"}}]}}"#),
                format!(
                    r#"{{"routes":[{ROUTE}],"preferences":{{"models":[{}]}}}}"#,
                    names(64, last)
                ),
            ]
        };
        for (section, plain) in sections(&format!("last{cut}")).iter().zip(&sections("last")) {
            let (settings, issues) = settings_of(section);
            assert!(
                !settings.routes.is_empty() && issues.len() == 1,
                "{section}: {issues:?}"
            );
            assert_eq!((settings, issues), settings_of(plain), "{section}");
        }
        let last = format!("last{cut}");
        let beyond = accounts_like(
            account,
            (0..64).map(|number| format!("work-{number}")).chain([last.clone()]),
        );
        let (declarations, issues) = declared(&beyond);
        assert_eq!((declarations.len(), issues.len()), (64, 1), "{cut}");
        let mut two = accounts_like(account, ["work".to_owned(), "other".to_owned()]);
        two[1]["alternateModels"] = from_str(&format!("[{}]", names(8, &last))).unwrap();
        let (declarations, issues) = declared(&two);
        assert_eq!((declarations.len(), issues.len()), (1, 1), "{cut}");
    }
}

#[test]
fn a_cut_text_that_is_only_shown_is_shown() {
    for cut in CUT {
        let route = ROUTE.replace('{', &format!(r#"{{"label":"The {cut} account","#));
        let rule = format!(r#"{{"id":"no","effect":"forbid","description":"Not {cut} here"}}"#);
        let model = format!(
            r#"{{"id":"one","nativeId":"one","provider":"anthropic","declaredAt":"2026-10-01T00:00:00Z","note":"{cut}"}}"#
        );
        let section = format!(r#"{{"routes":[{route}],"rules":[{rule}],"models":[{model}]}}"#);
        let (settings, issues) = settings_of(&section);
        assert_eq!(issues, [], "{section}");
        assert_eq!(
            (settings.routes.len(), settings.rules.len(), settings.models.len()),
            (1, 1, 1)
        );
        let shown = from_str(&format!(r#"{{"checkoutPath":"/one","label":"The {cut} shop"}}"#)).unwrap();
        let (targets, issues) = ReviewTarget::read_all(&[shown]);
        assert_eq!((targets.len(), issues.len()), (1, 0), "{cut}");
        assert!(
            targets[0].admits("/one/below") && !targets[0].admits("/one-beside"),
            "{cut}"
        );
    }
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn other_documents_come_out_alike() {
    vectors::compare(&vectors::others("make-delegation-routes.js", "2000"), read);
}

fn read(kind: &str, document: &Value) -> Value {
    match kind {
        "declaration" => declaration(document),
        "decision" => decision(document),
        "evaluation" => evaluation(document),
        "output" => output(document),
        "prompt" => prompt(document),
        "qualification" => json!(qualify(document)),
        "routing" => routing(document),
        "schema" => output_schema(),
        _ => json!("nothing reads this"),
    }
}

fn declared(entries: &[Value]) -> (Vec<Declaration>, Vec<Issue>) {
    let zone = TimeZone::get("Europe/Paris").unwrap();
    let here = Here {
        machine: Some(MACHINE),
        zone: &zone,
    };
    Declaration::read_all(entries, here)
}

fn declaration(entry: &Value) -> Value {
    let (declarations, issues) = declared(std::slice::from_ref(entry));
    let declarations: Vec<_> = declarations.iter().map(written).collect();
    json!({ "declarations": declarations, "issues": issues })
}

/// With the words of the settings.
fn written(declaration: &Declaration) -> Value {
    let targets: Vec<_> = declaration
        .targets
        .iter()
        .map(|target| match target {
            DeclaredTarget::AnyLocalSession => json!({ "kind": "any-local-session" }),
            DeclaredTarget::Project(label) => json!({ "kind": "project", "projectLabel": label }),
        })
        .collect();
    let mut written = json!({
        "accountScope": declaration.account_scope,
        "authorization": if declaration.is_allowed { "allowed" } else { "forbidden" },
        "capabilities": if declaration.can_review { json!(["read-only-review"]) } else { json!([]) },
        "declaredAt": declaration.declared_at,
        "effort": declaration.effort,
        "harness": declaration.harness,
        "machineId": declaration.machine_id,
        "model": declaration.model,
        "quality": "review-capable",
        "subscription": if declaration.is_subscription { "verified" } else { "api" },
        "targets": targets,
    });
    if let Some(fingerprint) = &declaration.account_fingerprint {
        written["accountFingerprint"] = json!(fingerprint);
    }
    if !declaration.alternate_models.is_empty() {
        written["alternateModels"] = json!(declaration.alternate_models);
    }
    written
}

/// The sources of a question, read once.
struct Sources {
    declarations: Vec<Declaration>,
    executors: Vec<ExecutorObservation>,
    quotas: Vec<ProviderStatus>,
}

impl Sources {
    fn of(document: &Value) -> Self {
        // The settings leave out the second declaration of an account. Those of `besides` are read one by one, which keeps
        // them all.
        let besides = document["besides"].as_array().into_iter().flatten();
        let lists = [document["declarations"].as_array().unwrap().as_slice()].into_iter();
        let lists = lists.chain(besides.map(std::slice::from_ref));
        Self {
            declarations: lists.flat_map(|entries| declared(entries).0).collect(),
            executors: each(&document["executors"], observation),
            quotas: each(&document["providers"], status),
        }
    }

    fn known(&self, now: Instant) -> Known<'_> {
        Known {
            declarations: &self.declarations,
            executors: &self.executors,
            now,
            quotas: &self.quotas,
        }
    }
}

fn observation(value: &Value) -> ExecutorObservation {
    ExecutorObservation {
        account_fingerprint: text(&value["accountFingerprint"]),
        auth_evidence: one(&value["authEvidence"]),
        auth_method: text(&value["authMethod"]),
        auth_state: word(&value["authState"], AuthState::parse),
        binary_path: text(&value["binaryPath"]),
        harness: word(&value["harness"], ExecutorHarness::parse),
        machine_id: one(&value["machineId"]),
        observed_at: word(&value["observedAt"], Instant::parse),
        outcome: word(&value["outcome"], ObservationOutcome::parse),
        version: text(&value["version"]),
    }
}

fn status(value: &Value) -> ProviderStatus {
    ProviderStatus {
        generated_at: one(&value["generatedAt"]),
        key: one(&value["key"]),
        label: one(&value["label"]),
        machine_id: one(&value["machineId"]),
        machine_label: text(&value["machineLabel"]),
        plan: text(&value["plan"]),
        reset_credits_available: value["resetCreditsAvailable"].as_u64(),
        reset_credits: value["resetCredits"]
            .is_array()
            .then(|| each(&value["resetCredits"], reset_credit)),
        source: word(&value["source"], ProviderStatusSource::parse),
        state: word(&value["state"], QuotaState::parse),
        windows: each(&value["windows"], window),
    }
}

fn reset_credit(value: &Value) -> ProviderResetCredit {
    ProviderResetCredit {
        expires_at: text(&value["expiresAt"]),
        granted_at: text(&value["grantedAt"]),
        status: word(&value["status"], ResetCreditStatus::parse),
        days_left: None,
        title: "Saved reset",
    }
}

fn window(value: &Value) -> QuotaWindow {
    QuotaWindow {
        blocked: value["blocked"] == true,
        group: text(&value["group"]),
        id: one(&value["id"]),
        label: one(&value["label"]),
        limit_seconds: value["limitSeconds"].as_f64(),
        remaining_percent: value["remainingPercent"].as_f64(),
        resets_at: text(&value["resetsAt"]),
        scope: word(&value["scope"], QuotaWindowScope::parse),
        used_percent: value["usedPercent"].as_f64(),
    }
}

fn target(value: &Value) -> Target {
    Target {
        kind: if value["kind"] == "session" {
            TargetKind::Session {
                harness: one(&value["harness"]),
                session_id: one(&value["sourceSessionId"]),
            }
        } else {
            TargetKind::Checkout {
                path: one(&value["checkoutPath"]),
            }
        },
        machine_id: one(&value["machineId"]),
        project: text(&value["projectLabel"]),
    }
}

/// What stands against each route that is made for one target and asked for another. Some of them were altered in between.
fn evaluation(document: &Value) -> Value {
    let sources = Sources::of(document);
    let now = instant(&document["now"]);
    let altered = document["altered"].as_array().unwrap();
    let quotas = each(&document["altered"], |altered| {
        altered["quota"].is_object().then(|| status(&altered["quota"]))
    });
    let mut found = candidates(sources.known(now), &target(&document["target"]));
    for (altered, quota) in altered.iter().zip(&quotas) {
        let index = usize::try_from(count(&altered["index"])).unwrap();
        let Some(candidate) = found.get_mut(index) else {
            continue;
        };
        for (name, value) in altered.as_object().unwrap() {
            match name.as_str() {
                "accountScope" => candidate.account_scope = value.as_str(),
                "id" => {
                    candidate.id = one(value);
                    // An account that nobody declared goes by the id of its route.
                    if candidate.declaration.is_none() {
                        candidate.resource.clone_from(&candidate.id);
                    }
                }
                "machineId" => candidate.machine_id = value.as_str().unwrap(),
                "quota" => candidate.quota = quota.as_ref(),
                "resourceId" => candidate.resource = one(value),
                other => assert_eq!(other, "index"),
            }
        }
    }
    found.sort_by(|one, other| utf16_order(&one.id, &other.id));
    match evaluate(&found, &target(&document["asked"]), now) {
        Ok(evaluations) => found
            .iter()
            .zip(&evaluations)
            .map(|(candidate, evaluation)| {
                json!({
                    "candidateId": candidate.id,
                    "eligible": evaluation.is_eligible(),
                    "exclusionReasons": evaluation.exclusions,
                    "missingData": evaluation.missing,
                })
            })
            .collect(),
        Err(refusals) => json!({ "refused": refusals.join(" ") }),
    }
}

fn routing(document: &Value) -> Value {
    let sources = Sources::of(document);
    let executors = Executors {
        outcome: word(&document["outcome"]["outcome"], ExecutorsOutcome::parse),
        refreshed: document["outcome"]["refreshed"] == true,
    };
    let known = sources.known(instant(&document["now"]));
    json!(Recommendation::of(known, &target(&document["target"])).tell(executors))
}

fn qualify(document: &Value) -> Qualification {
    let sources = Sources::of(document);
    let zone = TimeZone::get("Europe/Paris").unwrap();
    let here = Here {
        machine: Some(MACHINE),
        zone: &zone,
    };
    let (settings, issues) = Settings::read(Some(&document["settings"]), here);
    assert_eq!(issues, []);
    let request = Request::read(&document["request"]).ok().unwrap();
    let digest = request.digest();
    let checkout = or_refusal(&document["checkout"], |checkout| Checkout {
        admitted_by: text(&checkout["admittedBy"]),
        path: one(&checkout["path"]),
        project_label: one(&checkout["projectLabel"]),
    });
    let scope = or_refusal(&document["scope"], frozen);
    let reservations = &document["reservations"];
    let target = &reservations["target"];
    Qualification::of(&Question {
        account_changes: &each(&document["accountChanges"], |change| AccountChange {
            changed_at: text(&change["changedAt"]).map(|at| Instant::parse(&at).unwrap()),
            harness: word(&change["harness"], ExecutorHarness::parse),
            machine_id: one(&change["machineId"]),
        }),
        catalog_revision: one(&document["catalogRevision"]),
        checkout: checkout.as_ref().map_err(Clone::clone),
        checkout_facts: &vectors::facts(&document["facts"]),
        controls: |harness| match harness {
            ExecutorHarness::ClaudeCode => Controls {
                controls: &["tools Read Grep Glob", "no settings"],
                limits: &["Files outside can be read"],
            },
            ExecutorHarness::Codex => Controls {
                controls: &["sandbox read-only"],
                limits: &[],
            },
        },
        known: sources.known(instant(&document["now"])),
        machine_id: MACHINE,
        policy_revision: one(&document["policyRevision"]),
        purpose: word(&document["purpose"], QualificationPurpose::parse),
        qualification_id: one(&document["qualificationId"]),
        request: Asked {
            digest: &digest,
            retry_of: request.retry_of.as_deref(),
            task_category: request.task_category,
        },
        reservations: &Reservations {
            attempts_in_chain: count(&reservations["attemptsInChain"]),
            live_by_pool: reservations["liveJobsByPool"]
                .as_object()
                .unwrap()
                .iter()
                .map(|(pool, live)| (pool.clone(), count(live)))
                .collect(),
            target: (!target.is_null()).then(|| TargetReservation {
                is_delegation: target["family"] == "delegation",
                message: one(&target["message"]),
            }),
        },
        scope: scope.as_ref().map_err(Clone::clone),
        settings: &settings,
    })
}

fn or_refusal<T>(value: &Value, read: fn(&Value) -> T) -> Result<T, Refusal> {
    if value["failure"].is_null() {
        return Ok(read(value));
    }
    Err(Refusal {
        message: one(&value["message"]),
        reason: word(&value["failure"], JobRefusal::parse),
    })
}

fn decision(document: &Value) -> Value {
    let cited = &document["cited"];
    let cited = (!cited.is_null()).then(|| qualify(cited));
    let fresh = qualify(&document["fresh"]);
    let digest = Request::read(&document["request"]).ok().unwrap().digest();
    let selection = Selection::read(&document["selection"]).unwrap();
    decision_value(decide(
        &selection,
        cited.as_ref(),
        &fresh,
        &digest,
        instant(&document["now"]),
    ))
}

fn decision_value(decision: Decision) -> Value {
    match decision {
        Decision::Abstained => json!({ "kind": "abstained" }),
        Decision::Allowed(route) => json!({ "kind": "allowed", "route": route }),
        Decision::Refused(Refusal { message, reason }) => {
            json!({ "kind": "refused", "message": message, "reason": reason })
        }
    }
}

fn frozen(scope: &Value) -> FrozenScope {
    FrozenScope {
        base: word(&scope["base"], FrozenBase::parse),
        base_ref: text(&scope["baseRef"]),
        base_sha: one(&scope["baseSha"]),
        commit_count: scope["commitCount"].as_u64().unwrap(),
        head_ref: one(&scope["headRef"]),
        head_sha: one(&scope["headSha"]),
    }
}

fn prompt(document: &Value) -> Value {
    let request = Request::read(&document["request"]).ok().unwrap();
    let executed = &document["executed"];
    let task = Task {
        executed: &ExecutedScope {
            file_count: executed["fileCount"].as_u64().unwrap(),
            files: each(&executed["files"], |file| ExecutedFile {
                coverage: word(&file["coverage"], FileCoverage::parse),
                path: one(&file["path"]),
            }),
            included_bytes: executed["includedBytes"].as_u64().unwrap(),
            is_truncated: executed["truncated"] == true,
            is_working_tree_dirty: executed["workingTreeDirty"] == true,
            patch_bytes: executed["patchBytes"].as_u64().unwrap(),
            patch_sha256: one(&executed["patchSha256"]),
        },
        patch: document["patch"].as_str().unwrap(),
        request: &request,
        scope: &frozen(&document["scope"]),
        subject: document["subject"].as_str(),
    };
    json!(task.prompt())
}

fn output(message: &Value) -> Value {
    match Output::read(message.as_str()) {
        Output::Review(review) => json!({ "kind": "structured", "review": review }),
        Output::Unstructured { excerpt, reason } => {
            json!({ "excerpt": excerpt, "kind": "unstructured", "reason": reason })
        }
    }
}

fn each<T>(list: &Value, read: impl Fn(&Value) -> T) -> Vec<T> {
    list.as_array().unwrap().iter().map(read).collect()
}

fn text(value: &Value) -> Option<String> {
    value.as_str().map(str::to_owned)
}

fn instant(value: &Value) -> Instant {
    word(value, Instant::parse)
}

fn word<T>(value: &Value, parse: fn(&str) -> Option<T>) -> T {
    parse(value.as_str().unwrap()).unwrap()
}

fn count(value: &Value) -> u32 {
    value.as_u64().unwrap().try_into().unwrap()
}
