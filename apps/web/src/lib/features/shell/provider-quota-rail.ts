import { type HarnessKey, harnessKeys } from '@ai-usage/report-core/harness-metadata';
import type { ProviderQuotaHistoryResult } from '@ai-usage/report-core/provider-quota';
import {
  type LimitWindowSeverity,
  limitWindowRemainingPercent,
  limitWindowSeverity,
  limitWindowUsedPercent,
  type ProviderLimitWindow,
  type ProviderStatus,
  type ProviderStatusDataset,
  type ProviderStatusState,
  providerFamilyLabel,
  providerStatusWithFeedFreshness,
} from '@ai-usage/report-core/provider-status';

/**
 * The rail always lists every harness, including the ones no collector can measure. A provider that
 * silently disappears from a fixed slot reads as "nothing to report" when the truth is "nothing is
 * being read" — so absence is rendered, not hidden.
 */
export type ProviderQuotaSeverity = LimitWindowSeverity;

export interface ProviderQuotaRailWindow {
  blocked: boolean;
  id: string;
  label: string;
  /** Carried alongside the used figure so the readout can state both directions explicitly. */
  remainingPercent: number | null;
  resetsAt: string | null;
  severity: ProviderQuotaSeverity;
  usedPercent: number | null;
}

export interface ProviderQuotaRailEntry {
  /** How long ago the reading was taken, in milliseconds; null when nothing was ever read. */
  ageMs: number | null;
  key: HarnessKey;
  label: string;
  machineLabel: string | null;
  measured: boolean;
  nextResetAt: string | null;
  planLabel: string | null;
  reason: string;
  severity: ProviderQuotaSeverity;
  /**
   * The reading has aged past the provider-status freshness cutoff. A stale percentage is still
   * information, but it must not be drawn as confidently as a live one — quota moves fast enough that
   * a reading from two hours ago can be tens of points wrong.
   */
  stale: boolean;
  usedPercent: number | null;
  windows: ProviderQuotaRailWindow[];
}

const providerFamily = (key: string): string => key.split(':')[0] ?? key;

const worstUsedPercent = (windows: readonly ProviderLimitWindow[]): number | null => {
  const measured = windows.map(limitWindowUsedPercent).filter((value) => value !== null);
  return measured.length > 0 ? Math.max(...measured) : null;
};

const nextResetAt = (windows: readonly ProviderLimitWindow[], now: Date): string | null => {
  let next: number | null = null;
  let nextIso: string | null = null;
  for (const window of windows) {
    if (!window.resetsAt) {
      continue;
    }
    const resetAt = new Date(window.resetsAt).getTime();
    if (resetAt > now.getTime() && (next === null || resetAt < next)) {
      next = resetAt;
      nextIso = window.resetsAt;
    }
  }
  return nextIso;
};

/**
 * The provider folds the worst window into one severity, with the threshold every quota surface
 * shares (`limitWindowSeverity`). Each window keeps its own below, so a five-hour allowance that is
 * barely touched does not inherit the alarm of an almost-spent weekly one.
 */
const severityFor = (state: ProviderStatusState, windows: readonly ProviderLimitWindow[]): ProviderQuotaSeverity => {
  if (state === 'error' || state === 'auth-required' || windows.some((window) => window.blocked)) {
    return 'danger';
  }
  return limitWindowSeverity({ blocked: false, remainingPercent: null, usedPercent: worstUsedPercent(windows) });
};

const reasonFor = (status: ProviderStatus, windows: readonly ProviderLimitWindow[]): string => {
  switch (status.state) {
    case 'auth-required':
      return 'Sign in to read this quota';
    case 'error':
      return status.warnings?.[0] ?? 'The quota source failed';
    case 'stale':
      return 'Last reading is out of date';
    case 'unsupported':
      return 'No quota source';
    default:
      return windows.length > 0 ? 'Live quota' : 'No quota window reported';
  }
};

/**
 * A provider can hold several heads at once — one per machine and account scope. The rail shows one
 * ring, so it prefers a head that actually carries windows over a bare state, then the most recent.
 */
const preferredStatus = (candidates: readonly ProviderStatus[]): ProviderStatus | null => {
  let best: ProviderStatus | null = null;
  for (const candidate of candidates) {
    if (best === null) {
      best = candidate;
      continue;
    }
    const candidateMeasures = candidate.windows.length > 0;
    if (candidateMeasures !== best.windows.length > 0) {
      best = candidateMeasures ? candidate : best;
      continue;
    }
    if (new Date(candidate.generatedAt).getTime() > new Date(best.generatedAt).getTime()) {
      best = candidate;
    }
  }
  return best;
};

const unmeasuredEntry = (key: HarnessKey): ProviderQuotaRailEntry => ({
  ageMs: null,
  key,
  label: providerFamilyLabel(key),
  machineLabel: null,
  measured: false,
  nextResetAt: null,
  planLabel: null,
  reason: 'No quota source',
  severity: 'unknown',
  stale: false,
  usedPercent: null,
  windows: [],
});

/**
 * Stored windows are ordered by id, which is a storage detail: OpenCode's `go:monthly` would sort
 * before `go:rolling`. The rail reads shortest allowance first, as the Overview panel groups them;
 * windows outside the known groups keep their stored order after those.
 */
const WINDOW_GROUP_RANK: Readonly<Record<string, number>> = { '5h': 0, monthly: 2, weekly: 1 };
const windowGroupRank = (window: ProviderLimitWindow): number =>
  (window.group === null ? undefined : WINDOW_GROUP_RANK[window.group]) ?? Object.keys(WINDOW_GROUP_RANK).length;

const toRailWindow = (window: ProviderLimitWindow): ProviderQuotaRailWindow => ({
  blocked: window.blocked,
  id: window.id,
  label: window.label,
  // Providers disagree on which direction they publish; one rule reads either into both, so a
  // remaining-only window never reads as unknown here and as a percentage elsewhere.
  remainingPercent: limitWindowRemainingPercent(window),
  resetsAt: window.resetsAt,
  severity: limitWindowSeverity(window),
  usedPercent: limitWindowUsedPercent(window),
});

const toRailEntry = (key: HarnessKey, status: ProviderStatus, now: Date): ProviderQuotaRailEntry => {
  const fresh = providerStatusWithFeedFreshness(status, now);
  const planParts = [fresh.plan, fresh.accountLabel].filter((value) => value?.trim());
  const generatedAt = new Date(fresh.generatedAt).getTime();
  return {
    ageMs: Number.isFinite(generatedAt) ? Math.max(0, now.getTime() - generatedAt) : null,
    key,
    label: providerFamilyLabel(key),
    machineLabel: fresh.machineLabel ?? null,
    measured: fresh.windows.length > 0,
    nextResetAt: nextResetAt(fresh.windows, now),
    planLabel: planParts.length > 0 ? planParts.join(' · ') : null,
    reason: reasonFor(fresh, fresh.windows),
    severity: severityFor(fresh.state, fresh.windows),
    stale: fresh.state === 'stale',
    usedPercent: worstUsedPercent(fresh.windows),
    windows: fresh.windows.toSorted((left, right) => windowGroupRank(left) - windowGroupRank(right)).map(toRailWindow),
  };
};

export const buildProviderQuotaRail = (
  dataset: ProviderStatusDataset | null,
  now: Date | string,
): ProviderQuotaRailEntry[] => {
  const at = new Date(now);
  const byFamily = new Map<string, ProviderStatus[]>();
  for (const provider of dataset?.providers ?? []) {
    const family = providerFamily(provider.key);
    const bucket = byFamily.get(family);
    if (bucket) {
      bucket.push(provider);
    } else {
      byFamily.set(family, [provider]);
    }
  }
  return harnessKeys.map((key) => {
    const status = preferredStatus(byFamily.get(key) ?? []);
    return status === null ? unmeasuredEntry(key) : toRailEntry(key, status, at);
  });
};

/**
 * The rail entries for the state of the rail query. A successful poll answers with its own time; a
 * failed poll answers nothing, so readings kept after it are aged at that attempt instead: otherwise
 * they would keep reading as fresh for as long as the polls keep failing.
 */
export const providerQuotaRailEntriesForQuery = (query: {
  readonly data: Pick<ProviderQuotaHistoryResult, 'generatedAt' | 'latest'> | undefined;
  readonly errorUpdatedAt: number;
}): ProviderQuotaRailEntry[] => {
  if (!query.data) {
    return buildProviderQuotaRail(null, new Date());
  }
  const { generatedAt, latest } = query.data;
  const measuredAt = new Date(Math.max(new Date(generatedAt).getTime(), query.errorUpdatedAt));
  return buildProviderQuotaRail({ generatedAt, providers: latest, schemaVersion: 1 }, measuredAt);
};

/** True when at least one provider reports a real percentage — the rail is worth its slot. */
export const providerQuotaRailIsMeasured = (entries: readonly ProviderQuotaRailEntry[]): boolean =>
  entries.some((entry) => entry.measured);

/**
 * What the rail shows for one query state. The rail polls, so a failed poll after a good one keeps
 * the readings it has (they still say how old they are) and only adds a retryable refresh failure;
 * the whole rail is unavailable only when no reading was ever received.
 */
export type ProviderQuotaRailQueryView = 'readings' | 'readings-refresh-failed' | 'unavailable';

export const providerQuotaRailQueryView = (state: {
  readonly failed: boolean;
  readonly hasReadings: boolean;
}): ProviderQuotaRailQueryView => {
  if (!state.failed) {
    return 'readings';
  }
  return state.hasReadings ? 'readings-refresh-failed' : 'unavailable';
};
