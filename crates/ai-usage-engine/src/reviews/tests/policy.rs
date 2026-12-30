//! What keeps a review from its client: the declarations, what was observed, the rules that delegations have too, and what
//! others hold already.

use ai_usage_store::delegations::{self, query_delegation_jobs};
use ai_usage_store_writer::delegations::{
    Limits as JobLimits, NewDelegationJob, RequestResult as JobResult, mark_delegation_jobs_lost,
    release_delegation_job_reservation, request_delegation_job,
};

use super::stored::{carries, end, left_here};
use super::*;

const CLAUDE: ExecutorHarness = ExecutorHarness::ClaudeCode;
const JOB: &str = "job-one";
const LIMITS: JobLimits = JobLimits {
    max_attempts: 2,
    max_concurrent: 1,
};

/// A delegation of the checkout to the account of the fixture, whose worker carries the mark.
fn job(fixture: &Fixture, harness: ExecutorHarness) -> NewDelegationJob {
    let ([base, head], checkout) = (fixture.commits(), &fixture.checkout);
    let qualification = "243edee4-677b-42aa-828d-12d740773ca7";
    let route = route(harness);
    serde_json::from_value(json!({
        "accountScope": "personal",
        "action": "read-only-review",
        "checkoutPath": checkout,
        "context": "personal",
        "executorHarness": harness,
        "idempotencyKey": format!("caller:{JOB}"),
        "jobId": JOB,
        "launchMarker": fixture.mark,
        "machineId": MACHINE,
        "modelRequested": null,
        "poolId": route,
        "qualification": {
            "qualificationId": qualification,
            "qualifiedAt": NOW,
            "schemaVersion": 1,
            "validUntil": "2026-10-22T10:01:00.000Z",
            "versions": { "policyRevision": "v1" },
        },
        "qualificationId": qualification,
        "request": {
            "action": "read-only-review",
            "checkout": { "path": checkout },
            "constraints": [],
            "criteria": [],
            "objective": "Check the patch",
            "schemaVersion": 1,
            "scope": { "commit": "HEAD", "kind": "commit" },
            "taskCategory": "tests",
        },
        "requestDigest": "request",
        "requestedAt": NOW,
        "routeId": route,
        "scope": {
            "base": "first-parent",
            "baseRef": null,
            "baseSha": base,
            "commitCount": 1,
            "headRef": "HEAD",
            "headSha": head,
            "kind": "commit",
        },
        "selection": {
            "kind": "choice",
            "qualificationId": qualification,
            "routeId": route,
            "selectorVersion": "v1",
        },
        "selectionDigest": "selection",
        "state": "requested",
        "taskCategory": "tests",
    }))
    .unwrap()
}

impl Fixture {
    /// The commits that a review of the checkout is about.
    fn commits(&self) -> [String; 2] {
        ["HEAD^", "HEAD"].map(|commit| git(&self.checkout, &["rev-parse", commit]))
    }

    async fn delegates(&self, job: NewDelegationJob) {
        self.write(move |writer| {
            let inserted = request_delegation_job(writer, &job, LIMITS).unwrap();
            assert!(matches!(inserted, JobResult::Inserted { .. }));
        })
        .await;
    }

    /// The state of the delegation, and when it let go of its place.
    fn delegation(&self) -> (String, Option<String>) {
        let store = StoreSnapshot::open(self.store.database()).unwrap();
        let jobs = query_delegation_jobs(&store, &delegations::Query::default())
            .unwrap()
            .jobs;
        let job = jobs.iter().find(|job| job["jobId"] == JOB).unwrap();
        (text(&job["state"]).unwrap(), text(&job["releasedAt"]))
    }

    /// Leaves a review as an old version wrote it: it names no commit, and its declaration cannot be read.
    fn has_an_older_review(&self, id: &str, checkout: Option<&str>) {
        let checkout = checkout.map_or_else(|| "NULL".to_owned(), |path| format!("'{path}'"));
        let route = route(CLAUDE);
        self.change_rows(&format!(
            r#"INSERT INTO review_attempts (attempt_id, machine_id, idempotency_key, action, target_harness,
                source_session_id, checkout_path, candidate_id, executor_harness, declaration_json, state, requested_at,
                updated_at, launch_session_id)
            VALUES ('{id}', '{MACHINE}', 'key-{id}', 'read-only-review', 'claude', 'cli-old', {checkout}, '{route}',
                'claude-code', '{{"executor":"claude-code"}}', 'running', '{NOW}', '{NOW}', '{}')"#,
            Uuid::new_v4()
        ));
    }

    /// Publishes a report with these sessions of Codex in the checkout, each with its project. What else a report has plays
    /// no part here.
    fn reports(&self, sessions: &[(&str, &str)]) {
        let store = rusqlite::Connection::open(self.store.database()).unwrap();
        store.busy_timeout(PATIENCE).unwrap();
        let needed = "SELECT name, type FROM pragma_table_info(?) WHERE \"notnull\" AND dflt_value IS NULL";
        let mut needed = store.prepare(needed).unwrap();
        let mut add = |table: &str, row: &Value| {
            let mut row = row.as_object().unwrap().clone();
            let columns = needed.query_map([table], |column| Ok((column.get(0)?, column.get(1)?)));
            for (name, kind) in columns.unwrap().map(Result::<(String, String), _>::unwrap) {
                let nothing = if kind == "TEXT" { json!("") } else { json!(0) };
                row.entry(name).or_insert(nothing);
            }
            let names: Vec<&str> = row.keys().map(String::as_str).collect();
            let values = row.values().map(|value| {
                let text = value.as_str().map(|text| format!("'{text}'"));
                text.unwrap_or_else(|| value.to_string())
            });
            let (names, values) = (names.join(", "), values.collect::<Vec<_>>().join(", "));
            store
                .execute_batch(&format!("INSERT INTO {table} ({names}) VALUES ({values})"))
                .unwrap();
        };
        add(
            "served_report_revisions",
            &json!({ "complete": 1, "projection_schema_version": 1, "revision": "one" }),
        );
        add("served_report_current", &json!({ "revision": "one", "singleton": 1 }));
        for (ordinal, (session, project)) in sessions.iter().enumerate() {
            let source = json!({ "harnessKey": "codex", "sourcePath": self.checkout, "sourceSessionId": session });
            let kept = json!({ "name": format!("Fixture: {session}"), "source": source });
            add(
                "served_report_rows",
                &json!({
                    "machine_id": MACHINE,
                    "ordinal": ordinal,
                    "project_label": project,
                    "revision": "one",
                    "row_id": session,
                    "source_authority": "local-observed",
                    "source_row_json": kept.to_string(),
                }),
            );
        }
    }
}

/// Asks who is signed in, which waits for the test. So something can happen between the decision and the start.
fn asks_slowly(review: &str) -> String {
    let answer = "'auth status') cat";
    let slowly = format!("'auth status') echo asked >> \"$HOME/asked\"\n{}cat", until("answer"));
    claude(review).replacen(answer, &slowly, 1)
}

/// Pins the account that is signed in, so that it is looked at again right before a start.
async fn pinned() -> Fixture {
    let (fixture, pin) = unseen_but_pinned().await;
    fixture.sees(CLAUDE, Some(&pin), "2026-10-22T09:58:00Z").await;
    fixture.reads_limits(CLAUDE, &[], "2026-10-22T09:57:00Z").await;
    fixture
}

/// The same one, of which no source has found out anything, and its account.
async fn unseen_but_pinned() -> (Fixture, String) {
    let account = json!({ "email": "one@example.invalid", "loggedIn": true, "orgId": "one" });
    let identity = ai_usage_domain::executor::claude_account_identity(&account).unwrap();
    let mut pin = ai_usage_domain::json_output::sha256_hex(&identity);
    pin.truncate(16);
    let fixture = Fixture::unseen(CLAUDE).await;
    fixture.change_settings(|settings| settings["routing"]["executors"][0]["accountFingerprint"] = json!(pin));
    fs::write(fixture.home.join("account"), account.to_string()).unwrap();
    (fixture, pin)
}

/// Lets something happen while the account of an admitted review is looked at, and tells how the start ended.
async fn meanwhile(fixture: &Fixture, happens: impl AsyncFnOnce()) -> Told {
    fs::write(fixture.home.join("behaviour"), asks_slowly(&format!("{INIT}{RESULT}"))).unwrap();
    let reviews = fixture.engine();
    let asking = tokio::spawn({
        let reviews = Arc::clone(&reviews);
        async move { start(&reviews).await }
    });
    fixture.has("asked").await;
    happens().await;
    fixture.lets("answer");
    let told = asking.await.unwrap();
    if told.1.is_none() {
        ended(fixture, &reviews, &told.0.attempt_id).await;
    }
    told
}

#[tokio::test]
async fn a_session_whose_checkout_nobody_lets_be_reviewed_is_refused() {
    let fixture = Fixture::new().await;
    fixture.change_settings(|settings| settings["routing"]["reviewTargets"] = json!([]));
    let reviews = fixture.engine();
    let (reason, message) = refused(&fixture, &reviews, &route(CLAUDE)).await;
    assert_eq!(reason, AttemptRefusal::TargetNotAllowed);
    assert_eq!(
        message,
        format!("add routing.reviewTargets for {}", fixture.checkout.display())
    );

    // The name of a neighbour begins with the same letters.
    let near = fixture.work.join("check");
    fixture.change_settings(|settings| settings["routing"]["reviewTargets"] = json!([{ "checkoutPath": near }]));
    let (reason, _) = refused(&fixture, &reviews, &route(CLAUDE)).await;
    assert_eq!(reason, AttemptRefusal::TargetNotAllowed);

    // Each request is kept, and holds nothing.
    assert_eq!(fixture.rows().len(), 2);
}

/// Half of a character is the name of no directory, and the sign that stands for one in other texts can be in a name.
#[tokio::test]
async fn a_declared_directory_whose_name_is_not_whole_lets_nothing_be_reviewed() {
    let fixture = Fixture::new().await;
    let strange = fixture.home.parent().unwrap().join("work\u{fffd}");
    let checkout = strange.join("checkout");
    reviewed::check_out(&checkout);
    let directory = checkout.to_str().unwrap().replace('\'', "''");
    fixture.change_rows(&format!("UPDATE claude_desktop_sessions SET cwd = '{directory}'"));
    let reviews = fixture.engine();
    let settings = fixture.settings().to_string();
    let whole = fixture.work.to_str().unwrap();
    let declare = |sign: &str| {
        let declared = settings.replace(&format!(r#""{whole}""#), &format!(r#""{whole}{sign}""#));
        assert_ne!(declared, settings);
        fixture.has_settings_that_say(&declared);
    };
    for half in [r"\ud800", r"\udc00"] {
        declare(half);
        let (reason, message) = refused(&fixture, &reviews, &route(CLAUDE)).await;
        assert_eq!(reason, AttemptRefusal::TargetNotAllowed);
        assert_eq!(message, format!("add routing.reviewTargets for {}", checkout.display()));
    }
    for sign in [r"\ufffd", "\u{fffd}"] {
        declare(sign);
        fixture.does(&format!("{INIT}{RESULT}"));
        let id = begun(&reviews, CLAUDE).await;
        assert_eq!(ended(&fixture, &reviews, &id).await["state"], "finished");
    }
}

/// The text of its path lies in a directory that may be reviewed, and the checkout itself does not.
#[tokio::test]
async fn a_link_leads_to_no_checkout_that_nobody_declared() {
    let fixture = Fixture::new().await;
    let elsewhere = fixture.home.parent().unwrap().join("private");
    reviewed::check_out(&elsewhere);
    let link = fixture.work.join("link");
    symlink(&elsewhere, &link).unwrap();
    fixture.change_rows(&format!(
        "UPDATE claude_desktop_sessions SET cwd = '{}'",
        link.display()
    ));
    let (reason, message) = refused(&fixture, &fixture.engine(), &route(CLAUDE)).await;
    assert_eq!(reason, AttemptRefusal::TargetNotAllowed);
    assert!(message.contains(elsewhere.to_str().unwrap()), "{message}");
}

/// A client that finds settings of the project only looks for them where it is started.
#[tokio::test]
async fn a_session_in_a_part_of_a_checkout_is_reviewed_at_its_root() {
    let fixture = Fixture::new().await;
    let part = fixture.checkout.join("part");
    fs::create_dir(&part).unwrap();
    fixture.change_rows(&format!(
        "UPDATE claude_desktop_sessions SET cwd = '{}'",
        part.display()
    ));
    fixture.does(&format!("pwd -P > \"$HOME/place\"\n{INIT}{RESULT}"));
    let reviews = fixture.engine();
    let id = begun(&reviews, CLAUDE).await;
    let row = ended(&fixture, &reviews, &id).await;
    assert_eq!(row["target"]["checkoutPath"], json!(fixture.checkout));
    assert_eq!(fixture.noted("place"), [fixture.checkout.to_str().unwrap()]);
}

/// Claude Desktop knows nothing of the sessions of another client. The report says where they were, and in which project.
#[tokio::test]
async fn a_session_that_only_the_report_has_is_reviewed_where_it_was_and_as_part_of_its_project() {
    let fixture = Fixture::new().await;
    fixture.reports(&[("native-one", "checkout"), ("native-two", "elsewhere")]);
    let targets = json!([{ "kind": "project", "projectLabel": "checkout" }]);
    fixture.change_settings(|settings| settings["routing"]["executors"][0]["targets"] = targets);
    fixture.does(&format!("{INIT}{RESULT}"));
    let reviews = fixture.engine();
    let ask = async |id: &str| {
        let session = ReviewTarget {
            harness: "codex".to_owned(),
            source_session_id: id.to_owned(),
            ..session()
        };
        match reviews.start(&route(CLAUDE), &session).await {
            Ok(Output::ReviewAttempt { attempt, refusal }) => {
                (attempt.attempt_id, refusal.map(|refusal| refusal.reason))
            }
            other => panic!("{other:?}"),
        }
    };
    let (_, refusal) = ask("native-two").await;
    assert_eq!(refusal, Some(AttemptRefusal::RecommendationNotReal));
    let (id, refusal) = ask("native-one").await;
    assert_eq!(refusal, None);
    let row = ended(&fixture, &reviews, &id).await;
    let target = json!({
        "checkoutOrigin": "served-session",
        "checkoutPath": fixture.checkout,
        "desktopSessionId": null,
        "harness": "codex",
        "projectLabel": "checkout",
        "sessionTitle": "Fixture: native-one",
        "sourceSessionId": "native-one",
    });
    assert_eq!((&row["state"], &row["target"]), (&json!("finished"), &target));
}

#[tokio::test]
async fn a_checkout_that_is_gone_or_was_never_one_is_refused() {
    let fixture = Fixture::new().await;
    let reviews = fixture.engine();
    fs::remove_dir_all(fixture.checkout.join(".git")).unwrap();
    let (reason, message) = refused(&fixture, &reviews, &route(CLAUDE)).await;
    assert_eq!(reason, AttemptRefusal::TargetNotAllowed);
    assert!(message.contains("not inside a git work tree"), "{message}");
    fs::remove_dir_all(&fixture.checkout).unwrap();
    let (reason, _) = refused(&fixture, &reviews, &route(CLAUDE)).await;
    assert_eq!(reason, AttemptRefusal::TargetNotAllowed);
}

#[tokio::test]
async fn a_checkout_without_a_commit_has_nothing_to_review() {
    let fixture = Fixture::new().await;
    git(&fixture.checkout, &["checkout", "-q", "--orphan", "new"]);
    let (reason, _) = refused(&fixture, &fixture.engine(), &route(CLAUDE)).await;
    assert_eq!(reason, AttemptRefusal::ScopeUnavailable);
}

#[tokio::test]
async fn a_route_that_nobody_declared_is_refused() {
    let fixture = Fixture::new().await;
    let reviews = fixture.engine();
    let codex = route(ExecutorHarness::Codex);
    let (reason, message) = refused(&fixture, &reviews, &codex).await;
    assert_eq!(reason, AttemptRefusal::NoDeclaration);
    let expected = format!("candidate {codex} is not a declared executor on machine {MACHINE}");
    assert_eq!(message, expected);

    fixture.change_settings(|settings| settings["routing"]["executors"] = json!([]));
    let (reason, message) = refused(&fixture, &reviews, &route(CLAUDE)).await;
    assert_eq!(reason, AttemptRefusal::NoDeclaration);
    let expected = format!("no routing.executors[] declaration exists for machine {MACHINE}; add one before launching");
    assert_eq!(message, expected);
}

/// A guess never starts anything.
#[tokio::test]
async fn what_was_not_observed_is_told_and_starts_nothing() {
    let fixture = Fixture::unseen(CLAUDE).await;
    let reviews = fixture.engine();
    let (reason, message) = refused(&fixture, &reviews, &route(CLAUDE)).await;
    assert_eq!(reason, AttemptRefusal::ExecutorUnavailable);
    let expected = format!("the claude-code CLI is not observed available on machine {MACHINE} (unknown)");
    assert_eq!(message, expected);

    fixture.sees(CLAUDE, None, "2026-10-22T09:58:00Z").await;
    let (reason, message) = refused(&fixture, &reviews, &route(CLAUDE)).await;
    assert_eq!(reason, AttemptRefusal::RecommendationNotReal);
    assert!(
        message.starts_with("recommendation is conditional (missing: "),
        "{message}"
    );
    assert!(
        message.ends_with("; a conditional simulation never permits a launch"),
        "{message}"
    );
}

#[tokio::test]
async fn a_rule_that_keeps_delegations_from_an_owner_keeps_reviews_from_it_too() {
    let rule = json!([{ "effect": "forbid", "id": "no-acme", "match": { "githubOwner": "acme" } }]);
    let remotes = [
        ("git@github.com:acme/widgets.git", true),
        ("ssh://git@github.com:22/acme/widgets.git", true),
        // Nobody can say whose it is, so the rule holds.
        ("git@github-pro:acme/widgets.git", true),
        ("https://gitlab.example.com/acme/widgets.git", false),
    ];
    for harness in ExecutorHarness::ALL {
        let fixture = Fixture::of(harness).await;
        fixture.change_settings(|settings| settings["delegation"]["rules"] = rule.clone());
        fixture.does(&format!("{INIT}{RESULT}"));
        fs::write(fixture.home.join("mode"), "success").unwrap();
        git(&fixture.checkout, &["remote", "add", "origin", "nowhere"]);
        let reviews = fixture.engine();
        let candidate = route(harness);
        for (remote, is_forbidden) in remotes {
            git(&fixture.checkout, &["remote", "set-url", "origin", remote]);
            if is_forbidden {
                let (reason, message) = refused(&fixture, &reviews, &candidate).await;
                assert_eq!(reason, AttemptRefusal::PolicyRefused, "{remote}");
                let place = fixture.checkout.display();
                let begins = format!("The delegation policy does not admit route {candidate} for {place}: ");
                assert!(message.starts_with(&begins), "{message}");
                assert!(message.contains("Forbidden by rule no-acme"), "{message}");
            } else {
                let id = begun(&reviews, harness).await;
                assert_eq!(ended(&fixture, &reviews, &id).await["state"], "finished");
            }
        }
    }
}

#[tokio::test]
async fn a_route_without_a_context_is_refused_and_told_how_to_declare_it() {
    let fixture = Fixture::new().await;
    fixture.change_settings(|settings| settings["delegation"]["routes"] = json!([]));
    let (reason, message) = refused(&fixture, &fixture.engine(), &route(CLAUDE)).await;
    assert_eq!(reason, AttemptRefusal::PolicyRefused);
    assert!(
        message.contains("Declare the context (professional or personal) of this route"),
        "{message}"
    );
}

/// The limits were those of somebody else. That the account changed is known longer than the account before it is.
#[tokio::test]
async fn limits_that_were_read_before_another_account_signed_in_do_not_count() {
    let (fixture, pin) = unseen_but_pinned().await;
    fixture
        .sees(CLAUDE, Some(&"a".repeat(16)), "2026-10-22T09:50:00Z")
        .await;
    fixture.reads_limits(CLAUDE, &[], "2026-10-22T09:51:00Z").await;
    for second in 0..12 {
        let at = format!("2026-10-22T09:52:{second:02}Z");
        fixture.sees(CLAUDE, Some(&pin), &at).await;
    }
    fixture.does(&format!("{INIT}{RESULT}"));
    let reviews = fixture.engine();
    let (reason, message) = refused(&fixture, &reviews, &route(CLAUDE)).await;
    assert_eq!(reason, AttemptRefusal::PolicyRefused);
    let expected = "predates the account change observed 2026-10-22T09:52:00.000Z; a new quota observation is required";
    assert!(message.contains(expected), "{message}");

    fixture.reads_limits(CLAUDE, &[], "2026-10-22T09:53:00Z").await;
    let id = begun(&reviews, CLAUDE).await;
    assert_eq!(ended(&fixture, &reviews, &id).await["state"], "finished");
}

#[tokio::test]
async fn a_delegation_that_goes_on_keeps_its_commits_and_its_account_to_itself() {
    let fixture = Fixture::new().await;
    let reviews = fixture.engine();
    fixture.delegates(job(&fixture, CLAUDE)).await;
    let (reason, message) = refused(&fixture, &reviews, &route(CLAUDE)).await;
    assert_eq!(reason, AttemptRefusal::TargetReserved);
    assert!(
        message.contains(&format!(
            "delegation job {JOB} (requested) already reserves this review"
        )),
        "{message}"
    );

    // Another commit with the same account.
    let [base, _] = fixture.commits();
    fixture.change_rows(&format!("UPDATE delegation_jobs SET head_sha = '{base}'"));
    let (reason, message) = refused(&fixture, &reviews, &route(CLAUDE)).await;
    assert_eq!(reason, AttemptRefusal::PoolBusy);
    assert!(message.contains(&format!("delegation job {JOB}")), "{message}");
    assert!(message.contains("the limit is 1"), "{message}");

    fixture.change_rows(&format!(
        "UPDATE delegation_jobs SET state = 'finished', ended_at = '{NOW}'"
    ));
    fixture.does(&format!("{INIT}{RESULT}"));
    let id = begun(&reviews, CLAUDE).await;
    ended(&fixture, &reviews, &id).await;
}

/// The store refuses the delegation, from what the engine wrote that the review holds.
#[tokio::test]
async fn a_review_that_goes_on_keeps_its_commits_and_its_account_from_a_delegation() {
    let fixture = Fixture::new().await;
    fixture.does(&format!("{INIT}{}{RESULT}", until("go")));
    let reviews = fixture.engine();
    let id = begun(&reviews, CLAUDE).await;
    let delegate = async || {
        let job = job(&fixture, CLAUDE);
        let asked = fixture
            .store
            .write(move |writer| request_delegation_job(writer, &job, LIMITS));
        json!(asked.await.unwrap())
    };
    let refused = delegate().await;
    assert_eq!(refused["kind"], "target-reserved");
    let holder = format!("review attempt {id}");
    assert!(refused["message"].as_str().unwrap().contains(&holder), "{refused}");

    // Another commit with the same account.
    let [base, _] = fixture.commits();
    fixture.change_rows(&format!("UPDATE review_attempts SET head_sha = '{base}'"));
    let refused = delegate().await;
    assert_eq!(refused["kind"], "pool-busy");
    assert!(refused["message"].as_str().unwrap().contains(&holder), "{refused}");

    fixture.lets("go");
    ended(&fixture, &reviews, &id).await;
    assert_eq!(delegate().await["kind"], "inserted");
}

/// The mark of a delegation is in the arguments of its worker, whichever client that is.
#[tokio::test]
async fn a_lost_delegation_keeps_its_place_until_nothing_carries_its_mark_any_more() {
    for harness in ExecutorHarness::ALL {
        let fixture = Fixture::of(harness).await;
        fs::write(fixture.home.join("mode"), "success").unwrap();
        fixture.delegates(job(&fixture, harness)).await;
        fixture
            .write(|writer| {
                mark_delegation_jobs_lost(writer, MACHINE, NOW, |_| "lost".to_owned()).unwrap();
            })
            .await;
        let last = format!("/nowhere/ai-usage-delegation-{}/last", fixture.mark);
        let worker = carries(&match harness {
            ExecutorHarness::ClaudeCode => ["--session-id", &fixture.mark],
            ExecutorHarness::Codex => ["--output-last-message", &last],
        });
        let reviews = fixture.engine();
        within("the start of a worker", async || {
            let scan = find_processes(CLAUDE, &fixture.mark, &reviews.host.environment).await;
            matches!(scan, ProcessScan::Found { .. }).then_some(())
        })
        .await;
        let (reason, message) = refused(&fixture, &reviews, &route(harness)).await;
        assert_eq!(reason, AttemptRefusal::TargetReserved);
        assert!(message.contains(&format!("delegation job {JOB} (lost)")), "{message}");
        assert_eq!(fixture.delegation(), ("lost".to_owned(), None));

        end(worker);
        fixture.does(&format!("{INIT}{RESULT}"));
        let id = begun(&reviews, harness).await;
        assert_eq!(fixture.delegation(), ("lost".to_owned(), Some(NOW.to_owned())));
        ended(&fixture, &reviews, &id).await;
    }
}

/// Nothing would tell the process of such a delegation from any other.
#[tokio::test]
async fn a_lost_delegation_without_a_mark_keeps_its_place() {
    let fixture = Fixture::new().await;
    let unmarked = NewDelegationJob {
        launch_marker: None,
        ..job(&fixture, CLAUDE)
    };
    fixture.delegates(unmarked).await;
    fixture
        .write(|writer| {
            mark_delegation_jobs_lost(writer, MACHINE, NOW, |_| "lost".to_owned()).unwrap();
        })
        .await;
    let reviews = fixture.engine();
    let (reason, _) = refused(&fixture, &reviews, &route(CLAUDE)).await;
    assert_eq!(reason, AttemptRefusal::TargetReserved);
    assert_eq!(fixture.delegation(), ("lost".to_owned(), None));
    fixture
        .write(|writer| {
            let evidence = Evidence::OperatorDeclaredEnded;
            release_delegation_job_reservation(writer, JOB, NOW, evidence, None).unwrap();
        })
        .await;
    fixture.does(&format!("{INIT}{RESULT}"));
    let id = begun(&reviews, CLAUDE).await;
    ended(&fixture, &reviews, &id).await;
}

/// Both were allowed, and the store takes in the one that comes first.
#[tokio::test]
async fn a_delegation_that_begins_between_the_decision_and_the_start_is_the_only_one() {
    for (is_same, reason) in [
        (true, AttemptRefusal::TargetReserved),
        // It is about another commit, and uses the same account.
        (false, AttemptRefusal::PoolBusy),
    ] {
        let fixture = pinned().await;
        let job = job(&fixture, CLAUDE);
        let (attempt, refusal) = meanwhile(&fixture, async || {
            fixture.delegates(job).await;
            if !is_same {
                let [base, _] = fixture.commits();
                fixture.change_rows(&format!("UPDATE delegation_jobs SET head_sha = '{base}'"));
            }
        })
        .await;
        let refusal = refusal.unwrap();
        assert_eq!((attempt.state, refusal.reason), (AttemptState::Refused, reason));
        assert!(
            refusal.message.contains(&format!("delegation job {JOB}")),
            "{}",
            refusal.message
        );
        assert_eq!(fixture.reviewers(), Vec::<u32>::new());
        assert_eq!(fixture.delegation(), ("requested".to_owned(), None));
    }
}

/// The same review began and was lost since this one was decided. It holds its place until its process is known to be
/// gone, and even then nothing was started for whoever asked.
#[tokio::test]
async fn a_review_that_was_lost_since_the_decision_gets_no_twin() {
    for is_marked in [false, true] {
        let fixture = pinned().await;
        let [base_sha, head_sha] = fixture.commits();
        let same = NewReviewAttempt {
            reservation: Some(Reservation {
                base_sha,
                head_sha,
                max_concurrent: 1,
                pool_id: route(CLAUDE),
            }),
            ..left_here(&fixture, CLAUDE, is_marked.then_some(fixture.mark.as_str()))
        };
        let id = same.attempt_id.clone().unwrap();
        let (attempt, refusal) = meanwhile(&fixture, async || {
            fixture
                .write(move |writer| {
                    let inserted = request_review_attempt(writer, &same).unwrap();
                    assert!(matches!(inserted, RequestResult::Inserted { .. }));
                    mark_review_attempts_lost(writer, MACHINE, NOW, |_| "lost".to_owned()).unwrap();
                })
                .await;
        })
        .await;
        let row = fixture.row(&id);
        if is_marked {
            assert_eq!(
                (attempt.attempt_id, attempt.state, attempt.reused, refusal),
                (id, AttemptState::Lost, true, None)
            );
            assert_eq!(row["releaseEvidence"], "process-absent");
        } else {
            let refusal = refusal.unwrap();
            assert_eq!(refusal.reason, AttemptRefusal::AttemptUnresolved);
            assert!(
                refusal
                    .message
                    .starts_with(&format!("attempt {id} lost contact at {NOW}")),
                "{}",
                refusal.message
            );
            assert_eq!(row["releasedAt"], Value::Null);
        }
        assert_eq!(fixture.reviewers(), Vec::<u32>::new());
    }
}

/// Both were allowed, and nothing was written yet. The store takes in one of them, and the other one gets the same.
#[tokio::test]
async fn two_requests_at_once_start_one_review() {
    let fixture = pinned().await;
    let review = asks_slowly(&format!("{INIT}{}{RESULT}", until("go")));
    fs::write(fixture.home.join("behaviour"), review).unwrap();
    let reviews = fixture.engine();
    let asking = tokio::spawn({
        let reviews = Arc::clone(&reviews);
        async move { tokio::join!(start(&reviews), start(&reviews)) }
    });
    within("both", async || (fixture.noted("asked").len() == 2).then_some(())).await;
    assert_eq!(fixture.rows(), Vec::<Value>::new());
    fixture.lets("answer");
    let ((one, none), (other, nothing)) = asking.await.unwrap();
    assert_eq!((none, nothing), (None, None));
    assert_eq!(one.attempt_id, other.attempt_id);
    assert_ne!(one.reused, other.reused);
    assert_eq!(fixture.rows().len(), 1);
    fixture.lets("go");
    ended(&fixture, &reviews, &one.attempt_id).await;
    assert_eq!(fixture.reviewers().len(), 1);
}

/// Two sessions lead to the same commits. Both were allowed when they asked.
#[tokio::test]
async fn of_two_requests_at_once_for_the_same_commits_one_starts_and_the_other_names_it() {
    let fixture = Fixture::new().await;
    fixture.does(&format!("{INIT}{}{RESULT}", until("go")));
    fixture.change_rows(
        "CREATE TEMP TABLE other AS SELECT * FROM claude_desktop_sessions;
         UPDATE other SET id = NULL, desktop_session_id = 'local_engine_two', cli_session_id = 'cli-2', file_path = 'other.json';
         INSERT INTO claude_desktop_sessions SELECT * FROM other;",
    );
    let reviews = fixture.engine();
    let held = fixture.holds_the_store(|_| ()).await;
    let asking = tokio::spawn({
        let reviews = Arc::clone(&reviews);
        async move {
            let other = ReviewTarget {
                source_session_id: "cli-2".to_owned(),
                ..session()
            };
            let (candidate, one) = (route(CLAUDE), session());
            tokio::join!(reviews.start(&candidate, &one), reviews.start(&candidate, &other))
        }
    });
    fixture.store_is_wanted_by(2).await;
    held.ends().await;
    let (one, other) = asking.await.unwrap();
    let [
        Ok(Output::ReviewAttempt { attempt: one, refusal }),
        Ok(Output::ReviewAttempt {
            attempt: other,
            refusal: also,
        }),
    ] = [one, other]
    else {
        panic!("one of them was not answered");
    };
    let (started, refused, refusal) = match (refusal, also) {
        (None, Some(refusal)) => (one, other, refusal),
        (Some(refusal), None) => (other, one, refusal),
        both => panic!("{both:?}"),
    };
    assert_eq!((started.reused, refused.reused), (false, false));
    assert_eq!(
        (refused.state, refusal.reason),
        (AttemptState::Refused, AttemptRefusal::TargetReserved)
    );
    let holder = format!("review attempt {}", started.attempt_id);
    assert!(refusal.message.contains(&holder), "{}", refusal.message);
    fixture.lets("go");
    ended(&fixture, &reviews, &started.attempt_id).await;
    assert_eq!((fixture.reviewers().len(), fixture.rows().len()), (1, 2));
}

/// Whatever is checked out by then: the client gets the commits that the attempt holds.
#[tokio::test]
async fn a_review_is_about_the_commit_that_was_checked_out_when_it_was_allowed() {
    let fixture = pinned().await;
    let [base, head] = fixture.commits();
    let (attempt, refusal) = meanwhile(&fixture, async || {
        fs::write(fixture.checkout.join("a.txt"), "three\n").unwrap();
        git(&fixture.checkout, &["commit", "-q", "-a", "-m", "third"]);
    })
    .await;
    assert_eq!(refusal, None);
    assert_ne!(fixture.commits(), [base.clone(), head.clone()]);
    let row = fixture.row(&attempt.attempt_id);
    assert_eq!(
        json!([
            row["scope"]["baseSha"],
            row["scope"]["headSha"],
            row["scope"]["subject"]
        ]),
        json!([base, head, "second"])
    );
    let held = fixture.columns(&attempt.attempt_id, ["base_sha", "head_sha"]);
    assert_eq!(held, [Some(base), Some(head)]);
    let prompt = fixture.noted("prompt").join("\n");
    assert!(prompt.contains("+two") && !prompt.contains("three"), "{prompt}");
}

#[tokio::test]
async fn a_review_of_an_old_version_holds_all_that_it_may_be_about() {
    let fixture = Fixture::new().await;
    fixture.has_an_older_review("old-no-checkout", None);
    let (reason, message) = refused(&fixture, &fixture.engine(), &route(CLAUDE)).await;
    assert_eq!(reason, AttemptRefusal::TargetReserved);
    assert!(message.contains("review attempt old-no-checkout"), "{message}");
    assert!(message.contains("every target of this machine"), "{message}");

    let fixture = Fixture::new().await;
    fixture.has_an_older_review("old-checkout", fixture.checkout.to_str());
    let (reason, message) = refused(&fixture, &fixture.engine(), &route(CLAUDE)).await;
    assert_eq!(reason, AttemptRefusal::TargetReserved);
    assert!(message.contains("reserves the whole checkout"), "{message}");
}

/// An answer that is too long would be no answer at all for whoever asked.
#[tokio::test]
async fn a_long_list_of_who_is_at_it_is_cut_in_the_answer() {
    let names = |mark: &str| {
        (1..=8)
            .map(|index| format!("old-unknown-pool{mark}-{index}"))
            .collect::<Vec<_>>()
    };
    let is_cut = |message: &str| message.len() <= ai_usage_control::bounds::REVIEW_MESSAGE;

    let fixture = Fixture::new().await;
    let names_of_many_bytes = names("-日本語");
    for name in &names_of_many_bytes {
        fixture.has_an_older_review(name, Some(&format!("/elsewhere/{name}")));
    }
    let (reason, message) = refused(&fixture, &fixture.engine(), &route(CLAUDE)).await;
    assert_eq!(reason, AttemptRefusal::PoolBusy);
    assert!(
        message.contains(&names_of_many_bytes[0]) && message.ends_with('…') && is_cut(&message),
        "{message}"
    );

    // The pool was free when it was decided.
    let fixture = pinned().await;
    let (attempt, refusal) = meanwhile(&fixture, async || {
        for name in names("") {
            fixture.has_an_older_review(&name, Some(&format!("/elsewhere/{name}")));
        }
    })
    .await;
    let Refused { message, reason } = refusal.unwrap();
    assert_eq!(reason, AttemptRefusal::PoolBusy);
    assert!(
        message.starts_with("Pool declared:") && message.ends_with('…') && is_cut(&message),
        "{message}"
    );
    assert!(
        message.contains("review attempt old-unknown-pool-1 (running) [pool unknown"),
        "{message}"
    );
    let row = fixture.row(&attempt.attempt_id);
    let kept = row["failureReason"].as_str().unwrap();
    assert!(kept.starts_with("pool-busy: Pool declared:"), "{kept}");
    assert_eq!(fixture.reviewers(), Vec::<u32>::new());
}

/// What is wrong in the settings allows nothing, and the rest of them counts.
#[tokio::test]
async fn settings_that_cannot_be_read_start_nothing() {
    let fixture = Fixture::new().await;
    fixture.has_settings_that_say("{");
    let failed = fixture.engine().start(&route(CLAUDE), &session()).await;
    assert!(
        matches!(failed, Err(CommandFailure::ConfigurationRefused(_))),
        "{failed:?}"
    );
    assert_eq!(fixture.rows(), Vec::<Value>::new());
}

/// What names no machine in the settings is about the one that the file beside them names by now, and about none without
/// that file. The engine goes on as the machine that it began as.
#[tokio::test]
async fn the_settings_follow_the_identity_of_the_machine_and_the_engine_keeps_its_own() {
    let fixture = Fixture::new().await;
    fixture.does(&format!("{INIT}{RESULT}"));
    let reviews = fixture.engine();
    let identity = fixture.home.join(".config/ai-usage/machine.json");
    let own = fs::read(&identity).unwrap();
    let undeclared =
        format!("no routing.executors[] declaration exists for machine {MACHINE}; add one before launching");
    let is_undeclared = async || {
        let told = refused(&fixture, &reviews, &route(CLAUDE)).await;
        assert_eq!(told, (AttemptRefusal::NoDeclaration, undeclared.clone()));
    };
    fs::write(&identity, r#"{"id":"another-machine","label":"Another Machine"}"#).unwrap();
    is_undeclared().await;
    fs::remove_file(&identity).unwrap();
    is_undeclared().await;

    // Here only the account names its machine, and no delegation could use it.
    fixture.change_settings(|settings| settings["routing"]["executors"][0]["machineId"] = json!(MACHINE));
    let told = refused(&fixture, &reviews, &route(CLAUDE)).await;
    let expected = format!(
        "The delegation policy does not admit route {} for {}: Declare the context (professional or personal) of this route \
         in Delegation › Routes",
        route(CLAUDE),
        fixture.checkout.display()
    );
    assert_eq!(told, (AttemptRefusal::PolicyRefused, expected));
    fixture.change_settings(|settings| settings["delegation"]["routes"][0]["machineId"] = json!(MACHINE));
    let id = begun(&reviews, CLAUDE).await;
    ended(&fixture, &reviews, &id).await;

    let kept = fixture.rows();
    for unreadable in ["{", r#"{"label":"Without a name"}"#] {
        fs::write(&identity, unreadable).unwrap();
        let failed = reviews.start(&route(CLAUDE), &session()).await;
        assert!(
            matches!(failed, Err(CommandFailure::ConfigurationRefused(_))),
            "{failed:?}"
        );
    }
    assert_eq!(fixture.rows(), kept);
    fs::write(&identity, own).unwrap();
    let id = begun(&reviews, CLAUDE).await;
    ended(&fixture, &reviews, &id).await;
}
