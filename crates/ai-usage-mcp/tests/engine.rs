//! The calls that need the engine. `golden/make-engine.js` had the same ones with the MCP server of the TypeScript
//! application, and an engine that only stands in for one, as here.
#![allow(clippy::unwrap_used, reason = "a fixture that cannot be made fails its test")]

mod support;

use std::io::{Read as _, Write as _};
use std::net::{TcpListener, TcpStream};
use std::os::unix::fs::DirBuilderExt as _;
use std::process::{Command, Stdio};
use std::sync::mpsc::{Receiver, channel};
use std::sync::{Arc, Mutex};

use ai_usage_config::paths::{Environment, RuntimePaths};
use ai_usage_control::identity::{InstanceId, TargetId};
use ai_usage_control::rendezvous::Rendezvous;
use ai_usage_control::token::Token;
use ai_usage_store::schema::USAGE_STORE_SCHEMA_VERSION;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use support::{Conversation, Ending, Home, LONGEST, ended};

#[derive(Deserialize)]
struct Recorded {
    /// The usual one of an engine that is ready.
    status: Value,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    about: String,
    /// What the client calls itself from here on.
    client: Option<String>,
    /// What is not as usual in the file of the engine, and in its status.
    rendezvous: Map<String, Value>,
    status: Map<String, Value>,
    result: Value,
    completion: Option<Value>,
    call: String,
    /// What the engine was asked to do, if anything.
    command: Option<Value>,
    answer: String,
}

fn recorded() -> Recorded {
    let mut recorded: Recorded = serde_json::from_str(include_str!("golden/engine.json")).unwrap();
    recorded.status["storeSchemaVersion"] = json!(USAGE_STORE_SCHEMA_VERSION);
    recorded
}

/// A document with other members in place of its own.
fn changed(document: &Value, changes: &Map<String, Value>) -> Value {
    let mut changed = document.clone();
    changed.as_object_mut().unwrap().extend(changes.clone());
    changed
}

#[test]
fn calls_ask_of_the_engine_what_they_asked_in_typescript() {
    let Recorded { status, cases } = recorded();
    let engine = Engine::start(&status);
    let mut conversation = Conversation::start(&mut engine.program());
    for case in cases {
        let about = &case.about;
        if let Some(name) = &case.client {
            let client = json!({ "name": name, "version": "1" });
            let params = json!({ "protocolVersion": "2025-11-25", "capabilities": {}, "clientInfo": client });
            conversation
                .say(&json!({ "jsonrpc": "2.0", "id": 0, "method": "initialize", "params": params }).to_string());
            conversation.line().unwrap();
        }
        engine.publish(&case.rendezvous);
        engine.answer(Script {
            status: Some(changed(&status, &case.status)),
            result: Some(case.result),
            completion: case.completion,
        });
        conversation.say(&case.call);
        assert_eq!(conversation.line().unwrap(), case.answer, "{about}");
        let commands = engine
            .asked
            .try_iter()
            .filter(|(asked, _)| asked == "POST /v1/commands");
        let commands: Vec<Value> = commands.map(|(_, mut body)| body["command"].take()).collect();
        assert_eq!(commands, Vec::from_iter(case.command), "{about}");
    }
    assert_eq!(conversation.end(), Ending::quiet());
}

/// The call that stops a job, with another identifier, and how it ends.
fn cancel(id: u32) -> (String, Case) {
    let mut cases = recorded().cases.into_iter();
    let case = cases.find(|case| case.about == "a job that is stopped").unwrap();
    (case.call.replace("\"id\":1", &format!("\"id\":{id}")), case)
}

#[test]
fn a_call_that_is_cancelled_stops_its_command() {
    let engine = Engine::start(&recorded().status);
    let (_, case) = cancel(1);
    engine.answer(Script {
        result: Some(case.result),
        ..engine.script()
    });
    let mut conversation = Conversation::start(&mut engine.program());
    conversation.say(&cancel(1).0);
    let first = engine.command_id();
    conversation.say(&cancel(2).0);
    let second = engine.command_id();
    // Whoever waits for the engine holds nobody else up.
    conversation.say(&ping(3));
    assert_eq!(conversation.line().unwrap(), pong(3));

    let params = json!({ "requestId": 1 });
    conversation.say(&json!({ "jsonrpc": "2.0", "method": "notifications/cancelled", "params": params }).to_string());
    assert_eq!(engine.next().0, format!("DELETE /v1/commands/{first}"));
    engine.tell(&case.completion.unwrap(), &second);
    assert_eq!(
        conversation.line().unwrap(),
        case.answer.replace("\"id\":1", "\"id\":2")
    );
    // And nothing was said of the first one.
    conversation.say(&ping(4));
    assert_eq!(conversation.line().unwrap(), pong(4));
    assert_eq!(conversation.end(), Ending::quiet());
}

#[test]
fn the_end_of_the_input_stops_the_commands() {
    let engine = Engine::start(&recorded().status);
    let (call, case) = cancel(1);
    engine.answer(Script {
        result: Some(case.result),
        ..engine.script()
    });
    let mut conversation = Conversation::start(&mut engine.program());
    conversation.say(&call);
    let command = engine.command_id();
    assert_eq!(conversation.end(), Ending::quiet());
    assert_eq!(engine.next().0, format!("DELETE /v1/commands/{command}"));
}

#[test]
fn a_client_that_stopped_listening_stops_its_commands() {
    let engine = Engine::start(&recorded().status);
    let (call, case) = cancel(1);
    engine.answer(Script {
        result: Some(case.result),
        ..engine.script()
    });
    let mut program = engine.program();
    let mut server = program.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    drop(server.stdout.take());
    let mut input = server.stdin.take().unwrap();
    input.write_all(format!("{call}\n").as_bytes()).unwrap();
    let command = engine.command_id();
    // Only an answer shows that nobody listens.
    input.write_all(format!("{}\n", ping(2)).as_bytes()).unwrap();
    assert_eq!(ended(&mut server), 0);
    assert_eq!(engine.next().0, format!("DELETE /v1/commands/{command}"));
}

/// It takes every request, and never answers from some point on.
#[test]
fn an_engine_that_says_nothing_does_not_hold_up_the_end() {
    let status = recorded().status;
    let silent = Script {
        status: None,
        result: None,
        completion: None,
    };
    let silent_later = Script {
        status: Some(status.clone()),
        ..silent.clone()
    };
    for (script, last) in [(silent, "GET /v1/status"), (silent_later, "POST /v1/commands")] {
        let engine = Engine::start(&status);
        engine.answer(script);
        let mut conversation = Conversation::start(&mut engine.program());
        conversation.say(&cancel(1).0);
        while engine.next().0 != last {}
        assert_eq!(conversation.end(), Ending::quiet(), "{last}");
    }
}

#[test]
fn who_works_on_a_delegation_does_not_delegate() {
    let Recorded { status, cases } = recorded();
    let engine = Engine::start(&status);
    let mut conversation = Conversation::start(engine.program().env("AI_USAGE_DELEGATION_DEPTH", "1"));
    for about in ["routes for a request", "a new job"] {
        let case = cases.iter().find(|case| case.about == about).unwrap();
        conversation.say(&case.call);
        let answer: Value = serde_json::from_str(&conversation.line().unwrap()).unwrap();
        let refusal = &answer["result"]["structuredContent"]["refusal"];
        assert_eq!(refusal["reason"], "recursive-delegation", "{about}");
    }
    assert_eq!(conversation.end(), Ending::quiet());
    assert!(engine.asked.try_recv().is_err(), "the engine was asked");
}

fn ping(id: u32) -> String {
    json!({ "jsonrpc": "2.0", "id": id, "method": "ping" }).to_string()
}

fn pong(id: u32) -> String {
    json!({ "result": {}, "jsonrpc": "2.0", "id": id }).to_string()
}

/// What the engine answers. It takes a request and says nothing where there is no answer.
#[derive(Clone)]
struct Script {
    status: Option<Value>,
    /// `<command>` stands for the identifier of the command.
    result: Option<Value>,
    completion: Option<Value>,
}

/// An engine that the server finds, and which does what the test says.
struct Engine {
    home: Home,
    /// The file that leads to it.
    file: Value,
    served: Arc<Mutex<Served>>,
    /// Each request, as `METHOD path`, and its body.
    asked: Receiver<(String, Value)>,
}

struct Served {
    script: Script,
    events: Vec<TcpStream>,
    sequence: u32,
}

impl Engine {
    fn start(status: &Value) -> Self {
        let home = Home::new();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let paths = RuntimePaths::resolve(
            &Environment {
                variable: &|name| (name == "HOME").then(|| home.path().into()),
                system_home: None,
                working_directory: Some(home.path().to_owned()),
            },
            Some(&home.at("installation")),
        );
        let paths = paths.unwrap();
        let rendezvous = Rendezvous {
            instance_id: InstanceId::parse(status["instanceId"].as_str().unwrap()).unwrap(),
            port: listener.local_addr().unwrap().port(),
            target: TargetId::of(&paths),
            token: Token::random(),
        };
        let mut directories = std::fs::DirBuilder::new();
        directories.recursive(true).mode(0o700).create(&paths.state).unwrap();
        let served = Arc::new(Mutex::new(Served {
            script: Script {
                status: Some(status.clone()),
                result: None,
                completion: None,
            },
            events: Vec::new(),
            sequence: 0,
        }));
        let (tell, asked) = channel();
        let serving = Arc::clone(&served);
        // It waits for the next request until the tests are over.
        std::thread::spawn(move || {
            let mut unanswered = Vec::new();
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let Some((request, body)) = request_of(&mut stream) else {
                    continue;
                };
                // The server may answer its client at once, and the test then looks for what was asked.
                if tell.send((request.clone(), body.clone())).is_err() {
                    return;
                }
                unanswered.extend(serving.lock().unwrap().serve(&request, &body, stream));
            }
        });
        let engine = Self {
            file: serde_json::from_str(&rendezvous.document()).unwrap(),
            home,
            served,
            asked,
        };
        engine.publish(&Map::new());
        engine
    }

    /// Leaves the file that leads to it, with these changes.
    fn publish(&self, changes: &Map<String, Value>) {
        use std::os::unix::fs::OpenOptionsExt as _;
        let mut options = std::fs::OpenOptions::new();
        let file = options.write(true).create(true).truncate(true).mode(0o600);
        let mut file = file
            .open(self.home.at(".config/ai-usage/engine/rendezvous.json"))
            .unwrap();
        file.write_all(changed(&self.file, changes).to_string().as_bytes())
            .unwrap();
    }

    /// The server under test, which belongs to the installation of this engine.
    fn program(&self) -> Command {
        let mut program = self.home.program();
        program.env("AI_USAGE_ROOT_DIR", self.home.at("installation"));
        program
    }

    fn script(&self) -> Script {
        self.served.lock().unwrap().script.clone()
    }

    fn answer(&self, script: Script) {
        self.served.lock().unwrap().script = script;
    }

    /// Tells everybody that this command ended.
    fn tell(&self, completion: &Value, command_id: &str) {
        self.served.lock().unwrap().complete(completion, command_id);
    }

    fn next(&self) -> (String, Value) {
        self.asked.recv_timeout(LONGEST).unwrap()
    }

    /// The identifier of the next command that it is given.
    fn command_id(&self) -> String {
        loop {
            let (request, body) = self.next();
            if request == "POST /v1/commands" {
                return body["commandId"].as_str().unwrap().to_owned();
            }
        }
    }
}

impl Served {
    /// Gives the stream back when nothing was answered, so that it stays open.
    fn serve(&mut self, request: &str, body: &Value, mut stream: TcpStream) -> Option<TcpStream> {
        let Script {
            status,
            result,
            completion,
        } = self.script.clone();
        let answer = match request {
            "GET /v1/status" => status,
            "GET /v1/events" => {
                let head = "HTTP/1.1 200 X\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n";
                // Who asked may be gone.
                if stream.write_all(head.as_bytes()).is_ok() {
                    self.events.push(stream);
                }
                self.tell(&json!({ "event": "status", "status": status }));
                return None;
            }
            "POST /v1/commands" => {
                let command_id = body["commandId"].as_str().unwrap();
                if let Some(completion) = completion {
                    self.complete(&completion, command_id);
                }
                result.map(|result| known(&result, command_id))
            }
            _ => {
                let command_id = request.strip_prefix("DELETE /v1/commands/").unwrap();
                result.map(|_| {
                    json!({
                        "commandId": command_id,
                        "disposition": "cancelled",
                        "instanceId": self.instance_id(),
                        "protocolVersion": 5,
                    })
                })
            }
        };
        let Some(answer) = answer else {
            return Some(stream);
        };
        let answer = answer.to_string();
        let head = "HTTP/1.1 200 X\r\ncontent-type: application/json\r\nconnection: close\r\ncontent-length:";
        drop(stream.write_all(format!("{head} {}\r\n\r\n{answer}", answer.len()).as_bytes()));
        None
    }

    fn complete(&mut self, completion: &Value, command_id: &str) {
        let completion = known(completion, command_id);
        self.tell(&json!({ "event": "command-completed", "completion": completion }));
    }

    /// To everybody who listens to the events.
    fn tell(&mut self, event: &Value) {
        self.sequence += 1;
        let event_id = format!("event:{}", self.sequence);
        let mut event = event.clone();
        event["eventId"] = json!(event_id);
        event["instanceId"] = self.instance_id();
        event["sequence"] = json!(self.sequence);
        let frame = format!("id: {event_id}\nevent: usage-engine\ndata: {event}\n\n");
        self.events
            .retain_mut(|stream| stream.write_all(frame.as_bytes()).is_ok());
    }

    fn instance_id(&self) -> Value {
        self.script
            .status
            .as_ref()
            .map_or(Value::Null, |status| status["instanceId"].clone())
    }
}

/// The document with the identifier of the command in it.
fn known(document: &Value, command_id: &str) -> Value {
    serde_json::from_str(&document.to_string().replace("<command>", command_id)).unwrap()
}

/// The method and the path of a request, and its body. `None` when nobody asked anything.
fn request_of(stream: &mut TcpStream) -> Option<(String, Value)> {
    let mut head = Vec::new();
    let mut byte = [0];
    while !head.ends_with(b"\r\n\r\n") {
        stream.read_exact(&mut byte).ok()?;
        head.extend(byte);
    }
    let head = String::from_utf8(head).unwrap();
    let length = head.lines().find_map(|line| line.strip_prefix("content-length: "));
    let mut body = vec![0; length.map_or(0, |length| length.parse().unwrap())];
    stream.read_exact(&mut body).ok()?;
    let (request, _) = head.split_once(" HTTP/1.1").unwrap();
    Some((request.to_owned(), serde_json::from_slice(&body).unwrap_or_default()))
}
