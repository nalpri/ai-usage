//! What several copies of a transcript know of the launches of their Session.

use std::collections::HashMap;

use ai_usage_domain::launch_evidence::{LaunchEvidence, MAX_LAUNCHES};
use tokio_util::sync::CancellationToken;

use crate::input::{HistoryFault, go_on};

/// Adds what the other copies of the same Session know. `None` is a copy that could not be understood. There may be many
/// copies, so what is too much is left out at once.
pub(super) fn add_copies<'a>(
    evidence: &mut LaunchEvidence,
    copies: impl IntoIterator<Item = Option<&'a LaunchEvidence>>,
    cancellation: &CancellationToken,
) -> Result<(), HistoryFault> {
    let LaunchEvidence {
        is_complete, launches, ..
    } = evidence;
    let places = launches.iter().enumerate();
    let mut places: HashMap<String, usize> = places.map(|(place, launch)| (launch.key.clone(), place)).collect();
    for copy in copies {
        go_on(cancellation)?;
        *is_complete &= copy.is_some_and(|copy| copy.is_complete);
        for launch in copy.into_iter().flat_map(|copy| &copy.launches) {
            let known = places.get(&launch.key).and_then(|place| launches.get_mut(*place));
            if let Some(known) = known {
                let child = known.child_session_id.take();
                known.child_session_id = child.or_else(|| launch.child_session_id.clone());
            } else if launches.len() < MAX_LAUNCHES {
                places.insert(launch.key.clone(), launches.len());
                launches.push(launch.clone());
            } else {
                *is_complete = false;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use ai_usage_domain::instant::Instant;
    use ai_usage_domain::launch_evidence::LaunchKind;

    use super::*;

    #[test]
    fn the_launches_of_two_copies_are_no_more_than_those_of_one_may_be() {
        let copy = |name: &str, count, child| {
            let mut evidence = LaunchEvidence::new("session", true);
            for index in 0..count {
                let at = Instant::from_ms(0).unwrap();
                evidence.add(&format!("{name}{index}"), LaunchKind::Spawn, at, child);
            }
            evidence
        };
        let go_on = CancellationToken::new();
        let mut full = copy("a", MAX_LAUNCHES - 1, None);
        add_copies(&mut full, [Some(&copy("b", 1, None))], &go_on).unwrap();
        assert_eq!((full.launches.len(), full.is_complete), (MAX_LAUNCHES, true));
        // What comes after the one that is too many still says whom a launch started.
        let more = [copy("c", 1, None), copy("a", 1, Some("agent-one"))];
        add_copies(&mut full, more.iter().map(Some), &go_on).unwrap();
        assert_eq!((full.launches.len(), full.is_complete), (MAX_LAUNCHES, false));
        assert_eq!(full.launches[0].child_session_id.as_deref(), Some("agent-one"));
        go_on.cancel();
        assert!(add_copies(&mut full, [None], &go_on).is_err());
    }
}
