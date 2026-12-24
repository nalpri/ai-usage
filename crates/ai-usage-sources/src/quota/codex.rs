//! The limits of a ChatGPT subscription, from the app server of Codex.

use ai_usage_domain::json_input::is_out_of_range;
use ai_usage_domain::quota::codex::{account_identity, observe};
use ai_usage_domain::quota::reading::Reading;
use serde_json::json;
use tokio_util::sync::CancellationToken;

use super::{QuotaError, QuotaErrorReason, QuotaHost, QuotaReading, account_scope};
use crate::codex_app_server::{CodexAppServer, CodexAppServerError};

pub(super) async fn read(
    host: &QuotaHost,
    reading: Reading,
    cancellation: &CancellationToken,
) -> Result<QuotaReading, QuotaError> {
    let mut server = CodexAppServer::start(&host.environment)?;
    let read = cancellation
        .run_until_cancelled(ask(&mut server, reading))
        .await
        .unwrap_or_else(|| Err(QuotaError::aborted()));
    server.stop().await;
    read
}

async fn ask(server: &mut CodexAppServer, reading: Reading) -> Result<QuotaReading, QuotaError> {
    server.initialize().await?;
    // Asking for a fresh token would sign the person's own client in again behind their back.
    let answer = server.request("account/read", json!({ "refreshToken": false })).await?;
    let account = answer
        .get("account")
        .filter(|account| (account.is_object() && !is_out_of_range(account)) || account.is_null())
        .ok_or(CodexAppServerError::Protocol)?;
    if account.get("type").is_none_or(|kind| kind != "chatgpt") {
        // Nobody is signed in, or a key is, which is billed by use and has no quota.
        return Err(no_identity());
    }
    let limits = server.request("account/rateLimits/read", json!({})).await?;
    let scope = account_identity(account, &limits)
        .map(|identity| account_scope(&identity))
        .ok_or_else(no_identity)?;
    if reading
        .account_scope
        .as_ref()
        .is_some_and(|requested| *requested != scope)
    {
        return Err(QuotaError::new(
            QuotaErrorReason::AuthRequired,
            "Codex quota account does not match the requested scope",
        ));
    }
    let reading = Reading {
        account_scope: Some(scope),
        ..reading
    };
    let observation = observe(reading, &limits).ok_or_else(|| {
        QuotaError::new(
            QuotaErrorReason::MalformedResult,
            "Codex app-server returned invalid quota limits",
        )
    })?;
    if observation.windows.is_empty() && observation.reset_credits.is_none() {
        return Err(QuotaError::new(
            QuotaErrorReason::EmptyLimits,
            "Codex app-server returned no quota windows",
        ));
    }
    Ok(QuotaReading {
        observation,
        client_version: None,
    })
}

fn no_identity() -> QuotaError {
    QuotaError::new(
        QuotaErrorReason::AuthRequired,
        "Codex ChatGPT account identity is unavailable",
    )
}

impl From<CodexAppServerError> for QuotaError {
    fn from(error: CodexAppServerError) -> Self {
        let reason = match error {
            CodexAppServerError::Unavailable => QuotaErrorReason::Unsupported,
            CodexAppServerError::TimedOut => QuotaErrorReason::Timeout,
            CodexAppServerError::Protocol | CodexAppServerError::Ended(_) => QuotaErrorReason::Protocol,
        };
        Self::new(
            reason,
            format!("Codex app-server account/quota observation failed: {error}"),
        )
    }
}
