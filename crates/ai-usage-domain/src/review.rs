//! Closed words shared by review and delegation writes and their stored row decoders.

use crate::vocabulary::vocabulary;

vocabulary! {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "kebab-case")]
    AttemptState {
        Requested = "requested",
        Starting = "starting",
        Running = "running",
        Finished = "finished",
        Failed = "failed",
        Lost = "lost",
        Refused = "refused",
    }
}

vocabulary! {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "kebab-case")]
    JobState {
        Requested = "requested",
        Starting = "starting",
        Running = "running",
        Failed = "failed",
        Finished = "finished",
        Cancelled = "cancelled",
        Abstained = "abstained",
        Refused = "refused",
        Lost = "lost",
    }
}

vocabulary! {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "kebab-case")]
    JobRefusal {
        InvalidRequest = "invalid-request",
        ActionUnsupported = "action-unsupported",
        ScopeUnsupported = "scope-unsupported",
        ScopeUnavailable = "scope-unavailable",
        ScopeChanged = "scope-changed",
        CheckoutUnavailable = "checkout-unavailable",
        CheckoutNotAdmitted = "checkout-not-admitted",
        NoAdmissibleRoute = "no-admissible-route",
        RouteNotAdmissible = "route-not-admissible",
        QualificationUnknown = "qualification-unknown",
        QualificationExpired = "qualification-expired",
        QualificationMismatch = "qualification-mismatch",
        PolicyChanged = "policy-changed",
        IdentityChanged = "identity-changed",
        TargetReserved = "target-reserved",
        PoolBusy = "pool-busy",
        AttemptsExhausted = "attempts-exhausted",
        IdempotencyConflict = "idempotency-conflict",
        ExecutorUnavailable = "executor-unavailable",
        RecursiveDelegation = "recursive-delegation",
        EngineStopping = "engine-stopping",
    }
}

vocabulary! {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "kebab-case")]
    AttemptResultKind {
        Review = "review",
        Timeout = "timeout",
        Error = "error",
    }
}

vocabulary! {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "kebab-case")]
    JobResultKind {
        Review = "review",
        Unstructured = "unstructured",
        Error = "error",
        Timeout = "timeout",
        Cancelled = "cancelled",
    }
}

vocabulary! {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "kebab-case")]
    EvaluationAuthor {
        Operator = "operator",
        CallingModel = "calling-model",
        AutomatedCheck = "automated-check",
    }
}

vocabulary! {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "kebab-case")]
    VerificationVerdict {
        Confirmed = "confirmed",
        PartiallyConfirmed = "partially-confirmed",
        Refuted = "refuted",
        Inconclusive = "inconclusive",
    }
}

vocabulary! {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "kebab-case")]
    AcceptanceVerdict {
        Accepted = "accepted",
        Rejected = "rejected",
        TakenOver = "taken-over",
    }
}

vocabulary! {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "kebab-case")]
    QualificationPurpose {
        Delegation = "delegation",
        Simulation = "simulation",
    }
}

vocabulary! {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "kebab-case")]
    EvaluationKind {
        Acceptance = "acceptance",
        Verification = "verification",
    }
}

vocabulary! {
    /// What shows that a lost review or job holds nothing any more. A row can also have `recorded-before-reservations`,
    /// which only the upgrade of a store writes.
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "kebab-case")]
    ReleaseEvidence {
        ProcessAbsent = "process-absent",
        OutcomeRecordedLate = "outcome-recorded-late",
        OperatorDeclaredEnded = "operator-declared-ended",
    }
}
