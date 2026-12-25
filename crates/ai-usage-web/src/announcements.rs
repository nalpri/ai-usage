//! The resets that a public page announces. The only thing this application reads from the internet for a page of its
//! own: nothing of the user, of the browser or of a provider account goes with the request.

use std::sync::Arc;
use std::time::Duration;

use ai_usage_contract::quota::{ResetAnnouncement, ResetAnnouncementKind, ResetAnnouncements};
use ai_usage_contract::text::Instant;
use ai_usage_domain::quota::instant::{instant_ms_in, instant_text};
use ai_usage_platform::clock::Clock;
use ai_usage_platform::time_zone;
use axum::http::StatusCode;
use axum::http::header::RETRY_AFTER;
use futures_util::StreamExt as _;
use jiff::fmt::rfc2822;
use reqwest::redirect::Policy;
use serde_json::Value;
use tokio::sync::{Mutex, OwnedMutexGuard};

use crate::json_body;

const PAGE: &str = "https://codex-reset.com/api/timeline";
const USER_AGENT: &str = "ai-usage/0.1 (+https://github.com/nalpri/ai-usage)";
const DEADLINE: Duration = Duration::from_secs(5);
const MINUTE_MS: i64 = 60_000;
const MAXIMUM_BYTES: usize = 512 * 1024;
const MAXIMUM_EVENTS: usize = 256;

/// Where the posts that announce a reset are.
const POSTS: &str = "https://x.com/thsottiaux/status/";

/// Reads the page when somebody asks, at most once in five minutes, and once in a minute while it fails.
#[derive(Clone)]
pub(crate) struct AnnouncementReader {
    page: Arc<str>,
    now_ms: Arc<dyn Fn() -> i64 + Send + Sync>,
    state: Arc<Mutex<State>>,
}

#[derive(Default)]
struct State {
    /// Made when the page is first read. A machine without certificates cannot make one, and still has the rest.
    client: Option<reqwest::Client>,
    latest: Option<ResetAnnouncements>,
    /// The page is not asked before this instant.
    retry_at_ms: i64,
}

/// The answers that send a reader to another page.
const FOLLOWED: [StatusCode; 5] = [
    StatusCode::MOVED_PERMANENTLY,
    StatusCode::FOUND,
    StatusCode::SEE_OTHER,
    StatusCode::TEMPORARY_REDIRECT,
    StatusCode::PERMANENT_REDIRECT,
];

#[derive(Debug, thiserror::Error)]
pub(crate) enum AnnouncementError {
    #[error("the page of the announcements could not be read: {0}")]
    Request(#[from] reqwest::Error),
    #[error("the page of the announcements answered {status}")]
    Status {
        status: StatusCode,
        retry_after_ms: Option<i64>,
    },
    #[error("the page of the announcements is too large")]
    TooLarge,
    #[error("the page of the announcements is no JSON")]
    NoJson,
    #[error("the page of the announcements holds no list of events")]
    NoEvents,
    #[error("no event of the page of the announcements can be read")]
    NoReadableEvent,
    #[error("the page of the announcements failed a moment ago")]
    Waiting,
    #[error("the clock is out of the range of dates")]
    Clock,
    #[error("the reading of the announcements ended early: {0}")]
    Stopped(#[from] tokio::task::JoinError),
}

impl AnnouncementError {
    /// What the application calls it, which follows no page and has no name for most of the rest.
    pub(crate) fn name(&self) -> &'static str {
        match self {
            Self::Request(error) if error.is_timeout() => "TimeoutError",
            Self::Status { status, .. } if FOLLOWED.contains(status) => "TypeError",
            Self::Request(_) => "TypeError",
            Self::NoJson => "SyntaxError",
            Self::Status { .. }
            | Self::TooLarge
            | Self::NoEvents
            | Self::NoReadableEvent
            | Self::Waiting
            | Self::Clock
            | Self::Stopped(_) => "Error",
        }
    }
}

impl AnnouncementReader {
    pub(crate) fn of_public_page(clock: Clock) -> Self {
        Self::new(PAGE, move || clock.now().as_millisecond())
    }

    fn new(page: &str, now_ms: impl Fn() -> i64 + Send + Sync + 'static) -> Self {
        Self {
            page: page.into(),
            now_ms: Arc::new(now_ms),
            state: Arc::default(),
        }
    }

    /// The latest announcements. They are marked as stale when the page could not be read again.
    pub(crate) async fn read(&self) -> Result<ResetAnnouncements, AnnouncementError> {
        // Those who ask meanwhile wait here, and find what the first one was told.
        let state = Arc::clone(&self.state).lock_owned().await;
        // The request goes on when the one who asked for it leaves: the next one needs it too.
        tokio::spawn(self.clone().refresh(state)).await?
    }

    async fn refresh(self, mut state: OwnedMutexGuard<State>) -> Result<ResetAnnouncements, AnnouncementError> {
        if (self.now_ms)() < state.retry_at_ms {
            return state.latest.clone().ok_or(AnnouncementError::Waiting);
        }
        state.retry_at_ms = (self.now_ms)() + MINUTE_MS;
        match self.fetch(&mut state.client).await {
            Ok(latest) => {
                state.retry_at_ms = (self.now_ms)() + 5 * MINUTE_MS;
                state.latest = Some(latest.clone());
                Ok(latest)
            }
            Err(error) => {
                if let AnnouncementError::Status {
                    retry_after_ms: Some(delay),
                    ..
                } = error
                {
                    state.retry_at_ms = (self.now_ms)().saturating_add(delay);
                }
                let Some(latest) = &mut state.latest else {
                    return Err(error);
                };
                latest.stale = true;
                Ok(latest.clone())
            }
        }
    }

    async fn fetch(&self, client: &mut Option<reqwest::Client>) -> Result<ResetAnnouncements, AnnouncementError> {
        let client = match client {
            Some(client) => client,
            None => client.insert(
                reqwest::Client::builder()
                    .user_agent(USER_AGENT)
                    .timeout(DEADLINE)
                    .redirect(Policy::none())
                    .build()?,
            ),
        };
        let response = client.get(self.page.as_ref()).send().await?;
        let status = response.status();
        if !status.is_success() {
            let retry_after = response
                .headers()
                .get(RETRY_AFTER)
                .and_then(|value| value.to_str().ok());
            return Err(AnnouncementError::Status {
                status,
                retry_after_ms: (status == StatusCode::TOO_MANY_REQUESTS)
                    .then(|| retry_delay_ms(retry_after, (self.now_ms)())),
            });
        }
        let mut body = Vec::new();
        let mut chunks = response.bytes_stream();
        while let Some(chunk) = chunks.next().await {
            let chunk = chunk?;
            if body.len() + chunk.len() > MAXIMUM_BYTES {
                return Err(AnnouncementError::TooLarge);
            }
            body.extend_from_slice(&chunk);
        }
        let events = events_of(&body)?;
        let checked_at = instant_text((self.now_ms)())
            .as_deref()
            .and_then(Instant::parse)
            .ok_or(AnnouncementError::Clock)?;
        Ok(ResetAnnouncements {
            checked_at,
            events,
            stale: false,
        })
    }
}

/// How long to leave the page alone: what it asks for, in seconds or as a date, and a minute at least.
fn retry_delay_ms(retry_after: Option<&str>, now_ms: i64) -> i64 {
    let Some(text) = retry_after.map(str::trim) else {
        return MINUTE_MS;
    };
    let delay_ms = match text.parse::<f64>() {
        Ok(seconds) => Duration::try_from_secs_f64(seconds)
            .ok()
            .and_then(|delay| i64::try_from(delay.as_millis()).ok()),
        Err(_) => date_ms(text).map(|date| date - now_ms),
    };
    delay_ms.unwrap_or(MINUTE_MS).max(MINUTE_MS)
}

/// The announcements among the events of the page, latest first. The others are forecasts, or of a kind that is not
/// known here.
fn events_of(body: &[u8]) -> Result<Vec<ResetAnnouncement>, AnnouncementError> {
    let page = json_body::read(body).map_err(|_| AnnouncementError::NoJson)?;
    let listed = page
        .get("events")
        .and_then(Value::as_array)
        .ok_or(AnnouncementError::NoEvents)?;
    let mut events: Vec<ResetAnnouncement> = Vec::new();
    for event in listed.iter().filter_map(announcement_of) {
        // An event that comes twice stays where it was, as it was told last.
        match events.iter_mut().find(|known| known.id == event.id) {
            Some(known) => *known = event,
            None => events.push(event),
        }
        if events.len() == MAXIMUM_EVENTS {
            break;
        }
    }
    if events.is_empty() && !listed.is_empty() {
        return Err(AnnouncementError::NoReadableEvent);
    }
    events.sort_by(|left, right| right.announced_at.as_str().cmp(left.announced_at.as_str()));
    Ok(events)
}

fn announcement_of(event: &Value) -> Option<ResetAnnouncement> {
    let text = |member: &str| event.get(member).and_then(Value::as_str);
    let id = text("id").filter(|id| is_id(id))?;
    let announced_at = Instant::parse(&instant_text(date_ms(text("announced_at")?)?)?)?;
    let kind = match (text("group"), text("announcement_state")) {
        (Some("reset"), Some("announced")) => ResetAnnouncementKind::Automatic,
        (Some("credits"), _) => ResetAnnouncementKind::Banked,
        _ => return None,
    };
    Some(ResetAnnouncement {
        id: id.to_owned(),
        announced_at,
        kind,
        url: text("url").filter(|url| is_post(url)).map(str::to_owned),
    })
}

/// Reads a date in the forms a server may write it: ISO 8601, in the zone of this machine when it names none, and the one
/// of the headers of HTTP. `Date.parse` reads them so, and guesses at others, which are no date here.
fn date_ms(text: &str) -> Option<i64> {
    instant_ms_in(text, &time_zone::of_host()).or_else(|| {
        // The day of the week says nothing that the date does not.
        let parser = rfc2822::DateTimeParser::new().relaxed_weekday(true);
        Some(parser.parse_timestamp(text).ok()?.as_millisecond())
    })
}

fn is_id(text: &str) -> bool {
    (1..=100).contains(&text.len())
        && text
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

/// The page is somebody else's, so no other link of it is shown.
fn is_post(url: &str) -> bool {
    url.len() < 256
        && url
            .strip_prefix(POSTS)
            .is_some_and(|number| !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit()))
}

#[cfg(test)]
pub(crate) mod tests {
    use std::sync::atomic::{AtomicI64, AtomicUsize, Ordering};

    use ai_usage_domain::quota::instant::instant_ms;
    use axum::Router;
    use axum::http::HeaderMap;
    use axum::response::{IntoResponse, Response};
    use futures_util::FutureExt as _;
    use serde_json::json;

    use super::*;

    /// A page on the loopback that stands for the public one. `answer` is told how many times it was asked before.
    pub(crate) async fn page(answer: impl Fn(usize, HeaderMap) -> Response + Clone + Send + Sync + 'static) -> String {
        let asked = Arc::new(AtomicUsize::new(0));
        let application = Router::new().fallback(async move |headers: HeaderMap| {
            answer(asked.fetch_add(1, Ordering::SeqCst), headers).into_response()
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(axum::serve(listener, application).into_future());
        format!("http://{address}/api/timeline")
    }

    pub(crate) fn reader(page: &str, now_ms: impl Fn() -> i64 + Send + Sync + 'static) -> AnnouncementReader {
        AnnouncementReader::new(page, now_ms)
    }

    fn post(id: &str) -> Value {
        json!({
            "announced_at": "2026-07-01T00:00:00Z",
            "group": "reset",
            "announcement_state": "announced",
            "id": id,
            "url": "https://x.com/thsottiaux/status/123",
        })
    }

    fn with(mut event: Value, member: &str, value: Value) -> Value {
        event[member] = value;
        event
    }

    fn json_answer(body: &Value) -> Response {
        body.to_string().into_response()
    }

    #[test]
    fn a_character_that_is_none_hides_no_event() {
        let event = |title: &str| {
            let post = post("1").to_string();
            format!(
                r#"{{"events": [{}, "title": "{title}"}}]}}"#,
                post.trim_end_matches('}')
            )
        };
        for title in [r"\ud83d", r"\ude00\ud83d", r"\\\ud83d", r"\ud83dé"] {
            assert_eq!(events_of(event(title).as_bytes()).unwrap().len(), 1, "{title}");
        }
        let marked = [b"\xef\xbb\xbf", event("\u{1f600}").as_bytes()].concat();
        assert_eq!(events_of(&marked).unwrap().len(), 1);
        let broken = event("cut").replace("cut", "\u{e9}").into_bytes();
        let broken: Vec<u8> = broken.into_iter().filter(|byte| *byte != 0xa9).collect();
        assert_eq!(events_of(&broken).unwrap().len(), 1);
    }

    #[test]
    fn dates_are_read_as_a_browser_reads_them() {
        let at = Some(instant_ms("2026-07-15T13:00:00Z").unwrap());
        for text in [
            "2026-07-15T13:00:00Z",
            "2026-07-15T15:00:00+02:00",
            "Wed, 15 Jul 2026 13:00:00 GMT",
            "Mon, 15 Jul 2026 13:00:00 GMT",
            "15 Jul 2026 15:00:00 +0200",
        ] {
            assert_eq!(date_ms(text), at, "{text}");
        }
        for text in ["", "yesterday", "2026-07-15T13", "1784116800"] {
            assert_eq!(date_ms(text), None, "{text}");
        }
    }

    #[tokio::test]
    async fn only_public_posts_are_linked_and_forecasts_are_left_out() {
        let page = page(|_, headers| {
            assert_eq!(headers["user-agent"], USER_AGENT);
            assert!(!headers.contains_key("cookie") && !headers.contains_key("authorization"));
            json_answer(&json!({"events": [
                post("1"),
                with(with(post("2"), "group", json!("credits")), "url", json!("https://unknown.example/")),
                with(post("3"), "announcement_state", json!("none")),
                with(post("4"), "announced_at", json!("2026-07-02T02:00:00+02:00")),
                with(post("not an id"), "group", json!("credits")),
                with(post("1"), "url", json!("https://x.com/thsottiaux/status/456")),
                "no event",
            ]}))
        })
        .await;
        let announcements = reader(&page, || 1_784_111_400_000).read().await.unwrap();
        assert_eq!(
            serde_json::to_value(announcements).unwrap(),
            json!({
                "checkedAt": "2026-07-15T10:30:00.000Z",
                "events": [
                    {"id": "4", "announcedAt": "2026-07-02T00:00:00.000Z", "kind": "automatic",
                     "url": "https://x.com/thsottiaux/status/123"},
                    {"id": "1", "announcedAt": "2026-07-01T00:00:00.000Z", "kind": "automatic",
                     "url": "https://x.com/thsottiaux/status/456"},
                    {"id": "2", "announcedAt": "2026-07-01T00:00:00.000Z", "kind": "banked", "url": null},
                ],
                "stale": false,
            })
        );
    }

    #[tokio::test]
    async fn readers_share_one_request_and_the_page_is_left_alone_as_long_as_it_asks() {
        let requests = Arc::new(AtomicUsize::new(0));
        let counted = Arc::clone(&requests);
        let page = page(move |asked, _| {
            counted.fetch_add(1, Ordering::SeqCst);
            if asked == 0 {
                return json_answer(&json!({"events": [post("1")]}));
            }
            (StatusCode::TOO_MANY_REQUESTS, [("retry-after", "600")]).into_response()
        })
        .await;
        let now = Arc::new(AtomicI64::new(0));
        let clock = Arc::clone(&now);
        let reader = reader(&page, move || clock.load(Ordering::SeqCst));

        let (first, second) = tokio::join!(reader.read(), reader.read());
        assert_eq!(first.unwrap(), second.unwrap());
        assert_eq!(requests.load(Ordering::SeqCst), 1);

        now.store(300_000, Ordering::SeqCst);
        let stale = reader.read().await.unwrap();
        assert!(stale.stale);
        assert_eq!(stale.events.len(), 1);
        now.store(899_999, Ordering::SeqCst);
        assert_eq!(reader.read().await.unwrap(), stale);
        assert_eq!(requests.load(Ordering::SeqCst), 2);
        now.store(900_000, Ordering::SeqCst);
        assert!(reader.read().await.unwrap().stale);
        assert_eq!(requests.load(Ordering::SeqCst), 3);
    }

    #[tokio::test]
    async fn a_request_outlives_the_one_who_asked() {
        let requests = Arc::new(AtomicUsize::new(0));
        let counted = Arc::clone(&requests);
        let page = page(move |_, _| {
            counted.fetch_add(1, Ordering::SeqCst);
            json_answer(&json!({"events": []}))
        })
        .await;
        let reader = reader(&page, || 0);
        assert!(reader.read().now_or_never().is_none(), "it leaves before the answer");
        assert_eq!(reader.read().await.unwrap().events, []);
        assert_eq!(requests.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn a_page_that_cannot_be_read_is_told_and_not_asked_again_at_once() {
        let large = json!({"events": [], "text": "x".repeat(600_000)});
        for body in [json!({}), json!([]), json!({"events": [{}]}), large, json!("text")] {
            let requests = Arc::new(AtomicUsize::new(0));
            let counted = Arc::clone(&requests);
            let page = page(move |_, _| {
                counted.fetch_add(1, Ordering::SeqCst);
                json_answer(&body)
            })
            .await;
            let reader = reader(&page, || 0);
            assert!(reader.read().await.is_err());
            assert!(matches!(reader.read().await, Err(AnnouncementError::Waiting)));
            assert_eq!(requests.load(Ordering::SeqCst), 1);
        }
    }

    #[tokio::test]
    async fn a_redirection_is_not_followed() {
        let elsewhere = page(|_, _| json_answer(&json!({"events": []}))).await;
        let page = page(move |_, _| (StatusCode::FOUND, [("location", elsewhere.clone())]).into_response()).await;
        assert!(matches!(
            reader(&page, || 0).read().await,
            Err(AnnouncementError::Status {
                status: StatusCode::FOUND,
                ..
            })
        ));
    }

    #[test]
    fn a_delay_is_a_minute_at_least() {
        const NOW: i64 = 1_784_111_400_000;
        for (text, expected) in [
            (None, MINUTE_MS),
            (Some(""), MINUTE_MS),
            (Some("5"), MINUTE_MS),
            (Some("-600"), MINUTE_MS),
            (Some("600"), 600_000),
            (Some("90.5"), 90_500),
            (Some("NaN"), MINUTE_MS),
            (Some("soon"), MINUTE_MS),
            (Some("Wed, 15 Jul 2026 10:45:00 GMT"), 900_000),
            (Some("Wed, 15 Jul 2026 10:00:00 GMT"), MINUTE_MS),
        ] {
            assert_eq!(retry_delay_ms(text, NOW), expected, "{text:?}");
        }
    }

    #[test]
    fn at_most_256_events_are_kept() {
        let events: Vec<Value> = (0..300).map(|id| post(&id.to_string())).collect();
        let body = json!({ "events": events }).to_string();
        assert_eq!(events_of(body.as_bytes()).unwrap().len(), MAXIMUM_EVENTS);
    }
}
