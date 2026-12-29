//! Later activity can put a question in doubt. It never counts as an answer.
use super::{
    DAY, Instant, MAX_READINGS, Query, Value,
    desktop::{Earlier, Group, Linked},
    external::{Index, label},
    reading, string, trimmed,
};
use ai_usage_domain::desktop_session::TurnStatus;
use ai_usage_domain::text::single_spaced;
use regex::Regex;
use std::sync::LazyLock;

pub(super) struct Input<'a> {
    pub group: &'a Group<'a>,
    pub at: Option<Instant>,
    pub earlier: &'a [Earlier<'a>],
    pub linked: &'a [Linked],
    pub facts: &'a [Value],
    pub cut: usize,
    pub unmatched: bool,
    pub query: Query<'a>,
}
pub(super) struct ResultOf {
    pub attention: &'static str,
    pub readings: Vec<Value>,
    pub reconsidered: bool,
}

pub(super) fn request(status: TurnStatus, action: Option<&str>) -> bool {
    matches!(status, TurnStatus::Blocked | TurnStatus::ReviewReady) && action.is_some_and(|s| !trimmed(s).is_empty())
}

fn same(left: Option<&str>, right: Option<&str>) -> bool {
    left.zip(right)
        .is_some_and(|(l, r)| single_spaced(l).to_lowercase() == single_spaced(r).to_lowercase())
}

fn question(action: Option<&str>) -> String {
    action.map_or_else(|| "the review request".into(), |s| format!("the question “{s}”"))
}

fn listed(parts: &[String]) -> String {
    let mut text = parts.iter().take(3).map(String::as_str).collect::<Vec<_>>().join("; ");
    if parts.len() > 3 {
        text.push_str(&format!(" and {} more", parts.len() - 3));
    }
    text
}

fn ids<'a>(facts: impl Iterator<Item = &'a Value>) -> Vec<&'a str> {
    facts.map(|f| string(f, "id")).collect()
}

fn answers(facts: &[Value], at: Instant, action: &str) -> Option<Value> {
    static ASKS: LazyLock<Result<Regex, regex::Error>> = LazyLock::new(|| {
        Regex::new(
            r"(?i)(?-u:\b)(?:prs?|pull[ -]requests?|push(?:ed|es|ing)?|commit(?:s|ted|ting)?|merg(?:e|ed|es|ing))(?-u:\b)",
        )
    });
    if !ASKS.as_ref().ok()?.is_match(action) {
        return None;
    }
    let after = |v: &Value| v.as_str().and_then(Instant::parse).is_some_and(|t| t >= at);
    let children: Vec<_> = facts
        .iter()
        .filter(|f| {
            f["kind"] == "declared-pull-request"
                && f["declaredBy"] == "child"
                && matches!(string(f, "state").to_uppercase().as_str(), "OPEN" | "MERGED")
                && after(&f["lastActivityAt"])
        })
        .collect();
    let mut evidence = ids(children.iter().copied());
    let mut parts: Vec<_> = children
        .iter()
        .map(|f| {
            format!(
                "{} ({}) listed by a child session (last active at {})",
                label(f),
                string(f, "state").to_uppercase(),
                string(f, "lastActivityAt")
            )
        })
        .collect();
    for f in facts
        .iter()
        .filter(|f| f["kind"] == "pull-request" && f["outcome"] == "observed" && after(&f["provenance"]["observedAt"]))
    {
        let linked = || {
            children.iter().any(|c| {
                trimmed(string(c, "host")).to_lowercase() == trimmed(string(f, "host")).to_lowercase()
                    && trimmed(string(c, "repository")) == trimmed(string(f, "repository"))
                    && c["number"] == f["number"]
            })
        };
        let state = match string(f, "state") {
            "MERGED" if after(&f["mergedAt"]) => format!("MERGED, merged at {}", string(f, "mergedAt")),
            "OPEN" if f["draft"] != true && after(&f["updatedAt"]) && linked() => "OPEN".to_owned(),
            _ => continue,
        };
        evidence.push(string(f, "id"));
        parts.push(format!(
            "{} ({state}) observed on GitHub at {}",
            label(f),
            string(&f["provenance"], "observedAt")
        ));
    }
    (!parts.is_empty()).then(|| {
        reading(
            "request-satisfied-elsewhere",
            &evidence,
            &format!("Possibly answered elsewhere: {}, after the question.", listed(&parts)),
            "This does not prove it is the same work; the question stays yours until you confirm.",
        )
    })
}

impl Input<'_> {
    fn current(&self, result: &mut ResultOf, at: Instant, action: Option<&str>, evidence: &[&str]) {
        let s = self.group.root;
        let label = question(action);
        let out = &mut result.readings;
        if s.archived {
            out.push(reading(
                "request-archived",
                evidence,
                &format!(
                    "Archived in Claude Desktop: the session was archived with {label} (asked {at}) as its \
                     last declaration."
                ),
                "Archiving is your own action in the harness; this view no longer presents the request as \
                 waiting. It does not establish an answer, authorization or delivery.",
            ));
            return;
        }
        result.attention = "human-request";
        let reply = s.latest_user_frame_at.filter(|t| *t > at);
        let pr = action.and_then(|a| answers(self.facts, at, a));
        let continued = !self.linked.is_empty();
        let last = at.max(self.group.latest).max(reply.unwrap_or(at));
        let dormant = pr.is_none() && !continued && self.query.now.ms() - last.ms() > 7 * DAY;
        result.reconsidered = reply.is_some() || continued || pr.is_some() || dormant;
        if let Some(action) = action {
            let reason = if pr.is_some() {
                "a later pull request may be the answer, but nothing confirms it."
            } else if continued {
                "work continued in a linked session after it, but nothing confirms it settled the question."
            } else if reply.is_some() {
                "a later message was observed, but no native link identifies it as an answer to this request."
            } else if dormant {
                "nothing happened in the session since, for more than 7 days, but nothing closed it either."
            } else {
                "nothing observed since says it was answered."
            };
            let mut note = format!("This is the session’s own last declaration; {reason}");
            if let Some((date, replied)) = self.earlier.iter().rev().find_map(|e| {
                let d = e.declaration;
                let replied = d.replied_at?;
                same(d.needs_action.as_deref(), Some(action)).then_some((d.declared_at, replied))
            }) {
                note.push_str(&format!(
                    " It was asked before ({date}), you wrote to the session at {replied}, and it asked again."
                ));
            }
            out.push(reading(
                "request-open",
                evidence,
                &format!("The session stopped on a question: {action}"),
                &note,
            ));
        } else {
            let note = if dormant {
                "Declared by the session; nothing happened in the session since, and no review outcome \
                 has been observed."
            } else if result.reconsidered {
                "Declared by the session; something later may be the outcome, but nothing confirms it."
            } else {
                "Declared by the session; no review outcome has been observed."
            };
            out.push(reading(
                "review-ready",
                evidence,
                "The session declared its change ready for a review.",
                note,
            ));
        }
        if let Some(t) = reply {
            out.push(reading(
                "request-message-observed",
                evidence,
                &format!(
                    "Message observed in Claude Desktop at {t}, after {label} (asked {at}); no later \
                     declaration has been read."
                ),
                "Only the message date is available. Whether it answers this question is unknown; it \
                 establishes no decision, authorization or delivery.",
            ));
        }
        out.extend(pr);
        if continued {
            let links: Vec<_> = self
                .linked
                .iter()
                .flat_map(|l| l.evidence.iter().map(String::as_str))
                .collect();
            let parts: Vec<_> = self.linked.iter().map(|l| l.phrase.clone()).collect();
            out.push(reading(
                "request-continued-elsewhere",
                &links,
                &format!(
                    "Older declaration to reconsider: work continued after the question in {}.",
                    listed(&parts)
                ),
                "The link to that session is attested, but nothing says it settles this request; the \
                 question stays yours.",
            ));
        }
        if dormant {
            let since = if last > at {
                format!(
                    "has had no session activity since {last}, more than 7 days ago: no later turn, no \
                     message from you, no linked session active."
                )
            } else {
                "has no session activity since: no later turn, no message from you, no linked session \
                 active, for more than 7 days."
                    .into()
            };
            out.push(reading(
                "request-dormant",
                evidence,
                &format!("Older declaration to reconsider: {label} (asked {at}) {since}"),
                "Nothing closed it either: it stays yours until you answer or archive the session in \
                 Claude Desktop.",
            ));
        }
    }

    fn proposals(&self, result: &mut ResultOf) {
        let mut pending = vec![];
        let mut expired = vec![];
        let mut titles = vec![];
        let mut latest = None;
        let mut resolved = vec![];
        let mut dismissed = 0;
        for f in self.facts.iter().filter(|f| f["kind"] == "proposal") {
            let id = string(f, "id");
            if f["resolution"] != "open" {
                resolved.push(id);
                dismissed += usize::from(f["resolution"] == "dismissed");
                continue;
            }
            let offer = self
                .group
                .root
                .open_suggestions
                .iter()
                .rev()
                .find(|p| f["suggestionId"] == p.id);
            if let Some(p) = offer
                && let Some(at) = p.expires_at
                && at <= self.query.now
            {
                expired.push(id);
                titles.push(format!("“{}”", p.title));
                latest = latest.max(Some(at));
            } else {
                pending.push(id);
            }
        }
        let out = &mut result.readings;
        if !pending.is_empty() {
            if result.attention == "none" {
                result.attention = "optional-lead";
            }
            let who = if pending.len() == 1 {
                "One proposal is".into()
            } else {
                format!("{} proposals are", pending.len())
            };
            out.push(reading(
                "proposal-open",
                &pending,
                &format!("{who} open and unanswered."),
                "Proposals are the session’s suggestions, not tasks; nothing says they are still wanted.",
            ));
        }
        if let Some(t) = latest {
            let who = if expired.len() == 1 {
                "One proposal".into()
            } else {
                format!("{} proposals", expired.len())
            };
            out.push(reading(
                "proposal-expired",
                &expired,
                &format!(
                    "{who} expired in Claude Desktop (latest at {t}): {}.",
                    titles.join(", ")
                ),
                "The expiry is Claude Desktop’s own; an expired offer can no longer be started from it.",
            ));
        }
        if !resolved.is_empty() {
            let parts: Vec<_> = [(resolved.len() - dismissed, "started"), (dismissed, "dismissed")]
                .into_iter()
                .filter(|(n, _)| *n > 0)
                .map(|(n, what)| format!("{n} proposal{} {what}", if n == 1 { "" } else { "s" }))
                .collect();
            let note = if dismissed > 0 {
                "“dismissed” is an observed state; the reason is not recorded. “started” says a proposal \
                 was launched, not that it finished."
            } else {
                "“started” says a proposal was launched, not that it finished."
            };
            out.push(reading("proposal-resolved", &resolved, &parts.join(", "), note));
        }
    }

    pub(super) fn read(&self, index: &Index<'_>) -> ResultOf {
        let s = self.group.root;
        let mut result = ResultOf {
            attention: "none",
            readings: vec![],
            reconsidered: false,
        };
        let evidence = ids(self
            .facts
            .iter()
            .filter(|f| f["kind"] == "declared-turn" && Instant::parse(string(f, "declaredAt")) == self.at));
        let mut action = None;
        if let (Some(t), Some(at)) = (&s.last_turn, self.at)
            && request(t.status, t.needs_action.as_deref())
        {
            if t.status == TurnStatus::Blocked {
                action = t.needs_action.as_deref();
            }
            self.current(&mut result, at, action, &evidence);
        }
        for e in self.earlier.iter().rev() {
            let d = e.declaration;
            if d.replied_at.is_some() && same(d.needs_action.as_deref(), action) {
                continue;
            }
            let mut cited = vec![e.id.as_str()];
            cited.extend(&evidence);
            let label = question(if d.status == TurnStatus::Blocked {
                d.needs_action.as_deref()
            } else {
                None
            });
            let note = d.replied_at.map_or_else(
                || {
                    "No message from you was recorded in between. The session resumed; a replacement \
                     declaration does not establish an answer, decision or delivery."
                        .to_owned()
                },
                |t| {
                    format!(
                        "A message from you was observed at {t}. Its date does not identify an answer to this \
                         request; the replacement declaration does not establish a decision or delivery."
                    )
                },
            );
            result.readings.push(reading(
                "earlier-request-superseded",
                &cited,
                &format!(
                    "Declaration replaced: {label} (asked {}) was replaced by the session’s declaration at {}.",
                    d.declared_at, e.replaced
                ),
                &note,
            ));
        }
        self.proposals(&mut result);
        let out = &mut result.readings;
        if let Some(at) = self.at
            && self.query.now.ms() - at.ms() > self.query.stale_after_ms
        {
            let date: String = at.to_string().chars().take(10).collect();
            out.push(reading(
                "declared-status-stale",
                &evidence,
                &format!("The last declaration dates from {date}."),
                "A declaration this old may no longer describe the session; it is kept because nothing \
                 newer replaced it.",
            ));
        }
        if let Some(reason) = &s.unsupported_reason {
            out.push(reading(
                "coverage-gap",
                &[],
                &format!("The Desktop registry file has a shape this reader does not support: {reason}"),
                "Only the session’s identity and dates are known; its declaration, if any, was not read.",
            ));
        }
        if self.unmatched {
            out.push(reading(
                "coverage-gap",
                &[],
                "No collected Session matches this transcript id in the current report.",
                "The transcript may not have been collected yet, may have been purged, or may belong to \
                 another machine.",
            ));
        }
        if self.group.missing {
            let links = ids(self.facts.iter().filter(|f| f["kind"] == "spawned-from"));
            out.push(reading(
                "coverage-gap",
                &links,
                "Spawned from a session the registry does not contain; shown as a root for lack of its parent.",
                "The parent may have been deleted or may live under another account; this root may be a child.",
            ));
        }
        let (mut leading, trailing): (Vec<_>, Vec<_>) = out.drain(..).take(MAX_READINGS).partition(|r| {
            matches!(
                string(r, "kind"),
                "request-open" | "request-satisfied-elsewhere" | "request-dormant" | "review-ready"
            )
        });
        if self.cut > 0 {
            let (plural, verb) = if self.cut == 1 { ("", "is") } else { ("s", "are") };
            leading.push(reading(
                "coverage-gap",
                &[],
                &format!(
                    "{} fact{plural} beyond the bound of 64 {verb} not listed; the declaration and the \
                     external observations were kept first.",
                    self.cut
                ),
                "The facts left out exist in the store; proposals, branches and notes are the first to be cut.",
            ));
        }
        let external = index.interpret(self.facts, self.query.now);
        let jira = index.jira(self.group, self.facts, self.query.now);
        if jira.iter().any(|r| r["kind"] == "jira-reply-arrived") {
            result.attention = "human-request";
        } else if result.attention != "human-request" && external.iter().any(|r| r["kind"] == "external-review-pending")
        {
            result.attention = "external-wait";
        }
        *out = leading
            .into_iter()
            .chain(external)
            .chain(jira)
            .chain(trailing)
            .take(MAX_READINGS)
            .collect();
        result
    }
}

#[cfg(test)]
mod tests {
    use super::{Instant, TurnStatus, answers, request, same};
    use serde_json::json;

    #[test]
    fn a_review_without_an_action_waits_for_nobody() {
        assert!(!request(TurnStatus::ReviewReady, Some(" \n\u{feff}")));
        assert!(request(TurnStatus::ReviewReady, Some("Review this")));
        assert!(!request(TurnStatus::Completed, Some("Review this")));
    }

    #[test]
    fn a_repeated_question_ignores_spacing_and_case() {
        assert!(same(Some("  Where\n now?"), Some("WHERE now? ")));
        assert!(!same(None, None));
    }

    #[test]
    fn a_later_open_pull_request_alone_cannot_answer_a_question() {
        let at = Instant::from_ms(0).unwrap();
        let observed = json!({"kind":"pull-request","id":"seen","outcome":"observed","state":"OPEN","draft":false,
 "host":"git.example","repository":"team/repo","number":1,"updatedAt":at,"provenance":{"observedAt":at}});
        assert!(answers(std::slice::from_ref(&observed), at, "Open a PR?").is_none());
        let child = json!({"kind":"declared-pull-request","id":"declared","declaredBy":"child","state":"open",
 "host":"GIT.EXAMPLE","repository":"team/repo","number":1,"lastActivityAt":at});
        let facts = [child, observed];
        assert!(answers(&facts, at, "Which option?").is_none());
        assert_eq!(
            answers(&facts, at, "Open a PR?").unwrap()["evidence"],
            json!(["declared", "seen"])
        );
    }
}
