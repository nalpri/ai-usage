//! Reading what a person asks of a Work thread, and what came of it.

use std::collections::HashSet;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::work_command::{FollowStateChange, Link, Participant, WorkThreadCommand, WorkThreadResult};
use ai_usage_domain::work_link::{LinkKey, MAX_KEY};
use ai_usage_domain::work_thread::{
    FollowState, LinkKind, MAX_ACKNOWLEDGED, MAX_COMBINED, MAX_LINKS, MAX_NOTE, MAX_OBJECTIVE, MAX_REASON, MAX_TITLE,
    MAX_WAITING_FOR, Wait, is_id,
};

use crate::bounds::{self, LARGEST_INTEGER};
use crate::identity;
use crate::reading::{Field, Members, Read, count, each, flag, hold, text, word, written};

pub(crate) fn command(field: &Field<'_>) -> Read<WorkThreadCommand> {
    let members = field.any_members()?;
    let read = match members.required("op", Field::text)? {
        "create" => create,
        "set-follow-state" => set_follow_state,
        "link" => link_command,
        "detach-link" => detach_link,
        "detach-session" => detach_session,
        "set-note" => set_note,
        "rename" => rename,
        "combine" => combine,
        "separate" => separate,
        "dismiss-intake" => dismiss_intake,
        _ => return members.refused("op", "Expected a known operation"),
    };
    read(field)
}

fn create(field: &Field<'_>) -> Read<WorkThreadCommand> {
    let members = field.members(&[
        "commandId",
        "intent",
        "links",
        "objective",
        "op",
        "projectLabel",
        "title",
    ])?;
    Ok(WorkThreadCommand::Create {
        command_id: members.required("commandId", identity)?,
        intent: members.loose("intent", word)?,
        links: members.loose("links", each(MAX_LINKS, link))?.unwrap_or_default(),
        objective: members.loose("objective", written(MAX_OBJECTIVE))?,
        project_label: members.loose("projectLabel", written(MAX_TITLE))?,
        title: members.required("title", written(MAX_TITLE))?,
    })
}

fn set_follow_state(field: &Field<'_>) -> Read<WorkThreadCommand> {
    let members = field.members(&[
        "acknowledgedRemainders",
        "commandId",
        "expectedRevision",
        "op",
        "reason",
        "threadId",
        "to",
        "waitingFor",
        "waitingOn",
    ])?;
    let to = members.required("to", word)?;
    let waiting_for = members.loose("waitingFor", written(MAX_WAITING_FOR))?;
    let waiting_on = members.loose("waitingOn", wait)?;
    hold(
        &members,
        "to",
        to == FollowState::Waiting || (waiting_for.is_none() && waiting_on.is_none()),
        "Expected a waiting thread, since it says what it waits for",
    )?;
    Ok(WorkThreadCommand::SetFollowState(FollowStateChange {
        acknowledged_remainders: members
            .loose("acknowledgedRemainders", each(MAX_ACKNOWLEDGED, written(MAX_REASON)))?
            .unwrap_or_default(),
        command_id: members.required("commandId", identity)?,
        expected_revision: revision(&members)?,
        reason: members.loose("reason", written(MAX_REASON))?,
        thread_id: members.required("threadId", identity)?,
        to,
        waiting_for,
        waiting_on,
    }))
}

fn link_command(field: &Field<'_>) -> Read<WorkThreadCommand> {
    let members = field.members(&["commandId", "key", "kind", "op", "threadId"])?;
    let kind = members.required("kind", word)?;
    Ok(WorkThreadCommand::Link {
        command_id: members.required("commandId", identity)?,
        key: members.required("key", key_of(kind))?,
        kind,
        thread_id: members.required("threadId", identity)?,
    })
}

fn detach_link(field: &Field<'_>) -> Read<WorkThreadCommand> {
    let members = field.members(&["commandId", "linkId", "op", "threadId"])?;
    Ok(WorkThreadCommand::DetachLink {
        command_id: members.required("commandId", identity)?,
        link_id: members.required("linkId", identity)?,
        thread_id: members.required("threadId", identity)?,
    })
}

fn detach_session(field: &Field<'_>) -> Read<WorkThreadCommand> {
    let members = field.members(&["commandId", "key", "op", "threadId"])?;
    Ok(WorkThreadCommand::DetachSession {
        command_id: members.required("commandId", identity)?,
        key: members.required("key", key_of(LinkKind::Session))?,
        thread_id: members.required("threadId", identity)?,
    })
}

fn set_note(field: &Field<'_>) -> Read<WorkThreadCommand> {
    let members = field.members(&["commandId", "note", "op", "threadId"])?;
    Ok(WorkThreadCommand::SetNote {
        command_id: members.required("commandId", identity)?,
        note: members.loose("note", written(MAX_NOTE))?,
        thread_id: members.required("threadId", identity)?,
    })
}

fn rename(field: &Field<'_>) -> Read<WorkThreadCommand> {
    let members = field.members(&["commandId", "op", "threadId", "title"])?;
    Ok(WorkThreadCommand::Rename {
        command_id: members.required("commandId", identity)?,
        thread_id: members.required("threadId", identity)?,
        title: members.required("title", written(MAX_TITLE))?,
    })
}

fn combine(field: &Field<'_>) -> Read<WorkThreadCommand> {
    let members = field.members(&["commandId", "op", "participants", "threadId", "ticketKey"])?;
    let participants = members.required("participants", each(MAX_COMBINED, participant))?;
    let thread_id = members.required("threadId", identity)?;
    let threads: HashSet<&String> = participants.iter().map(|participant| &participant.thread_id).collect();
    hold(
        &members,
        "participants",
        participants.len() >= 2 && threads.len() == participants.len() && threads.contains(&thread_id),
        "Expected several distinct threads, the kept one among them",
    )?;
    Ok(WorkThreadCommand::Combine {
        command_id: members.required("commandId", identity)?,
        participants,
        thread_id,
        ticket_key: members.required("ticketKey", key_of(LinkKind::JiraIssue))?,
    })
}

fn separate(field: &Field<'_>) -> Read<WorkThreadCommand> {
    let members = field.members(&["commandId", "expectedRevision", "op", "threadId"])?;
    Ok(WorkThreadCommand::Separate {
        command_id: members.required("commandId", identity)?,
        expected_revision: revision(&members)?,
        thread_id: members.required("threadId", identity)?,
    })
}

fn dismiss_intake(field: &Field<'_>) -> Read<WorkThreadCommand> {
    let members = field.members(&["commandId", "dismissed", "key", "op"])?;
    Ok(WorkThreadCommand::DismissIntake {
        command_id: members.required("commandId", identity)?,
        dismissed: members.required("dismissed", flag)?,
        key: members.required("key", key_of(LinkKind::JiraIssue))?,
    })
}

fn revision(members: &Members<'_>) -> Read<u64> {
    members.required("expectedRevision", count(1, LARGEST_INTEGER))
}

fn link(field: &Field<'_>) -> Read<Link> {
    let members = field.members(&["key", "kind"])?;
    let kind = members.required("kind", word)?;
    Ok(Link {
        key: members.required("key", key_of(kind))?,
        kind,
    })
}

fn participant(field: &Field<'_>) -> Read<Participant> {
    let members = field.members(&["expectedRevision", "threadId"])?;
    Ok(Participant {
        expected_revision: revision(&members)?,
        thread_id: members.required("threadId", identity)?,
    })
}

fn wait(field: &Field<'_>) -> Read<Wait> {
    let members = field.members(&["kind", "linkKey", "since"])?;
    Ok(Wait {
        kind: members.required("kind", word)?,
        link_key: members.required("linkKey", written(MAX_KEY))?,
        since: members.required("since", |field| match since(field.text()?) {
            Some(since) => Ok(since),
            None => field.refused("Expected an instant"),
        })?,
    })
}

/// The instant that a text names, in any spelling.
fn since(text: &str) -> Option<Instant> {
    Instant::parse(identity::Instant::from_any_spelling(text)?.as_str())
}

/// The identity of a thread, of one of its links, or of a command about it.
fn identity(field: &Field<'_>) -> Read<String> {
    let text = field.text()?;
    if is_id(text) {
        Ok(text.to_owned())
    } else {
        field.refused("Expected the identifier of a Work thread")
    }
}

fn key_of(kind: LinkKind) -> impl Fn(&Field<'_>) -> Read<String> {
    move |field| {
        let key = written(MAX_KEY)(field)?;
        if LinkKey::parse(kind, &key).is_some() {
            Ok(key)
        } else {
            field.refused(format!("Expected the key of a {}", kind.as_str()))
        }
    }
}

/// What a command about a Work thread did.
pub(crate) fn result(field: &Field<'_>) -> Read<WorkThreadResult> {
    let revision = count(1, LARGEST_INTEGER);
    if field.any_members()?.required("ok", flag)? {
        let members = field.members(&["applied", "followRevision", "ok", "threadId"])?;
        return Ok(WorkThreadResult::Done {
            applied: members.required("applied", flag)?,
            follow_revision: members.required("followRevision", revision)?,
            thread_id: members.nullable("threadId", identity)?,
        });
    }
    let members = field.members(&["currentRevision", "failure", "message", "ok"])?;
    Ok(WorkThreadResult::Refused {
        current_revision: members.nullable("currentRevision", revision)?,
        failure: members.required("failure", word)?,
        message: members.required("message", text(bounds::MESSAGE))?,
    })
}

#[cfg(test)]
mod tests {
    use ai_usage_domain::json_input;
    use ai_usage_domain::work_command::WorkThreadCommand;

    use crate::command::Command;

    /// The page cuts what it says of the open end of a task after 512 units, which can leave half of its last letter.
    #[test]
    fn half_of_a_letter_at_the_end_of_a_text_is_read_as_the_sign_for_an_unknown_one() {
        let read = |open: &str| {
            let command = format!(
                r#"{{"command":"work-thread","input":{{"acknowledgedRemainders":["{open}"],"commandId":"00000000-0000-4000-8000-000000000001","expectedRevision":1,"op":"set-follow-state","reason":null,"threadId":"00000000-0000-4000-8000-000000000002","to":"done","waitingFor":null,"waitingOn":null}}}}"#
            );
            Command::read_from_web(&json_input::from_str(&command).unwrap())
        };
        let begun = "x".repeat(511);
        let Command::WorkThread {
            input: WorkThreadCommand::SetFollowState(change),
        } = read(&format!(r"{begun}\ud83c")).unwrap()
        else {
            panic!("another command");
        };
        assert_eq!(change.acknowledged_remainders, [format!("{begun}\u{fffd}")]);
        assert!(read(&format!(r"{begun}\ud83c\udf3f")).is_err(), "513 units");
    }
}
