//! The title of a Session that has none, from the first request of the person. The Rust counterpart of
//! `packages/local-machine/src/session-label.ts` and `text.ts`.
//!
//! A request often holds more than what the person typed: what the harness adds, logs, files. The title is made of what
//! is left, of the line below a heading when there is one, and of the first sentence otherwise.

use std::borrow::Cow;
use std::collections::BTreeMap;
use std::sync::LazyLock;

use ai_usage_domain::text::{is_blank, is_longer, single_spaced, trimmed};
use regex::Regex;

use crate::pattern::pattern;

const MAX_CHARACTERS: usize = 200;
const MIN_UNITS: usize = 3;
/// The characters of a word in a JavaScript pattern that ignores case.
const WORD: &str = r"0-9A-Za-z_\u{17f}\u{212a}";
const LOG_NAMES: &str = "log|logs|console|terminal|output";
const LEVELS: &str = "trace|debug|info|warn(?:ing)?|error|fatal";

/// Whether the person said something. What a harness puts in their place is recognized by its beginning.
pub(crate) fn is_usable(request: &str) -> bool {
    static PREAMBLE: LazyLock<Regex> = LazyLock::new(|| {
        pattern(
            r"^(?i-u:# ?AGENTS\.md|# ?Context from my IDE|# ?Files mentioned|<environment_context|<user_instructions|<system-reminder|<command-name|<turn_aborted|<turn_context|Caveat:|The following is the Codex agent history|\[Request interrupted)",
        )
    });
    let request = single_spaced(request);
    is_longer(&request, MIN_UNITS - 1) && !PREAMBLE.is_match(&request)
}

pub(crate) fn derived_label(request: &str) -> Option<String> {
    static CONTEXT: LazyLock<Regex> = LazyLock::new(|| pattern(&tagged(&["context"], false)));
    // Never typed by anybody: the place of an image, and what the harness reminds itself of.
    static INJECTED: LazyLock<Regex> =
        LazyLock::new(|| pattern(&tagged(&["image", "system-reminder", "attachment"], true)));
    static LOGS: LazyLock<Regex> = LazyLock::new(|| {
        let names: Vec<&str> = LOG_NAMES.split('|').collect();
        pattern(&tagged(&names, false))
    });
    static BRACKETED_LOGS: LazyLock<Regex> =
        LazyLock::new(|| pattern(&format!(r"(?i)\[(?:{LOG_NAMES})\](?s:.)*?\[/(?:{LOG_NAMES})\]")));
    static FILE_LINK: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?i)\[@([^\]\r\n]+)\]\(file:///[^)\r\n]+\)"));

    let text = CONTEXT.replace_all(request, "\n");
    let text = INJECTED.replace_all(&text, "\n");
    let text = without_fenced_logs(&text);
    let text = LOGS.replace_all(&text, "\n");
    let text = BRACKETED_LOGS.replace_all(&text, "\n");
    let text = without_log_lines(&text);
    let text = FILE_LINK.replace_all(&text, "@${1}");
    let label = match below_heading(&text) {
        Some(line) => single_spaced(line),
        None => first_sentence(single_spaced(&text)),
    };
    bounded(label)
}

/// What is between a tag and its end, for each of the names. A tag without an end counts alone, or not at all.
fn tagged(names: &[&str], is_alone_too: bool) -> String {
    let end = if is_alone_too { "?" } else { "" };
    let of = |name: &&str| format!(r"<{name}(?:[^>{WORD}][^>]*)?>(?:(?s:.)*?</{name}\s*>){end}");
    format!("(?i){}", names.iter().map(of).collect::<Vec<_>>().join("|"))
}

/// A line that begins with three or more of the same mark.
struct Fence {
    /// Of the line.
    start: usize,
    mark: char,
    count: usize,
    /// After the last mark.
    end: usize,
    /// The end of the line, when there is nothing else in it.
    closes_at: Option<usize>,
}

impl Fence {
    fn at(text: &str, start: usize) -> Option<Self> {
        let is_space = |character| matches!(character, ' ' | '\t');
        let line = text.get(start..)?;
        let marks = line.trim_start_matches(is_space);
        let mark = marks.chars().next().filter(|mark| matches!(mark, '`' | '~'))?;
        let after = marks.trim_start_matches(mark);
        let count = marks.len() - after.len();
        let rest = after.trim_start_matches(is_space);
        let is_end = rest.is_empty() || rest.starts_with(is_line_end);
        (count >= 3).then(|| Self {
            start,
            mark,
            count,
            end: text.len() - after.len(),
            closes_at: is_end.then(|| text.len() - rest.len()),
        })
    }
}

const fn is_line_end(character: char) -> bool {
    matches!(character, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

fn without_fenced_logs(text: &str) -> Cow<'_, str> {
    static LOG_INFO: LazyLock<Regex> = LazyLock::new(|| pattern(&format!(r"(?i)(?:^|\s)(?:{LOG_NAMES})(?:\s|$)")));
    if !text.contains("```") && !text.contains("~~~") {
        return Cow::Borrowed(text);
    }
    let starts = text.match_indices(is_line_end).map(|(at, end)| at + end.len());
    let fences: Vec<Fence> = std::iter::once(0)
        .chain(starts)
        .filter_map(|start| Fence::at(text, start))
        .collect();
    let mut closing: BTreeMap<(char, usize), Vec<(usize, usize)>> = BTreeMap::new();
    for fence in &fences {
        if let Some(end) = fence.closes_at {
            closing
                .entry((fence.mark, fence.count))
                .or_default()
                .push((fence.start, end));
        }
    }
    let mut kept = String::with_capacity(text.len());
    let mut done = 0;
    for fence in &fences {
        let Some(rest) = text.get(fence.end..).filter(|_| fence.start >= done) else {
            continue;
        };
        let Some((line, below)) = rest.split_once('\n') else {
            continue;
        };
        let line = line.strip_suffix('\r').unwrap_or(line);
        if line.contains('\r') {
            continue;
        }
        let body_start = text.len() - below.len();
        // The longest fence that is closed. What is left of the marks is then a part of the line.
        let closed = closing
            .range((fence.mark, 3)..=(fence.mark, fence.count))
            .rev()
            .find_map(|((_, count), lines)| {
                let next = lines.partition_point(|(start, _)| *start < body_start);
                lines.get(next).map(|(start, end)| (*count, *start, *end))
            });
        let Some((count, body_end, end)) = closed else {
            continue;
        };
        let body = text.get(body_start..body_end).unwrap_or_default();
        let info = text.get(fence.end - (fence.count - count)..fence.end + line.len());
        let is_log = info.is_some_and(|info| LOG_INFO.is_match(info)) || is_mostly_log(body);
        if is_log {
            kept.push_str(text.get(done..fence.start).unwrap_or_default());
            kept.push('\n');
        } else {
            kept.push_str(text.get(done..end).unwrap_or_default());
        }
        done = end;
    }
    kept.push_str(text.get(done..).unwrap_or_default());
    Cow::Owned(kept)
}

fn is_mostly_log(text: &str) -> bool {
    let lines: Vec<&str> = lines_of(text).filter(|line| !trimmed(line).is_empty()).collect();
    let logged = lines.iter().filter(|line| is_log_line(line)).count();
    lines.len() >= 2 && logged * 2 >= lines.len()
}

/// A line that only a log has.
fn is_dated_log_line(line: &str) -> bool {
    static DATED: LazyLock<Regex> = LazyLock::new(|| pattern(r"^\s*\[?\d{4}-\d{2}-\d{2}[T ][0-2]\d:[0-5]\d:[0-5]\d"));
    static LEVEL: LazyLock<Regex> =
        LazyLock::new(|| pattern(&format!(r"(?i)^\s*(?:\[(?:{LEVELS})\]|(?:{LEVELS})(?:$|[^{WORD}]))")));
    static JSON: LazyLock<Regex> =
        LazyLock::new(|| pattern(r#"(?i)^\s*\{[^\r\n]*"(?:level|timestamp|time|message)"\s*:"#));
    DATED.is_match(line) || LEVEL.is_match(line) || JSON.is_match(line)
}

fn is_log_line(line: &str) -> bool {
    static STACK: LazyLock<Regex> =
        LazyLock::new(|| pattern(r"^\s*(?:at\s+[^\s]|Caused by:|[A-Za-z_$][0-9A-Za-z_.$]*(?:Error|Exception):)"));
    is_dated_log_line(line) || STACK.is_match(line)
}

/// A line of a log takes with it the ones that follow it, up to the first that is none.
fn without_log_lines(text: &str) -> String {
    let mut is_in_log = false;
    let mut kept = Vec::new();
    for line in lines_of(text) {
        is_in_log = is_dated_log_line(line) || (is_in_log && (is_log_line(line) || trimmed(line).is_empty()));
        if !is_in_log {
            kept.push(line);
        }
    }
    kept.join("\n")
}

/// The first line below the first heading, if it is no heading too.
fn below_heading(text: &str) -> Option<&str> {
    static FENCE: LazyLock<Regex> = LazyLock::new(|| pattern(r"^\s*(`{3}|~{3})"));
    static HEADING: LazyLock<Regex> = LazyLock::new(|| pattern(r"^\s{0,3}#{1,6}[ \t]+[^\s]"));
    let mut fence = None;
    let mut lines = lines_of(text);
    lines.find(|line| {
        if let Some(mark) = FENCE.captures(line).and_then(|found| found.get(1)) {
            if fence.is_none() {
                fence = Some(mark.as_str());
            } else if fence == Some(mark.as_str()) {
                fence = None;
            }
            return false;
        }
        fence.is_none() && HEADING.is_match(line)
    })?;
    let below = lines.map(trimmed).find(|line| !line.is_empty())?;
    (!HEADING.is_match(below)).then_some(below)
}

fn lines_of(text: &str) -> impl Iterator<Item = &str> {
    let mut rest = Some(text);
    std::iter::from_fn(move || {
        let text = rest?;
        let Some((line, below)) = text.split_once('\n') else {
            rest = None;
            return Some(text);
        };
        rest = Some(below);
        Some(line.strip_suffix('\r').unwrap_or(line))
    })
}

fn first_sentence(mut text: String) -> String {
    let is_end = |character| matches!(character, '.' | '!' | '?' | '…');
    let end = text.match_indices(is_end).find_map(|(at, mark)| {
        let end = at + mark.len();
        let next = text.get(end..)?.chars().next();
        next.is_none_or(is_blank).then_some(end)
    });
    if let Some(end) = end {
        text.truncate(end);
    }
    text
}

fn bounded(label: String) -> Option<String> {
    if label.is_empty() {
        return None;
    }
    if label.chars().nth(MAX_CHARACTERS).is_none() {
        return Some(label);
    }
    let start: String = label.chars().take(MAX_CHARACTERS - 1).collect();
    Some(format!("{}…", start.trim_end_matches(is_blank)))
}
