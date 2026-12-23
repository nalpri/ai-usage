//! Where each harness keeps its history below a home, on each operating system.

use std::path::{Path, PathBuf};

use crate::paths::without_dots;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Platform {
    Macos,
    Linux,
    Windows,
}

impl Platform {
    pub const fn current() -> Self {
        if cfg!(target_os = "macos") {
            Self::Macos
        } else if cfg!(windows) {
            Self::Windows
        } else {
            Self::Linux
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HarnessPaths {
    pub claude: ClaudePaths,
    pub codex: CodexPaths,
    pub cursor: CursorPaths,
    pub opencode: OpencodePaths,
    pub rtk_history: PathBuf,
}

/// Claude Code keeps one layout on every platform. Only the Desktop application follows the platform.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ClaudePaths {
    pub projects: PathBuf,
    pub history: PathBuf,
    pub config: PathBuf,
    pub settings: PathBuf,
    /// The registry of Claude Desktop: `<account>/<organization>/local_<uuid>.json` below it.
    pub desktop_sessions: PathBuf,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CodexPaths {
    pub sessions: PathBuf,
    /// Threads archived from the picker of Codex, in one flat directory.
    pub archived_sessions: PathBuf,
    pub session_index: PathBuf,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CursorPaths {
    pub state: PathBuf,
    pub ai_tracking: PathBuf,
    /// `<hash>/workspace.json` and `state.vscdb` of each workspace, which tell the folder of a composer.
    pub workspace_storage: PathBuf,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OpencodePaths {
    pub live: PathBuf,
    pub stable: PathBuf,
}

impl HarnessPaths {
    /// The paths of the platform this program runs on.
    pub fn below(home: &Path) -> Self {
        Self::on(Platform::current(), home)
    }

    pub fn on(platform: Platform, home: &Path) -> Self {
        let home = &without_dots(home);
        // Where applications keep their settings, where those of Cursor track their edits, and where tools keep data.
        let (settings, cursor_tracking, data) = match platform {
            Platform::Macos => (
                "Library/Application Support",
                "Library/Application Support/Cursor",
                "Library/Application Support",
            ),
            Platform::Linux => (".config", ".cursor", ".local/share"),
            Platform::Windows => ("AppData/Roaming", "AppData/Roaming/Cursor", "AppData/Local"),
        };
        let settings = home.join(settings);
        let data = home.join(data);
        let cursor = settings.join("Cursor/User");
        Self {
            claude: ClaudePaths {
                projects: home.join(".claude/projects"),
                history: home.join(".claude/history.jsonl"),
                config: home.join(".claude.json"),
                settings: home.join(".claude/settings.json"),
                desktop_sessions: settings.join("Claude/claude-code-sessions"),
            },
            codex: CodexPaths {
                sessions: home.join(".codex/sessions"),
                archived_sessions: home.join(".codex/archived_sessions"),
                session_index: home.join(".codex/session_index.jsonl"),
            },
            cursor: CursorPaths {
                state: cursor.join("globalStorage/state.vscdb"),
                ai_tracking: home.join(cursor_tracking).join("ai-tracking/ai-code-tracking.db"),
                workspace_storage: cursor.join("workspaceStorage"),
            },
            opencode: OpencodePaths {
                live: data.join("opencode/opencode.db"),
                stable: data.join("opencode/opencode-stable.db"),
            },
            rtk_history: data.join("rtk/history.db"),
        }
    }

    /// The places `path` may be in: the one of this platform first, then those of the others. A home can be shared by
    /// several.
    pub fn candidates(home: &Path, path: impl Fn(Self) -> PathBuf) -> Vec<PathBuf> {
        let platforms = [Platform::current(), Platform::Macos, Platform::Linux, Platform::Windows];
        let mut candidates = Vec::new();
        for platform in platforms {
            let candidate = path(Self::on(platform, home));
            if !candidates.contains(&candidate) {
                candidates.push(candidate);
            }
        }
        candidates
    }
}
