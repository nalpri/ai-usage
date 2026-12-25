//! What the tests that start a server share.
#![allow(
    unreachable_pub,
    clippy::unwrap_used,
    reason = "each test binary has it as a module of its own"
)]

use std::net::{Ipv4Addr, TcpListener};
use std::sync::atomic::{AtomicU32, Ordering};

/// A port that is free, and that the system gives to nobody by itself: it takes those from 32768 on for the connections
/// and the servers that name none, so that one of them could have it before the server of a test does.
pub fn free_port() -> u16 {
    const FIRST: u32 = 10_000;
    const COUNT: u32 = 20_000;
    static ASKED: AtomicU32 = AtomicU32::new(0);
    // Two test programs at once begin at other places.
    let begin = std::process::id() % (COUNT / 100) * 100;
    (0..COUNT)
        .map(|_| FIRST + (begin + ASKED.fetch_add(1, Ordering::Relaxed)) % COUNT)
        .map(|port| u16::try_from(port).unwrap())
        .find(|port| TcpListener::bind((Ipv4Addr::LOCALHOST, *port)).is_ok())
        .unwrap()
}
