//! Resolve paths before admission. Only a frozen pair of object ids can be passed on as a delegation scope.

use ai_usage_domain::text::{last_name, trimmed};
use ai_usage_domain::text_order::TextOrder;
use ai_usage_platform::process::environment::Environment;
use regex::Regex;
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use super::git::{Git, SMALL, ScopeError, empty_tree, failure, object_id};
use super::printable;
use crate::pattern::pattern;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Checkout {
    pub path: PathBuf,
    pub admitted_by: Option<PathBuf>,
    pub project_label: String,
}

pub async fn resolve_checkout(
    requested: &Path,
    targets: &[PathBuf],
    environment: &Environment,
) -> Result<Checkout, ScopeError> {
    if !requested.is_absolute() {
        return Err(ScopeError::RelativePath);
    }
    let requested = requested
        .canonicalize()
        .ok()
        .filter(|p| p.is_dir())
        .ok_or(ScopeError::CheckoutUnavailable)?;
    let git = Git {
        path: &requested,
        environment,
    };
    let top = git
        .read(&["rev-parse", "--show-toplevel"], 16 * 1024)
        .await
        .map_err(|e| ScopeError::TopLevel(failure(e)))?;
    if top.exit_code != 0 {
        return Err(ScopeError::NotWorkTree);
    }
    let top = top.output;
    let path = Path::new(top.strip_suffix('\n').unwrap_or(&top))
        .canonicalize()
        .map_err(|_| ScopeError::Canonical)?;
    let text = path
        .to_str()
        .filter(|s| printable(s, 4096))
        .ok_or(ScopeError::Canonical)?;
    if !path.is_dir() {
        return Err(ScopeError::Canonical);
    }
    let project_label = last_name(text).to_owned();
    let admitted_by = targets
        .iter()
        .find(|target| target.is_absolute() && path.starts_with(target))
        .cloned();
    Ok(Checkout {
        path,
        admitted_by,
        project_label,
    })
}

pub enum Revision<'a> {
    Commit(&'a str),
    Range { base: &'a str, head: &'a str },
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum Base {
    EmptyTree,
    FirstParent,
    RangeBase,
}

impl Base {
    pub(super) fn kind(self) -> &'static str {
        if self == Self::RangeBase { "range" } else { "commit" }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrozenRevision {
    pub base: Base,
    pub base_ref: Option<String>,
    pub base_sha: String,
    pub commit_count: u64,
    pub head_ref: String,
    pub head_sha: String,
    kind: &'static str,
}

pub async fn freeze(
    path: &Path,
    revision: Revision<'_>,
    environment: &Environment,
) -> Result<FrozenRevision, ScopeError> {
    let git = Git { path, environment };
    let (head_ref, base_ref) = match revision {
        Revision::Commit(name) => (name, None),
        Revision::Range { base, head } => (head, Some(base)),
    };
    // Of two unknown names, the refusal names the base.
    let range_base = match base_ref {
        Some(name) => Some((name, git.resolve(name).await?)),
        None => None,
    };
    let head_sha = git.resolve(head_ref).await?;
    let (base, base_sha, commit_count) = if let Some((name, sha)) = range_base {
        let ancestry = git
            .read(
                &["merge-base", "--is-ancestor", "--end-of-options", &sha, &head_sha],
                4096,
            )
            .await
            .map_err(|e| ScopeError::Ancestry(failure(e)))?;
        if ancestry.exit_code != 0 {
            return Err(ScopeError::NonAncestor {
                base: name.into(),
                base_sha: sha,
                head: head_ref.into(),
                head_sha,
            });
        }
        let count = git
            .text(
                &["rev-list", "--count", "--end-of-options", &format!("{sha}..{head_sha}")],
                4096,
            )
            .await
            .and_then(|s| s.trim().parse::<u64>().ok())
            .filter(|n| *n < 1 << 53)
            .ok_or_else(|| ScopeError::Count(sha.clone(), head_sha.clone()))?;
        if count == 0 {
            return Err(ScopeError::EmptyRange(name.into(), head_ref.into(), head_sha));
        }
        (Base::RangeBase, sha, count)
    } else {
        let list = git
            .text(
                &["rev-list", "--parents", "--max-count=1", "--end-of-options", &head_sha],
                16 * 1024,
            )
            .await
            .ok_or_else(|| ScopeError::Parents(head_sha.clone()))?;
        let mut ids = list.split_whitespace();
        if ids.next() != Some(head_sha.as_str())
            || !ids.clone().all(|sha| sha.len() == head_sha.len() && object_id(sha))
        {
            return Err(ScopeError::Parents(head_sha));
        }
        match ids.next() {
            Some(parent) => (Base::FirstParent, parent.to_owned(), 1),
            None => (Base::EmptyTree, empty_tree(&head_sha).to_owned(), 1),
        }
    };
    Ok(FrozenRevision {
        base,
        base_ref: base_ref.map(str::to_owned),
        base_sha,
        commit_count,
        head_ref: head_ref.to_owned(),
        head_sha,
        kind: base.kind(),
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckoutFacts {
    pub git_author_email: Fact<String>,
    pub github_account: Fact<String>,
    pub github_owners: Fact<Vec<String>>,
    pub repositories: Fact<Vec<String>>,
}
#[derive(Serialize)]
pub struct Fact<T> {
    pub provenance: &'static str,
    pub source: String,
    pub value: Option<T>,
}
fn unknown<T>(source: impl Into<String>) -> Fact<T> {
    Fact {
        provenance: "unknown",
        source: source.into(),
        value: None,
    }
}

/// The declared GitHub logins are (owner, user) pairs for github.com, in declaration order.
pub async fn checkout_facts(path: &Path, accounts: &[(&str, &str)], environment: &Environment) -> CheckoutFacts {
    let git = Git { path, environment };
    let git_author_email = match git.read(&["config", "--get", "user.email"], 16 * 1024).await {
        Err(e) => unknown(format!("git config --get user.email ({})", failure(e))),
        Ok(answer) if answer.exit_code != 0 => unknown("git config --get user.email (unset)"),
        Ok(answer) => {
            let email = trimmed(&answer.output);
            if printable(email, 320) {
                Fact {
                    provenance: "observed",
                    source: "git config --get user.email".into(),
                    value: Some(email.to_owned()),
                }
            } else {
                unknown("git config --get user.email (unreadable value)")
            }
        }
    };
    let listing = match git.read(&["remote", "-v"], SMALL).await {
        Ok(answer) if answer.exit_code == 0 => Ok(answer.output),
        Ok(answer) => Err(format!("exit {}", answer.exit_code)),
        Err(error) => Err(failure(error).to_owned()),
    };
    let (github_owners, repositories) = match listing {
        Ok(text) => remote_facts(&text),
        Err(why) => {
            let fact = || unknown(format!("git remote -v ({why})"));
            (fact(), fact())
        }
    };
    let github_account = match github_owners.value.as_deref() {
        None => unknown("github.accounts (remotes unknown)"),
        Some(_) if github_owners.provenance == "partial" => unknown("github.accounts (remotes not all identified)"),
        Some([]) => unknown("github.accounts (no github.com remote)"),
        Some([owner]) => match accounts.iter().find(|(name, _)| name.eq_ignore_ascii_case(owner)) {
            Some((name, user)) => Fact {
                provenance: "declared",
                source: format!("github.accounts[owner={name}]"),
                value: Some((*user).to_owned()),
            },
            None => unknown(format!("github.accounts (no entry for owner {owner})")),
        },
        Some(_) => unknown("github.accounts (several owners observed)"),
    };
    CheckoutFacts {
        git_author_email,
        github_account,
        github_owners,
        repositories,
    }
}

type List = Fact<Vec<String>>;
fn remote_facts(text: &str) -> (List, List) {
    static LINE: LazyLock<Regex> = LazyLock::new(|| pattern(r"^(\S+)\t(.+) \((?:fetch|push)\)$"));
    let (mut owners, mut names) = (BTreeMap::new(), BTreeMap::new());
    let (mut read, mut unidentified, mut unread) = (0, 0, 0);
    for line in text.split_terminator('\n') {
        if read >= 64 {
            unread += 1;
            continue;
        }
        read += 1;
        match LINE
            .captures(line)
            .and_then(|c| c.get(2))
            .map(|url| classify(trimmed(url.as_str())))
        {
            Some(Remote::Github(owner, repo)) => {
                owners
                    .entry(owner.to_ascii_lowercase())
                    .or_insert_with(|| owner.to_owned());
                let name = format!("{owner}/{repo}");
                names.entry(name.to_ascii_lowercase()).or_insert(name);
            }
            Some(Remote::Other) => {}
            Some(Remote::Unknown) | None => unidentified += 1,
        }
    }
    let order = TextOrder::new().ok();
    let fact = |entries: BTreeMap<String, String>| {
        let mut gaps = Vec::new();
        if unidentified > 0 {
            gaps.push(format!("{unidentified} of {read} remote URLs not identified"));
        }
        if unread > 0 {
            gaps.push(format!("{unread} remote URLs not read"));
        }
        if entries.len() > 12 {
            gaps.push(format!("{} identified values beyond the 12 kept", entries.len() - 12));
        }
        let mut entries: Vec<_> = entries.into_iter().collect();
        if let Some(order) = &order {
            entries.sort_by(|a, b| order.compare(&a.0, &b.0));
        }
        let value = Some(entries.into_iter().take(12).map(|(_, value)| value).collect());
        if gaps.is_empty() {
            Fact {
                provenance: "observed",
                value,
                source: "git remote -v".into(),
            }
        } else {
            Fact {
                provenance: "partial",
                value,
                source: format!("git remote -v ({})", gaps.join(", ")),
            }
        }
    };
    (fact(owners), fact(names))
}

enum Remote<'a> {
    Github(&'a str, &'a str),
    Other,
    Unknown,
}
fn classify(url: &str) -> Remote<'_> {
    static URL: LazyLock<Regex> = LazyLock::new(|| {
        pattern(r"^([A-Za-z][A-Za-z0-9+.-]*)://(?:[^/@\s]*@)?([A-Za-z0-9._-]+)(?::([0-9]+))?(/\S*)?$")
    });
    static SCP: LazyLock<Regex> = LazyLock::new(|| pattern(r"^(?:[^/@\s]*@)?([A-Za-z0-9._-]+):(\S*)$"));
    static REPO: LazyLock<Regex> = LazyLock::new(|| pattern(r"^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9._-]{1,100}$"));
    let (ssh, host, path) = if url.get(..7).is_some_and(|s| s.eq_ignore_ascii_case("file://")) {
        return Remote::Other;
    } else if let Some(parts) = URL.captures(url) {
        if parts
            .get(3)
            .is_some_and(|port| port.as_str().parse::<u16>().ok().is_none_or(|p| p == 0))
        {
            return Remote::Unknown;
        }
        let ssh = match parts[1].to_ascii_lowercase().as_str() {
            "ssh" | "git+ssh" | "ssh+git" => true,
            "git" | "http" | "https" => false,
            _ => return Remote::Unknown,
        };
        (
            ssh,
            parts[2].to_ascii_lowercase(),
            parts.get(4).map_or("", |p| p.as_str()),
        )
    } else if url.split('/').next().is_some_and(|s| s.contains(':')) {
        let Some(parts) = SCP.captures(url) else {
            return Remote::Unknown;
        };
        let (_, [host, path]) = parts.extract();
        (true, host.to_ascii_lowercase(), path)
    } else {
        return if url.is_empty() { Remote::Unknown } else { Remote::Other };
    };
    let host = host.strip_suffix('.').unwrap_or(&host);
    if host != "github.com" && host != if ssh { "ssh.github.com" } else { "www.github.com" } {
        return if ssh { Remote::Unknown } else { Remote::Other };
    }
    let path = path.strip_prefix('/').unwrap_or(path);
    let path = path.strip_suffix('/').unwrap_or(path);
    let path = path.strip_suffix(".git").unwrap_or(path);
    if let Some((owner, name)) = path.split_once('/')
        && REPO.is_match(path)
    {
        Remote::Github(owner, name)
    } else {
        Remote::Unknown
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use super::*;

    /// The owner and the name of a repository of GitHub, or whether it is known to be of somebody else.
    fn read(url: &str) -> Result<String, bool> {
        match classify(url) {
            Remote::Github(owner, name) => Ok(format!("{owner}/{name}")),
            Remote::Other => Err(true),
            Remote::Unknown => Err(false),
        }
    }

    #[test]
    fn a_repository_of_github_is_known_by_each_of_its_addresses() {
        for url in [
            "git@github.com:acme/widgets.git",
            "git@github.com:/acme/widgets.git",
            "org-123@github.com:acme/widgets.git",
            "github.com:acme/widgets.git",
            "git@github.com.:acme/widgets.git",
            "ssh://git@github.com/acme/widgets.git",
            "ssh://git@github.com:22/acme/widgets.git",
            "ssh://git@ssh.github.com:443/acme/widgets.git",
            "git+ssh://git@github.com/acme/widgets.git",
            "ssh+git://git@github.com/acme/widgets.git",
            "https://github.com/acme/widgets",
            "https://github.com:443/acme/widgets.git",
            "HTTPS://GITHUB.COM/acme/widgets.git/",
            "http://github.com/acme/widgets.git",
            "https://www.github.com/acme/widgets/",
            "https://github.com./acme/widgets.git",
            "https://user:token@github.com/acme/widgets.git",
            "git://www.github.com/acme/widgets",
            "git://github.com/acme/widgets.git",
        ] {
            assert_eq!(read(url).as_deref(), Ok("acme/widgets"), "{url}");
        }
        assert_eq!(read("GIT@GitHub.COM:Acme/Widgets").as_deref(), Ok("Acme/Widgets"));
    }

    #[test]
    fn an_address_that_only_looks_like_github_is_of_somebody_else() {
        for url in [
            "https://gitlab.example.com/acme/widgets.git",
            "https://github.com.evil.example/acme/widgets",
            "https://evilgithub.com/acme/widgets",
            "https://gist.github.com/acme/widgets",
            "https://github.company.com/acme/widgets",
            "http://github.com.example.com/acme/widgets",
            "git://git.example.com/acme/widgets.git",
            "file:///srv/git/widgets.git",
            "/srv/git/widgets.git",
            "../widgets",
            "./weird:name",
            "~/widgets",
        ] {
            assert_eq!(read(url), Err(true), "{url}");
        }
    }

    /// The configuration of SSH can send any of its names to GitHub, so a name that is not GitHub's says nothing. Neither
    /// does an address that is not one.
    #[test]
    fn an_address_that_may_lead_to_github_is_not_known() {
        for url in [
            "git@github-pro:acme/widgets.git",
            "git@github.com-work:acme/widgets.git",
            "github:acme/widgets.git",
            "ssh://git@git.example.com/acme/widgets.git",
            "ssh://git@github.com.evil.example/acme/widgets.git",
            "ssh://git@gist.github.com/acme/widgets.git",
            "ssh://git@github.com:2x2/acme/widgets.git",
            "ssh://git@github.com:0/acme/widgets.git",
            "ssh://git@github.com:65536/acme/widgets.git",
            "ssh://git@github.com:/acme/widgets.git",
            "https://github.com/acme/widgets/extra",
            "https://github.com/acme",
            "https://github.com/-bad/name",
            "https://github.com/acme/widgets?ref=main",
            "https://github.com/",
            "https://github.com",
            "ftp://github.com/acme/widgets.git",
            "https://a@b@github.com/acme/widgets.git",
            "https://github.com/acme/wid gets",
            "C:\\work\\widgets",
            "foo bar:acme/widgets.git",
            ":acme/widgets.git",
            "",
        ] {
            assert_eq!(read(url), Err(false), "{url}");
        }
    }

    fn listing(urls: impl Iterator<Item = String>) -> String {
        urls.enumerate()
            .map(|(index, url)| format!("r{index}\t{url} (fetch)\n"))
            .collect()
    }

    fn widgets(count: usize) -> impl Iterator<Item = String> {
        (0..count).map(|index| format!("https://github.com/acme/w{index:02}.git"))
    }

    /// Whoever would read such a list as a whole one would send a review in the name of the wrong account.
    #[test]
    fn a_list_that_lacks_something_says_what() {
        let text = concat!(
            "origin\tgit@github.com:Acme/Widgets.git (fetch)\n",
            "origin\tgit@github.com:Acme/Widgets.git (push)\n",
            "mirror\thttps://user@github.com:443/acme/widgets (fetch)\n",
            "mirror\tssh://git@github.com:22/acme/deep.git/ (push)\n",
            "lab\thttps://gitlab.example.com/acme/widgets (fetch)\n",
            "evil\thttps://github.com.example.com/acme/widgets (fetch)\n",
            "alias\tgit@github-pro:acme/widgets.git (fetch)\n",
            "bad\thttps://github.com/-bad/name (fetch)\n",
            "nested\thttps://github.com/acme/widgets/extra (fetch)\n",
            "not a remote line\n",
        );
        let (owners, names) = remote_facts(text);
        let source = "git remote -v (4 of 10 remote URLs not identified)";
        assert_eq!((owners.provenance, owners.source.as_str()), ("partial", source));
        assert_eq!((names.provenance, names.source.as_str()), ("partial", source));
        assert_eq!(owners.value.unwrap(), ["Acme"]);
        assert_eq!(names.value.unwrap(), ["acme/deep", "Acme/Widgets"]);

        let (owners, names) = remote_facts("");
        assert_eq!((owners.provenance, owners.value), ("observed", Some(Vec::new())));
        assert_eq!((names.provenance, names.value), ("observed", Some(Vec::new())));
    }

    #[test]
    fn twelve_values_of_sixty_four_lines_are_kept() {
        let first: Vec<String> = (0..12).map(|index| format!("acme/w{index:02}")).collect();
        for (count, of_owners, of_names) in [
            (12, "", ""),
            (13, "", " (1 identified values beyond the 12 kept)"),
            (64, "", " (52 identified values beyond the 12 kept)"),
            (
                70,
                " (6 remote URLs not read)",
                " (6 remote URLs not read, 52 identified values beyond the 12 kept)",
            ),
        ] {
            let (owners, names) = remote_facts(&listing(widgets(count)));
            for (fact, gap) in [(&owners, of_owners), (&names, of_names)] {
                let provenance = if gap.is_empty() { "observed" } else { "partial" };
                let source = format!("git remote -v{gap}");
                assert_eq!((fact.provenance, &fact.source), (provenance, &source), "{count}");
            }
            assert_eq!(owners.value.unwrap(), ["acme"]);
            assert_eq!(names.value.unwrap(), first, "{count}");
        }
    }
}
