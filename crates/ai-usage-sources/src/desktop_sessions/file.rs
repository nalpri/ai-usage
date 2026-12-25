//! One file of the registry: `parseClaudeDesktopSessionFile` of `work-attention-native.ts` in `packages/report-core`.
//!
//! - Nothing is made up. Without what tells a Session from another one the file says nothing. When another member has an
//!   unknown shape, only that much of the Session is kept, and which members it was.
//! - A text that is too long is cut. An id, a path or the name of a branch is not, since it would name something else.
//! - What a suggestion would be started with is never read.

use ai_usage_domain::desktop_session::{
    DeclaredPullRequest, DesktopSession, Format, LastTurn, MAX_DETAIL, MAX_ID, MAX_LIST, MAX_NOTES, MAX_PATH,
    MAX_REPORT, MAX_SHORT, RESOLUTIONS, SideNote, SpawnOrigin, Suggestion, TitleSource, TurnStatus,
};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_output::members_in_order;
use ai_usage_domain::text::{is_longer, trimmed};
use jiff::tz::TimeZone;
use serde_json::{Map, Value};

use crate::claude_sessions::fields::{count, instant, is_object};

/// Members that a reason names, of all those that have an unknown shape.
const NAMED_MEMBERS: usize = 3;

type Members = Map<String, Value>;

/// Where the file is, and when it was read.
pub(super) struct Place<'a> {
    pub(super) account: &'a str,
    pub(super) organization: &'a str,
    /// Below the home.
    pub(super) path: String,
    pub(super) machine_id: &'a str,
    pub(super) modified_at: Instant,
    pub(super) observed_at: Instant,
    pub(super) zone: &'a TimeZone,
}

pub(super) enum Read {
    Session {
        session: Box<DesktopSession>,
        is_cut: bool,
    },
    /// Some member has an unknown shape. What tells the Session from another one is there all the same.
    Unsupported(Option<Box<DesktopSession>>),
    Rejected,
}

pub(super) fn read(file: &Value, place: &Place<'_>) -> Read {
    let Some(file) = members(file) else {
        return Read::Rejected;
    };
    let mut reader = Reader {
        zone: place.zone,
        unsupported: Vec::new(),
        is_cut: false,
    };
    let Some(identified) = reader.identified(file, place) else {
        return Read::Rejected;
    };
    let session = reader.whole(file, identified.clone());
    if reader.unsupported.is_empty() {
        let session = Some(session).filter(is_sound);
        return session.map_or(Read::Rejected, |session| Read::Session {
            session: Box::new(session),
            is_cut: reader.is_cut,
        });
    }
    let identified = DesktopSession {
        format: Format::Unsupported,
        unsupported_reason: Some(format!("Unsupported field shape: {}.", named(reader.unsupported))),
        ..identified
    };
    Read::Unsupported(Some(identified).filter(is_sound).map(Box::new))
}

/// What the reader below lets through, and no other reader of the store does.
fn is_sound(session: &DesktopSession) -> bool {
    let is_named = |text: &str, most| !is_longer(text, most) && !trimmed(text).is_empty();
    let are_named = |texts: &[String], most| texts.iter().all(|text| is_named(text, most));
    is_named(&session.account_directory, MAX_ID)
        && is_named(&session.organization_directory, MAX_ID)
        && is_named(&session.machine_id, MAX_ID)
        && is_named(&session.file_path, MAX_PATH)
        && are_named(&session.prior_cli_session_ids, MAX_ID)
        && are_named(&session.written_branches, MAX_SHORT)
        && session
            .open_suggestions
            .iter()
            .all(|one| is_named(&one.title, MAX_SHORT))
}

fn named(mut members: Vec<String>) -> String {
    let more = members.len().saturating_sub(NAMED_MEMBERS);
    members.truncate(NAMED_MEMBERS);
    let named = members.join(", ");
    if more > 0 { format!("{named} (+{more})") } else { named }
}

/// A list that was cut keeps the room of all that it had, and thousands of Sessions are kept until they are stored.
fn without_room<T>(mut items: Vec<T>) -> Vec<T> {
    items.shrink_to_fit();
    items
}

fn members(value: &Value) -> Option<&Members> {
    value.as_object().filter(|_| is_object(value))
}

/// `None` also for a member that is `null`.
fn member<'a>(members: &'a Members, name: &str) -> Option<&'a Value> {
    members.get(name).filter(|value| !value.is_null())
}

/// Reads members, and remembers those with an unknown shape by their `path` in the file.
struct Reader<'a> {
    zone: &'a TimeZone,
    unsupported: Vec<String>,
    /// Whether a text or a list was too long.
    is_cut: bool,
}

impl Reader<'_> {
    /// The Session with only what a file has to say. `None` when one of it is missing.
    fn identified(&mut self, file: &Members, place: &Place<'_>) -> Option<DesktopSession> {
        let name = |name: &str, most: usize| {
            let text = file.get(name)?.as_str()?;
            (!is_longer(text, most) && !trimmed(text).is_empty()).then(|| text.to_owned())
        };
        let desktop_session_id = name("sessionId", MAX_ID)?;
        let cli_session_id = name("cliSessionId", MAX_ID)?;
        let cwd = name("cwd", MAX_PATH)?;
        let created_at = self.instant(file.get("createdAt")?)?;
        let last_activity_at = self.instant(file.get("lastActivityAt")?)?;
        let title = file.get("title")?.as_str()?;
        let archived = file.get("isArchived")?.as_bool()?;
        Some(DesktopSession {
            account_directory: place.account.to_owned(),
            archived,
            branch: None,
            cli_session_id,
            completed_turns: None,
            created_at,
            cwd,
            declared_pull_requests: Vec::new(),
            desktop_session_id,
            effort: None,
            file_modified_at: place.modified_at,
            file_path: place.path.clone(),
            format: Format::V1,
            last_activity_at,
            last_turn_report: None,
            latest_user_frame_at: None,
            machine_id: place.machine_id.to_owned(),
            model: None,
            observed_at: place.observed_at,
            open_suggestions: Vec::new(),
            organization_directory: place.organization.to_owned(),
            origin_cwd: None,
            prior_cli_session_ids: Vec::new(),
            resolved_suggestions: Map::new(),
            side_session_notes: Vec::new(),
            source_branch: None,
            spawned_from: None,
            title: self.cut(title, MAX_SHORT),
            title_source: self.title_source(file),
            last_turn: None,
            unsupported_reason: None,
            worktree_path: None,
            wrap_up_description: None,
            written_branches: Vec::new(),
        })
    }

    /// The members are read in the order that the reason names them in.
    fn whole(&mut self, file: &Members, identified: DesktopSession) -> DesktopSession {
        // Nobody has seen it with a value yet.
        if member(file, "interruptedAwaitingPerson").is_some() {
            self.refuse("interruptedAwaitingPerson");
        }
        DesktopSession {
            branch: self.id(file, "branch", MAX_SHORT, ""),
            completed_turns: self.count(file, "completedTurns"),
            declared_pull_requests: self.items(file, "prs", Self::pull_request),
            effort: self.text(file, "effort", MAX_SHORT, ""),
            last_turn_report: self.text(file, "lastTurnReport", MAX_REPORT, ""),
            latest_user_frame_at: self.date(file, "latestUserFrameAt", ""),
            model: self.text(file, "model", MAX_SHORT, ""),
            open_suggestions: self.items(file, "backgroundTaskSuggestions", Self::suggestion),
            origin_cwd: self.id(file, "originCwd", MAX_PATH, ""),
            prior_cli_session_ids: self.ids(file, "priorCliSessionIds", MAX_ID),
            resolved_suggestions: self.resolutions(file, "resolvedBackgroundTaskSuggestions"),
            side_session_notes: self.notes(file, "sideSessionNotes"),
            source_branch: self.id(file, "sourceBranch", MAX_SHORT, ""),
            spawned_from: self.origin(file, "spawnedFrom"),
            last_turn: self.last_turn(file, "postTurnSummary"),
            worktree_path: self.id(file, "worktreePath", MAX_PATH, ""),
            wrap_up_description: self.wrap_up(file, "turnWrapUp"),
            written_branches: self.ids(file, "writtenBranches", MAX_SHORT),
            ..identified
        }
    }

    fn refuse(&mut self, path: impl Into<String>) {
        self.unsupported.push(path.into());
    }

    /// Without the half of a character that this would leave at the end.
    fn cut(&mut self, text: &str, most: usize) -> String {
        if !is_longer(text, most) {
            return text.to_owned();
        }
        self.is_cut = true;
        let mut units = 0;
        let fits = |character: &char| {
            units += character.len_utf16();
            units <= most
        };
        text.chars().take_while(fits).collect()
    }

    /// Milliseconds since 1970, or a text with the date.
    fn instant(&self, value: &Value) -> Option<Instant> {
        let is_before_1970 = value.as_f64().is_some_and(|ms| ms < 0.0);
        instant(Some(value), self.zone).filter(|_| !is_before_1970)
    }

    fn date(&mut self, of: &Members, name: &str, path: &str) -> Option<Instant> {
        let read = self.instant(member(of, name)?);
        if read.is_none() {
            self.refuse(format!("{path}{name}"));
        }
        read
    }

    fn text(&mut self, of: &Members, name: &str, most: usize, path: &str) -> Option<String> {
        let Some(text) = member(of, name)?.as_str() else {
            self.refuse(format!("{path}{name}"));
            return None;
        };
        Some(self.cut(text, most))
    }

    /// An id, a path or the name of a branch.
    fn id(&mut self, of: &Members, name: &str, most: usize, path: &str) -> Option<String> {
        let id = member(of, name)?.as_str();
        let id = id.filter(|id| !id.is_empty() && !is_longer(id, most));
        if id.is_none() {
            self.refuse(format!("{path}{name}"));
        }
        id.map(str::to_owned)
    }

    /// One that has to be there.
    fn needed_id(&mut self, of: &Members, name: &str, most: usize, path: &str) -> Option<String> {
        let id = of.get(name).and_then(Value::as_str);
        let id = id.filter(|id| !trimmed(id).is_empty() && !is_longer(id, most));
        if id.is_none() {
            self.refuse(format!("{path}{name}"));
        }
        id.map(str::to_owned)
    }

    fn flag(&mut self, of: &Members, name: &str, path: &str) -> Option<bool> {
        let flag = member(of, name)?.as_bool();
        if flag.is_none() {
            self.refuse(format!("{path}{name}"));
        }
        flag
    }

    fn count(&mut self, of: &Members, name: &str) -> Option<u64> {
        let count = count(member(of, name)?);
        if count.is_none() {
            self.refuse(name);
        }
        count
    }

    fn ids(&mut self, of: &Members, name: &str, most: usize) -> Vec<String> {
        let Some(list) = member(of, name) else {
            return Vec::new();
        };
        let id_of = |item: &Value| {
            let id = item.as_str().filter(|id| !id.is_empty() && !is_longer(id, most));
            id.map(str::to_owned)
        };
        let ids = list.as_array().and_then(|items| items.iter().map(id_of).collect());
        let Some(ids) = ids else {
            self.refuse(name);
            return Vec::new();
        };
        self.first_items(ids)
    }

    /// None of them when one cannot be read.
    fn all<T>(&mut self, of: &Members, name: &str, read: fn(&mut Self, &Members, &str) -> Option<T>) -> Vec<T> {
        let Some(list) = member(of, name) else {
            return Vec::new();
        };
        let Some(list) = list.as_array() else {
            self.refuse(name);
            return Vec::new();
        };
        let mut items = Vec::new();
        for (index, item) in list.iter().enumerate() {
            let Some(item) = members(item) else {
                self.refuse(format!("{name}[{index}]"));
                return Vec::new();
            };
            let Some(item) = read(self, item, &format!("{name}[{index}].")) else {
                return Vec::new();
            };
            items.push(item);
        }
        items
    }

    fn items<T>(&mut self, of: &Members, name: &str, read: fn(&mut Self, &Members, &str) -> Option<T>) -> Vec<T> {
        let items = self.all(of, name, read);
        self.first_items(items)
    }

    fn first_items<T>(&mut self, mut items: Vec<T>) -> Vec<T> {
        self.is_cut |= items.len() > MAX_LIST;
        items.truncate(MAX_LIST);
        without_room(items)
    }

    fn title_source(&mut self, file: &Members) -> TitleSource {
        let Some(source) = member(file, "titleSource") else {
            return TitleSource::Unknown;
        };
        match source.as_str() {
            Some("auto") => TitleSource::Auto,
            Some("tool") => TitleSource::Tool,
            Some(_) => TitleSource::Unknown,
            None => {
                self.refuse("titleSource");
                TitleSource::Unknown
            }
        }
    }

    fn pull_request(&mut self, of: &Members, path: &str) -> Option<DeclaredPullRequest> {
        let Some(number) = of.get("prNumber").and_then(count).filter(|number| *number > 0) else {
            self.refuse(format!("{path}prNumber"));
            return None;
        };
        let repository = self.needed_id(of, "repo", MAX_SHORT, path);
        let host = self.needed_id(of, "host", MAX_SHORT, path);
        let state = self.needed_id(of, "state", MAX_SHORT, path);
        let (repository, host, state) = (repository?, host?, state?);
        Some(DeclaredPullRequest {
            base_ref: self.id(of, "baseRef", MAX_SHORT, path),
            branch: self.id(of, "branch", MAX_SHORT, path),
            host,
            number,
            own: self.flag(of, "own", path),
            repository,
            state,
            url: self.id(of, "url", MAX_PATH, path),
        })
    }

    fn suggestion(&mut self, of: &Members, path: &str) -> Option<Suggestion> {
        let id = self.needed_id(of, "id", MAX_ID, path)?;
        let Some(title) = of.get("title").and_then(Value::as_str) else {
            self.refuse(format!("{path}title"));
            return None;
        };
        Some(Suggestion {
            created_at: self.date(of, "createdAt", path),
            expires_at: self.date(of, "expiresAt", path),
            id,
            title: self.cut(title, MAX_SHORT),
            tldr: self.text(of, "tldr", MAX_DETAIL, path),
        })
    }

    /// The first ones in the order of JavaScript. A word that is not known here may say anything.
    fn resolutions(&mut self, of: &Members, name: &str) -> Members {
        let Some(resolved) = member(of, name) else {
            return Map::new();
        };
        let Some(resolved) = members(resolved) else {
            self.refuse(name);
            return Map::new();
        };
        let mut kept = Map::new();
        for (index, (id, resolution)) in members_in_order(resolved).into_iter().enumerate() {
            let is_known = resolution.as_str().is_some_and(|word| RESOLUTIONS.contains(&word));
            if !is_known || id.is_empty() || is_longer(id, MAX_ID) {
                self.refuse(name);
                return Map::new();
            }
            if index == MAX_LIST {
                self.is_cut = true;
                break;
            }
            // An object of JavaScript does not take this name.
            if id != "__proto__" {
                kept.insert(id.clone(), resolution.clone());
            }
        }
        kept
    }

    /// The latest ones, in the order of the file.
    fn notes(&mut self, of: &Members, name: &str) -> Vec<SideNote> {
        let notes = self.all(of, name, Self::note);
        if notes.len() <= MAX_NOTES {
            return notes;
        }
        self.is_cut = true;
        let mut latest: Vec<(usize, SideNote)> = notes.into_iter().enumerate().collect();
        // Of two from one moment, the one further down is later.
        latest.sort_by_cached_key(|(index, note)| std::cmp::Reverse((note.at.to_string(), *index)));
        latest.truncate(MAX_NOTES);
        latest.sort_by_key(|(index, _)| *index);
        without_room(latest.into_iter().map(|(_, note)| note).collect())
    }

    fn note(&mut self, of: &Members, path: &str) -> Option<SideNote> {
        let session_id = self.needed_id(of, "sessionId", MAX_ID, path);
        let at = of.get("at").and_then(|at| self.instant(at));
        let text = |name: &str| of.get(name).and_then(Value::as_str);
        let (Some(session_id), Some(at), Some(title), Some(report)) = (session_id, at, text("title"), text("report"))
        else {
            self.refuse(path.trim_end_matches('.'));
            return None;
        };
        Some(SideNote {
            at,
            report: self.cut(report, MAX_REPORT),
            session_id,
            title: self.cut(title, MAX_SHORT),
        })
    }

    fn origin(&mut self, of: &Members, name: &str) -> Option<SpawnOrigin> {
        let of = self.object(of, name)?;
        let path = format!("{name}.");
        Some(SpawnOrigin {
            session_id: self.needed_id(of, "sessionId", MAX_ID, &path)?,
            side_session: self.flag(of, "sideSession", &path),
            task_id: self.id(of, "taskId", MAX_ID, &path),
            title: self.text(of, "title", MAX_SHORT, &path),
        })
    }

    fn last_turn(&mut self, of: &Members, name: &str) -> Option<LastTurn> {
        let of = self.object(of, name)?;
        let path = format!("{name}.");
        let Some(status) = of
            .get("status_category")
            .and_then(Value::as_str)
            .and_then(TurnStatus::of)
        else {
            self.refuse(format!("{path}status_category"));
            return None;
        };
        let Some(detail) = of.get("status_detail").and_then(Value::as_str) else {
            self.refuse(format!("{path}status_detail"));
            return None;
        };
        let detail = self.cut(detail, MAX_DETAIL);
        // Desktop writes an empty text when it asks nothing.
        let needs_action = self.text(of, "needs_action", MAX_DETAIL, &path);
        Some(LastTurn {
            detail,
            needs_action: needs_action.filter(|question| !trimmed(question).is_empty()),
            status,
            summarizes_uuid: self.id(of, "summarizes_uuid", MAX_ID, &path),
        })
    }

    fn wrap_up(&mut self, of: &Members, name: &str) -> Option<String> {
        let of = self.object(of, name)?;
        self.text(of, "description", MAX_REPORT, &format!("{name}."))
    }

    fn object<'v>(&mut self, of: &'v Members, name: &str) -> Option<&'v Members> {
        let object = members(member(of, name)?);
        if object.is_none() {
            self.refuse(name);
        }
        object
    }
}
