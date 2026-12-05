import { isRecord } from '@ai-usage/report-core/datasets';
import { type ApiPriceMeasurement, combineApiPriceMeasurements } from '@ai-usage/report-core/provenance';
import {
  parseSessionDetailRequest,
  type SessionDetailAnchorResult,
  type SessionDetailRequest,
  sessionDetailRequestFingerprint,
  sessionDetailSourceAuthorities,
  sessionProjectionFactsForSerializedRow,
} from '@ai-usage/report-core/session-detail';
import type {
  CampaignChronology,
  CampaignChronologyAccumulator,
  SessionCampaignChildrenRequest,
  SessionCampaignChildrenResult,
  SessionNeighborRequest,
  SessionNeighborResult,
  SessionPageItem,
  SessionPageResult,
  SessionPresentationRow,
  SessionQueryRequest,
  SessionQuerySort,
  SessionSortField,
} from '@ai-usage/report-core/session-query';
import {
  createCampaignChronologyAccumulator,
  parseSessionCampaignChildrenRequest,
  parseSessionLookupRequest,
  parseSessionNeighborRequest,
  parseSessionQueryRequest,
  type SessionLookupRequest,
  type SessionLookupResult,
  sessionCampaignChildrenFingerprint,
  sessionCampaignCostFields,
  sessionLookupFingerprint,
  sessionNeighborFingerprint,
  sessionQueryFingerprint,
} from '@ai-usage/report-core/session-query';
import { parseSessionVcsContext, type SessionVcsContext } from '@ai-usage/report-core/session-vcs';
import { usageRowApiPriceMeasurement } from '@ai-usage/report-core/usage-row';
import { SERVED_REPORT_PROJECTION_SCHEMA_VERSION, type SqliteQueryBinding } from './served-revision';
import { createSessionQueryExactRevisionCache } from './session-query-exact-revision-cache';
import { measureSessionQueryPerfPhase, recordSessionQueryPerfCounter } from './session-query-perf';

export type SessionQueryKind =
  | 'campaign-children'
  | 'neighbors'
  | 'session-detail-anchor'
  | 'session-lookup'
  | 'sessions';

export interface SessionQuerySqliteStatement {
  all: (...params: SqliteQueryBinding[]) => unknown[];
  get: (...params: SqliteQueryBinding[]) => unknown;
  iterate: (...params: SqliteQueryBinding[]) => IterableIterator<unknown>;
}

export interface SessionQuerySqliteDatabase {
  query: (sql: string) => SessionQuerySqliteStatement;
}

export type SessionQuerySqliteTrace = (query: { params: readonly SqliteQueryBinding[]; sql: string }) => void;

const CURSOR_PATTERN = /^sq1\.([0-9a-f]{16})\.([0-9a-z]+)$/;
const CAMPAIGN_EXACT_COST_SORT_FIELDS = new Set<SessionSortField>(['actual', 'cost', 'quota']);
const EMPTY_API_PRICE_MEASUREMENT = {
  knownCost: 0,
  state: 'zero',
  unpricedFreshTokens: 0,
} as const satisfies ApiPriceMeasurement;
const withoutSource = (row: Record<string, unknown>): Record<string, unknown> => {
  const { source: _source, ...projectionRow } = row;
  return projectionRow;
};
const SORT_COLUMN_BY_FIELD = {
  actual: 'sort_actual',
  ambiguous: 'sort_ambiguous',
  cache: 'sort_cache',
  calls: 'sort_calls',
  cost: 'sort_cost',
  date: 'sort_date',
  duration: 'sort_duration',
  fresh: 'sort_fresh',
  harness: 'sort_harness_rank',
  lines: 'sort_lines',
  machine: 'sort_machine_rank',
  model: 'sort_model_rank',
  partial: 'sort_partial',
  project: 'sort_project_rank',
  provider: 'sort_provider_rank',
  quota: 'sort_quota',
  rtkSaved: 'sort_rtk_saved',
  session: 'sort_session_rank',
  subagent: 'sort_subagent',
  tokCw: 'sort_tok_cw',
  tokIn: 'sort_tok_in',
  tokOut: 'sort_tok_out',
  tools: 'sort_tools',
  total: 'sort_total',
  turns: 'sort_turns',
} as const satisfies Record<SessionSortField, string>;

interface CountRecord {
  item_count: number;
  session_count: number;
}

interface ItemRecord {
  actual_unknown_count?: number;
  ambiguous: number | null;
  calls: number | null;
  campaign_key: string | null;
  chronology?: CampaignChronology;
  classifier_count: number | null;
  classifier_fresh_tokens: number | null;
  cost_actual: number | null;
  cost_approx: number | null;
  cost_known: number | null;
  cost_quota: number | null;
  duration_ms: number | null;
  fresh_tokens: number | null;
  item_kind: 'campaign';
  latest_active_date: string | null;
  latest_active_time: number | null;
  line_delta: number | null;
  lines_added: number | null;
  lines_deleted: number | null;
  partial: number | null;
  price_measurement?: ApiPriceMeasurement;
  quota_declared?: boolean;
  quota_unknown_count?: number;
  root_ordinal: number;
  row_json?: string;
  rtk_command_count: number | null;
  rtk_input_tokens: number | null;
  rtk_output_tokens: number | null;
  rtk_saved_tokens: number | null;
  sort_date: number;
  tok_cr: number | null;
  tok_cw: number | null;
  tok_in: number | null;
  tok_out: number | null;
  token_total: number | null;
  tools: number | null;
  total_count: number | null;
  turns: number | null;
  usage_unavailable: number | null;
  visible_count: number | null;
}

interface NeighborRecord {
  next_json: string | null;
  previous_json: string | null;
}

interface SessionDetailAnchorRecord {
  source_authority: string;
  source_row_json: string;
}

interface CampaignCostRecord {
  campaign_key: string;
  contributes_to_totals: number | null;
  cost_actual: number | null;
  cost_approx: number;
  cost_known: number;
  cost_quota: number | null;
  row_json: string;
}

interface CampaignSummaryTotals {
  actual: number | null;
  actualUnknownCount: number;
  priceMeasurement: ApiPriceMeasurement;
  quota: number | null;
  quotaDeclared: boolean;
  quotaUnknownCount: number;
  timing: CampaignChronologyAccumulator;
}

/** `sumNullable` of the pure engine, one member at a time: unknown until a member has a value. */
const addNullableMember = (total: number | null, value: number | null): number | null =>
  value === null ? total : (total ?? 0) + value;

interface CampaignRootRecord {
  ordinal: number;
  row_json: string;
}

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

const fnv1a64 = (value: string): string => {
  let hash = 0xcbf29ce484222325n;
  for (const character of value) {
    // FNV-1a is deliberately defined in terms of an XOR step.
    // biome-ignore lint/suspicious/noBitwiseOperators: The bitwise operation is intrinsic to this hash.
    hash ^= BigInt(character.codePointAt(0) ?? 0);
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, '0');
};

const cursorScopeHash = (revision: string, requestFingerprint: string): string =>
  fnv1a64(`${revision}\n${requestFingerprint}`);

const createPageCursor = (revision: string, requestFingerprint: string, offset: number): string =>
  `sq1.${cursorScopeHash(revision, requestFingerprint)}.${offset.toString(36)}`;

const offsetFromCursor = (cursor: string | null, revision: string, requestFingerprint: string): number => {
  if (cursor === null) {
    return 0;
  }
  const match = CURSOR_PATTERN.exec(cursor);
  if (!match || match[1] !== cursorScopeHash(revision, requestFingerprint)) {
    throw new Error('Session query cursor does not match the requested revision and query');
  }
  const offset = Number.parseInt(match[2] ?? '', 36);
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new Error('Session query cursor contains an invalid offset');
  }
  return offset;
};

export const assertSessionQueryCursorScope = (
  cursor: string | null,
  revision: string,
  requestFingerprint: string,
): void => {
  offsetFromCursor(cursor, revision, requestFingerprint);
};

export const buildSessionQuerySqlFilter = (request: SessionQueryRequest, alias = 'session_rows') => {
  const conditions: string[] = [];
  const params: SqliteQueryBinding[] = [];
  const add = (condition: string, ...values: SqliteQueryBinding[]): void => {
    conditions.push(condition);
    params.push(...values);
  };
  if (request.filters.query) {
    add(`instr(${alias}.search_text, ?) > 0`, request.filters.query);
  }
  if (request.filters.harness.length > 0) {
    add(`${alias}.harness IN (${request.filters.harness.map(() => '?').join(', ')})`, ...request.filters.harness);
  }
  if (request.filters.machine.length > 0) {
    add(`${alias}.machine_id IN (${request.filters.machine.map(() => '?').join(', ')})`, ...request.filters.machine);
  }
  if (request.filters.localTimeCell !== undefined) {
    const { hour, weekday } = request.filters.localTimeCell;
    add(`${alias}.local_time_weekday = ? AND ${alias}.local_time_hour = ?`, weekday, hour);
  }
  if (request.filters.origin?.length) {
    add(
      `(${alias}.origin IS NULL OR ${alias}.origin IN (${request.filters.origin.map(() => '?').join(', ')}))`,
      ...request.filters.origin,
    );
  }
  if (request.filters.fields.campaign !== undefined) {
    add(`${alias}.campaign_key = ?`, request.filters.fields.campaign);
  }
  if (request.filters.fields.provider !== undefined) {
    add(`${alias}.provider_display = ?`, request.filters.fields.provider);
  }
  if (request.filters.fields.model !== undefined) {
    add(
      `EXISTS (
        SELECT 1
        FROM session_model_filter_keys AS filtered_model_keys
        WHERE filtered_model_keys.ordinal = ${alias}.ordinal
          AND filtered_model_keys.model_key = ?
      )`,
      request.filters.fields.model,
    );
  }
  if (request.filters.fields.project !== undefined) {
    add(`${alias}.project_key = ?`, request.filters.fields.project);
  }
  if (request.range.from !== null) {
    add(`${alias}.active_time IS NOT NULL AND ${alias}.active_time >= ?`, Date.parse(request.range.from));
  }
  if (request.range.to !== null) {
    add(`${alias}.active_time IS NOT NULL AND ${alias}.active_time <= ?`, Date.parse(request.range.to));
  }
  return { params, where: conditions.length === 0 ? '1 = 1' : conditions.join(' AND ') };
};

export const buildSessionQuerySqlOrder = (
  sort: readonly SessionQuerySort[],
  identityColumn: string,
  ordinalColumn: string,
): string => {
  const clauses = sort.map(({ desc, id }) => {
    const column = SORT_COLUMN_BY_FIELD[id];
    return `${column} ${desc ? 'DESC' : 'ASC'}`;
  });
  clauses.push(`${identityColumn} ASC`, `${ordinalColumn} ASC`);
  return clauses.join(', ');
};

const CAMPAIGN_ROLLUP_COLUMNS = [
  'active_date',
  'active_time',
  'calls',
  'campaign_key',
  'campaign_root',
  'campaign_total_count',
  'cost_actual',
  'cost_approx',
  'cost_known',
  'cost_quota',
  'fresh_tokens',
  'line_delta',
  'lines_added',
  'lines_deleted',
  'ordinal',
  'origin',
  'rtk_command_count',
  'rtk_input_tokens',
  'rtk_output_tokens',
  'rtk_saved_tokens',
  'sort_ambiguous',
  'sort_date',
  'sort_partial',
  'sort_subagent',
  'tok_cr',
  'tok_cw',
  'tok_in',
  'tok_out',
  'token_total',
  'tools',
  'turns',
  'usage_unavailable',
] as const;

const campaignRollupProjection = (alias: string): string =>
  CAMPAIGN_ROLLUP_COLUMNS.map((column) => [alias, column].join('.')).join(', ');

const filteredCte = (where: string): string => `filtered AS (SELECT * FROM session_rows WHERE ${where})`;

const campaignFilteredCte = (where: string): string =>
  `filtered AS MATERIALIZED (SELECT ${campaignRollupProjection('session_rows')} FROM session_rows WHERE ${where})`;

const campaignRollupCte = (includeMissingClassifiers: boolean): string => {
  if (!includeMissingClassifiers) {
    return 'campaign_rollup AS (SELECT * FROM filtered)';
  }
  return `campaign_rollup AS (
  SELECT * FROM filtered
  UNION ALL
  SELECT ${campaignRollupProjection('classifier')}
  FROM session_rows AS classifier
  WHERE classifier.origin = 'classifier'
    AND classifier.ordinal NOT IN (SELECT ordinal FROM filtered)
    AND classifier.campaign_key IN (
      SELECT campaign_key
      FROM filtered
      WHERE campaign_key IS NOT NULL
    )
)`;
};

const campaignProjectionCtes = `campaign_visible_counts AS (
  SELECT campaign_key, COUNT(*) AS visible_count
  FROM filtered
  WHERE campaign_key IS NOT NULL
  GROUP BY campaign_key
),
campaign_latest_candidates AS (
  SELECT
    campaign_key,
    active_date,
    active_time,
    sort_date,
    ROW_NUMBER() OVER (
      PARTITION BY campaign_key
      ORDER BY sort_date DESC, ordinal ASC
    ) AS latest_position
  FROM filtered
  WHERE campaign_key IS NOT NULL
),
campaign_latest_rows AS (
  SELECT campaign_key, active_date, active_time, sort_date
  FROM campaign_latest_candidates
  WHERE latest_position = 1
)`;

const campaignExactCostCtes = `campaign_cost_rows AS (
  SELECT
    campaign_key,
    ROW_NUMBER() OVER (
      PARTITION BY campaign_key
      ORDER BY campaign_root DESC, ordinal ASC
    ) AS cost_position,
    COUNT(*) OVER (PARTITION BY campaign_key) AS cost_count,
    cost_actual,
    cost_approx,
    cost_known,
    cost_quota
  FROM campaign_rollup
  WHERE campaign_key IS NOT NULL
),
campaign_cost_totals(
  campaign_key,
  cost_position,
  cost_count,
  cost_actual,
  cost_actual_present,
  cost_approx,
  cost_known,
  cost_quota,
  cost_quota_present
) AS (
  SELECT
    campaign_key,
    cost_position,
    cost_count,
    COALESCE(cost_actual, 0),
    CASE WHEN cost_actual IS NULL THEN 0 ELSE 1 END,
    cost_approx,
    cost_known,
    COALESCE(cost_quota, 0),
    CASE WHEN cost_quota IS NULL THEN 0 ELSE 1 END
  FROM campaign_cost_rows
  WHERE cost_position = 1
  UNION ALL
  SELECT
    next.campaign_key,
    next.cost_position,
    next.cost_count,
    total.cost_actual + COALESCE(next.cost_actual, 0),
    CASE WHEN total.cost_actual_present = 1 OR next.cost_actual IS NOT NULL THEN 1 ELSE 0 END,
    total.cost_approx + next.cost_approx,
    CASE WHEN total.cost_known = 1 AND next.cost_known = 1 THEN 1 ELSE 0 END,
    total.cost_quota + COALESCE(next.cost_quota, 0),
    CASE WHEN total.cost_quota_present = 1 OR next.cost_quota IS NOT NULL THEN 1 ELSE 0 END
  FROM campaign_cost_totals AS total
  INNER JOIN campaign_cost_rows AS next
    ON next.campaign_key = total.campaign_key AND next.cost_position = total.cost_position + 1
),
campaign_cost_summary AS (
  SELECT
    campaign_key,
    CASE WHEN cost_actual_present = 1 THEN cost_actual ELSE NULL END AS cost_actual,
    cost_approx,
    cost_known,
    CASE WHEN cost_quota_present = 1 THEN cost_quota ELSE NULL END AS cost_quota
  FROM campaign_cost_totals
  WHERE cost_position = cost_count
)`;

const campaignItemCte = (useExactCostSort: boolean): string => `campaign_items AS (
  SELECT
    'campaign' AS item_kind,
    'campaign:' || visible.campaign_key AS item_identity,
    MIN(visible.ordinal) AS item_ordinal,
    MIN(root.ordinal) AS root_ordinal,
    visible.campaign_key,
    MAX(visible_counts.visible_count) AS visible_count,
    MAX(visible.campaign_total_count) AS total_count,
    SUM(CASE WHEN visible.origin = 'classifier' THEN 1 ELSE 0 END) AS classifier_count,
    SUM(CASE WHEN visible.origin = 'classifier' THEN visible.fresh_tokens ELSE 0 END) AS classifier_fresh_tokens,
    MAX(latest.active_date) AS latest_active_date,
    MAX(latest.active_time) AS latest_active_time,
    MAX(latest.sort_date) AS sort_date,
    root.sort_session,
    root.sort_harness,
    root.sort_machine,
    root.sort_provider,
    root.sort_project,
    root.sort_model,
    root.sort_session_rank,
    root.sort_harness_rank,
    root.sort_machine_rank,
    root.sort_provider_rank,
    root.sort_project_rank,
    root.sort_model_rank,
    root.campaign_item_identity_rank AS item_identity_rank,
    SUM(visible.tok_in) AS sort_tok_in,
    SUM(visible.tok_out) AS sort_tok_out,
    SUM(visible.tok_cr) AS sort_cache,
    SUM(visible.tok_cw) AS sort_tok_cw,
    SUM(visible.fresh_tokens) AS sort_fresh,
    SUM(visible.token_total) AS sort_total,
    CASE WHEN SUM(visible.rtk_input_tokens) = 0 THEN 0
      ELSE SUM(visible.rtk_saved_tokens) * 100.0 / SUM(visible.rtk_input_tokens) END AS sort_rtk_saved,
    ${
      useExactCostSort
        ? 'CASE WHEN MAX(exact_cost.cost_known) = 1 OR MAX(exact_cost.cost_approx) > 0 THEN MAX(exact_cost.cost_approx) ELSE -1e999 END'
        : 'CASE WHEN MIN(visible.cost_known) = 1 OR SUM(visible.cost_approx) > 0 THEN SUM(visible.cost_approx) ELSE -1e999 END'
    } AS sort_cost,
    COALESCE(${useExactCostSort ? 'MAX(exact_cost.cost_actual)' : 'SUM(visible.cost_actual)'}, -1e999) AS sort_actual,
    COALESCE(${useExactCostSort ? 'MAX(exact_cost.cost_quota)' : 'SUM(visible.cost_quota)'}, 0) AS sort_quota,
    COALESCE(MAX(root.duration_ms), 0) AS sort_duration,
    SUM(visible.calls) AS sort_calls,
    SUM(visible.turns) AS sort_turns,
    SUM(visible.tools) AS sort_tools,
    COALESCE(SUM(visible.line_delta), 0) AS sort_lines,
    MAX(visible.sort_subagent) AS sort_subagent,
    MAX(visible.sort_partial) AS sort_partial,
    MAX(visible.sort_ambiguous) AS sort_ambiguous,
    CASE WHEN COUNT(visible.cost_actual) = 0 THEN NULL ELSE SUM(visible.cost_actual) END AS cost_actual,
    SUM(visible.cost_approx) AS cost_approx,
    MIN(visible.cost_known) AS cost_known,
    CASE WHEN COUNT(visible.cost_quota) = 0 THEN NULL ELSE SUM(visible.cost_quota) END AS cost_quota,
    MAX(root.duration_ms) AS duration_ms,
    SUM(visible.fresh_tokens) AS fresh_tokens,
    CASE WHEN COUNT(visible.line_delta) = 0 THEN NULL ELSE SUM(visible.line_delta) END AS line_delta,
    CASE WHEN COUNT(visible.lines_added) = 0 THEN NULL ELSE SUM(visible.lines_added) END AS lines_added,
    CASE WHEN COUNT(visible.lines_deleted) = 0 THEN NULL ELSE SUM(visible.lines_deleted) END AS lines_deleted,
    SUM(visible.rtk_command_count) AS rtk_command_count,
    SUM(visible.rtk_input_tokens) AS rtk_input_tokens,
    SUM(visible.rtk_output_tokens) AS rtk_output_tokens,
    SUM(visible.rtk_saved_tokens) AS rtk_saved_tokens,
    SUM(visible.tok_cr) AS tok_cr,
    SUM(visible.tok_cw) AS tok_cw,
    SUM(visible.tok_in) AS tok_in,
    SUM(visible.tok_out) AS tok_out,
    SUM(visible.token_total) AS token_total,
    SUM(visible.calls) AS calls,
    SUM(visible.turns) AS turns,
    SUM(visible.tools) AS tools,
    MIN(visible.usage_unavailable) AS usage_unavailable,
    MAX(visible.sort_partial) AS partial,
    MAX(visible.sort_ambiguous) AS ambiguous
  FROM campaign_rollup AS visible
  INNER JOIN session_rows AS root
    ON root.campaign_key = visible.campaign_key AND root.campaign_root = 1
  INNER JOIN campaign_visible_counts AS visible_counts
    ON visible_counts.campaign_key = visible.campaign_key
  INNER JOIN campaign_latest_rows AS latest
    ON latest.campaign_key = visible.campaign_key
  ${
    useExactCostSort
      ? `INNER JOIN campaign_cost_summary AS exact_cost
    ON exact_cost.campaign_key = visible.campaign_key`
      : ''
  }
  WHERE visible.campaign_key IS NOT NULL
  GROUP BY visible.campaign_key
)`;

const parsePresentationRow = (serialized: string): SessionPresentationRow =>
  JSON.parse(serialized) as SessionPresentationRow;

const campaignDisplayRow = (record: ItemRecord): SessionPresentationRow => {
  if (record.row_json === undefined) {
    throw new Error('Session query database omitted a paged campaign root');
  }
  const root = parsePresentationRow(record.row_json);
  const rootWithoutModelAttribution = { ...root };
  Reflect.deleteProperty(rootWithoutModelAttribution, 'modelSegments');
  Reflect.deleteProperty(rootWithoutModelAttribution, 'costQuota');
  if (
    record.campaign_key === null ||
    record.visible_count === null ||
    record.total_count === null ||
    record.classifier_count === null ||
    record.classifier_fresh_tokens === null ||
    record.calls === null ||
    record.cost_approx === null ||
    record.cost_known === null ||
    record.fresh_tokens === null ||
    record.rtk_command_count === null ||
    record.rtk_input_tokens === null ||
    record.rtk_output_tokens === null ||
    record.rtk_saved_tokens === null ||
    record.tok_cr === null ||
    record.tok_cw === null ||
    record.tok_in === null ||
    record.tok_out === null ||
    record.token_total === null ||
    record.tools === null ||
    record.turns === null ||
    record.usage_unavailable === null ||
    record.ambiguous === null ||
    record.price_measurement === undefined ||
    record.actual_unknown_count === undefined ||
    record.quota_declared === undefined ||
    record.quota_unknown_count === undefined ||
    record.partial === null
  ) {
    throw new Error('Session query database returned an incomplete campaign item');
  }
  return {
    ...rootWithoutModelAttribution,
    activeDate: record.latest_active_date,
    activeTime: record.latest_active_time,
    ambiguous: record.ambiguous === 1,
    calls: record.calls,
    campaignClassifierCount: record.classifier_count,
    campaignClassifierFreshTokens: record.classifier_fresh_tokens,
    campaignKey: record.campaign_key,
    campaignTotalCount: record.total_count,
    campaignVisibleCount: record.visible_count,
    ...sessionCampaignCostFields({
      actualCost: record.cost_actual,
      actualUnknownCount: record.actual_unknown_count,
      costQuota: record.cost_quota,
      quotaDeclared: record.quota_declared,
      quotaUnknownCount: record.quota_unknown_count,
    }),
    costApprox: record.cost_approx,
    costKnown: record.cost_known === 1,
    durationMs: record.duration_ms,
    freshTokens: record.fresh_tokens,
    lineDelta: record.line_delta,
    linesAdded: record.lines_added,
    linesDeleted: record.lines_deleted,
    partial: record.partial === 1,
    priceMeasurement: record.price_measurement,
    rtkCommandCount: record.rtk_command_count,
    rtkInputTokens: record.rtk_input_tokens,
    rtkOutputTokens: record.rtk_output_tokens,
    rtkSavedTokens: record.rtk_saved_tokens,
    sessionLabel: root.sessionLabel,
    sortDate: record.sort_date,
    tokCr: record.tok_cr,
    tokCw: record.tok_cw,
    tokenTotal: record.token_total,
    tokIn: record.tok_in,
    tokOut: record.tok_out,
    tools: record.tools,
    turns: record.turns,
    usageUnavailable: record.usage_unavailable === 1,
  };
};

const hydrateCampaignRoots = (
  database: SessionQuerySqliteDatabase,
  records: ItemRecord[],
  trace?: SessionQuerySqliteTrace,
): void => {
  const rootOrdinals = [...new Set(records.map((record) => record.root_ordinal))];
  if (rootOrdinals.length === 0) {
    return;
  }
  const roots = executeAll<CampaignRootRecord>(
    database,
    `SELECT ordinal, row_json FROM session_rows WHERE ordinal IN (${rootOrdinals.map(() => '?').join(', ')})`,
    rootOrdinals,
    trace,
  );
  const rootJsonByOrdinal = new Map(roots.map((root) => [root.ordinal, root.row_json]));
  for (const record of records) {
    const rowJson = rootJsonByOrdinal.get(record.root_ordinal);
    if (rowJson === undefined) {
      throw new Error('Session query database omitted a paged campaign root');
    }
    record.row_json = rowJson;
  }
};

const hydrateCampaignSummaries = (
  database: SessionQuerySqliteDatabase,
  records: ItemRecord[],
  filter: { params: SqliteQueryBinding[]; where: string },
  trace?: SessionQuerySqliteTrace,
): void => {
  const campaignRecords = records.filter(
    (record): record is ItemRecord & { campaign_key: string } => record.campaign_key !== null,
  );
  const campaignKeys = [...new Set(campaignRecords.map((record) => record.campaign_key))];
  if (campaignKeys.length === 0) {
    return;
  }
  const sql = `SELECT campaign_key, cost_actual, cost_approx, cost_known, cost_quota, row_json,
      ((${filter.where}) OR origin = 'classifier') AS contributes_to_totals
    FROM session_rows
    WHERE campaign_key IN (${campaignKeys.map(() => '?').join(', ')})
    ORDER BY campaign_key, campaign_root DESC, ordinal`;
  const params = [...filter.params, ...campaignKeys];
  trace?.({ params, sql });
  const totals = new Map<string, CampaignSummaryTotals>();
  for (const value of database.query(sql).iterate(...params)) {
    const row = value as CampaignCostRecord;
    const total: CampaignSummaryTotals = totals.get(row.campaign_key) ?? {
      actual: null,
      actualUnknownCount: 0,
      priceMeasurement: EMPTY_API_PRICE_MEASUREMENT,
      quota: null,
      quotaDeclared: false,
      quotaUnknownCount: 0,
      timing: createCampaignChronologyAccumulator(),
    };
    const member = parsePresentationRow(row.row_json);
    total.timing.add(member);
    if (row.contributes_to_totals === 1) {
      total.actual = addNullableMember(total.actual, row.cost_actual);
      total.actualUnknownCount += row.cost_actual === null ? 1 : 0;
      total.priceMeasurement = combineApiPriceMeasurements([
        total.priceMeasurement,
        usageRowApiPriceMeasurement(member),
      ]);
      total.quota = addNullableMember(total.quota, row.cost_quota);
      total.quotaDeclared ||= Object.hasOwn(member, 'costQuota');
      total.quotaUnknownCount += row.cost_quota === null ? 1 : 0;
    }
    totals.set(row.campaign_key, total);
  }
  for (const record of campaignRecords) {
    const total = totals.get(record.campaign_key);
    if (!total) {
      throw new Error('Session query database omitted a paged campaign aggregate');
    }
    record.cost_actual = total.actual;
    record.cost_approx = total.priceMeasurement.knownCost;
    record.cost_known = total.priceMeasurement.state === 'partially measured' ? 0 : 1;
    record.cost_quota = total.quota;
    record.actual_unknown_count = total.actualUnknownCount;
    record.quota_declared = total.quotaDeclared;
    record.quota_unknown_count = total.quotaUnknownCount;
    record.price_measurement = total.priceMeasurement;
    record.chronology = total.timing.finish();
  }
};

interface SessionQueryTotalsCacheEntry {
  itemCount: number;
  sessionCount: number;
}

/**
 * Exact-revision reuse across OFFSET pages. Readers open a fresh SQLite connection per
 * request, so identity is revision + capture fingerprint + query fingerprint rather than the
 * ephemeral database object.
 */
const SESSION_QUERY_TOTALS_CACHE_LIMIT = 64;
const SESSION_QUERY_PROJECTION_CACHE_LIMIT = 8;
const sessionQueryExactRevisionCache = createSessionQueryExactRevisionCache<SessionQueryTotalsCacheEntry, ItemRecord[]>(
  {
    projections: SESSION_QUERY_PROJECTION_CACHE_LIMIT,
    totals: SESSION_QUERY_TOTALS_CACHE_LIMIT,
  },
);

const sessionQueryCaptureFingerprint = (
  database: SessionQuerySqliteDatabase,
  trace?: SessionQuerySqliteTrace,
): string =>
  measureSessionQueryPerfPhase('identity', () => {
    const metadata = executeGet<{ capture_fingerprint: string }>(
      database,
      'SELECT capture_fingerprint FROM metadata LIMIT 1',
      [],
      trace,
    );
    if (!metadata?.capture_fingerprint) {
      throw new Error('Session query database omitted its capture fingerprint');
    }
    return metadata.capture_fingerprint;
  });

const sessionQueryPageIdentity = (
  database: SessionQuerySqliteDatabase,
  revision: string,
  requestFingerprint: string,
  trace?: SessionQuerySqliteTrace,
): string => {
  recordSessionQueryPerfCounter('identityChecks');
  return `${revision}\0${sessionQueryCaptureFingerprint(database, trace)}\0${requestFingerprint}`;
};

export const resetSessionQueryTotalsCacheForTests = (): void => {
  sessionQueryExactRevisionCache.reset();
};

const resolveSessionQueryTotals = (
  database: SessionQuerySqliteDatabase,
  request: SessionQueryRequest,
  identity: string,
  filter: ReturnType<typeof buildSessionQuerySqlFilter>,
  trace?: SessionQuerySqliteTrace,
): SessionQueryTotalsCacheEntry => {
  if (request.cursor !== null) {
    const cached = sessionQueryExactRevisionCache.totals(identity);
    if (cached) {
      recordSessionQueryPerfCounter('totalsCacheHits');
      return cached;
    }
  }
  recordSessionQueryPerfCounter('totalsCacheMisses');
  const countSql = `SELECT
    COUNT(*) AS session_count,
    COUNT(DISTINCT campaign_key) AS item_count
    FROM session_rows
    WHERE ${filter.where}`;
  const counts = measureSessionQueryPerfPhase(
    'count',
    () =>
      executeGet<CountRecord>(database, countSql, filter.params, trace) ?? {
        item_count: 0,
        session_count: 0,
      },
  );
  const totals = { itemCount: counts.item_count, sessionCount: counts.session_count };
  sessionQueryExactRevisionCache.rememberTotals(identity, totals);
  return totals;
};

const resolveSessionQueryProjection = (
  database: SessionQuerySqliteDatabase,
  identity: string,
  filter: ReturnType<typeof buildSessionQuerySqlFilter>,
  order: string,
  useExactCostSort: boolean,
  trace?: SessionQuerySqliteTrace,
): ItemRecord[] => {
  const cached = sessionQueryExactRevisionCache.projection(identity);
  if (cached) {
    recordSessionQueryPerfCounter('projectionCacheHits');
    return cached;
  }
  recordSessionQueryPerfCounter('projectionCacheMisses');
  const campaignCtes = [
    campaignFilteredCte(filter.where),
    campaignRollupCte(filter.where !== '1 = 1'),
    campaignProjectionCtes,
    ...(useExactCostSort ? [campaignExactCostCtes] : []),
    campaignItemCte(useExactCostSort),
  ].join(',\n');
  const pageSql = `WITH${useExactCostSort ? ' RECURSIVE' : ''} ${campaignCtes}
    SELECT * FROM campaign_items ORDER BY ${order}`;
  const records = measureSessionQueryPerfPhase('projection', () =>
    executeAll<ItemRecord>(database, pageSql, [...filter.params], trace),
  );
  sessionQueryExactRevisionCache.rememberProjection(identity, records);
  return records;
};

const runSessionPage = (
  database: SessionQuerySqliteDatabase,
  input: SessionQueryRequest,
  trace?: SessionQuerySqliteTrace,
): SessionPageResult => {
  const request = parseSessionQueryRequest(input);
  const requestFingerprint = sessionQueryFingerprint(request);
  const offset = offsetFromCursor(request.cursor, request.revision, requestFingerprint);
  const filter = buildSessionQuerySqlFilter(request);
  const identity = sessionQueryPageIdentity(database, request.revision, requestFingerprint, trace);
  const counts = resolveSessionQueryTotals(database, request, identity, filter, trace);
  const order = buildSessionQuerySqlOrder(request.sort, 'item_identity_rank', 'item_ordinal');
  const useExactCostSort = request.sort.some(({ id }) => CAMPAIGN_EXACT_COST_SORT_FIELDS.has(id));
  const orderedRecords = resolveSessionQueryProjection(database, identity, filter, order, useExactCostSort, trace);
  const pageWithSentinel = measureSessionQueryPerfPhase('slice', () =>
    orderedRecords.slice(offset, offset + request.pageSize + 1),
  );
  const hasMore = pageWithSentinel.length > request.pageSize;
  const pageRecords = pageWithSentinel.slice(0, request.pageSize);
  const items: SessionPageItem[] = measureSessionQueryPerfPhase('materialize', () => {
    hydrateCampaignRoots(database, pageRecords, trace);
    hydrateCampaignSummaries(database, pageRecords, filter, trace);
    return pageRecords.map((record) => {
      if (record.campaign_key === null || record.chronology === undefined) {
        throw new Error('Session query database omitted a paged campaign chronology');
      }
      return {
        campaignKey: record.campaign_key,
        chronology: record.chronology,
        kind: 'campaign' as const,
        row: campaignDisplayRow(record),
      };
    });
  });
  return {
    itemCount: counts.itemCount,
    items,
    nextCursor: hasMore ? createPageCursor(request.revision, requestFingerprint, offset + request.pageSize) : null,
    requestFingerprint,
    revision: request.revision,
    sessionCount: counts.sessionCount,
  };
};

const runCampaignChildren = (
  database: SessionQuerySqliteDatabase,
  input: SessionCampaignChildrenRequest,
  trace?: SessionQuerySqliteTrace,
): SessionCampaignChildrenResult => {
  const request = parseSessionCampaignChildrenRequest(input);
  const requestFingerprint = sessionCampaignChildrenFingerprint(request);
  const offset = offsetFromCursor(request.query.cursor, request.query.revision, requestFingerprint);
  const filter = buildSessionQuerySqlFilter(request.query);
  const matchedWhere = `(${filter.where}) AND session_rows.campaign_key = ? AND session_rows.campaign_root = 0`;
  const rollupWhere = `session_rows.campaign_key = ? AND session_rows.campaign_root = 0
    AND ((${filter.where}) OR session_rows.origin = 'classifier')`;
  const count = executeGet<CountRecord>(
    database,
    `SELECT
      (SELECT COUNT(*) FROM session_rows WHERE ${rollupWhere}) AS item_count,
      (SELECT COUNT(*) FROM session_rows WHERE ${matchedWhere}) AS session_count`,
    [request.campaignKey, ...filter.params, ...filter.params, request.campaignKey],
    trace,
  ) ?? { item_count: 0, session_count: 0 };
  const order = buildSessionQuerySqlOrder(request.query.sort, 'row_identity_rank', 'ordinal');
  const rows = executeAll<{ row_json: string }>(
    database,
    `SELECT row_json FROM session_rows WHERE ${rollupWhere} ORDER BY ${order} LIMIT ? OFFSET ?`,
    [request.campaignKey, ...filter.params, request.query.pageSize + 1, offset],
    trace,
  );
  const rootRecord = executeGet<{ row_json: string }>(
    database,
    'SELECT row_json FROM session_rows WHERE campaign_key = ? AND campaign_root = 1 LIMIT 1',
    [request.campaignKey],
    trace,
  );
  const hasMore = rows.length > request.query.pageSize;
  return {
    campaignKey: request.campaignKey,
    itemCount: count.item_count,
    items: rows.slice(0, request.query.pageSize).map(({ row_json }) => parsePresentationRow(row_json)),
    nextCursor: hasMore
      ? createPageCursor(request.query.revision, requestFingerprint, offset + request.query.pageSize)
      : null,
    requestFingerprint,
    revision: request.query.revision,
    root: rootRecord ? parsePresentationRow(rootRecord.row_json) : null,
    sessionCount: count.session_count,
  };
};

const runNeighbors = (
  database: SessionQuerySqliteDatabase,
  input: SessionNeighborRequest,
  trace?: SessionQuerySqliteTrace,
): SessionNeighborResult => {
  const request = parseSessionNeighborRequest(input);
  const requestFingerprint = sessionNeighborFingerprint(request);
  const filter = buildSessionQuerySqlFilter(request.query);
  const order = buildSessionQuerySqlOrder(request.query.sort, 'row_identity_rank', 'ordinal');
  // Windowing over ordinals keeps the sort payload to a few integers per row; carrying
  // row_json through LAG/LEAD makes the window sort spill multi-MB temp B-trees to disk.
  const neighbor = executeGet<NeighborRecord>(
    database,
    `WITH ${filteredCte(filter.where)},
      ordered AS (
        SELECT
          row_id,
          ordinal,
          ROW_NUMBER() OVER (ORDER BY ${order}) AS sequence_position,
          LAG(ordinal) OVER (ORDER BY ${order}) AS previous_ordinal,
          LEAD(ordinal) OVER (ORDER BY ${order}) AS next_ordinal
        FROM filtered
      ),
      anchor AS (
        SELECT previous_ordinal, next_ordinal
        FROM ordered
        WHERE row_id = ?
        ORDER BY sequence_position
        LIMIT 1
      )
      SELECT
        (SELECT row_json FROM session_rows WHERE ordinal = anchor.previous_ordinal) AS previous_json,
        (SELECT row_json FROM session_rows WHERE ordinal = anchor.next_ordinal) AS next_json
      FROM anchor`,
    [...filter.params, request.rowId],
    trace,
  );
  return {
    found: neighbor !== null,
    next: neighbor?.next_json ? parsePresentationRow(neighbor.next_json) : null,
    previous: neighbor?.previous_json ? parsePresentationRow(neighbor.previous_json) : null,
    requestFingerprint,
    revision: request.query.revision,
  };
};

const runSessionDetailAnchor = (
  database: SessionQuerySqliteDatabase,
  input: SessionDetailRequest,
  trace?: SessionQuerySqliteTrace,
): SessionDetailAnchorResult => {
  const request = parseSessionDetailRequest(input);
  const rows = executeAll<SessionDetailAnchorRecord>(
    database,
    `SELECT source_authority, source_row_json
    FROM session_rows
    WHERE row_id = ?
    ORDER BY ordinal
    LIMIT 2`,
    [request.rowId],
    trace,
  );
  if (rows.length > 1) {
    throw new Error('Report revision session row identity is not unique');
  }
  const sourceRow = rows[0];
  if (!sourceRow) {
    return {
      anchor: null,
      requestFingerprint: sessionDetailRequestFingerprint(request),
      revision: request.revision,
    };
  }
  const sourceAuthority = sessionDetailSourceAuthorities.find((authority) => authority === sourceRow.source_authority);
  if (!sourceAuthority) {
    throw new Error('Report revision session detail source authority is invalid');
  }
  let serializedRow: unknown;
  try {
    serializedRow = JSON.parse(sourceRow.source_row_json);
  } catch (error) {
    throw new Error('Report revision session detail source row is invalid JSON', { cause: error });
  }
  const source = isRecord(serializedRow) ? serializedRow.source : null;
  const projectionSource = isRecord(serializedRow) ? withoutSource(serializedRow) : serializedRow;
  const projection = sessionProjectionFactsForSerializedRow(projectionSource);
  const provenance = isRecord(source) ? source : null;
  let vcs: SessionVcsContext | null = null;
  if (provenance?.vcs !== undefined) {
    vcs = parseSessionVcsContext(provenance.vcs);
  }
  const nullableIdentity = (key: 'harnessKey' | 'machineId' | 'sourceSessionId'): string | null => {
    if (!(provenance && key in provenance)) {
      return null;
    }
    const value = provenance[key];
    return typeof value === 'string' && value.length > 0 ? value : null;
  };
  return {
    anchor: {
      harnessKey: nullableIdentity('harnessKey'),
      machineId: nullableIdentity('machineId'),
      projection,
      sourceAuthority,
      sourceSessionId: nullableIdentity('sourceSessionId'),
      vcs,
    },
    requestFingerprint: sessionDetailRequestFingerprint(request),
    revision: request.revision,
  };
};

export const assertSessionQueryDatabase = (
  database: SessionQuerySqliteDatabase,
  trace?: SessionQuerySqliteTrace,
): void => {
  const metadata = executeGet<{ schema_version: number }>(
    database,
    'SELECT schema_version FROM metadata LIMIT 1',
    [],
    trace,
  );
  if (metadata?.schema_version !== SERVED_REPORT_PROJECTION_SCHEMA_VERSION) {
    throw new Error('Report revision session query database has an unsupported schema');
  }
};

export function executeMaterializedSessionQuery(
  database: SessionQuerySqliteDatabase,
  kind: 'sessions',
  request: unknown,
  trace?: SessionQuerySqliteTrace,
): SessionPageResult;
export function executeMaterializedSessionQuery(
  database: SessionQuerySqliteDatabase,
  kind: 'campaign-children',
  request: unknown,
  trace?: SessionQuerySqliteTrace,
): SessionCampaignChildrenResult;
export function executeMaterializedSessionQuery(
  database: SessionQuerySqliteDatabase,
  kind: 'neighbors',
  request: unknown,
  trace?: SessionQuerySqliteTrace,
): SessionNeighborResult;
export function executeMaterializedSessionQuery(
  database: SessionQuerySqliteDatabase,
  kind: 'session-detail-anchor',
  request: unknown,
  trace?: SessionQuerySqliteTrace,
): SessionDetailAnchorResult;
export function executeMaterializedSessionQuery(
  database: SessionQuerySqliteDatabase,
  kind: 'session-lookup',
  request: unknown,
  trace?: SessionQuerySqliteTrace,
): SessionLookupResult;
export function executeMaterializedSessionQuery(
  database: SessionQuerySqliteDatabase,
  kind: SessionQueryKind,
  request: unknown,
  trace?: SessionQuerySqliteTrace,
):
  | SessionPageResult
  | SessionCampaignChildrenResult
  | SessionNeighborResult
  | SessionDetailAnchorResult
  | SessionLookupResult;
export function executeMaterializedSessionQuery(
  database: SessionQuerySqliteDatabase,
  kind: SessionQueryKind,
  request: unknown,
  trace?: SessionQuerySqliteTrace,
):
  | SessionPageResult
  | SessionCampaignChildrenResult
  | SessionNeighborResult
  | SessionDetailAnchorResult
  | SessionLookupResult {
  if (kind === 'sessions') {
    return runSessionPage(database, parseSessionQueryRequest(request), trace);
  }
  if (kind === 'campaign-children') {
    return runCampaignChildren(database, parseSessionCampaignChildrenRequest(request), trace);
  }
  if (kind === 'session-detail-anchor') {
    return runSessionDetailAnchor(database, parseSessionDetailRequest(request), trace);
  }
  if (kind === 'session-lookup') {
    return runSessionLookup(database, parseSessionLookupRequest(request), trace);
  }
  return runNeighbors(database, parseSessionNeighborRequest(request), trace);
}

interface LookupRecord {
  row_json: string;
}

/**
 * One row by its stable identity. A deep link names a row the current window
 * may not have loaded; the served projection already stores the presentation
 * row, so this is a single indexed read, never a re-aggregation.
 */
const runSessionLookup = (
  database: SessionQuerySqliteDatabase,
  input: SessionLookupRequest,
  trace?: SessionQuerySqliteTrace,
): SessionLookupResult => {
  const request = parseSessionLookupRequest(input);
  const records = executeAll<LookupRecord>(
    database,
    `SELECT row_json
    FROM session_rows
    WHERE row_id = ?
    ORDER BY ordinal
    LIMIT 2`,
    [request.rowId],
    trace,
  );
  if (records.length > 1) {
    throw new Error('Report revision session row identity is not unique');
  }
  const record = records[0];
  const row = record ? parsePresentationRow(record.row_json) : null;
  return {
    found: row !== null,
    requestFingerprint: sessionLookupFingerprint(request),
    revision: request.revision,
    row,
  };
};
