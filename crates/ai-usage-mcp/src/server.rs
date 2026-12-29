//! The conversation with one client. Its messages come in on one side, one on a line, and only answers go out on the
//! other.
//!
//! Whatever needs no engine is answered as soon as the messages that came with it are read, so that a request can still
//! be cancelled by one of them. A command for the engine runs beside the conversation, until it ends or is cancelled. A
//! request that was cancelled is not answered.

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use ai_usage_control::client::CancellationToken;
use ai_usage_control::command::Command;
use serde_json::{Value, json};
use tokio::io::{AsyncRead, AsyncReadExt as _, AsyncWrite, AsyncWriteExt as _};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};
use tokio::task::{self, JoinError, JoinHandle, JoinSet};
use tokio::time::timeout;

use crate::arguments;
use crate::delegation::{self, Caller, RETRIEVED_DATA, Step};
use crate::engine::Engine;
use crate::message::{ErrorCode, Failure, Message, RequestId, answer};
use crate::parameters::{CALL_TOOL, INITIALIZE, LIST_TOOLS, complaint};
use crate::tools::{Tool, failed};

/// The newest first. A client that asks for another one gets that.
const PROTOCOL_VERSIONS: [&str; 5] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05", "2024-10-07"];
const VERSION: &str = "0.1.0";

const CHUNK: usize = 64 * 1024;
/// With the end of its line. A longer message ends the conversation, since nobody can tell where the next one begins.
const LONGEST_MESSAGE: usize = 10 * 1024 * 1024;
/// A client that leaves more than that of its answers does not read them.
const MOST_UNREAD: usize = 32 * 1024 * 1024;
/// For the last answers, once the client sends nothing more.
const LAST_ANSWERS: Duration = Duration::from_secs(1);
/// For the engine to stop what the client asked for. The client of the engine gives it one second.
const LAST_COMMANDS: Duration = Duration::from_secs(2);

pub(crate) struct Server {
    pub(crate) engine: Engine,
    /// Whether this process works on what somebody delegated.
    pub(crate) is_delegated: bool,
    pub(crate) tools: Vec<(Tool, Value)>,
}

impl Server {
    /// Answers a client until it has nothing more to say, or does not read what it is told.
    pub(crate) async fn serve(
        &self,
        mut input: impl AsyncRead + Unpin,
        output: impl AsyncWrite + Unpin + Send + 'static,
    ) {
        let (answers, writing) = Answers::to(output);
        let mut conversation = Conversation {
            answers,
            client: None,
            commands: JoinSet::new(),
            running: Vec::new(),
            server: self,
        };
        let mut chunk = vec![0; CHUNK];
        // What came of a line so far.
        let mut line = Vec::new();
        while conversation.answers.are_read() {
            tokio::select! {
                read = input.read(&mut chunk) => {
                    let Ok(length @ 1..) = read else { break };
                    if line.len() + length > LONGEST_MESSAGE {
                        break;
                    }
                    let received = &chunk[..length];
                    let Some(end) = received.iter().rposition(|byte| *byte == b'\n') else {
                        line.extend_from_slice(received);
                        continue;
                    };
                    let (lines, rest) = received.split_at(end);
                    line.extend_from_slice(lines);
                    conversation.hear(line.split(|byte| *byte == b'\n').filter_map(Message::read));
                    line = rest.strip_prefix(b"\n").unwrap_or(rest).to_vec();
                }
                Some(ended) = conversation.commands.join_next_with_id() => conversation.tell(ended),
                // The client does not listen any more.
                () = conversation.answers.lines.closed() => break,
            }
        }
        conversation.end(writing).await;
    }
}

struct Conversation<'a> {
    answers: Answers,
    /// What the client called itself when it introduced itself.
    client: Option<String>,
    /// Each gives the result of a call.
    commands: JoinSet<Value>,
    running: Vec<Running>,
    server: &'a Server,
}

/// A request that waits for the engine.
struct Running {
    id: RequestId,
    cancelled: CancellationToken,
    task: task::Id,
}

#[derive(Clone, Copy)]
enum Method {
    Initialize,
    Ping,
    ListTools,
    CallTool,
}

impl Method {
    fn named(name: &str) -> Option<Self> {
        match name {
            "initialize" => Some(Self::Initialize),
            "ping" => Some(Self::Ping),
            "tools/list" => Some(Self::ListTools),
            "tools/call" => Some(Self::CallTool),
            _ => None,
        }
    }
}

struct Request {
    id: RequestId,
    method: Method,
    params: Option<Value>,
    is_cancelled: bool,
}

impl Conversation<'_> {
    /// Takes the messages that came in together. A cancellation among them is for any of the requests.
    fn hear(&mut self, messages: impl Iterator<Item = Message>) {
        let (mut requests, mut cancelled) = (Vec::new(), Vec::new());
        for Message { id, method, params } in messages {
            match (id, Method::named(&method)) {
                (Some(id), Some(method)) => requests.push(Request {
                    id,
                    method,
                    params,
                    is_cancelled: false,
                }),
                (Some(id), None) => {
                    let failure = Failure::new(ErrorCode::MethodNotFound, "Method not found");
                    self.answers.send(answer(&id, Err(failure)));
                }
                (None, _) if method == "notifications/cancelled" => {
                    cancelled.extend(params.as_ref().and_then(cancelled_request));
                }
                (None, _) => {}
            }
        }
        for id in cancelled {
            // Where two of them have one identifier, the last one is meant.
            if let Some(request) = requests.iter_mut().rfind(|request| request.id == id) {
                request.is_cancelled = true;
            } else if let Some(running) = self.running.iter().rfind(|running| running.id == id) {
                running.cancelled.cancel();
            }
        }
        for request in requests.into_iter().filter(|request| !request.is_cancelled) {
            self.take(request);
        }
    }

    fn take(&mut self, Request { id, method, params, .. }: Request) {
        let params = params.as_ref();
        let outcome = match method {
            Method::Initialize => self.initialize(params),
            Method::Ping => Ok(json!({})),
            Method::ListTools => self.list_tools(params),
            Method::CallTool => match self.call_tool(params) {
                Ok(Step::Done(result)) => Ok(result),
                Ok(Step::Ask(tool, command)) => return self.ask(id, tool, command),
                Err(failure) => Err(failure),
            },
        };
        self.answers.send(answer(&id, outcome));
    }

    fn initialize(&mut self, params: Option<&Value>) -> Result<Value, Failure> {
        if let Some(complaint) = complaint(&INITIALIZE, params) {
            return Err(Failure::new(ErrorCode::Internal, complaint));
        }
        let asked = |member: &str| params.map(|params| &params[member]);
        self.client = asked("clientInfo").and_then(|client| client["name"].as_str().map(str::to_owned));
        let version = asked("protocolVersion").and_then(Value::as_str);
        let version = PROTOCOL_VERSIONS.iter().find(|known| Some(**known) == version);
        Ok(json!({
            "protocolVersion": version.unwrap_or(&PROTOCOL_VERSIONS[0]),
            "capabilities": { "tools": { "listChanged": true } },
            "serverInfo": { "name": "ai-usage", "version": VERSION },
            // The TypeScript server goes on with how to delegate, up to `delegation.status`, which is not here yet.
            "instructions": RETRIEVED_DATA,
        }))
    }

    fn list_tools(&self, params: Option<&Value>) -> Result<Value, Failure> {
        if let Some(complaint) = params.and_then(|params| complaint(&LIST_TOOLS, Some(params))) {
            return Err(Failure::new(ErrorCode::Internal, complaint));
        }
        let tools: Vec<&Value> = self.server.tools.iter().map(|(_, definition)| definition).collect();
        Ok(json!({ "tools": tools }))
    }

    fn call_tool(&self, params: Option<&Value>) -> Result<Step, Failure> {
        let invalid = |message: String| Failure::new(ErrorCode::InvalidParams, message);
        if let Some(complaint) = complaint(&CALL_TOOL, params) {
            return Err(invalid(format!("Invalid tools/call request: {complaint}")));
        }
        let params = params.unwrap_or(&Value::Null);
        if params.get("requestState").is_some_and(|state| !state.is_string()) {
            let failure = invalid("Invalid or expired requestState".to_owned());
            return Err(failure.with_data(json!({ "reason": "invalid_request_state" })));
        }
        let name = params["name"].as_str().unwrap_or_default();
        let tools = &self.server.tools;
        let Some((tool, definition)) = tools.iter().find(|(_, definition)| definition["name"] == name) else {
            return Err(invalid(format!("Tool {name} not found")));
        };
        let none = json!({});
        let arguments = params.get("arguments").unwrap_or(&none);
        if let Some(refusal) = arguments::refusal(name, &definition["inputSchema"], arguments) {
            return Ok(Step::Done(failed(&refusal)));
        }
        // Newer clients say who they are with each request.
        let client = &params["_meta"]["io.modelcontextprotocol/clientInfo"]["name"];
        let caller = Caller {
            is_delegated: self.server.is_delegated,
            name: client.as_str().map(str::to_owned).or_else(|| self.client.clone()),
        };
        Ok(delegation::begin(*tool, arguments, &caller))
    }

    fn ask(&mut self, id: RequestId, tool: Tool, command: Command) {
        let cancelled = CancellationToken::new();
        let (engine, stopped) = (self.server.engine.clone(), cancelled.clone());
        let asked = async move { delegation::finish(tool, engine.run(command, &stopped).await) };
        let task = self.commands.spawn(asked).id();
        self.running.push(Running { id, cancelled, task });
    }

    fn tell(&mut self, ended: Result<(task::Id, Value), JoinError>) {
        let (task, outcome) = match ended {
            Ok((task, result)) => (task, Ok(result)),
            // A defect of this program. Whoever waits for the answer is told all the same.
            Err(error) => (error.id(), Err(Failure::new(ErrorCode::Internal, "Internal error"))),
        };
        let Some(index) = self.running.iter().position(|running| running.task == task) else {
            return;
        };
        let Running { id, cancelled, .. } = self.running.remove(index);
        if !cancelled.is_cancelled() {
            self.answers.send(answer(&id, outcome));
        }
    }

    /// The client is gone, or said its last word: nobody waits for the engine any more.
    async fn end(mut self, writing: JoinHandle<()>) {
        for running in &self.running {
            running.cancelled.cancel();
        }
        drop(
            timeout(LAST_COMMANDS, async {
                while self.commands.join_next().await.is_some() {}
            })
            .await,
        );
        drop(self.answers);
        drop(timeout(LAST_ANSWERS, writing).await);
    }
}

fn cancelled_request(params: &Value) -> Option<RequestId> {
    let is_valid = params.get("reason").is_none_or(Value::is_string);
    RequestId::read(&params["requestId"]).filter(|_| is_valid)
}

/// The answers that wait for the client. A task of its own writes them, so a client that is slow to read them holds
/// nothing up.
struct Answers {
    lines: UnboundedSender<Vec<u8>>,
    /// The bytes of the lines that nobody began to write.
    waiting: Arc<AtomicUsize>,
}

impl Answers {
    fn to(output: impl AsyncWrite + Unpin + Send + 'static) -> (Self, JoinHandle<()>) {
        let (lines, received) = unbounded_channel();
        let waiting = Arc::new(AtomicUsize::new(0));
        let writing = tokio::spawn(write(output, received, Arc::clone(&waiting)));
        (Self { lines, waiting }, writing)
    }

    fn send(&self, line: Vec<u8>) {
        self.waiting.fetch_add(line.len(), Ordering::Relaxed);
        // The end of the writer ends the conversation.
        drop(self.lines.send(line));
    }

    fn are_read(&self) -> bool {
        self.waiting.load(Ordering::Relaxed) <= MOST_UNREAD
    }
}

async fn write(mut output: impl AsyncWrite + Unpin, mut lines: UnboundedReceiver<Vec<u8>>, waiting: Arc<AtomicUsize>) {
    while let Some(line) = lines.recv().await {
        waiting.fetch_sub(line.len(), Ordering::Relaxed);
        if output.write_all(&line).await.is_err() || output.flush().await.is_err() {
            return;
        }
    }
}
