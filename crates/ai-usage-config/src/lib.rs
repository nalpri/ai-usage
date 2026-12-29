//! The machine identity and the operator configuration: where they are, how the home and the installation combine, and
//! field-scoped updates under a file lock. The Rust counterpart of the configuration side of `packages/local-machine`.
//!
//! [`paths::RuntimePaths`] says where everything is, from the environment. [`files::ConfigFiles`] reads the two
//! configuration files and the machine identity. What they say together is a [`config::Config`]. The engine writes them,
//! and the web server writes the section of the Skills. [`files::ConfigFiles::ensure_machine`] gives the machine its
//! identity on the first start, [`files::ConfigFiles::update_home`] changes the home file, one section at a time, and
//! [`files::ConfigFiles::rename_machine`] gives the machine another name.
//!
//! Reading histories belongs to `ai-usage-sources`. Any crate above the Skills workflows may depend on this one.

pub mod catalogue;
pub mod config;
pub mod error;
mod field;
pub mod files;
pub mod harness_paths;
mod lock;
pub mod machine;
pub mod paths;
pub mod private_files;
pub mod sections;
pub mod update;
mod vocabulary;
