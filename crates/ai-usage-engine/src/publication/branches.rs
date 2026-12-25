//! What this machine knows of the branches of Work: whose they are, the names that its clones give to hosts, and their
//! default branches.

use std::path::PathBuf;

use ai_usage_config::sections::github::GithubSettings;
use ai_usage_sources::local_git::default_branch_of;
use ai_usage_sources::ssh_config::host_aliases;
use ai_usage_store::StoreError;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::work::{BranchFacts, WorkBranches, reconcile_branches};
use jiff::Timestamp;

use crate::own_machine::OwnMachine;

#[derive(Clone)]
pub(crate) struct LocalBranches {
    pub(crate) home: PathBuf,
    pub(crate) machine: OwnMachine,
}

impl LocalBranches {
    /// Brings the branches of the report that is served to the tasks. The configuration may add names of hosts to those
    /// of `~/.ssh/config`, or give another host to one of them. The memory that this took is given back.
    pub(crate) fn reconcile(
        &self,
        writer: &mut StoreWriter,
        settings: Option<GithubSettings>,
        now: Timestamp,
    ) -> Result<WorkBranches, StoreError> {
        let settings = settings.unwrap_or_default();
        let configured = settings.host_aliases.into_iter().flatten();
        let facts = BranchFacts {
            machine_id: &self.machine.current().id,
            host_aliases: host_aliases(&self.home).into_iter().chain(configured).collect(),
            shared_branches: &settings.shared_branches.unwrap_or_default(),
            default_branch_of: &default_branch_of,
        };
        let done = reconcile_branches(writer, &facts, now)?;
        writer.release_memory()?;
        Ok(done)
    }
}
