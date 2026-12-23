//! The program: what it listens on, and how it starts and stops.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

use std::io::{BufRead as _, BufReader, Read as _, Write as _};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::process::{Child, Command, Stdio};

use tempfile::TempDir;

fn server(home: &TempDir, port: &str) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_ai-usage-web"));
    command
        .env_clear()
        .env("HOME", home.path())
        .env("PORT", port)
        .current_dir(home.path())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    command
}

struct Running(Child);

impl Drop for Running {
    fn drop(&mut self) {
        // One that has ended already is no failure.
        let _is_killed = self.0.kill();
        let _status = self.0.wait();
    }
}

/// A port that was free a moment ago.
fn free_port() -> u16 {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    listener.local_addr().unwrap().port()
}

#[test]
fn it_answers_on_the_loopback_until_it_is_told_to_stop() {
    let home = TempDir::new().unwrap();
    let port = free_port();
    let mut running = Running(server(&home, &port.to_string()).spawn().unwrap());
    let mut line = String::new();
    BufReader::new(running.0.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    assert_eq!(line, format!("Listening on http://127.0.0.1:{port}/\n"));

    let ask = |head: &str| {
        let mut connection = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        connection.write_all(head.as_bytes()).unwrap();
        let mut answer = String::new();
        connection.read_to_string(&mut answer).unwrap();
        answer
    };
    let answer = ask("GET /api/v1/openapi.json HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\n\r\n");
    assert!(answer.starts_with("HTTP/1.1 200 OK\r\n"), "{answer}");
    let answer = ask("GET /api/v1/openapi.json HTTP/1.1\r\nconnection: close\r\n\r\n");
    assert!(answer.starts_with("HTTP/1.1 400 Bad Request\r\n"), "{answer}");
    assert!(answer.contains(r#""code":"MissingHost""#), "{answer}");

    // A second server does not take the port of the first.
    let second = server(&home, &port.to_string()).output().unwrap();
    assert_eq!(second.status.code(), Some(1));
    let error = String::from_utf8(second.stderr).unwrap();
    assert!(
        error.starts_with(&format!("The web server cannot listen on http://127.0.0.1:{port}/: ")),
        "{error}"
    );

    let stopped = Command::new("kill")
        .args(["-TERM", &running.0.id().to_string()])
        .status()
        .unwrap();
    assert!(stopped.success());
    assert_eq!(running.0.wait().unwrap().code(), Some(0));
    assert_eq!(home.path().read_dir().unwrap().count(), 0, "it wrote in the home");
}

#[test]
fn it_does_not_start_on_a_port_that_is_none() {
    let home = TempDir::new().unwrap();
    let output = server(&home, "03000").output().unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert_eq!(output.stdout, b"");
    assert_eq!(
        String::from_utf8(output.stderr).unwrap(),
        "PORT must be a canonical integer between 1 and 65535.\n"
    );
}
