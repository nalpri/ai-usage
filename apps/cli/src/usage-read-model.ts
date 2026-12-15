import os from 'node:os';
import { parseReportDatasets, withoutRetiredCursorFacet } from '@ai-usage/report-core/datasets';
import type { FocusedReportSupport } from '@ai-usage/report-core/focused-report-query';
import { type HarnessKey, isHarnessKey } from '@ai-usage/report-core/harness-metadata';
import type { ProjectAliasEntry } from '@ai-usage/report-core/project-alias';
import type { ProjectGroupConfig } from '@ai-usage/report-core/project-group';
import {
  downsampleProviderQuotaHistoryPoints,
  type ProviderQuotaHistoryPoint,
} from '@ai-usage/report-core/provider-quota';
import {
  createUsageReportPayload,
  deserializeProjectedUsageRow,
  deserializeUsageRow,
  type ProjectedUsageRow,
  type SerializedRow,
  type UsageReportPayload,
  type UsageReportProjectGroup,
  type UsageReportWarning,
} from '@ai-usage/report-core/report-data';
import {
  createUsageSnapshot,
  snapshotPlatform,
  type UsageMachine,
  type UsageSnapshot,
  type UsageSnapshotSource,
} from '@ai-usage/report-core/snapshot';
import type { CollectionSourceId, SourceControlEntryView } from '@ai-usage/report-core/source-control';
import type { Row } from '@ai-usage/report-core/types';
import {
  usageRowApiPriceMeasurement,
  usageRowLineDelta,
  usageRowPricedCost,
  usageRowTokenTotal,
} from '@ai-usage/report-core/usage-row';
import {
  flattenProviderQuotaHistoryPoints,
  queryCurrentProviderQuotaHeads,
} from '@ai-usage/report-data/provider-quota-history';
import { usageEngineReportSourceIdsFor } from '@ai-usage/usage-engine-control';
import {
  queryProviderQuotaObservations,
  queryServedReportRevisionLocalSnapshot,
  queryServedReportRevisionPortableConfig,
  queryServedReportRevisionSlices,
  queryUsageLocalMachine,
} from '@ai-usage/usage-store/reader';
import { Effect } from 'effect';
import type { Args } from './cli';
import { prepareUsageReport } from './report';

export interface UsageSelection {
  readonly harness: HarnessKey | null;
  readonly includeCursor: boolean;
}

export interface ServedUsageReport {
  readonly payload: UsageReportPayload;
  readonly revision: string;
  readonly rows: Row[];
  readonly warnings: UsageReportWarning[];
}

export interface CliSourceExecutionOutcome {
  readonly result?: { readonly unavailable?: SourceControlEntryView['reason'] };
  readonly sourceId: CollectionSourceId;
  readonly status: 'failed' | 'paused' | 'skipped' | 'success' | 'timed-out' | 'unavailable' | 'warning';
  readonly warnings: readonly SourceControlEntryView['warnings'][number][];
}

const rowMatchesSelection = (row: SerializedRow, selection: UsageSelection): boolean => {
  const harnessKey = row.source?.harnessKey;
  if (selection.harness !== null && harnessKey !== selection.harness) {
    return false;
  }
  return selection.includeCursor || harnessKey !== 'cursor';
};

export const selectServedRows = (rows: readonly SerializedRow[], selection: UsageSelection): SerializedRow[] =>
  rows.filter((row) => rowMatchesSelection(row, selection));

const selectWarnings = (warnings: readonly UsageReportWarning[], selection: UsageSelection): UsageReportWarning[] =>
  warnings.filter((warning) => {
    const warningHarness = warning.harness?.toLowerCase();
    if (!(warningHarness && isHarnessKey(warningHarness))) {
      return true;
    }
    if (warningHarness === 'cursor' && !selection.includeCursor) {
      return false;
    }
    return selection.harness === null || warningHarness === selection.harness;
  });

const filteredProjectGroups = (
  groups: readonly UsageReportProjectGroup[] | undefined,
  rows: readonly ProjectedUsageRow[],
): UsageReportProjectGroup[] | undefined => {
  if (!groups) {
    return;
  }
  const rowsByGroup = new Map<string, ProjectedUsageRow[]>();
  for (const row of rows) {
    const groupId = row.projectGroupId;
    if (!groupId) {
      continue;
    }
    const groupRows = rowsByGroup.get(groupId) ?? [];
    groupRows.push(row);
    rowsByGroup.set(groupId, groupRows);
  }
  return groups
    .flatMap((group): UsageReportProjectGroup[] => {
      const groupRows = rowsByGroup.get(group.id) ?? [];
      if (groupRows.length === 0) {
        return [];
      }
      const sourceRows = new Map<string, ProjectedUsageRow[]>();
      for (const row of groupRows) {
        const sourceId = row.projectSourceId;
        if (!sourceId) {
          continue;
        }
        const rowsForSource = sourceRows.get(sourceId) ?? [];
        rowsForSource.push(row);
        sourceRows.set(sourceId, rowsForSource);
      }
      const lineDelta = groupRows.reduce(
        (total, row) => {
          const delta = usageRowLineDelta(row);
          total.added += delta.added;
          total.deleted += delta.deleted;
          return total;
        },
        { added: 0, deleted: 0 },
      );
      return [
        {
          ...group,
          cache: groupRows.reduce((total, row) => total + row.tokCr, 0),
          cost: groupRows.reduce((total, row) => total + usageRowApiPriceMeasurement(row).knownCost, 0),
          fresh: groupRows.reduce((total, row) => total + row.tokIn + row.tokOut + row.tokCw, 0),
          linesAdded: lineDelta.added,
          linesDeleted: lineDelta.deleted,
          priced: groupRows.filter((row) => usageRowPricedCost(row) !== null).length,
          sessions: groupRows.length,
          sources: group.sources.flatMap((source) => {
            const rowsForSource = sourceRows.get(source.id) ?? [];
            return rowsForSource.length === 0
              ? []
              : [
                  {
                    ...source,
                    sessions: rowsForSource.length,
                    tokens: rowsForSource.reduce((total, row) => total + usageRowTokenTotal(row), 0),
                  },
                ];
          }),
          tokens: groupRows.reduce((total, row) => total + usageRowTokenTotal(row), 0),
          tools: groupRows.reduce((total, row) => total + row.tools, 0),
          turns: groupRows.reduce((total, row) => total + row.turns, 0),
        },
      ];
    })
    .sort((left, right) => right.cost - left.cost || right.fresh - left.fresh);
};

export const createServedUsageReport = (input: {
  readonly args: Args;
  readonly rows: readonly SerializedRow[];
  readonly selection: UsageSelection;
  readonly support: FocusedReportSupport;
  readonly warnings?: readonly UsageReportWarning[];
}): Omit<ServedUsageReport, 'revision'> => {
  const selectedRows = selectServedRows(input.rows, input.selection).map(deserializeProjectedUsageRow);
  const report = prepareUsageReport(selectedRows, input.args);
  const datasets = parseReportDatasets(input.support.datasets);
  const facets = withoutRetiredCursorFacet(input.support.facets);
  const warnings = selectWarnings([...(input.support.warnings ?? []), ...(input.warnings ?? [])], input.selection);
  return {
    payload: createUsageReportPayload(
      report,
      input.args,
      new Date(input.support.generatedAt),
      facets,
      warnings,
      filteredProjectGroups(input.support.projectGroups, selectedRows),
      input.support.projectGroupConfigs,
      datasets,
      // The zone the engine stored at publication, never UTC or this process's zone.
      input.support.timeZone,
    ),
    rows: report.rows,
    warnings,
  };
};

/** The host facts a snapshot records, read here because report-core reads no host state. */
export const hostSnapshotSource = (): Required<Pick<UsageSnapshotSource, 'hostname' | 'platform'>> => ({
  hostname: os.hostname(),
  platform: snapshotPlatform(process.platform),
});

export const createServedUsageSnapshot = (input: {
  readonly machine: UsageMachine;
  readonly rows: readonly SerializedRow[];
  readonly selection: UsageSelection;
  readonly source: Required<Pick<UsageSnapshotSource, 'hostname' | 'platform'>>;
  readonly support: FocusedReportSupport;
  readonly warnings?: readonly UsageReportWarning[];
}): UsageSnapshot => {
  const datasets = parseReportDatasets(input.support.datasets);
  const facets = withoutRetiredCursorFacet(input.support.facets);
  const warnings = selectWarnings([...(input.support.warnings ?? []), ...(input.warnings ?? [])], input.selection);
  const rows = selectServedRows(input.rows, input.selection).map((row) => {
    const deserialized = deserializeUsageRow(row);
    return { ...deserialized, project: row.rawProject ?? deserialized.project };
  });
  return createUsageSnapshot({
    generatedAt: new Date(input.support.generatedAt),
    machine: input.machine,
    rows,
    source: input.source,
    warnings,
    ...(datasets === undefined ? {} : { datasets }),
    ...(facets === undefined ? {} : { facets }),
  });
};

export const readServedUsageReport = async (input: {
  readonly args: Args;
  readonly dbPath: string;
  readonly revision?: string;
  readonly warnings?: readonly UsageReportWarning[];
}): Promise<ServedUsageReport> => {
  const slices = await Effect.runPromise(
    queryServedReportRevisionSlices({
      dbPath: input.dbPath,
      ...(input.revision === undefined ? {} : { revision: input.revision }),
    }),
  );
  return {
    ...createServedUsageReport({
      args: input.args,
      rows: slices.rows,
      selection: { harness: input.args.harness, includeCursor: input.args.cursor },
      support: slices.support,
      ...(input.warnings === undefined ? {} : { warnings: input.warnings }),
    }),
    revision: slices.manifest.revision,
  };
};

export interface ServedLocalUsageSnapshot {
  readonly projectAliases: readonly ProjectAliasEntry[];
  readonly projectGroupConfigs: readonly ProjectGroupConfig[];
  readonly snapshot: UsageSnapshot;
  readonly support: FocusedReportSupport;
}

export const readServedLocalUsageSnapshot = async (input: {
  readonly dbPath: string;
  readonly revision: string;
  readonly selection: UsageSelection;
  readonly warnings?: readonly UsageReportWarning[];
}): Promise<ServedLocalUsageSnapshot> => {
  const served = await Effect.runPromise(
    queryServedReportRevisionLocalSnapshot({ dbPath: input.dbPath, revision: input.revision }),
  );
  return {
    projectAliases: served.projectAliases,
    projectGroupConfigs: served.projectGroupConfigs,
    snapshot: createServedUsageSnapshot({
      machine: served.machine,
      rows: served.rows,
      selection: input.selection,
      source: hostSnapshotSource(),
      support: served.support,
      ...(input.warnings === undefined ? {} : { warnings: input.warnings }),
    }),
    support: served.support,
  };
};

export const readServedPortableConfig = async (dbPath: string) => {
  const result = await Effect.runPromise(Effect.result(queryServedReportRevisionPortableConfig({ dbPath })));
  if (result._tag === 'Failure') {
    throw result.failure;
  }
  return result.success;
};

export const readUsageMachine = async (dbPath: string): Promise<UsageMachine> => {
  const result = await Effect.runPromise(Effect.result(queryUsageLocalMachine({ dbPath })));
  if (result._tag === 'Failure') {
    throw result.failure;
  }
  return result.success;
};

/**
 * Every provider head, not a nominated one. Filtering to a single `providerKey` here is what kept the
 * second provider invisible after it was collecting and storing correctly: the store held the reading
 * and the renderer could already draw it, but the query in between asked for one provider by name.
 */
export const readLatestProviderQuotas = async (dbPath: string) => {
  // Result-then-throw keeps the typed UsageStoreError explicit at the Promise boundary, so
  // `quota --stored` can tell a never-collected machine (store-missing) from a real read failure.
  const result = await Effect.runPromise(Effect.result(queryCurrentProviderQuotaHeads({ dbPath, machine: 'local' })));
  if (result._tag === 'Failure') {
    throw result.failure;
  }
  return result.success.heads;
};

/** The web history read bounds itself by observation count rather than by point count; match it. */
const QUOTA_HISTORY_MAXIMUM_POINTS = 1000;
const QUOTA_HISTORY_OBSERVATIONS_PER_POINT = 4;

/**
 * Flattens stored observations into one point per limit window — the same shape the web history model
 * consumes, so the terminal trend and the drawer agree. Unfiltered by provider and machine on purpose,
 * mirroring the drawer: the command is "show my quota", and naming one of either would hide the rest.
 */
export interface CliProviderQuotaHistory {
  /** True when the read was truncated or skipped corrupt rows, so the trend is knowingly incomplete. */
  readonly partial: boolean;
  readonly points: ProviderQuotaHistoryPoint[];
}

/**
 * The store prepends the newest observation from *before* `from` as a chart anchor. This view is
 * labelled with the requested range and plan 081 takes `start% → end%` "from the first and last
 * points of the range", so an anchor must never become an endpoint: it would print a days-old
 * percentage as the start of "last 24h". Dropping every pre-range point also drops anchor-only
 * series, which have nothing to say about the requested window.
 */
export const withoutPreRangePoints = (points: ProviderQuotaHistoryPoint[], from: string): ProviderQuotaHistoryPoint[] =>
  points.filter((point) => point.firstObservedAt >= from);

export const readProviderQuotaHistory = async (input: {
  readonly dbPath: string;
  readonly from: string;
  readonly to: string;
}): Promise<CliProviderQuotaHistory> => {
  // Result-then-throw like the other readers here, so callers receive the typed UsageStoreError
  // as a value before it is rethrown.
  const result = await Effect.runPromise(
    Effect.result(
      queryProviderQuotaObservations({
        dbPath: input.dbPath,
        from: input.from,
        maximumObservations: QUOTA_HISTORY_MAXIMUM_POINTS * QUOTA_HISTORY_OBSERVATIONS_PER_POINT,
        to: input.to,
      }),
    ),
  );
  if (result._tag === 'Failure') {
    throw result.failure;
  }
  const stored = result.success;
  const points = flattenProviderQuotaHistoryPoints(stored.observations);
  const reduced = downsampleProviderQuotaHistoryPoints(
    withoutPreRangePoints(points, input.from),
    QUOTA_HISTORY_MAXIMUM_POINTS,
  );
  return {
    partial: stored.truncated || stored.skipped > 0 || reduced.truncated,
    points: reduced.points,
  };
};

export const reportSourceIdsFor = usageEngineReportSourceIdsFor;

const sourceOutcome = (source: SourceControlEntryView): CliSourceExecutionOutcome['status'] => {
  if (source.policy === 'disabled') {
    return 'paused';
  }
  return source.lastOutcome === 'not-run' ? 'unavailable' : source.lastOutcome;
};

export const sourceExecutionOutcomes = (
  sources: readonly SourceControlEntryView[],
  sourceIds: readonly CollectionSourceId[],
): CliSourceExecutionOutcome[] => {
  const byId = new Map(sources.map((source) => [source.id, source]));
  return sourceIds.map((sourceId) => {
    const source = byId.get(sourceId);
    if (!source) {
      return { sourceId, status: 'unavailable', warnings: [] };
    }
    const outcome = sourceOutcome(source);
    return {
      sourceId,
      status: outcome,
      warnings: source.warnings,
      ...(source.reason.code === 'none' ? {} : { result: { unavailable: source.reason } }),
    };
  });
};

export const sourceExecutionWarnings = (outcomes: readonly CliSourceExecutionOutcome[]): UsageReportWarning[] =>
  outcomes.flatMap((outcome) => {
    const harness = outcome.sourceId.split('.')[0];
    const warnings = outcome.warnings.map((warning) => ({
      ...(harness === undefined ? {} : { harness }),
      message: warning.message ?? 'The source reported a warning.',
      operation: outcome.sourceId,
    }));
    if (outcome.status === 'paused') {
      warnings.push({
        ...(harness === undefined ? {} : { harness }),
        message: 'The source is paused by user policy.',
        operation: outcome.sourceId,
      });
    } else if (
      warnings.length === 0 &&
      (outcome.status === 'failed' || outcome.status === 'timed-out' || outcome.status === 'unavailable')
    ) {
      warnings.push({
        ...(harness === undefined ? {} : { harness }),
        message:
          outcome.result?.unavailable?.message ??
          (outcome.status === 'timed-out'
            ? 'The source run timed out; stored history was preserved.'
            : 'The source run failed; stored history was preserved.'),
        operation: outcome.sourceId,
      });
    }
    return warnings;
  });
