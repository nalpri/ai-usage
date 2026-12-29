//! `campaign.labelOverrides` and `campaign.setLabelOverride`.

use ai_usage_config::error::ConfigError;
use ai_usage_config::sections::campaign_labels::CampaignLabel;
use ai_usage_contract::campaign as contract;
use ai_usage_contract::refusal::{Family, Refusal};
use ai_usage_contract::request::EmptyRequest;
use serde_json::json;

use crate::operation::{Answer, Encoded, Failure};
use crate::project_group::complete;
use crate::services::Services;

impl Answer<contract::LabelOverrides> for Services {
    async fn answer(&self, _request: EmptyRequest) -> Result<Encoded<contract::LabelOverrides>, Failure> {
        let files = self.configuration.clone();
        // The engine may have written the file since the last request, so it is read for each.
        let read = tokio::task::spawn_blocking(move || {
            let config = files.read_home().map_err(unavailable)?;
            Encoded::of(&answer_of(config.campaign_labels))
        });
        read.await.map_err(|error| Failure::new(Refusal::not_run(), error))?
    }
}

impl Answer<contract::SetLabelOverride> for Services {
    /// The engine writes the names, so the answer is what the file says after the command and never what was sent.
    async fn answer(
        &self,
        request: contract::CampaignLabelRequest,
    ) -> Result<Encoded<contract::SetLabelOverride>, Failure> {
        let command = json!({
            "command": "set-campaign-label-override",
            "campaignKey": request.campaign_key,
            "label": request.label,
        });
        complete(&self.engine, &command)
            .await
            .map_err(|error| Failure::new(not_saved(), error))?;
        let files = self.configuration.clone();
        let read = tokio::task::spawn_blocking(move || {
            let config = files.read_home().map_err(|_| not_saved())?;
            Encoded::of(&answer_of(config.campaign_labels))
        });
        read.await.map_err(|error| Failure::new(not_saved(), error))?
    }
}

fn answer_of(labels: Vec<CampaignLabel>) -> contract::CampaignLabelOverrides {
    let named = |saved: CampaignLabel| contract::CampaignLabelOverride {
        campaign_key: saved.campaign_key,
        label: saved.label,
    };
    contract::CampaignLabelOverrides {
        campaign_label_overrides: labels.into_iter().map(named).collect(),
    }
}

fn unavailable(_: ConfigError) -> Failure {
    Refusal::of_operation::<contract::LabelOverrides>(
        Family::Unavailable,
        "Campaign labels are temporarily unavailable.",
        None,
    )
    .into()
}

fn not_saved() -> Refusal {
    Refusal::of_operation::<contract::SetLabelOverride>(
        Family::Conflict,
        "The campaign label could not be saved.",
        None,
    )
}
