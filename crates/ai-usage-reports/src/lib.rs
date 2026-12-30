//! Assembling what a client reads: support, Overview, Breakdown, Campaign and Session projections, quota history,
//! portable reports and the preview of a merge. The Rust counterpart of `packages/report-data` and
//! `packages/usage-merge`.
//!
//! It reads through `ai-usage-store`. Applying a merge belongs to the engine.

pub mod activity;
pub mod breakdown;
mod calendar;
pub mod overview;
pub mod portable;
pub mod quota;
pub mod report;
pub mod scope;
pub mod sessions;
pub mod skills;
pub mod support;
