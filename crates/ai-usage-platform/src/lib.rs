//! What the product asks of its host: the wall clock, the time zone, the environment and its paths, private files written
//! atomically, child processes with bounds, and log lines.
//!
//! It knows nothing of reports, sources or the store, and any crate that reads or changes the host may depend on it.
//! `ai-usage-domain` does not.
//!
//! The `verification` feature adds what the verification harness steers from outside: the stated clock of [`clock`] and
//! the interruption points of [`interruption`]. A production build has neither.

mod aside;
pub mod clock;
pub mod event_log;
pub mod interruption;
pub mod journal;
pub mod process;
pub mod time_zone;
