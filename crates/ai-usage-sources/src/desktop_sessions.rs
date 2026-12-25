//! What Claude Desktop keeps of its Sessions: one file for each, `<account>/<organization>/local_<id>.json`. The counterpart
//! of `claude-desktop-sessions.ts` in `packages/local-collectors`.
//!
//! A look at them is bounded, writes nothing, and counts whatever it does not read. The other files of these directories are
//! notes of Desktop to itself.

mod file;

use std::path::{Path, PathBuf};

use ai_usage_config::harness_paths::HarnessPaths;
use ai_usage_domain::desktop_session::{DesktopSession, SweepCoverage};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input;
use ai_usage_domain::text::utf16_order;
use ai_usage_domain::text_order::TextOrder;
use ai_usage_platform::time_zone;
use jiff::tz::TimeZone;
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use crate::claude_sessions::fields::instant_of_ms;
use crate::input::{HistoryError, HistoryFault, go_on, list, modified_ms};
use crate::small_files::text_of;
use crate::warning::CollectionWarning;
use file::{Place, Read};

const MAX_FILES: u64 = 2000;
const MAX_FILE_BYTES: u64 = 256 * 1024;

/// Where Desktop keeps its registry.
#[derive(Clone, Debug)]
pub struct DesktopPlaces {
    home: PathBuf,
    /// The one of this platform first, then those of the others.
    registries: Vec<PathBuf>,
}

impl DesktopPlaces {
    pub fn below(home: &Path) -> Self {
        Self {
            home: home.to_path_buf(),
            registries: HarnessPaths::candidates(home, |paths| paths.claude.desktop_sessions),
        }
    }

    /// The first one that is there.
    pub fn registry(&self) -> Option<&Path> {
        self.registries.iter().find(|path| path.exists()).map(PathBuf::as_path)
    }
}

/// What a look at the registry found.
#[derive(Debug, Default)]
pub struct DesktopSweep {
    /// In the order they were read in. Two files may tell of one Session, and then the last one is right.
    pub sessions: Vec<DesktopSession>,
    pub coverage: SweepCoverage,
    /// The worst ones first.
    pub warnings: Vec<CollectionWarning>,
}

/// Reads the registry of this machine. When there is none, it is empty and whole.
pub fn collect(
    places: &DesktopPlaces,
    machine_id: &str,
    now: Instant,
    cancellation: &CancellationToken,
) -> Result<DesktopSweep, HistoryError> {
    let Some(registry) = places.registry() else {
        return Ok(DesktopSweep::default());
    };
    let at_registry = |fault: HistoryFault| fault.at(registry);
    let mut look = Look {
        home: &places.home,
        machine_id,
        now,
        zone: time_zone::of_host(),
        order: TextOrder::new().map_err(|error| at_registry(error.into()))?,
        cancellation,
        coverage: SweepCoverage::default(),
        missed: Missed::default(),
        sessions: Vec::new(),
    };
    let accounts = directories(registry).map_err(at_registry)?;
    look.over(registry, &accounts).map_err(at_registry)?;
    Ok(look.finish(registry))
}

/// The files that say nothing, or less than they hold.
#[derive(Default)]
struct Missed {
    too_large: u64,
    not_regular: u64,
    not_json: u64,
    unreadable: u64,
    without_identity: u64,
    cut: u64,
}

struct Look<'a> {
    home: &'a Path,
    machine_id: &'a str,
    now: Instant,
    zone: TimeZone,
    order: TextOrder,
    cancellation: &'a CancellationToken,
    coverage: SweepCoverage,
    missed: Missed,
    sessions: Vec<DesktopSession>,
}

impl Look<'_> {
    /// Stops at the largest number of files. A directory that cannot be listed stops nothing.
    fn over(&mut self, registry: &Path, accounts: &[String]) -> Result<(), HistoryFault> {
        for account in accounts {
            let directory = registry.join(account);
            let Ok(organizations) = directories(&directory) else {
                self.coverage.is_partial = true;
                continue;
            };
            for organization in &organizations {
                let directory = directory.join(organization);
                let Ok(mut files) = list(&directory) else {
                    self.coverage.is_partial = true;
                    continue;
                };
                files.retain(|(name, _)| is_name_of_session(name));
                files.sort_by(|(left, _), (right, _)| self.order.compare(left, right));
                for (name, metadata) in files {
                    go_on(self.cancellation)?;
                    if self.coverage.files_seen == MAX_FILES {
                        self.coverage.is_partial = true;
                        return Ok(());
                    }
                    self.coverage.files_seen += 1;
                    if !metadata.is_file() {
                        self.missed.not_regular += 1;
                    } else if metadata.len() > MAX_FILE_BYTES {
                        self.missed.too_large += 1;
                    } else {
                        self.read(&directory.join(name), account, organization);
                    }
                }
            }
        }
        Ok(())
    }

    fn read(&mut self, path: &Path, account: &str, organization: &str) {
        // The date first: one of before the text only has it read once more.
        let modified_at = path.symlink_metadata().ok();
        let modified_at = modified_at.and_then(|metadata| instant_of_ms(modified_ms(&metadata)));
        let (Some(modified_at), Ok(text)) = (modified_at, text_of(path, MAX_FILE_BYTES)) else {
            // It may be gone since it was listed.
            self.missed.unreadable += 1;
            return;
        };
        let Ok(value) = json_input::from_str::<Value>(&text) else {
            self.missed.not_json += 1;
            return;
        };
        let place = Place {
            account,
            organization,
            path: path
                .strip_prefix(self.home)
                .unwrap_or(path)
                .to_string_lossy()
                .into_owned(),
            machine_id: self.machine_id,
            modified_at,
            observed_at: self.now,
            zone: &self.zone,
        };
        match file::read(&value, &place) {
            Read::Session { session, is_cut } => {
                self.coverage.files_parsed += 1;
                self.missed.cut += u64::from(is_cut);
                self.sessions.push(*session);
            }
            Read::Unsupported(session) => {
                self.coverage.unsupported += 1;
                self.sessions.extend(session.map(|session| *session));
            }
            Read::Rejected => self.missed.without_identity += 1,
        }
    }

    fn finish(self, registry: &Path) -> DesktopSweep {
        let Self {
            mut coverage,
            missed,
            sessions,
            ..
        } = self;
        coverage.rejected =
            missed.too_large + missed.not_regular + missed.not_json + missed.unreadable + missed.without_identity;
        let warning = |operation, files: Option<u64>| CollectionWarning {
            operation,
            rejected_records: files,
            detail: registry.display().to_string(),
            ..CollectionWarning::default()
        };
        let mut warnings = Vec::new();
        if coverage.is_partial {
            warnings.push(warning("claudeDesktopSessions.truncated", None));
        }
        let counted = [
            ("claudeDesktopSessions.oversized", missed.too_large),
            ("claudeDesktopSessions.notRegularFile", missed.not_regular),
            ("claudeDesktopSessions.invalidJson", missed.not_json),
            ("claudeDesktopSessions.unreadable", missed.unreadable),
            ("claudeDesktopSessions.clamped", missed.cut),
            ("claudeDesktopSessions.rejectedFormat", missed.without_identity),
        ];
        for (operation, files) in counted {
            if files > 0 {
                warnings.push(warning(operation, Some(files)));
            }
        }
        DesktopSweep {
            sessions,
            coverage,
            warnings,
        }
    }
}

fn is_name_of_session(name: &str) -> bool {
    let id = name.strip_prefix("local_").and_then(|name| name.strip_suffix(".json"));
    id.is_some_and(|id| !id.is_empty() && !id.contains('\\'))
}

/// The directories in this one, by their names. A link is none.
fn directories(directory: &Path) -> Result<Vec<String>, HistoryFault> {
    let entries = list(directory)?.into_iter();
    let mut names: Vec<String> = entries
        .filter_map(|(name, metadata)| metadata.is_dir().then_some(name))
        .collect();
    names.sort_by(|left, right| utf16_order(left, right));
    Ok(names)
}

#[cfg(test)]
mod tests {
    use std::fs;

    use serde_json::json;
    use tempfile::TempDir;

    use super::*;

    /// A home whose registry has this one file.
    fn home_with(file: &Value) -> TempDir {
        let home = tempfile::tempdir().unwrap();
        let directory = home.path().join(".config/Claude/claude-code-sessions/account/home");
        fs::create_dir_all(&directory).unwrap();
        fs::write(directory.join("local_a.json"), file.to_string()).unwrap();
        home
    }

    fn collect_below(home: &TempDir, cancellation: &CancellationToken) -> Result<DesktopSweep, HistoryError> {
        let now = "2026-07-15T10:00:00Z".parse::<jiff::Timestamp>().unwrap();
        collect(
            &DesktopPlaces::below(home.path()),
            "machine-one",
            now.into(),
            cancellation,
        )
    }

    fn session() -> Value {
        json!({
            "cliSessionId": "one", "createdAt": 0, "cwd": "/work/allotment", "isArchived": false, "lastActivityAt": 1,
            "sessionId": "local_a", "title": "Beans",
        })
    }

    #[test]
    fn a_look_that_was_stopped_reads_no_more_files() {
        let home = home_with(&session());
        let cancellation = CancellationToken::new();
        assert_eq!(collect_below(&home, &cancellation).unwrap().sessions.len(), 1);
        cancellation.cancel();
        let stopped = collect_below(&home, &cancellation).unwrap_err();
        assert!(matches!(stopped.fault, HistoryFault::Cancelled), "{stopped}");
    }

    /// Two thousand files with such lists would take gigabytes.
    #[test]
    fn a_list_that_was_cut_gives_back_the_room_of_the_rest() {
        let mut file = session();
        let many = |item: Value| Value::Array(vec![item; 1000]);
        file["priorCliSessionIds"] = many(json!("a"));
        file["prs"] = many(json!({ "host": "h", "prNumber": 1, "repo": "o/r", "state": "OPEN" }));
        file["sideSessionNotes"] = many(json!({ "at": 0, "report": "", "sessionId": "a", "title": "" }));
        let sweep = collect_below(&home_with(&file), &CancellationToken::new()).unwrap();
        let [session] = sweep.sessions.as_slice() else {
            unreachable!("{sweep:?}");
        };
        let lists = [
            (
                session.prior_cli_session_ids.len(),
                session.prior_cli_session_ids.capacity(),
            ),
            (
                session.declared_pull_requests.len(),
                session.declared_pull_requests.capacity(),
            ),
            (session.side_session_notes.len(), session.side_session_notes.capacity()),
        ];
        assert_eq!(lists.map(|(length, _)| length), [64, 64, 20]);
        assert!(lists.iter().all(|(length, room)| room == length), "{lists:?}");
    }
}
