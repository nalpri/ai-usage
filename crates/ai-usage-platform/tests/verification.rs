//! What the `verification` feature adds, seen from outside a process, and that a build without it has none of it.
//!
//! The process is this test program run again: `probe` does its work only there.

// clippy.toml covers the tests themselves and not the functions they share.
#![allow(clippy::unwrap_used, reason = "a test stops where it fails")]

use std::os::unix::process::ExitStatusExt as _;
use std::process::{Command, Output};

use ai_usage_platform::clock::Clock;
use ai_usage_platform::interruption::{InterruptionPoint, interruption_point};

const PROBE: &str = "PLATFORM_PROBE";
const IS_VERIFICATION: bool = cfg!(feature = "verification");

/// Put together at run time: written whole, a name would be in this program whatever the crate holds.
fn variable(parts: &[&str]) -> String {
    parts.join("_")
}

fn clock_variable() -> String {
    variable(&["AI", "USAGE", "VERIFICATION", "CLOCK"])
}

fn interruption_variable() -> String {
    variable(&["VERIFICATION", "INTERRUPTION"])
}

#[test]
fn probe() {
    if std::env::var_os(PROBE).is_none() {
        return;
    }
    let clock = Clock::from_environment().unwrap();
    eprintln!("now={}", clock.now().as_millisecond());
    interruption_point(InterruptionPoint::QuotaImport, || true);
    eprintln!("after quota-import");
    interruption_point(InterruptionPoint::Publication, || false);
    eprintln!("after publication");
}

fn run_probe(variables: &[(String, &str)]) -> (Output, String) {
    let output = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "probe", "--nocapture"])
        .env(PROBE, "1")
        .envs(variables.iter().map(|(name, value)| (name, value)))
        .output()
        .unwrap();
    let stderr = String::from_utf8(output.stderr.clone()).unwrap();
    (output, stderr)
}

#[test]
fn only_a_verification_build_contains_the_names_of_the_variables() {
    let program = std::fs::read(std::env::current_exe().unwrap()).unwrap();
    for name in [clock_variable(), interruption_variable()] {
        let is_present = program.windows(name.len()).any(|window| window == name.as_bytes());
        assert_eq!(is_present, IS_VERIFICATION, "{name}");
    }
}

#[test]
fn only_a_verification_build_reads_the_stated_clock() {
    let (output, stderr) = run_probe(&[(clock_variable(), "frozen:1234567890123")]);
    assert!(output.status.success(), "{stderr}");
    assert_eq!(stderr.contains("now=1234567890123\n"), IS_VERIFICATION, "{stderr}");
}

#[test]
fn a_clock_that_cannot_be_read_stops_a_verification_build() {
    let (output, stderr) = run_probe(&[(clock_variable(), "tomorrow")]);
    assert_eq!(output.status.success(), !IS_VERIFICATION, "{stderr}");
    assert_eq!(stderr.contains("now="), !IS_VERIFICATION, "{stderr}");
}

#[test]
fn only_a_verification_build_ends_at_the_requested_point() {
    const SIGKILL: i32 = 9;
    for (point, line, reached) in [
        (
            "quota-import",
            "interrupted at quota-import, transaction open: true\n",
            0,
        ),
        (
            "publication",
            "interrupted at publication, transaction open: false\n",
            1,
        ),
    ] {
        let (output, stderr) = run_probe(&[(interruption_variable(), point)]);
        let passed = stderr.lines().filter(|line| line.starts_with("after ")).count();
        if IS_VERIFICATION {
            assert_eq!(output.status.signal(), Some(SIGKILL), "{stderr}");
            assert!(stderr.ends_with(line), "{stderr}");
            assert_eq!(passed, reached, "{stderr}");
        } else {
            assert!(output.status.success(), "{stderr}");
            assert_eq!(passed, 2, "{stderr}");
        }
    }
}

#[test]
fn an_unknown_or_absent_point_interrupts_nothing() {
    for variables in [vec![], vec![(interruption_variable(), "elsewhere")]] {
        let (output, stderr) = run_probe(&variables);
        assert!(output.status.success(), "{stderr}");
        assert!(stderr.ends_with("after publication\n"), "{stderr}");
    }
}
