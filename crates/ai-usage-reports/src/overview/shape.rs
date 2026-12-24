//! The campaigns by how long they lasted and what they cost, both on logarithmic scales.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use ai_usage_store::text_order::TextOrder;

const MAX_POINTS: usize = 240;
const MAX_OUTLIERS: usize = 6;
const DURATION_TICKS: [(&str, f64); 4] = [
    ("1m", 60_000.0),
    ("10m", 600_000.0),
    ("1h", 3_600_000.0),
    ("4h", 14_400_000.0),
];
const COST_TICKS: [(&str, f64); 5] = [
    ("$0.01", 0.01),
    ("$0.10", 0.1),
    ("$1", 1.0),
    ("$10", 10.0),
    ("$100", 100.0),
];

/// `Item` is how a campaign is named: by its position first, and by all that is shown of it at the end.
#[derive(Clone, Debug, PartialEq)]
pub struct SessionShape<Item> {
    /// In the order in which they come.
    pub harnesses: Vec<String>,
    /// From the one with the most Sessions.
    pub summaries: Vec<ShapeHarness>,
    /// The campaigns that cost the most, lasted the longest, or did both.
    pub outliers: Vec<Item>,
    pub points: Vec<ShapePoint<Item>>,
    pub sessions: u64,
    pub durations: Axis,
    pub costs: Axis,
}

/// The logarithms that an axis goes from and to, and the values that it names.
#[derive(Clone, Debug, PartialEq)]
pub struct Axis {
    pub min: f64,
    pub max: f64,
    pub ticks: Vec<AxisTick>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AxisTick {
    pub label: &'static str,
    pub value: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ShapeHarness {
    pub harness: String,
    pub campaigns: u64,
    pub sessions: u64,
    /// The smallest and the greatest.
    pub costs: [f64; 2],
    pub durations: [f64; 2],
}

/// A campaign for all that are near it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ShapePoint<Item> {
    pub item: Item,
    /// Of all of these campaigns.
    pub sessions: u64,
}

/// What the shape needs of a campaign.
#[derive(Clone, Copy, Debug)]
pub(super) struct Timed<'a> {
    pub(super) harness: &'a str,
    pub(super) cost: f64,
    pub(super) duration_ms: f64,
    pub(super) sessions: u64,
}

impl<Item> SessionShape<Item> {
    pub(super) fn items(&self) -> impl Iterator<Item = &Item> {
        self.outliers.iter().chain(self.points.iter().map(|point| &point.item))
    }

    pub(super) fn of_items<Other>(self, item: impl Fn(Item) -> Option<Other>) -> Option<SessionShape<Other>> {
        Some(SessionShape {
            harnesses: self.harnesses,
            summaries: self.summaries,
            outliers: self.outliers.into_iter().map(&item).collect::<Option<_>>()?,
            points: self
                .points
                .into_iter()
                .map(|point| {
                    Some(ShapePoint {
                        item: item(point.item)?,
                        sessions: point.sessions,
                    })
                })
                .collect::<Option<_>>()?,
            sessions: self.sessions,
            durations: self.durations,
            costs: self.costs,
        })
    }
}

impl Axis {
    fn new(values: impl Iterator<Item = f64>, margin: f64, ticks: &[(&'static str, f64)]) -> Self {
        let [min, max] = extent(values);
        let ticks = ticks.iter().map(|(label, value)| AxisTick { label, value: *value });
        Self {
            min: min.log10() - margin,
            max: max.log10() + margin,
            ticks: ticks.filter(|tick| (min..=max).contains(&tick.value)).collect(),
        }
    }

    /// Where a value is between both ends of the axis, which are 0 and 1.
    fn place_of(&self, value: f64) -> f64 {
        (value.log10() - self.min) / (self.max - self.min).max(1e-9)
    }
}

fn extent(values: impl Iterator<Item = f64>) -> [f64; 2] {
    values.fold([f64::INFINITY, f64::NEG_INFINITY], |[min, max], value| {
        [min.min(value), max.max(value)]
    })
}

/// `None` with less than three campaigns. These have a cost and a duration, and are given with their names.
pub(super) fn shape<Item: Copy>(items: &[(Item, Timed<'_>)], order: &TextOrder) -> Option<SessionShape<Item>> {
    if items.len() < 3 {
        return None;
    }
    let timed = || items.iter().map(|(_, timed)| timed);
    let durations = Axis::new(timed().map(|item| item.duration_ms), 0.08, &DURATION_TICKS);
    let costs = Axis::new(timed().map(|item| item.cost), 0.12, &COST_TICKS);
    let places: Vec<[f64; 2]> = timed()
        .map(|item| [durations.place_of(item.duration_ms), costs.place_of(item.cost)])
        .collect();

    let (harnesses, summaries) = by_harness(timed(), order);
    let points = points(items, &places, harnesses.len());
    let outliers = outliers(items, &places);
    Some(SessionShape {
        harnesses,
        summaries,
        outliers,
        points,
        sessions: timed().map(|item| item.sessions).sum(),
        durations,
        costs,
    })
}

fn by_harness<'a>(items: impl Iterator<Item = &'a Timed<'a>>, order: &TextOrder) -> (Vec<String>, Vec<ShapeHarness>) {
    let mut summaries: Vec<ShapeHarness> = Vec::new();
    for item in items {
        let position = summaries.iter().position(|summary| summary.harness == item.harness);
        let position = position.unwrap_or_else(|| {
            summaries.push(ShapeHarness {
                harness: item.harness.to_owned(),
                campaigns: 0,
                sessions: 0,
                costs: [item.cost; 2],
                durations: [item.duration_ms; 2],
            });
            summaries.len() - 1
        });
        if let Some(summary) = summaries.get_mut(position) {
            summary.campaigns += 1;
            summary.sessions += item.sessions;
            summary.costs = extent(summary.costs.into_iter().chain([item.cost]));
            summary.durations = extent(summary.durations.into_iter().chain([item.duration_ms]));
        }
    }
    let harnesses = summaries.iter().map(|summary| summary.harness.clone()).collect();
    summaries.sort_by(|left, right| {
        let sessions = right.sessions.cmp(&left.sessions);
        sessions.then_with(|| order.compare(&left.harness, &right.harness))
    });
    (harnesses, summaries)
}

/// One campaign for each part of the plane that has any, the farthest from the origin.
fn points<Item: Copy>(items: &[(Item, Timed<'_>)], places: &[[f64; 2]], harnesses: usize) -> Vec<ShapePoint<Item>> {
    let points_of_harness = (MAX_POINTS / harnesses.max(1)).max(1);
    #[expect(
        clippy::cast_precision_loss,
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "240 at most"
    )]
    let columns = ((points_of_harness as f64 * 1.6).sqrt() as usize).max(1);
    let rows = (points_of_harness / columns).max(1);
    // The highest score that was met in each part, with its point.
    let mut points: Vec<(f64, ShapePoint<Item>)> = Vec::new();
    let mut point_in: HashMap<(&str, usize, usize), usize> = HashMap::new();
    for ((item, timed), [across, up]) in items.iter().zip(places) {
        let score = across + up;
        let part = (timed.harness, part_of(*across, columns), part_of(*up, rows));
        let known = point_in.get(&part).and_then(|index| points.get_mut(*index));
        if let Some((highest, point)) = known {
            point.sessions += timed.sessions;
            if score > *highest {
                *highest = score;
                point.item = *item;
            }
            continue;
        }
        point_in.insert(part, points.len());
        points.push((
            score,
            ShapePoint {
                item: *item,
                sessions: timed.sessions,
            },
        ));
    }
    points.into_iter().map(|(_, point)| point).collect()
}

/// Which of `parts` equal parts a place is in.
fn part_of(place: f64, parts: usize) -> usize {
    #[expect(
        clippy::cast_precision_loss,
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "a place is between 0 and 1, and there are 240 parts at most"
    )]
    let part = (place * parts as f64).max(0.0) as usize;
    part.min(parts - 1)
}

/// The first of each order in turn, then the second, until there are enough.
fn outliers<Item: Copy>(items: &[(Item, Timed<'_>)], places: &[[f64; 2]]) -> Vec<Item> {
    let positions = || (0..items.len()).collect::<Vec<_>>();
    let cost = |position: &usize| items.get(*position).map_or(0.0, |(_, item)| item.cost);
    let duration = |position: &usize| items.get(*position).map_or(0.0, |(_, item)| item.duration_ms);
    let score = |position: &usize| places.get(*position).map_or(0.0, |[across, up]| across + up);
    let falling = |left: f64, right: f64| -> Ordering { right.total_cmp(&left) };

    let mut rankings = [positions(), positions(), positions()];
    let [by_cost, by_duration, by_score] = &mut rankings;
    by_cost.sort_by(|a, b| falling(cost(a), cost(b)).then(falling(duration(a), duration(b))));
    by_duration.sort_by(|a, b| falling(duration(a), duration(b)).then(falling(cost(a), cost(b))));
    by_score.sort_by(|a, b| falling(score(a), score(b)).then(falling(cost(a), cost(b))));

    let mut selected = HashSet::new();
    let in_turn = (0..items.len()).flat_map(|rank| rankings.iter().filter_map(move |ranking| ranking.get(rank)));
    in_turn
        .filter(|position| selected.insert(**position))
        .take(MAX_OUTLIERS)
        .filter_map(|position| items.get(*position).map(|(item, _)| *item))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn timed(harness: &'static str, cost: f64, minutes: f64) -> Timed<'static> {
        Timed {
            harness,
            cost,
            duration_ms: minutes * 60_000.0,
            sessions: 1,
        }
    }

    #[test]
    fn two_campaigns_have_no_shape() {
        let items = [(0, timed("a", 1.0, 1.0)), (1, timed("a", 2.0, 2.0))];
        assert!(shape(&items, &TextOrder::new().unwrap()).is_none());
    }

    #[test]
    fn campaigns_that_are_near_each_other_are_one_point() {
        let mut items: Vec<_> = (0..20).map(|index| (index, timed("a", 1.0, 1.0))).collect();
        items.push((20, timed("b", 100.0, 240.0)));
        items.push((21, timed("a", 1.0001, 1.0)));
        let shape = shape(&items, &TextOrder::new().unwrap()).unwrap();
        let points: Vec<_> = shape.points.iter().map(|point| (point.item, point.sessions)).collect();
        assert_eq!(points, [(21, 21), (20, 1)]);
        assert_eq!(shape.outliers, [20, 21, 0, 1, 2, 3]);
        assert_eq!(shape.harnesses, ["a", "b"]);
        assert_eq!(shape.costs.ticks.len(), 3);
        assert_eq!(shape.sessions, 22);
    }
}
