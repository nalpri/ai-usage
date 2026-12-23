//! What the report means: identities, time ranges, counters, pricing, provenance, coverage, quotas and the canonical
//! JSON that is hashed. The Rust counterpart of `packages/report-core`.
//!
//! Every calculation takes its facts as arguments, and any other crate may depend on this one. The boundary check keeps
//! database, runtime and network crates out of what it is made of. The rest is for the author and the review: no file,
//! clock, environment or process through the standard library. The one exception is `jiff`, which looks up the rules of
//! a named time zone in the data of the host.
