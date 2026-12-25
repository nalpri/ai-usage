//! `quota`: what is left of the subscriptions.

pub(crate) mod arguments;
mod events;
pub(crate) mod refresh;
mod severity;
mod table;
mod trend;

use ai_usage_domain::quota::instant::instant_text;
use ai_usage_domain::quota::status::ProviderStatus;
use ai_usage_reports::quota::current::{QuotaFeed, current_quotas};
use ai_usage_reports::quota::trend::{QuotaTrend, quota_trend};
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::{StoreError, StoreErrorReason, StoreSnapshot};

use crate::error::{CliError, OutputError};
use crate::output::{Output, json};
use crate::program::Program;
use crate::style::Colours;
use crate::warnings;
use arguments::{QuotaArguments, Range, View};
use events::Shown;

const MS_PER_DAY: i64 = 24 * 60 * 60 * 1000;

impl Program<'_> {
    pub(crate) async fn quota(
        &self,
        QuotaArguments { colours, view }: QuotaArguments,
        output: &Output,
        errors: &Output,
    ) -> Result<(), CliError> {
        let colours = Colours {
            are_shown: colours.unwrap_or(self.is_terminal),
        };
        let event = events::begin(&self.log);
        let shown = self.show_view(view, colours, output, errors).await;
        let (shown, delivered) = match shown {
            Ok((shown, delivered)) => (Ok(shown), delivered),
            Err(error) => (Err(error), Ok(())),
        };
        events::end(event, view, shown.as_ref());
        shown?;
        Ok(delivered?)
    }

    /// Gives what there was to show, and whether it reached whoever has to have all of it.
    async fn show_view(
        &self,
        view: View,
        colours: Colours,
        output: &Output,
        errors: &Output,
    ) -> Result<(Shown, Result<(), OutputError>), CliError> {
        Ok(match view {
            View::Trend(range) => {
                let trend = self.trend(range).await?;
                let text = trend::render(&trend, range, &self.zone, &TextOrder::new()?, colours);
                output.tell(text + "\n").await;
                let shown = Shown::Trend {
                    points: trend.points.len(),
                    is_partial: trend.is_partial,
                };
                (shown, Ok(()))
            }
            View::Current {
                is_json,
                is_stored: true,
            } => {
                let current = self.current_quotas().await;
                // Nothing was ever read here. That is no failure.
                let providers = when_missing(current, Vec::new())?;
                let readings = providers.len();
                let delivered = self.show(providers, is_json, colours, output).await;
                (Shown::Stored { readings }, delivered)
            }
            View::Current {
                is_json,
                is_stored: false,
            } => {
                let sources = refresh::refresh(&self.engine(), self.cancelled).await?;
                let providers = self.current_quotas().await?;
                let readings = providers.len();
                let mut delivered = self.show(providers, is_json, colours, output).await;
                if delivered.is_ok() {
                    // The stored readings are still an answer, but nobody may take them for what the providers just said.
                    // When this cannot be written, the exit code has to say it.
                    let warnings = warnings::render(warnings::of_sources(&sources), colours);
                    delivered = errors.deliver(warnings).await.map_err(OutputError::from);
                }
                (Shown::Refreshed { readings, sources }, delivered)
            }
        })
    }

    async fn trend(&self, range: Range) -> Result<QuotaTrend, CliError> {
        let to = self.clock.now().as_millisecond();
        let [from, to] = [to - range.days() * MS_PER_DAY, to].map(|at| instant_text(at).unwrap_or_default());
        let read = self.read_store(move |snapshot| quota_trend(snapshot, &from, &to)).await;
        when_missing(read, QuotaTrend::default())
    }

    async fn current_quotas(&self) -> Result<Vec<ProviderStatus>, CliError> {
        let zone = self.zone.clone();
        self.read_store(move |snapshot: &StoreSnapshot| current_quotas(snapshot, &zone))
            .await
    }

    /// The age of a reading is judged now, after it was read.
    async fn show(
        &self,
        providers: Vec<ProviderStatus>,
        is_json: bool,
        colours: Colours,
        output: &Output,
    ) -> Result<(), OutputError> {
        let feed = QuotaFeed::at(self.clock.now(), providers);
        if is_json {
            output.deliver(json(&feed)? + "\n").await?;
        } else {
            output.tell(table::render(&feed, &self.zone, colours) + "\n").await;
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
