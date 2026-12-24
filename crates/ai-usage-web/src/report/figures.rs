//! The figures of a report as the API tells them. Each is checked: rows that are valid one by one can still add up to a
//! number that no answer has.

use ai_usage_contract::number::{Amount, Count};
use ai_usage_contract::operation::Operation;
use ai_usage_contract::read::FailedRead;
use ai_usage_contract::report as contract;
use ai_usage_contract::session as session_contract;
use ai_usage_domain::provenance::{ApiPrice, ApiPriceState};
use ai_usage_store::report_overview::sums::TimelineDimension;

use crate::operation::Failure;
use crate::output::tell_failure;
use crate::question::Question;

/// Why what was read makes no answer.
pub(super) enum Unanswerable {
    /// Numbers that the API does not allow, alone or together, which rows that are valid one by one can still add up to.
    OutOfBounds,
    /// A defect of this program.
    Undescribed(Failure),
}

impl From<Failure> for Unanswerable {
    fn from(failure: Failure) -> Self {
        Self::Undescribed(failure)
    }
}

pub(super) type Described<T> = Result<T, Unanswerable>;

/// An answer with the data, or one that says that the question failed.
pub(super) fn told<O: Operation, T>(
    described: Described<T>,
    question: &Question,
    read: impl FnOnce(T) -> O::Answer,
    failed: fn(FailedRead) -> O::Answer,
) -> Result<O::Answer, Failure> {
    match described {
        Ok(data) => Ok(read(data)),
        Err(Unanswerable::OutOfBounds) => {
            tell_failure(O::ID, "a sum of the report is out of its bounds");
            Ok(failed(question.query_failed()))
        }
        Err(Unanswerable::Undescribed(failure)) => Err(failure),
    }
}

pub(super) const fn dimension_of(dimension: contract::ReportDimension) -> TimelineDimension {
    match dimension {
        contract::ReportDimension::Campaign => TimelineDimension::Campaign,
        contract::ReportDimension::Harness => TimelineDimension::Harness,
        contract::ReportDimension::Machine => TimelineDimension::Machine,
        contract::ReportDimension::Model => TimelineDimension::Model,
        contract::ReportDimension::Origin => TimelineDimension::Origin,
        contract::ReportDimension::Provider => TimelineDimension::Provider,
        contract::ReportDimension::Project => TimelineDimension::Project,
    }
}

pub(super) fn amount(value: f64) -> Described<Amount> {
    Amount::new(value).ok_or(Unanswerable::OutOfBounds)
}

pub(super) fn count(value: u64) -> Described<Count> {
    Count::new(value).ok_or(Unanswerable::OutOfBounds)
}

/// A count of some of these Sessions. The two are counted apart, and those of a damaged store do not fit together.
pub(super) fn part_of(some: u64, all: u64) -> Described<Count> {
    if some > all {
        return Err(Unanswerable::OutOfBounds);
    }
    count(some)
}

pub(super) fn some_of(some: Option<u64>, all: u64) -> Described<Option<Count>> {
    some.map(|some| part_of(some, all)).transpose()
}

/// A count of tokens, which is summed as a double.
pub(super) fn tokens(value: f64) -> Described<Count> {
    if !(value.is_finite() && value >= 0.0 && value.fract() == 0.0) {
        return Err(Unanswerable::OutOfBounds);
    }
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "a whole number, and a count refuses one that is too great"
    )]
    count(value as u64)
}

pub(super) fn price(price: ApiPrice) -> Described<session_contract::PriceMeasurement> {
    Ok(session_contract::PriceMeasurement {
        known_cost: amount(price.known_cost)?,
        state: match price.state {
            ApiPriceState::Measured => session_contract::PriceState::Measured,
            ApiPriceState::PartiallyMeasured => session_contract::PriceState::PartiallyMeasured,
            ApiPriceState::Zero => session_contract::PriceState::Zero,
        },
        unpriced_fresh_tokens: count(price.unpriced_fresh_tokens)?,
    })
}

pub(super) fn all<T, Told>(
    values: impl IntoIterator<Item = T>,
    told: impl Fn(T) -> Described<Told>,
) -> Described<Vec<Told>> {
    values.into_iter().map(told).collect()
}
