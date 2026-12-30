//! The source control context of a row: the repository, the branches, the commit and the pull requests of a Session.

use std::cmp::Ordering;

use serde_json::{Map, Value};
use url::Url;

use super::{has_each, is_instant, is_one_of, members_of, text_in};
use crate::quota_observation::instant_ms;
use crate::text_order::TextOrder;
use ai_usage_domain::json_output::stringify;

const MAX_BRANCHES: usize = 32;
const MAX_PULL_REQUESTS: usize = 16;
const MAX_TEXT_UNITS: usize = 256;
const MAX_URL_UNITS: usize = 2048;
const MAX_COMMIT_LENGTH: usize = 64;
const MAX_CONTEXT_BYTES: usize = 64 * 1024;
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

pub(super) fn is_context(value: &Value, order: &TextOrder) -> bool {
    let Some(context) = value.as_object() else {
        return false;
    };
    has_each(
        context,
        &["branches", "headCommit", "partial", "pullRequests", "repository"],
    ) && context.iter().all(|(name, value)| match name.as_str() {
        "branches" => value
            .as_array()
            .is_some_and(|branches| branches.len() <= MAX_BRANCHES && branches.iter().all(is_branch)),
        "headCommit" => value.is_null() || is_commit(value),
        "partial" => value.is_boolean(),
        "pullRequests" => value
            .as_array()
            .is_some_and(|requests| is_pull_request_list(requests, order)),
        "repository" => value.is_null() || is_repository(value),
        _ => false,
    }) && stringify(value).len() <= MAX_CONTEXT_BYTES
        && is_consistent(context, order)
}

fn is_repository(value: &Value) -> bool {
    has_exactly(
        value,
        &["host", "ownerPath", "provenance", "webUrl"],
        |name, value| match name {
            "host" => is_bounded_text(value) && value.as_str().is_some_and(is_safe_host),
            "ownerPath" => is_bounded_text(value),
            "provenance" => is_provenance(value),
            _ => is_url_or_null(value),
        },
    )
}

fn is_branch(value: &Value) -> bool {
    let names = ["firstObservedAt", "lastObservedAt", "name", "provenance", "webUrl"];
    has_exactly(value, &names, |name, value| match name {
        "firstObservedAt" | "lastObservedAt" => is_instant_or_null(value),
        "name" => is_bounded_text(value),
        "provenance" => is_provenance(value),
        _ => is_url_or_null(value),
    }) && {
        let observed = |name: &str| value.get(name).and_then(Value::as_str).and_then(instant_ms);
        match (observed("firstObservedAt"), observed("lastObservedAt")) {
            (Some(first), Some(last)) => last >= first,
            _ => true,
        }
    }
}

fn is_commit(value: &Value) -> bool {
    has_exactly(
        value,
        &["hash", "observedAt", "provenance", "webUrl"],
        |name, value| match name {
            "hash" => value.as_str().is_some_and(is_commit_hash),
            "observedAt" => is_instant_or_null(value),
            "provenance" => is_provenance(value),
            _ => is_url_or_null(value),
        },
    )
}

fn is_pull_request(value: &Value) -> bool {
    value.as_object().is_some_and(|request| {
        has_each(request, &["number", "observedAt", "repository", "url"])
            && request.iter().all(|(name, value)| match name.as_str() {
                "number" => {
                    value.is_null()
                        || value
                            .as_f64()
                            .is_some_and(|number| (1.0..=MAX_SAFE_INTEGER).contains(&number) && number.fract() == 0.0)
                }
                "observedAt" => is_instant_or_null(value),
                "provenance" => is_one_of(value, &["session-pr-link"]),
                "repository" => value.is_null() || is_bounded_text(value),
                "url" => value.as_str().and_then(safe_url).is_some(),
                _ => false,
            })
    })
}

/// Each address once, the earliest first.
fn is_pull_request_list(requests: &[Value], order: &TextOrder) -> bool {
    let key = |request: &Value| {
        let of = |name: &str| text_in(members_of(request), name).to_owned();
        (of("observedAt"), of("url"))
    };
    let keys: Vec<(String, String)> = requests.iter().map(key).collect();
    requests.len() <= MAX_PULL_REQUESTS
        && requests.iter().all(is_pull_request)
        && keys
            .iter()
            .enumerate()
            .all(|(index, (_, url))| !keys.iter().take(index).any(|(_, earlier)| earlier == url))
        && keys
            .iter()
            .zip(keys.iter().skip(1))
            .all(|((date, url), (next_date, next_url))| {
                order
                    .compare(date, next_date)
                    .then_with(|| order.compare(url, next_url))
                    != Ordering::Greater
            })
}

/// Whether the addresses are those of the repository, and the branches in the order they were seen.
fn is_consistent(context: &Map<String, Value>, order: &TextOrder) -> bool {
    let partial = context.get("partial") == Some(&Value::Bool(true));
    let url_of = |value: &Value| value.get("webUrl").and_then(Value::as_str).and_then(safe_url);
    let repository = context.get("repository").filter(|repository| !repository.is_null());
    let web_url = repository.and_then(url_of);
    if let Some(repository) = repository
        && web_url
            != repository_url(
                text_in(members_of(repository), "host"),
                text_in(members_of(repository), "ownerPath"),
            )
    {
        return false;
    }
    let host = repository.map(|repository| text_in(members_of(repository), "host").to_lowercase());
    let is_gitlab = host.as_deref() == Some("gitlab.com");
    let branches = context
        .get("branches")
        .and_then(Value::as_array)
        .map_or(&[][..], Vec::as_slice);
    let are_branch_urls_right = branches.iter().all(|branch| {
        let marker = if is_gitlab { "/-/tree/" } else { "/tree/" };
        let name = text_in(members_of(branch), "name");
        let expected = web_url
            .as_ref()
            .and_then(|url| safe_url(&format!("{url}{marker}{}", encoded_path(name))));
        let url = url_of(branch);
        url == expected || (partial && url.is_none())
    });
    let first_observed = |branch: &Value| text_in(members_of(branch), "firstObservedAt").to_owned();
    let are_branches_ordered = branches.iter().zip(branches.iter().skip(1)).all(|(previous, current)| {
        let (previous, current) = (first_observed(previous), first_observed(current));
        previous.is_empty() || current.is_empty() || order.compare(&current, &previous) != Ordering::Less
    });
    let is_commit_url_right = context
        .get("headCommit")
        .filter(|commit| !commit.is_null())
        .is_none_or(|commit| {
            let marker = if is_gitlab { "/-/commit/" } else { "/commit/" };
            let hash = text_in(members_of(commit), "hash").to_lowercase();
            let expected = web_url
                .as_ref()
                .and_then(|url| safe_url(&format!("{url}{marker}{hash}")));
            url_of(commit) == expected
        });
    are_branch_urls_right && are_branches_ordered && is_commit_url_right
}

/// A valid context with the addresses of its repository, branches and commit in their canonical text, as
/// `parseSessionVcsContext` gives it back. The pull requests stay as they are told.
pub(super) fn with_canonical_addresses(mut context: Value) -> Value {
    let make_canonical = |owner: &mut Value| {
        if let Some(address) = owner.get_mut("webUrl")
            && let Some(url) = address.as_str().and_then(safe_url)
        {
            *address = Value::String(url);
        }
    };
    for name in ["repository", "headCommit"] {
        if let Some(owner) = context.get_mut(name) {
            make_canonical(owner);
        }
    }
    let branches = context.get_mut("branches").and_then(Value::as_array_mut);
    branches.into_iter().flatten().for_each(make_canonical);
    context
}

/// Whether half of a character is left in what an address of a valid context is made of. JavaScript makes no address of
/// that, and refuses the row, also when its branch says that it has none.
pub(super) fn has_cut_address(context: &Value, is_cut: impl Fn(&str) -> bool) -> bool {
    let context = members_of(context);
    let has_address = |repository: &&Value| repository.get("webUrl").is_some_and(Value::is_string);
    let Some(repository) = context.get("repository").filter(has_address) else {
        return false;
    };
    let branches = context.get("branches").and_then(Value::as_array);
    is_cut(text_in(members_of(repository), "ownerPath"))
        || branches
            .into_iter()
            .flatten()
            .any(|branch| is_cut(text_in(members_of(branch), "name")))
}

/// Only these two hosts have pages whose address is known.
fn repository_url(host: &str, owner_path: &str) -> Option<String> {
    let host = host.to_lowercase();
    matches!(host.as_str(), "github.com" | "gitlab.com").then(|| format!("https://{host}/{}", encoded_path(owner_path)))
}

/// The canonical text of an HTTPS address without credentials, query or fragment.
fn safe_url(text: &str) -> Option<String> {
    if text.is_empty() || text.encode_utf16().count() > MAX_URL_UNITS {
        return None;
    }
    let mut url = Url::parse(text).ok()?;
    let is_safe = url.scheme() == "https"
        && url.username().is_empty()
        && url.password().unwrap_or_default().is_empty()
        && url.query().unwrap_or_default().is_empty()
        && url.fragment().unwrap_or_default().is_empty()
        && url.host_str().is_some_and(|host| !host.is_empty());
    // An address that ends with a bare `?` or `#` keeps it otherwise.
    url.set_query(None);
    url.set_fragment(None);
    is_safe.then(|| url.into())
}

/// Each segment as `encodeURIComponent` writes it.
fn encoded_path(path: &str) -> String {
    use std::fmt::Write as _;

    let mut encoded = String::new();
    for byte in path.bytes() {
        if byte.is_ascii_alphanumeric() || b"/-_.!~*'()".contains(&byte) {
            encoded.push(char::from(byte));
        } else {
            // Writing to a `String` cannot fail.
            let _ = write!(encoded, "%{byte:02X}");
        }
    }
    encoded
}

fn has_exactly(value: &Value, names: &[&str], is_valid: impl Fn(&str, &Value) -> bool) -> bool {
    value.as_object().is_some_and(|members| {
        members.len() == names.len()
            && has_each(members, names)
            && members.iter().all(|(name, value)| is_valid(name, value))
    })
}

fn is_bounded_text(value: &Value) -> bool {
    value.as_str().is_some_and(|text| {
        !text.is_empty()
            && text.encode_utf16().count() <= MAX_TEXT_UNITS
            && !text.chars().any(|character| character.is_ascii_control())
    })
}

fn is_safe_host(host: &str) -> bool {
    host.bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-'))
}

fn is_commit_hash(hash: &str) -> bool {
    (1..=MAX_COMMIT_LENGTH).contains(&hash.len()) && hash.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn is_provenance(value: &Value) -> bool {
    is_one_of(value, &["harness-recorded", "local-derived"])
}

fn is_instant_or_null(value: &Value) -> bool {
    value.is_null() || is_instant(value)
}

fn is_url_or_null(value: &Value) -> bool {
    value.is_null() || value.as_str().and_then(safe_url).is_some()
}
