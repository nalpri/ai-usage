//! The repository, the branch and the commit that a harness recorded for a Session. The Rust counterpart of what
//! `packages/report-core/src/session-vcs.ts` does for the collectors; `ai_usage_store::usage_row` judges the result.

use std::sync::LazyLock;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::text::is_longer;
use regex::Regex;
use serde_json::{Value, json};
use url::Url;

use crate::pattern::pattern;

const PROVENANCE: &str = "harness-recorded";
const MAX_TEXT_UNITS: usize = 256;
const MAX_URL_UNITS: usize = 2048;
const MAX_HASH_DIGITS: usize = 64;

struct Repository {
    host: String,
    owner_path: String,
    /// Only for a host whose pages are known.
    web_url: Option<String>,
}

/// The context of a Session from what it recorded when it began. It is `partial` when some of that is not understood.
pub(crate) fn recorded(git: &Value, at: Instant) -> Value {
    let mut is_partial = false;
    // What is there and cannot be read is a part that is missing.
    let mut read = |name: &str, read: &dyn Fn(&str) -> Option<Value>| {
        let written = git.get(name)?;
        let value = written.as_str().and_then(read);
        is_partial |= value.is_none();
        value
    };
    let repository = git
        .get("repository_url")
        .and_then(Value::as_str)
        .and_then(Repository::parse);
    let written_repository = read("repository_url", &|_| {
        let Repository {
            host,
            owner_path,
            web_url,
        } = repository.as_ref()?;
        Some(json!({ "host": host, "ownerPath": owner_path, "provenance": PROVENANCE, "webUrl": web_url }))
    });
    let page = |of: &dyn Fn(&Repository) -> Option<String>| repository.as_ref().and_then(of);
    let branch = read("branch", &|name| {
        is_bounded(name).then(|| {
            json!({
                "firstObservedAt": at,
                "lastObservedAt": at,
                "name": name,
                "provenance": PROVENANCE,
                "webUrl": page(&|repository| repository.page_of("tree", name)),
            })
        })
    });
    let commit = read("commit_hash", &|hash| {
        let is_hash = (1..=MAX_HASH_DIGITS).contains(&hash.len()) && hash.bytes().all(|byte| byte.is_ascii_hexdigit());
        let hash = hash.to_ascii_lowercase();
        is_hash.then(|| {
            json!({
                "hash": hash,
                "observedAt": at,
                "provenance": PROVENANCE,
                "webUrl": page(&|repository| repository.page_of("commit", &hash)),
            })
        })
    });
    json!({
        "branches": Vec::from_iter(branch),
        "headCommit": commit,
        "partial": is_partial,
        "pullRequests": [],
        "repository": written_repository,
    })
}

impl Repository {
    /// The address of a remote, as `https://host/owner/name.git` or as `git@host:owner/name.git`.
    fn parse(remote: &str) -> Option<Self> {
        static SCP: LazyLock<Regex> =
            LazyLock::new(|| pattern(r"^(?:([^@\s]+)@)?([^/:\s]+):([^\n\r\u{2028}\u{2029}]+)$"));
        if remote.is_empty() || is_longer(remote, MAX_URL_UNITS) {
            return None;
        }
        let (host, path) = if remote.starts_with("https://") {
            let url = safe_url(remote)?;
            (url.host_str()?.to_ascii_lowercase(), url.path().to_owned())
        } else {
            if remote.contains("://") {
                return None;
            }
            let found = SCP.captures(remote)?;
            let path = found.get(3)?.as_str();
            if found.get(1).is_some_and(|user| user.as_str() != "git") || path.contains(['?', '#']) {
                return None;
            }
            (found.get(2)?.as_str().to_lowercase(), path.to_owned())
        };
        let is_safe = |byte: u8| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-');
        if !is_bounded(&host) || !host.bytes().all(is_safe) {
            return None;
        }
        let owner_path = owner_path(&path)?;
        let web_url = matches!(host.as_str(), "github.com" | "gitlab.com")
            .then(|| format!("https://{host}/{}", encoded_path(&owner_path)));
        // The reference fails on such an address, and with it the whole Session.
        if web_url.as_ref().is_some_and(|url| url.len() > MAX_URL_UNITS) {
            return None;
        }
        Some(Self {
            host,
            owner_path,
            web_url,
        })
    }

    fn page_of(&self, kind: &str, name: &str) -> Option<String> {
        let web_url = self.web_url.as_ref()?;
        let marker = if self.host == "gitlab.com" { "-/" } else { "" };
        safe_url(&format!("{web_url}/{marker}{kind}/{}", encoded_path(name))).map(String::from)
    }
}

fn owner_path(path: &str) -> Option<String> {
    let path = path.trim_matches('/');
    let is_git = |end: &str| end.eq_ignore_ascii_case(".git");
    let name = path.len().checked_sub(4).and_then(|end| path.split_at_checked(end));
    let path = name.filter(|(_, end)| is_git(end)).map_or(path, |(name, _)| name);
    let decoded = decoded(path)?;
    let mut segments = decoded.split('/');
    let is_path = decoded.contains('/') && segments.all(|segment| !matches!(segment, "" | "." | ".."));
    (is_path && is_bounded(&decoded)).then_some(decoded)
}

/// Whether a text has a length and no control character.
fn is_bounded(text: &str) -> bool {
    !text.is_empty() && !is_longer(text, MAX_TEXT_UNITS) && !text.bytes().any(|byte| byte.is_ascii_control())
}

/// An address that holds no secret and leads to a page, in the spelling of browsers.
fn safe_url(text: &str) -> Option<Url> {
    if is_longer(text, MAX_URL_UNITS) {
        return None;
    }
    let mut url = Url::parse(text).ok()?;
    let is_bare = url.username().is_empty()
        && url.password().is_none_or(str::is_empty)
        && url.query().is_none_or(str::is_empty)
        && url.fragment().is_none_or(str::is_empty);
    if url.scheme() != "https" || !is_bare || url.host_str().is_none_or(str::is_empty) {
        return None;
    }
    url.set_query(None);
    url.set_fragment(None);
    Some(url)
}

/// As `encodeURIComponent` writes each part of a path.
fn encoded_path(path: &str) -> String {
    let mut encoded = String::with_capacity(path.len());
    for byte in path.bytes() {
        if byte.is_ascii_alphanumeric() || b"/-_.!~*'()".contains(&byte) {
            encoded.push(char::from(byte));
        } else {
            encoded.push('%');
            encoded.push_str(&hex::encode_upper([byte]));
        }
    }
    encoded
}

/// As `decodeURIComponent` reads it. `None` when a `%` is no byte, or the bytes are no text.
fn decoded(path: &str) -> Option<String> {
    let mut parts = path.split('%');
    let mut bytes = parts.next().unwrap_or_default().as_bytes().to_vec();
    for part in parts {
        let (digits, rest) = part.split_at_checked(2)?;
        bytes.extend(hex::decode(digits).ok()?);
        bytes.extend(rest.as_bytes());
    }
    String::from_utf8(bytes).ok()
}
