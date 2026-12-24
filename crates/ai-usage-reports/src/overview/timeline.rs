//! What was used over time, by the values of one dimension. The Rust counterpart of `focused-report-timeline.ts`.
//!
//! Costs are added in the order of the Sessions, once for each sum that is shown: two sums of the same costs in another
//! order differ in their last digits.

use std::cmp::Ordering;
use std::collections::btree_map::Entry;
use std::collections::{BTreeMap, HashMap};

use ai_usage_domain::instant::Instant;
use ai_usage_domain::provenance::ApiPrice;
use ai_usage_domain::text::utf16_order;
use ai_usage_domain::usage_row::OriginProvenance;
use ai_usage_store::StoreFailure;
use jiff::civil::Date;

use super::executive::unused_key;
use super::{Granularity, nothing, together};
use crate::calendar::{Calendar, date_numbered, key_of};

const MAX_SERIES: usize = 12;
/// How many of the values that the last series stands for are named with their sums.
const MAX_SUMMARIES: usize = 10;

/// The Sessions of one moment that have the same value.
#[derive(Clone, Copy, Debug)]
pub(super) struct Aggregate<'a> {
    /// Milliseconds since 1970.
    pub(super) time: i64,
    pub(super) value: AggregateValue<'a>,
    pub(super) sums: TimelineEntry,
}

#[derive(Clone, Copy, Debug)]
pub(super) enum AggregateValue<'a> {
    Of {
        key: &'a str,
        label: &'a str,
        /// Whether its Sessions name it in several ways already.
        has_label_conflict: bool,
    },
    /// There is none, and this is why, if anything says so.
    Missing(Option<OriginProvenance>),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Timeline {
    /// Without a gap from the first to the last.
    pub buckets: Vec<TimelineBucket>,
    /// The sums of all.
    pub all: TimelineEntry,
    /// The greatest sums of a bucket.
    pub max_sessions: u64,
    pub max_tokens: f64,
    pub max_cost: f64,
    /// `None` unless the period is made of whole days.
    pub range_totals: Option<TimelineRangeTotals>,
    /// From the greatest cost to the smallest.
    pub series: Vec<TimelineSeries>,
    pub unclassified: Option<TimelineGap>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TimelineEntry {
    /// Its known cost is the cost.
    pub price: ApiPrice,
    pub sessions: u64,
    pub tokens: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct TimelineBucket {
    pub start: Instant,
    pub sums: Sums,
}

/// The days of the period, as `YYYY-MM-DD`.
#[derive(Clone, Debug, PartialEq)]
pub struct TimelineRangeTotals {
    pub first_day: String,
    pub last_day: String,
    pub sums: Sums,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Sums {
    /// By the positions of their series.
    pub entries: BTreeMap<usize, TimelineEntry>,
    /// Of the Sessions without a value too.
    pub all: TimelineEntry,
    pub unclassified: Option<TimelineGap>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct TimelineSeries {
    pub key: String,
    pub label: String,
    pub has_label_conflict: bool,
    pub sums: TimelineEntry,
    /// The values that it stands for, when it is the last one of too many.
    pub members: Option<SeriesMembers>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct SeriesMembers {
    pub keys: Vec<String>,
    /// Of the first ones: how each is called, its Sessions and its cost.
    pub summaries: Vec<(String, u64, f64)>,
}

/// The Sessions without a value.
#[derive(Clone, Debug, PartialEq)]
pub struct TimelineGap {
    /// How many Sessions have none for each reason.
    pub causes: Vec<(OriginProvenance, u64)>,
    pub sums: TimelineEntry,
}

impl TimelineEntry {
    fn empty() -> Result<Self, StoreFailure> {
        Ok(Self {
            price: nothing()?,
            sessions: 0,
            tokens: 0.0,
        })
    }

    fn add(&mut self, other: &Self) -> Result<(), StoreFailure> {
        self.price = together([self.price, other.price])?;
        self.sessions += other.sessions;
        self.tokens += other.tokens;
        Ok(())
    }

    fn is_empty(&self) -> bool {
        self.sessions == 0 && self.tokens == 0.0 && self.price.known_cost == 0.0
    }
}

impl TimelineGap {
    fn add(gap: &mut Option<Self>, cause: Option<OriginProvenance>, sums: &TimelineEntry) -> Result<(), StoreFailure> {
        let mut added = match gap.take() {
            Some(gap) => gap,
            None => Self {
                causes: Vec::new(),
                sums: TimelineEntry::empty()?,
            },
        };
        if let Some(cause) = cause {
            match added.causes.iter_mut().find(|(known, _)| *known == cause) {
                Some((_, sessions)) => *sessions += sums.sessions,
                None => added.causes.push((cause, sums.sessions)),
            }
        }
        added.sums.add(sums)?;
        *gap = Some(added);
        Ok(())
    }
}

impl Sums {
    fn empty() -> Result<Self, StoreFailure> {
        Ok(Self {
            entries: BTreeMap::new(),
            all: TimelineEntry::empty()?,
            unclassified: None,
        })
    }

    /// `value` is the position of the value, or why there is none.
    fn add(
        &mut self,
        value: Result<usize, Option<OriginProvenance>>,
        sums: &TimelineEntry,
    ) -> Result<(), StoreFailure> {
        self.all.add(sums)?;
        match value {
            Err(cause) => TimelineGap::add(&mut self.unclassified, cause, sums),
            Ok(value) => match self.entries.entry(value) {
                Entry::Occupied(entry) => entry.into_mut().add(sums),
                Entry::Vacant(place) => place.insert(TimelineEntry::empty()?).add(sums),
            },
        }
    }

    /// Goes from the positions of the values to those of their series. `rank_of` has the place of each value.
    fn rank(&mut self, rank_of: &[usize]) -> Result<(), StoreFailure> {
        self.entries = std::mem::take(&mut self.entries)
            .into_iter()
            .filter_map(|(value, entry)| Some((*rank_of.get(value)?, entry)))
            .collect();
        if rank_of.len() <= MAX_SERIES {
            return Ok(());
        }
        let mut others = TimelineEntry::empty()?;
        for entry in self.entries.split_off(&(MAX_SERIES - 1)).values() {
            others.add(entry)?;
        }
        if !others.is_empty() {
            self.entries.insert(MAX_SERIES - 1, others);
        }
        Ok(())
    }
}

/// A value of the dimension with the sums of all its Sessions.
struct Known<'a> {
    key: &'a str,
    label: &'a str,
    has_label_conflict: bool,
    sums: TimelineEntry,
}

/// The values that were met, in the order in which they come.
#[derive(Default)]
struct Values<'a> {
    known: Vec<Known<'a>>,
    position_of: HashMap<&'a str, usize>,
}

impl<'a> Values<'a> {
    /// The position of a value, or why there is none.
    fn position(&mut self, value: AggregateValue<'a>) -> Result<Result<usize, Option<OriginProvenance>>, StoreFailure> {
        let (key, label, has_label_conflict) = match value {
            AggregateValue::Missing(cause) => return Ok(Err(cause)),
            AggregateValue::Of {
                key,
                label,
                has_label_conflict,
            } => (key, label, has_label_conflict),
        };
        if let Some(position) = self.position_of.get(key) {
            if let Some(known) = self.known.get_mut(*position) {
                known.has_label_conflict |= has_label_conflict || known.label != label;
                if utf16_order(label, known.label) == Ordering::Less {
                    known.label = label;
                }
            }
            return Ok(Ok(*position));
        }
        if is_member_of_every_object(key) {
            return Err(StoreFailure::corrupt(format!(
                "The timeline cannot hold a value that is called {key}"
            )));
        }
        self.known.push(Known {
            key,
            label,
            has_label_conflict,
            sums: TimelineEntry::empty()?,
        });
        self.position_of.insert(key, self.known.len() - 1);
        Ok(Ok(self.known.len() - 1))
    }
}

/// The TypeScript application keeps the values of a timeline as the members of an object, and finds what every object has
/// where it looks for these. It gives no answer then.
fn is_member_of_every_object(key: &str) -> bool {
    const NAMES: [&str; 12] = [
        "__defineGetter__",
        "__defineSetter__",
        "__lookupGetter__",
        "__lookupSetter__",
        "__proto__",
        "constructor",
        "hasOwnProperty",
        "isPrototypeOf",
        "propertyIsEnumerable",
        "toLocaleString",
        "toString",
        "valueOf",
    ];
    NAMES.contains(&key)
}

/// `None` without a Session that has a date. `from` and `to` are the first and the last moment of the period.
/// It fails when it would have more than `max_buckets` parts.
pub(super) fn timeline<'a>(
    calendar: &Calendar,
    aggregates: impl Iterator<Item = Aggregate<'a>> + Clone,
    granularity: Granularity,
    [from, to]: [Option<Instant>; 2],
    max_buckets: usize,
) -> Result<Option<Timeline>, StoreFailure> {
    let times = || aggregates.clone().map(|aggregate| aggregate.time);
    let (Some(first), Some(last)) = (times().min(), times().max()) else {
        return Ok(None);
    };
    let range = period_of(calendar, [from, to], [first, last])?;

    let mut buckets = Vec::new();
    let mut bucket_of = HashMap::new();
    let last_bucket = calendar.bucket_of(last, granularity)?;
    let mut next = Some(calendar.bucket_of(first, granularity)?);
    while let Some(bucket) = next {
        if buckets.len() == max_buckets {
            return Err(StoreFailure::corrupt(format!(
                "The timeline has more than {max_buckets} parts"
            )));
        }
        bucket_of.insert(bucket.date(), buckets.len());
        buckets.push(TimelineBucket {
            start: bucket.instant()?,
            sums: Sums::empty()?,
        });
        // None is after the last one, whose calendar may end with it.
        next = if bucket.start() < last_bucket.start() {
            Some(calendar.next_bucket(bucket, granularity)?)
        } else {
            None
        };
    }

    let mut values = Values::default();
    let mut unclassified = None;
    let mut in_range = Sums::empty()?;
    for aggregate in aggregates {
        let value = values.position(aggregate.value)?;
        if let Some([first, last]) = range
            && (first..=last).contains(&calendar.date_of(aggregate.time)?)
        {
            in_range.add(value, &aggregate.sums)?;
        }
        let bucket = calendar.bucket_of(aggregate.time, granularity)?;
        let Some(bucket) = bucket_of.get(&bucket.date()).and_then(|index| buckets.get_mut(*index)) else {
            continue;
        };
        bucket.sums.add(value, &aggregate.sums)?;
        match value {
            Err(cause) => TimelineGap::add(&mut unclassified, cause, &aggregate.sums)?,
            Ok(position) => {
                if let Some(known) = values.known.get_mut(position) {
                    known.sums.add(&aggregate.sums)?;
                }
            }
        }
    }

    let Values { known, .. } = values;
    let ranked = ranked(&known);
    let mut rank_of = vec![0; known.len()];
    for (rank, position) in ranked.iter().enumerate() {
        if let Some(place) = rank_of.get_mut(*position) {
            *place = rank;
        }
    }
    for bucket in &mut buckets {
        bucket.sums.rank(&rank_of)?;
    }
    in_range.rank(&rank_of)?;
    let ranked: Vec<&Known<'_>> = ranked.iter().filter_map(|position| known.get(*position)).collect();
    let bucket_sums = || buckets.iter().map(|bucket| &bucket.sums.all);
    Ok(Some(Timeline {
        all: all_of(&ranked, unclassified.as_ref())?,
        max_sessions: bucket_sums().map(|sums| sums.sessions).max().unwrap_or_default(),
        max_tokens: bucket_sums().fold(0.0, |max, sums| max.max(sums.tokens)),
        max_cost: bucket_sums().fold(0.0, |max, sums| max.max(sums.price.known_cost)),
        range_totals: range.map(|[first, last]| TimelineRangeTotals {
            first_day: key_of(first),
            last_day: key_of(last),
            sums: in_range,
        }),
        series: series_of(&ranked)?,
        buckets,
        unclassified,
    }))
}

/// The first and the last day of the period, when it is made of whole days: the sums of days would not be those of the
/// period otherwise. A side without a bound ends with the Sessions, and never before the other one.
fn period_of(
    calendar: &Calendar,
    [from, to]: [Option<Instant>; 2],
    [first, last]: [i64; 2],
) -> Result<Option<[Date; 2]>, StoreFailure> {
    let from = from.map(|from| calendar.number_beginning_at(from.ms()));
    let to = to.map(|to| calendar.number_ending_at(to.ms()));
    let [first, last] = match (from, to) {
        (None, None) | (Some(None), _) | (_, Some(None)) => return Ok(None),
        (Some(Some(from)), Some(Some(to))) => [date_numbered(from)?, date_numbered(to)?],
        (Some(Some(from)), None) => {
            let from = date_numbered(from)?;
            [from, calendar.date_of(last)?.max(from)]
        }
        (None, Some(Some(to))) => {
            let to = date_numbered(to)?;
            [calendar.date_of(first)?.min(to), to]
        }
    };
    if first > last || first.year() < 1000 {
        return Err(StoreFailure::corrupt("The timeline has no days in order"));
    }
    Ok(Some([first, last]))
}

/// The positions of the values from the greatest cost to the smallest.
fn ranked(known: &[Known<'_>]) -> Vec<usize> {
    let mut ranked: Vec<(usize, &Known<'_>)> = known.iter().enumerate().collect();
    ranked.sort_by(|(_, left), (_, right)| {
        let costs = right.sums.price.known_cost.total_cmp(&left.sums.price.known_cost);
        costs
            .then(right.sums.sessions.cmp(&left.sums.sessions))
            .then_with(|| utf16_order(left.key, right.key))
    });
    ranked.into_iter().map(|(position, _)| position).collect()
}

/// The cost starts from the Sessions without a value and its price ends with them, as in the TypeScript application. It
/// gives no answer when the two are not the same to the last digit.
fn all_of(ranked: &[&Known<'_>], unclassified: Option<&TimelineGap>) -> Result<TimelineEntry, StoreFailure> {
    let gap = match unclassified {
        Some(gap) => gap.sums,
        None => TimelineEntry::empty()?,
    };
    let sums = ranked.iter().map(|value| &value.sums);
    let all = TimelineEntry {
        price: together(sums.clone().map(|sums| sums.price).chain([gap.price]))?,
        sessions: sums.clone().fold(gap.sessions, |all, sums| all + sums.sessions),
        tokens: sums.clone().fold(gap.tokens, |all, sums| all + sums.tokens),
    };
    #[expect(clippy::float_cmp, reason = "the reference compares them so")]
    let is_same = sums.fold(gap.price.known_cost, |all, sums| all + sums.price.known_cost) == all.price.known_cost;
    if is_same {
        return Ok(all);
    }
    Err(StoreFailure::corrupt(
        "The cost of the timeline is not the known cost of its price",
    ))
}

fn series_of(ranked: &[&Known<'_>]) -> Result<Vec<TimelineSeries>, StoreFailure> {
    let alone = |value: &&Known<'_>| TimelineSeries {
        key: value.key.to_owned(),
        label: value.label.to_owned(),
        has_label_conflict: value.has_label_conflict,
        sums: value.sums,
        members: None,
    };
    if ranked.len() <= MAX_SERIES {
        return Ok(ranked.iter().map(alone).collect());
    }
    let (retained, others) = ranked.split_at(MAX_SERIES - 1);
    let mut sums = TimelineEntry::empty()?;
    for value in others {
        sums.add(&value.sums)?;
    }
    let named = others.iter().take(MAX_SUMMARIES);
    let mut series: Vec<TimelineSeries> = retained.iter().map(alone).collect();
    series.push(TimelineSeries {
        key: unused_key(ranked.iter().map(|value| value.key)),
        label: "Other".to_owned(),
        has_label_conflict: false,
        sums,
        members: Some(SeriesMembers {
            keys: others.iter().map(|value| value.key.to_owned()).collect(),
            summaries: named
                .map(|value| (value.label.to_owned(), value.sums.sessions, value.sums.price.known_cost))
                .collect(),
        }),
    });
    Ok(series)
}

#[cfg(test)]
mod tests {
    use jiff::tz::TimeZone;

    use super::*;

    const DAY_MS: i64 = 86_400_000;

    fn sums(cost: f64) -> TimelineEntry {
        TimelineEntry {
            price: ApiPrice::new(true, 0, cost).unwrap(),
            sessions: 1,
            tokens: 1.0,
        }
    }

    fn of<'a>(day: i64, key: &'a str, label: &'a str, cost: f64) -> Aggregate<'a> {
        Aggregate {
            time: day * DAY_MS,
            value: AggregateValue::Of {
                key,
                label,
                has_label_conflict: false,
            },
            sums: sums(cost),
        }
    }

    fn missing(cost: f64) -> Aggregate<'static> {
        Aggregate {
            time: 0,
            value: AggregateValue::Missing(None),
            sums: sums(cost),
        }
    }

    fn read(aggregates: &[Aggregate<'_>], bounds: [Option<&str>; 2]) -> Result<Option<Timeline>, StoreFailure> {
        let bounds = bounds.map(|bound| bound.map(|bound| Instant::parse(bound).unwrap()));
        let calendar = Calendar::new(TimeZone::UTC);
        timeline(&calendar, aggregates.iter().copied(), Granularity::Day, bounds, 1000)
    }

    #[test]
    fn the_smallest_label_names_a_value() {
        let days = [of(0, "a", "b", 1.0), of(2, "a", "A", 1.0)];
        let timeline = read(&days, [None, None]).unwrap().unwrap();
        assert_eq!(timeline.buckets.len(), 3);
        let series = &timeline.series[0];
        assert_eq!((series.label.as_str(), series.has_label_conflict), ("A", true));
        assert!(timeline.range_totals.is_none());
    }

    #[test]
    fn the_last_series_stands_for_all_that_come_after_it() {
        let keys: Vec<String> = (0..13).map(|index| format!("key-{index:02}")).collect();
        let mut days: Vec<_> = keys.iter().map(|key| of(0, key, key, 1.0)).collect();
        days.push(of(1, "__ai_usage_other__", "taken", 5.0));
        let timeline = read(&days, [None, None]).unwrap().unwrap();
        assert_eq!(timeline.series.len(), MAX_SERIES);
        assert_eq!(timeline.series[0].label, "taken");
        let last = timeline.series.last().unwrap();
        assert_eq!(last.key, "___ai_usage_other__");
        assert_eq!(last.members.as_ref().unwrap().keys, ["key-10", "key-11", "key-12"]);
        assert_eq!(timeline.buckets[0].sums.entries.get(&11), Some(&last.sums));
        // The second day has nothing of the ones past the first.
        assert_eq!(timeline.buckets[1].sums.entries.len(), 1);
    }

    #[test]
    fn a_period_of_whole_days_has_its_own_sums() {
        let days = [of(0, "a", "a", 1.0), of(1, "a", "a", 2.0), of(3, "a", "a", 4.0)];
        let sums_of = |bounds| {
            let totals = read(&days, bounds).unwrap().unwrap().range_totals;
            totals.map(|totals| (totals.first_day, totals.last_day, totals.sums.all.price.known_cost))
        };
        let period = |first: &str, last: &str, cost| Some((first.to_owned(), last.to_owned(), cost));
        assert_eq!(
            sums_of([Some("1970-01-02T00:00:00.000Z"), None]),
            period("1970-01-02", "1970-01-04", 6.0)
        );
        assert_eq!(
            sums_of([None, Some("1970-01-02T23:59:59.999Z")]),
            period("1970-01-01", "1970-01-02", 3.0)
        );
        assert_eq!(
            sums_of([Some("1980-01-01T00:00:00.000Z"), None]),
            period("1980-01-01", "1980-01-01", 0.0)
        );
        assert_eq!(sums_of([Some("1970-01-02T00:00:01.000Z"), None]), None);
    }

    #[test]
    fn a_cost_that_is_not_the_one_of_its_price_has_no_answer() {
        // 0.3 + 0.1 + 0.2 is not 0.1 + 0.2 + 0.3 to a computer.
        let days = [missing(0.3), of(0, "a", "a", 0.2), of(0, "b", "b", 0.1)];
        read(&days, [None, None]).unwrap_err();
        let days = [missing(0.25), of(0, "a", "a", 0.5), of(0, "b", "b", 1.0)];
        assert_eq!(read(&days, [None, None]).unwrap().unwrap().all.price.known_cost, 1.75);
    }

    #[test]
    fn a_name_that_every_object_has_is_no_value() {
        read(&[of(0, "constructor", "constructor", 1.0)], [None, None]).unwrap_err();
    }

    #[test]
    fn a_timeline_that_is_too_long_is_not_built() {
        let calendar = Calendar::new(TimeZone::UTC);
        // The years 1000 and 9998.
        let ends = [of(-354_285, "a", "a", 1.0), of(2_932_531, "a", "a", 1.0)];
        for granularity in [Granularity::Day, Granularity::Week, Granularity::Month] {
            timeline(&calendar, ends.into_iter(), granularity, [None, None], 10_000).unwrap_err();
        }
        let week = [of(0, "a", "a", 1.0), of(6, "a", "a", 1.0)];
        let of_days = |max_buckets| timeline(&calendar, week.into_iter(), Granularity::Day, [None, None], max_buckets);
        assert_eq!(of_days(7).unwrap().unwrap().buckets.len(), 7);
        of_days(6).unwrap_err();
    }
}
