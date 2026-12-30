//! `skills.*`: the library of Skills of this machine, the directories that it is linked into, and the Skills that projects
//! have of their own.
//!
//! This server changes those files itself, as the TypeScript application does: the engine has the usage database and knows
//! nothing of them.
//!
//! What goes wrong is not told, neither to the page nor on the output of the server: the words for it name the files of a
//! person, and may quote them.

mod disk;
mod known_projects;
mod observations;
mod wire;

use std::convert::Infallible;
use std::io;
use std::path::PathBuf;

use ai_usage_config::files::ConfigFiles;
use ai_usage_config::sections;
use ai_usage_config::sections::source_policies::SourcePolicies;
use ai_usage_config::update::Section;
use ai_usage_contract::bounds;
use ai_usage_contract::operation::Operation;
use ai_usage_contract::refusal::{Family, Refusal};
use ai_usage_contract::request::EmptyRequest;
use ai_usage_contract::skills as contract;
use ai_usage_domain::text_order::TextOrder;
use ai_usage_platform::clock::Clock;
use ai_usage_skills::library::Library;
use ai_usage_skills::settings::Settings;
use ai_usage_store::local_projects::{LocalProject, local_projects};
use ai_usage_store::served::ServedRevision;
use ai_usage_store::{StoreError, StoreErrorReason, StoreSnapshot, text_order};
use serde_json::Value;

pub(crate) use self::disk::Disk;
use self::known_projects::known_projects;
use crate::operation::{Answer, Encoded, Failure};
use crate::services::Services;

impl Answer<contract::Snapshot> for Services {
    async fn answer(&self, _request: EmptyRequest) -> Result<Encoded<contract::Snapshot>, Failure> {
        self.with_library(|library| wire::snapshot(library.snapshot().ok()?))
            .await
    }
}

impl Answer<contract::RefreshSnapshot> for Services {
    /// Nothing is kept from one look to the next, so this is the same one.
    async fn answer(&self, _request: EmptyRequest) -> Result<Encoded<contract::RefreshSnapshot>, Failure> {
        self.with_library(|library| wire::snapshot(library.snapshot().ok()?))
            .await
    }
}

impl Answer<contract::PreviewReconcileAll> for Services {
    async fn answer(&self, _request: EmptyRequest) -> Result<Encoded<contract::PreviewReconcileAll>, Failure> {
        self.with_library(|library| wire::reconciliation(library.preview().ok()?))
            .await
    }
}

impl Answer<contract::ReconcileAll> for Services {
    async fn answer(&self, _request: EmptyRequest) -> Result<Encoded<contract::ReconcileAll>, Failure> {
        self.with_library(|library| wire::reconciliation(library.reconcile_all().ok()?))
            .await
    }
}

impl Answer<contract::ReconcileOne> for Services {
    async fn answer(&self, request: contract::SkillRequest) -> Result<Encoded<contract::ReconcileOne>, Failure> {
        self.with_library(move |library| wire::reconciliation(library.reconcile_skill(&request.skill_name).ok()?))
            .await
    }
}

impl Answer<contract::ToggleProjection> for Services {
    async fn answer(&self, request: contract::SkillToggle) -> Result<Encoded<contract::ToggleProjection>, Failure> {
        self.with_library(move |library| {
            let toggled = library.toggle_skill(&request.skill_name, request.enabled);
            wire::reconciliation(toggled.ok()?)
        })
        .await
    }
}

impl Answer<contract::CreateTargetDirectory> for Services {
    async fn answer(
        &self,
        request: contract::SkillTargetRequest,
    ) -> Result<Encoded<contract::CreateTargetDirectory>, Failure> {
        self.with_library(move |library| wire::snapshot(library.create_target(&request.target_id).ok()?))
            .await
    }
}

impl Answer<contract::SaveConfig> for Services {
    async fn answer(&self, request: contract::NewSkillsConfig) -> Result<Encoded<contract::SaveConfig>, Failure> {
        let settings = sections::skills::parse(&Value::Object(request.0)).ok();
        let Some(settings) = settings.and_then(contract::SkillsConfig::new) else {
            return Err(Refusal::invalid_request(contract::NewSkillsConfig::refusal()).into());
        };
        self.on_disk(move |files| {
            files.save(settings)?;
            wire::snapshot(files.library()?.snapshot().ok()?)
        })
        .await
    }
}

impl Answer<contract::ManagedMarkdown> for Services {
    async fn answer(&self, request: contract::SkillRequest) -> Result<Encoded<contract::ManagedMarkdown>, Failure> {
        self.with_library(move |library| wire::markdown(library.markdown(&request.skill_name).ok()?))
            .await
    }
}

impl Answer<contract::SaveManagedMarkdown> for Services {
    async fn answer(
        &self,
        request: contract::NewSkillMarkdown,
    ) -> Result<Encoded<contract::SaveManagedMarkdown>, Failure> {
        self.with_library(move |library| {
            let content = request.content.as_str();
            let write = library.write_markdown(&request.skill_name, &request.base_sha256, content);
            wire::save(write.ok()?)
        })
        .await
    }
}

impl Answer<contract::ProjectInventories> for Services {
    /// Somebody may save other settings while it is looked up where Sessions ran. As in the TypeScript application, the ones
    /// of before say how the Skills are looked at, and then which projects there are.
    async fn answer(&self, _request: EmptyRequest) -> Result<Encoded<contract::ProjectInventories>, Failure> {
        type Asked = contract::ProjectInventories;
        let before = self.with_files::<Asked, _>(|files| Some((files.settings()?, files.settings()?)));
        let (of_the_look, of_the_projects) = before.await?;
        let found = self.projects_of_sessions::<Asked>().await?;
        self.on_disk(move |files| {
            let projects = of_the_projects.projects(&files.paths_of_projects(found)?).ok()?;
            wire::inventories(files.library_of(of_the_look)?.project_inventories(&projects).ok()?)
        })
        .await
    }
}

impl Answer<contract::ProjectMarkdown> for Services {
    /// Here only the projects are the ones of before. How their Skills are looked at is read again.
    async fn answer(
        &self,
        request: contract::ProjectSkillRequest,
    ) -> Result<Encoded<contract::ProjectMarkdown>, Failure> {
        type Asked = contract::ProjectMarkdown;
        let of_the_projects = self.with_files::<Asked, _>(Files::settings).await?;
        let found = self.projects_of_sessions::<Asked>().await?;
        self.on_disk(move |files| {
            let projects = of_the_projects.projects(&files.paths_of_projects(found)?).ok()?;
            let contract::ProjectSkillRequest {
                project_path,
                runtime_dir_id,
                skill_name,
            } = request;
            let library = files.library()?;
            let document = library.project_markdown(&projects, &project_path, runtime_dir_id, &skill_name);
            wire::project_markdown(document.ok()?)
        })
        .await
    }
}

impl Answer<contract::KnownProjectPaths> for Services {
    async fn answer(&self, _request: EmptyRequest) -> Result<Encoded<contract::KnownProjectPaths>, Failure> {
        let found = self.projects_of_sessions::<contract::KnownProjectPaths>().await?;
        self.on_disk(move |files| wire::known_projects(files.projects(found)?))
            .await
    }
}

/// The settings and the home of the person whose Skills these are.
struct Files {
    configuration: ConfigFiles,
    home: PathBuf,
    clock: Clock,
}

impl Files {
    /// As they are now: somebody may have changed them since the last request.
    fn settings(&self) -> Option<Settings> {
        settings_in(&self.configuration).ok()
    }

    /// The library that the settings name now. They may change again while a change waits for its turn.
    fn library(&self) -> Option<Library> {
        let configuration = self.configuration.clone();
        let library = self.library_of(self.settings()?)?;
        Some(library.reading_again(move || settings_in(&configuration)))
    }

    fn library_of(&self, settings: Settings) -> Option<Library> {
        Library::new(settings, self.home.to_str()?, self.clock).ok()
    }

    /// Both from one look at the settings.
    fn settings_and_policies(&self) -> Option<(Settings, SourcePolicies)> {
        let read = self.configuration.read_effective().ok()?;
        Some((
            Settings::new(read.skills.unwrap_or_default()).ok()?,
            read.source_policies,
        ))
    }

    fn save(&self, settings: contract::SkillsConfig) -> Option<()> {
        // Nothing is written next to settings that nobody can read.
        self.configuration.read_effective().ok()?;
        let settings = Value::Object(settings.into_settings());
        let saved = self.configuration.update_home(&self.clock, |draft| {
            draft.replace(Section::Skills, settings);
            Ok::<_, Infallible>(())
        });
        saved.is_ok().then_some(())
    }

    fn projects(&self, found: Vec<LocalProject>) -> Option<Vec<LocalProject>> {
        known_projects(found, self.home.to_str()?, &TextOrder::new().ok()?).ok()
    }

    fn paths_of_projects(&self, found: Vec<LocalProject>) -> Option<Vec<String>> {
        let projects = self.projects(found)?;
        Some(projects.into_iter().map(|project| project.source_path).collect())
    }
}

fn settings_in(configuration: &ConfigFiles) -> io::Result<Settings> {
    let read = configuration.read_effective().map_err(io::Error::other)?;
    Settings::new(read.skills.unwrap_or_default()).map_err(io::Error::other)
}

impl Services {
    async fn with_library<O: Operation + 'static>(
        &self,
        work: impl FnOnce(&Library) -> Option<O::Answer> + Send + 'static,
    ) -> Result<Encoded<O>, Failure> {
        self.on_disk(|files| work(&files.library()?)).await
    }

    /// Makes an answer on a thread that may wait for the disk.
    async fn on_disk<O: Operation + 'static>(
        &self,
        work: impl FnOnce(&Files) -> Option<O::Answer> + Send + 'static,
    ) -> Result<Encoded<O>, Failure> {
        self.with_files::<O, _>(|files| encode::<O>(&work(files)?)).await
    }

    async fn with_files<O: Operation, T: Send + 'static>(
        &self,
        work: impl FnOnce(&Files) -> Option<T> + Send + 'static,
    ) -> Result<T, Failure> {
        let files = Files {
            configuration: self.configuration.clone(),
            home: self.home.clone(),
            clock: self.clock,
        };
        let done = self.skills.run(move || work(&files));
        done.await.flatten().ok_or_else(unavailable::<O>)
    }

    /// Where the Sessions of the report ran that is served. Without a store or a report there are none.
    async fn projects_of_sessions<O: Operation>(&self) -> Result<Vec<LocalProject>, Failure> {
        let clock = self.clock;
        let read = self.read_served(move |snapshot| session_projects(snapshot, clock));
        read.await?.or_else(|error: StoreError| match error.reason() {
            StoreErrorReason::StoreMissing => Ok(Vec::new()),
            StoreErrorReason::RevisionUnavailable
            | StoreErrorReason::RevisionExpired
            | StoreErrorReason::Busy
            | StoreErrorReason::Corrupt
            | StoreErrorReason::InvalidInput
            | StoreErrorReason::MachineUnavailable
            | StoreErrorReason::MigrationFailure
            | StoreErrorReason::PreviewStale
            | StoreErrorReason::PreviewUnavailable
            | StoreErrorReason::SchemaTooNew
            | StoreErrorReason::SchemaTooOld
            | StoreErrorReason::SelfImport
            | StoreErrorReason::StorageFailure => Err(unavailable::<O>()),
        })
    }
}

/// A machine can have a history of Skills before it has a current report.
fn session_projects(snapshot: &StoreSnapshot, clock: Clock) -> Result<Vec<LocalProject>, StoreError> {
    let now = || clock.now().as_millisecond();
    ServedRevision::read_when(snapshot, None, now, |revision| {
        local_projects(revision, &text_order::TextOrder::new()?)
    })
    .or_else(|error| {
        if matches!(
            error.reason(),
            StoreErrorReason::RevisionUnavailable | StoreErrorReason::RevisionExpired
        ) {
            Ok(Vec::new())
        } else {
            Err(error)
        }
    })
}

fn encode<O: Operation>(answer: &O::Answer) -> Option<Encoded<O>> {
    bounds::check(answer).ok()?;
    Encoded::within(answer, O::MAXIMUM_ANSWER_BYTES).ok()
}

fn unavailable<O: Operation>() -> Failure {
    let refusal = Refusal::of_operation::<O>(
        Family::Unavailable,
        "Skills are unavailable.",
        Some("skills-unavailable"),
    );
    refusal.into()
}
