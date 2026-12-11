import { compareAnalyticsKeys, processedTokensForAnalytics } from '@ai-usage/report-core/analytics';
import {
  buildFocusedDateDomain,
  buildFocusedExecutiveGroups,
  buildFocusedHeatmapFromAggregates,
  buildFocusedRecordsFromAggregates,
  buildFocusedTimelineFromAggregates,
  type FocusedBreakdownGroup,
  type FocusedBreakdownRequest,
  type FocusedBreakdownResult,
  type FocusedDateDomain,
  type FocusedDayAggregate,
  type FocusedExecutiveGroup,
  type FocusedExecutiveOverview,
  type FocusedOverviewRequest,
  type FocusedOverviewResult,
  type FocusedOverviewSessionItem,
  type FocusedReportQueryKind,
  type FocusedReportQueryScope,
  type FocusedReportSummary,
  type FocusedReportSupport,
  FocusedReportSupportSchema,
  type FocusedRevisionRequest,
  type FocusedSupportResult,
  type FocusedTimelineAggregate,
  type FocusedTimelineDimension,
  focusedBreakdownFingerprint,
  focusedOverviewFingerprint,
  parseFocusedBreakdownRequest,
  parseFocusedOverviewRequest,
  parseFocusedReportQueryScope,
  parseFocusedRevisionRequest,
  projectFocusedOverviewFromPresentationRows,
  projectFocusedSupport,
} from '@ai-usage/report-core/focused-report-query';
import { buildTokenFlow, type TokenFlowContribution } from '@ai-usage/report-core/observatory';
import { MAX_PORTABLE_USAGE_ROWS } from '@ai-usage/report-core/portable-usage';
import { type ApiPriceMeasurement, apiPriceMeasurement } from '@ai-usage/report-core/provenance';
import type { ReportActivityHour, ReportActivitySelection } from '@ai-usage/report-core/report-activity-range';
import { decodeOwned } from '@ai-usage/report-core/schema-boundary';
import type {
  SessionPresentationRow,
  SessionQueryRequest,
  SessionQuerySort,
} from '@ai-usage/report-core/session-query';
import { isSessionOrigin, sessionOriginLabel } from '@ai-usage/report-core/session-query';
import { isOriginProvenanceKind } from '@ai-usage/report-core/types';
import { Result } from 'effect';
import { partialPriceSql } from './price-measurement-sql';
import type { SqliteQueryBinding } from './served-revision';
import {
  buildSessionQuerySqlFilter,
  executeMaterializedSessionQuery,
  parseServedOverviewPresentationRow,
  parseServedPresentationRow,
  type SessionQuerySqliteDatabase,
  type SessionQuerySqliteTrace,
} from './session-query-sqlite';

export type FocusedReportQueryResult = FocusedBreakdownResult | FocusedOverviewResult | FocusedSupportResult;

const executeAll = <RecordType>(
  database: SessionQuerySqliteDatabase,
  sql: string,
  params: readonly SqliteQueryBinding[],
  trace?: SessionQuerySqliteTrace,
): RecordType[] => {
  trace?.({ params, sql });
  return database.query(sql).all(...params) as RecordType[];
};

const executeGet = <RecordType>(
  database: SessionQuerySqliteDatabase,
  sql: string,
  params: readonly SqliteQueryBinding[],
  trace?: SessionQuerySqliteTrace,
): RecordType | null => {
  trace?.({ params, sql });
  return (database.query(sql).get(...params) as RecordType | null) ?? null;
};

const sessionRequest = (
  query: FocusedReportQueryScope,
  sort: SessionQuerySort[] = [{ desc: true, id: 'date' }],
): SessionQueryRequest => ({
  cursor: null,
  filters: query.filters,
  pageSize: 1,
  range: query.range,
  revision: query.revision,
  sort,
});

const decodeSupport = decodeOwned(FocusedReportSupportSchema);

/**
 * The stored support context of the served revision, decoded at the read; the stored object itself is
 * returned. A refused value keeps this reader's message; text that is not JSON fails as `JSON.parse` makes it.
 */
const readSupport = (database: SessionQuerySqliteDatabase, trace?: SessionQuerySqliteTrace): FocusedReportSupport => {
  const record = executeGet<{ support_json: string }>(database, 'SELECT support_json FROM metadata LIMIT 1', [], trace);
  if (!record) {
    throw new Error('Report revision session query database is missing support context');
  }
  const support: unknown = JSON.parse(record.support_json);
  if (Result.isFailure(decodeSupport(support))) {
    throw new Error('Report revision session query database contains invalid support context');
  }
  return support as FocusedReportSupport;
};

interface SummaryRecord {
  actual_cost: number | null;
  cache_read: number | null;
  cache_write: number | null;
  cost_quota: number | null;
  fresh: number | null;
  fully_priced_cost: number | null;
  partial_price_rows: number | null;
  priced_sessions: number | null;
  rtk_input: number | null;
  rtk_output: number | null;
  rtk_saved: number | null;
  rtk_sessions: number | null;
  session_count: number;
  tok_in: number | null;
  tok_out: number | null;
  tools: number | null;
  total_cost: number | null;
  turns: number | null;
  unknown_actual: number | null;
  unmeasured_sessions: number | null;
  unpriced_fresh_tokens: number | null;
}

interface ExecutiveAggregateRecord {
  cache: number;
  cost: number;
  fresh: number;
  key: string;
  kind: 'harness' | 'model';
  partial_price_rows: number;
  sessions: number;
  unmeasured_sessions: number;
  unpriced_fresh_tokens: number;
}

interface TimelineRecord {
  cause: string | null;
  cost: number;
  day_key: string;
  first_ordinal: number;
  first_time: number;
  key: string | null;
  label: string | null;
  last_time: number;
  partial_price_rows: number;
  sessions: number;
  tokens: number;
  unpriced_fresh_tokens: number;
}

interface DimensionTimelineRecord extends TimelineRecord {
  /** Distinct labels the day's rows of this key carried; `label` is their `MIN`. */
  label_count: number;
}

interface ModelTimelineRecord extends TimelineRecord {
  day_cost: number;
  day_partial_price_rows: number;
  day_sessions: number;
  day_unpriced_fresh_tokens: number;
  key: string;
  label: string;
}

interface DayRecord {
  cost: number;
  day_key: string;
  first_ordinal: number;
  partial_price_rows: number;
  sessions: number;
  unpriced_fresh_tokens: number;
}

interface OverviewSessionSelectionRecord {
  campaign_key: string | null;
  cost_approx: number;
  cost_known: number;
  duration_ms: number | null;
  item_kind: 'campaign' | 'session';
  item_role: 'longest' | 'top-session';
  root_ordinal: number;
  session_count: number;
  unmeasured_sessions: number;
}

interface TopSessionRootRecord {
  ordinal: number;
  row_json: string;
}

type SqlFilter = ReturnType<typeof buildSessionQuerySqlFilter>;

/**
 * 1 when a served row is a Codex fork whose usage its root owns, else 0: report-core's
 * `codexForkUsageOwnedByRoot` (plan 150's test) on served columns and the stored source row. The guard
 * `campaign_root = 0 AND campaign_key IS NOT NULL` is not part of that test: it only skips rows that could never
 * be covered (a row without a campaign has no root to cover it, and a root cannot cover itself), so the count is
 * the same, and the source row's JSON is read only for real candidates. `qualifier` as in `partialPriceSql`.
 */
export const rootOwnedForkCandidateSql = (qualifier = ''): string =>
  `(CASE WHEN ${qualifier}usage_unavailable = 1 AND ${qualifier}cost_known = 1 AND ${qualifier}campaign_root = 0 AND ${qualifier}campaign_key IS NOT NULL THEN (json_extract(${qualifier}source_row_json, '$.source.harnessKey') IS 'codex' AND json_type(${qualifier}source_row_json, '$.modelSegments') IS NULL AND json_extract(${qualifier}source_row_json, '$.source.parentSourceSessionId') IS NOT NULL) ELSE 0 END)`;

/** The campaigns of `source` (rows carrying `campaign_root` and `usage_unavailable`) whose root is measured. */
const measuredRootsSql = (source: string): string =>
  `SELECT DISTINCT campaign_key FROM ${source} WHERE campaign_root = 1 AND usage_unavailable = 0 AND campaign_key IS NOT NULL`;

/**
 * The aggregate's sessions without token counters (report-core `unmeasuredSessionCount`, ADR 0118): its
 * usage-unavailable rows minus the root-owned forks (`root_owned_fork`) whose campaign is in `measuredRoots`.
 */
const unmeasuredSessionsSql = (measuredRoots: string): string =>
  `SUM(usage_unavailable) - SUM(CASE WHEN root_owned_fork = 1 AND campaign_key IN (SELECT campaign_key FROM ${measuredRoots}) THEN 1 ELSE 0 END)`;

/**
 * Three CTEs over `source` (rows carrying `keys`, `campaign_key`, `campaign_root`, `usage_unavailable` and
 * `root_owned_fork`): `<source>_forks`, its root-owned fork candidates; `<source>_measured_roots`, each group's
 * campaigns of those forks whose root is a measured row of that group; and `<source>_covered_forks`, each group's
 * forks covered by one of them. A group's sessions without token counters are its usage-unavailable rows minus
 * `covered_forks` (report-core `unmeasuredSessionCount` per group, ADR 0118): a fork is never covered by a root in
 * another group of the same list. All three are MATERIALIZED and start from the (usually few) candidates, so each
 * scans `source` once instead of once per row or group it is joined to.
 */
const coveredForkCtesSql = (source: string, keys: readonly string[]): string => {
  const forkKeys = keys.map((column) => `fork.${column}`).join(', ');
  const joined = [...keys, 'campaign_key'].map((column) => `measured.${column} = fork.${column}`).join(' AND ');
  return `${source}_forks AS MATERIALIZED (
      SELECT ${keys.join(', ')}, campaign_key FROM ${source} WHERE root_owned_fork = 1
    ),
    ${source}_measured_roots AS MATERIALIZED (
      SELECT DISTINCT ${keys.join(', ')}, campaign_key FROM ${source}
      WHERE EXISTS (SELECT 1 FROM ${source}_forks) AND campaign_root = 1 AND usage_unavailable = 0
        AND campaign_key IN (SELECT campaign_key FROM ${source}_forks)
    ),
    ${source}_covered_forks AS MATERIALIZED (
      SELECT ${forkKeys}, COUNT(*) AS covered_forks
      FROM ${source}_forks AS fork
      INNER JOIN ${source}_measured_roots AS measured ON ${joined}
      GROUP BY ${forkKeys}
    )`;
};

const priceMeasurementFromSql = (
  knownCost: number,
  partialPriceRows: number,
  unpricedFreshTokens: number,
): ApiPriceMeasurement =>
  apiPriceMeasurement({
    costKnown: partialPriceRows === 0,
    freshTokens: unpricedFreshTokens,
    knownCost,
  });

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
const summaryFromRecord = (record: SummaryRecord | null): FocusedReportSummary => {
  const pricedSessions = record?.priced_sessions ?? 0;
  const totalCost = record?.total_cost ?? 0;
  return {
    actualCost: record?.actual_cost ?? 0,
    cacheRead: record?.cache_read ?? 0,
    cacheWrite: record?.cache_write ?? 0,
    costQuota: record?.cost_quota ?? 0,
    fresh: record?.fresh ?? 0,
    meanCost: (record?.fully_priced_cost ?? 0) / (pricedSessions || 1),
    priceMeasurement: priceMeasurementFromSql(
      totalCost,
      record?.partial_price_rows ?? 0,
      record?.unpriced_fresh_tokens ?? 0,
    ),
    pricedSessions,
    rtkInput: record?.rtk_input ?? 0,
    rtkOutput: record?.rtk_output ?? 0,
    rtkSaved: record?.rtk_saved ?? 0,
    rtkSessions: record?.rtk_sessions ?? 0,
    sessionCount: record?.session_count ?? 0,
    tokIn: record?.tok_in ?? 0,
    tokOut: record?.tok_out ?? 0,
    tools: record?.tools ?? 0,
    totalCost,
    turns: record?.turns ?? 0,
    unknownActual: record?.unknown_actual ?? 0,
    unmeasuredSessions: record?.unmeasured_sessions ?? 0,
  };
};

const readSummary = (
  database: SessionQuerySqliteDatabase,
  filter: SqlFilter,
  trace?: SessionQuerySqliteTrace,
): FocusedReportSummary =>
  summaryFromRecord(
    executeGet<SummaryRecord>(
      database,
      `WITH visible AS (
        SELECT
          ordinal,
          cost_approx,
          cost_known,
          cost_actual,
          cost_quota,
          fresh_tokens,
          tok_cr,
          tok_cw,
          tok_in,
          tok_out,
          rtk_saved_tokens,
          rtk_input_tokens,
          rtk_output_tokens,
          turns,
          tools,
          usage_unavailable,
          campaign_key,
          campaign_root,
          ${rootOwnedForkCandidateSql()} AS root_owned_fork
        FROM session_rows
        WHERE ${filter.where}
      ),
      measured_roots AS (${measuredRootsSql('visible')}),
      price_coverage AS (
        SELECT
          COALESCE(SUM(segments.unpriced_fresh_tokens), 0) AS unpriced_fresh_tokens
        FROM session_model_segments AS segments
        INNER JOIN visible USING (ordinal)
      )
      SELECT
        COUNT(*) AS session_count,
        SUM(cost_approx) AS total_cost,
        SUM(CASE WHEN cost_known = 1 THEN cost_approx ELSE 0 END) AS fully_priced_cost,
        SUM(${partialPriceSql()}) AS partial_price_rows,
        SUM(cost_known) AS priced_sessions,
        SUM(COALESCE(cost_actual, 0)) AS actual_cost,
        SUM(COALESCE(cost_quota, 0)) AS cost_quota,
        SUM(CASE WHEN cost_actual IS NULL THEN 1 ELSE 0 END) AS unknown_actual,
        SUM(fresh_tokens) AS fresh,
        SUM(tok_cr) AS cache_read,
        SUM(tok_cw) AS cache_write,
        SUM(tok_in) AS tok_in,
        SUM(tok_out) AS tok_out,
        SUM(rtk_saved_tokens) AS rtk_saved,
        SUM(rtk_input_tokens) AS rtk_input,
        SUM(rtk_output_tokens) AS rtk_output,
        SUM(CASE WHEN rtk_saved_tokens <> 0 THEN 1 ELSE 0 END) AS rtk_sessions,
        SUM(turns) AS turns,
        SUM(tools) AS tools,
        ${unmeasuredSessionsSql('measured_roots')} AS unmeasured_sessions,
        price_coverage.unpriced_fresh_tokens AS unpriced_fresh_tokens
      FROM visible
      CROSS JOIN price_coverage`,
      filter.params,
      trace,
    ),
  );

const executiveGroupFromRecord = (record: ExecutiveAggregateRecord): FocusedExecutiveGroup => {
  const priceMeasurement = priceMeasurementFromSql(
    record.cost,
    record.partial_price_rows,
    record.unpriced_fresh_tokens,
  );
  return {
    key: record.key,
    label: record.key,
    priceMeasurement,
    processedTokens: processedTokensForAnalytics(record),
    sessions: record.sessions,
    total: priceMeasurement.knownCost,
    unmeasuredSessions: record.unmeasured_sessions,
  };
};

const readExecutiveOverview = (
  database: SessionQuerySqliteDatabase,
  filter: SqlFilter,
  trace?: SessionQuerySqliteTrace,
): FocusedExecutiveOverview => {
  // Harness groups measure session rows and model groups measure segments, both as
  // `usageRowApiPriceMeasurement` does: partial only for tokens on a model without a price.
  const records = executeAll<ExecutiveAggregateRecord>(
    database,
    `WITH visible AS (
      SELECT
        ordinal,
        harness,
        cost_approx,
        cost_known,
        fresh_tokens,
        unpriced_fresh_tokens,
        tok_cr,
        tok_cw,
        tok_in,
        tok_out,
        usage_unavailable,
        campaign_key,
        campaign_root,
        ${rootOwnedForkCandidateSql()} AS root_owned_fork
      FROM session_rows
      WHERE ${filter.where}
    ),
    executive_dimensions AS (
      SELECT
        'harness' AS kind,
        harness AS key,
        cost_approx,
        ${partialPriceSql()} AS partial_price,
        fresh_tokens AS fresh,
        unpriced_fresh_tokens,
        tok_cr AS cache,
        usage_unavailable,
        campaign_key,
        campaign_root,
        root_owned_fork
      FROM visible
      UNION ALL
      SELECT
        'model' AS kind,
        segments.model_key AS key,
        segments.cost_approx,
        ${partialPriceSql('segments.')} AS partial_price,
        segments.tok_cw + segments.tok_in + segments.tok_out AS fresh,
        segments.unpriced_fresh_tokens,
        segments.tok_cr AS cache,
        visible.usage_unavailable,
        visible.campaign_key,
        visible.campaign_root,
        visible.root_owned_fork
      FROM visible
      INNER JOIN session_model_segments AS segments USING (ordinal)
    ),
    ${coveredForkCtesSql('executive_dimensions', ['kind', 'key'])}
    SELECT
      kind,
      key,
      COUNT(*) AS sessions,
      SUM(cost_approx) AS cost,
      SUM(partial_price) AS partial_price_rows,
      SUM(unpriced_fresh_tokens) AS unpriced_fresh_tokens,
      SUM(fresh) AS fresh,
      SUM(cache) AS cache,
      SUM(usage_unavailable) - COALESCE(MAX(covered.covered_forks), 0) AS unmeasured_sessions
    FROM executive_dimensions
    LEFT JOIN executive_dimensions_covered_forks AS covered USING (kind, key)
    GROUP BY kind, key
    ORDER BY kind, cost DESC, key ASC`,
    filter.params,
    trace,
  );
  const groupsFor = (kind: ExecutiveAggregateRecord['kind']): FocusedExecutiveGroup[] =>
    records.filter((record) => record.kind === kind).map(executiveGroupFromRecord);
  return {
    harnesses: buildFocusedExecutiveGroups(groupsFor('harness'), true),
    models: buildFocusedExecutiveGroups(groupsFor('model'), false),
  };
};

interface TimelineDimensionProjection {
  cause: string;
  key: string;
  label: string;
}

const timelineDimensionProjections: Record<FocusedTimelineDimension, TimelineDimensionProjection> = {
  campaign: {
    cause: 'NULL',
    key: "CASE WHEN session_rows.campaign_key IS NULL THEN 'session:' || session_rows.row_id ELSE 'campaign:' || session_rows.campaign_key END",
    label: 'session_rows.campaign_label',
  },
  harness: { cause: 'NULL', key: 'session_rows.harness', label: 'session_rows.harness' },
  machine: {
    cause: 'NULL',
    key: 'session_rows.machine_id',
    label: "CASE WHEN session_rows.machine_label = '' THEN 'Unknown machine' ELSE session_rows.machine_label END",
  },
  model: { cause: 'NULL', key: 'session_rows.model_key', label: 'session_rows.model_key' },
  origin: {
    cause: 'session_rows.origin_provenance',
    key: 'session_rows.origin',
    label: 'session_rows.origin',
  },
  project: { cause: 'NULL', key: 'session_rows.project_key', label: 'session_rows.project_label' },
  provider: { cause: 'NULL', key: 'session_rows.provider_display', label: 'session_rows.provider_display' },
};

const timelineLabelFromRecord = (
  dimension: FocusedOverviewRequest['timeline']['dimension'],
  key: string,
  label: string,
): string => {
  if (dimension !== 'origin') {
    return label;
  }
  if (!isSessionOrigin(key)) {
    throw new Error('Report revision contains an invalid session origin');
  }
  return sessionOriginLabel(key);
};

const timeForLocalDay = (dayKey: string): number => {
  const time = new Date(`${dayKey}T00:00:00`).getTime();
  if (!Number.isFinite(time)) {
    throw new Error('Report revision contains an invalid local-day aggregate');
  }
  return time;
};

const readModelTimeline = (
  database: SessionQuerySqliteDatabase,
  filter: SqlFilter,
  trace?: SessionQuerySqliteTrace,
): { dateDomain: FocusedDateDomain | null; days: FocusedDayAggregate[]; timeline: FocusedTimelineAggregate[] } => {
  const records = executeAll<ModelTimelineRecord>(
    database,
    `WITH segment_coverage AS (
      SELECT
        ordinal,
        MAX(${partialPriceSql()}) AS partial_price_rows,
        SUM(unpriced_fresh_tokens) AS unpriced_fresh_tokens
      FROM session_model_segments
      GROUP BY ordinal
    ),
    visible AS (
      SELECT
        session_rows.ordinal,
        active_time,
        cost_approx,
        cost_known,
        model_key AS primary_model_key,
        segment_coverage.partial_price_rows,
        segment_coverage.unpriced_fresh_tokens
      FROM session_rows
      INNER JOIN segment_coverage USING (ordinal)
      WHERE ${filter.where} AND active_time IS NOT NULL
    ),
    timeline AS (
      SELECT
        strftime('%Y-%m-%d', visible.active_time / 1000, 'unixepoch', 'localtime') AS day_key,
        segments.model_key AS key,
        segments.model_key AS label,
        SUM(segments.cost_approx) AS cost,
        MAX(${partialPriceSql('segments.')}) AS partial_price_rows,
        SUM(segments.unpriced_fresh_tokens) AS unpriced_fresh_tokens,
        SUM(segments.tok_cr + segments.tok_cw + segments.tok_in + segments.tok_out) AS tokens,
        SUM(
          CASE
            WHEN segments.model_key = visible.primary_model_key THEN 1
            WHEN segments.segment_position = 0 AND NOT EXISTS (
              SELECT 1
              FROM session_model_segments AS primary_segment
              WHERE primary_segment.ordinal = visible.ordinal
                AND primary_segment.model_key = visible.primary_model_key
            ) THEN 1
            ELSE 0
          END
        ) AS sessions,
        MIN(visible.active_time) AS first_time,
        MAX(visible.active_time) AS last_time,
        MIN(visible.ordinal) AS first_ordinal
      FROM visible
      INNER JOIN session_model_segments AS segments USING (ordinal)
      GROUP BY day_key, segments.model_key
    ),
    days AS (
      SELECT
        strftime('%Y-%m-%d', active_time / 1000, 'unixepoch', 'localtime') AS day_key,
        SUM(cost_approx) AS day_cost,
        MAX(partial_price_rows) AS day_partial_price_rows,
        SUM(unpriced_fresh_tokens) AS day_unpriced_fresh_tokens,
        COUNT(*) AS day_sessions
      FROM visible
      GROUP BY day_key
    )
    SELECT
      timeline.*,
      days.day_cost,
      days.day_partial_price_rows,
      days.day_sessions,
      days.day_unpriced_fresh_tokens
    FROM timeline
    INNER JOIN days USING (day_key)
    ORDER BY timeline.first_ordinal`,
    filter.params,
    trace,
  );
  const byDay = new Map<string, FocusedDayAggregate>();
  const timeline = records.map(
    ({
      cost,
      day_cost: dayCost,
      day_key: dayKey,
      day_partial_price_rows: dayPartialPriceRows,
      day_sessions: daySessions,
      day_unpriced_fresh_tokens: dayUnpricedFreshTokens,
      key,
      label,
      partial_price_rows: partialPriceRows,
      sessions,
      tokens,
      unpriced_fresh_tokens: unpricedFreshTokens,
    }) => {
      const time = timeForLocalDay(dayKey);
      if (!byDay.has(dayKey)) {
        byDay.set(dayKey, {
          cost: dayCost,
          priceMeasurement: priceMeasurementFromSql(dayCost, dayPartialPriceRows, dayUnpricedFreshTokens),
          sessions: daySessions,
          time,
        });
      }
      return {
        cost,
        key,
        kind: 'series' as const,
        label,
        priceMeasurement: priceMeasurementFromSql(cost, partialPriceRows, unpricedFreshTokens),
        sessions,
        time,
        tokens,
      };
    },
  );
  return {
    dateDomain: buildFocusedDateDomain(records.flatMap(({ first_time, last_time }) => [first_time, last_time])),
    days: [...byDay.values()],
    timeline,
  };
};

const readTimeline = (
  database: SessionQuerySqliteDatabase,
  filter: SqlFilter,
  dimension: FocusedOverviewRequest['timeline']['dimension'],
  trace?: SessionQuerySqliteTrace,
): { dateDomain: FocusedDateDomain | null; days: FocusedDayAggregate[]; timeline: FocusedTimelineAggregate[] } => {
  if (dimension === 'model') {
    return readModelTimeline(database, filter, trace);
  }
  const projection = timelineDimensionProjections[dimension];
  const records = executeAll<DimensionTimelineRecord>(
    database,
    `WITH segment_coverage AS (
      SELECT
        ordinal,
        MAX(${partialPriceSql()}) AS partial_price_rows,
        SUM(unpriced_fresh_tokens) AS unpriced_fresh_tokens
      FROM session_model_segments
      GROUP BY ordinal
    ),
    visible AS (
      SELECT
        session_rows.ordinal,
        session_rows.active_time,
        ${projection.key} AS timeline_key,
        ${projection.label} AS timeline_label,
        ${projection.cause} AS origin_cause,
        session_rows.cost_approx,
        session_rows.tok_cr + session_rows.tok_cw + session_rows.tok_in + session_rows.tok_out AS tokens,
        segment_coverage.partial_price_rows,
        segment_coverage.unpriced_fresh_tokens
      FROM session_rows
      INNER JOIN segment_coverage USING (ordinal)
      WHERE ${filter.where} AND active_time IS NOT NULL
    )
    SELECT
      strftime('%Y-%m-%d', active_time / 1000, 'unixepoch', 'localtime') AS day_key,
      timeline_key AS key,
      MIN(timeline_label) AS label,
      COUNT(DISTINCT timeline_label) AS label_count,
      MIN(origin_cause) AS cause,
      SUM(cost_approx) AS cost,
      MAX(partial_price_rows) AS partial_price_rows,
      SUM(unpriced_fresh_tokens) AS unpriced_fresh_tokens,
      COUNT(*) AS sessions,
      SUM(tokens) AS tokens,
      MIN(active_time) AS first_time,
      MAX(active_time) AS last_time,
      MIN(ordinal) AS first_ordinal
    FROM visible
    GROUP BY day_key, timeline_key, origin_cause
    ORDER BY first_ordinal`,
    filter.params,
    trace,
  );
  const byDay = new Map<string, FocusedDayAggregate>();
  const timeline = records.map(
    ({
      cause,
      cost,
      day_key: dayKey,
      key,
      label,
      label_count: labelCount,
      partial_price_rows: partialPriceRows,
      sessions,
      tokens,
      unpriced_fresh_tokens,
    }) => {
      const time = timeForLocalDay(dayKey);
      const priceMeasurement = priceMeasurementFromSql(cost, partialPriceRows, unpriced_fresh_tokens);
      const day = byDay.get(dayKey) ?? {
        cost: 0,
        priceMeasurement: apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 0 }),
        sessions: 0,
        time,
      };
      day.cost += cost;
      day.priceMeasurement = apiPriceMeasurement({
        costKnown:
          day.priceMeasurement.state !== 'partially measured' && priceMeasurement.state !== 'partially measured',
        freshTokens: day.priceMeasurement.unpricedFreshTokens + priceMeasurement.unpricedFreshTokens,
        knownCost: day.priceMeasurement.knownCost + priceMeasurement.knownCost,
      });
      day.sessions += sessions;
      byDay.set(dayKey, day);
      if (dimension === 'origin' && key === null) {
        if (cause !== null && !isOriginProvenanceKind(cause)) {
          throw new Error('Report revision contains an invalid origin provenance kind');
        }
        return {
          ...(cause === null ? {} : { cause }),
          cost,
          kind: 'unclassified' as const,
          priceMeasurement,
          sessions,
          time,
          tokens,
        };
      }
      if (key === null || label === null) {
        throw new Error('Report revision contains an invalid timeline aggregate');
      }
      return {
        cost,
        key,
        kind: 'series' as const,
        label: timelineLabelFromRecord(dimension, key, label),
        // A day's rows can carry two labels for one key; MIN folded them, so say so to the builder.
        ...(labelCount > 1 ? { labelConflict: true as const } : {}),
        priceMeasurement,
        sessions,
        time,
        tokens,
      };
    },
  );
  return {
    dateDomain: buildFocusedDateDomain(records.flatMap(({ first_time, last_time }) => [first_time, last_time])),
    days: [...byDay.values()],
    timeline,
  };
};

const readDays = (
  database: SessionQuerySqliteDatabase,
  filter: SqlFilter,
  trace?: SessionQuerySqliteTrace,
): FocusedDayAggregate[] =>
  executeAll<DayRecord>(
    database,
    `WITH segment_coverage AS (
      SELECT
        ordinal,
        MAX(${partialPriceSql()}) AS partial_price_rows,
        SUM(unpriced_fresh_tokens) AS unpriced_fresh_tokens
      FROM session_model_segments
      GROUP BY ordinal
    ),
    visible AS (
      SELECT
        session_rows.ordinal,
        session_rows.active_time,
        session_rows.cost_approx,
        segment_coverage.partial_price_rows,
        segment_coverage.unpriced_fresh_tokens
      FROM session_rows
      INNER JOIN segment_coverage USING (ordinal)
      WHERE ${filter.where} AND active_time IS NOT NULL
    )
    SELECT
      strftime('%Y-%m-%d', active_time / 1000, 'unixepoch', 'localtime') AS day_key,
      SUM(cost_approx) AS cost,
      MAX(partial_price_rows) AS partial_price_rows,
      SUM(unpriced_fresh_tokens) AS unpriced_fresh_tokens,
      COUNT(*) AS sessions,
      MIN(ordinal) AS first_ordinal
    FROM visible
    GROUP BY day_key
    ORDER BY first_ordinal`,
    filter.params,
    trace,
  ).map(({ cost, day_key: dayKey, partial_price_rows, sessions, unpriced_fresh_tokens }) => ({
    cost,
    priceMeasurement: priceMeasurementFromSql(cost, partial_price_rows, unpriced_fresh_tokens),
    sessions,
    time: timeForLocalDay(dayKey),
  }));

/** The local day of an instant on the clock the day aggregate groups by (SQLite `localtime`). */
export const readLocalDayKey = (database: SessionQuerySqliteDatabase, time: number): string => {
  const record = executeGet<{ day_key: unknown }>(
    database,
    "SELECT strftime('%Y-%m-%d', ? / 1000, 'unixepoch', 'localtime') AS day_key",
    [time],
  );
  if (typeof record?.day_key !== 'string') {
    throw new Error('Report revision local day could not be resolved');
  }
  return record.day_key;
};

/**
 * Two clocks can sit up to 26 hours apart (UTC-12 and UTC+14), and a local day lasts up to 25 hours, so
 * three days on each side keep the instant range from ever cutting one of SQLite's local days short.
 */
const LOCAL_DAY_MARGIN_MS = 3 * 86_400_000;

interface LocalHourRecord {
  day_key: string;
  hour: number;
  latest: number;
  sessions: number;
}

/**
 * Sessions per local day and hour for one selection: the harness, machine and origin filters in the
 * scope of a focused report query (an absent origin is never excluded, ADR 0017), counted over the rows the
 * Overview's day aggregate counts and grouped on its clock (SQLite `localtime`, ADR 0018). The instant
 * range only narrows the scan; it is widened by a margin because the process clock behind the instants
 * may differ from SQLite's, and the answer may therefore name a few days outside the period's days.
 */
export const readSessionsByLocalHour = (
  database: SessionQuerySqliteDatabase,
  selection: Pick<ReportActivitySelection, 'harness' | 'machine' | 'origin'>,
  days: { readonly from: string | null; readonly to: string | null },
  revision: string,
  trace?: SessionQuerySqliteTrace,
): ReportActivityHour[] => {
  const scope = parseFocusedReportQueryScope({
    filters: {
      fields: {},
      harness: [...selection.harness],
      machine: [...selection.machine],
      origin: [...selection.origin],
      query: '',
    },
    range: {
      from: days.from === null ? null : new Date(timeForLocalDay(days.from) - LOCAL_DAY_MARGIN_MS).toISOString(),
      to: days.to === null ? null : new Date(timeForLocalDay(days.to) + LOCAL_DAY_MARGIN_MS).toISOString(),
    },
    revision,
  });
  const filter = buildSessionQuerySqlFilter(sessionRequest(scope));
  return executeAll<LocalHourRecord>(
    database,
    `SELECT
      strftime('%Y-%m-%d', active_time / 1000, 'unixepoch', 'localtime') AS day_key,
      CAST(strftime('%H', active_time / 1000, 'unixepoch', 'localtime') AS INTEGER) AS hour,
      COUNT(*) AS sessions,
      MAX(active_time) AS latest
    FROM session_rows
    WHERE ${filter.where} AND active_time IS NOT NULL
      AND ordinal IN (SELECT ordinal FROM session_model_segments)
    GROUP BY day_key, hour
    ORDER BY day_key, hour`,
    filter.params,
    trace,
  ).map(({ day_key: day, hour, latest, sessions }) => ({ day, hour, latest, sessions }));
};

const overviewSessionItemFromRecord = (
  record: OverviewSessionSelectionRecord,
  row: SessionPresentationRow,
): FocusedOverviewSessionItem => ({
  costApprox: record.cost_approx,
  costKnown: record.cost_known === 1,
  durationMs: record.duration_ms,
  harness: row.harness,
  kind: record.item_kind,
  label: row.sessionLabel,
  row,
  sessionCount: record.session_count,
  unmeasuredSessions: record.unmeasured_sessions,
});

const readOverviewSessionSelections = (
  database: SessionQuerySqliteDatabase,
  query: FocusedReportQueryScope,
  filter: SqlFilter,
  trace?: SessionQuerySqliteTrace,
): { longest: FocusedOverviewSessionItem | null; topSessions: FocusedOverviewSessionItem[] } => {
  const records = executeAll<OverviewSessionSelectionRecord>(
    database,
    `WITH visible AS (
      SELECT
        ordinal, campaign_key, cost_known, cost_approx, duration_ms, tok_cr, tok_cw, tok_in, tok_out,
        usage_unavailable, campaign_root, ${rootOwnedForkCandidateSql()} AS root_owned_fork
      FROM session_rows
      WHERE ${filter.where}
    ),
    measured_roots AS (${measuredRootsSql('visible')}),
    visible_campaign_counts AS (
      SELECT campaign_key, COUNT(*) AS session_count, ${unmeasuredSessionsSql('measured_roots')} AS unmeasured_sessions
      FROM visible
      WHERE campaign_key IS NOT NULL
      GROUP BY campaign_key
    ),
    campaign_rollup AS (
      SELECT ordinal, campaign_key, cost_known, cost_approx, duration_ms, tok_cr, tok_cw, tok_in, tok_out FROM visible
      UNION ALL
      SELECT ordinal, campaign_key, cost_known, cost_approx, duration_ms, tok_cr, tok_cw, tok_in, tok_out
      FROM session_rows AS classifier
      WHERE classifier.origin = 'classifier'
        AND classifier.ordinal NOT IN (SELECT ordinal FROM visible)
        AND classifier.campaign_key IN (
          SELECT campaign_key
          FROM visible
          WHERE campaign_key IS NOT NULL
        )
    ),
    items AS (
      SELECT
        'campaign' AS item_kind,
        rollup.campaign_key AS campaign_key,
        MIN(root.ordinal) AS root_ordinal,
        SUM(rollup.cost_approx) AS cost_approx,
        1 - MAX(${partialPriceSql('rollup.')}) AS cost_known,
        MAX(root.duration_ms) AS duration_ms,
        MAX(visible_count.session_count) AS session_count,
        MAX(visible_count.unmeasured_sessions) AS unmeasured_sessions,
        0 AS kind_order,
        MIN(rollup.ordinal) AS item_ordinal
      FROM campaign_rollup AS rollup
      INNER JOIN session_rows AS root
        ON root.campaign_key = rollup.campaign_key AND root.campaign_root = 1
      INNER JOIN visible_campaign_counts AS visible_count
        ON visible_count.campaign_key = rollup.campaign_key
      WHERE rollup.campaign_key IS NOT NULL
      GROUP BY rollup.campaign_key
      UNION ALL
      SELECT
        'session' AS item_kind,
        NULL AS campaign_key,
        ordinal AS root_ordinal,
        cost_approx,
        cost_known,
        duration_ms,
        1 AS session_count,
        usage_unavailable AS unmeasured_sessions,
        1 AS kind_order,
        ordinal AS item_ordinal
      FROM visible
      WHERE campaign_key IS NULL
    ),
    top_sessions AS (
      SELECT *
      FROM items
      WHERE cost_approx > 0
      ORDER BY cost_approx DESC, kind_order ASC, item_ordinal ASC
      LIMIT 5
    ),
    longest_item AS (
      SELECT *
      FROM items
      WHERE duration_ms > 0
      ORDER BY duration_ms DESC, kind_order ASC, item_ordinal ASC
      LIMIT 1
    )
    SELECT
      'top-session' AS item_role,
      item_kind,
      campaign_key,
      root_ordinal,
      cost_approx,
      cost_known,
      duration_ms,
      session_count,
      unmeasured_sessions,
      kind_order,
      item_ordinal,
      0 AS role_order
    FROM top_sessions
    UNION ALL
    SELECT
      'longest' AS item_role,
      item_kind,
      campaign_key,
      root_ordinal,
      cost_approx,
      cost_known,
      duration_ms,
      session_count,
      unmeasured_sessions,
      kind_order,
      item_ordinal,
      1 AS role_order
    FROM longest_item
    ORDER BY role_order ASC, cost_approx DESC, kind_order ASC, item_ordinal ASC`,
    filter.params,
    trace,
  );
  if (records.length === 0) {
    return { longest: null, topSessions: [] };
  }
  const rootOrdinals = [
    ...new Set(records.filter((record) => record.campaign_key === null).map((record) => record.root_ordinal)),
  ];
  const roots =
    rootOrdinals.length === 0
      ? []
      : executeAll<TopSessionRootRecord>(
          database,
          `SELECT ordinal, row_json
    FROM session_rows
    WHERE ordinal IN (${rootOrdinals.map(() => '?').join(', ')})`,
          rootOrdinals,
          trace,
        );
  const rootJsonByOrdinal = new Map(roots.map((root) => [root.ordinal, root.row_json]));
  // Campaign items reuse the served campaign aggregate (the same row the
  // Sessions page returns) instead of re-deriving a second aggregation here.
  const campaignRowsByKey = new Map<string, SessionPresentationRow>();
  const campaignRow = (campaignKey: string): SessionPresentationRow => {
    const memoized = campaignRowsByKey.get(campaignKey);
    if (memoized) {
      return memoized;
    }
    const page = executeMaterializedSessionQuery(
      database,
      'sessions',
      {
        ...sessionRequest(query),
        filters: { ...query.filters, fields: { ...query.filters.fields, campaign: campaignKey } },
      },
      trace,
    );
    const row = page.items[0]?.row;
    if (!row) {
      throw new Error('Focused report query database omitted an Overview campaign display row');
    }
    campaignRowsByKey.set(campaignKey, row);
    return row;
  };
  const itemFromRecord = (record: OverviewSessionSelectionRecord): FocusedOverviewSessionItem => {
    if (record.campaign_key !== null) {
      return overviewSessionItemFromRecord(record, campaignRow(record.campaign_key));
    }
    const rootJson = rootJsonByOrdinal.get(record.root_ordinal);
    if (rootJson === undefined) {
      throw new Error('Focused report query database omitted an Overview session-selection root');
    }
    return overviewSessionItemFromRecord(record, parseServedPresentationRow(rootJson));
  };
  const topSessions = records.filter((record) => record.item_role === 'top-session').map(itemFromRecord);
  const longestRecord = records.find((record) => record.item_role === 'longest');
  return {
    longest: longestRecord ? itemFromRecord(longestRecord) : null,
    topSessions,
  };
};

const previousSummary = (
  database: SessionQuerySqliteDatabase,
  request: FocusedOverviewRequest,
  generatedAt: string,
  trace?: SessionQuerySqliteTrace,
): FocusedReportSummary | null => {
  if (request.query.range.from === null) {
    return null;
  }
  const from = Date.parse(request.query.range.from);
  const to = request.query.range.to ? Date.parse(request.query.range.to) : Date.parse(generatedAt);
  const span = Math.max(86_400_000, to - from);
  const previousRequest = sessionRequest({
    ...request.query,
    range: { from: new Date(from - span).toISOString(), to: new Date(from - 1).toISOString() },
  });
  const summary = readSummary(database, buildSessionQuerySqlFilter(previousRequest), trace);
  return summary.sessionCount > 0 ? summary : null;
};

const runAdvancedOverview = (
  database: SessionQuerySqliteDatabase,
  request: FocusedOverviewRequest,
  support: FocusedReportSupport,
  trace?: SessionQuerySqliteTrace,
): FocusedOverviewResult => {
  const rowsWithSentinel = executeAll<{ row_json: string }>(
    database,
    `SELECT row_json FROM session_rows ORDER BY ordinal LIMIT ${MAX_PORTABLE_USAGE_ROWS + 1}`,
    [],
    trace,
  );
  if (rowsWithSentinel.length > MAX_PORTABLE_USAGE_ROWS) {
    throw new Error(`Advanced Overview exceeds the ${MAX_PORTABLE_USAGE_ROWS}-row snapshot ceiling`);
  }
  // A fast path before the full decode: this read takes every row of the revision on each Overview load. A row
  // holding only keys the fast path knows, whose read keys pass their rules and whose derived totals agree, is taken
  // as stored; any other row is decoded in full, so it fails as every other read fails. The keys the fast path
  // leaves unchecked are not read here or fail visibly in the answer parser (`OVERVIEW_FAST_PATH_KEYS`).
  return projectFocusedOverviewFromPresentationRows(
    rowsWithSentinel.map(({ row_json: rowJson }) => parseServedOverviewPresentationRow(rowJson)),
    support,
    request,
  );
};

const runOverview = (
  database: SessionQuerySqliteDatabase,
  input: FocusedOverviewRequest,
  trace?: SessionQuerySqliteTrace,
): FocusedOverviewResult => {
  const request = parseFocusedOverviewRequest(input);
  const support = readSupport(database, trace);
  if (request.includeAdvanced) {
    return runAdvancedOverview(database, request, support, trace);
  }
  const visibleFilter = buildSessionQuerySqlFilter(sessionRequest(request.query));
  const timelineFilter = buildSessionQuerySqlFilter(
    sessionRequest({ ...request.query, range: { from: null, to: null } }),
  );
  const summary = readSummary(database, visibleFilter, trace);
  const timelineAggregates = readTimeline(database, timelineFilter, request.timeline.dimension, trace);
  const visibleDays = readDays(database, visibleFilter, trace);
  const sessionSelections = readOverviewSessionSelections(database, request.query, visibleFilter, trace);
  return {
    dateDomain: timelineAggregates.dateDomain,
    metadata: {
      filters: support.filters,
      generatedAt: support.generatedAt,
      omittedRows: support.omittedRows,
      timeZone: support.timeZone,
    },
    requestFingerprint: focusedOverviewFingerprint(request),
    revision: request.query.revision,
    summary,
    timeline: buildFocusedTimelineFromAggregates(timelineAggregates.timeline, request.timeline, request.query.range),
    view: {
      advancedSummary: null,
      executive: readExecutiveOverview(database, visibleFilter, trace),
      heatmap: buildFocusedHeatmapFromAggregates(timelineAggregates.days),
      previousSummary: previousSummary(database, request, support.generatedAt, trace),
      punchcard: null,
      records: buildFocusedRecordsFromAggregates(
        sessionSelections.topSessions[0] ?? null,
        sessionSelections.longest,
        visibleDays,
        timelineAggregates.days,
      ),
      sessionShape: null,
      topSessions: sessionSelections.topSessions,
    },
  };
};

interface AnalyticsAggregateRecord {
  ambiguous: number;
  cache: number;
  cost_sum: number;
  first_ordinal: number;
  fresh: number;
  harness: string;
  inp: number;
  key: string;
  kind: 'harness' | 'harness-provider' | 'model' | 'provider';
  lines_a: number;
  lines_d: number;
  median_cost: number | null;
  partial_price_rows: number;
  priced: number;
  priced_cost_sum: number;
  provider: string;
  sessions: number;
  tools: number;
  total_cost: number;
  turns: number;
  unmeasured_sessions: number;
  unpriced: number;
  unpriced_fresh_tokens: number;
  usage_unavailable: number;
}

interface ProjectAggregateRecord {
  cache: number;
  cost: number;
  first_ordinal: number;
  fresh: number;
  key: string;
  label: string;
  lines_added: number;
  lines_deleted: number;
  measured_sessions: number;
  partial_price_rows: number;
  priced: number;
  sessions: number;
  tools: number;
  turns: number;
  unmeasured_sessions: number;
  unpriced_fresh_tokens: number;
}

const analyticsGroupFromRecord = (record: AnalyticsAggregateRecord): FocusedBreakdownGroup => {
  const lineCount = record.lines_a + record.lines_d;
  return {
    priceMeasurement: priceMeasurementFromSql(record.cost_sum, record.partial_price_rows, record.unpriced_fresh_tokens),
    ambiguous: record.ambiguous,
    cache: record.cache,
    cacheHitPct: record.inp + record.cache > 0 ? (record.cache / (record.inp + record.cache)) * 100 : 0,
    costPer100Lines: lineCount && record.priced ? (record.priced_cost_sum / lineCount) * 100 : null,
    costPercent: record.total_cost > 0 ? (record.cost_sum / record.total_cost) * 100 : 0,
    costPerSession: record.priced ? record.priced_cost_sum / record.priced : null,
    costSum: record.cost_sum,
    fresh: record.fresh,
    harness: record.harness,
    inp: record.inp,
    key: record.key,
    lineCount,
    linesA: record.lines_a,
    linesD: record.lines_d,
    medianCost: record.median_cost,
    priced: record.priced,
    provider: record.provider,
    sessions: record.sessions,
    tools: record.tools,
    turns: record.turns,
    unmeasuredSessions: record.unmeasured_sessions,
    unpriced: record.unpriced,
    unpricedFreshTokens: record.unpriced_fresh_tokens,
    usageUnavailable: record.usage_unavailable,
  };
};

const readAnalyticsGroups = (
  database: SessionQuerySqliteDatabase,
  filter: SqlFilter,
  trace?: SessionQuerySqliteTrace,
): {
  harnesses: FocusedBreakdownGroup[];
  harnessProviders: FocusedBreakdownGroup[];
  models: FocusedBreakdownGroup[];
  providers: FocusedBreakdownGroup[];
} => {
  const records = executeAll<AnalyticsAggregateRecord>(
    database,
    `WITH filtered AS (
      SELECT
        ordinal,
        harness,
        provider,
        provider_display,
        harness_provider_key,
        model_key,
        cost_known,
        cost_approx,
        usage_unavailable,
        sort_ambiguous,
        fresh_tokens,
        unpriced_fresh_tokens,
        tok_in,
        tok_cr,
        tok_cw,
        tok_out,
        lines_added,
        lines_deleted,
        turns,
        tools,
        campaign_key,
        campaign_root,
        ${rootOwnedForkCandidateSql()} AS root_owned_fork
      FROM session_rows
      WHERE ${filter.where}
    ),
    dimensions AS (
      SELECT
        'harness' AS kind,
        harness AS key,
        ordinal,
        harness,
        provider,
        cost_known,
        cost_approx,
        ${partialPriceSql()} AS partial_price,
        usage_unavailable,
        sort_ambiguous,
        fresh_tokens,
        unpriced_fresh_tokens,
        tok_in,
        tok_cr,
        lines_added,
        lines_deleted,
        turns,
        tools,
        campaign_key,
        campaign_root,
        root_owned_fork
      FROM filtered
      UNION ALL
      SELECT
        'provider' AS kind,
        provider_display AS key,
        ordinal,
        harness,
        provider,
        cost_known,
        cost_approx,
        ${partialPriceSql()} AS partial_price,
        usage_unavailable,
        sort_ambiguous,
        fresh_tokens,
        unpriced_fresh_tokens,
        tok_in,
        tok_cr,
        lines_added,
        lines_deleted,
        turns,
        tools,
        campaign_key,
        campaign_root,
        root_owned_fork
      FROM filtered
      UNION ALL
      SELECT
        'harness-provider' AS kind,
        harness_provider_key AS key,
        ordinal,
        harness,
        provider_display AS provider,
        cost_known,
        cost_approx,
        ${partialPriceSql()} AS partial_price,
        usage_unavailable,
        sort_ambiguous,
        fresh_tokens,
        unpriced_fresh_tokens,
        tok_in,
        tok_cr,
        lines_added,
        lines_deleted,
        turns,
        tools,
        campaign_key,
        campaign_root,
        root_owned_fork
      FROM filtered
      UNION ALL
      SELECT
        'model' AS kind,
        segments.model_key AS key,
        filtered.ordinal,
        filtered.harness,
        filtered.provider,
        segments.cost_known,
        segments.cost_approx,
        ${partialPriceSql('segments.')} AS partial_price,
        filtered.usage_unavailable,
        filtered.sort_ambiguous,
        segments.tok_in + segments.tok_out + segments.tok_cw AS fresh_tokens,
        segments.unpriced_fresh_tokens,
        segments.tok_in,
        segments.tok_cr,
        0 AS lines_added,
        0 AS lines_deleted,
        0 AS turns,
        0 AS tools,
        filtered.campaign_key,
        filtered.campaign_root,
        filtered.root_owned_fork
      FROM filtered
      INNER JOIN session_model_segments AS segments USING (ordinal)
    ),
    ${coveredForkCtesSql('dimensions', ['kind', 'key'])},
    grouped AS (
      SELECT
        kind,
        key,
        MIN(ordinal) AS first_ordinal,
        COUNT(*) AS sessions,
        SUM(cost_known) AS priced,
        COUNT(*) - SUM(cost_known) AS unpriced,
        SUM(partial_price) AS partial_price_rows,
        SUM(unpriced_fresh_tokens) AS unpriced_fresh_tokens,
        SUM(usage_unavailable) AS usage_unavailable,
        SUM(sort_ambiguous) AS ambiguous,
        SUM(fresh_tokens) AS fresh,
        SUM(tok_in) AS inp,
        SUM(tok_cr) AS cache,
        SUM(cost_approx) AS cost_sum,
        SUM(CASE WHEN cost_known = 1 THEN cost_approx ELSE 0 END) AS priced_cost_sum,
        SUM(COALESCE(lines_added, 0)) AS lines_a,
        SUM(COALESCE(lines_deleted, 0)) AS lines_d,
        SUM(turns) AS turns,
        SUM(tools) AS tools
      FROM dimensions
      GROUP BY kind, key
    ),
    priced AS (
      SELECT
        kind,
        key,
        cost_approx,
        ROW_NUMBER() OVER (PARTITION BY kind, key ORDER BY cost_approx, ordinal) AS cost_rank,
        COUNT(*) OVER (PARTITION BY kind, key) AS priced_count
      FROM dimensions
      WHERE cost_known = 1
    ),
    medians AS (
      SELECT kind, key, AVG(cost_approx) AS median_cost
      FROM priced
      WHERE cost_rank IN ((priced_count + 1) / 2, (priced_count + 2) / 2)
      GROUP BY kind, key
    ),
    first_rows AS (
      SELECT dimensions.kind, dimensions.key, dimensions.harness, dimensions.provider
      FROM dimensions
      INNER JOIN grouped
        ON grouped.kind = dimensions.kind
        AND grouped.key = dimensions.key
        AND grouped.first_ordinal = dimensions.ordinal
    )
    SELECT
      grouped.*,
      first_rows.harness,
      first_rows.provider,
      medians.median_cost,
      grouped.usage_unavailable - COALESCE(covered.covered_forks, 0) AS unmeasured_sessions,
      SUM(grouped.cost_sum) OVER (PARTITION BY grouped.kind) AS total_cost
    FROM grouped
    INNER JOIN first_rows USING (kind, key)
    LEFT JOIN medians USING (kind, key)
    LEFT JOIN dimensions_covered_forks AS covered USING (kind, key)
    ORDER BY grouped.kind, grouped.cost_sum DESC, grouped.key ASC`,
    filter.params,
    trace,
  );
  const groups = records.map(analyticsGroupFromRecord);
  const groupsForKind = (kind: AnalyticsAggregateRecord['kind']): FocusedBreakdownGroup[] =>
    groups
      .filter((_, index) => records[index]?.kind === kind)
      .sort((left, right) => right.costSum - left.costSum || compareAnalyticsKeys(left.key, right.key));
  return {
    harnesses: groupsForKind('harness'),
    harnessProviders: groupsForKind('harness-provider'),
    models: groupsForKind('model'),
    providers: groupsForKind('provider'),
  };
};

const readProjectGroups = (
  database: SessionQuerySqliteDatabase,
  filter: SqlFilter,
  trace?: SessionQuerySqliteTrace,
): FocusedBreakdownResult['groups']['projects'] =>
  executeAll<ProjectAggregateRecord>(
    database,
    `WITH projected AS MATERIALIZED (
      SELECT
        project_key AS key,
        project_label,
        ordinal,
        fresh_tokens,
        tok_cr,
        tok_cw,
        tok_in,
        tok_out,
        turns,
        tools,
        lines_measured,
        lines_added,
        lines_deleted,
        cost_approx,
        cost_known,
        unpriced_fresh_tokens,
        usage_unavailable,
        campaign_key,
        campaign_root,
        ${rootOwnedForkCandidateSql()} AS root_owned_fork
      FROM session_rows
      WHERE ${filter.where}
    ),
    ${coveredForkCtesSql('projected', ['key'])}
    SELECT
      key,
      MIN(project_label) AS label,
      MIN(ordinal) AS first_ordinal,
      COUNT(*) AS sessions,
      SUM(fresh_tokens) AS fresh,
      SUM(tok_cr) AS cache,
      SUM(turns) AS turns,
      SUM(tools) AS tools,
      SUM(CASE WHEN lines_measured = 1 THEN lines_added ELSE 0 END) AS lines_added,
      SUM(CASE WHEN lines_measured = 1 THEN lines_deleted ELSE 0 END) AS lines_deleted,
      SUM(lines_measured) AS measured_sessions,
      SUM(cost_approx) AS cost,
      SUM(cost_known) AS priced,
      SUM(${partialPriceSql()}) AS partial_price_rows,
      SUM(unpriced_fresh_tokens) AS unpriced_fresh_tokens,
      SUM(usage_unavailable) - COALESCE(MAX(covered.covered_forks), 0) AS unmeasured_sessions
    FROM projected
    LEFT JOIN projected_covered_forks AS covered USING (key)
    GROUP BY key
    ORDER BY cost DESC, fresh DESC, first_ordinal`,
    filter.params,
    trace,
  ).map((record) => ({
    cache: record.cache,
    cost: record.cost,
    fresh: record.fresh,
    key: record.key,
    label: record.label,
    lineMeasurement: {
      measuredSessions: record.measured_sessions,
      totalSessions: record.sessions,
    },
    linesAdded: record.lines_added,
    linesDeleted: record.lines_deleted,
    priced: record.priced,
    priceMeasurement: priceMeasurementFromSql(record.cost, record.partial_price_rows, record.unpriced_fresh_tokens),
    sessions: record.sessions,
    tools: record.tools,
    turns: record.turns,
    unmeasuredSessions: record.unmeasured_sessions,
  }));

const readTokenFlow = (database: SessionQuerySqliteDatabase, filter: SqlFilter, trace?: SessionQuerySqliteTrace) => {
  const counts = executeGet<{ sessions: number; partial: number }>(
    database,
    `SELECT COUNT(*) AS sessions, COALESCE(SUM(CASE WHEN json_extract(row_json, '$.partial') = 1 OR usage_unavailable = 1 THEN 1 ELSE 0 END), 0) AS partial FROM session_rows WHERE ${filter.where}`,
    filter.params,
    trace,
  )!;
  const links = executeAll<TokenFlowContribution>(
    database,
    `WITH filtered AS (SELECT ordinal, project_key, project_label FROM session_rows WHERE ${filter.where})
    SELECT filtered.project_key AS projectKey, MIN(filtered.project_label) AS projectLabel,
      segments.model_key AS model, SUM(segments.tok_in) AS input, SUM(segments.tok_cr) AS cacheRead,
      SUM(segments.tok_cw) AS cacheWrite, SUM(segments.tok_out) AS output
    FROM filtered JOIN session_model_segments AS segments USING (ordinal)
    GROUP BY filtered.project_key, segments.model_key`,
    filter.params,
    trace,
  );
  return buildTokenFlow(links, counts.sessions, counts.partial);
};

const runBreakdown = (
  database: SessionQuerySqliteDatabase,
  input: FocusedBreakdownRequest,
  trace?: SessionQuerySqliteTrace,
): FocusedBreakdownResult => {
  const request = parseFocusedBreakdownRequest(input);
  const support = readSupport(database, trace);
  const filter = buildSessionQuerySqlFilter(sessionRequest(request.query));
  const groups = readAnalyticsGroups(database, filter, trace);
  return {
    context: {
      ...(support.projectGroupConfigs === undefined ? {} : { projectGroupConfigs: support.projectGroupConfigs }),
      ...(support.projectGroups === undefined ? {} : { projectGroups: support.projectGroups }),
      ...(support.warnings === undefined ? {} : { warnings: support.warnings }),
    },
    groups: { ...groups, projects: readProjectGroups(database, filter, trace) },
    ...(request.includeObservatory ? { tokenFlow: readTokenFlow(database, filter, trace) } : {}),
    requestFingerprint: focusedBreakdownFingerprint(request),
    revision: request.query.revision,
  };
};

const runSupport = (
  database: SessionQuerySqliteDatabase,
  input: FocusedRevisionRequest,
  trace?: SessionQuerySqliteTrace,
): FocusedSupportResult => {
  const request = parseFocusedRevisionRequest(input);
  const optionCounts = executeGet<{
    first_time: number | null;
    harness_count: number;
    last_time: number | null;
    machine_count: number;
    provider_scope_count: number;
  }>(
    database,
    `SELECT
      MIN(active_time) AS first_time,
      MAX(active_time) AS last_time,
      COUNT(DISTINCT harness) AS harness_count,
      COUNT(DISTINCT CASE WHEN machine_id <> '' THEN machine_id END) AS machine_count,
      COUNT(DISTINCT provider_scope_key) AS provider_scope_count
    FROM session_rows`,
    [],
    trace,
  ) ?? { first_time: null, harness_count: 0, last_time: null, machine_count: 0, provider_scope_count: 0 };
  const options = executeAll<{ kind: 'harness' | 'machine'; label: string; value: string }>(
    database,
    `SELECT 'harness' AS kind, harness AS label, harness AS value FROM (
       SELECT DISTINCT harness FROM session_rows ORDER BY harness LIMIT 100
     )
     UNION ALL
     SELECT 'machine' AS kind, label, value FROM (
       SELECT machine_id AS value, COALESCE(MIN(NULLIF(machine_label, '')), machine_id) AS label
       FROM session_rows WHERE machine_id <> '' GROUP BY machine_id ORDER BY label, value LIMIT 100
     )`,
    [],
    trace,
  );
  const harness = options.filter(({ kind }) => kind === 'harness').map(({ value }) => value);
  const machine = options.filter(({ kind }) => kind === 'machine').map(({ label, value }) => ({ label, value }));
  const providerRows = executeAll<{ row_json: string }>(
    database,
    `SELECT row_json FROM session_rows
     WHERE ordinal IN (
       SELECT MIN(ordinal) FROM session_rows GROUP BY provider_scope_key
     )
     ORDER BY ordinal
     LIMIT 100`,
    [],
    trace,
  ).map(({ row_json }) => parseServedPresentationRow(row_json));
  return projectFocusedSupport(
    readSupport(database, trace),
    {
      harness: harness.slice(0, 100),
      machine: machine.slice(0, 100),
      truncated:
        optionCounts.harness_count > 100 || optionCounts.machine_count > 100 || optionCounts.provider_scope_count > 100,
    },
    request,
    {
      dateDomain: buildFocusedDateDomain(
        [optionCounts.first_time, optionCounts.last_time].filter((time): time is number => time !== null),
      ),
      providerRows,
      sourceOmissions: {
        harnessOptionsOmitted: Math.max(0, optionCounts.harness_count - harness.length),
        machineOptionsOmitted: Math.max(0, optionCounts.machine_count - machine.length),
        providerRowsOmitted: Math.max(0, optionCounts.provider_scope_count - providerRows.length),
      },
    },
  );
};

export const executeFocusedReportQuery = (
  database: SessionQuerySqliteDatabase,
  kind: FocusedReportQueryKind,
  request: unknown,
  trace?: SessionQuerySqliteTrace,
): FocusedReportQueryResult => {
  if (kind === 'overview') {
    return runOverview(database, parseFocusedOverviewRequest(request), trace);
  }
  if (kind === 'breakdown') {
    return runBreakdown(database, parseFocusedBreakdownRequest(request), trace);
  }
  return runSupport(database, parseFocusedRevisionRequest(request), trace);
};
