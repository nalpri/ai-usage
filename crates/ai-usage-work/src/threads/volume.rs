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
