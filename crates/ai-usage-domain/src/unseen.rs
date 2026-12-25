//! Why nobody could see what a look was for.

/// Why nothing is known of a pull request or of an issue.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Unseen {
    /// Nobody asks: the program to ask with is not there, or it is not one that is asked about.
    Disabled,
    /// The answer is not one of its own.
    Invalid,
    Network,
    /// It is not there, or this login may not see it.
    NotFound,
    Timeout,
    Unauthenticated,
}

impl Unseen {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Disabled => "disabled",
            Self::Invalid => "invalid",
            Self::Network => "network",
            Self::NotFound => "not-found",
            Self::Timeout => "timeout",
            Self::Unauthenticated => "unauthenticated",
        }
    }
}
