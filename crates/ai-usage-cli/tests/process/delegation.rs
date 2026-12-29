//! Exercise discovery, subscription, admission and completion in the installed program.
use super::{
    Answer, Child, INSTANCE, Machine, Signal, Stdio, TcpListener, TcpStream, Value, file_of, json, kill_process, leave,
    pid_of, request_of, respond, sleep, status, support, write,
};
use std::io::{Read as _, Write as _};
use std::time::{Duration, Instant};

const UNANSWERED: &str = "The usage engine could not answer the delegation command.";
const NO_ENGINE: &str = "No usage engine is running for this store. Delegation commands never start one: start the engine (bun run start) and retry.";

#[derive(Clone, Copy, PartialEq, Debug)]
enum Scenario {
    Complete,
    /// The engine says how the command ended, and that is no answer.
    Failed,
    NotAuthorised,
    /// The command arrives, and the connection ends without an answer.
    Lost,
    Cut,
    Interrupt,
    WrongMediaType,
    OtherStore,
    Busy,
}

#[test]
fn commands_reach_the_daemon_once_and_return_its_answers() {
    let golden: Value = serde_json::from_str(include_str!("../golden/work.json")).unwrap();
    // Choice and abstention exercise both forms of start.
    for (name, kind) in [
        ("qualify-delegation", "delegation"),
        ("qualify-delegation", "simulation"),
        ("start-delegation", "choice"),
        ("start-delegation", "abstain"),
        ("cancel-delegation", ""),
    ] {
        let case = case_for(&golden, name, kind);
        exchange(&golden, case, Scenario::Complete);
    }
}

fn case_for<'a>(golden: &'a Value, name: &str, kind: &str) -> &'a Value {
    golden["answers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| {
            c["command"]["command"] == name
                && c["command"]["selection"]["kind"]
                    .as_str()
                    .or(c["command"]["purpose"].as_str())
                    .unwrap_or("")
                    == kind
                && c["code"] == 0
                && !c["args"].as_array().unwrap().iter().any(|a| a == "--json")
        })
        .unwrap()
}

#[test]
fn a_start_is_never_repeated_even_when_the_connection_is_lost() {
    let golden: Value = serde_json::from_str(include_str!("../golden/work.json")).unwrap();
    let case = case_for(&golden, "start-delegation", "choice");
    for scenario in [
        Scenario::Failed,
        Scenario::OtherStore,
        Scenario::WrongMediaType,
        Scenario::Busy,
        Scenario::NotAuthorised,
        Scenario::Lost,
        Scenario::Cut,
        Scenario::Interrupt,
    ] {
        exchange(&golden, case, scenario);
    }
}

fn event(stream: &mut TcpStream, document: &Value) {
    let id = document["eventId"].as_str().unwrap();
    write!(stream, "id: {id}\nevent: usage-engine\ndata: {document}\n\n").unwrap();
}

#[derive(Default)]
struct Daemon {
    events: Option<TcpStream>,
    submitted: Vec<Value>,
    subscriptions: usize,
    cancellations: usize,
}

impl Daemon {
    fn serve(&mut self, mut stream: TcpStream, child: &Child, case: &Value, scenario: Scenario) {
        stream.set_nonblocking(false).unwrap();
        stream.set_read_timeout(Some(support::LONGEST)).unwrap();
        stream.set_write_timeout(Some(support::LONGEST)).unwrap();
        let request = request_of(&mut stream);
        if request.starts_with("GET /v1/status ") {
            if scenario == Scenario::NotAuthorised && !self.submitted.is_empty() {
                respond(&mut stream, 401, &json!({}));
            } else {
                respond(&mut stream, 200, &status());
            }
        } else if request.starts_with("GET /v1/events ") {
            self.subscriptions += 1;
            if scenario == Scenario::WrongMediaType {
                respond(&mut stream, 200, &status());
                return;
            }
            stream
                .write_all(b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n")
                .unwrap();
            event(
                &mut stream,
                &json!({"event":"status","eventId":"status-1","instanceId":INSTANCE,"sequence":1,"status":status()}),
            );
            self.events = Some(stream);
        } else if request.starts_with("DELETE /v1/commands/") {
            let id = &self.submitted[0]["commandId"];
            assert!(request.starts_with(&format!("DELETE /v1/commands/{} ", id.as_str().unwrap())));
            self.cancellations += 1;
            // The program waits a second for this answer, so it may be gone. What it says does not depend on it.
            let answer =
                json!({"commandId":id,"disposition":"finishing","instanceId":INSTANCE,"protocolVersion":5}).to_string();
            let length = answer.len();
            drop(write!(
                stream,
                "HTTP/1.1 200 X\r\ncontent-type: application/json\r\ncontent-length: {length}\r\nconnection: close\r\n\r\n{answer}"
            ));
        } else {
            assert!(request.starts_with("POST /v1/commands "));
            let length = request
                .lines()
                .find_map(|s| s.strip_prefix("content-length: "))
                .unwrap();
            let mut body = vec![0; length.parse().unwrap()];
            stream.read_exact(&mut body).unwrap();
            let body: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(body["command"], case["command"]);
            self.submitted.push(body);
            assert_eq!(self.submitted.len(), 1);
            let id = &self.submitted[0]["commandId"];
            if scenario == Scenario::Lost {
                return;
            }
            if scenario == Scenario::Busy {
                respond(&mut stream, 503, &json!({}));
                return;
            }
            respond(
                &mut stream,
                200,
                &json!({"admission":"accepted","commandId":id,"instanceId":INSTANCE,"ok":true,"protocolVersion":5}),
            );
            let mut events = self.events.take().unwrap();
            match scenario {
                Scenario::Complete | Scenario::Failed => {
                    let mut completion = if scenario == Scenario::Failed {
                        json!({"state":"failed","error":{"code":"transport-failed","message":"Private engine detail."}})
                    } else {
                        case["reply"].clone()
                    };
                    completion["commandId"] = id.clone();
                    completion["command"] = case["command"]["command"].clone();
                    completion["completedAt"] = json!(support::GENERATED_AT);
                    event(
                        &mut events,
                        &json!({"event":"command-completed","eventId":"completion:2","instanceId":INSTANCE,"sequence":2,"completion":completion}),
                    );
                }
                Scenario::NotAuthorised => drop(events),
                // EOF in the middle of a character makes the stream unreadable.
                Scenario::Cut => events.write_all(b"data: \xe2").unwrap(),
                Scenario::Interrupt => {
                    self.events = Some(events);
                    kill_process(pid_of(child), Signal::INT).unwrap();
                }
                Scenario::WrongMediaType | Scenario::OtherStore | Scenario::Busy | Scenario::Lost => unreachable!(),
            }
        }
    }
}

fn exchange(golden: &Value, case: &Value, scenario: Scenario) {
    let machine = Machine::new();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let other = Machine::new();
    let owner = if scenario == Scenario::OtherStore {
        &other
    } else {
        &machine
    };
    leave(&machine, &file_of(owner, &listener));
    write(machine.at("work/request"), golden["files"]["request"].as_str().unwrap()).unwrap();
    let mut child = machine
        .command("")
        .args(case["args"].as_array().unwrap().iter().map(|arg| arg.as_str().unwrap()))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut daemon = Daemon::default();
    let began = Instant::now();
    loop {
        if let Ok((stream, _)) = listener.accept() {
            daemon.serve(stream, &child, case, scenario);
        } else if child.try_wait().unwrap().is_some() {
            // It may have asked for something since the last look.
            while let Ok((stream, _)) = listener.accept() {
                daemon.serve(stream, &child, case, scenario);
            }
            break;
        } else if began.elapsed() >= support::LONGEST {
            drop(child.kill());
            drop(child.wait());
            panic!("no completion for {scenario:?}");
        } else {
            sleep(Duration::from_millis(5));
        }
    }
    let shown = Answer::of(child.wait_with_output().unwrap());
    assert_eq!(
        daemon.subscriptions,
        usize::from(scenario != Scenario::OtherStore),
        "{scenario:?}: {shown:?}"
    );
    assert_eq!(
        daemon.submitted.len(),
        usize::from(!matches!(scenario, Scenario::OtherStore | Scenario::WrongMediaType)),
        "{scenario:?}: {shown:?}"
    );
    // A command that left and is not known to have ended is asked to stop.
    let may_run = !matches!(
        scenario,
        Scenario::Complete | Scenario::Failed | Scenario::OtherStore | Scenario::WrongMediaType
    );
    assert_eq!(daemon.cancellations, usize::from(may_run), "{scenario:?}: {shown:?}");
    let expected = match scenario {
        Scenario::Complete => Answer {
            code: Some(0),
            stdout: case["stdout"].as_str().unwrap().into(),
            stderr: String::new(),
        },
        Scenario::Failed | Scenario::OtherStore | Scenario::Lost => Answer::failed(NO_ENGINE),
        Scenario::WrongMediaType | Scenario::NotAuthorised | Scenario::Cut => Answer::failed(UNANSWERED),
        Scenario::Busy => Answer::failed("The usage engine is busy; retry shortly."),
        Scenario::Interrupt => Answer {
            code: Some(130),
            ..Answer::failed("The delegation command was cancelled.")
        },
    };
    assert_eq!(shown, expected, "{scenario:?}");
}
