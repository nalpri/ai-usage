import { type ApiPriceMeasurement, combineApiPriceMeasurements } from '@ai-usage/report-core/provenance';
import {
  type CampaignChronologyAccumulator,
  createCampaignChronologyAccumulator,
} from '@ai-usage/report-core/session-query';
import { usageRowApiPriceMeasurement } from '@ai-usage/report-core/usage-row';
import type { SqliteQueryBinding } from './served-revision';
import type { ItemRecord, SessionQuerySqliteDatabase, SessionQuerySqliteTrace } from './session-query-sqlite';

// Campaign totals and chronology for the Campaign items of one Sessions page. Part of the
// session-query-sqlite family, split from it only for Biome's file-size cap.

const EMPTY_API_PRICE_MEASUREMENT = {
  knownCost: 0,
  state: 'zero',
  unpricedFreshTokens: 0,
} as const satisfies ApiPriceMeasurement;

interface CampaignCostRecord {
  campaign_key: string;
  contributes_to_totals: number | null;
  cost_actual: number | null;
  cost_approx: number;
  cost_known: number;
  cost_quota: number | null;
  member_date: string | null;
  member_end_date: string | null;
  model_segments_json: string | null;
  quota_declared: number;
  tok_cr: number;
  tok_cw: number;
  tok_in: number;
  tok_out: number;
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

type MemberPriceRow = Parameters<typeof usageRowApiPriceMeasurement>[0];

// The measurement reads the segments, or else the row's own cost and tokens (its model only labels).
const memberPriceMeasurement = (row: CampaignCostRecord): ApiPriceMeasurement =>
  usageRowApiPriceMeasurement({
    costApprox: row.cost_approx,
    costKnown: row.cost_known === 1,
    model: '',
    ...(row.model_segments_json === null
      ? {}
      : { modelSegments: JSON.parse(row.model_segments_json) as NonNullable<MemberPriceRow['modelSegments']> }),
    tokCr: row.tok_cr,
    tokCw: row.tok_cw,
    tokIn: row.tok_in,
    tokOut: row.tok_out,
  });

export const hydrateCampaignSummaries = (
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
  // Members are read from their served columns plus the JSON fields no column holds, never as whole rows.
  const sql = `SELECT campaign_key, cost_actual, cost_approx, cost_known, cost_quota, tok_cr, tok_cw, tok_in, tok_out,
      json_extract(row_json, '$.date') AS member_date, json_extract(row_json, '$.endDate') AS member_end_date,
      json_extract(row_json, '$.modelSegments') AS model_segments_json,
      json_type(row_json, '$.costQuota') IS NOT NULL AS quota_declared,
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
    total.timing.add({ date: row.member_date, endDate: row.member_end_date });
    if (row.contributes_to_totals === 1) {
      total.actual = addNullableMember(total.actual, row.cost_actual);
      total.actualUnknownCount += row.cost_actual === null ? 1 : 0;
      total.priceMeasurement = combineApiPriceMeasurements([total.priceMeasurement, memberPriceMeasurement(row)]);
      total.quota = addNullableMember(total.quota, row.cost_quota);
      total.quotaDeclared ||= row.quota_declared === 1;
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
