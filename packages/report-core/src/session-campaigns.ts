import { type ApiPriceMeasurement, combineApiPriceMeasurements } from './provenance';
import {
  buildSortedSessionPresentationRows,
  compareBySessionColumns,
  type SessionPresentationRow,
  type SessionSortField,
  sortValueForSessionColumn,
} from './session-presentation';
import { usageRowApiPriceMeasurement } from './usage-row';

export interface SessionCampaignTotals {
  actualCost: number | null;
  /** Members whose actual cost is unknown; a non-null `actualCost` with a count above 0 is a known subtotal. */
  actualUnknownCount: number;
  cacheRead: number;
  cacheWrite: number;
  calls: number;
  costKnown: boolean;
  costQuota: number | null;
  durationMs: number | null;
  freshTokens: number;
  lineDelta: number | null;
  linesAdded: number | null;
  linesDeleted: number | null;
  priceMeasurement: ApiPriceMeasurement;
  /** Whether any member declares a subscription value (only the Cursor export does). */
  quotaDeclared: boolean;
  /** Members whose subscription value is unknown; a non-null `costQuota` with a count above 0 is a known subtotal. */
  quotaUnknownCount: number;
  rtkCommandCount: number;
  rtkInputTokens: number;
  rtkOutputTokens: number;
  rtkSavedTokens: number;
  tokenTotal: number;
  tokIn: number;
  tokOut: number;
  tools: number;
  totalCost: number;
  turns: number;
}

export interface SessionCampaignView {
  allChildren: SessionPresentationRow[];
  allClassifiers: SessionPresentationRow[];
  allRows: SessionPresentationRow[];
  allTotals: SessionCampaignTotals;
  campaignKey: string;
  /** Members that satisfy the current query; the classifier rollup is excluded. */
  matchedRows: SessionPresentationRow[];
  root: SessionPresentationRow;
  rootSourceSessionId: string;
  totalCount: number;
  visibleChildren: SessionPresentationRow[];
  visibleCount: number;
  visibleRows: SessionPresentationRow[];
  visibleTotals: SessionCampaignTotals;
}

export interface SessionCampaignTableItem {
  campaign: SessionCampaignView;
  children: SessionPresentationRow[];
  kind: 'campaign';
  row: SessionPresentationRow;
}

export const sessionCampaignKeyFor = (row: SessionPresentationRow, rootSourceSessionId: string): string =>
  [row.source?.machineId ?? 'local', row.source?.harnessKey ?? row.harness, rootSourceSessionId].join(':');

// Missing lineage defaults to the row itself, which makes a parentless automated review a standalone
// campaign. An explicitly declared root remains authoritative and is validated when the campaign is built.
export const sessionCampaignIdentityForRow = (row: SessionPresentationRow) => {
  const declaredSourceSessionId = row.source?.sourceSessionId ?? null;
  const declaredRootSourceSessionId = row.source?.rootSourceSessionId ?? null;
  const sourceSessionId = declaredSourceSessionId ?? row.rowId;
  const rootSourceSessionId = declaredRootSourceSessionId ?? declaredSourceSessionId ?? row.rowId;
  return {
    campaignKey: sessionCampaignKeyFor(row, rootSourceSessionId),
    rootSourceSessionId,
    sourceSessionId,
  };
};

const sumNullable = (
  rows: SessionPresentationRow[],
  value: (row: SessionPresentationRow) => number | null | undefined,
): number | null => {
  let present = false;
  let total = 0;
  for (const row of rows) {
    const next = value(row);
    if (next == null) {
      continue;
    }
    present = true;
    total += next;
  }
  return present ? total : null;
};

const campaignRootFromRows = (rows: SessionPresentationRow[]): SessionPresentationRow | undefined =>
  rows.find((row) => {
    const sourceSessionId = row.source?.sourceSessionId;
    return Boolean(sourceSessionId && sourceSessionId === row.source?.rootSourceSessionId);
  });

/**
 * The root duration represents the orchestrator's active work. Child
 * rollout spans overlap the root and each other, so summing them inflates the
 * campaign duration.
 */
export const buildSessionCampaignTotals = (
  rows: SessionPresentationRow[],
  campaignRoot = campaignRootFromRows(rows),
): SessionCampaignTotals => {
  const priceMeasurement = combineApiPriceMeasurements(rows.map(usageRowApiPriceMeasurement));
  return {
    // Unknown stays unknown (null); a sum of known and unknown members is a known subtotal (ADR 0016).
    actualCost: sumNullable(rows, (row) => row.costActual),
    actualUnknownCount: rows.filter((row) => row.costActual == null).length,
    cacheRead: rows.reduce((sum, row) => sum + row.tokCr, 0),
    cacheWrite: rows.reduce((sum, row) => sum + row.tokCw, 0),
    calls: rows.reduce((sum, row) => sum + row.calls, 0),
    costKnown: priceMeasurement.state !== 'partially measured',
    costQuota: sumNullable(rows, (row) => row.costQuota),
    durationMs: campaignRoot?.durationMs ?? null,
    freshTokens: rows.reduce((sum, row) => sum + row.freshTokens, 0),
    lineDelta: sumNullable(rows, (row) => row.lineDelta),
    linesAdded: sumNullable(rows, (row) => row.linesAdded),
    linesDeleted: sumNullable(rows, (row) => row.linesDeleted),
    priceMeasurement,
    quotaDeclared: rows.some((row) => Object.hasOwn(row, 'costQuota')),
    quotaUnknownCount: rows.filter((row) => row.costQuota == null).length,
    rtkCommandCount: rows.reduce((sum, row) => sum + (row.rtkCommandCount ?? 0), 0),
    rtkInputTokens: rows.reduce((sum, row) => sum + (row.rtkInputTokens ?? 0), 0),
    rtkOutputTokens: rows.reduce((sum, row) => sum + (row.rtkOutputTokens ?? 0), 0),
    rtkSavedTokens: rows.reduce((sum, row) => sum + (row.rtkSavedTokens ?? 0), 0),
    tokenTotal: rows.reduce((sum, row) => sum + row.tokenTotal, 0),
    tokIn: rows.reduce((sum, row) => sum + row.tokIn, 0),
    tokOut: rows.reduce((sum, row) => sum + row.tokOut, 0),
    tools: rows.reduce((sum, row) => sum + row.tools, 0),
    totalCost: priceMeasurement.knownCost,
    turns: rows.reduce((sum, row) => sum + row.turns, 0),
  };
};

interface HiddenCampaign {
  root: SessionPresentationRow;
  rows: SessionPresentationRow[];
}

/** Resolve every root before applying visibility. Only a children read needs to retain hidden groups. */
const campaignViews = (
  allRows: SessionPresentationRow[],
  visibleIds: ReadonlySet<string>,
  hidden?: Map<string, HiddenCampaign>,
): SessionCampaignView[] => {
  const groups = new Map<string, SessionPresentationRow[]>();
  for (const row of allRows) {
    const identity = sessionCampaignIdentityForRow(row);
    const group = groups.get(identity.campaignKey) ?? [];
    group.push(row);
    groups.set(identity.campaignKey, group);
  }

  const campaigns: SessionCampaignView[] = [];
  for (const [campaignKey, rows] of groups) {
    const firstIdentity = sessionCampaignIdentityForRow(rows[0]!);
    const root =
      rows.find(
        (row) =>
          row.source?.sourceSessionId === firstIdentity.rootSourceSessionId ||
          (!row.source?.sourceSessionId && row.rowId === firstIdentity.rootSourceSessionId),
      ) ?? (rows.some((row) => row.origin === 'classifier') ? undefined : rows[0]);
    if (!root) {
      throw new Error(`Classifier campaign ${campaignKey} has no resolvable parent session`);
    }
    const matchedRows = rows.filter((row) => visibleIds.has(row.rowId));
    if (matchedRows.length === 0) {
      hidden?.set(campaignKey, { root, rows });
      continue;
    }
    const allChildren = rows.filter((row) => row !== root);
    // A parentless automated review is the campaign root itself, not a
    // classifier child to roll up into its own totals a second time.
    const allClassifiers = rows.filter((row) => row !== root && row.origin === 'classifier');
    const visibleIdsWithClassifierRollup = new Set([...matchedRows, ...allClassifiers].map((row) => row.rowId));
    const visibleRowsForTotals = rows.filter((row) => visibleIdsWithClassifierRollup.has(row.rowId));
    const visibleChildren = allChildren.filter((row) => visibleIdsWithClassifierRollup.has(row.rowId));
    campaigns.push({
      allChildren,
      allClassifiers,
      allRows: rows,
      allTotals: buildSessionCampaignTotals(rows, root),
      campaignKey,
      matchedRows,
      root,
      rootSourceSessionId: firstIdentity.rootSourceSessionId,
      totalCount: rows.length,
      visibleChildren,
      visibleCount: matchedRows.length,
      visibleRows: visibleRowsForTotals,
      visibleTotals: buildSessionCampaignTotals(visibleRowsForTotals, root),
    });
  }
  return campaigns;
};

export const buildSessionCampaignViews = (
  allRows: SessionPresentationRow[],
  visibleRows: SessionPresentationRow[],
): SessionCampaignView[] => campaignViews(allRows, new Set(visibleRows.map((row) => row.rowId)));

export const sessionCampaignChildren = (
  allRows: SessionPresentationRow[],
  visibleRows: SessionPresentationRow[],
  campaignKey: string,
  sorting: readonly { desc: boolean; id: string }[],
) => {
  const visibleIds = new Set(visibleRows.map((row) => row.rowId));
  const hidden = new Map<string, HiddenCampaign>();
  const campaigns = campaignViews(allRows, visibleIds, hidden);
  // Children reads also validate totals for hidden campaigns, after checking the matching campaigns.
  // An empty page can still identify its root without projecting the entire revision a second time.
  for (const group of hidden.values()) {
    buildSessionCampaignTotals(group.rows, group.root);
  }
  const campaign = campaigns.find((candidate) => candidate.campaignKey === campaignKey);
  if (!campaign) {
    return {
      children: [],
      root: hidden.get(campaignKey)?.root ?? null,
      sessionCount: 0,
    };
  }
  return {
    children: buildSortedSessionPresentationRows(campaign.visibleChildren, sorting),
    root: campaign.root,
    sessionCount: campaign.allChildren.filter((row) => visibleIds.has(row.rowId)).length,
  };
};

export interface SessionCampaignTimelineIdentity {
  key: string;
  label: string;
}

export const buildSessionCampaignTimelineIdentities = (
  rows: SessionPresentationRow[],
): ReadonlyMap<string, SessionCampaignTimelineIdentity> => {
  const identities = new Map<string, SessionCampaignTimelineIdentity>();
  for (const row of rows) {
    identities.set(row.rowId, { key: `session:${row.rowId}`, label: row.sessionLabel });
  }
  for (const campaign of buildSessionCampaignViews(rows, rows)) {
    const identity = { key: `campaign:${campaign.campaignKey}`, label: campaign.root.sessionLabel };
    for (const row of campaign.allRows) {
      identities.set(row.rowId, identity);
    }
  }
  return identities;
};

const campaignSortValue = (campaign: SessionCampaignView, columnId: SessionSortField): number | string => {
  const { matchedRows, root, visibleRows, visibleTotals: totals } = campaign;
  switch (columnId) {
    case 'date':
      return Math.max(...matchedRows.map((row) => row.sortDate));
    case 'tokIn':
      return totals.tokIn;
    case 'tokOut':
      return totals.tokOut;
    case 'cache':
      return totals.cacheRead;
    case 'tokCw':
      return totals.cacheWrite;
    case 'fresh':
      return totals.freshTokens;
    case 'total':
      return totals.tokenTotal;
    case 'rtkSaved':
      return totals.rtkInputTokens ? (totals.rtkSavedTokens / totals.rtkInputTokens) * 100 : 0;
    case 'cost':
      return totals.costKnown || totals.totalCost > 0 ? totals.totalCost : Number.NEGATIVE_INFINITY;
    // An unknown campaign value sorts like an unknown child value (`sortValueForSessionColumn`).
    case 'actual':
      return totals.actualCost ?? Number.NEGATIVE_INFINITY;
    case 'quota':
      return totals.costQuota ?? 0;
    case 'duration':
      return totals.durationMs ?? 0;
    case 'calls':
      return totals.calls;
    case 'turns':
      return totals.turns;
    case 'tools':
      return totals.tools;
    case 'lines':
      return totals.lineDelta ?? 0;
    case 'subagent':
      return visibleRows.some((row) => row.subagent) ? 1 : 0;
    case 'partial':
      return visibleRows.some((row) => row.partial) ? 1 : 0;
    case 'ambiguous':
      return visibleRows.some((row) => row.ambiguous) ? 1 : 0;
    default:
      return sortValueForSessionColumn(root, columnId);
  }
};

const compareCampaignItems = compareBySessionColumns<SessionCampaignTableItem>(
  (item, id) => campaignSortValue(item.campaign, id),
  (item) => `campaign:${item.campaign.campaignKey}`,
);

export const buildSessionCampaignTableItems = (
  allRows: SessionPresentationRow[],
  visibleRows: SessionPresentationRow[],
  sorting: readonly { desc: boolean; id: string }[],
  preparedCampaigns?: SessionCampaignView[],
): SessionCampaignTableItem[] => {
  const campaigns = preparedCampaigns ?? buildSessionCampaignViews(allRows, visibleRows);
  const campaignByKey = new Map(campaigns.map((campaign) => [campaign.campaignKey, campaign]));
  const emittedCampaigns = new Set<string>();
  const items: SessionCampaignTableItem[] = [];

  for (const row of visibleRows) {
    const identity = sessionCampaignIdentityForRow(row);
    const campaign = campaignByKey.get(identity.campaignKey);
    if (campaign && !emittedCampaigns.has(campaign.campaignKey)) {
      emittedCampaigns.add(campaign.campaignKey);
      items.push({ campaign, children: campaign.visibleChildren, kind: 'campaign', row: campaign.root });
    }
  }
  for (const campaign of campaigns) {
    if (!emittedCampaigns.has(campaign.campaignKey)) {
      emittedCampaigns.add(campaign.campaignKey);
      items.push({ campaign, children: campaign.visibleChildren, kind: 'campaign', row: campaign.root });
    }
  }
  return items.sort(compareCampaignItems(sorting));
};

/**
 * A campaign row's actual cost and subscription value. Unknown stays `null`; a known subtotal that
 * left members out carries their count, so it presents as a lower bound (ADR 0016). Subscription
 * value is declared only when a contributing member declares it, as on session rows (only the
 * Cursor export does). Exported so the SQLite projection emits exactly the same keys (ADR 0018).
 */
export const sessionCampaignCostFields = (
  totals: Pick<
    SessionCampaignTotals,
    'actualCost' | 'actualUnknownCount' | 'costQuota' | 'quotaDeclared' | 'quotaUnknownCount'
  >,
): Pick<
  SessionPresentationRow,
  'campaignActualUnknownCount' | 'campaignQuotaUnknownCount' | 'costActual' | 'costQuota'
> => ({
  costActual: totals.actualCost,
  ...(totals.actualCost !== null && totals.actualUnknownCount > 0
    ? { campaignActualUnknownCount: totals.actualUnknownCount }
    : {}),
  ...(totals.quotaDeclared ? { costQuota: totals.costQuota } : {}),
  ...(totals.costQuota !== null && totals.quotaUnknownCount > 0
    ? { campaignQuotaUnknownCount: totals.quotaUnknownCount }
    : {}),
});

export const sessionCampaignDisplayRow = (
  campaign: SessionCampaignView,
  sorting: readonly { desc: boolean; id: string }[],
  includeChildren = true,
): SessionPresentationRow => {
  const totals = campaign.visibleTotals;
  const rootWithoutModelAttribution = { ...campaign.root };
  Reflect.deleteProperty(rootWithoutModelAttribution, 'modelSegments');
  // The campaign declares its own subscription value (`sessionCampaignCostFields`), never the root's.
  Reflect.deleteProperty(rootWithoutModelAttribution, 'costQuota');
  const latestVisibleRow = campaign.matchedRows.reduce(
    (latest, row) => (row.sortDate > latest.sortDate ? row : latest),
    campaign.matchedRows[0] ?? campaign.root,
  );
  return {
    ...rootWithoutModelAttribution,
    activeDate: latestVisibleRow.activeDate,
    activeTime: latestVisibleRow.activeTime,
    ambiguous: campaign.visibleRows.some((row) => row.ambiguous),
    campaignClassifierCount: campaign.allClassifiers.length,
    campaignClassifierFreshTokens: campaign.allClassifiers.reduce((sum, row) => sum + row.freshTokens, 0),
    campaignKey: campaign.campaignKey,
    campaignTotalCount: campaign.totalCount,
    campaignVisibleCount: campaign.visibleCount,
    calls: totals.calls,
    ...(includeChildren ? { children: buildSortedSessionPresentationRows(campaign.visibleChildren, sorting) } : {}),
    ...sessionCampaignCostFields(totals),
    costApprox: totals.totalCost,
    costKnown: totals.costKnown,
    durationMs: totals.durationMs,
    freshTokens: totals.freshTokens,
    lineDelta: totals.lineDelta,
    linesAdded: totals.linesAdded,
    linesDeleted: totals.linesDeleted,
    // The latest child only controls campaign recency; model identity remains
    // representative of the root orchestrator session.
    model: campaign.root.model,
    modelKey: campaign.root.modelKey,
    modelLabel: campaign.root.modelLabel,
    partial: campaign.visibleRows.some((row) => row.partial),
    priceMeasurement: totals.priceMeasurement,
    rtkCommandCount: totals.rtkCommandCount,
    rtkInputTokens: totals.rtkInputTokens,
    rtkOutputTokens: totals.rtkOutputTokens,
    rtkSavedTokens: totals.rtkSavedTokens,
    sessionLabel: campaign.root.sessionLabel,
    sortDate: latestVisibleRow.sortDate,
    sortModel: campaign.root.sortModel,
    tokCr: totals.cacheRead,
    tokCw: totals.cacheWrite,
    tokenTotal: totals.tokenTotal,
    tokIn: totals.tokIn,
    tokOut: totals.tokOut,
    tools: totals.tools,
    turns: totals.turns,
    usageUnavailable: campaign.visibleRows.every((row) => row.usageUnavailable),
  };
};

export const campaignBadgeLabelForSessionRow = (row: SessionPresentationRow): string | null => {
  if (!row.campaignKey || row.campaignTotalCount == null || row.campaignVisibleCount == null) {
    return null;
  }
  // A one-session campaign is just a session; the qualifier only earns its
  // place when there are members to qualify. A filtered campaign says how
  // many of its members the current filters show.
  if (row.campaignTotalCount <= 1) {
    return null;
  }
  const count =
    row.campaignVisibleCount < row.campaignTotalCount
      ? `${row.campaignVisibleCount} of ${row.campaignTotalCount}`
      : `${row.campaignVisibleCount}`;
  return `Campaign · ${count} sessions`;
};

export const classifierRollupLabelForSessionRow = (row: SessionPresentationRow): string | null => {
  const count = row.campaignClassifierCount ?? 0;
  return count > 0 ? `+ ${count} automated ${count === 1 ? 'review' : 'reviews'}` : null;
};
