//! Reading the usage database: query-only connections, decoders of every supported stored format, exact revisions and
//! bounded pages. The Rust counterpart of the `reader` entry of `packages/usage-store`.
//!
//! A reader creates, migrates, repairs and checkpoints nothing. Whatever changes the database belongs to
//! `ai-usage-store-writer`.
