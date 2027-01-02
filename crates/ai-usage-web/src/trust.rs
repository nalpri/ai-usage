//! Whether a request comes from this machine and from a page of this application.
//!
//! The loopback alone does not say so: any page a browser shows can send requests to it, and a name that somebody else
//! owns can resolve to it.

use ai_usage_contract::refusal::Refusal;
use axum::http::HeaderMap;
use url::Url;

const HOSTS: [&str; 3] = ["127.0.0.1", "[::1]", "localhost"];

/// Refuses what was not sent to this server by one of its pages, or by a program that is no page at all.
pub(crate) fn check(headers: &HeaderMap) -> Result<(), Refusal> {
    let host = trimmed(headers, "host").ok_or(Refusal::missing_host())?;
    let own_origin = origin_of_loopback(&host).ok_or(Refusal::untrusted_host())?;

    let is_foreign = |site: String| !matches!(site.to_lowercase().as_str(), "same-origin" | "none");
    if trimmed(headers, "sec-fetch-site").is_some_and(is_foreign) {
        return Err(Refusal::cross_origin());
    }
    if trimmed(headers, "x-forwarded-proto").is_some_and(|protocol| protocol.to_lowercase() != "http") {
        return Err(Refusal::untrusted_forwarded_protocol());
    }

    let Some(origin) = trimmed(headers, "origin") else {
        return Ok(());
    };
    let parsed = Url::parse(&origin)
        .map_err(|_| Refusal::origin_unreadable())?
        .origin()
        .ascii_serialization();
    if origin != parsed {
        return Err(Refusal::origin_not_canonical());
    }
    if parsed != own_origin {
        return Err(Refusal::cross_origin());
    }
    Ok(())
}

/// What a mutation asks for on top: a sign, which no other site can give, that a page of `own_origin` sends it.
pub(crate) fn is_from_own_page(headers: &HeaderMap, own_origin: &str) -> bool {
    if let Some(site) = joined(headers, "sec-fetch-site") {
        return site == "same-origin";
    }
    if let Some(origin) = joined(headers, "origin") {
        return origin == own_origin;
    }
    joined(headers, "referer")
        .as_deref()
        .and_then(|referer| referer.strip_prefix(own_origin))
        .is_some_and(|rest| rest.is_empty() || rest.starts_with(['/', '?', '#']))
}

/// The origin that a `Host` header stands for, when it names the loopback and nothing else.
fn origin_of_loopback(host: &str) -> Option<String> {
    let url = Url::parse(&format!("http://{host}")).ok()?;
    let is_bare = url.username().is_empty()
        && url.password().is_none()
        && url.path() == "/"
        && url.query().unwrap_or_default().is_empty()
        && url.fragment().unwrap_or_default().is_empty();
    let is_loopback = url.host_str().is_some_and(|name| HOSTS.contains(&name));
    (is_bare && is_loopback).then(|| url.origin().ascii_serialization())
}

/// A header without the spaces around it, or nothing when it is blank.
fn trimmed(headers: &HeaderMap, name: &str) -> Option<String> {
    let value = joined(headers, name)?;
    let value = value.trim();
    (!value.is_empty()).then(|| value.to_owned())
}

/// All the values of a header, as one: a second one makes the first one another value.
pub(crate) fn joined(headers: &HeaderMap, name: &str) -> Option<String> {
    let values: Vec<_> = headers
        .get_all(name)
        .iter()
        .map(|value| String::from_utf8_lossy(value.as_bytes()))
        .collect();
    (!values.is_empty()).then(|| values.join(", "))
}

#[cfg(test)]
mod tests {
    use ai_usage_contract::refusal::{Code, ListenerCode};
    use axum::http::{HeaderName, HeaderValue};

    use super::*;

    fn headers(values: &[(&'static str, &'static str)]) -> HeaderMap {
        values
            .iter()
            .map(|(name, value)| (HeaderName::from_static(name), HeaderValue::from_static(value)))
            .collect()
    }

    fn refusal_of(values: &[(&'static str, &'static str)]) -> Option<(u16, Code)> {
        check(&headers(values))
            .err()
            .map(|refusal| (refusal.status(), refusal.code()))
    }

    #[test]
    fn a_request_names_the_loopback() {
        for host in [
            "127.0.0.1:3000",
            "localhost",
            "LOCALHOST:80",
            "[::1]:3000",
            " 127.0.0.1 ",
        ] {
            assert_eq!(refusal_of(&[("host", host)]), None, "{host}");
        }
        for host in [
            "evil.example",
            "127.0.0.1.evil.example",
            "localhost@evil.example",
            "a:b@localhost",
            "localhost/path",
            "localhost?a",
            "192.168.0.1",
            "0.0.0.0:3000",
            "localhost:99999",
            "a b",
        ] {
            assert_eq!(
                refusal_of(&[("host", host)]),
                Some((403, Code::Listener(ListenerCode::UntrustedHost))),
                "{host}"
            );
        }
        for missing in [&[][..], &[("host", " ")]] {
            assert_eq!(
                refusal_of(missing),
                Some((400, Code::Listener(ListenerCode::MissingHost)))
            );
        }
    }

    #[test]
    fn a_request_of_another_page_is_refused() {
        let host = ("host", "127.0.0.1:3000");
        for (values, expected) in [
            (vec![("sec-fetch-site", "same-origin")], None),
            (vec![("sec-fetch-site", " NONE ")], None),
            (vec![("origin", "http://127.0.0.1:3000")], None),
            (vec![("origin", "")], None),
            (vec![("x-forwarded-proto", "HTTP")], None),
            (
                vec![("sec-fetch-site", "same-site")],
                Some((403, ListenerCode::CrossOriginRequest)),
            ),
            (
                vec![("sec-fetch-site", "same-origin"), ("sec-fetch-site", "cross-site")],
                Some((403, ListenerCode::CrossOriginRequest)),
            ),
            (
                vec![("origin", "http://evil.example")],
                Some((403, ListenerCode::CrossOriginRequest)),
            ),
            (
                vec![("origin", "http://localhost:3000")],
                Some((403, ListenerCode::CrossOriginRequest)),
            ),
            (
                vec![("origin", "https://127.0.0.1:3000")],
                Some((403, ListenerCode::CrossOriginRequest)),
            ),
            (vec![("origin", "null")], Some((400, ListenerCode::InvalidOrigin))),
            (
                vec![("origin", "http://127.0.0.1:3000/")],
                Some((400, ListenerCode::InvalidOrigin)),
            ),
            (
                vec![("x-forwarded-proto", "https")],
                Some((403, ListenerCode::UntrustedForwardedProtocol)),
            ),
        ] {
            let mut sent = headers(&[host]);
            for (name, value) in &values {
                sent.append(*name, HeaderValue::from_static(value));
            }
            let refusal = check(&sent).err().map(|refusal| (refusal.status(), refusal.code()));
            assert_eq!(
                refusal,
                expected.map(|(status, code)| (status, Code::Listener(code))),
                "{values:?}"
            );
        }
    }

    #[test]
    fn a_mutation_shows_that_its_own_page_sends_it() {
        const OWN: &str = "http://127.0.0.1:3000";
        for (values, expected) in [
            (&[][..], false),
            (&[("sec-fetch-site", "same-origin")], true),
            (&[("sec-fetch-site", "none")], false),
            (&[("sec-fetch-site", "none"), ("origin", OWN)], false),
            (&[("origin", OWN)], true),
            (&[("origin", "http://127.0.0.1:30001")], false),
            (
                &[
                    ("origin", "http://localhost:3000"),
                    ("referer", "http://127.0.0.1:3000/"),
                ],
                false,
            ),
            (&[("referer", OWN)], true),
            (&[("referer", "http://127.0.0.1:3000/quotas")], true),
            (&[("referer", "http://127.0.0.1:3000?a")], true),
            (&[("referer", "http://127.0.0.1:3000#a")], true),
            (&[("referer", "http://127.0.0.1:30001/")], false),
            (&[("referer", "http://127.0.0.1:3000.evil.example/")], false),
            (&[("referer", "http://127.0.0.1:3000@evil.example/")], false),
            (&[("referer", "http://localhost:3000/sync")], false),
            (&[("referer", "https://127.0.0.1:3000/")], false),
            (&[("referer", "http://evil.example/")], false),
        ] {
            assert_eq!(is_from_own_page(&headers(values), OWN), expected, "{values:?}");
        }
    }
}
