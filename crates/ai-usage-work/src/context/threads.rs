//! A resolution refers back to the supplied directory by position, even when its task is cut.
use super::{Applied, Here, Value, json};
use ai_usage_store::{
    StoreError, StoreErrorReason, StoreSnapshot,
    local_machine::local_machine,
    work::threads::candidates::{Task, candidates},
};

pub(super) fn empty(applied: &Applied) -> (Value, usize) {
    let project = applied.paths.is_empty();
    (
        json!({
            "applicability": if project { "not-applicable-for-project-label" } else { "checkout-scope" },
            "index": (!project).then(|| json!({ "builtAt": null, "state": "built" })),
            "items": [],
            "resolutions": [],
        }),
        0,
    )
}

fn task(t: &Task) -> Value {
    let s = &t.thread;
    let evidence: Vec<_> = t
        .evidence
        .iter()
        .map(|e| {
            json!({
                "branchKey": e.key,
                "latestSessionStartedAt": e.latest,
                "scopeIndex": e.index,
                "sessionCount": e.count,
            })
        })
        .collect();
    let links: Vec<_> = t
        .links
        .iter()
        .map(|l| json!({ "key": l.key, "kind": l.kind, "provenance": l.provenance }))
        .collect();
    json!({
        "doneAt": s.done_at,
        "evidence": evidence,
        "evidenceOmitted": t.evidence_omitted,
        "followState": s.follow_state,
        "intent": s.intent,
        "links": links,
        "linksOmitted": t.links_omitted,
        "note": s.note,
        "objective": s.objective,
        "projectLabel": s.project,
        "threadId": s.id,
        "title": s.title,
        "updatedAt": s.updated_at,
        "waitingFor": s.waiting_for,
        "waitingOn": s.waiting_on,
    })
}

pub(super) fn read(snapshot: &StoreSnapshot, here: Here<'_>, applied: &Applied) -> Result<(Value, usize), StoreError> {
    if applied.paths.is_empty() {
        return Ok(empty(applied));
    }
    let machine = match here.machine {
        Some(id) => Some(id.to_owned()),
        None => match local_machine(snapshot) {
            Ok(m) => Some(m.id),
            Err(e) if e.reason() == StoreErrorReason::MachineUnavailable => None,
            Err(e) => return Err(e),
        },
    };
    let found = candidates(
        snapshot,
        machine.as_deref(),
        &applied.paths,
        &applied.branches,
        here.zone,
    )?;
    let items: Vec<_> = found.tasks.iter().map(task).collect();
    let resolutions: Vec<_> = found
        .resolutions
        .iter()
        .enumerate()
        .map(|(i, r)| {
            let branch = r
                .observed
                .as_ref()
                .map(|o| json!({ "branch": o.branch, "observedAt": o.at, "outcome": o.outcome }));
            let outcome = match r.ids.len() {
                0 => "no-candidate",
                1 => "one-candidate",
                _ => "several-candidates",
            };
            json!({
                "checkoutBranch": branch,
                "narrowedByCheckoutBranch": r.narrowed,
                "omitted": r.omitted,
                "outcome": outcome,
                "reason": r.reason,
                "threadIds": r.ids,
                "branchSupplied": !applied.branches.is_empty(),
                "scopeIndex": i,
            })
        })
        .collect();
    Ok((
        json!({
            "applicability": "checkout-scope",
            "index": {
                "builtAt": found.built_at,
                "state": if found.built { "built" } else { "not-built" },
            },
            "items": items,
            "resolutions": resolutions,
        }),
        found.omitted,
    ))
}
