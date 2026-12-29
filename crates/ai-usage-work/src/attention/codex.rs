//! Only a native answer to the same call and question settles a request.
use super::{
    Family, HashMap, Instant, MAX_FACTS, MAX_READINGS, StoreError, StoreSnapshot, Value, basename, digest,
    external::Index, json, paths, reading, sha256_hex,
};
use ai_usage_domain::text::{cut, is_longer};
use ai_usage_domain::work_observation::{WorkObservation, WorkRequest};
use ai_usage_store::work::requests::{CodexWork, codex_work_in};
use ai_usage_store::work::sessions::attention::Report;
use jiff::tz::TimeZone;

pub(super) fn observations(
    snapshot: &StoreSnapshot,
    report: &Report,
    zone: &TimeZone,
) -> Result<HashMap<String, CodexWork>, StoreError> {
    let mut ids = HashMap::<_, Vec<_>>::new();
    for m in report.families.iter().flat_map(Family::members) {
        ids.entry(&m.machine).or_default().push(m.session.as_str());
    }
    ids.into_iter()
        .map(|(machine, ids)| Ok((machine.clone(), codex_work_in(snapshot, machine, &ids, zone)?)))
        .collect()
}

fn clamp(text: &str, limit: usize) -> String {
    if is_longer(text, limit) {
        format!("{}…", cut(text, limit - 1))
    } else {
        text.into()
    }
}

fn short(s: &str) -> String {
    clamp(s, 256)
}

fn native(kind: &str, id: Option<&str>, text: &str, note: &str) -> Value {
    json!({
        "kind": kind,
        "evidence": id.as_slice(),
        "text": clamp(text, 512),
        "uncertainty": clamp(note, 512),
    })
}

fn pending(r: &WorkRequest) -> bool {
    r.rejected_at.is_none() && r.questions.iter().any(|q| q.answered_at.is_none())
}

fn reply(o: &WorkObservation, r: &WorkRequest) -> Option<Instant> {
    o.latest_user_message_at.filter(|at| *at > r.asked_at)
}

fn explain(out: &mut Vec<Value>, o: &WorkObservation, r: &WorkRequest, id: &str) {
    let id = Some(id);
    if let Some(at) = r.rejected_at {
        out.push(native(
            "coverage-gap",
            id,
            &format!("Codex's input tool rejected this request at {at}."),
            "A recorded invocation is not proof the question reached you; this rejected request is \
             not counted as waiting.",
        ));
        return;
    }
    let mut open = r.questions.iter().filter(|q| q.answered_at.is_none());
    let Some(first) = open.next() else {
        let at = r
            .questions
            .iter()
            .filter_map(|q| q.answered_at)
            .max()
            .map(|t| t.to_string())
            .unwrap_or_default();
        out.push(native(
            "request-answered",
            id,
            &format!(
                "Codex recorded answers to this request's {} question(s) at {at}.",
                r.questions.len()
            ),
            "The native response matches the exact call id and question ids. It settles no other \
             request and establishes no delivery or general authorization.",
        ));
        return;
    };
    let more = open.count();
    let partial = r.questions.len() - 1 - more;
    let mut text = format!("Codex asks: {}", first.text);
    if more > 0 {
        text.push_str(&format!(" ({more} more question(s) in this request)"));
    }
    let mut note = String::new();
    if partial > 0 {
        note.push_str(&format!("{partial} question(s) have a linked answer; "));
    }
    if let Some(at) = r.acknowledged_at {
        note.push_str(&format!("The tool acknowledged the request at {at}. "));
    } else {
        note.push_str("Only the invocation is recorded; presentation is not confirmed. ");
    }
    note.push_str("No native response identifies an answer to the remaining question(s).");
    out.push(native("request-open", id, &text, &note));
    if let Some(at) = reply(o, r) {
        out.push(native(
            "request-message-observed",
            id,
            &format!("A user message was observed in this Codex session at {at}."),
            "Its date does not connect it to this request; a later message is not an answer, decision \
             or authorization.",
        ));
    }
}

fn provenance(machine: &str, o: &WorkObservation, at: Instant, truncated: bool) -> Value {
    let partial = truncated || o.omitted_requests > 0 || o.rejected_records > 0;
    json!({
        "source": "codex-rollout",
        "machineId": machine,
        "observedAt": at,
        "coverage": if partial { "partial" } else { "complete" },
    })
}
pub(super) fn root(
    f: &Family,
    work: &HashMap<String, CodexWork>,
    index: &Index<'_>,
    now: Instant,
    generated: Option<Instant>,
) -> Value {
    let root = &f.root;
    let m = &root.machine;
    let mut observations: Vec<_> = work
        .get(m)
        .into_iter()
        .flat_map(|w| w.of_session.values())
        .filter(|(o, _)| f.members().any(|member| member.session == o.source_session_id))
        .collect();
    observations.sort_by_key(|(o, _)| &o.source_session_id);
    let mut facts = vec![];
    let mut readings = vec![];
    let mut requests = vec![];
    let mut last = None;
    let (mut omitted, mut rejected) = (0, 0);
    for (o, at) in observations {
        last = last.max(Some(*at));
        omitted += o.omitted_requests;
        rejected += o.rejected_records;
        facts.push(json!({
            "kind": "codex-session-context",
            "id": format!("codex:{}:context", o.source_session_id),
            "sourceSessionId": o.source_session_id,
            "originator": o.originator,
            "executionSource": o.source,
            "threadSource": o.thread_source,
            "forkedFromId": o.forked_from_id,
            "provenance": provenance(m, o, *at, false),
        }));
        requests.extend(o.requests.iter().map(|r| (o, *at, r)));
    }
    requests.sort_by_key(|(_, _, r)| (!pending(r), std::cmp::Reverse(r.asked_at)));
    let waiting = requests.iter().any(|(_, _, r)| pending(r));
    let reconsidered = requests.iter().any(|(o, _, r)| pending(r) && reply(o, r).is_some());
    let checkouts = index.checkouts(m, &format!("codex:{}", digest(&root.session)), &paths(f));
    let budget = MAX_FACTS.saturating_sub(checkouts.len() + facts.len());
    omitted += requests.len().saturating_sub(budget) as u64;
    if omitted > 0 || rejected > 0 {
        readings.push(native(
            "coverage-gap",
            None,
            &format!("Codex request evidence is partial: {omitted} omitted, {rejected} malformed record(s)."),
            "Requests outside these parser and display bounds may still be open; an empty selection \
             does not prove there is no pending work.",
        ));
    }
    for (o, at, r) in requests.into_iter().take(budget) {
        let id = format!(
            "codex-request:{}",
            sha256_hex(&json!([o.source_session_id, r.call_id]).to_string())
        );
        let truncated = r.questions.iter().any(|q| q.text_truncated);
        facts.push(json!({
            "kind": "codex-user-request",
            "id": id,
            "sourceSessionId": o.source_session_id,
            "request": r,
            "provenance": provenance(m, o, at, truncated),
        }));
        explain(&mut readings, o, r, &id);
    }
    let members = f.children.len() + 1;
    if members < f.count {
        readings.push(native(
            "coverage-gap",
            None,
            &format!(
                "Codex request evidence covers {members} of {} campaign sessions.",
                f.count
            ),
            "The remaining members were not read for requests; their attention is unknown.",
        ));
    }
    readings.push(reading(
        "coverage-gap",
        &[],
        "Codex records no general turn status: waits beyond the structured requests shown here \
         are unknown — not declared by this harness.",
        "Only supported structured requests and exactly linked responses are read. Runtime approvals and requests \
         outside the selected sessions may be absent. Unknown is not \"nothing pending\".",
    ));
    if root.parent.is_some() {
        readings.push(reading(
            "coverage-gap",
            &[],
            "Started from a Codex session that is not in the served report; it stands as its own root.",
            "The parent session was not collected; nothing links this session to another root.",
        ));
    }
    readings.extend(index.interpret(&checkouts, now));
    readings.truncate(MAX_READINGS);
    facts.extend(checkouts);
    let titles: Vec<_> = f.children.iter().map(|c| short(&c.title)).collect();
    json!({
        "age": {
            "createdAt": root.started,
            "declaredAt": null,
            "lastActivityAt": root.active,
            "lastObservedAt": last.or(generated),
        },
        "archived": false,
        "attention": if waiting { "human-request" } else { "not-observable" },
        "children": {
            "blocked": 0,
            "completed": 0,
            "count": f.count.saturating_sub(1),
            "reviewReady": 0,
            "titles": titles,
        },
        "declared": null,
        "desktopSessionId": null,
        "facts": facts,
        "interpretations": readings,
        "key": {
            "harness": "codex",
            "machineId": m,
            "sourceSessionId": root.session,
        },
        "project": {
            "branch": root.branch.as_deref().map(short),
            "checkoutPath": root.checkout,
            "label": short(root.checkout.as_deref().map_or(&root.project, basename)),
            "servedLabel": short(&root.project),
            "worktreeName": null,
        },
        "reconsidered": reconsidered,
        "session": { "campaignKey": f.key, "rowId": root.id },
        "title": short(&root.title),
        "titleSource": "unknown",
    })
}

#[cfg(test)]
mod tests {
    use super::{Instant, WorkRequest, pending, short};
    use serde_json::json;
    #[test]
    fn acknowledgement_leaves_an_unanswered_question_pending() {
        let at = Instant::from_ms(0).unwrap();
        let mut request: WorkRequest = serde_json::from_value(json!({
        "callId":"ask","tool":"request_user_input","askedAt":at,"acknowledgedAt":at,
        "questions":[{"id":"one","text":"First?","textTruncated":false,"answeredAt":at},
        {"id":"two","text":"Second?","textTruncated":false,"answeredAt":null}]
        }))
        .unwrap();
        assert!(pending(&request));
        request.questions[1].answered_at = Some(at);
        assert!(!pending(&request));
    }
    #[test]
    fn a_clamped_title_counts_utf16_units_and_shows_the_cut() {
        let title = format!("{}a", "🐙".repeat(127));
        assert_eq!(short(&format!("{title}bc")), format!("{title}…"));
    }
}
