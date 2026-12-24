//! Which executor may run a review, as the engine judged it from what it observed and what was declared.

use ai_usage_domain::json_output;
use serde::Serialize;

use crate::bounds::{self, LARGEST_INTEGER};
use crate::identity::{Instant, is_lower_case_hexadecimal};
use crate::reading::{Field, Read, count, each, flag, phrase, shaped, word, written};
use crate::vocabulary::vocabulary;

const CANDIDATES: usize = 8;
const ENTRIES: usize = 12;
const IDENTIFIER: usize = 512;
const TEXT: usize = 480;

vocabulary! {
    pub enum ExecutorHarness {
        ClaudeCode = "claude-code",
        Codex = "codex",
    }
}

vocabulary! {
    /// How the account an executor is signed in to relates to the one that was declared.
    pub enum IdentityState {
        Confirmed = "confirmed",
        /// The executor is signed in to another account.
        Contradicted = "contradicted",
        /// Nothing was declared, and the executor tells nothing.
        NotObservable = "not-observable",
        /// An account was declared, and none was observed.
        Unobserved = "unobserved",
        /// An account was observed, and none was declared.
        Unpinned = "unpinned",
    }
}

vocabulary! {
    /// How the observation of the executors ended.
    pub enum ExecutorsOutcome {
        Disabled = "disabled",
        Failed = "failed",
        NotDetected = "not-detected",
        NotRun = "not-run",
        Skipped = "skipped",
        Success = "success",
        TimedOut = "timed-out",
        Warning = "warning",
    }
}

vocabulary! {
    pub enum RecommendationKind {
        /// One observation is missing, and is named.
        Conditional = "conditional",
        None = "none",
        Real = "real",
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutingQualification {
    pub candidates: Vec<Candidate>,
    pub chosen_candidate_id: Option<String>,
    pub executors: Executors,
    /// How many candidates were left out to keep the answer small.
    pub omitted_candidates: u64,
    pub qualified_at: Instant,
    pub reasons: Vec<String>,
    pub recommendation: Recommendation,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub account_scope: Option<String>,
    /// What to declare, to observe or to refresh.
    pub actions: Vec<String>,
    pub candidate_id: String,
    pub eligible: bool,
    pub exclusion_reasons: Vec<String>,
    pub harness: ExecutorHarness,
    pub identity: Option<CandidateIdentity>,
    pub missing_data: Vec<String>,
    pub model: Option<String>,
}

/// The fingerprints of two accounts, sixteen hexadecimal digits each.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CandidateIdentity {
    pub declared: Option<String>,
    pub observed: Option<String>,
    pub observed_at: Option<Instant>,
    pub state: IdentityState,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Executors {
    pub outcome: ExecutorsOutcome,
    /// Whether the observation ended after the qualification began. Only then is it fresh.
    pub refreshed: bool,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recommendation {
    pub candidate_id: Option<String>,
    pub kind: RecommendationKind,
    pub missing: Option<String>,
}

impl RoutingQualification {
    pub(crate) fn read(field: &Field<'_>) -> Read<Self> {
        if json_output::stringify(field.value()).len() > bounds::QUALIFICATION {
            return field.refused(format!("Expected at most {} bytes", bounds::QUALIFICATION));
        }
        let members = field.members(&[
            "candidates",
            "chosenCandidateId",
            "executors",
            "omittedCandidates",
            "qualifiedAt",
            "reasons",
            "recommendation",
        ])?;
        Ok(Self {
            candidates: members.required("candidates", each(CANDIDATES, Candidate::read))?,
            chosen_candidate_id: members.nullable("chosenCandidateId", written(IDENTIFIER))?,
            executors: members.required("executors", Executors::read)?,
            omitted_candidates: members.required("omittedCandidates", count(0, LARGEST_INTEGER))?,
            qualified_at: members.required("qualifiedAt", shaped)?,
            reasons: members.required("reasons", each(ENTRIES, phrase(TEXT)))?,
            recommendation: members.required("recommendation", Recommendation::read)?,
        })
    }
}

impl Candidate {
    fn read(field: &Field<'_>) -> Read<Self> {
        let members = field.members(&[
            "accountScope",
            "actions",
            "candidateId",
            "eligible",
            "exclusionReasons",
            "harness",
            "identity",
            "missingData",
            "model",
        ])?;
        Ok(Self {
            account_scope: members.nullable("accountScope", written(IDENTIFIER))?,
            actions: members.required("actions", each(ENTRIES, phrase(TEXT)))?,
            candidate_id: members.required("candidateId", written(IDENTIFIER))?,
            eligible: members.required("eligible", flag)?,
            exclusion_reasons: members.required("exclusionReasons", each(ENTRIES, phrase(TEXT)))?,
            harness: members.required("harness", word)?,
            identity: members.nullable("identity", CandidateIdentity::read)?,
            missing_data: members.required("missingData", each(ENTRIES, phrase(TEXT)))?,
            model: members.nullable("model", phrase(TEXT))?,
        })
    }
}

impl CandidateIdentity {
    fn read(field: &Field<'_>) -> Read<Self> {
        let members = field.members(&["declared", "observed", "observedAt", "state"])?;
        Ok(Self {
            declared: members.nullable("declared", fingerprint)?,
            observed: members.nullable("observed", fingerprint)?,
            observed_at: members.nullable("observedAt", shaped)?,
            state: members.required("state", word)?,
        })
    }
}

impl Executors {
    fn read(field: &Field<'_>) -> Read<Self> {
        let members = field.members(&["outcome", "refreshed"])?;
        Ok(Self {
            outcome: members.required("outcome", word)?,
            refreshed: members.required("refreshed", flag)?,
        })
    }
}

impl Recommendation {
    fn read(field: &Field<'_>) -> Read<Self> {
        let members = field.members(&["candidateId", "kind", "missing"])?;
        Ok(Self {
            candidate_id: members.nullable("candidateId", written(IDENTIFIER))?,
            kind: members.required("kind", word)?,
            missing: members.nullable("missing", phrase(TEXT))?,
        })
    }
}

fn fingerprint(field: &Field<'_>) -> Read<String> {
    let text = field.text()?;
    if text.len() != 16 || !is_lower_case_hexadecimal(text) {
        return field.refused("Expected the fingerprint of an account");
    }
    Ok(text.to_owned())
}
