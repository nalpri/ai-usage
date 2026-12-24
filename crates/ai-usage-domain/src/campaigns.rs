//! Campaigns: a Session with all the ones that it started, directly or not. The Rust counterpart of the parts of
//! `packages/report-core/src/session-campaigns.ts` and `campaign-chronology.ts` that the store uses.

use std::collections::HashMap;

use serde::Serialize;

use crate::instant::Instant;
use crate::served_row::PresentedRow;
use crate::usage_row::SessionOrigin;

/// What says which campaign a Session belongs to.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct CampaignFact {
    pub machine_id: Option<String>,
    pub harness_key: String,
    pub source_session_id: Option<String>,
    /// What [`root_session_ids`](crate::lineage::root_session_ids) says of the Session.
    pub root_source_session_id: Option<String>,
    pub row_id: String,
    /// Whether it is an automated review.
    pub is_classifier: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Campaign {
    pub key: String,
    /// The Session that gives the campaign its name, by its position among the facts.
    pub root: usize,
    /// Every Session of the campaign, the root too, in the order of the facts.
    pub members: Vec<usize>,
}

/// An automated review names a Session that is not there.
#[derive(Clone, Debug, Eq, PartialEq, thiserror::Error)]
#[error("Classifier campaign {campaign_key} has no resolvable parent session")]
pub struct OrphanReview {
    pub campaign_key: String,
}

impl From<&PresentedRow<'_>> for CampaignFact {
    fn from(row: &PresentedRow<'_>) -> Self {
        let served = row.served();
        let source = &served.row.source;
        Self {
            machine_id: source.machine_id.clone(),
            harness_key: source.harness_key.clone(),
            source_session_id: source.source_session_id.clone(),
            root_source_session_id: served.root_source_session_id.clone(),
            row_id: row.row_id().to_owned(),
            is_classifier: served.row.origin == Some(SessionOrigin::Classifier),
        }
    }
}

impl CampaignFact {
    /// The id of the root. A Session that says nothing of its lineage is a campaign of its own.
    pub fn root_id(&self) -> &str {
        let id = self.root_source_session_id.as_ref().or(self.source_session_id.as_ref());
        id.unwrap_or(&self.row_id)
    }

    pub fn campaign_key(&self) -> String {
        let machine_id = self.machine_id.as_deref().unwrap_or("local");
        [machine_id, &self.harness_key, self.root_id()].join(":")
    }

    fn is_root(&self, root_id: &str) -> bool {
        match self.source_session_id.as_deref() {
            Some(id) if id == root_id => true,
            None | Some("") => self.row_id == root_id,
            Some(_) => false,
        }
    }
}

/// The campaigns of a report, in the order in which their first Session comes.
pub fn group(facts: impl IntoIterator<Item = CampaignFact>) -> Result<Vec<Campaign>, OrphanReview> {
    struct Group {
        root_id: String,
        root: Option<usize>,
        has_classifier: bool,
        members: Vec<usize>,
        key: String,
    }
    let mut groups: Vec<Group> = Vec::new();
    let mut group_of: HashMap<String, usize> = HashMap::new();
    for (index, fact) in facts.into_iter().enumerate() {
        let key = fact.campaign_key();
        let position = *group_of.entry(key).or_insert_with_key(|key| {
            groups.push(Group {
                root_id: fact.root_id().to_owned(),
                root: None,
                has_classifier: false,
                members: Vec::new(),
                key: key.clone(),
            });
            groups.len() - 1
        });
        let Some(group) = groups.get_mut(position) else {
            continue;
        };
        if group.root.is_none() && fact.is_root(&group.root_id) {
            group.root = Some(index);
        }
        group.has_classifier |= fact.is_classifier;
        group.members.push(index);
    }
    let campaigns = groups.into_iter().map(|group| {
        let first = group.members.first().copied().filter(|_| !group.has_classifier);
        match group.root.or(first) {
            Some(root) => Ok(Campaign {
                key: group.key,
                root,
                members: group.members,
            }),
            None => Err(OrphanReview {
                campaign_key: group.key,
            }),
        }
    });
    campaigns.collect()
}

/// When a campaign began and ended, as far as its Sessions say. Give it one Session after the other.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CampaignChronology {
    pub ended_at: Option<Instant>,
    /// The first moment that is known, an end too when its start is not.
    pub observed_from: Option<Instant>,
    /// The last one, a start too.
    pub observed_to: Option<Instant>,
    pub session_count: u64,
    pub started_at: Option<Instant>,
    /// The Sessions with both a start and an end.
    pub timed_session_count: u64,
}

impl CampaignChronology {
    /// A Session that ends before it begins counts, but its dates do not.
    pub fn add(&mut self, start: Option<Instant>, end: Option<Instant>) {
        self.session_count += 1;
        if let (Some(start), Some(end)) = (start, end) {
            if end < start {
                return;
            }
            self.timed_session_count += 1;
        }
        let earliest = |known: Option<Instant>, next: Option<Instant>| known.into_iter().chain(next).min();
        self.started_at = earliest(self.started_at, start);
        self.ended_at = self.ended_at.max(end);
        self.observed_from = earliest(earliest(self.observed_from, start), end);
        self.observed_to = self.observed_to.max(start).max(end);
    }
}
