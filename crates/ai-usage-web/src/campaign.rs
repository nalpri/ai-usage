//! `campaign.labelOverrides`.

use ai_usage_config::error::ConfigError;
use ai_usage_config::sections::campaign_labels::CampaignLabel;
use ai_usage_contract::campaign as contract;
use ai_usage_contract::refusal::{Family, Refusal};
use ai_usage_contract::request::EmptyRequest;

use crate::operation::{Answer, Encoded, Failure};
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

fn answer_of(labels: Vec<CampaignLabel>) -> contract::CampaignLabelOverrides {
    let named = |saved: CampaignLabel| contract::CampaignLabelOverride {
        campaign_key: saved.campaign_key,
        label: saved.label,
    };
    contract::CampaignLabelOverrides {
        campaign_label_overrides: labels.into_iter().map(named).collect(),
    }
}

fn unavailable(error: ConfigError) -> Failure {
    let refusal = Refusal::of_operation::<contract::LabelOverrides>(
        Family::Unavailable,
        "Campaign labels are temporarily unavailable.",
        None,
    );
    Failure::new(refusal, error)
}
