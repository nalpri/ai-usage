//! `runtime.reportPerfEnabled`.

use ai_usage_contract::request::EmptyRequest;
use ai_usage_contract::runtime as contract;

use crate::operation::{Answer, Encoded, Failure};
use crate::services::Services;

impl Answer<contract::ReportPerfEnabled> for Services {
    async fn answer(&self, _request: EmptyRequest) -> Result<Encoded<contract::ReportPerfEnabled>, Failure> {
        Encoded::of(&contract::IsMeasured(self.is_measured()))
    }
}
