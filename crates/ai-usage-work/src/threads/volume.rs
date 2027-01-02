//! The usage of the Sessions that a task counts.

use std::collections::{HashMap, HashSet};

use ai_usage_domain::provenance::ApiPrice;
use ai_usage_store::StoreFailure;
use ai_usage_store::work::sessions::{Evidence, LinkedSession};

/// The usage of some Sessions, and what is missing of it. What is not known is never counted as nothing.
#[derive(Clone, Copy, Debug)]
pub struct Volume {
    /// Of the Sessions that were measured.
    pub price: ApiPrice,
    /// Whether some Sessions of the task were not read.
    pub is_incomplete: bool,
    pub measured: u64,
    /// Those of the measured ones that were measured in part.
    pub partial: u64,
    /// The forks of Codex whose usage is part of the one of their root, which the task counts.
    pub owned_by_root: u64,
    pub unmeasured: u64,
}

impl Volume {
    pub const fn is_complete(&self) -> bool {
        !self.is_incomplete && self.unmeasured == 0 && self.partial == 0
    }

    /// Of the Sessions of the evidence at these places. `is_cut` when others are left out.
    pub(super) fn of(evidence: &Evidence, counted: &HashSet<usize>, is_cut: bool) -> Result<Self, StoreFailure> {
        let measured_roots: HashSet<&str> = evidence
            .sessions
            .iter()
            .filter(|session| session.volume.is_some_and(|volume| !volume.is_unavailable))
            .filter_map(|session| session.campaign.as_ref().filter(|campaign| campaign.is_root))
            .map(|campaign| campaign.key.as_str())
            .collect();
        let (mut prices, mut partial, mut owned_by_root, mut unmeasured) = (Vec::new(), 0, 0, 0);
        for (at, session) in evidence.sessions.iter().enumerate() {
            if !counted.contains(&at) {
                continue;
            }
            let is_of_measured_root = || {
                let campaign = session.campaign.as_ref();
                campaign.is_some_and(|campaign| measured_roots.contains(campaign.key.as_str()))
            };
            match session.volume {
                Some(volume) if volume.may_be_owned_by_root && is_of_measured_root() => owned_by_root += 1,
                Some(volume) if !volume.is_unavailable => {
                    prices.push(volume.price);
                    partial += u64::from(volume.is_partial);
                }
                Some(_) | None => unmeasured += 1,
            }
        }
        Ok(Self {
            measured: prices.len() as u64,
            price: ApiPrice::combine(prices).map_err(|error| StoreFailure::corrupt(error.to_string()))?,
            is_incomplete: evidence.is_truncated || is_cut || lacks_members(&evidence.sessions),
            partial,
            owned_by_root,
            unmeasured,
        })
    }
}

/// Whether a campaign has more Sessions than the task has of it. Those that classify others count on neither side.
fn lacks_members(sessions: &[LinkedSession]) -> bool {
    let mut read: HashMap<&str, u64> = HashMap::new();
    let campaigns = || {
        sessions
            .iter()
            .filter_map(|session| Some((session, session.campaign.as_ref()?)))
    };
    for (session, campaign) in campaigns() {
        if session.origin.as_deref() != Some("classifier") {
            *read.entry(&campaign.key).or_default() += 1;
        }
    }
    campaigns().any(|(_, campaign)| {
        let read = read.get(campaign.key.as_str()).copied().unwrap_or_default();
        campaign.members.is_some_and(|members| members > read)
    })
}

#[cfg(test)]
mod tests {
    use ai_usage_store::work::sessions::{Campaign, Volume as SessionVolume};

    use super::*;

    fn measured(cost: f64) -> Option<SessionVolume> {
        Some(SessionVolume {
            price: ApiPrice::new(true, 0, cost).unwrap(),
            is_partial: false,
            is_unavailable: false,
            may_be_owned_by_root: false,
        })
    }

    /// Without numbers of its own.
    fn without_usage(may_be_owned_by_root: bool) -> Option<SessionVolume> {
        measured(0.0).map(|volume| SessionVolume {
            is_unavailable: true,
            may_be_owned_by_root,
            ..volume
        })
    }

    fn session(volume: Option<SessionVolume>, campaign: &str, members: Option<u64>) -> LinkedSession {
        LinkedSession {
            machine_id: "machine".to_owned(),
            harness: "codex".to_owned(),
            id: "session".to_owned(),
            parent_id: None,
            title: String::new(),
            first_prompt: None,
            project: None,
            origin: None,
            branch: None,
            checkout: None,
            started_at: None,
            ended_at: None,
            active_ms: None,
            delegated: Vec::new(),
            desktop: None,
            volume,
            campaign: Some(Campaign {
                key: campaign.to_owned(),
                is_root: members.is_some(),
                members,
            }),
        }
    }

    /// Of a task that counts all of these Sessions.
    fn of(sessions: Vec<LinkedSession>) -> Volume {
        let counted = (0..sessions.len()).collect();
        let evidence = Evidence {
            generated_at: None,
            sessions,
            of_branches: Vec::new(),
            branch_checkouts: Vec::new(),
            is_truncated: false,
        };
        Volume::of(&evidence, &counted, false).unwrap()
    }

    /// Codex counts the usage of some forks with the one of their root. Such a fork adds nothing to a task that has the
    /// root, and nothing is missing.
    #[test]
    fn a_fork_whose_usage_its_root_has_lacks_nothing_in_a_task_with_that_root() {
        let fork = session(without_usage(true), "campaign", None);
        let volume = of(vec![session(measured(2.0), "campaign", Some(2)), fork]);
        assert_eq!((volume.measured, volume.owned_by_root, volume.unmeasured), (1, 1, 0));
        assert!(volume.is_complete());
        assert_eq!(volume.price, ApiPrice::new(true, 0, 2.0).unwrap());
    }

    #[test]
    fn a_fork_whose_root_was_not_measured_in_the_task_is_not_measured_either() {
        let fork = || session(without_usage(true), "campaign", None);
        for (about, sessions, unmeasured) in [
            ("its root is not there", vec![fork()], 1),
            (
                "its root has no numbers that can be read",
                vec![session(None, "campaign", Some(2)), fork()],
                2,
            ),
            (
                "its root has no usage either",
                vec![session(without_usage(false), "campaign", Some(2)), fork()],
                2,
            ),
            (
                "another campaign was measured",
                vec![session(measured(2.0), "another", Some(1)), fork()],
                1,
            ),
            (
                "a member was measured, which is no root",
                vec![session(measured(2.0), "campaign", None), fork()],
                1,
            ),
        ] {
            let volume = of(sessions);
            assert_eq!((volume.owned_by_root, volume.unmeasured), (0, unmeasured), "{about}");
            assert!(!volume.is_complete(), "{about}");
        }
        // One that has its own usage is counted like any other.
        let own = session(measured(0.5), "campaign", None);
        let volume = of(vec![session(measured(2.0), "campaign", Some(2)), own]);
        assert_eq!((volume.measured, volume.owned_by_root), (2, 0));
        assert_eq!(volume.price, ApiPrice::new(true, 0, 2.5).unwrap());
    }

    #[test]
    fn a_campaign_with_more_sessions_than_the_task_read_is_incomplete() {
        let child = || session(measured(1.0), "campaign", None);
        let root = |members| session(measured(2.0), "campaign", Some(members));
        assert!(of(vec![root(2), child()]).is_complete());
        assert!(of(vec![root(3), child()]).is_incomplete);
        // One that classifies others is no member, and stands for none.
        let classifier = LinkedSession {
            origin: Some("classifier".to_owned()),
            ..child()
        };
        let volume = of(vec![root(3), child(), classifier]);
        assert_eq!((volume.is_incomplete, volume.measured), (true, 3));
    }
}
