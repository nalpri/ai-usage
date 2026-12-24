//! The machine identity and the operator configuration: where they are, how the home and the installation combine, and
//! field-scoped updates under a file lock. The Rust counterpart of the configuration side of `packages/local-machine`.
//!
//! [`paths::RuntimePaths`] says where everything is, from the environment. [`files::ConfigFiles`] reads the two
//! configuration files and the machine identity. What they say together is a [`config::Config`].
//!
//! Reading histories belongs to `ai-usage-sources`. Any crate above the Skills workflows may depend on this one.

pub mod catalogue;
pub mod config;
pub mod error;
mod field;
pub mod files;
pub mod harness_paths;
pub mod machine;
pub mod paths;
mod private_files;
pub mod sections;
mod vocabulary;
