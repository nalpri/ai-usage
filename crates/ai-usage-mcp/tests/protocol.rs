//! The conversation with a client, without an engine. `golden/make-protocol.js` had the same one with the MCP server of the
//! TypeScript application.
#![allow(clippy::unwrap_used, reason = "a fixture that cannot be read fails its test")]

mod support;

use std::io::{ErrorKind, Write as _};
use std::process::Stdio;
use std::thread::sleep;
use std::time::Duration;

use ai_usage_domain::json_output::stringify;
use serde::Deserialize;
use serde_json::{Value, json};
use support::{Conversation, Ending, Home, ended};

/// The tools that this server does not have: no crate reads yet what they tell.
const MISSING: [&str; 3] = ["work.context", "delegation.status", "delegation.list"];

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
    code: i32,
    environment: std::collections::BTreeMap<String, String>,
    errors: String,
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
            let mut expected: Vec<String> = answers.iter().map(|answer| of_this_server(answer)).collect();
            // Which of several messages is answered first is not for a client to rely on.
            answered.sort();
            expected.sort();
            assert_eq!(answered, expected, "{sent}");
        }
        let expected = Ending {
            code: session.code,
            errors: session.errors,
            lines: Vec::new(),
        };
        assert_eq!(conversation.end(), expected, "{:?}", session.environment);
    }
}

/// The answer without the tools that this server does not have, and without how to use them.
fn of_this_server(line: &str) -> String {
    let mut answer: Value = serde_json::from_str(line).unwrap();
    if let Some(tools) = answer["result"].get_mut("tools") {
        let tools = tools.as_array_mut().unwrap();
        tools.retain(|tool| !MISSING.iter().any(|missing| tool["name"] == *missing));
    } else if let Some(instructions) = answer["result"].get_mut("instructions") {
        let (notice, _) = instructions.as_str().unwrap().split_once("\n\n").unwrap();
        *instructions = json!(notice);
    } else {
        return line.to_owned();
    }
    stringify(&answer)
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

#[test]
fn a_client_that_takes_its_time_gets_every_answer() {
    let home = Home::new();
    let program = &mut home.program();
    let mut server = program.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    // More than a pipe holds, and then nothing more.
    let mut input = server.stdin.take().unwrap();
    input.write_all(format!("{LIST}\n").repeat(20).as_bytes()).unwrap();
    drop(input);
    sleep(Duration::from_millis(100));
    let answers = std::io::read_to_string(server.stdout.take().unwrap()).unwrap();
    assert_eq!(answers.lines().count(), 20);
    assert_eq!(ended(&mut server), 0);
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
