//! The one line that an engine writes when it cannot start, or not finish its command:
//!
//! ```text
//! usage-engine startupFailureKind=<kind>[ startupPhase=<phase>][ startupReason=<reason>]
//! ```
//!
//! Its words are a closed vocabulary, so it may be shown. Anything else on the standard error of an engine may name a
//! path and is not.

use std::fmt;

const PREFIX: &str = "usage-engine startupFailureKind=";
const PHASE: &str = " startupPhase=";
const REASON: &str = " startupReason=";
const KINDS: [&str; 3] = ["command-failure", "startup-failure", "writer-lock-contended"];
/// A decoder of text drops it at the beginning, so it is no part of the first line.
pub(super) const BYTE_ORDER_MARK: char = '\u{feff}';
const LONGEST_KIND: usize = 21;
const LONGEST_WORD: usize = 64;
const LONGEST_LINE: usize =
    BYTE_ORDER_MARK.len_utf8() + PREFIX.len() + LONGEST_KIND + PHASE.len() + REASON.len() + 2 * LONGEST_WORD;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct StartupDiagnostic {
    kind: &'static str,
    phase: Option<String>,
    reason: Option<String>,
}

impl fmt::Display for StartupDiagnostic {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "startupFailureKind={}", self.kind)?;
        for (name, word) in [(PHASE, &self.phase), (REASON, &self.reason)] {
            if let Some(word) = word {
                write!(formatter, "{name}{word}")?;
            }
        }
        Ok(())
    }
}

impl StartupDiagnostic {
    /// Reads one line without its end. Another order, another space or another word makes it another line.
    fn parse(line: &[u8]) -> Option<Self> {
        let rest = std::str::from_utf8(line).ok()?.strip_prefix(PREFIX)?;
        let kind = KINDS.into_iter().find(|kind| {
            rest.strip_prefix(kind)
                .is_some_and(|rest| rest.is_empty() || rest.starts_with(' '))
        })?;
        let (phase, rest) = word_after(PHASE, rest.strip_prefix(kind)?)?;
        let (reason, rest) = word_after(REASON, rest)?;
        rest.is_empty().then_some(Self { kind, phase, reason })
    }
}

/// The word after a name, when the text begins with that name, and what follows. `None` for a name without a word.
fn word_after<'a>(name: &str, text: &'a str) -> Option<(Option<String>, &'a str)> {
    let Some(rest) = text.strip_prefix(name) else {
        return Some((None, text));
    };
    let (word, rest) = rest.split_at_checked(rest.find(' ').unwrap_or(rest.len()))?;
    let is_word = word.len() <= LONGEST_WORD
        && word.starts_with(|first: char| first.is_ascii_lowercase())
        && word
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-');
    is_word.then(|| (Some(word.to_owned()), rest))
}

/// Finds the last such line in what an engine writes, and keeps no more of the rest than one line may be long.
#[derive(Default)]
pub(crate) struct Watcher {
    last: Option<StartupDiagnostic>,
    line: Vec<u8>,
    is_past_first: bool,
}

impl Watcher {
    pub(crate) fn read(&mut self, bytes: &[u8]) {
        for part in bytes.split_inclusive(|byte| *byte == b'\n') {
            let (text, is_whole) = part.strip_suffix(b"\n").map_or((part, false), |text| (text, true));
            // One byte more than a line may have says that it is too long.
            let room = (LONGEST_LINE + 1).saturating_sub(self.line.len());
            self.line.extend(text.iter().take(room));
            if is_whole {
                self.end_line();
            }
        }
    }

    /// The output is closed. A last line without an end counts as one.
    pub(crate) fn finish(mut self) -> Option<StartupDiagnostic> {
        self.end_line();
        self.last
    }

    fn end_line(&mut self) {
        let mut line = self.line.as_slice();
        if !self.is_past_first {
            line = line.strip_prefix("\u{feff}".as_bytes()).unwrap_or(line);
        }
        self.last = StartupDiagnostic::parse(line).or(self.last.take());
        self.line.clear();
        self.is_past_first = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn last_in(parts: &[&str]) -> Option<String> {
        let mut watcher = Watcher::default();
        for part in parts {
            watcher.read(part.as_bytes());
            assert!(watcher.line.len() <= LONGEST_LINE + 1);
        }
        watcher.finish().map(|diagnostic| diagnostic.to_string())
    }

    #[test]
    fn the_last_line_of_the_vocabulary_is_found() {
        let word = "a".repeat(LONGEST_WORD);
        let longest = format!("startupFailureKind=writer-lock-contended startupPhase={word} startupReason={word}");
        for (parts, expected) in [
            (
                vec!["usage-engine startupFailureKind=startup-failure\n"],
                Some("startupFailureKind=startup-failure"),
            ),
            (
                vec![
                    "noise\nusage-engine startup",
                    "FailureKind=command-failure startupPhase=store-open",
                ],
                Some("startupFailureKind=command-failure startupPhase=store-open"),
            ),
            (
                vec![
                    "usage-engine startupFailureKind=startup-failure\n",
                    "usage-engine startupFailureKind=writer-lock-contended startupReason=held-2\nafter\n",
                ],
                Some("startupFailureKind=writer-lock-contended startupReason=held-2"),
            ),
            (vec!["usage-engine ", &longest], Some(longest.as_str())),
            (vec!["\u{feff}usage-engine ", &longest], Some(longest.as_str())),
            (
                vec![
                    &"x".repeat(1 << 20),
                    "\nusage-engine startupFailureKind=startup-failure\n",
                ],
                Some("startupFailureKind=startup-failure"),
            ),
        ] {
            assert_eq!(last_in(&parts).as_deref(), expected, "{parts:?}");
        }
    }

    #[test]
    fn any_other_line_is_not_repeated() {
        let word = "a".repeat(LONGEST_WORD + 1);
        for line in [
            "",
            "usage-engine startupFailureKind=other",
            "usage-engine startupFailureKind=startup-failures",
            " usage-engine startupFailureKind=startup-failure",
            "\n\u{feff}usage-engine startupFailureKind=startup-failure",
            "usage-engine startupFailureKind=startup-failure ",
            "usage-engine startupFailureKind=startup-failure\r",
            "usage-engine startupFailureKind=startup-failure startupPhase=",
            "usage-engine startupFailureKind=startup-failure startupPhase=/home/user",
            "usage-engine startupFailureKind=startup-failure startupPhase=Store",
            "usage-engine startupFailureKind=startup-failure startupPhase=2nd",
            "usage-engine startupFailureKind=startup-failure startupReason=a startupPhase=b",
            "usage-engine startupFailureKind=startup-failure  startupReason=a",
            &format!("usage-engine startupFailureKind=startup-failure startupPhase={word}"),
            &format!(
                "usage-engine startupFailureKind=startup-failure{}",
                " ".repeat(LONGEST_LINE)
            ),
        ] {
            assert_eq!(last_in(&[line]), None, "{line:?}");
        }
    }
}
