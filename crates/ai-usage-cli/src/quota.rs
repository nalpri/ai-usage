//! `quota`: what is left of the subscriptions.

pub(crate) mod arguments;
pub(crate) mod refresh;
mod severity;
mod table;
mod trend;

use std::io::Write;

use ai_usage_domain::quota::instant::instant_text;
use ai_usage_domain::quota::status::ProviderStatus;
use ai_usage_reports::quota::current::{QuotaFeed, current_quotas};
use ai_usage_reports::quota::trend::{QuotaTrend, quota_trend};
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::{StoreError, StoreErrorReason, StoreSnapshot};

use crate::error::{CliError, OutputError};
use crate::output::{deliver, json, tell};
use crate::program::Program;
use crate::style::Colours;
use crate::warnings;
use arguments::{QuotaArguments, Range, View};

const MS_PER_DAY: i64 = 24 * 60 * 60 * 1000;

impl Program<'_> {
    pub(crate) async fn quota(
        &self,
        QuotaArguments { colours, view }: QuotaArguments,
        output: impl Write,
        errors: impl Write,
    ) -> Result<(), CliError> {
        let colours = Colours {
            are_shown: colours.unwrap_or(self.is_terminal),
        };
        match view {
            View::Trend(range) => {
                tell(output, &(self.trend(range, colours).await? + "\n"));
            }
            View::Current {
                is_json,
                is_stored: true,
            } => {
                let current = self.current_quotas().await;
                // Nothing was ever read here. That is no failure.
                let providers = when_missing(current, Vec::new())?;
                self.show(providers, is_json, colours, output)?;
            }
            View::Current {
                is_json,
                is_stored: false,
            } => {
                let sources = refresh::refresh(&self.engine(), self.cancelled).await?;
                let providers = self.current_quotas().await?;
                self.show(providers, is_json, colours, output)?;
                // The stored readings are still an answer, but nobody may take them for what the providers just said.
                tell(errors, &warnings::render(&warnings::of_sources(&sources), colours));
            }
        }
        Ok(())
    }

    async fn trend(&self, range: Range, colours: Colours) -> Result<String, CliError> {
        let to = self.clock.now().as_millisecond();
        let [from, to] = [to - range.days() * MS_PER_DAY, to].map(|at| instant_text(at).unwrap_or_default());
        let read = self.read_store(move |snapshot| quota_trend(snapshot, &from, &to)).await;
        let trend = when_missing(read, QuotaTrend::default())?;
        Ok(trend::render(&trend, range, &self.zone, &TextOrder::new()?, colours))
    }

    async fn current_quotas(&self) -> Result<Vec<ProviderStatus>, CliError> {
        let zone = self.zone.clone();
        self.read_store(move |snapshot: &StoreSnapshot| current_quotas(snapshot, &zone))
            .await
    }

    /// The age of a reading is judged now, after it was read.
    fn show(
        &self,
        providers: Vec<ProviderStatus>,
        is_json: bool,
        colours: Colours,
        output: impl Write,
    ) -> Result<(), OutputError> {
        let feed = QuotaFeed::at(self.clock.now(), providers);
        if is_json {
            deliver(output, &(json(&feed)? + "\n"))?;
        } else {
            tell(output, &(table::render(&feed, &self.zone, colours) + "\n"));
        }
        Ok(())
    }
}

fn when_missing<T>(read: Result<T, CliError>, nothing: T) -> Result<T, CliError> {
    match read {
        Err(CliError::Store(error)) if is_missing(&error) => Ok(nothing),
        read => read,
    }
}

fn is_missing(error: &StoreError) -> bool {
    error.reason() == StoreErrorReason::StoreMissing
}
