//! `campaign.labelOverrides`.

use ai_usage_contract::campaign as contract;
use ai_usage_contract::refusal::{Family, Refusal};
use ai_usage_contract::request::EmptyRequest;

use crate::operation::{Answer, Failure};
use crate::services::Services;

impl Answer<contract::LabelOverrides> for Services {
    async fn answer(&self, _request: EmptyRequest) -> Result<contract::CampaignLabelOverrides, Failure> {
        let files = self.configuration.clone();
        // The engine may have written the file since the last request, so it is read for each.
        let config = tokio::task::spawn_blocking(move || files.read_home())
            .await
            .map_err(|error| Failure::new(Refusal::not_run(), error))?
            .map_err(|error| {
                Failure::new(
                    Refusal::of_operation::<contract::LabelOverrides>(
                        Family::Unavailable,
                        "Campaign labels are temporarily unavailable.",
                        None,
                    ),
                    error,
                )
            })?;
        Ok(contract::CampaignLabelOverrides {
            campaign_label_overrides: config
                .campaign_labels
                .into_iter()
                .map(|saved| contract::CampaignLabelOverride {
                    campaign_key: saved.campaign_key,
                    label: saved.label,
                })
                .collect(),
        })
    }
}
