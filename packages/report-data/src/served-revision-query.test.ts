import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  type FocusedReportSupport,
  projectFocusedBreakdown,
  projectFocusedOverview,
} from '@ai-usage/report-core/focused-report-query';
import {
  MAX_BREAKDOWN_REFRESH_BYTES,
  MAX_OVERVIEW_REFRESH_BYTES,
  MAX_SERVED_BOOTSTRAP_BYTES,
  MAX_SESSION_QUERY_PAGE_SIZE,
  MAX_SESSION_QUERY_RESULT_BYTES,
} from '@ai-usage/report-core/report-budgets';
import type { SerializedRow } from '@ai-usage/report-core/report-data';
import {
  enrichSessionPresentationRow,
  projectSessionCampaignChildren,
  projectSessionLookup,
  projectSessionNeighbors,
  projectSessionPage,
  SessionQueryCursorError,
  type SessionQueryRequest,
  SessionQueryValidationError,
  sessionCampaignIdentityForRow,
  sessionLookupSourceFor,
  sessionRowIdentity,
} from '@ai-usage/report-core/session-query';
import {
  prepareServedRevisionData,
  queryServedRevisionData as queryStore,
  type ServedRevisionQueryTrace,
  UsageStoreError,
} from '@ai-usage/usage-store/reader';
import {
  importLocalRows,
  publishServedReportRevision,
  setServedReportReadFaultInjectorForTesting,
  updateUsageMachineLabel,
} from '@ai-usage/usage-store/testing';
import { Effect, Result } from 'effect';
import {
  type QueryServedRevisionDataInput,
  queryServedRevisionData,
  ServedRevisionQueryError,
  type ServedRevisionQueryKind,
} from './served-revision-query';
import { checkServedRevisionResult } from './served-revision-result';

const temporaryRoots: string[] = [];
const SERVED_TABLE_SCAN_PATTERN = /^SCAN served_/u;
const USED_INDEX_PATTERN = /USING (?:COVERING )?INDEX ([^ ]+)/u;
const WITH_RECURSIVE_PATTERN = /WITH RECURSIVE\b/u;

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

const row = (
  marker: string,
  sourceSessionId: string,
  day: number,
  campaign?: { parent?: string; root: string },
): SerializedRow => ({
  activeDate: `2026-07-0${day}T10:00:00.000Z`,
  calls: day,
  costActual: day / 2,
  costApprox: day,
  costKnown: true,
  costQuota: 0,
  date: `2026-07-0${day}T09:00:00.000Z`,
  durationMs: day * 60_000,
  endDate: `2026-07-0${day}T10:00:00.000Z`,
  freshTokens: day * 3,
  harness: 'Codex',
  lineDelta: day,
  linesAdded: day,
  linesDeleted: 0,
  model: 'gpt-5.4',
  name: `${marker}-${sourceSessionId}`,
  project: 'ai-usage',
  provider: 'Codex API',
  sessionLabel: `${marker}-${sourceSessionId}`,
  source: {
    harnessKey: 'codex',
    machineId: 'machine-a',
    machineLabel: 'Machine A',
    ...(campaign?.parent === undefined ? {} : { parentSourceSessionId: campaign.parent }),
    rootSourceSessionId: campaign?.root ?? sourceSessionId,
    sourceSessionId,
  },
  subagent: campaign?.parent !== undefined,
  tokCr: day,
  tokCw: day,
  tokIn: day,
  tokOut: day,
  tokenTotal: day * 4,
  tools: day,
  turns: day,
});

const rows = (marker: string): readonly SerializedRow[] => [
  row(marker, 'campaign-root', 1, { root: 'campaign-root' }),
  row(marker, 'campaign-child', 2, { parent: 'campaign-root', root: 'campaign-root' }),
  row(marker, 'standalone', 3),
  row(marker, 'extra', 4),
];

const support = (rowCount: number): FocusedReportSupport => ({
  analytics: {
    averageDurationMs: null,
    byHarness: [],
    byModel: [],
    byProvider: [],
    costPer100Lines: null,
    durationMs: 0,
    durationRows: 0,
    lineCount: 0,
    linesA: 0,
    linesD: 0,
    meanCost: 0,
    medianCost: 0,
    pricedCount: 0,
    recentSessions: 0,
    sessionCount: rowCount,
    tools: 0,
    totalCost: 0,
    turns: 0,
    unpricedCount: 0,
  },
  filters: { limit: null, minTokens: 0, project: null, since: null, sort: 'date' },
  generatedAt: '2026-07-29T12:00:00.000Z',
  omittedRows: 0,
  timeZone: 'UTC',
});

const sessionRequest = (revision: string, overrides: Partial<SessionQueryRequest> = {}): SessionQueryRequest => ({
  cursor: null,
  filters: { fields: {}, harness: [], machine: [], origin: [], query: '' },
  pageSize: 10,
  range: { from: null, to: null },
  revision,
  sort: [{ desc: true, id: 'date' }],
  ...overrides,
});

const publish = async (dbPath: string, revision: string, revisionRows: readonly SerializedRow[], now: number) => {
  const reportSupport = support(revisionRows.length);
  const sourceAuthorities = revisionRows.map(() => 'local-observed' as const);
  await Effect.runPromise(
    publishServedReportRevision({
      assemble: () => ({
        configFingerprint: 'c'.repeat(64),
        generatedAt: reportSupport.generatedAt,
        projectAliases: [],
        projectGroupConfigs: [],
        rows: revisionRows,
        sourceAuthorities,
        support: reportSupport,
      }),
      dbPath,
      now,
      revision,
      ttlMs: 100_000,
    }),
  );
};

const fixture = async (): Promise<{ dbPath: string; revisionARows: readonly SerializedRow[] }> => {
  const root = await mkdtemp(path.join(tmpdir(), 'report-data-served-revision-'));
  temporaryRoots.push(root);
  const dbPath = path.join(root, 'usage-store.sqlite');
  await Effect.runPromise(importLocalRows({ dbPath, machine: { id: 'machine-a', label: 'Machine A' }, rows: [] }));
  await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine: { id: 'machine-a', label: 'Machine A' } }));
  const revisionARows = rows('A');
  await publish(dbPath, 'revision-a', revisionARows, 1000);
  await publish(dbPath, 'revision-b', rows('B'), 2000);
  return { dbPath, revisionARows };
};

const query = async (
  dbPath: string,
  kind: ServedRevisionQueryKind,
  revision: string,
  request: unknown,
  trace?: (query: ServedRevisionQueryTrace) => void,
) =>
  await Effect.runPromise(
    queryServedRevisionData({
      dbPath,
      kind,
      now: 3000,
      request,
      revision,
      ...(trace === undefined ? {} : { trace }),
    }),
  );

const sqliteBindings = (values: readonly unknown[]): Array<bigint | boolean | null | number | string> =>
  values.map((value) => {
    if (
      value === null ||
      typeof value === 'bigint' ||
      typeof value === 'boolean' ||
      typeof value === 'number' ||
      typeof value === 'string'
    ) {
      return value;
    }
    throw new Error('Query-plan trace contained a non-SQLite scalar binding');
  });

const planDetails = (dbPath: string, traces: readonly ServedRevisionQueryTrace[]) => {
  const database = new Database(dbPath, { create: false, readonly: true });
  try {
    return traces.flatMap((entry) => {
      const plan = database.query(`EXPLAIN QUERY PLAN ${entry.sql}`).all(...sqliteBindings(entry.params)) as Array<{
        detail?: unknown;
      }>;
      return plan.flatMap(({ detail }) => (typeof detail === 'string' ? [detail] : []));
    });
  } finally {
    database.close(true);
  }
};

const requestsFor = (page: SessionQueryRequest) => {
  const [root] = rows('A');
  if (!root) {
    throw new Error('Expected a root fixture row');
  }
  const rowId = sessionRowIdentity(root);
  const campaignKey = sessionCampaignIdentityForRow(enrichSessionPresentationRow(root)).campaignKey;
  const scope = { filters: page.filters, range: page.range, revision: page.revision };
  return {
    sessions: page,
    'campaign-children': { campaignKey, query: page },
    neighbors: { query: page, rowId },
    'session-detail-anchor': { revision: page.revision, rowId },
    'session-lookup': { revision: page.revision, rowId },
    overview: { includeAdvanced: true, query: scope, timeline: { dimension: 'model', granularity: 'day' } },
    breakdown: { query: scope },
    support: { revision: page.revision },
  } satisfies Record<ServedRevisionQueryKind, unknown>;
};

const queryCases = (page: SessionQueryRequest) => {
  const requests = requestsFor(page);
  return (Object.keys(requests) as ServedRevisionQueryKind[]).map((kind) => ({ kind, request: requests[kind] }));
};

const lookups = () => {
  const revision = 'revision-a';
  const standalone = row('A', 'standalone', 3);
  const source = sessionLookupSourceFor(standalone);
  if (!source) {
    throw new Error('Expected the standalone fixture to carry a source identity');
  }
  const rowId = sessionRowIdentity(row('B', 'standalone', 3));
  return {
    exact: { revision, rowId: sessionRowIdentity(standalone) },
    missing: { revision, rowId },
    bySource: { revision, rowId, source },
  };
};

const reads = [queryServedRevisionData, queryStore] as const;
const failureOf = (read: typeof queryServedRevisionData, input: QueryServedRevisionDataInput) =>
  Effect.runPromise(Effect.flip(read(input)));

const earlyRefusals = () => {
  const revision = 'revision-a';
  const page = sessionRequest(revision, { pageSize: 1 });
  const cursor = projectSessionPage([...rows('A')], page).nextCursor;
  if (!cursor) {
    throw new Error('Expected a cursor for revision A');
  }
  const sessions = (request: SessionQueryRequest) => ({
    kind: 'sessions' as const,
    request,
    revision: request.revision,
  });
  const invalidSearches = [
    'İ'.repeat(257).toLowerCase(),
    'x'.repeat(513),
    'İ'.repeat(513),
    ' '.repeat(513),
    `${'x'.repeat(512)} `,
    `${'İ'.repeat(512)} `,
  ];
  const searchKinds = ['sessions', 'campaign-children', 'neighbors', 'overview', 'breakdown'] as const;
  const badFilters = invalidSearches.flatMap((search) => {
    const requests = requestsFor({ ...page, filters: { ...page.filters, query: search } });
    return searchKinds.map((kind) => ({ kind, request: requests[kind], revision, cause: SessionQueryValidationError }));
  });
  return [
    ...badFilters,
    ...queryCases(page).map(({ kind }) => ({ kind, revision, request: null, cause: Error })),
    { kind: 'constructor' as ServedRevisionQueryKind, request: { revision }, revision, cause: Error },
    { ...sessions({ ...page, pageSize: MAX_SESSION_QUERY_PAGE_SIZE + 1 }), cause: SessionQueryValidationError },
    { ...sessions({ ...page, cursor, revision: 'revision-b' }), cause: SessionQueryCursorError },
    { ...sessions({ ...page, cursor, filters: { ...page.filters, query: 'other' } }), cause: SessionQueryCursorError },
    { ...sessions({ ...page, cursor: 'malformed' }), cause: SessionQueryCursorError },
    { ...sessions(page), revision: 'revision-b', cause: undefined },
  ];
};

describe.serial('durable served revision query dispatcher', () => {
  test('refuses invalid requests before resolving a revision on both reader paths', async () => {
    const revision = 'revision-a';
    const root = await mkdtemp(path.join(tmpdir(), 'search-input-'));
    temporaryRoots.push(root);
    const missing = path.join(root, 'missing.sqlite');
    const { dbPath } = await fixture();
    const phases: string[] = [];
    const trace: ServedRevisionQueryTrace[] = [];
    const restore = setServedReportReadFaultInjectorForTesting((phase) => phases.push(phase));
    try {
      for (const read of reads) {
        for (const target of [missing, dbPath]) {
          for (const { cause, ...input } of earlyRefusals()) {
            const error = await failureOf(read, {
              ...input,
              dbPath: target,
              now: 3000,
              trace: (entry) => trace.push(entry),
            });
            if (read === queryStore) {
              expect(error).toBeInstanceOf(UsageStoreError);
              expect(error).toMatchObject({ reason: 'invalid-input', operation: 'queryServedRevisionData' });
            } else {
              expect(error).toBeInstanceOf(ServedRevisionQueryError);
              expect(error.reason).toBe(cause ? 'invalid-request' : 'revision-mismatch');
            }
            if (cause) {
              expect(error.cause).toBeInstanceOf(cause);
            }
          }
        }
      }
      expect(trace).toEqual([]);
      expect(phases).toEqual([]);

      const base = sessionRequest(revision);
      for (const read of reads) {
        for (const search of ['', 'İ'.repeat(257)]) {
          const page = { ...base, filters: { ...base.filters, query: search } };
          for (const request of queryCases(page)) {
            const input = { ...request, revision, now: 3000 };
            const missingError = await failureOf(read, { ...input, dbPath: missing });
            expect(missingError).toBeInstanceOf(UsageStoreError);
            expect(missingError.reason).toBe('store-missing');
            expect(phases).toEqual([]);
            const result = await Effect.runPromise(read({ ...input, dbPath, trace: (entry) => trace.push(entry) }));
            expect(result.revision).toBe(revision);
            expect(trace.length).toBeGreaterThan(0);
            expect(phases).toContain('after-resolve');
            trace.length = 0;
            phases.length = 0;
          }
        }
      }
      expect(await readdir(root)).toEqual([]);
    } finally {
      restore();
    }
  });

  for (const [read, reason] of [
    [queryServedRevisionData, 'invalid-request'],
    [queryStore, 'invalid-input'],
  ] as const) {
    test(`reports ${reason} for a malformed request before reading the revision`, async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'served-query-order-'));
      temporaryRoots.push(root);
      let readsOfRevision = 0;
      const error = await failureOf(read, {
        dbPath: path.join(root, 'missing.sqlite'),
        kind: 'sessions',
        request: null,
        get revision(): string {
          readsOfRevision++;
          throw new Error('Revision read before validating the request');
        },
      });
      expect(error.reason).toBe(reason);
      expect(error.cause).toBeInstanceOf(SessionQueryValidationError);
      expect(readsOfRevision).toBe(0);
    });
  }

  test('binds the admitted scope and request before running the closed read', async () => {
    const revision = 'revision-a';
    const { dbPath } = await fixture();
    const input = { dbPath, kind: 'sessions' as const, revision, request: sessionRequest(revision), now: 3000 };
    const prepared = prepareServedRevisionData(input);
    if (Result.isFailure(prepared)) {
      throw new Error('Expected a prepared page');
    }
    const report = queryServedRevisionData(input);
    input.revision = 'revision-b';
    input.request.revision = 'revision-b';
    input.request.filters.query = 'overlong'.repeat(100);
    input.now = 500_000;
    for (const read of [prepared.success.read, report]) {
      expect(await Effect.runPromise(read)).toEqual(projectSessionPage([...rows('A')], sessionRequest(revision)));
    }
    for (const read of reads) {
      let readsOfRevision = 0;
      const direct = read({
        dbPath,
        kind: 'sessions',
        now: 3000,
        request: sessionRequest(revision),
        get revision() {
          return ++readsOfRevision === 1 ? revision : 'revision-b';
        },
      });
      expect(await Effect.runPromise(direct)).toEqual(projectSessionPage([...rows('A')], sessionRequest(revision)));
      expect(readsOfRevision).toBe(1);
    }
  });

  test('a trace observer cannot redirect the revision of an admitted query', async () => {
    const { dbPath } = await fixture();
    const revision = 'revision-a';
    const trace = ({ params }: ServedRevisionQueryTrace) => {
      for (let index = 0; index < 4; index++) {
        Reflect.set(params, index, 'revision-b');
      }
    };
    for (const read of reads) {
      const result = await Effect.runPromise(
        read({ dbPath, kind: 'session-lookup', now: 3000, request: lookups().exact, revision, trace }),
      );
      expect(result).toMatchObject({ found: true, revision, row: { name: 'A-standalone' } });
    }
  });

  test('matches the complete normalized search across pages, children, neighbors, summaries and suggestions', async () => {
    const { dbPath } = await fixture();
    const revision = 'revision-search';
    const text = 'İ'.repeat(512);
    const matching = rows(text).map((session) => {
      const title = `${text}-${session.source?.rootSourceSessionId}`;
      return { ...session, name: title, sessionLabel: title };
    });
    const [root, child, standalone] = matching;
    if (!(root && child && standalone)) {
      throw new Error('Expected campaign and standalone fixtures');
    }
    const fixtureRows = [...matching, row(text.slice(1), 'near-miss', 5)];
    await publish(dbPath, revision, fixtureRows, 2100);
    await publish(dbPath, 'revision-other', rows('other'), 2200);
    const campaignKey = sessionCampaignIdentityForRow(enrichSessionPresentationRow(root)).campaignKey;
    const base = sessionRequest(revision);
    for (const hit of [true, false]) {
      const filters = { ...base.filters, query: hit ? text : `${text.slice(1)}B` };
      const page = { ...base, filters, pageSize: 1 };
      const first = projectSessionPage(fixtureRows, page);
      expect(first.sessionCount).toBe(hit ? 4 : 0);
      expect(first.itemCount).toBe(hit ? 3 : 0);
      expect(await query(dbPath, 'sessions', revision, page)).toEqual(first);
      if (hit) {
        expect(first.nextCursor).not.toBeNull();
        const second = { ...page, cursor: first.nextCursor };
        expect(await query(dbPath, 'sessions', revision, second)).toEqual(projectSessionPage(fixtureRows, second));
      }
      const children = { query: page, campaignKey };
      const members = projectSessionCampaignChildren(fixtureRows, children);
      expect(members.items.map((member) => member.rowId)).toEqual(hit ? [sessionRowIdentity(child)] : []);
      expect(await query(dbPath, 'campaign-children', revision, children)).toEqual(members);
      const neighbors = { query: page, rowId: sessionRowIdentity(standalone) };
      const adjacent = projectSessionNeighbors(fixtureRows, neighbors);
      expect(adjacent.found).toBe(hit);
      expect(adjacent.previous?.source?.sourceSessionId).toBe(hit ? 'extra' : undefined);
      expect(adjacent.next?.source?.sourceSessionId).toBe(hit ? 'campaign-child' : undefined);
      expect(await query(dbPath, 'neighbors', revision, neighbors)).toEqual(adjacent);
      const scope = { filters, revision, range: page.range };
      for (const includeAdvanced of [false, true]) {
        const overview = {
          includeAdvanced,
          includeCounterCoverage: true,
          query: scope,
          timeline: { dimension: 'model', granularity: 'day' },
        } as const;
        const expected = projectFocusedOverview(fixtureRows, support(fixtureRows.length), overview);
        expect(expected.summary.sessionCount).toBe(first.sessionCount);
        expect(await query(dbPath, 'overview', revision, overview)).toEqual(expected);
      }
      for (const partition of [undefined, [], ['model']] as const) {
        for (const observatory of [true, false]) {
          const request = {
            query: scope,
            ...(partition ? { partition } : {}),
            ...(observatory ? { includeObservatory: true as const } : {}),
          };
          const groups = projectFocusedBreakdown(fixtureRows, support(fixtureRows.length), request);
          expect(Object.hasOwn(groups, 'tokenFlow')).toBe(observatory);
          expect(Object.hasOwn(groups, 'partitions')).toBe(Boolean(partition));
          if (partition?.length && hit) {
            expect(groups.partitions).toMatchObject([{ dimension: 'model', sessions: 4 }]);
          }
          expect(await query(dbPath, 'breakdown', revision, request)).toEqual(groups);
        }
      }
    }
  });

  test('executes all eight query kinds without cross-revision fallthrough', async () => {
    const revision = 'revision-a';
    const { dbPath, revisionARows } = await fixture();
    const page = sessionRequest(revision);
    const requests = queryCases(page);
    for (const overrides of [
      { range: { from: '2026-07-01T00:00:00.000Z', to: '2026-07-31T23:59:59.999Z' } },
      { filters: { ...page.filters, localTimeCell: { hour: 10, weekday: 3 } } },
      { filters: { ...page.filters, fields: { model: 'gpt-5.4' } } },
    ] as const) {
      requests.push({ kind: 'sessions', request: sessionRequest(revision, overrides) });
    }
    for (const { kind, request } of requests) {
      const result = await query(dbPath, kind, revision, request);
      expect(JSON.stringify(result)).not.toContain('B-');
      expect(result.revision).toBe(revision);
    }
    const revisionB = await query(dbPath, 'sessions', 'revision-b', sessionRequest('revision-b'));
    expect(JSON.stringify(revisionB)).toContain('B-');
    expect(JSON.stringify(revisionB)).not.toContain('A-');

    const { exact, missing, bySource } = lookups();
    for (const [request, found] of [
      [exact, true],
      [missing, false],
      [bySource, true],
    ] as const) {
      const expected = projectSessionLookup([...revisionARows], request);
      expect(expected.found).toBe(found);
      for (const read of reads) {
        expect(await Effect.runPromise(read({ dbPath, kind: 'session-lookup', now: 3000, request, revision }))).toEqual(
          expected,
        );
      }
    }
    expect(await query(dbPath, 'session-lookup', 'revision-b', { ...missing, revision: 'revision-b' })).toMatchObject({
      found: true,
      revision: 'revision-b',
      row: { name: 'B-standalone' },
    });
  });

  test('keeps storage errors distinct from request errors after admission', async () => {
    const revision = 'revision-a';
    const { dbPath } = await fixture();
    const input = { dbPath, kind: 'sessions' as const, revision, request: sessionRequest(revision), now: 3000 };
    for (const read of reads) {
      const absent = 'revision-missing';
      for (const [request, reason] of [
        [{ ...input, revision: absent, request: sessionRequest(absent) }, 'revision-unavailable'],
        [{ ...input, now: 500_000 }, 'revision-expired'],
        [{ ...input, now: -1 }, 'invalid-input'],
      ] as const) {
        const error = await failureOf(read, request);
        expect(error).toBeInstanceOf(UsageStoreError);
        expect(error).toMatchObject({ operation: 'readServedReportRevision', reason });
      }
      const late = new UsageStoreError({
        operation: 'readServedReportRevision',
        reason: 'invalid-input',
        message: 'Execution failed',
      });
      const trace = () => {
        throw late;
      };
      expect(await failureOf(read, { ...input, trace })).toBe(late);
    }
  });

  test('rejects a valid lookup row for another identity and corrupt row data as storage failures', async () => {
    const revision = 'revision-a';
    const { dbPath } = await fixture();
    const { exact } = lookups();
    const input = { dbPath, kind: 'session-lookup' as const, now: 3000, request: exact, revision };
    const replaceRow = (json: string) => {
      const database = new Database(dbPath, { create: false });
      try {
        database
          .query('UPDATE served_report_rows SET row_json = ? WHERE revision = ? AND row_id = ?')
          .run(json, revision, exact.rowId);
      } finally {
        database.close(true);
      }
    };
    replaceRow(JSON.stringify(enrichSessionPresentationRow(row('A', 'extra', 4))));
    for (const read of reads) {
      const error = await failureOf(read, input);
      expect(error).toBeInstanceOf(UsageStoreError);
      expect(error.reason).toBe('corrupt');
      expect(error.cause).toBeInstanceOf(SessionQueryValidationError);
      expect(error.cause).toMatchObject({ message: 'session lookup result.row does not match the requested identity' });
    }
    replaceRow('{');
    for (const read of reads) {
      const error = await failureOf(read, input);
      expect(error).toBeInstanceOf(UsageStoreError);
      expect(error.reason).toBe('corrupt');
    }
  });

  test('accepts each UTF-8 result budget exactly and rejects one additional byte', () => {
    for (const [kind, bytes] of [
      ['support', MAX_SERVED_BOOTSTRAP_BYTES],
      ['overview', MAX_OVERVIEW_REFRESH_BYTES],
      ['breakdown', MAX_BREAKDOWN_REFRESH_BYTES],
      ['sessions', MAX_SESSION_QUERY_RESULT_BYTES],
      ['campaign-children', MAX_SESSION_QUERY_RESULT_BYTES],
      ['neighbors', MAX_SESSION_QUERY_RESULT_BYTES],
      ['session-detail-anchor', MAX_SESSION_QUERY_RESULT_BYTES],
      ['session-lookup', MAX_SESSION_QUERY_RESULT_BYTES],
    ] as const) {
      // The serialized string includes two quotes. Some valid results are always smaller.
      const exact = 'é'.repeat((bytes - 2) / 2);
      expect(Effect.runSync(checkServedRevisionResult(kind, exact)) === exact).toBe(true);
      const error = Effect.runSync(Effect.flip(checkServedRevisionResult(kind, `${exact}x`)));
      expect(error).toBeInstanceOf(ServedRevisionQueryError);
      expect(error).toMatchObject({
        reason: 'result-too-large',
        message: `Served revision query result exceeds ${bytes} bytes`,
      });
    }
  });

  test('scopes every SQL statement and rejects mismatched revisions and cursors before reading', async () => {
    const { dbPath } = await fixture();
    const trace: Array<{ params: readonly unknown[]; sql: string }> = [];
    const first = await Effect.runPromise(
      queryServedRevisionData({
        dbPath,
        kind: 'sessions',
        now: 3000,
        request: sessionRequest('revision-a', { pageSize: 1 }),
        revision: 'revision-a',
        trace: (entry) => trace.push(entry),
      }),
    );
    if (!('nextCursor' in first) || first.nextCursor === null) {
      throw new Error('Expected a revision-scoped page cursor');
    }
    expect(trace.length).toBeGreaterThan(0);
    for (const statement of trace) {
      expect(statement.sql).toContain('served_report_rows WHERE revision = ?');
      expect(statement.sql).toContain('served_session_model_segments WHERE revision = ?');
      expect(statement.sql).toContain('served_session_model_filter_keys WHERE revision = ?');
      expect(statement.sql).toContain('WHERE revisions.revision = ?');
      expect(statement.params.slice(0, 4)).toEqual(['revision-a', 'revision-a', 'revision-a', 'revision-a']);
    }

    const mismatchedRevision = await Effect.runPromise(
      Effect.result(
        queryServedRevisionData({
          dbPath,
          kind: 'sessions',
          request: sessionRequest('revision-a'),
          revision: 'revision-b',
        }),
      ),
    );
    expect(mismatchedRevision).toMatchObject({ _tag: 'Failure', failure: { reason: 'revision-mismatch' } });

    const mismatchedCursor = await Effect.runPromise(
      Effect.result(
        queryServedRevisionData({
          dbPath,
          kind: 'sessions',
          request: sessionRequest('revision-b', { cursor: first.nextCursor, pageSize: 1 }),
          revision: 'revision-b',
        }),
      ),
    );
    expect(mismatchedCursor).toMatchObject({
      _tag: 'Failure',
      failure: {
        reason: 'invalid-request',
        message:
          'Served revision query request is invalid: Session query cursor does not match the requested revision and query',
      },
    });
  });

  test('executes the fixed recursive campaign-cost sorts inside the closed catalog', async () => {
    const { dbPath } = await fixture();
    const recursiveSortFields = ['actual', 'cost', 'quota'] as const;

    for (const sortField of recursiveSortFields) {
      const trace: ServedRevisionQueryTrace[] = [];
      const result = await query(
        dbPath,
        'sessions',
        'revision-a',
        sessionRequest('revision-a', { sort: [{ desc: true, id: sortField }] }),
        (entry) => trace.push(entry),
      );

      expect(result.revision).toBe('revision-a');
      expect(trace.some(({ sql }) => WITH_RECURSIVE_PATTERN.test(sql))).toBe(true);
    }
  });

  test('publishes and queries a bounded projection with at least 5,000 sessions', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'report-data-served-scale-'));
    temporaryRoots.push(root);
    const dbPath = path.join(root, 'usage-store.sqlite');
    await Effect.runPromise(importLocalRows({ dbPath, machine: { id: 'machine-a', label: 'Machine A' }, rows: [] }));
    await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine: { id: 'machine-a', label: 'Machine A' } }));
    const scaleRows = Array.from({ length: 5000 }, (_, index) =>
      row('S', `scale-${String(index).padStart(4, '0')}`, (index % 9) + 1),
    );
    await publish(dbPath, 'revision-scale', scaleRows, 1000);

    const traces: ServedRevisionQueryTrace[] = [];
    const trace = (entry: ServedRevisionQueryTrace) => traces.push(entry);
    const sessions = await query(
      dbPath,
      'sessions',
      'revision-scale',
      sessionRequest('revision-scale', { pageSize: 50 }),
      trace,
    );
    const overview = await query(
      dbPath,
      'overview',
      'revision-scale',
      {
        includeAdvanced: false,
        query: {
          filters: { fields: {}, harness: [], machine: [], query: '' },
          range: { from: null, to: null },
          revision: 'revision-scale',
        },
        timeline: { dimension: 'model', granularity: 'day' },
      },
      trace,
    );
    expect(traces.length).toBeGreaterThan(0);
    expect(planDetails(dbPath, traces).filter((detail) => SERVED_TABLE_SCAN_PATTERN.test(detail))).toEqual([]);
    const fullPage = await query(
      dbPath,
      'sessions',
      'revision-scale',
      sessionRequest('revision-scale', { pageSize: MAX_SESSION_QUERY_PAGE_SIZE }),
    );
    expect('items' in fullPage ? fullPage.items : []).toHaveLength(MAX_SESSION_QUERY_PAGE_SIZE);

    expect(sessions).toMatchObject({ itemCount: 5000, revision: 'revision-scale', sessionCount: 5000 });
    expect('items' in sessions ? sessions.items : []).toHaveLength(50);
    expect(overview.revision).toBe('revision-scale');
    expect(Buffer.byteLength(JSON.stringify(sessions))).toBeLessThanOrEqual(MAX_SESSION_QUERY_RESULT_BYTES);
  }, 30_000);

  test('uses revision-keyed plans for every current query kind', async () => {
    const revision = 'revision-a';
    const { dbPath } = await fixture();
    const requests = [
      ...queryCases(sessionRequest(revision)),
      { kind: 'session-lookup' as const, request: lookups().bySource },
    ];
    const traces: ServedRevisionQueryTrace[] = [];
    for (const request of requests) {
      const before = traces.length;
      await query(dbPath, request.kind, revision, request.request, (entry) => traces.push(entry));
      expect(traces.length).toBeGreaterThan(before);
    }

    const details = planDetails(dbPath, traces);
    expect(details.filter((detail) => SERVED_TABLE_SCAN_PATTERN.test(detail))).toEqual([]);
    const usedIndexes = new Set<string>();
    for (const detail of details) {
      const index = USED_INDEX_PATTERN.exec(detail)?.[1];
      if (index?.startsWith('idx_served_')) {
        usedIndexes.add(index);
      }
    }
    expect([...usedIndexes].sort()).toEqual([
      'idx_served_report_rows_campaign',
      'idx_served_report_rows_facets',
      'idx_served_report_rows_provider_scope',
      'idx_served_session_model_segments_model',
    ]);
  });
});
