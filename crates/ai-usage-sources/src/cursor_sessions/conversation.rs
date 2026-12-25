//! From what Cursor keeps of a conversation to the row of its Session.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::text::{cut, last_name};
use ai_usage_domain::usage_row::{
    Cost, OriginProvenance, RowSource, TitleSource, TokenCounts, UsageRow, UsageRowInput,
};
use serde::{Deserialize, Serialize};

/// What a conversation without a name and without a question is called: the start of its id.
const SHORT_ID_UNITS: usize = 8;

#[derive(Debug, Default, Deserialize, Serialize)]
pub(super) struct Conversation {
    pub(super) id: String,
    /// `None` when only its answers are left.
    pub(super) record: Option<Record>,
    /// `None` when no answer says its tokens, as in all that Cursor wrote since February 2026.
    pub(super) work: Option<Work>,
    pub(super) questions: u64,
    /// The first one that says something, with single spaces.
    pub(super) first_question: Option<String>,
    /// Which one of the folders that were read was open in the window.
    pub(super) folder: Option<usize>,
}

/// What Cursor says of a conversation as a whole.
#[derive(Debug, Deserialize, Serialize)]
pub(super) struct Record {
    pub(super) name: String,
    pub(super) start: Option<Instant>,
    /// The one that was chosen when it was last saved, which need not have answered.
    pub(super) chosen_model: Option<String>,
    pub(super) bill: Option<Bill>,
    pub(super) lines_added: u64,
    pub(super) lines_deleted: u64,
}

/// What Cursor charged for a conversation. It does not say which part of it the plan included.
#[derive(Debug, Deserialize, Serialize)]
pub(super) struct Bill {
    pub(super) model: String,
    /// All of them, when there is another one. The one with the most requests comes first.
    pub(super) models: Option<Vec<String>>,
    /// `None` for more than a number can hold.
    pub(super) dollars: Option<f64>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize)]
pub(super) struct Work {
    pub(super) tokens: TokenCounts,
    pub(super) calls: u64,
}

impl Conversation {
    /// `None` when Cursor did not write it down.
    pub(super) fn start(&self) -> Option<Instant> {
        self.record.as_ref()?.start
    }

    pub(super) fn tokens(&self) -> TokenCounts {
        self.work.unwrap_or_default().tokens
    }

    /// The row, with the prices of this moment when the conversation has no date.
    pub(super) fn row(self, folders: &[String], read_at: Instant) -> UsageRow {
        let Self {
            id,
            record,
            work,
            questions,
            first_question,
            folder,
        } = self;
        let folder = folder.and_then(|index| folders.get(index));
        let lines = record.as_ref().map(|record| (record.lines_added, record.lines_deleted));
        let date = record.as_ref().and_then(|record| record.start);
        let (title, chosen_model, bill) = record.map_or_else(Default::default, |record| {
            (record.name, record.chosen_model, record.bill)
        });
        let (name, title_source) = match first_question {
            _ if !title.is_empty() => (title, TitleSource::Ai),
            Some(question) => (question, TitleSource::FirstPrompt),
            None => (format!("cursor {}", cut(&id, SHORT_ID_UNITS)), TitleSource::Id),
        };
        let cost_quota = bill.as_ref().map(|bill| bill.dollars);
        let (model, models) = match bill {
            Some(bill) => (bill.model, bill.models),
            None => (chosen_model.unwrap_or_else(|| "cursor".to_owned()), None),
        };
        let input = UsageRowInput {
            harness: "Cursor".to_owned(),
            provider: "Cursor sub".to_owned(),
            name,
            title_source: Some(title_source),
            // How somebody worked with it does not say who began it.
            origin_provenance: Some(OriginProvenance::OriginUnsupported),
            project: folder.map(|folder| last_name(folder)).unwrap_or_default().to_owned(),
            date,
            model,
            models,
            tokens: work.unwrap_or_default().tokens,
            cost: Cost::Charged(work.map(|_| 0.0)),
            cost_quota,
            calls: work.unwrap_or_default().calls,
            turns: questions,
            lines_added: lines.map(|(added, _)| added),
            lines_deleted: lines.map(|(_, deleted)| deleted),
            partial: work.map(|_| true),
            usage_unavailable: work.is_none().then_some(true),
            source: RowSource {
                harness_key: "cursor".to_owned(),
                source_session_id: Some(id),
                source_path: folder.map(|folder| Some(folder.clone())),
                ..RowSource::default()
            },
            ..UsageRowInput::default()
        };
        input.normalize(read_at)
    }
}
