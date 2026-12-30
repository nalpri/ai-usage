//! The same work handed out by an engine of either language: what it answers, what it keeps and what it says of the jobs.

use std::time::{Duration, Instant};

use ai_usage_control::command::{Command, QualificationPurpose, ReviewTarget};
use ai_usage_domain::executor::ExecutorHarness;
use rustix::process::Signal;
use serde_json::{Map, Value, json};

use crate::delegated::{self, Names, REVIEW, TABLES, UNKNOWN, choice};
use crate::handed::ask;
use crate::jobs::{
    clients, delegable, directories, has_no_directory, is_job, jobs, qualify, request, route_of, settings, start,
};
use crate::machine::{has_settings, holds_the_store, is, is_gone, lets, review, review_with, reviewer, root, rows};
use crate::reviewed::{INIT, RESULT, SESSION, alone_until, git, until};
use crate::support::{Engine, LONGEST, Machine};
use crate::typescript;

const CLAUDE: ExecutorHarness = ExecutorHarness::ClaudeCode;
const CODEX: ExecutorHarness = ExecutorHarness::Codex;

/// Says as Codex does that the job has begun.
const THREAD: &str = r#"say '{"type":"thread.started","thread_id":"native-thread"}'
"#;

/// What an engine did, without what is never the same twice.
#[derive(Debug, PartialEq)]
struct Told {
    answers: Vec<Value>,
    /// Everything that is kept of the jobs, the oldest one first.
    kept: Vec<Value>,
    reviews: Vec<Value>,
    said: Vec<String>,
}

/// One engine after the other on the same machine.
struct Teller<'a> {
    answers: Vec<Value>,
    machine: &'a Machine,
    said: String,
    start: &'a dyn Fn() -> Engine,
}

impl Teller<'_> {
    /// An engine that has said all that there is to say of its start.
    async fn serve(&self) -> Engine {
        let engine = self.machine.ready((self.start)()).await;
        self.hears("usage-engine recovery ").await;
        engine
    }

    /// Waits until the engine has said this. It says it after what it keeps has changed.
    async fn hears(&self, what: &str) {
        let deadline = Instant::now() + LONGEST;
        loop {
            let said = std::fs::read_to_string(self.machine.path("errors")).unwrap();
            if said.contains(what) {
                return;
            }
            assert!(Instant::now() < deadline, "{said}");
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    async fn asks(&mut self, command: Command) -> Value {
        let answer = ask(self.machine, command).await;
        let answer = answer.map_or_else(|refused| json!(refused), |output| json!(output));
        self.answers.push(answer.clone());
        answer
    }

    /// Gives the id of the qualification.
    async fn qualifies(&mut self, request: Map<String, Value>) -> String {
        let answer = self.asks(qualify(request)).await;
        let id = answer["qualification"]["qualificationId"].as_str();
        id.unwrap_or_else(|| panic!("{answer}")).to_owned()
    }

    /// Asks one account for a job and gives its id. The client does `what`, once this is answered and it is let go: so no
    /// answer depends on who is faster.
    async fn starts(&mut self, name: &str, harness: ExecutorHarness, what: &str) -> String {
        self.machine
            .behaves_always(&clients(&format!("{}{what}", until(&format!("go-{name}")))));
        let request = request(self.machine, "HEAD");
        let good = self.qualifies(request.clone()).await;
        let answer = self.asks(start(name, request, choice(&good, &route_of(harness)))).await;
        let id = answer["job"]["jobId"].as_str();
        id.unwrap_or_else(|| panic!("{answer}")).to_owned()
    }

    /// The same one until its end, and until everything is told of it.
    async fn ends(&mut self, name: &str, harness: ExecutorHarness, what: &str) -> String {
        let id = self.starts(name, harness, what).await;
        lets(self.machine, &format!("go-{name}"));
        has_no_directory(self.machine).await;
        id
    }

    async fn cancels(&mut self, id: &str) {
        let job_id = id.to_owned();
        self.asks(Command::CancelDelegation { job_id }).await;
    }

    async fn recommends(&mut self) {
        let target = ReviewTarget {
            desktop_session_id: None,
            harness: "claude".to_owned(),
            source_session_id: SESSION.to_owned(),
        };
        self.asks(Command::QualifyReviewRouting { target }).await;
    }

    fn told(self) -> Told {
        let mut names = Names::new(&root(self.machine));
        let mut plainly = |value: &Value| {
            let plain = names.plainly(value).to_string();
            serde_json::from_str::<Value>(&timeless(&plain)).unwrap()
        };
        let answers = self.answers.iter().map(&mut plainly).collect();
        let mut kept = Vec::new();
        for table in TABLES {
            for mut row in delegated::rows(&self.machine.path(self.machine.database), table) {
                if let Some(pid) = row.get_mut("pid").filter(|pid| !pid.is_null()) {
                    *pid = json!("<pid>");
                }
                kept.push(plainly(&Value::Object(row)));
            }
        }
        let reviews = rows(self.machine).into_iter().rev().map(|row| {
            let told = [
                "candidateId",
                "state",
                "failureReason",
                "releaseEvidence",
                "resultExcerpt",
            ];
            plainly(&told.iter().map(|name| row[name].clone()).collect())
        });
        Told {
            reviews: reviews.collect(),
            answers,
            kept,
            said: timeless(&names.plain(&self.said)).lines().map(str::to_owned).collect(),
        }
    }
}

/// The times are those of the run.
fn timeless(text: &str) -> String {
    let shape = "0000-00-00T00:00:00.000Z";
    let is_a_time = |text: &str| {
        let mut both = text.bytes().zip(shape.bytes());
        both.all(|(found, wanted)| found == wanted || (wanted == b'0' && found.is_ascii_digit()))
    };
    let (mut timeless, mut rest) = (String::new(), text);
    while !rest.is_empty() {
        let next = rest.split_at_checked(shape.len());
        if let Some((_, after)) = next.filter(|(time, _)| is_a_time(time)) {
            timeless.push_str("<time>");
            rest = after;
        } else {
            let mut letters = rest.chars();
            timeless.extend(letters.next());
            rest = letters.as_str();
        }
    }
    timeless
}

async fn tell(machine: &Machine, start_engine: &dyn Fn() -> Engine) -> Told {
    let mut teller = Teller {
        answers: Vec::new(),
        machine,
        said: String::new(),
        start: start_engine,
    };
    let (claude, codex) = (route_of(CLAUDE), route_of(CODEX));
    let [head, before] = ["HEAD", "HEAD~1"].map(|commit| request(machine, commit));
    let settings = settings(machine);
    let changed = |change: &dyn Fn(&mut Value)| {
        let mut settings = settings.clone();
        change(&mut settings);
        has_settings(machine, &settings);
    };
    let engine = teller.serve().await;

    // One that ends well, and what others get meanwhile, also who wants a review of the same commit.
    let (good, other) = (
        teller.qualifies(head.clone()).await,
        teller.qualifies(before.clone()).await,
    );
    machine.behaves_always(&clients(&format!("{}{INIT}{REVIEW}", until("go"))));
    let first = teller.asks(start("first", head.clone(), choice(&good, &claude))).await;
    let first = first["job"]["jobId"].as_str().unwrap().to_owned();
    teller.asks(start("first", head.clone(), choice(&good, &claude))).await;
    teller
        .asks(start("first", before.clone(), choice(&good, &claude)))
        .await;
    teller
        .asks(start("same-target", head.clone(), choice(&good, &codex)))
        .await;
    teller
        .asks(start("same-account", before.clone(), choice(&other, &claude)))
        .await;
    teller.asks(review()).await;
    teller.asks(review_with(codex.clone())).await;
    lets(machine, "go");
    has_no_directory(machine).await;
    is_job(machine, &first, "finished").await;
    teller.cancels(&first).await;
    teller.cancels(UNKNOWN).await;

    // A review holds its place against a job as well.
    machine.behaves_always(&clients(&format!("{}{INIT}{RESULT}", until("go-review"))));
    teller.asks(review()).await;
    teller.asks(start("behind", head.clone(), choice(&good, &codex))).await;
    teller
        .asks(start("beside", before.clone(), choice(&other, &claude)))
        .await;
    lets(machine, "go-review");
    is(machine, "finished").await;
    teller.hears("review-attempt=finished").await;

    // Those that end badly, or not as the contract says.
    let error =
        r#"say '{"type":"result","is_error":true,"subtype":"error_max_turns","result":"Private","num_turns":8}'"#;
    let prose = r#"say '{"type":"result","subtype":"success","is_error":false,"result":"It looks fine to me."}'"#;
    let private = "echo 'a private word' >&2\nexit 3";
    for (name, what) in [
        ("private", private),
        ("error", error),
        ("prose", prose),
        ("silent", "exit 0"),
    ] {
        teller.ends(name, CLAUDE, &format!("{INIT}{what}")).await;
    }
    let answer = r#"say '{"type":"item.completed","item":{"type":"agent_message","text":"It looks fine to me."}}'
say '{"type":"turn.completed","usage":{"cached_input_tokens":50,"input_tokens":100,"output_tokens":20}}'"#;
    teller.ends("codex-prose", CODEX, &format!("{THREAD}{answer}")).await;
    let running = teller.starts("cancelled", CLAUDE, &format!("{INIT}stay")).await;
    lets(machine, "go-cancelled");
    is_job(machine, &running, "running").await;
    teller.cancels(&running).await;
    has_no_directory(machine).await;
    teller.cancels(&running).await;

    // Those that do not begin.
    let nobody = "declared:nobody";
    teller.asks(start("nobody", head.clone(), choice(&good, nobody))).await;
    teller.asks(start("nobody", head.clone(), choice(&good, nobody))).await;
    teller
        .asks(start("unknown", head.clone(), choice(UNKNOWN, &claude)))
        .await;
    teller.asks(start("unread", Map::new(), choice(&good, &claude))).await;
    teller.asks(start("unread", head.clone(), Map::new())).await;
    teller.asks(qualify(Map::new())).await;
    let mut simulated = qualify(head.clone());
    if let Command::QualifyDelegation { purpose, .. } = &mut simulated {
        *purpose = QualificationPurpose::Simulation;
    }
    teller.asks(simulated).await;
    let checkout = root(machine).join("work/checkout");
    git(
        &checkout,
        &["remote", "add", "origin", "git@github.com:acme/widgets.git"],
    );
    let rule = json!([{ "effect": "forbid", "id": "no-acme", "match": { "githubOwner": "acme" } }]);
    changed(&|settings| settings["delegation"]["rules"] = rule.clone());
    teller
        .asks(start("another-policy", head.clone(), choice(&good, &claude)))
        .await;
    teller.qualifies(head.clone()).await;
    std::fs::write(machine.path("home/.config/ai-usage/config.json"), "{").unwrap();
    teller
        .asks(start("no-settings", head.clone(), choice(&good, &claude)))
        .await;
    teller.asks(qualify(head.clone())).await;
    teller.recommends().await;
    changed(&|_| ());
    teller.recommends().await;

    // Another program holds the store for longer than an engine waits.
    let good = teller.qualifies(head.clone()).await;
    let store = holds_the_store(machine);
    teller.asks(start("busy", head.clone(), choice(&good, &claude))).await;
    store.execute_batch("ROLLBACK").unwrap();
    drop(store);

    // The engine dies, and its client goes on.
    let left = teller.starts("left", CLAUDE, &alone_until("end", INIT)).await;
    lets(machine, "go-left");
    is_job(machine, &left, "running").await;
    engine.signal(Signal::KILL);
    teller.said += &engine.ended().await.1;
    let engine = teller.serve().await;
    assert_eq!(directories(machine), Vec::<String>::new());
    teller
        .asks(start("its-place", head.clone(), choice(&good, &codex)))
        .await;
    teller.asks(review_with(codex.clone())).await;
    teller.cancels(&left).await;
    let pid = reviewer(machine);
    lets(machine, "end");
    is_gone(pid).await;
    teller.cancels(&left).await;

    // It is told to end while a review and a job go on.
    let stays = r#"case "$(basename "$0")" in codex) until [ -e "$HOME/go-last" ]; do sleep 0.01; done;; esac"#;
    machine.behaves_always(&clients(&format!("{}{stays}\n{INIT}{THREAD}stay", until("go-both"))));
    teller.asks(review()).await;
    lets(machine, "go-both");
    is(machine, "running").await;
    let last = teller.qualifies(before.clone()).await;
    let last = teller.asks(start("last", before.clone(), choice(&last, &codex))).await;
    let last = last["job"]["jobId"].as_str().unwrap().to_owned();
    lets(machine, "go-last");
    is_job(machine, &last, "running").await;
    let (code, said) = engine.stop().await;
    assert_eq!(code, Some(0), "{said}");
    teller.said += &said;

    // From now on the clients are looked at for each qualification.
    changed(&|settings| settings["sourcePolicies"]["executors.capabilities"] = json!({ "enabled": true }));
    let account =
        json!({ "authMethod": "claude.ai", "email": "one@example.invalid", "loggedIn": true, "orgId": "one" });
    std::fs::write(machine.path("home/account"), account.to_string()).unwrap();
    machine.behaves_always(&clients(&format!("{INIT}{REVIEW}")));
    let engine = teller.serve().await;
    teller.qualifies(head).await;
    teller.recommends().await;
    let (code, said) = engine.stop().await;
    assert_eq!(code, Some(0), "{said}");
    teller.said += &said;
    assert_eq!(directories(machine), Vec::<String>::new());
    teller.told()
}

#[tokio::test]
#[ignore = "runs the TypeScript engine, which needs bun and the installed packages"]
async fn a_job_is_answered_kept_and_told_as_by_the_typescript_engine() {
    let (one, other) = (delegable(""), delegable(""));
    let serve = ["serve", "--port", "0"];
    let start = || other.start_program(typescript(&other, "apps/usage-engine/src/main.ts", &serve));
    let expected = tell(&other, &start).await;
    let found = tell(&one, &|| one.start(&serve)).await;
    let both = found.answers.iter().zip(&expected.answers);
    let both = both.chain(found.kept.iter().zip(&expected.kept));
    let others = both.filter(|(found, expected)| found != expected);
    let others: Vec<_> = others
        .map(|(found, expected)| format!("{found}\nand not\n{expected}"))
        .collect();
    assert!(others.is_empty(), "{}", others.join("\n\n"));
    assert_eq!(found, expected);
    // The comparison would hold for two engines that do nothing.
    let states = jobs(&one)
        .into_iter()
        .map(|job| job["state"].as_str().unwrap().to_owned());
    let states: std::collections::BTreeSet<String> = states.collect();
    let expected = ["cancelled", "failed", "finished", "lost", "refused"];
    assert_eq!(states, expected.map(str::to_owned).into());
    let said = found.said.join("\n");
    assert!(!said.contains("rivate"), "{said}");
}
