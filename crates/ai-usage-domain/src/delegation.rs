//! The words of a delegation: a review that a caller hands over, with the routes that rules allow it.

use crate::vocabulary::vocabulary;

vocabulary! {
    /// What a review is asked for. It only decides which models are preferred.
    TaskCategory {
        GeneralReview = "general-review",
        Correctness = "correctness",
        Security = "security",
        Design = "design",
        Tests = "tests",
        Documentation = "documentation",
    }
}

vocabulary! {
    /// Why a caller takes none of the routes that it was offered.
    AbstentionReason {
        KeepWithCaller = "keep-with-caller",
        NoSuitableRoute = "no-suitable-route",
        InsufficientConfidence = "insufficient-confidence",
        TaskUnsuitable = "task-unsuitable",
    }
}

vocabulary! {
    /// Whose account a route runs under.
    RouteContext {
        Professional = "professional",
        Personal = "personal",
    }
}

vocabulary! {
    ModelProvider {
        Anthropic = "anthropic",
        OpenAi = "openai",
    }
}

vocabulary! {
    /// How sure the account of a route has to be.
    IdentityEvidence {
        /// Somebody wrote it down, and nothing says otherwise.
        Declared = "declared",
        /// The program was seen signed in to it.
        Observed = "observed",
    }
}

vocabulary! {
    RuleEffect {
        Forbid = "forbid",
        Restrict = "restrict",
        Require = "require",
    }
}

vocabulary! {
    /// How much is known of a checkout.
    FactProvenance {
        Declared = "declared",
        Observed = "observed",
        /// There may be more than what is told.
        Partial = "partial",
        Unknown = "unknown",
    }
}

vocabulary! {
    /// Why a route is not allowed.
    RouteBlocker {
        ContextUndeclared = "context-undeclared",
        ForbiddenByRule = "forbidden-by-rule",
        OutsideRestriction = "outside-restriction",
        IncompatibleRules = "incompatible-rules",
        Authorization = "authorization",
        Subscription = "subscription",
        Availability = "availability",
        Capability = "capability",
        Identity = "identity",
        IdentityChanged = "identity-changed",
        IdentityEvidence = "identity-evidence",
        Quota = "quota",
        Reserve = "reserve",
        QuotaBeforeAccountChange = "quota-before-account-change",
        PoolBusy = "pool-busy",
        AttemptsExhausted = "attempts-exhausted",
        UnsettledFact = "unsettled-fact",
        Other = "other",
    }
}
