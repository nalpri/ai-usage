import { compareAnalyticsKeys, groupAnalytics, processedTokensForAnalytics } from './analytics';
import {
  analyticsInput,
  buildFocusedReportSummary,
  harnessKey,
  measuredModelGroups,
  measuredSessionGroups,
} from './focused-report-aggregates';
import { type CampaignMembership, campaignMembership, unmeasuredSessionsIn } from './focused-report-coverage';
import {
  type FocusedBreakdownGroup,
  type FocusedCalendarHeatmap,
  type FocusedDayAggregate,
  type FocusedExecutiveGroup,
  type FocusedExecutiveOverview,
  type FocusedHeatDay,
  type FocusedOverviewRecords,
  type FocusedOverviewRequest,
  type FocusedOverviewResult,
  type FocusedOverviewSessionItem,
  type FocusedPunchcard,
  type FocusedPunchcardAggregate,
  type FocusedReportQueryScope,
  type FocusedReportSummary,
  type FocusedReportSupport,
  type FocusedSessionShape,
  MAX_EXECUTIVE_GROUPS,
  OTHER_EXECUTIVE_GROUP_KEY,
} from './focused-report-model';
import { matchesFocusedReportQuery, prepareOverviewRequest } from './focused-report-requests';
import {
  buildFocusedDateDomain,
  buildFocusedTimeline,
  dateKey,
  shiftDays,
  startOfDay,
} from './focused-report-timeline';
import { apiPriceMeasurement, combineApiPriceMeasurements } from './provenance';
import type { SerializedRow } from './report-data';
import {
  buildSessionCampaignViews,
  enrichSessionPresentationRow,
  localTimeCellForTimestamp,
  type SessionPresentationRow,
  sessionCampaignDisplayRow,
} from './session-query';
import { usageRowApiPriceMeasurement } from './usage-row';

const focusedExecutiveGroupFromBreakdown = (group: FocusedBreakdownGroup): FocusedExecutiveGroup => ({
  key: group.key,
  label: group.key,
  priceMeasurement: group.priceMeasurement,
  processedTokens: processedTokensForAnalytics(group),
  sessions: group.sessions,
  total: group.priceMeasurement.knownCost,
  unmeasuredSessions: group.unmeasuredSessions,
});

const unusedExecutiveGroupKey = (groups: readonly FocusedExecutiveGroup[]): string => {
  const keys = new Set(groups.map(({ key: groupKey }) => groupKey));
  let key = OTHER_EXECUTIVE_GROUP_KEY;
  while (keys.has(key)) {
    key = `_${key}`;
  }
  return key;
};

export const buildFocusedExecutiveGroups = (
  groups: readonly FocusedExecutiveGroup[],
  aggregateRemainder: boolean,
): FocusedExecutiveGroup[] => {
  const ranked = [...groups].sort(
    (left, right) => right.total - left.total || compareAnalyticsKeys(left.key, right.key),
  );
  if (ranked.length <= MAX_EXECUTIVE_GROUPS) {
    return ranked;
  }
  if (!aggregateRemainder) {
    return ranked.slice(0, MAX_EXECUTIVE_GROUPS);
  }
  const retained = ranked.slice(0, MAX_EXECUTIVE_GROUPS - 1);
  const remainder = ranked.slice(MAX_EXECUTIVE_GROUPS - 1);
  const priceMeasurement = combineApiPriceMeasurements(remainder.map((group) => group.priceMeasurement));
  return [
    ...retained,
    {
      key: unusedExecutiveGroupKey(ranked),
      label: 'Other',
      priceMeasurement,
      processedTokens: remainder.reduce((total, group) => total + group.processedTokens, 0),
      sessions: remainder.reduce((total, group) => total + group.sessions, 0),
      total: priceMeasurement.knownCost,
      // The sum of its groups' counts: exact for harnesses, whose forks share their root's group.
      unmeasuredSessions: remainder.reduce((total, group) => total + group.unmeasuredSessions, 0),
    },
  ];
};

const buildFocusedExecutiveOverview = (
  rows: readonly SessionPresentationRow[],
  membership: CampaignMembership,
): FocusedExecutiveOverview => {
  const knownCost = rows.reduce((total, row) => total + usageRowApiPriceMeasurement(row).knownCost, 0);
  return {
    harnesses: buildFocusedExecutiveGroups(
      measuredSessionGroups(
        groupAnalytics(rows, analyticsInput, harnessKey, knownCost),
        rows,
        harnessKey,
        membership,
      ).map(focusedExecutiveGroupFromBreakdown),
      true,
    ),
    models: buildFocusedExecutiveGroups(
      measuredModelGroups(rows, membership).map(focusedExecutiveGroupFromBreakdown),
      false,
    ),
  };
};

const aggregateHeatmapDays = (aggregates: readonly FocusedDayAggregate[]) => {
  const byDay = new Map<string, Omit<FocusedDayAggregate, 'time'>>();
  let minTime = Number.POSITIVE_INFINITY;
  let maxTime = Number.NEGATIVE_INFINITY;
  for (const aggregate of aggregates) {
    minTime = Math.min(minTime, aggregate.time);
    maxTime = Math.max(maxTime, aggregate.time);
    const key = dateKey(startOfDay(new Date(aggregate.time)));
    const entry = byDay.get(key) ?? {
      cost: 0,
      priceMeasurement: apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 0 }),
      sessions: 0,
    };
    entry.cost += aggregate.cost;
    entry.priceMeasurement = combineApiPriceMeasurements([entry.priceMeasurement, aggregate.priceMeasurement]);
    entry.sessions += aggregate.sessions;
    if (aggregate.unmeasuredSessions !== undefined) {
      entry.unmeasuredSessions = (entry.unmeasuredSessions ?? 0) + aggregate.unmeasuredSessions;
    }
    byDay.set(key, entry);
  }
  return { byDay, minTime, maxTime };
};

export const buildFocusedHeatmapFromAggregates = (
  aggregates: readonly FocusedDayAggregate[],
  now = new Date(),
): FocusedCalendarHeatmap | null => {
  const { byDay, minTime, maxTime } = aggregateHeatmapDays(aggregates);
  if (byDay.size === 0) {
    return null;
  }
  const last = startOfDay(new Date(maxTime));
  let first = startOfDay(new Date(minTime));
  if ((last.getTime() - first.getTime()) / 86_400_000 > 730) {
    first = shiftDays(last, -730);
  }
  const gridStart = shiftDays(first, -((first.getDay() + 6) % 7));
  const sorted = [...byDay.values()].map(({ sessions }) => sessions).sort((left, right) => left - right);
  const quantile = (fraction: number): number =>
    sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ?? 0;
  const thresholds = [quantile(0.25), quantile(0.5), quantile(0.75)];
  const weeks: FocusedCalendarHeatmap['weeks'] = [];
  const monthLabels: string[] = [];
  let previousMonth = -1;
  let labelledYear: number | null = null;
  const daysForWeek = (cursor: Date): (FocusedHeatDay | null)[] => {
    const days: (FocusedHeatDay | null)[] = [];
    for (let offset = 0; offset < 7; offset++) {
      const date = shiftDays(cursor, offset);
      if (date < first || date > last) {
        days.push(null);
        continue;
      }
      const entry = byDay.get(dateKey(date));
      const sessions = entry?.sessions ?? 0;
      days.push({
        cost: entry?.cost ?? 0,
        ...(entry?.unmeasuredSessions === undefined ? {} : { unmeasuredSessions: entry.unmeasuredSessions }),
        date: date.toISOString(),
        level: sessions <= 0 ? 0 : 1 + thresholds.filter((threshold) => sessions > threshold).length,
        priceMeasurement:
          entry?.priceMeasurement ?? apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 0 }),
        sessions,
      });
    }
    return days;
  };
  for (let cursor = gridStart; cursor <= last; cursor = shiftDays(cursor, 7)) {
    weeks.push({ days: daysForWeek(cursor) });
    const month = cursor.getMonth();
    if (month === previousMonth) {
      monthLabels.push('');
    } else {
      const year = cursor.getFullYear();
      const monthName = cursor.toLocaleDateString('en', { month: 'short' });
      // The first label and the first label of every new year carry the year: "Jun '25 … Jan '26".
      monthLabels.push(year === labelledYear ? monthName : `${monthName} '${String(year).slice(-2)}`);
      labelledYear = year;
    }
    previousMonth = month;
  }
  return { monthLabels, todayKey: dateKey(startOfDay(now)), weeks };
};

// Overview campaign items carry the same aggregate row the Sessions page
// serves, so a row can never disagree with the drawer it opens.
const OVERVIEW_ITEM_SORT = [{ desc: true, id: 'date' }] as const;

const overviewSessionItems = (
  rows: readonly SessionPresentationRow[],
  campaigns: ReturnType<typeof buildSessionCampaignViews>,
  membership: CampaignMembership,
): FocusedOverviewSessionItem[] => {
  const campaignRows = new Set(campaigns.flatMap((campaign) => campaign.visibleRows.map((row) => row.rowId)));
  return [
    ...campaigns.map(
      (campaign): FocusedOverviewSessionItem => ({
        costApprox: campaign.visibleTotals.totalCost,
        costKnown: campaign.visibleTotals.costKnown,
        durationMs: campaign.visibleTotals.durationMs,
        harness: campaign.root.harness,
        kind: 'campaign',
        label: campaign.root.sessionLabel,
        row: sessionCampaignDisplayRow(campaign, OVERVIEW_ITEM_SORT, false),
        sessionCount: campaign.visibleCount,
        unmeasuredSessions: unmeasuredSessionsIn(campaign.matchedRows, membership),
      }),
    ),
    ...rows
      .filter((row) => !campaignRows.has(row.rowId))
      .map(
        (row): FocusedOverviewSessionItem => ({
          costApprox: row.costApprox,
          costKnown: row.costKnown,
          durationMs: row.durationMs,
          harness: row.harness,
          kind: 'session',
          label: row.sessionLabel,
          row,
          sessionCount: 1,
          unmeasuredSessions: row.usageUnavailable === true ? 1 : 0,
        }),
      ),
  ];
};

const DURATION_TICKS = [
  { label: '1m', value: 60_000 },
  { label: '10m', value: 600_000 },
  { label: '1h', value: 3_600_000 },
  { label: '4h', value: 14_400_000 },
];
const COST_TICKS = [
  { label: '$0.01', value: 0.01 },
  { label: '$0.10', value: 0.1 },
  { label: '$1', value: 1 },
  { label: '$10', value: 10 },
  { label: '$100', value: 100 },
];

const buildSessionShape = (items: FocusedOverviewSessionItem[]): FocusedSessionShape | null => {
  const timed = items.filter(
    (item): item is FocusedOverviewSessionItem & { durationMs: number } =>
      item.costKnown && item.durationMs !== null && item.durationMs > 0 && item.costApprox > 0,
  );
  if (timed.length < 3) {
    return null;
  }
  const xMin = Math.min(...timed.map((item) => item.durationMs));
  const xMax = Math.max(...timed.map((item) => item.durationMs));
  const yMin = Math.min(...timed.map((item) => item.costApprox));
  const yMax = Math.max(...timed.map((item) => item.costApprox));
  const xLo = Math.log10(xMin) - 0.08;
  const xHi = Math.log10(xMax) + 0.08;
  const yLo = Math.log10(yMin) - 0.12;
  const yHi = Math.log10(yMax) + 0.12;
  const normalizedX = (item: FocusedOverviewSessionItem & { durationMs: number }): number =>
    (Math.log10(item.durationMs) - xLo) / Math.max(1e-9, xHi - xLo);
  const normalizedY = (item: FocusedOverviewSessionItem & { durationMs: number }): number =>
    (Math.log10(item.costApprox) - yLo) / Math.max(1e-9, yHi - yLo);
  const score = (item: FocusedOverviewSessionItem & { durationMs: number }): number =>
    normalizedX(item) + normalizedY(item);
  const harnesses = [...new Set(timed.map((item) => item.harness))];
  const binsPerHarness = Math.max(1, Math.floor(240 / Math.max(1, harnesses.length)));
  const columns = Math.max(1, Math.floor(Math.sqrt(binsPerHarness * 1.6)));
  const rows = Math.max(1, Math.floor(binsPerHarness / columns));
  const bins = new Map<string, { count: number; representative: (typeof timed)[number] }>();
  for (const item of timed) {
    const column = Math.min(columns - 1, Math.max(0, Math.floor(normalizedX(item) * columns)));
    const row = Math.min(rows - 1, Math.max(0, Math.floor(normalizedY(item) * rows)));
    const key = `${item.harness}:${column}:${row}`;
    const bin = bins.get(key);
    if (bin) {
      bin.count += item.sessionCount;
      if (score(item) > score(bin.representative)) {
        bin.representative = item;
      }
    } else {
      bins.set(key, { count: item.sessionCount, representative: item });
    }
  }
  const rankings = [
    [...timed].sort((left, right) => right.costApprox - left.costApprox || right.durationMs - left.durationMs),
    [...timed].sort((left, right) => right.durationMs - left.durationMs || right.costApprox - left.costApprox),
    [...timed].sort((left, right) => score(right) - score(left) || right.costApprox - left.costApprox),
  ];
  const outliers: (typeof timed)[number][] = [];
  const selected = new Set<string>();
  for (let rank = 0; outliers.length < 6 && rank < timed.length; rank++) {
    for (const ranking of rankings) {
      const item = ranking[rank];
      if (item && !selected.has(item.row.rowId)) {
        selected.add(item.row.rowId);
        outliers.push(item);
        if (outliers.length === 6) {
          break;
        }
      }
    }
  }
  const harnessSummaries = harnesses
    .map((harness) => {
      const itemsForHarness = timed.filter((item) => item.harness === harness);
      return {
        costMax: Math.max(...itemsForHarness.map((item) => item.costApprox)),
        costMin: Math.min(...itemsForHarness.map((item) => item.costApprox)),
        durationMax: Math.max(...itemsForHarness.map((item) => item.durationMs)),
        durationMin: Math.min(...itemsForHarness.map((item) => item.durationMs)),
        groups: itemsForHarness.length,
        harness,
        sessions: itemsForHarness.reduce((sum, item) => sum + item.sessionCount, 0),
      };
    })
    .sort((left, right) => right.sessions - left.sessions || left.harness.localeCompare(right.harness));
  return {
    harnessSummaries,
    harnesses,
    outliers,
    points: [...bins.values()].map(({ count, representative }) => ({ ...representative, aggregateCount: count })),
    totalPoints: timed.reduce((sum, item) => sum + item.sessionCount, 0),
    xDomain: { max: xHi, min: xLo },
    xTicks: DURATION_TICKS.filter((tick) => tick.value >= xMin && tick.value <= xMax),
    yDomain: { max: yHi, min: yLo },
    yTicks: COST_TICKS.filter((tick) => tick.value >= yMin && tick.value <= yMax),
  };
};

export const buildFocusedPunchcardFromAggregates = (
  aggregates: readonly FocusedPunchcardAggregate[],
): FocusedPunchcard | null => {
  const cells = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => ({ cost: 0, sessions: 0 })));
  let maxSessions = 0;
  for (const aggregate of aggregates) {
    const cell = cells[aggregate.day]?.[aggregate.hour];
    if (cell) {
      cell.sessions += aggregate.sessions;
      cell.cost += aggregate.cost;
      maxSessions = Math.max(maxSessions, cell.sessions);
    }
  }
  return maxSessions > 0 ? { cells, maxSessions } : null;
};

const buildPunchcard = (
  rows: readonly SessionPresentationRow[],
  timeZone: string,
  membership?: CampaignMembership,
): FocusedPunchcard | null => {
  const byHour = new Map<number, SessionPresentationRow[]>();
  const aggregates: FocusedPunchcardAggregate[] = [];
  for (const row of rows) {
    if (row.activeTime === null) {
      continue;
    }
    const { weekday: day, hour } = localTimeCellForTimestamp(row.activeTime, timeZone);
    aggregates.push({ cost: row.costKnown ? row.costApprox : 0, day, hour, sessions: 1 });
    if (membership) {
      const key = day * 24 + hour;
      const group = byHour.get(key) ?? [];
      group.push(row);
      byHour.set(key, group);
    }
  }
  const result = buildFocusedPunchcardFromAggregates(aggregates);
  if (membership && result) {
    for (const [index, group] of byHour) {
      const cell = result.cells[Math.floor(index / 24)]![index % 24]!;
      cell.priceMeasurement = combineApiPriceMeasurements(group.map(usageRowApiPriceMeasurement));
      cell.cost = cell.priceMeasurement.knownCost;
      cell.unmeasuredSessions = unmeasuredSessionsIn(group, membership);
    }
  }
  return result;
};

type FocusedRecordCandidate = FocusedOverviewSessionItem | SessionPresentationRow;

const focusedOverviewRecordItem = (candidate: FocusedRecordCandidate | null): FocusedOverviewSessionItem | null => {
  if (candidate === null) {
    return null;
  }
  if ('kind' in candidate) {
    return candidate;
  }
  return {
    costApprox: candidate.costApprox,
    costKnown: candidate.costKnown,
    durationMs: candidate.durationMs,
    harness: candidate.harness,
    kind: 'session',
    label: candidate.sessionLabel,
    row: candidate,
    sessionCount: 1,
    unmeasuredSessions: candidate.usageUnavailable === true ? 1 : 0,
  };
};

export const buildFocusedRecordsFromAggregates = (
  topCostCandidate: FocusedRecordCandidate | null,
  longestCandidate: FocusedRecordCandidate | null,
  visibleDays: readonly FocusedDayAggregate[],
  timelineDays: readonly FocusedDayAggregate[],
): FocusedOverviewRecords | null => {
  const topCost = focusedOverviewRecordItem(topCostCandidate);
  const longest = focusedOverviewRecordItem(longestCandidate);
  const days = visibleDays.map(({ cost, priceMeasurement, sessions, time, unmeasuredSessions }) => ({
    cost,
    ...(unmeasuredSessions === undefined ? {} : { priceMeasurement, unmeasuredSessions }),
    date: startOfDay(new Date(time)).toISOString(),
    sessions,
  }));
  const busiest = days.reduce<(typeof days)[number] | null>(
    (best, entry) =>
      best === null || entry.cost > best.cost || (entry.cost === best.cost && entry.sessions > best.sessions)
        ? entry
        : best,
    null,
  );
  const streakDays = new Set<string>();
  let lastDay: Date | null = null;
  for (const { time } of timelineDays) {
    const day = startOfDay(new Date(time));
    streakDays.add(dateKey(day));
    if (lastDay === null || day.getTime() > lastDay.getTime()) {
      lastDay = day;
    }
  }
  let streak = 0;
  if (lastDay) {
    for (let cursor = lastDay; streakDays.has(dateKey(cursor)); cursor = shiftDays(cursor, -1)) {
      streak++;
    }
  }
  return topCost || longest || busiest || streak > 0
    ? { busiest, longest, streak, streakEnd: lastDay?.toISOString() ?? null, topCost }
    : null;
};

const dayAggregatesForRows = (
  rows: readonly SessionPresentationRow[],
  membership?: CampaignMembership,
): FocusedDayAggregate[] => {
  const dailyRows = new Map<string, SessionPresentationRow[]>();
  const byDay = new Map<string, FocusedDayAggregate>();
  for (const row of rows) {
    if (row.activeTime === null) {
      continue;
    }
    const day = startOfDay(new Date(row.activeTime));
    const key = dateKey(day);
    const aggregate = byDay.get(key) ?? {
      cost: 0,
      priceMeasurement: apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 0 }),
      sessions: 0,
      time: day.getTime(),
    };
    const priceMeasurement = usageRowApiPriceMeasurement(row);
    aggregate.cost += priceMeasurement.knownCost;
    aggregate.priceMeasurement = combineApiPriceMeasurements([aggregate.priceMeasurement, priceMeasurement]);
    aggregate.sessions += 1;
    byDay.set(key, aggregate);
    if (membership) {
      const group = dailyRows.get(key) ?? [];
      group.push(row);
      dailyRows.set(key, group);
    }
  }
  if (membership) {
    for (const [key, group] of dailyRows) {
      byDay.get(key)!.unmeasuredSessions = unmeasuredSessionsIn(group, membership);
    }
  }
  return [...byDay.values()];
};

const buildRecords = (
  visibleDays: readonly FocusedDayAggregate[],
  timelineDays: readonly FocusedDayAggregate[],
  sessionItems: readonly FocusedOverviewSessionItem[],
): FocusedOverviewRecords | null => {
  const topCost = sessionItems.reduce<FocusedOverviewSessionItem | null>(
    (best, item) => (item.costApprox > 0 && (best === null || item.costApprox > best.costApprox) ? item : best),
    null,
  );
  const longest = sessionItems.reduce<FocusedOverviewSessionItem | null>(
    (best, item) =>
      (item.durationMs ?? 0) > 0 && (best === null || (item.durationMs ?? 0) > (best.durationMs ?? 0)) ? item : best,
    null,
  );
  return buildFocusedRecordsFromAggregates(topCost, longest, visibleDays, timelineDays);
};

const previousPeriodSummary = (
  allRows: SessionPresentationRow[],
  timelineRows: readonly SessionPresentationRow[],
  query: FocusedReportQueryScope,
  generatedAt: string,
): FocusedReportSummary | null => {
  if (!query.range.from) {
    return null;
  }
  const from = Date.parse(query.range.from);
  const to = query.range.to ? Date.parse(query.range.to) : Date.parse(generatedAt);
  const span = Math.max(86_400_000, to - from);
  const rows = timelineRows.filter(
    (row) => row.activeTime !== null && row.activeTime >= from - span && row.activeTime <= from - 1,
  );
  return rows.length > 0
    ? buildFocusedReportSummary(rows, campaignMembership(buildSessionCampaignViews(allRows, rows)))
    : null;
};

export const projectFocusedOverviewFromPresentationRows = (
  allRows: SessionPresentationRow[],
  support: FocusedReportSupport,
  input: FocusedOverviewRequest,
): FocusedOverviewResult => {
  const { request, fingerprint: requestFingerprint } = prepareOverviewRequest(input);
  const timelineQuery = { ...request.query, range: { from: null, to: null } };
  const timelineRows = allRows.filter((row) => matchesFocusedReportQuery(row, timelineQuery, support.timeZone));
  const visible = timelineRows.filter((row) => matchesFocusedReportQuery(row, request.query, support.timeZone));
  const campaigns = buildSessionCampaignViews(allRows, visible);
  const membership = campaignMembership(campaigns);
  const sessionItems = overviewSessionItems(visible, campaigns, membership);
  const sessionShape = request.includeAdvanced ? buildSessionShape(sessionItems) : null;
  const counted = request.includeCounterCoverage ? membership : undefined;
  // The calendar spans filtered history. A measured root outside the selected range may still cover a fork there.
  const historyMembership =
    counted && timelineRows.some((row) => row.usageUnavailable && !membership.has(row.rowId))
      ? campaignMembership(buildSessionCampaignViews(allRows, timelineRows))
      : counted;
  const timelineDays = dayAggregatesForRows(timelineRows, historyMembership);
  const visibleDays = timelineRows.length === visible.length ? timelineDays : dayAggregatesForRows(visible, counted);
  const punchcard = request.includeAdvanced ? buildPunchcard(visible, support.timeZone, counted) : null;
  const availableAnalyses = [
    ...(sessionShape ? ['Duration/value patterns'] : []),
    ...(punchcard ? ['weekly/hourly activity'] : []),
  ];
  const analysisSummary = availableAnalyses.join(' and ');
  return {
    dateDomain: buildFocusedDateDomain(
      timelineRows.flatMap((row) => (row.activeTime === null ? [] : [row.activeTime])),
    ),
    metadata: {
      filters: support.filters,
      generatedAt: support.generatedAt,
      omittedRows: support.omittedRows,
      timeZone: support.timeZone,
    },
    requestFingerprint,
    revision: request.query.revision,
    summary: buildFocusedReportSummary(visible, membership, request.includeCounterCoverage),
    timeline: buildFocusedTimeline(timelineRows, request.timeline, allRows, request.query.range),
    view: {
      advancedSummary:
        availableAnalyses.length === 0
          ? null
          : {
              hasPunchcard: punchcard !== null,
              hasSessionShape: sessionShape !== null,
              summary: `${analysisSummary.charAt(0).toUpperCase()}${analysisSummary.slice(1)} · ${visible.length} ${visible.length === 1 ? 'session' : 'sessions'}`,
            },
      executive: buildFocusedExecutiveOverview(visible, membership),
      heatmap: buildFocusedHeatmapFromAggregates(timelineDays),
      previousSummary: previousPeriodSummary(allRows, timelineRows, request.query, support.generatedAt),
      punchcard,
      records: buildRecords(visibleDays, timelineDays, sessionItems),
      sessionShape,
      topSessions: sessionItems
        .filter((item) => item.costApprox > 0)
        .sort((left, right) => right.costApprox - left.costApprox)
        .slice(0, 5),
    },
  };
};

export const projectFocusedOverview = (
  rows: SerializedRow[],
  support: FocusedReportSupport,
  input: FocusedOverviewRequest,
): FocusedOverviewResult =>
  projectFocusedOverviewFromPresentationRows(rows.map(enrichSessionPresentationRow), support, input);
