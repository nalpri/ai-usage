//! The routes of a review and of a delegation, a choice among them, what a reviewer is told and what its answer is worth,
//! as the TypeScript application has them.
//!
//! `golden/make-delegation-routes.js` made the documents and what came of them.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

mod vectors;

use ai_usage_control::command::QualificationPurpose;
use ai_usage_control::output::JobRefusal;
use ai_usage_control::routing::{Executors, ExecutorsOutcome};
use ai_usage_domain::delegation::{FileCoverage, FrozenBase};
use ai_usage_domain::executor::{AuthState, ExecutorHarness, ExecutorObservation, ObservationOutcome};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::quota::observation::QuotaState;
use ai_usage_domain::quota::status::{ProviderStatus, ProviderStatusSource};
use ai_usage_domain::quota::window::{QuotaWindow, QuotaWindowScope};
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
use ai_usage_work::routing::candidates::Known;
use ai_usage_work::routing::declarations::{Declaration, DeclaredTarget};
use ai_usage_work::routing::recommendation::Recommendation;
use ai_usage_work::routing::{Target, TargetKind};
use jiff::tz::TimeZone;
use serde_json::{Value, json};
use vectors::one;

const MACHINE: &str = "machine-one";
/// The moment at which every question is asked.
const NOW: &str = "2026-10-21T12:00:00.000Z";

#[test]
fn what_the_vectors_hold_comes_out_alike() {
    vectors::compare(include_str!("golden/delegation-routes.json"), read);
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
        "output" => output(document),
        "prompt" => prompt(document),
        "qualification" => json!(qualify(document, now())),
        "routing" => routing(document),
        "schema" => output_schema(),
        _ => json!("nothing reads this"),
    }
}

fn now() -> Instant {
    Instant::parse(NOW).unwrap()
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
        Self {
            declarations: declared(document["declarations"].as_array().unwrap()).0,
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
        machine_label: None,
        plan: None,
        reset_credits_available: None,
        reset_credits: None,
        source: word(&value["source"], ProviderStatusSource::parse),
        state: word(&value["state"], QuotaState::parse),
        windows: each(&value["windows"], window),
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

fn routing(document: &Value) -> Value {
    let sources = Sources::of(document);
    let target = &document["target"];
    let target = Target {
        kind: if target["kind"] == "session" {
            TargetKind::Session {
                harness: one(&target["harness"]),
                session_id: one(&target["sourceSessionId"]),
            }
        } else {
            TargetKind::Checkout
        },
        machine_id: one(&target["machineId"]),
        project: text(&target["projectLabel"]),
    };
    let executors = Executors {
        outcome: word(&document["outcome"]["outcome"], ExecutorsOutcome::parse),
        refreshed: document["outcome"]["refreshed"] == true,
    };
    json!(Recommendation::of(sources.known(now()), &target).tell(executors))
}

fn qualify(document: &Value, now: Instant) -> Qualification {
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
        known: sources.known(now),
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
    let cited = (!cited.is_null()).then(|| qualify(cited, now()));
    let later = Instant::from_ms(now().ms() + document["laterMs"].as_i64().unwrap()).unwrap();
    let selection = Selection::read(&document["selection"]).unwrap();
    match decide(&selection, cited.as_ref(), &qualify(&document["fresh"], later)) {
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

fn word<T>(value: &Value, parse: fn(&str) -> Option<T>) -> T {
    parse(value.as_str().unwrap()).unwrap()
}

fn count(value: &Value) -> u32 {
    value.as_u64().unwrap().try_into().unwrap()
}
