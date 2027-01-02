//! The collection sources: bounded readers of local histories, adapters of the installed provider clients, and the
//! normalized observations, warnings and checkpoints they return. The Rust counterpart of `packages/local-collectors`
//! and of the history readers of `packages/local-machine`.
//!
//! A source publishes nothing and opens no usage database. The web server reaches this crate through
//! `ai-usage-session-detail` alone, which reads one Session when a page asks for it. The CLI and the MCP server never
//! depend on it, directly or not.

mod cache;
pub mod checkouts;
pub mod claude_sessions;
pub mod client_answers;
mod codex_app_server;
pub mod codex_sessions;
pub mod cursor_sessions;
mod dates;
pub mod desktop_sessions;
pub mod executors;
mod foreign_database;
mod http_status;
pub mod input;
pub mod jira_issues;
mod jsonl;
mod known_databases;
pub mod local_git;
pub mod opencode_sessions;
mod pattern;
pub mod pull_requests;
pub mod quota;
pub mod reviews;
pub mod rtk_savings;
mod session_label;
mod session_vcs;
mod small_files;
pub mod ssh_config;
pub mod warning;
