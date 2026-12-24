//! What the reads of the lists take, for a benchmark. It measures nothing unless it is told to.

use std::collections::BTreeMap;
use std::sync::{Mutex, PoisonError};
use std::time::Instant;

use serde::Serialize;

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Phase {
    Count,
    Identity,
    Materialize,
    Projection,
    Slice,
}

impl Phase {
    const ALL: [Self; 5] = [
        Self::Count,
        Self::Identity,
        Self::Materialize,
        Self::Projection,
        Self::Slice,
    ];
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Counter {
    IdentityChecks,
    ProjectionCacheHits,
    ProjectionCacheMisses,
    TotalsCacheHits,
    TotalsCacheMisses,
}

impl Counter {
    const ALL: [Self; 5] = [
        Self::IdentityChecks,
        Self::ProjectionCacheHits,
        Self::ProjectionCacheMisses,
        Self::TotalsCacheHits,
        Self::TotalsCacheMisses,
    ];
}

#[derive(Debug, Default)]
pub struct SessionPerf {
    /// `None` when nothing is measured.
    taken: Option<Mutex<Taken>>,
}

#[derive(Debug, Default)]
struct Taken {
    /// Milliseconds.
    phases: BTreeMap<Phase, Vec<f64>>,
    counters: BTreeMap<Counter, u64>,
}

/// What was measured since the last reset.
#[derive(Debug, Serialize)]
pub struct SessionPerfReport {
    counters: BTreeMap<Counter, u64>,
    phases: BTreeMap<Phase, PhaseReport>,
    samples: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PhaseReport {
    count: usize,
    p50_ms: f64,
    p95_ms: f64,
    total_ms: f64,
}

impl SessionPerf {
    pub fn measuring() -> Self {
        Self {
            taken: Some(Mutex::default()),
        }
    }

    pub const fn is_measuring(&self) -> bool {
        self.taken.is_some()
    }

    /// `None` when nothing is measured.
    pub fn report(&self) -> Option<SessionPerfReport> {
        let taken = self.taken.as_ref()?.lock().unwrap_or_else(PoisonError::into_inner);
        let samples_of = |phase| taken.phases.get(&phase).map_or(&[][..], Vec::as_slice);
        Some(SessionPerfReport {
            counters: Counter::ALL
                .map(|counter| (counter, taken.counters.get(&counter).copied().unwrap_or_default()))
                .into(),
            phases: Phase::ALL
                .map(|phase| (phase, PhaseReport::of(samples_of(phase))))
                .into(),
            samples: Phase::ALL.iter().map(|phase| samples_of(*phase).len()).sum(),
        })
    }

    pub fn reset(&self) {
        if let Some(taken) = &self.taken {
            *taken.lock().unwrap_or_else(PoisonError::into_inner) = Taken::default();
        }
    }

    pub(super) fn count(&self, counter: Counter) {
        if let Some(taken) = &self.taken {
            let mut taken = taken.lock().unwrap_or_else(PoisonError::into_inner);
            *taken.counters.entry(counter).or_default() += 1;
        }
    }

    pub(super) fn measure<T>(&self, phase: Phase, run: impl FnOnce() -> T) -> T {
        let Some(taken) = &self.taken else {
            return run();
        };
        let begun = Instant::now();
        let value = run();
        let elapsed = begun.elapsed().as_secs_f64() * 1000.0;
        let mut taken = taken.lock().unwrap_or_else(PoisonError::into_inner);
        taken.phases.entry(phase).or_default().push(elapsed);
        value
    }
}

impl PhaseReport {
    fn of(samples: &[f64]) -> Self {
        let mut sorted = samples.to_vec();
        sorted.sort_by(f64::total_cmp);
        // The first sample that this many hundredths of them do not exceed.
        let percentile = |hundredths: usize| {
            let place = (sorted.len() * hundredths).div_ceil(100).max(1) - 1;
            sorted.get(place).copied().unwrap_or_default()
        };
        Self {
            count: samples.len(),
            p50_ms: in_microseconds(percentile(50)),
            p95_ms: in_microseconds(percentile(95)),
            total_ms: in_microseconds(samples.iter().sum()),
        }
    }
}

/// Milliseconds with three decimals.
fn in_microseconds(milliseconds: f64) -> f64 {
    (milliseconds * 1000.0).round() / 1000.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_report_names_every_phase_and_counter() {
        let perf = SessionPerf::measuring();
        perf.measure(Phase::Slice, || ());
        perf.count(Counter::TotalsCacheHits);
        let report = serde_json::to_value(perf.report()).unwrap();
        assert_eq!(report["samples"], 1);
        assert_eq!(report["counters"]["totalsCacheHits"], 1);
        assert_eq!(report["counters"]["identityChecks"], 0);
        assert_eq!(report["phases"]["slice"]["count"], 1);
        assert_eq!(report["phases"]["projection"]["p95Ms"], 0.0);
        perf.reset();
        assert_eq!(serde_json::to_value(perf.report()).unwrap()["samples"], 0);
        assert!(SessionPerf::default().report().is_none());
    }

    #[test]
    fn a_percentile_is_one_of_the_samples() {
        let samples: Vec<f64> = (1..=20).map(f64::from).collect();
        let report = PhaseReport::of(&samples);
        assert_eq!((report.p50_ms, report.p95_ms, report.total_ms), (10.0, 19.0, 210.0));
    }
}
