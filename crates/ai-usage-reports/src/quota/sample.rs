//! Choosing the points that stand for a history that holds too many.

use ai_usage_domain::quota::history::{LIVE_GAP_MS, QuotaHistoryPoint};
use ai_usage_domain::quota::instant::instant_ms;
use indexmap::IndexMap;

use super::Stream;

/// What is worth keeping of a stream after its latest point, best first.
const LEVELS: usize = 7;

/// The points in order of time, at most `maximum` of them.
///
/// Every stream keeps its latest point. Then all of them keep what a reader would miss, one kind after the other: the
/// start, the peak, where it was blocked, the low, where it was not measured, and where the line breaks. What room is
/// left is spread over the rest. With more streams than room, the latest points of the latest streams are all there is.
pub(super) fn sample(points: Vec<QuotaHistoryPoint>, maximum: usize) -> Vec<QuotaHistoryPoint> {
    let mut points: Vec<Timed> = points.into_iter().map(Timed::of).collect();
    points.sort_by_key(|point| point.from_ms);
    if points.len() <= maximum {
        return points.into_iter().map(|timed| timed.point).collect();
    }

    let mut streams: IndexMap<Stream<'_>, Vec<usize>> = IndexMap::new();
    for (index, timed) in points.iter().enumerate() {
        streams.entry(Stream::of(&timed.point)).or_default().push(index);
    }
    let streams: Vec<Vec<usize>> = streams.into_values().collect();

    let mut kept: Vec<usize> = if streams.len() >= maximum {
        let mut latest: Vec<usize> = streams.iter().filter_map(|rows| rows.last().copied()).collect();
        latest.sort_by_key(|index| points[*index].from_ms);
        latest.split_off(streams.len() - maximum)
    } else {
        choose(&points, &streams, maximum)
    };
    kept.sort_by_key(|index| points[*index].from_ms);

    let mut points: Vec<Option<QuotaHistoryPoint>> = points.into_iter().map(|timed| Some(timed.point)).collect();
    kept.into_iter().filter_map(|index| points[index].take()).collect()
}

struct Timed {
    from_ms: i64,
    /// `None` when the store holds something else than an instant. It then breaks no line.
    until_ms: Option<i64>,
    point: QuotaHistoryPoint,
}

impl Timed {
    fn of(point: QuotaHistoryPoint) -> Self {
        Self {
            from_ms: instant_ms(&point.first_observed_at).unwrap_or_default(),
            until_ms: instant_ms(&point.last_observed_at),
            point,
        }
    }

    /// Whether a line drawn from `previous` would say more than what was read.
    fn breaks_from(&self, previous: &Self) -> bool {
        if self.point.resumed || previous.point.plan != self.point.plan {
            return true;
        }
        if previous
            .until_ms
            .is_some_and(|until| self.from_ms - until > LIVE_GAP_MS)
        {
            return true;
        }
        match (previous.point.used_percent, self.point.used_percent) {
            (Some(before), Some(now)) => now < before,
            (None, None) => false,
            (Some(_), None) | (None, Some(_)) => true,
        }
    }
}

/// The points to keep, stream after stream. There are fewer streams than `maximum`.
fn choose(points: &[Timed], streams: &[Vec<usize>], maximum: usize) -> Vec<usize> {
    let mut chosen: Vec<Chosen> = streams.iter().map(|rows| Chosen::of(points, rows)).collect();
    let mut remaining = maximum - chosen.len();
    for level in 0..LEVELS {
        if remaining == 0 {
            break;
        }
        remaining = share_out(&mut chosen, level, remaining);
    }
    streams
        .iter()
        .zip(&chosen)
        .flat_map(|(rows, chosen)| {
            rows.iter()
                .zip(&chosen.is_kept)
                .filter_map(|(index, is_kept)| is_kept.then_some(*index))
        })
        .collect()
}

/// The choice within one stream. Its points are counted from the start of the stream.
struct Chosen {
    is_kept: Vec<bool>,
    levels: [Vec<usize>; LEVELS],
}

impl Chosen {
    fn of(points: &[Timed], rows: &[usize]) -> Self {
        let point = |position: usize| rows.get(position).map(|index| &points[*index]);
        let used = |position: usize| point(position).and_then(|timed| timed.point.used_percent);
        let is_blocked = |position: usize| point(position).is_some_and(|timed| timed.point.blocked);
        let is_unknown = |position: usize| point(position).is_some_and(|timed| timed.point.used_percent.is_none());

        let (mut lowest, mut highest) = (0, 0);
        let (mut blocked, mut unknown, mut breaks) = (Vec::new(), Vec::new(), Vec::new());
        for position in 0..rows.len() {
            if used(position).unwrap_or(f64::INFINITY) < used(lowest).unwrap_or(f64::INFINITY) {
                lowest = position;
            }
            if used(position).unwrap_or(f64::NEG_INFINITY) > used(highest).unwrap_or(f64::NEG_INFINITY) {
                highest = position;
            }
            let previous = position.checked_sub(1);
            // The first and the last point of a run, and a point alone.
            if is_blocked(position) && !(previous.is_some_and(is_blocked) && is_blocked(position + 1)) {
                blocked.push(position);
            }
            if is_unknown(position) && !(previous.is_some_and(is_unknown) && is_unknown(position + 1)) {
                unknown.push(position);
            }
            let (Some(before), Some(timed)) = (previous.and_then(point), point(position)) else {
                continue;
            };
            if timed.breaks_from(before) {
                breaks.extend(previous.filter(|previous| breaks.last() != Some(previous)));
                breaks.push(position);
            }
        }

        let mut is_kept = vec![false; rows.len()];
        if let Some(latest) = is_kept.last_mut() {
            *latest = true;
        }
        Self {
            is_kept,
            levels: [
                vec![0],
                vec![highest],
                blocked,
                vec![lowest],
                unknown,
                breaks,
                (0..rows.len()).collect(),
            ],
        }
    }

    fn available(&self, level: usize) -> Vec<usize> {
        self.levels[level]
            .iter()
            .copied()
            .filter(|position| !self.is_kept[*position])
            .collect()
    }
}

/// Keeps points of one level, as many in each stream. What a short stream leaves goes to the longer ones. Answers with
/// how many more points there is room for.
fn share_out(chosen: &mut [Chosen], level: usize, room: usize) -> usize {
    let mut streams: Vec<(&mut Chosen, Vec<usize>)> = chosen
        .iter_mut()
        .map(|chosen| {
            let available = chosen.available(level);
            (chosen, available)
        })
        .collect();
    streams.sort_by_key(|(_, available)| available.len());
    let mut remaining = room;
    let mut waiting = streams.len();
    for (chosen, available) in streams {
        let count = (remaining / waiting).min(available.len());
        // The middle of each of `count` equal parts, so that too small a share still spans the stream.
        for slot in 0..count {
            chosen.is_kept[available[(2 * slot + 1) * available.len() / (2 * count)]] = true;
        }
        remaining -= count;
        waiting -= 1;
    }
    remaining
}
