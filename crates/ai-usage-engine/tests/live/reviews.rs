//! The same reviews asked of an engine of either language: what it answers, what it keeps and what it says of them.

use ai_usage_control::command::Command;
use ai_usage_domain::executor::{ExecutorHarness, claude_account_identity};
use ai_usage_domain::json_output::sha256_hex;
use rusqlite::Connection;
use rustix::process::Signal;
use serde_json::{Value, json};

use crate::handed::ask;
use crate::machine::{
    MACHINE, has_settings, holds_the_store, is, is_gone, lets, review, review_with, reviewable, reviewer, root, rows,
};
use crate::reviewed::{self, FINDING, INIT, RESULT, alone_until, claude, git, route, until};
use crate::support::{Engine, Machine};
use crate::typescript;

/// What an engine did, without what is never the same twice.
#[derive(Debug, PartialEq)]
struct Told {
    answers: Vec<Value>,
    /// The first review comes first.
    rows: Vec<Value>,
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
    async fn serve(&self) -> Engine {
        self.machine.ready((self.start)()).await
    }

    async fn asks(&mut self, command: Command) {
        let answer = ask(self.machine, command).await;
        self.answers
            .push(answer.map_or_else(|refused| json!(refused), |output| json!(output)));
    }

    /// Asks for a review whose client does this, once it is answered. So no answer depends on who is faster.
    async fn starts(&mut self, what: &str) {
        drop(std::fs::remove_file(self.machine.path("home/go")));
        self.machine.behaves_always(&claude(&format!("{}{what}", until("go"))));
        self.asks(review()).await;
        lets(self.machine, "go");
    }

    fn newest(&self) -> String {
        rows(self.machine)[0]["attemptId"].as_str().unwrap().to_owned()
    }

    async fn stops_the_newest(&mut self) {
        let attempt_id = self.newest();
        self.asks(Command::StopReviewAttempt { attempt_id }).await;
    }

    async fn releases_the_newest(&mut self) {
        let attempt_id = self.newest();
        self.asks(Command::ReleaseReviewReservation { attempt_id }).await;
    }

    fn told(self) -> Told {
        let mut rows = rows(self.machine);
        rows.reverse();
        let mut texts = vec![(root(self.machine).to_str().unwrap().to_owned(), "<root>".to_owned())];
        for (index, row) in rows.iter().enumerate() {
            for name in ["attemptId", "launchSessionId"] {
                if let Some(id) = row[name].as_str() {
                    texts.push((id.to_owned(), format!("<{name} {index}>")));
                }
            }
            if let Some(ended) = row["endedAt"].as_str() {
                texts.push((format!("lost contact at {ended}"), "lost contact at <then>".to_owned()));
            }
            if row["pid"].is_u64() {
                let pid = &row["pid"];
                texts.push((format!("pid={pid}\n"), format!("pid=<{index}>\n")));
                texts.push((format!("(pid {pid})"), format!("(pid <{index}>)")));
                texts.push((format!("\"pids\":[{pid}]"), format!("\"pids\":[{index}]")));
            }
        }
        let plain = |text: String| texts.iter().fold(text, |text, (from, to)| text.replace(from, to));
        let plain_value = |value: &Value| -> Value { serde_json::from_str(&plain(value.to_string())).unwrap() };
        let is_there = |row: &mut Value, name: &str| {
            if !row[name].is_null() {
                row[name] = json!("<there>");
            }
        };
        let rows = rows.iter().map(|row| {
            let mut row = plain_value(row);
            let times = ["releasedAt", "endedAt", "stopRequestedAt", "startedAt", "requestedAt"];
            let last = times.iter().find(|name| row[**name] == row["updatedAt"]);
            row["updatedAt"] = json!(last);
            // The key is made of the path of the checkout.
            for name in times.into_iter().chain(["idempotencyKey", "pid"]) {
                is_there(&mut row, name);
            }
            if row["durationMs"] != 2222 {
                // Only the client that says how long it took is believed.
                is_there(&mut row, "durationMs");
            }
            row
        });
        let answers = self.answers.iter().map(|answer| {
            let mut answer = plain_value(answer);
            is_there(&mut answer, "releasedAt");
            answer
        });
        Told {
            rows: rows.collect(),
            answers: answers.collect(),
            said: plain(self.said).lines().map(str::to_owned).collect(),
        }
    }
}

fn account(name: &str) -> Value {
    json!({ "authMethod": "claude.ai", "email": format!("{name}@example.invalid"), "loggedIn": true, "orgId": name })
}

async fn tell(machine: &Machine, start: &dyn Fn() -> Engine) -> Told {
    let mut teller = Teller {
        answers: Vec::new(),
        machine,
        said: String::new(),
        start,
    };
    let checkout = root(machine).join("work/checkout");
    let settings: Value =
        serde_json::from_slice(&std::fs::read(machine.path("home/.config/ai-usage/config.json")).unwrap()).unwrap();
    let changed = |change: &dyn Fn(&mut Value)| {
        let mut settings = settings.clone();
        change(&mut settings);
        has_settings(machine, &settings);
    };
    let engine = teller.serve().await;

    // One that ends well. Whoever asks again meanwhile gets the same one.
    teller.asks(review()).await;
    teller.asks(review()).await;
    teller.releases_the_newest().await;
    lets(machine, "go");
    is(machine, "finished").await;
    teller.stops_the_newest().await;
    let unknown = || "unknown".to_owned();
    teller.asks(Command::StopReviewAttempt { attempt_id: unknown() }).await;
    teller
        .asks(Command::ReleaseReviewReservation { attempt_id: unknown() })
        .await;

    // Those that end badly.
    teller.starts(&format!("{INIT}echo 'a private word' >&2\nexit 3")).await;
    is(machine, "failed").await;
    let result =
        r#"say '{"type":"result","is_error":true,"subtype":"error_max_turns","result":"Max turns","num_turns":8}'"#;
    teller.starts(&format!("{INIT}{result}")).await;
    is(machine, "failed").await;
    teller.starts(&format!("{INIT}stay")).await;
    is(machine, "running").await;
    teller.stops_the_newest().await;
    is(machine, "failed").await;
    machine.behaves_always(&claude("").replacen("--safe-mode", "--unsafe-mode", 1));
    teller.asks(review()).await;
    machine.behaves_always("exit 7");
    teller.asks(review()).await;

    // Those that do not begin.
    machine.behaves_always(&claude(&format!("{INIT}{RESULT}")));
    teller.asks(review_with(route(MACHINE, ExecutorHarness::Codex))).await;
    teller.asks(review_with("declared:nobody".to_owned())).await;
    changed(&|settings| settings["routing"]["reviewTargets"] = json!([]));
    teller.asks(review()).await;
    changed(&|settings| settings["routing"]["executors"] = json!([]));
    teller.asks(review()).await;
    changed(&|settings| settings["delegation"]["routes"] = json!([]));
    teller.asks(review()).await;
    git(
        &checkout,
        &["remote", "add", "origin", "git@github.com:acme/widgets.git"],
    );
    let rule = json!([{ "effect": "forbid", "id": "no-acme", "match": { "githubOwner": "acme" } }]);
    changed(&|settings| settings["delegation"]["rules"] = rule.clone());
    teller.asks(review()).await;
    std::fs::write(machine.path("home/.config/ai-usage/config.json"), "{").unwrap();
    teller.asks(review()).await;

    // What names no machine in the settings is about the one that the file beside them names by now. The engine keeps its
    // own.
    let identity = machine.path("home/.config/ai-usage/machine.json");
    let own = std::fs::read(&identity).unwrap();
    changed(&|_| ());
    std::fs::write(&identity, r#"{"id":"another-machine","label":"Another Machine"}"#).unwrap();
    teller.asks(review()).await;
    std::fs::remove_file(&identity).unwrap();
    teller.asks(review()).await;
    changed(&|settings| settings["routing"]["executors"][0]["machineId"] = json!(MACHINE));
    teller.asks(review()).await;
    for unreadable in ["{", r#"{"label":"Without a name"}"#] {
        std::fs::write(&identity, unreadable).unwrap();
        teller.asks(review()).await;
    }
    std::fs::write(&identity, own).unwrap();

    // Only the account that is pinned may review, and it is asked for right before. It stays pinned from now on.
    let mut pin = sha256_hex(&claude_account_identity(&account("one")).unwrap());
    pin.truncate(16);
    changed(&|settings| settings["routing"]["executors"][0]["accountFingerprint"] = json!(pin));
    let other = Connection::open(machine.path(machine.database)).unwrap();
    let seen = "UPDATE executor_observations SET account_fingerprint = ?";
    assert!(other.execute(seen, [&pin]).unwrap() > 0);
    drop(other);
    for answer in [
        account("two").to_string(),
        r#"{"loggedIn":false}"#.to_owned(),
        "nothing".to_owned(),
    ] {
        std::fs::write(machine.path("home/account"), answer).unwrap();
        teller.asks(review()).await;
    }
    // Nobody says it when the client is gone.
    let [client, away] = ["programs/claude", "programs/away"].map(|name| machine.path(name));
    std::fs::rename(&client, &away).unwrap();
    teller.asks(review()).await;
    std::fs::rename(&away, &client).unwrap();
    std::fs::write(machine.path("home/account"), account("one").to_string()).unwrap();
    teller.starts(&format!("{INIT}{RESULT}")).await;
    is(machine, "finished").await;

    // Another program holds the store for longer than an engine waits.
    let store = holds_the_store(machine);
    teller.asks(review()).await;
    store.execute_batch("ROLLBACK").unwrap();
    drop(store);

    // The engine dies, and its client goes on.
    teller.starts(&alone_until("end", INIT)).await;
    is(machine, "running").await;
    engine.signal(Signal::KILL);
    teller.said += &engine.ended().await.1;
    let engine = teller.serve().await;
    teller.asks(review()).await;
    teller.asks_of_the_lost().await;
    let pid = reviewer(machine);
    lets(machine, "end");
    is_gone(pid).await;
    teller.asks_of_the_lost().await;

    // It is told to end while a review goes on.
    teller.starts(&format!("{INIT}stay")).await;
    is(machine, "running").await;
    let (code, said) = engine.stop().await;
    assert_eq!(code, Some(0), "{said}");
    teller.said += &said;
    teller.told()
}

impl Teller<'_> {
    /// Says that the review has ended whose engine is gone. A refusal is newer than it.
    async fn asks_of_the_lost(&mut self) {
        let rows = rows(self.machine);
        let lost = rows.iter().find(|row| row["state"] == "lost").unwrap();
        let attempt_id = lost["attemptId"].as_str().unwrap().to_owned();
        self.asks(Command::StopReviewAttempt {
            attempt_id: attempt_id.clone(),
        })
        .await;
        self.asks(Command::ReleaseReviewReservation { attempt_id }).await;
    }
}

#[tokio::test]
#[ignore = "runs the TypeScript engine, which needs bun and the installed packages"]
async fn a_review_is_answered_kept_and_told_as_by_the_typescript_engine() {
    let review = format!("{}{INIT}{RESULT}", until("go"));
    let (one, other) = (reviewable(&review), reviewable(&review));
    let serve = ["serve", "--port", "0"];
    let start = || other.start_program(typescript(&other, "apps/usage-engine/src/main.ts", &serve));
    let expected = tell(&other, &start).await;
    let found = tell(&one, &|| one.start(&serve)).await;
    let answers = found.answers.iter().zip(&expected.answers);
    let both = answers.chain(found.rows.iter().zip(&expected.rows));
    let others = both.filter(|(found, expected)| found != expected);
    let others: Vec<_> = others
        .map(|(found, expected)| format!("{found}\nand not\n{expected}"))
        .collect();
    assert!(others.is_empty(), "{}", others.join("\n\n"));
    assert_eq!(found, expected);
    assert!(found.rows.iter().any(|row| row["resultExcerpt"] == FINDING));
    let said = found.said.join("\n");
    assert!(!said.contains("private") && !said.contains("Finding"), "{said}");
    assert_eq!(reviewed::attempts(&one.path(one.database)).len(), found.rows.len());
}
