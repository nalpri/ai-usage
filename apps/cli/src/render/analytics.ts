import { type AnalyticsGroup, calculateAnalytics, groupApiPriceMeasurements } from '@ai-usage/report-core/analytics';
import { unmeasuredSessionCounter } from '@ai-usage/report-core/focused-report-query';
import { combineApiPriceMeasurements } from '@ai-usage/report-core/provenance';
import { serializeUsageRow } from '@ai-usage/report-core/report-data';
import { enrichSessionPresentationRow } from '@ai-usage/report-core/session-query';
import type { Row } from '@ai-usage/report-core/types';
import { usageRowApiPriceMeasurement } from '@ai-usage/report-core/usage-row';
import { clr, harnessColor, id } from './colors';
import { fmtDur, fmtNum, pad, trunc } from './format';

/**
 * The web's three API-value states (`report-value.ts`): exact, a known subtotal shown as a lower
 * bound when the price measurement is partial (a session has tokens on a model without a price,
 * ADR 0018), and unknown when nothing of it is priced.
 */
const apiValueText = (knownCost: number, includesUnpriced: boolean): string => {
  if (!includesUnpriced) {
    return `$${knownCost.toFixed(2)}`;
  }
  return knownCost > 0 ? `≥ $${knownCost.toFixed(2)}` : '–';
};

/** The ADR 0118 sentence for `missing` of `sessions` without token counters, as the web report words it. */
const sessionsWithoutTokenCountersText = (missing: number, sessions: number): string =>
  `${fmtNum(missing)} of ${fmtNum(sessions)} sessions without token counters`;

/** One dim line per group with sessions without token counters, under its table: `  Claude: 2 of 9 …`. */
const missingCounterLines = (groups: readonly AnalyticsGroup[], unmeasured: ReadonlyMap<string, number>): string[] =>
  groups.flatMap((group) => {
    const missing = unmeasured.get(group.key) ?? 0;
    if (missing === 0) {
      return [];
    }
    return [clr.dim(`  ${group.key}: ${sessionsWithoutTokenCountersText(missing, group.sessions)}`)];
  });

/** Whether a group's API value is a lower bound: its price measurement is partial. */
type GroupPartiallyMeasured = (group: AnalyticsGroup) => boolean;

/** Reads a group's partial price from the measurements of its rows, keyed as the group is. */
const measuredBy =
  (measurements: ReadonlyMap<string, { state: string }>): GroupPartiallyMeasured =>
  (group) => {
    const measurement = measurements.get(group.key);
    if (measurement === undefined) {
      throw new Error(`No price measurement for analytics group ${group.key}`);
    }
    return measurement.state === 'partially measured';
  };

// A model group counts a session by its segments on that model, so an unpriced one has tokens without a price.
const modelPartiallyMeasured: GroupPartiallyMeasured = (group) => group.unpriced > 0;

const analyticsTable = (
  title: string,
  groups: AnalyticsGroup[],
  keyHeader: string,
  keyWidth: number,
  showHarness: boolean,
  partiallyMeasured: GroupPartiallyMeasured,
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
) => {
  const out: string[] = ['', clr.bold(clr.ul(title))];
  const cols: { h: string; w: number; r: boolean }[] = [
    { h: keyHeader, w: keyWidth, r: false },
    ...(showHarness ? [{ h: 'Harness', w: 12, r: false }] : []),
    { h: 'Sess', w: 5, r: true },
    { h: 'Fresh', w: 8, r: true },
    { h: 'cache%', w: 6, r: true },
    { h: '$API', w: 10, r: true },
    { h: '$/sess', w: 8, r: true },
    { h: 'median', w: 8, r: true },
    { h: '±Lines', w: 12, r: true },
    { h: '$/100ln', w: 8, r: true },
    { h: '%', w: 6, r: true },
  ];
  out.push(clr.dim(cols.map((col) => pad(col.h, col.w, col.r)).join('  ')));
  for (const group of groups) {
    const unavailableOnly = group.usageUnavailable === group.sessions;
    const cells: string[] = [];
    cells.push(clr.cyan(pad(trunc(group.key, keyWidth), keyWidth)));
    if (showHarness) {
      cells.push(harnessColor(group.harness)(pad(trunc(group.harness, 12), 12)));
    }
    cells.push(pad(`${group.sessions}${group.ambiguous ? '?' : ''}`, 5, true));
    cells.push(pad(unavailableOnly ? 'n/a' : fmtNum(group.fresh), 8, true));
    cells.push(clr.dim(pad(unavailableOnly ? 'n/a' : `${group.cacheHitPct.toFixed(0)}%`, 6, true)));
    const partial = partiallyMeasured(group);
    const costText = unavailableOnly ? 'n/a' : apiValueText(group.costSum, partial);
    const costStyle = analyticsCostStyle(group.costSum, partial);
    cells.push(costStyle(pad(costText, 10, true)));
    cells.push(
      pad(unavailableOnly || group.costPerSession == null ? '–' : `$${group.costPerSession.toFixed(2)}`, 8, true),
    );
    cells.push(pad(unavailableOnly || group.medianCost == null ? '–' : `$${group.medianCost.toFixed(2)}`, 8, true));
    cells.push(clr.green(pad(group.lineCount ? `+${fmtNum(group.linesA)}/-${fmtNum(group.linesD)}` : '–', 12, true)));
    cells.push(pad(group.costPer100Lines == null ? '–' : `$${group.costPer100Lines.toFixed(2)}`, 8, true));
    cells.push(clr.dim(pad(`${group.costPercent.toFixed(1)}%`, 6, true)));
    out.push(cells.join('  '));
  }
  return out.join('\n');
};

const analyticsCostStyle = (costSum: number, partiallyMeasured: boolean) => {
  if (costSum === 0 && partiallyMeasured) {
    return clr.grey;
  }
  if (costSum >= 100) {
    return clr.redB;
  }
  if (costSum >= 25) {
    return clr.yellow;
  }
  return id;
};

export const renderAnalytics = (rows: Row[]) => {
  const analytics = calculateAnalytics(rows);
  const totalMeasurement = combineApiPriceMeasurements(rows.map(usageRowApiPriceMeasurement));
  // Root-owned Codex forks are not counted where their measured root is in the same total or group (ADR 0118).
  const unmeasured = unmeasuredSessionCounter(rows.map((row) => enrichSessionPresentationRow(serializeUsageRow(row))));
  const out: string[] = [];

  out.push('', clr.bold('═══ Data analysis ═══'));
  out.push(
    `  ${clr.bold(String(analytics.sessionCount))} sessions` +
      (analytics.unpricedCount ? clr.dim(` (${analytics.unpricedCount} unpriced)`) : '') +
      ` · ~API total ${clr.yellowB(apiValueText(analytics.totalCost, totalMeasurement.state === 'partially measured'))} · ` +
      `mean ${clr.bold(`$${analytics.meanCost.toFixed(2)}`)}/sess · ` +
      `median ${clr.bold(`$${analytics.medianCost.toFixed(2)}`)}/sess`,
  );
  if (unmeasured.total > 0) {
    out.push(clr.dim(`  ${sessionsWithoutTokenCountersText(unmeasured.total, analytics.sessionCount)}`));
  }
  out.push(
    clr.dim('  ') +
      `tracked lines ${clr.green(`+${fmtNum(analytics.linesA)}/-${fmtNum(analytics.linesD)}`)}` +
      (analytics.costPer100Lines == null
        ? ''
        : ` · ${clr.bold(`$${analytics.costPer100Lines.toFixed(2)}`)}/100 lines`) +
      ` · ${fmtNum(analytics.turns)} turns · ${fmtNum(analytics.tools)} tool calls` +
      (analytics.durationRows && analytics.averageDurationMs != null
        ? ` · ${fmtDur(analytics.durationMs)} observed span · ${fmtDur(analytics.averageDurationMs)} avg span/sess`
        : ''),
  );
  if (analytics.recentSessions) {
    out.push(
      clr.dim(
        `  includes ${analytics.recentSessions} session${analytics.recentSessions === 1 ? '' : 's'} updated in the last 5m; local log counters may change while tools are active.`,
      ),
    );
  }

  out.push(
    analyticsTable(
      'By model — cost & usage (sorted by ~API $)',
      analytics.byModel,
      'Model',
      24,
      true,
      modelPartiallyMeasured,
    ),
  );
  out.push(
    analyticsTable(
      'By provider — cost & usage',
      analytics.byProvider,
      'Provider',
      20,
      false,
      measuredBy(groupApiPriceMeasurements(rows, (row) => row.provider)),
    ),
  );
  out.push(
    ...missingCounterLines(
      analytics.byProvider,
      unmeasured.byKey((row) => row.provider),
    ),
  );
  out.push(
    analyticsTable(
      'By harness — cost & usage',
      analytics.byHarness,
      'Harness',
      14,
      false,
      measuredBy(groupApiPriceMeasurements(rows, (row) => row.harness)),
    ),
  );
  out.push(
    ...missingCounterLines(
      analytics.byHarness,
      unmeasured.byKey((row) => row.harness),
    ),
  );
  if (analytics.unpricedCount) {
    out.push(
      clr.dim(
        '  ≥ marks a known subtotal where some model prices are unavailable; n/a = usage counters unavailable; $/sess & median exclude unpriced/unavailable sessions.',
      ),
    );
  }
  return out.join('\n');
};
