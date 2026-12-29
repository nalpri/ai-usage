//! What the report means: identities, time ranges, counters, pricing, provenance, coverage, quotas and the canonical
//! JSON that is hashed. The Rust counterpart of `packages/report-core`.
//!
//! Every calculation takes its facts as arguments, and any other crate may depend on this one. The boundary check
//! refuses a list of known database, runtime and network crates here, and guarantees no more. The rest is for the author
//! and the review: no file, clock, environment, process or network, through the standard library or another crate. The
//! one exception is `jiff`, which looks up the rules of a named time zone in the data of the host.

pub mod campaigns;
pub mod checkout;
pub mod delegation;
pub mod desktop_session;
pub mod executor;
pub mod instant;
pub mod jira_issue;
pub mod jira_sync;
pub mod json_input;
pub mod json_output;
pub mod json_parts;
pub mod launch_evidence;
pub mod lineage;
pub mod model_identity;
pub mod pricing;
pub mod project;
pub mod provenance;
pub mod provider;
pub mod pull_request;
pub mod quota;
pub mod review;
pub mod served_row;
pub mod skill_observation;
pub mod source_turn;
pub mod stored_row;
pub mod text;
pub mod text_order;
pub mod time_zone;
pub mod unseen;
pub mod usage_row;
pub mod vocabulary;
pub mod work_command;
pub mod work_fact;
pub mod work_link;
pub mod work_observation;
pub mod work_reading;
pub mod work_thread;
