//! Where the Skills of a person are, and the places they are linked into, as the configuration says it.

use std::io;

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Number, Value};

use crate::path;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum TargetKind {
    StandardInterop,
    Native,
    Custom,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TargetScope {
    System,
    Project,
}

/// How many tokens a Skill, or a part of it, may have before that is said, and before it is said to be too many.
#[derive(Clone, Debug, Deserialize)]
pub(crate) struct Threshold {
    pub(crate) high: Number,
    pub(crate) warn: Number,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Thresholds {
    pub(crate) reference_file: Threshold,
    pub(crate) skill_md: Threshold,
    pub(crate) total_skill: Threshold,
}

impl Default for Thresholds {
    fn default() -> Self {
        let threshold = |warn: u32, high: u32| Threshold {
            high: high.into(),
            warn: warn.into(),
        };
        Self {
            reference_file: threshold(5000, 12_000),
            skill_md: threshold(2000, 5000),
            total_skill: threshold(8000, 20_000),
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
struct ConfiguredTarget {
    enabled: bool,
    kind: TargetKind,
    path: String,
    scope: TargetScope,
}

/// The settings that say something to this version. The document has them all.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Known {
    project_paths: Vec<String>,
    source_repo_path: Option<String>,
    targets: Option<IndexMap<String, ConfiguredTarget>>,
    token_thresholds: Thresholds,
}

/// The settings of Skills, checked by `ai-usage-config`, which has the words for one that is wrong.
#[derive(Clone, Debug, Default)]
pub struct Settings {
    document: Map<String, Value>,
    known: Known,
}

#[derive(Debug, thiserror::Error)]
#[error("the settings of Skills were not checked: {0}")]
pub struct UncheckedSettings(#[from] serde_json::Error);

/// A directory that Skills are linked into.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Target {
    pub enabled: bool,
    pub id: String,
    pub kind: TargetKind,
    pub label: String,
    /// Whether nothing is there, or no directory.
    pub missing: bool,
    /// Whether a directory is there.
    pub observed: bool,
    pub path: String,
    pub scope: TargetScope,
}

impl Settings {
    pub fn new(document: Map<String, Value>) -> Result<Self, UncheckedSettings> {
        let mut known = Known::deserialize(&document)?;
        // Behind a link, `..` leads elsewhere than the text says. The Skills and their state are looked for below one
        // directory.
        known.source_repo_path = known.source_repo_path.map(|library| path::join(&library, &[]));
        Ok(Self { document, known })
    }

    /// The settings as they were given.
    pub const fn document(&self) -> &Map<String, Value> {
        &self.document
    }

    /// The repository that has the Skills. Without one nothing else means anything.
    pub fn library(&self) -> Option<&str> {
        self.known.source_repo_path.as_deref()
    }

    /// The projects that the settings name and those that are `known` otherwise, each once and by its path from the root.
    pub fn projects(&self, known: &[String]) -> io::Result<Vec<String>> {
        let mut projects = Vec::new();
        for project in self.known.project_paths.iter().chain(known) {
            let project = path::absolute(project)?;
            if !projects.contains(&project) {
                projects.push(project);
            }
        }
        Ok(projects)
    }

    pub(crate) const fn thresholds(&self) -> &Thresholds {
        &self.known.token_thresholds
    }

    /// The targets in the order in which they are written, before anybody looked at them. Without any, those of the
    /// programs that are known to read Skills.
    pub(crate) fn targets(&self, home: &str) -> Vec<Target> {
        let Some(targets) = &self.known.targets else {
            return usual_targets(home);
        };
        targets
            .iter()
            .map(|(id, target)| Target {
                enabled: target.enabled,
                id: id.clone(),
                kind: target.kind,
                label: label_of(id),
                missing: false,
                observed: false,
                path: target.path.clone(),
                scope: target.scope,
            })
            .collect()
    }
}

/// `claude-code` is called `Claude Code`.
fn label_of(id: &str) -> String {
    let words = id.split('-').map(|word| {
        let (first, rest) = word.split_at_checked(1).unwrap_or((word, ""));
        first.to_ascii_uppercase() + rest
    });
    words.collect::<Vec<_>>().join(" ")
}

fn usual_targets(home: &str) -> Vec<Target> {
    let target = |id: &str, label: &str, enabled: bool, names: &[&str]| Target {
        enabled,
        id: id.to_owned(),
        kind: TargetKind::StandardInterop,
        label: label.to_owned(),
        missing: false,
        observed: enabled,
        path: path::join(home, names),
        scope: TargetScope::System,
    };
    vec![
        target("standard-agents", "Standard Agents", true, &[".agents", "skills"]),
        target("claude-code", "Claude Code", true, &[".claude", "skills"]),
        target("codex", "Codex", true, &[".codex", "skills"]),
        target("opencode", "OpenCode", true, &[".config", "opencode", "skills"]),
        target(
            "github-copilot",
            "GitHub Copilot",
            false,
            &[".config", "github-copilot", "skills"],
        ),
        target("cursor", "Cursor", false, &[".cursor", "skills"]),
    ]
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn settings(document: Value) -> Settings {
        Settings::new(serde_json::from_value(document).unwrap()).unwrap()
    }

    #[test]
    fn the_usual_targets_are_the_ones_of_programs_that_are_known() {
        let targets = Settings::default().targets("/home/user");
        let shown: Vec<_> = targets
            .iter()
            .map(|target| (target.id.as_str(), target.enabled, target.path.as_str()))
            .collect();
        assert_eq!(
            shown,
            [
                ("standard-agents", true, "/home/user/.agents/skills"),
                ("claude-code", true, "/home/user/.claude/skills"),
                ("codex", true, "/home/user/.codex/skills"),
                ("opencode", true, "/home/user/.config/opencode/skills"),
                ("github-copilot", false, "/home/user/.config/github-copilot/skills"),
                ("cursor", false, "/home/user/.cursor/skills"),
            ]
        );
    }

    #[test]
    fn targets_keep_the_order_they_are_written_in() {
        let target = |path: &str| json!({"enabled": true, "kind": "native", "path": path, "scope": "project"});
        let settings = settings(json!({"targets": {"zulu-2b": target("/z"), "alpha": target("/a")}}));
        let targets = settings.targets("/home/user");
        let shown: Vec<_> = targets
            .iter()
            .map(|target| (target.id.as_str(), target.label.as_str()))
            .collect();
        assert_eq!(shown, [("zulu-2b", "Zulu 2b"), ("alpha", "Alpha")]);
        assert!(Settings::default().library().is_none());
    }

    #[test]
    fn settings_that_nobody_checked_are_refused() {
        for document in [
            json!({"targets": []}),
            json!({"tokenThresholds": {}}),
            json!({"projectPaths": [1]}),
        ] {
            assert!(Settings::new(serde_json::from_value(document).unwrap()).is_err());
        }
    }
}
