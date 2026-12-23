//! What the report means: identities, time ranges, counters, pricing, provenance, coverage, quotas and the canonical
//! JSON that is hashed. The Rust counterpart of `packages/report-core`.
//!
//! Every calculation takes its facts as arguments. This crate reads no file, clock, environment, process, database or
//! network, and any other crate may depend on it.
