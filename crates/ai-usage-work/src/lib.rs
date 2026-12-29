//! Work: the threads, attention facts, reviews and delegation jobs as the operator reads them, the admission rules, and
//! the commands sent to the engine.
//!
//! The engine alone starts, stops and records a worker.

pub mod attention;
pub mod context;
pub mod delegation;
pub mod issues;
pub mod routing;
pub mod threads;
