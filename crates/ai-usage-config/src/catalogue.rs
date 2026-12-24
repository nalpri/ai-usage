//! The Collection sources, in the order one worker runs their first jobs.

use std::time::Duration;

/// The registry of Claude Desktop names the checkouts and pull requests the two fact producers read, so it comes
/// before them.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum SourceId {
    ClaudeSessions,
    CodexSessions,
    OpencodeSessions,
    CursorSessions,
    CodexUsageLimits,
    ClaudeUsageLimits,
    OpencodeUsageLimits,
    RtkSavings,
    ClaudeDesktopSessions,
    ExecutorsCapabilities,
    CheckoutsStatus,
    GithubPullRequests,
    JiraIssues,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SourceGroup {
    /// The sources of Sessions, each for the harness of this key.
    Sessions {
        harness: &'static str,
    },
    ProviderUsage,
    Enrichments,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SourceKind {
    Producer,
    Enricher,
    DatasetProducer,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SourceDefinition {
    pub cadence: Duration,
    pub is_enabled_by_default: bool,
    /// Whether what it reads is undocumented, or called unstable by who provides it.
    pub is_experimental: bool,
    pub group: SourceGroup,
    pub kind: SourceKind,
    pub label: &'static str,
}

impl SourceId {
    pub const ALL: [Self; 13] = [
        Self::ClaudeSessions,
        Self::CodexSessions,
        Self::OpencodeSessions,
        Self::CursorSessions,
        Self::CodexUsageLimits,
        Self::ClaudeUsageLimits,
        Self::OpencodeUsageLimits,
        Self::RtkSavings,
        Self::ClaudeDesktopSessions,
        Self::ExecutorsCapabilities,
        Self::CheckoutsStatus,
        Self::GithubPullRequests,
        Self::JiraIssues,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::ClaudeSessions => "claude.sessions",
            Self::CodexSessions => "codex.sessions",
            Self::OpencodeSessions => "opencode.sessions",
            Self::CursorSessions => "cursor.sessions",
            Self::CodexUsageLimits => "codex.usage-limits",
            Self::ClaudeUsageLimits => "claude.usage-limits",
            Self::OpencodeUsageLimits => "opencode.usage-limits",
            Self::RtkSavings => "rtk.savings",
            Self::ClaudeDesktopSessions => "claude.desktop-sessions",
            Self::ExecutorsCapabilities => "executors.capabilities",
            Self::CheckoutsStatus => "checkouts.status",
            Self::GithubPullRequests => "github.pull-requests",
            Self::JiraIssues => "jira.issues",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|id| id.as_str() == text)
    }

    pub const fn definition(self) -> SourceDefinition {
        match self {
            Self::ClaudeSessions => sessions("claude", "Claude sessions"),
            Self::CodexSessions => sessions("codex", "Codex sessions"),
            Self::OpencodeSessions => sessions("opencode", "OpenCode sessions"),
            Self::CursorSessions => sessions("cursor", "Cursor sessions"),
            Self::CodexUsageLimits => usage_limits("Codex usage limits", false),
            Self::ClaudeUsageLimits => usage_limits("Claude usage limits", true),
            Self::OpencodeUsageLimits => usage_limits("OpenCode usage limits", true),
            Self::RtkSavings => enrichment(1, SourceKind::Enricher, "RTK savings"),
            Self::ClaudeDesktopSessions => enrichment(1, SourceKind::DatasetProducer, "Claude Desktop sessions"),
            Self::ExecutorsCapabilities => enrichment(15, SourceKind::Producer, "Executor capabilities"),
            Self::CheckoutsStatus => enrichment(5, SourceKind::Producer, "Checkout status"),
            Self::GithubPullRequests => enrichment(10, SourceKind::Producer, "GitHub pull requests"),
            Self::JiraIssues => enrichment(2, SourceKind::Producer, "Jira issues"),
        }
    }
}

impl std::fmt::Display for SourceId {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.as_str())
    }
}

impl serde::Serialize for SourceId {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.as_str())
    }
}

const fn minutes(count: u64) -> Duration {
    Duration::from_secs(count * 60)
}

const fn sessions(harness: &'static str, label: &'static str) -> SourceDefinition {
    SourceDefinition {
        cadence: minutes(1),
        is_enabled_by_default: true,
        is_experimental: false,
        group: SourceGroup::Sessions { harness },
        kind: SourceKind::Producer,
        label,
    }
}

const fn usage_limits(label: &'static str, is_experimental: bool) -> SourceDefinition {
    SourceDefinition {
        cadence: minutes(5),
        is_enabled_by_default: true,
        is_experimental,
        group: SourceGroup::ProviderUsage,
        kind: SourceKind::Producer,
        label,
    }
}

const fn enrichment(every_minutes: u64, kind: SourceKind, label: &'static str) -> SourceDefinition {
    SourceDefinition {
        cadence: minutes(every_minutes),
        is_enabled_by_default: true,
        is_experimental: false,
        group: SourceGroup::Enrichments,
        kind,
        label,
    }
}
