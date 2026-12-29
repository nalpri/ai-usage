//! The copies of a Session. Claude Code copies the transcripts of the agents below every Session that goes on from the one
//! that started them, so a Session may have several files. They are the same, or one is the start of another.

use std::cmp::{Ordering, Reverse};
use std::collections::HashMap;
use std::path::PathBuf;

use ai_usage_domain::launch_evidence::LaunchEvidence;
use ai_usage_domain::text::utf16_order;
use ai_usage_domain::text_order::TextOrder;
use tokio_util::sync::CancellationToken;

use super::launch_evidence::add_copies;
use super::transcript::{Outcome, Session, Transcript};
use crate::input::{HistoryError, HistoryFault};

pub(super) struct Reading {
    pub(super) path: PathBuf,
    pub(super) id: String,
    /// `None` when it could not be read.
    pub(super) transcript: Option<Transcript>,
}

/// Each Session once.
pub(super) struct Sessions {
    /// Of the copies, the one that knows most.
    pub(super) readings: Vec<Reading>,
    /// The Sessions in which nothing was asked, whichever copy one looks at.
    pub(super) without_usage: Vec<String>,
}

impl Sessions {
    pub(super) fn of(
        readings: Vec<Reading>,
        order: &TextOrder,
        cancellation: &CancellationToken,
    ) -> Result<Self, HistoryError> {
        let mut places: HashMap<String, usize> = HashMap::new();
        let mut copies: Vec<Vec<Reading>> = Vec::new();
        for reading in readings {
            let place = *places.entry(reading.id.clone()).or_insert(copies.len());
            match copies.get_mut(place) {
                Some(known) => known.push(reading),
                None => copies.push(vec![reading]),
            }
        }
        let mut sessions = Self {
            readings: Vec::new(),
            without_usage: Vec::new(),
        };
        for mut copies in copies {
            copies.sort_by(|left, right| left.completeness(right, order));
            if copies.iter().all(Reading::is_without_usage) {
                sessions
                    .without_usage
                    .extend(copies.first().map(|copy| copy.id.clone()));
            }
            let mut copies = copies.into_iter();
            if let Some(mut best) = copies.next() {
                best.add_launches(copies.as_slice(), cancellation)
                    .map_err(|fault| fault.at(&best.path))?;
                sessions.readings.push(best);
            }
        }
        sessions.without_usage.sort_by(|left, right| utf16_order(left, right));
        Ok(sessions)
    }
}

impl Reading {
    pub(super) fn session(&self) -> Option<&Session> {
        match &self.transcript.as_ref()?.outcome {
            Outcome::Session(session) => Some(session),
            Outcome::WithoutUsage | Outcome::Unknown => None,
        }
    }

    fn is_without_usage(&self) -> bool {
        let outcome = self.transcript.as_ref().map(|transcript| &transcript.outcome);
        matches!(outcome, Some(Outcome::WithoutUsage))
    }

    /// The most complete one comes first. The path decides between equal ones, so that it is always the same.
    fn completeness(&self, other: &Self, order: &TextOrder) -> Ordering {
        self.compare(other, order, Session::tokens_of_row)
    }

    /// The local reader ranks copies before row normalization. Answers that overflow the aggregate
    /// are still in the row's segments, but absent from the transcript counter.
    pub(super) fn compare(&self, other: &Self, order: &TextOrder, tokens: fn(&Session) -> u64) -> Ordering {
        let known = |reading: &Self| {
            let session = reading.session();
            Reverse(session.map(|session| (tokens(session), session.end)))
        };
        known(self)
            .cmp(&known(other))
            .then_with(|| order.compare(&self.path.to_string_lossy(), &other.path.to_string_lossy()))
    }

    /// A copy that knows less may still hold a launch that this one lacks.
    fn add_launches(&mut self, others: &[Self], cancellation: &CancellationToken) -> Result<(), HistoryFault> {
        let Some(Transcript {
            outcome: Outcome::Session(session),
            ..
        }) = &mut self.transcript
        else {
            return Ok(());
        };
        // One in which nothing was asked started nothing.
        let others = others.iter().filter(|other| !other.is_without_usage());
        let evidence: Vec<Option<&LaunchEvidence>> = others
            .map(|other| other.session().map(|session| &session.launches))
            .collect();
        add_copies(&mut session.launches, evidence, cancellation)
    }
}
