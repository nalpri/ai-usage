import { perfEnabled } from '@ai-usage/report-core/perf-flag';

export const SESSION_QUERY_PERF_PHASES = ['count', 'identity', 'materialize', 'projection', 'slice'] as const;
export type SessionQueryPerfPhase = (typeof SESSION_QUERY_PERF_PHASES)[number];

export const SESSION_QUERY_PERF_COUNTERS = [
  'identityChecks',
  'projectionCacheHits',
  'projectionCacheMisses',
  'totalsCacheHits',
  'totalsCacheMisses',
] as const;
export type SessionQueryPerfCounter = (typeof SESSION_QUERY_PERF_COUNTERS)[number];

export interface SessionQueryPerfPhaseStats {
  readonly count: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly totalMs: number;
}

export interface SessionQueryPerfSnapshot {
  readonly counters: Record<SessionQueryPerfCounter, number>;
  readonly phases: Record<SessionQueryPerfPhase, SessionQueryPerfPhaseStats>;
  readonly samples: number;
}

const EMPTY_PHASE: SessionQueryPerfPhaseStats = {
  count: 0,
  p50Ms: 0,
  p95Ms: 0,
  totalMs: 0,
};

const phaseSamples: Record<SessionQueryPerfPhase, number[]> = {
  count: [],
  identity: [],
  materialize: [],
  projection: [],
  slice: [],
};
const counters: Record<SessionQueryPerfCounter, number> = {
  identityChecks: 0,
  projectionCacheHits: 0,
  projectionCacheMisses: 0,
  totalsCacheHits: 0,
  totalsCacheMisses: 0,
};

export const sessionQueryPerfEnabled = (): boolean => perfEnabled(process.env);

const percentile = (sorted: readonly number[], ratio: number): number => {
  if (sorted.length === 0) {
    return 0;
  }
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1));
  return sorted[index] ?? 0;
};

const summarizePhase = (samples: readonly number[]): SessionQueryPerfPhaseStats => {
  if (samples.length === 0) {
    return EMPTY_PHASE;
  }
  const sorted = [...samples].sort((left, right) => left - right);
  return {
    count: samples.length,
    p50Ms: Number(percentile(sorted, 0.5).toFixed(3)),
    p95Ms: Number(percentile(sorted, 0.95).toFixed(3)),
    totalMs: Number(samples.reduce((sum, value) => sum + value, 0).toFixed(3)),
  };
};

export const recordSessionQueryPerfPhase = (phase: SessionQueryPerfPhase, durationMs: number): void => {
  if (!(sessionQueryPerfEnabled() && Number.isFinite(durationMs) && durationMs >= 0)) {
    return;
  }
  phaseSamples[phase].push(durationMs);
};

export const recordSessionQueryPerfCounter = (counter: SessionQueryPerfCounter): void => {
  if (sessionQueryPerfEnabled()) {
    counters[counter] += 1;
  }
};

export const measureSessionQueryPerfPhase = <Value>(phase: SessionQueryPerfPhase, run: () => Value): Value => {
  if (!sessionQueryPerfEnabled()) {
    return run();
  }
  const startedAt = performance.now();
  try {
    return run();
  } finally {
    recordSessionQueryPerfPhase(phase, performance.now() - startedAt);
  }
};

export const snapshotSessionQueryPerf = (): SessionQueryPerfSnapshot => ({
  counters: { ...counters },
  phases: {
    count: summarizePhase(phaseSamples.count),
    identity: summarizePhase(phaseSamples.identity),
    materialize: summarizePhase(phaseSamples.materialize),
    projection: summarizePhase(phaseSamples.projection),
    slice: summarizePhase(phaseSamples.slice),
  },
  samples: SESSION_QUERY_PERF_PHASES.reduce((total, phase) => total + phaseSamples[phase].length, 0),
});

export const resetSessionQueryPerf = (): void => {
  for (const phase of SESSION_QUERY_PERF_PHASES) {
    phaseSamples[phase].length = 0;
  }
  for (const counter of SESSION_QUERY_PERF_COUNTERS) {
    counters[counter] = 0;
  }
};
