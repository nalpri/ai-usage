//! The public web API: request, answer and refusal types of each operation, and the OpenAPI description made from them.
//!
//! These types are owned by the wire. Database rows, control credentials and private paths have no type here. Only
//! `ai-usage-web` depends on this crate.
//!
//! An operation is `POST /api/v1/<namespace>/<procedure>`, with its request as the JSON body (`{}` when it has none). It
//! answers 200 and its answer, or a status and `{"error": {"code", "message", "data"}}` as [`refusal`] describes it.
//!
//! # Adding an operation
//!
//! 1. Describe its request and its answer in the module of its namespace, as [`quota`] does. A type that says what it
//!    accepts ([`text`], [`number`]) states its bounds once, for the decoder and for the description.
//! 2. Implement [`Operation`](operation::Operation) for a type named after the procedure.
//! 3. Name that type in [`for_each_operation`]. This is the one registration: the description and the routes come from it.
//! 4. Implement `Answer<...>` for `Services` in `ai-usage-web`. Until then that crate does not compile.
//! 5. Run `bun run generate:api`. It writes `packages/api-client/openapi.json` again, and the TypeScript client from it.
//!
//! `packages/api-client/openapi.json` is the approved description. A test fails when it is not the one these types make,
//! and `bun run check:api` when a page written for an earlier description could no longer use this one.

pub mod answer;
pub mod bounds;
pub mod campaign;
pub mod choice;
pub mod delegation;
pub mod number;
pub mod openapi;
pub mod operation;
pub mod project_group;
pub mod quota;
pub mod read;
mod reader;
pub mod refusal;
pub mod report;
pub mod request;
pub mod runtime;
pub mod session;
pub mod skills;
pub mod sync;
pub mod text;
pub mod word;
pub mod work_attempts;
pub mod work_attention;
pub mod work_routing;
pub mod work_threads;

/// Gives the list of operations to a macro, as `<namespace module>::<operation type>, ...`.
#[macro_export]
macro_rules! for_each_operation {
    ($visit:ident) => {
        $visit! {
            campaign::LabelOverrides,
            campaign::SetLabelOverride,
            delegation::Cancel,
            delegation::Jobs,
            delegation::RecordAcceptance,
            delegation::SaveSettings,
            delegation::Settings,
            delegation::Simulate,
            project_group::Save,
            quota::Announcements,
            quota::History,
            report::ActivityRange,
            report::FocusedBreakdown,
            report::FocusedOverview,
            report::FocusedSupport,
            report::RevisionBootstrap,
            report::RevisionManifest,
            runtime::ReportPerfEnabled,
            session::CampaignChildren,
            session::Detail,
            session::Lookup,
            session::Neighbors,
            session::Page,
            session::Vcs,
            skills::CreateTargetDirectory,
            skills::KnownProjectPaths,
            skills::ManagedMarkdown,
            skills::Observations,
            skills::PreviewReconcileAll,
            skills::ProjectInventories,
            skills::ProjectMarkdown,
            skills::ReconcileAll,
            skills::ReconcileOne,
            skills::RefreshSnapshot,
            skills::SaveConfig,
            skills::SaveManagedMarkdown,
            skills::Snapshot,
            skills::ToggleProjection,
            sync::Fleet,
            sync::SetMachineLabel,
            work_attempts::List,
            work_attempts::Release,
            work_attempts::Start,
            work_attempts::Stop,
            work_attention::Attention,
            work_routing::Context,
            work_routing::Qualify,
            work_threads::Command,
            work_threads::Detail,
            work_threads::List,
        }
    };
}
