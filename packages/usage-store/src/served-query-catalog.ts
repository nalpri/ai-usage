import type { SessionQueryRequest } from '@ai-usage/report-core/session-query';
import { focusedReportQueryReaders } from './focused-report-query-sqlite';
import {
  assertSessionQueryDatabase,
  type SessionQuerySqliteDatabase,
  sessionQueryReaders,
} from './session-query-sqlite';

const readers = { ...sessionQueryReaders, ...focusedReportQueryReaders };

export type ServedRevisionQueryKind = keyof typeof readers;
type ParsedServedRevisionQuery = ReturnType<(typeof readers)[ServedRevisionQueryKind]>;
export type ServedRevisionQueryResult = ReturnType<ParsedServedRevisionQuery['validateResult']>;

export const parseServedRevisionQuery = (kind: ServedRevisionQueryKind, value: unknown): ParsedServedRevisionQuery => {
  if (typeof kind !== 'string' || !Object.hasOwn(readers, kind)) {
    throw new Error(`Unknown served revision query kind: ${String(kind)}`);
  }
  return readers[kind](value);
};

export const executeServedRevisionQuery = (
  database: SessionQuerySqliteDatabase,
  parsed: ParsedServedRevisionQuery,
): ServedRevisionQueryResult => {
  assertSessionQueryDatabase(database);
  return parsed.validateResult(parsed.run(database));
};

const catalogSessionRequest = (revision: string): SessionQueryRequest => ({
  cursor: null,
  filters: { fields: {}, harness: [], machine: [], origin: [], query: '' },
  pageSize: 1,
  range: { from: null, to: null },
  revision,
  sort: [{ desc: true, id: 'date' }],
});

export const validateServedRevisionQueryCatalog = (
  createDatabase: () => SessionQuerySqliteDatabase,
  revision: string,
): void => {
  const query = catalogSessionRequest(revision);
  const requests = {
    sessions: query,
    'campaign-children': { campaignKey: 'catalog-missing', query },
    neighbors: { query, rowId: 'catalog-missing' },
    'session-detail-anchor': { revision, rowId: 'catalog-missing' },
    'session-lookup': { revision, rowId: 'catalog-missing' },
    overview: {
      includeAdvanced: true,
      query: { filters: query.filters, range: query.range, revision },
      timeline: { dimension: 'model', granularity: 'day' },
    },
    breakdown: { query: { filters: query.filters, range: query.range, revision } },
    support: { revision },
  } satisfies Record<ServedRevisionQueryKind, unknown>;
  for (const kind of Object.keys(requests) as ServedRevisionQueryKind[]) {
    executeServedRevisionQuery(createDatabase(), parseServedRevisionQuery(kind, requests[kind]));
  }
};
