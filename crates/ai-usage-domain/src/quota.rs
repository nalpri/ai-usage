//! Subscription quotas: what a provider said of an account's windows, normalized to one shape.
//!
//! [`codex`], [`claude`] and [`opencode`] turn the answer of a provider client into a
//! [`QuotaObservation`](observation::QuotaObservation). Their input is untrusted: a member that is missing, renamed or of
//! another type is absent from the observation, never zero. [`status`] is how a stored observation is shown, and
//! [`history`] what the quota history answers.
//!
//! The types serialize as the TypeScript application writes them: same names, same order, absent members left out.

pub mod claude;
pub mod codex;
pub mod codex_rollout;
pub mod history;
pub mod instant;
pub mod observation;
pub mod opencode;
pub(crate) mod payload;
pub mod reading;
pub mod status;
pub mod window;

/// Declares a closed vocabulary that the store, the protocols and the providers' observations spell alike.
macro_rules! vocabulary {
    ($(#[$documentation:meta])* $name:ident { $($variant:ident = $text:literal),+ $(,)? }) => {
        $(#[$documentation])*
        #[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
        pub enum $name {
            $($variant),+
        }

        impl $name {
            pub const fn as_str(self) -> &'static str {
                match self {
                    $(Self::$variant => $text),+
                }
            }

            pub fn parse(text: &str) -> Option<Self> {
                match text {
                    $($text => Some(Self::$variant),)+
                    _ => None,
                }
            }
        }

        impl serde::Serialize for $name {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.serialize_str(self.as_str())
            }
        }
    };
}
use vocabulary;

/// Writes a number as JavaScript does when it is whole: `20`, not `20.0`.
#[expect(clippy::ref_option, reason = "serde passes the field by reference")]
fn serialize_number<S: serde::Serializer>(value: &Option<f64>, serializer: S) -> Result<S::Ok, S::Error> {
    const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;
    match *value {
        None => serializer.serialize_none(),
        #[expect(clippy::cast_possible_truncation, reason = "a whole number within 2^53")]
        Some(number) if number.fract() == 0.0 && number.abs() <= MAX_SAFE_INTEGER => {
            serializer.serialize_i64(number as i64)
        }
        Some(number) => serializer.serialize_f64(number),
    }
}
