//! Skills: a library of them in a repository of a person, linked into the directories that coding tools read, and the ones
//! that projects have of their own.
//!
//! All of these directories belong to the person. [`library::Library`] is what the other crates use, and [`alone_at`] where
//! they change such a directory themselves.

pub mod diagnostic;
pub mod digest;
mod directory;
mod files;
pub mod library;
pub mod lock;
pub mod markdown;
pub mod name;
mod path;
pub mod plan;
pub mod project;
pub mod projection;
mod recovery;
pub mod settings;
pub mod source;
pub mod state;
mod target;
mod write;

pub use target::alone_at;
