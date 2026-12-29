//! The conversation with a client, without an engine. `golden/make-protocol.js` had the same one with the MCP server of the
//! TypeScript application, and without a store. What is told of a store is in `../src/store/tests.rs`.
#![allow(clippy::unwrap_used, reason = "a fixture that cannot be read fails its test")]

mod support;

use std::collections::BTreeMap;
use std::io::{ErrorKind, Write as _};
use std::process::Stdio;

use ai_usage_platform::clock::Clock;
use ai_usage_store_writer::StoreWriter;
use jiff::Timestamp;
use serde::Deserialize;
use serde_json::{Value, json};
use support::{Conversation, Ending, Home, ended};

const PING: &str = r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#;
const PONG: &str = r#"{"result":{},"jsonrpc":"2.0","id":1}"#;
const LIST: &str = r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#;
/// The longest line that is read, with its end.
const LONGEST_LINE: usize = 10 * 1024 * 1024;

#[derive(Deserialize)]
struct Recorded {
    session: Session,
    /// What was sent at once, and the lines that came back.
    steps: Vec<(String, Vec<String>)>,
}

#[derive(Deserialize)]
struct Session {
    environment: BTreeMap<String, String>,
    /// What the client still sent before it left at once.
    last: String,
    #[serde(flatten)]
    ending: Ending,
}

#[test]
fn it_answers_what_the_typescript_server_answers() {
    let sessions: Vec<Recorded> = serde_json::from_str(include_str!("golden/protocol.json")).unwrap();
    for Recorded { session, steps } in sessions {
        let home = Home::new();
        let mut conversation = Conversation::start(home.program().envs(&session.environment));
        for (index, (sent, answers)) in steps.iter().enumerate() {
            let ping = json!({ "jsonrpc": "2.0", "id": format!("behind {index}"), "method": "ping" });
            let pong = json!({ "result": {}, "jsonrpc": "2.0", "id": format!("behind {index}") }).to_string();
            conversation.say(&format!("{sent}\n{ping}"));
            let mut answered = Vec::new();
            // What came with the ping is answered before it, unless the engine has to be looked for.
            while !answered.contains(&pong) || answered.len() <= answers.len() {
                answered.push(conversation.line().unwrap());
            }
            answered.retain(|line| *line != pong);
            assert_eq!(in_any_order(answered), in_any_order(answers.clone()), "{sent}");
        }
        conversation.input().write_all(session.last.as_bytes()).unwrap();
        let [ending, expected] = [conversation.end(), session.ending].map(|ending| Ending {
            lines: in_any_order(ending.lines),
            ..ending
        });
        assert_eq!(ending, expected, "{:?}", session.environment);
    }
}

/// Where several messages came at once, their answers have another order here: the TypeScript server tells what needs no
/// work first, and this one answers in the order of the messages. JSON-RPC promises none.
fn in_any_order(mut lines: Vec<String>) -> Vec<String> {
    lines.sort();
    lines
}

/// An engine may make the store while the client talks.
#[test]
fn the_store_of_the_environment_is_read_at_the_time_of_the_host() {
    let home = Home::new();
    let store = home.at("elsewhere/store.sqlite");
    let mut program = home.program();
    program
        .env("AI_USAGE_DATABASE_PATH", &store)
        .env("TZ", "Asia/Kathmandu");
    let mut conversation = Conversation::start(&mut program);
    let mut context = || -> Value {
        let params = json!({ "name": "work.context", "arguments": { "projectLabel": "repo" } });
        conversation.say(&json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": params }).to_string());
        serde_json::from_str(&conversation.line().unwrap()).unwrap()
    };
    assert_eq!(context()["result"]["isError"], true);

    let clock = Clock::from_environment().unwrap();
    let mut writer = StoreWriter::open(&store, &clock).unwrap();
    let written = writer.transaction("fixture", |database| {
        // A date without an offset is one of the zone of the host.
        database.execute_batch(
            "INSERT INTO work_fact_run_state VALUES
                ('checkouts.status', 'desk', '2026-10-20T10:00:00', 1, 0, 0, NULL, NULL)",
        )?;
        Ok(())
    });
    written.unwrap();
    let begun = clock.now();
    let answer = context();
    let told = &answer["result"]["structuredContent"]["workContext"];
    let generated_at: Timestamp = told["generatedAt"].as_str().unwrap().parse().unwrap();
    assert!((begun..=clock.now()).contains(&generated_at), "{generated_at}");
    let checkouts = &told["coverage"]["attention"]["checkouts"];
    assert_eq!(checkouts["lastRunAt"], "2026-10-20T04:15:00.000Z");
    assert_eq!(conversation.end(), Ending::quiet());
}

#[test]
fn a_line_may_come_in_parts_and_end_in_two_ways() {
    let home = Home::new();
    let mut conversation = Conversation::start(&mut home.program());
    let text = format!("{}\r\n\r\n\n{PING}\n", PING.replace('1', "\"é😀\""));
    for byte in text.as_bytes() {
        conversation.input().write_all(&[*byte]).unwrap();
        conversation.input().flush().unwrap();
    }
    assert_eq!(conversation.line().unwrap(), PONG.replace('1', "\"é😀\""));
    assert_eq!(conversation.line().unwrap(), PONG);
    assert_eq!(conversation.end(), Ending::quiet());
}

#[test]
fn bytes_that_are_no_text_are_replaced() {
    let home = Home::new();
    let mut conversation = Conversation::start(&mut home.program());
    let line = [
        br#"{"jsonrpc":"2.0","id":""#.as_slice(),
        b"\xff\xf0\x9f\x98A\xc3",
        b"\",\"method\":\"ping\"}\n",
    ];
    conversation.input().write_all(&line.concat()).unwrap();
    let expected = "{\"result\":{},\"jsonrpc\":\"2.0\",\"id\":\"\u{fffd}\u{fffd}A\u{fffd}\"}";
    assert_eq!(conversation.line().unwrap(), expected);
    assert_eq!(conversation.end(), Ending::quiet());
}

#[test]
fn the_end_of_the_input_is_the_end_of_the_server() {
    let home = Home::new();
    assert_eq!(Conversation::start(&mut home.program()).end(), Ending::quiet());

    // What was asked is answered first. The last line has no end, so it may be a part of one.
    let mut conversation = Conversation::start(&mut home.program());
    conversation
        .input()
        .write_all(format!("{PING}\n{PING}").as_bytes())
        .unwrap();
    let expected = Ending {
        lines: vec![PONG.to_owned()],
        ..Ending::quiet()
    };
    assert_eq!(conversation.end(), expected);
    // It keeps nothing of its own.
    assert_eq!(home.path().read_dir().unwrap().count(), 0);
}

/// They are more than a pipe holds, so most of them still wait when the input ends.
#[test]
fn a_client_that_leaves_gets_every_answer() {
    let home = Home::new();
    let mut conversation = Conversation::start(&mut home.program());
    conversation.say(&[LIST; 20].join("\n"));
    let Ending { code, errors, lines } = conversation.end();
    assert_eq!((code, errors.as_str(), lines.len()), (0, "", 20));
}

#[test]
fn a_line_is_read_up_to_ten_mebibytes() {
    let home = Home::new();
    let mut conversation = Conversation::start(&mut home.program());
    let line = |length: usize| {
        let [head, tail] = [r#"{"jsonrpc":"2.0","id":1,"method":"ping","params":{"x":""#, "\"}}\n"];
        format!("{head}{}{tail}", "x".repeat(length - head.len() - tail.len()))
    };
    conversation.input().write_all(line(LONGEST_LINE).as_bytes()).unwrap();
    assert_eq!(conversation.line().unwrap(), PONG);
    // One more and nobody knows what comes next.
    drop(conversation.input().write_all(line(LONGEST_LINE + 1).as_bytes()));
    assert_eq!(conversation.ending(), Ending::quiet());

    // What comes together with the end of a line counts as a part of it. The library of the TypeScript server looks at how
    // much it holds before it cuts the lines off, too.
    let mut conversation = Conversation::start(&mut home.program());
    let text = format!("{}{PING}\n", line(LONGEST_LINE));
    let (beginning, together) = text.split_at(LONGEST_LINE - 1);
    conversation.input().write_all(beginning.as_bytes()).unwrap();
    // So little is written at once, and read at once.
    conversation.input().write_all(together.as_bytes()).unwrap();
    assert_eq!(conversation.ending(), Ending::quiet());
}

#[test]
fn a_line_that_never_ends_is_not_kept() {
    let home = Home::new();
    let mut conversation = Conversation::start(&mut home.program());
    let part = [b'x'; 64 * 1024];
    let mut taken = 0;
    let refused = loop {
        match conversation.input().write(&part) {
            Ok(length) => taken += length,
            Err(error) => break error,
        }
        assert!(taken < 2 * LONGEST_LINE, "the server takes everything");
    };
    assert_eq!(refused.kind(), ErrorKind::BrokenPipe);
    assert_eq!(conversation.ending(), Ending::quiet());
}

#[test]
fn a_client_that_reads_nothing_does_not_hold_up_the_end() {
    let home = Home::new();
    let program = &mut home.program();
    let mut server = program.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    let mut input = server.stdin.take().unwrap();
    // Far more than a pipe holds.
    input.write_all(format!("{LIST}\n").repeat(100).as_bytes()).unwrap();
    drop(input);
    assert_eq!(ended(&mut server), 0);
}

#[test]
fn answers_that_nobody_reads_are_not_kept_for_ever() {
    let home = Home::new();
    let program = &mut home.program();
    let mut server = program.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    let mut input = server.stdin.take().unwrap();
    // Each answer is as long as the identifier of its request. The client goes on asking, and never says that this was all.
    let asked = PING.replace('1', &format!("\"{}\"", "x".repeat(1024 * 1024)));
    let refused = (0..100).find_map(|_| input.write_all(format!("{asked}\n").as_bytes()).err());
    assert_eq!(refused.unwrap().kind(), ErrorKind::BrokenPipe);
    assert_eq!(ended(&mut server), 0);
}

#[test]
fn a_client_that_closed_the_output_is_gone() {
    let home = Home::new();
    let program = &mut home.program();
    let mut server = program.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    drop(server.stdout.take());
    let mut input = server.stdin.take().unwrap();
    input.write_all(format!("{PING}\n").as_bytes()).unwrap();
    assert_eq!(ended(&mut server), 0);
}

#[test]
fn unknown_arguments_are_no_reason_to_serve() {
    let home = Home::new();
    let output = home.program().arg("serve").output().unwrap();
    assert_eq!(output.status.code(), Some(64));
    assert_eq!(output.stdout, b"");
    assert!(output.stderr.starts_with(b"Usage: ai-usage-mcp\n"));
    assert_eq!(home.path().read_dir().unwrap().count(), 0);
}
