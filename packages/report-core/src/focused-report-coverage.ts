import { buildSessionCampaignViews, type SessionCampaignView, type SessionPresentationRow } from './session-query';
import { codexForkUsageOwnedByRoot } from './usage-row';

// The diagnostic compares coerced counts before checking their types. A nonnumeric count must fail its own field check.
export const exceedsMeasuredSessions = (
  pricedMeasuredSessions: number,
  sessionCount: number,
  unmeasuredSessions: number,
): boolean => pricedMeasuredSessions > sessionCount - unmeasuredSessions;

/** One session of an aggregate, as the unmeasured count reads it (the SQLite engine reads the same served columns). */
export interface UnmeasuredSessionFacts {
  /** The served campaign of the session (`campaign_key`), or null when it has none. */
  readonly campaignKey: string | null;
  /** The session is its campaign's root (`campaign_root`), resolved over every row of the revision. */
  readonly campaignRoot: boolean;
  /** `codexForkUsageOwnedByRoot` holds for the session. */
  readonly rootOwnedFork: boolean;
  /** The harness recorded no token counters for the session (`usage_unavailable`). */
  readonly usageUnavailable: boolean;
}

/**
 * The sessions of one aggregate without token counters (ADR 0118): every usage-unavailable session, except a
 * Codex fork whose usage its root owns when that campaign root is a session of the same aggregate and is
 * measured. Its zeros mean "counted in the root", so it lowers nothing.
 */
export const unmeasuredSessionCount = (sessions: readonly UnmeasuredSessionFacts[]): number => {
  const measuredRoots = new Set<string>();
  for (const session of sessions) {
    if (session.campaignRoot && !session.usageUnavailable && session.campaignKey !== null) {
      measuredRoots.add(session.campaignKey);
    }
  }
  let unmeasured = 0;
  for (const session of sessions) {
    const covered =
      session.rootOwnedFork &&
      !session.campaignRoot &&
      session.campaignKey !== null &&
      measuredRoots.has(session.campaignKey);
    if (session.usageUnavailable && !covered) {
      unmeasured++;
    }
  }
  return unmeasured;
};

/** Each row's served campaign, keyed by row id, as the served revision writes `campaign_key` and `campaign_root`. */
export type CampaignMembership = ReadonlyMap<string, { readonly key: string; readonly root: boolean }>;

export const campaignMembership = (campaigns: readonly SessionCampaignView[]): CampaignMembership => {
  const membership = new Map<string, { key: string; root: boolean }>();
  for (const campaign of campaigns) {
    for (const row of campaign.allRows) {
      membership.set(row.rowId, { key: campaign.campaignKey, root: row === campaign.root });
    }
  }
  return membership;
};

export const unmeasuredSessionsIn = (rows: readonly SessionPresentationRow[], membership: CampaignMembership): number =>
  unmeasuredSessionCount(
    rows.map((row) => {
      const campaign = membership.get(row.rowId);
      const usageUnavailable = row.usageUnavailable === true;
      return {
        campaignKey: campaign?.key ?? null,
        campaignRoot: campaign?.root ?? false,
        rootOwnedFork: codexForkUsageOwnedByRoot({
          costKnown: row.costKnown,
          harness: row.source?.harnessKey ?? '',
          hasModelSegments: row.modelSegments !== undefined,
          hasParent: row.source?.parentSourceSessionId != null,
          usageUnavailable,
        }),
        usageUnavailable,
      };
    }),
  );

/**
 * The sessions without token counters of each group (`unmeasuredSessionCount` over the group's own rows), keyed as
 * `keysOf` places a row: a Codex fork is covered only by a measured root in the same group.
 */
export const groupUnmeasuredSessions = (
  rows: readonly SessionPresentationRow[],
  keysOf: (row: SessionPresentationRow) => readonly string[],
  membership: CampaignMembership,
): ReadonlyMap<string, number> => {
  const rowsByKey = new Map<string, SessionPresentationRow[]>();
  for (const row of rows) {
    for (const key of keysOf(row)) {
      const groupRows = rowsByKey.get(key) ?? [];
      groupRows.push(row);
      rowsByKey.set(key, groupRows);
    }
  }
  return new Map([...rowsByKey].map(([key, groupRows]) => [key, unmeasuredSessionsIn(groupRows, membership)] as const));
};

/**
 * The sessions without token counters of a whole set of session rows and of its groups (ADR 0118), with each campaign
 * resolved over that same set: the CLI text report counts its totals and its harness and provider groups this way, as
 * the Breakdown counts its groups.
 */
export const unmeasuredSessionCounter = (
  rows: readonly SessionPresentationRow[],
): {
  readonly byKey: (keyFn: (row: SessionPresentationRow) => string) => ReadonlyMap<string, number>;
  readonly total: number;
} => {
  const membership = campaignMembership(buildSessionCampaignViews([...rows], [...rows]));
  return {
    byKey: (keyFn) => groupUnmeasuredSessions(rows, (row) => [keyFn(row)], membership),
    total: unmeasuredSessionsIn(rows, membership),
  };
};
