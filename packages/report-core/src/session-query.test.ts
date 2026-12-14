import { describe, expect, test } from 'bun:test';
import { isRecord } from './datasets';
import { localTimeRowFields } from './local-time-row.test-fixture';
import { MAX_SESSION_QUERY_RESULT_BYTES } from './report-budgets';
import type { SerializedRow } from './report-data';
import {
  hasValidSerializedUsageDerivedFields,
  SERIALIZED_SOURCE_KEYS,
  SERIALIZED_USAGE_FIELD_RULES,
  SERIALIZED_USAGE_ROW_KEYS,
} from './serialized-usage-validation';
import { parseSessionDetailRequest } from './session-detail';
import {
  buildSessionCampaignViews,
  campaignBadgeLabelForSessionRow,
  classifierRollupLabelForSessionRow,
  compareSessionPresentationRows,
  enrichSessionPresentationRow,
  isOverviewPresentationRow,
  localTimeCellForTimestamp,
  MAX_SESSION_QUERY_PAGE_SIZE,
  OVERVIEW_FAST_PATH_KEYS,
  parseSessionCampaignChildrenRequest,
  parseSessionCampaignChildrenResult,
  parseSessionCampaignChildrenServerResult,
  parseSessionLookupRequest,
  parseSessionLookupResult,
  parseSessionLookupServerResult,
  parseSessionNeighborRequest,
  parseSessionNeighborResult,
  parseSessionNeighborServerResult,
  parseSessionPageResult,
  parseSessionPageServerResult,
  parseSessionPresentationRow,
  parseSessionQueryRequest,
  projectSessionCampaignChildren,
  projectSessionLookup,
  projectSessionNeighbors,
  projectSessionPage,
  SESSION_PRESENTATION_FIELD_KEYS,
  SESSION_PRESENTATION_ROW_KEYS,
  SessionQueryCursorError,
  type SessionQueryRequest,
  SessionQueryValidationError,
  sessionCampaignChildrenFingerprint,
  sessionLookupSourceFor,
  sessionNeighborFingerprint,
  sessionOriginLabels,
  sessionQueryFingerprint,
  sessionQueryNextCursor,
  sessionQueryPageOffset,
  sessionRowIdentity,
  sessionSortFields,
  sortValueForSessionColumn,
} from './session-query';

const MINUTE_MS = 60_000;
const SESSION_ROW_ID_PATTERN = /^session-row-v1:[a-f0-9]{16}$/;
const baseRow: SerializedRow = {
  activeDate: '2026-06-10T12:00:00.000Z',
  calls: 1,
  costActual: 1,
  costApprox: 1,
  costKnown: true,
  date: '2026-06-10T11:00:00.000Z',
  durationMs: 60_000,
  endDate: '2026-06-10T12:00:00.000Z',
  freshTokens: 17,
  harness: 'Codex',
  lineDelta: 5,
  linesAdded: 4,
  linesDeleted: 1,
  model: 'openai/gpt-5.4-high',
  name: 'Base session',
  project: 'alpha',
  provider: 'Codex API',
  sessionLabel: 'Base session',
  tokCr: 3,
  tokCw: 2,
  tokIn: 10,
  tokOut: 5,
  tokenTotal: 20,
  tools: 3,
  turns: 2,
};

const row = (sessionLabel: string, overrides: Partial<SerializedRow> = {}): SerializedRow => ({
  ...baseRow,
  name: sessionLabel,
  sessionLabel,
  ...overrides,
});

const sourcedRow = (sourceSessionId: string, overrides: Partial<SerializedRow> = {}): SerializedRow =>
  row(sourceSessionId, {
    source: {
      harnessKey: 'codex',
      machineId: 'machine-a',
      machineLabel: 'Machine A',
      rootSourceSessionId: sourceSessionId,
      sourceSessionId,
      ...overrides.source,
    },
    ...overrides,
  });

const defaultRequest = (overrides: Partial<SessionQueryRequest> = {}): SessionQueryRequest => ({
  cursor: null,
  filters: {
    fields: {},
    harness: [],
    machine: [],
    origin: [],
    query: '',
  },
  pageSize: 2,
  range: { from: null, to: null },
  revision: 'revision-1',
  sort: [{ desc: true, id: 'date' }],
  ...overrides,
});

describe('session query contracts', () => {
  test('keeps project identity stable when its display label changes', () => {
    const original = enrichSessionPresentationRow(
      row('Original project label', {
        project: 'Acme App',
        projectGroupId: 'group:acme-app',
        projectSourceId: 'machine-a|/work/acme-app',
        rawProject: 'acme/app',
      }),
    );
    const renamed = enrichSessionPresentationRow(
      row('Renamed project label', {
        project: 'Customer Portal',
        projectGroupId: 'group:acme-app',
        projectSourceId: 'machine-a|/work/acme-app',
        rawProject: 'acme/app',
      }),
    );

    expect(original.projectKey).toBe('group:acme-app');
    expect(renamed.projectKey).toBe(original.projectKey);
    expect(original.projectLabel).toBe('Acme App');
    expect(renamed.projectLabel).toBe('Customer Portal');
  });

  test('falls back from project source identity to a normalized legacy identity', () => {
    const sourced = enrichSessionPresentationRow(
      row('Source identity', {
        project: 'Acme App — Build Host',
        projectSourceId: 'machine-a|/work/acme-app',
        rawProject: 'acme/app',
      }),
    );
    const legacy = enrichSessionPresentationRow(
      row('Legacy identity', { project: '  Acme / APP  ', rawProject: '  Acme / APP  ' }),
    );

    expect(sourced.projectKey).toBe('machine-a|/work/acme-app');
    expect(sourced.projectLabel).toBe('Acme App — Build Host');
    expect(legacy.projectKey).toBe('acme app');
    expect(legacy.projectLabel).toBe('  Acme / APP  ');
  });

  test('keeps session identity stable when only VCS context changes', () => {
    const withoutVcs = sourcedRow('stable-vcs');
    const withVcs = sourcedRow('stable-vcs', {
      source: {
        ...withoutVcs.source!,
        vcs: { branches: [], headCommit: null, partial: false, pullRequests: [], repository: null },
      },
    });

    expect(sessionRowIdentity(withVcs)).toBe(sessionRowIdentity(withoutVcs));
  });

  test('owns the complete 25-column sort allowlist', () => {
    expect(sessionSortFields).toEqual([
      'date',
      'session',
      'harness',
      'machine',
      'provider',
      'project',
      'model',
      'tokIn',
      'tokOut',
      'cache',
      'tokCw',
      'fresh',
      'total',
      'rtkSaved',
      'cost',
      'actual',
      'quota',
      'duration',
      'calls',
      'turns',
      'tools',
      'lines',
      'subagent',
      'partial',
      'ambiguous',
    ]);

    const presentation = enrichSessionPresentationRow(
      row('Sort fixture', {
        ambiguous: true,
        costActual: null,
        costKnown: false,
        costQuota: null,
        durationMs: null,
        partial: true,
        rtkInputTokens: 100,
        rtkSavedTokens: 25,
        subagent: true,
      }),
    );
    expect(presentation.origin).toBeUndefined();
    expect(enrichSessionPresentationRow({ ...baseRow, origin: 'classifier' }).origin).toBe('classifier');
    expect(sessionOriginLabels).toEqual({
      classifier: 'Automated review',
      human: 'Human',
      subagent: 'Delegated',
    });
    expect(sessionSortFields.map((field) => sortValueForSessionColumn(presentation, field))).toEqual([
      presentation.sortDate,
      'sort fixture',
      'codex',
      '',
      'codex api',
      'alpha',
      'gpt-5.4',
      10,
      5,
      3,
      2,
      17,
      20,
      25,
      1,
      Number.NEGATIVE_INFINITY,
      0,
      0,
      1,
      2,
      3,
      5,
      1,
      1,
      1,
    ]);
    expect(
      sortValueForSessionColumn(
        enrichSessionPresentationRow(row('Unknown price', { costApprox: 0, costKnown: false })),
        'cost',
      ),
    ).toBe(Number.NEGATIVE_INFINITY);
  });

  test('builds stable JSON-safe presentation identity and search fields', () => {
    const input = sourcedRow('source-a', { models: ['gpt-5.4', 'gpt-5.4-mini'], rawProject: 'repo' });
    const first = enrichSessionPresentationRow(input);
    const second = enrichSessionPresentationRow({ ...input });

    expect(first).toEqual(second);
    expect(first.activeTime).toBe(Date.parse('2026-06-10T12:00:00.000Z'));
    expect(first.modelKey).toBe('gpt-5.4');
    expect(first.modelLabel).toBe('gpt-5.4 → gpt-5.4-mini');
    expect(first.sortModel).toBe('gpt-5.4');
    expect(first.providerDisplay).toBe('Codex API');
    expect(first.rowId).toMatch(SESSION_ROW_ID_PATTERN);
    expect(first.searchText).toContain('source-a alpha repo');
    expect(first.searchText).toContain('gpt-5.4 → gpt-5.4-mini');
    expect(JSON.parse(JSON.stringify(first))).toEqual(first);
  });

  test('builds bounded unambiguous row identities accepted by session detail', () => {
    const longProject = 'project/'.repeat(100);
    const longLabel = 'session '.repeat(100);
    const identity = sessionRowIdentity(
      sourcedRow('source-a', {
        name: longLabel,
        project: longProject,
        sessionLabel: longLabel,
      }),
    );
    const delimiterVariant = sessionRowIdentity(
      sourcedRow('source|a', {
        project: 'alpha',
        provider: 'Codex API',
      }),
    );
    const shiftedDelimiterVariant = sessionRowIdentity(
      sourcedRow('source', {
        project: 'alpha',
        provider: 'a|Codex API',
      }),
    );

    expect(identity).toMatch(SESSION_ROW_ID_PATTERN);
    expect(parseSessionDetailRequest({ revision: 'revision-1', rowId: identity })).toEqual({
      revision: 'revision-1',
      rowId: identity,
    });
    expect(delimiterVariant).not.toBe(shiftedDelimiterVariant);

    const firstSource = sessionRowIdentity(
      row('source-less', { projectSourceId: 'source:first', rawProject: 'shared-project' }),
    );
    const secondSource = sessionRowIdentity(
      row('source-less', { projectSourceId: 'source:second', rawProject: 'shared-project' }),
    );
    expect(firstSource).not.toBe(secondSource);
  });

  test('keeps the literal row identities written from the original hash', () => {
    const literalRow: SerializedRow = {
      activeDate: null,
      calls: 1,
      costActual: null,
      costApprox: 1,
      costKnown: true,
      date: '2026-06-10T11:00:00.000Z',
      durationMs: 0,
      endDate: null,
      freshTokens: 2,
      harness: 'Codex',
      lineDelta: null,
      linesAdded: null,
      linesDeleted: null,
      model: 'openai/gpt-5.4-high',
      name: 'n',
      project: 'alpha',
      provider: 'Codex API',
      sessionLabel: 'Base session',
      tokCr: 0,
      tokCw: 0,
      tokenTotal: 2,
      tokIn: 1,
      tokOut: 1,
      tools: 0,
      turns: 1,
    };

    expect(sessionRowIdentity(literalRow)).toBe('session-row-v1:3a2ad6411b7f8ce6');
    expect(
      sessionRowIdentity({
        ...literalRow,
        activeDate: '2026-06-10T12:00:00.000Z',
        models: ['gpt-5.4', 'gpt-5.4-mini'],
        projectSourceId: 'machine-a|/fixture',
        source: {
          artifactPath: '/fixture/a.art',
          harnessKey: 'codex',
          machineId: 'machine-a',
          sourcePath: '/fixture/a.jsonl',
          sourceSessionId: 'source-a',
        },
      }),
    ).toBe('session-row-v1:562484fe76683783');
    expect(
      sessionRowIdentity({
        ...literalRow,
        harness: 'Claude',
        model: 'claude-opus',
        project: '会话',
        provider: 'Anthropic',
        sessionLabel: 'Label \u{1F600} \uD800',
      }),
    ).toBe('session-row-v1:dc1b4c7c036d5632');
  });

  test('strictly validates and canonically normalizes query inputs', () => {
    const parsed = parseSessionQueryRequest({
      cursor: 'opaque-client-value',
      filters: {
        fields: { project: 'alpha' },
        harness: [' Codex ', 'Codex', 'Claude'],
        localTimeCell: { hour: 14, weekday: 0 },
        machine: ['Machine B', 'Machine A'],
        query: '  COST Review  ',
      },
      pageSize: MAX_SESSION_QUERY_PAGE_SIZE,
      range: { from: '2026-06-01T00:00:00.000Z', to: '2026-06-30T23:59:59.999Z' },
      revision: 'revision-1',
      sort: [
        { desc: true, id: 'cost' },
        { desc: false, id: 'session' },
      ],
    });

    expect(parsed.filters).toEqual({
      fields: { project: 'alpha' },
      harness: ['Claude', 'Codex'],
      localTimeCell: { hour: 14, weekday: 0 },
      machine: ['Machine A', 'Machine B'],
      origin: [],
      query: 'cost review',
    });
    expect(parsed.cursor).toBe('opaque-client-value');
  });

  test('rejects unknown keys, invalid ranges, duplicate sorts, and unbounded pages', () => {
    const valid = defaultRequest();
    const invalidInputs = [
      { ...valid, extra: true },
      { ...valid, pageSize: MAX_SESSION_QUERY_PAGE_SIZE + 1 },
      { ...valid, cursor: '' },
      { ...valid, revision: '' },
      { ...valid, campaigns: false },
      {
        cursor: valid.cursor,
        filters: valid.filters,
        pageSize: valid.pageSize,
        range: valid.range,
        sort: valid.sort,
      },
      { ...valid, sort: [{ desc: true, id: 'unknown' }] },
      {
        ...valid,
        sort: [
          { desc: true, id: 'date' },
          { desc: false, id: 'date' },
        ],
      },
      { ...valid, filters: { ...valid.filters, extra: true } },
      { ...valid, filters: { ...valid.filters, fields: { unknown: 'value' } } },
      { ...valid, filters: { ...valid.filters, localTimeCell: null } },
      { ...valid, filters: { ...valid.filters, localTimeCell: { hour: 14, weekday: -1 } } },
      { ...valid, filters: { ...valid.filters, localTimeCell: { hour: 14, weekday: 7 } } },
      { ...valid, filters: { ...valid.filters, localTimeCell: { hour: 14, weekday: 1.5 } } },
      { ...valid, filters: { ...valid.filters, localTimeCell: { hour: -1, weekday: 0 } } },
      { ...valid, filters: { ...valid.filters, localTimeCell: { hour: 24, weekday: 0 } } },
      { ...valid, filters: { ...valid.filters, localTimeCell: { hour: 1.5, weekday: 0 } } },
      { ...valid, filters: { ...valid.filters, localTimeCell: { extra: true, hour: 14, weekday: 0 } } },
      { ...valid, range: { from: '2026-06-30T00:00:00.000Z', to: '2026-06-01T00:00:00.000Z' } },
      { ...valid, range: { from: '2026-06-01', to: null } },
    ];

    for (const input of invalidInputs) {
      expect(() => parseSessionQueryRequest(input)).toThrow(SessionQueryValidationError);
    }
  });

  test('fingerprints semantic query scope canonically and independently of its cursor', () => {
    const first = parseSessionQueryRequest(
      defaultRequest({
        filters: { fields: {}, harness: ['Codex', 'Claude'], machine: [], query: '' },
      }),
    );
    const reordered = parseSessionQueryRequest({
      ...first,
      cursor: 'next-page',
      filters: { ...first.filters, harness: ['Claude', 'Codex'] },
    });

    expect(sessionQueryFingerprint(first)).toBe(sessionQueryFingerprint(reordered));
    expect(sessionQueryFingerprint({ ...first, pageSize: 3 })).not.toBe(sessionQueryFingerprint(first));
    expect(
      sessionQueryFingerprint({
        ...first,
        filters: { ...first.filters, origin: ['human', 'subagent'] },
      }),
    ).not.toBe(sessionQueryFingerprint(first));
    expect(
      sessionQueryFingerprint({
        ...first,
        filters: { ...first.filters, localTimeCell: { hour: 14, weekday: 0 } },
      }),
    ).not.toBe(sessionQueryFingerprint(first));
  });

  test('retains the page and nested request fingerprints across equivalent retries', () => {
    const first = defaultRequest({
      filters: {
        fields: { project: [' beta ', 'alpha'] },
        harness: ['OpenCode', ' Codex '],
        localTimeCell: { weekday: 1, hour: 3 },
        machine: [' b ', 'a'],
        origin: ['human', 'subagent'],
        query: ' Foo  ',
      },
    });
    const retry = defaultRequest({
      cursor: 'next',
      filters: {
        fields: { project: ['alpha', 'beta'] },
        harness: ['Codex', 'OpenCode'],
        localTimeCell: { hour: 3, weekday: 1 },
        machine: ['a', 'b'],
        origin: ['subagent', 'human'],
        query: 'foo',
      },
      revision: 'revision-2',
    });
    for (const query of [first, retry]) {
      expect(sessionQueryFingerprint(query)).toBe('session-query-v1:aaba89b6d9299c62');
      expect(sessionCampaignChildrenFingerprint({ campaignKey: 'machine-a:codex:root', query })).toBe(
        'session-campaign-children-v2:1481e6d4fe4567ce',
      );
      expect(sessionNeighborFingerprint({ query, rowId: 'row' })).toBe('session-neighbor-v1:f6d3b75f2a8d7ce0');
    }
    expect(sessionQueryFingerprint({ ...retry, sort: [{ desc: false, id: 'date' }] })).not.toBe(
      sessionQueryFingerprint(first),
    );
    const { origin: _origin, ...filters } = first.filters;
    expect(sessionQueryFingerprint({ ...first, filters })).toBe(
      sessionQueryFingerprint({ ...first, filters: { ...filters, origin: [] } }),
    );
    expect(() => parseSessionQueryRequest({ ...first, filters: { ...filters, origin: undefined } })).toThrow(
      SessionQueryValidationError,
    );
  });

  test('matches bounded local punchcard cells across Monday and Sunday', () => {
    const timedRow = (label: string, day: number, hour: number, minute: number): SerializedRow =>
      sourcedRow(label, localTimeRowFields(day, hour, minute));
    const fixtures = [
      timedRow('monday-13:59', 27, 13, 59),
      timedRow('monday-14:00', 27, 14, 0),
      timedRow('monday-14:59', 27, 14, 59),
      timedRow('monday-15:00', 27, 15, 0),
      timedRow('sunday-14:00', 26, 14, 0),
      sourcedRow('missing-time', { activeDate: null, date: null, endDate: null }),
    ];

    expect(localTimeCellForTimestamp(Date.parse('2026-07-27T14:00:00.000Z'), 'UTC')).toEqual({
      hour: 14,
      weekday: 0,
    });
    expect(localTimeCellForTimestamp(Date.parse('2026-07-26T14:00:00.000Z'), 'UTC')).toEqual({
      hour: 14,
      weekday: 6,
    });
    expect(localTimeCellForTimestamp(Date.parse('2026-07-27T00:30:00.000Z'), 'America/New_York')).toEqual({
      hour: 20,
      weekday: 6,
    });

    const queryForCell = (weekday: 0 | 6): SessionQueryRequest =>
      defaultRequest({
        filters: { ...defaultRequest().filters, localTimeCell: { hour: 14, weekday } },
        pageSize: 10,
      });

    expect(projectSessionPage(fixtures, queryForCell(0)).items.map((item) => item.row.sessionLabel)).toEqual([
      'monday-14:59',
      'monday-14:00',
    ]);
    expect(projectSessionPage(fixtures, queryForCell(6)).items.map((item) => item.row.sessionLabel)).toEqual([
      'sunday-14:00',
    ]);
  });

  test('uses stable presentation identity as the final sort tie-breaker', () => {
    const first = enrichSessionPresentationRow(sourcedRow('a'));
    const second = enrichSessionPresentationRow(sourcedRow('b'));
    const comparator = compareSessionPresentationRows([{ desc: true, id: 'cost' }]);
    const forward = comparator(first, second);

    expect(forward).not.toBe(0);
    expect(comparator(second, first)).toBe(-forward);
  });

  test('applies presentation, machine, harness, field, and inclusive range filters together', () => {
    const matching = sourcedRow('matching', { rawProject: 'needle' });
    const outsideRange = sourcedRow('outside-range', {
      activeDate: '2026-07-01T12:00:00.000Z',
      date: '2026-07-01T12:00:00.000Z',
      endDate: '2026-07-01T12:00:00.000Z',
      rawProject: 'needle',
    });
    const page = projectSessionPage(
      [matching, outsideRange],
      defaultRequest({
        filters: {
          fields: { model: 'gpt-5.4', project: 'needle', provider: 'Codex API' },
          harness: ['Codex'],
          machine: ['machine-a'],
          query: 'needle',
        },
        range: { from: '2026-06-10T12:00:00.000Z', to: '2026-06-10T12:00:00.000Z' },
      }),
    );

    expect(page.items.map((item) => item.row.sessionLabel)).toEqual(['matching']);
    expect(page.itemCount).toBe(1);
    expect(page.sessionCount).toBe(1);
  });

  test('matches a model filter against secondary segmented and legacy observations', () => {
    const mixed = sourcedRow('mixed-model', {
      costApprox: 3,
      freshTokens: 30,
      model: 'gpt-5.4',
      models: ['gpt-5.4', 'claude-sonnet-4-6'],
      modelSegments: [
        {
          costApprox: 2,
          costKnown: true,
          model: 'gpt-5.4',
          tokCr: 0,
          tokCw: 0,
          tokIn: 10,
          tokOut: 0,
        },
        {
          costApprox: 1,
          costKnown: true,
          model: 'claude-sonnet-4-6',
          tokCr: 0,
          tokCw: 0,
          tokIn: 0,
          tokOut: 20,
        },
      ],
      tokCr: 0,
      tokCw: 0,
      tokIn: 10,
      tokOut: 20,
      tokenTotal: 30,
    });

    const page = projectSessionPage(
      [mixed],
      defaultRequest({
        filters: { fields: { model: 'claude-sonnet-4-6' }, harness: [], machine: [], query: '' },
      }),
    );
    const legacy = sourcedRow('legacy-mixed-model', {
      model: 'gpt-5.4',
      models: ['gpt-5.4', 'claude-sonnet-4-6'],
    });
    const legacyPage = projectSessionPage(
      [legacy],
      defaultRequest({
        filters: { fields: { model: 'claude-sonnet-4-6' }, harness: [], machine: [], query: '' },
      }),
    );

    expect(page.items.map((item) => item.row.sessionLabel)).toEqual(['mixed-model']);
    expect(legacyPage.items.map((item) => item.row.sessionLabel)).toEqual(['legacy-mixed-model']);
  });

  test('projects bounded top-level pages with campaign and underlying session counts', () => {
    const parent = sourcedRow('campaign-root', { costApprox: 1 });
    const child = sourcedRow('campaign-child', {
      costApprox: 9,
      source: {
        harnessKey: 'codex',
        machineId: 'machine-a',
        machineLabel: 'Machine A',
        parentSourceSessionId: 'campaign-root',
        rootSourceSessionId: 'campaign-root',
        sourceSessionId: 'campaign-child',
      },
    });
    const standaloneA = sourcedRow('standalone-a', { costApprox: 5 });
    const standaloneB = sourcedRow('standalone-b', { costApprox: 3 });
    const request = defaultRequest({ pageSize: 2, sort: [{ desc: true, id: 'cost' }] });

    const first = projectSessionPage([parent, child, standaloneA, standaloneB], request);
    expect(first.itemCount).toBe(3);
    expect(first.sessionCount).toBe(4);
    expect(first.items).toHaveLength(2);
    expect(first.items[0]).toMatchObject({ kind: 'campaign', row: { costApprox: 10 } });
    expect(first.items[0]?.row.children).toBeUndefined();
    expect(first.nextCursor).not.toBeNull();

    const second = projectSessionPage(
      [parent, child, standaloneA, standaloneB],
      parseSessionQueryRequest({ ...request, cursor: first.nextCursor }),
    );
    expect(second.items.map((item) => item.row.sessionLabel)).toEqual(['standalone-b']);
    expect(second.nextCursor).toBeNull();
    expect(second.requestFingerprint).toBe(first.requestFingerprint);
  });

  test('keeps singleton campaigns visible and rolls classifier usage into the filtered parent campaign', () => {
    const root = sourcedRow('campaign-root', { freshTokens: 20, origin: 'human', subagent: false });
    const delegated = sourcedRow('campaign-child', {
      freshTokens: 7,
      origin: 'subagent',
      subagent: true,
      source: {
        harnessKey: 'codex',
        machineId: 'machine-a',
        machineLabel: 'Machine A',
        parentSourceSessionId: 'campaign-root',
        rootSourceSessionId: 'campaign-root',
        sourceSessionId: 'campaign-child',
      },
    });
    const classifier = sourcedRow('classifier-review', {
      freshTokens: 3,
      origin: 'classifier',
      source: {
        harnessKey: 'codex',
        machineId: 'machine-a',
        machineLabel: 'Machine A',
        parentSourceSessionId: 'campaign-root',
        rootSourceSessionId: 'campaign-root',
        sourceSessionId: 'classifier-review',
      },
    });
    const rows = [root, delegated, classifier];
    const request = defaultRequest({
      filters: {
        fields: {},
        harness: [],
        machine: [],
        origin: ['human', 'subagent'],
        query: '',
      },
      pageSize: 10,
    });

    const page = projectSessionPage(rows, request);
    const item = page.items[0];
    if (item?.kind !== 'campaign') {
      throw new Error('Expected a campaign fixture');
    }
    expect(page.itemCount).toBe(1);
    expect(page.sessionCount).toBe(2);
    expect(item.row).toMatchObject({
      campaignClassifierCount: 1,
      campaignClassifierFreshTokens: 3,
      campaignTotalCount: 3,
      campaignVisibleCount: 2,
      freshTokens: 30,
      sessionLabel: 'campaign-root',
      subagent: false,
    });
    expect(campaignBadgeLabelForSessionRow(item.row)).toBe('Campaign · 2 of 3 sessions');
    expect(campaignBadgeLabelForSessionRow({ ...item.row, campaignVisibleCount: 3 })).toBe('Campaign · 3 sessions');
    expect(classifierRollupLabelForSessionRow(item.row)).toBe('+ 1 automated review');

    const children = projectSessionCampaignChildren(rows, {
      campaignKey: item.campaignKey,
      query: request,
    });
    expect(children.itemCount).toBe(2);
    expect(children.sessionCount).toBe(1);
    expect(children.items.map(({ origin }) => origin).sort()).toEqual(['classifier', 'subagent']);
    expect(children.items.find(({ origin }) => origin === 'subagent')?.subagent).toBe(true);

    const classifierOnly = projectSessionPage(
      rows,
      defaultRequest({
        filters: { fields: {}, harness: [], machine: [], origin: ['classifier'], query: '' },
        pageSize: 10,
      }),
    );
    expect(classifierOnly).toMatchObject({
      itemCount: 1,
      items: [{ kind: 'campaign', row: { campaignVisibleCount: 1, sessionLabel: 'campaign-root' } }],
      sessionCount: 1,
    });
  });

  test('dates and sorts a filtered campaign from matched members while retaining classifier totals', () => {
    const root = sourcedRow('campaign-root', {
      activeDate: '2026-07-16T08:00:00.000Z',
      date: '2026-07-16T08:00:00.000Z',
      endDate: '2026-07-16T08:00:00.000Z',
      origin: 'human',
    });
    const child = sourcedRow('campaign-child', {
      activeDate: '2026-07-15T10:00:00.000Z',
      date: '2026-07-15T10:00:00.000Z',
      endDate: '2026-07-15T10:00:00.000Z',
      origin: 'subagent',
      source: {
        harnessKey: 'codex',
        machineId: 'machine-a',
        machineLabel: 'Machine A',
        parentSourceSessionId: 'campaign-root',
        rootSourceSessionId: 'campaign-root',
        sourceSessionId: 'campaign-child',
      },
    });
    const classifier = sourcedRow('classifier-review', {
      activeDate: '2026-07-18T09:00:00.000Z',
      date: '2026-07-18T09:00:00.000Z',
      endDate: '2026-07-18T09:00:00.000Z',
      origin: 'classifier',
      source: {
        harnessKey: 'codex',
        machineId: 'machine-a',
        machineLabel: 'Machine A',
        parentSourceSessionId: 'campaign-root',
        rootSourceSessionId: 'campaign-root',
        sourceSessionId: 'classifier-review',
      },
    });
    const standalone = sourcedRow('standalone', {
      activeDate: '2026-07-15T12:00:00.000Z',
      date: '2026-07-15T12:00:00.000Z',
      endDate: '2026-07-15T12:00:00.000Z',
    });
    const fixtureRows = [root, child, classifier, standalone];
    const request = defaultRequest({
      pageSize: 10,
      range: { from: '2026-07-15T00:00:00.000Z', to: '2026-07-15T23:59:59.999Z' },
      sort: [{ desc: true, id: 'date' }],
    });

    const page = projectSessionPage(fixtureRows, request);
    expect(page.items).toHaveLength(2);
    expect(page.items.map(({ row: itemRow }) => itemRow.sessionLabel)).toEqual(['standalone', 'campaign-root']);
    expect(page.items[1]?.row).toMatchObject({
      activeDate: '2026-07-15T10:00:00.000Z',
      campaignClassifierCount: 1,
      campaignVisibleCount: 1,
    });

    const enriched = fixtureRows.map(enrichSessionPresentationRow);
    const campaign = buildSessionCampaignViews(enriched, [enriched[1]!])[0];
    expect(campaign?.matchedRows).toHaveLength(1);
  });

  test('keeps the same source session distinct on two machines with different values', () => {
    const machineA = sourcedRow('shared-session', { costApprox: 1 });
    const machineB = sourcedRow('shared-session', {
      costApprox: 2,
      source: {
        harnessKey: 'codex',
        machineId: 'machine-b',
        machineLabel: 'Machine B',
        rootSourceSessionId: 'shared-session',
        sourceSessionId: 'shared-session',
      },
    });

    const page = projectSessionPage([machineA, machineB], defaultRequest({ pageSize: 10 }));
    expect(page.items).toHaveLength(2);
    expect(page.items.map(({ row: itemRow }) => itemRow.costApprox).sort()).toEqual([1, 2]);
  });

  test('breaks campaign ties by machine-scoped identity and keeps hidden roots for root-owned forks', () => {
    const rows = ['machine-b', 'machine-a'].flatMap((machineId) => {
      const source = { harnessKey: 'codex', machineId, machineLabel: machineId, rootSourceSessionId: 'root' };
      return [
        sourcedRow('fork', {
          costActual: null,
          costApprox: 0,
          freshTokens: 0,
          source: { ...source, sourceSessionId: 'fork', parentSourceSessionId: 'root' },
          tokCr: 0,
          tokCw: 0,
          tokIn: 0,
          tokOut: 0,
          tokenTotal: 0,
          usageUnavailable: true,
        }),
        sourcedRow('root', { source: { ...source, sourceSessionId: 'root' } }),
      ];
    });
    const query = defaultRequest({ filters: { ...defaultRequest().filters, query: 'fork' }, pageSize: 1 });
    const first = projectSessionPage(rows, query);
    const last = projectSessionPage(rows, { ...query, cursor: first.nextCursor });
    expect(last.nextCursor).toBeNull();
    const items = [...first.items, ...last.items];
    expect(items.map((item) => item.campaignKey)).toEqual(['machine-a:codex:root', 'machine-b:codex:root']);
    expect(items.map((item) => item.row.rowId)).toEqual([
      'session-row-v1:58908f7f5c81ccbd',
      'session-row-v1:e184323db383f306',
    ]);
    for (const item of items) {
      expect(item.row).toMatchObject({ sessionLabel: 'root', tokenTotal: 0, usageUnavailable: true });
      expect(campaignBadgeLabelForSessionRow(item.row)).toBe('Campaign · 1 of 2 sessions');
    }
  });

  test('resolves incomplete lineage before filtering and retains the root on an empty child page', () => {
    const rows = ['first', 'second'].map((sourceSessionId) =>
      sourcedRow(sourceSessionId, {
        source: {
          harnessKey: 'codex',
          machineId: 'machine-a',
          machineLabel: 'Machine A',
          rootSourceSessionId: 'missing',
          sourceSessionId,
        },
      }),
    );
    const children = (query: string) =>
      projectSessionCampaignChildren(rows, {
        campaignKey: 'machine-a:codex:missing',
        query: defaultRequest({ filters: { ...defaultRequest().filters, query } }),
      });
    expect(children('second')).toMatchObject({ root: { sessionLabel: 'first' }, items: [{ sessionLabel: 'second' }] });
    expect(children('absent')).toMatchObject({
      itemCount: 0,
      items: [],
      nextCursor: null,
      root: { sessionLabel: 'first' },
      sessionCount: 0,
    });
  });

  test('represents every singleton as a one-session campaign', () => {
    const page = projectSessionPage(
      [sourcedRow('singleton', { origin: 'human', subagent: false })],
      defaultRequest({
        filters: { fields: {}, harness: [], machine: [], origin: ['human', 'subagent'], query: '' },
        pageSize: 10,
      }),
    );
    const item = page.items[0];
    if (item?.kind !== 'campaign') {
      throw new Error('Expected a singleton campaign fixture');
    }
    expect(item.row).toMatchObject({ campaignTotalCount: 1, campaignVisibleCount: 1, subagent: false });
    expect(campaignBadgeLabelForSessionRow(item.row)).toBeNull();
  });

  test('represents parentless classifiers as standalone review campaigns', () => {
    const page = projectSessionPage(
      [sourcedRow('classifier-root', { origin: 'classifier' })],
      defaultRequest({ pageSize: 10 }),
    );
    const item = page.items[0];
    if (item?.kind !== 'campaign') {
      throw new Error('Expected a standalone review campaign fixture');
    }
    expect(page).toMatchObject({ itemCount: 1, sessionCount: 1 });
    expect(item.row).toMatchObject({
      campaignClassifierCount: 0,
      campaignTotalCount: 1,
      campaignVisibleCount: 1,
      origin: 'classifier',
      sessionLabel: 'classifier-root',
    });
    expect(campaignBadgeLabelForSessionRow(item.row)).toBeNull();
    expect(classifierRollupLabelForSessionRow(item.row)).toBeNull();
  });

  test('rejects multiple classifiers sharing an unresolved declared parent instead of merging them', () => {
    const classifiers = ['classifier-review-a', 'classifier-review-b'].map((sourceSessionId) =>
      sourcedRow(sourceSessionId, {
        origin: 'classifier',
        source: {
          harnessKey: 'codex',
          machineId: 'machine-a',
          machineLabel: 'Machine A',
          parentSourceSessionId: 'missing-root',
          rootSourceSessionId: 'missing-root',
          sourceSessionId,
        },
      }),
    );

    expect(() => projectSessionPage(classifiers, defaultRequest({ pageSize: 10 }))).toThrow(
      'Classifier campaign machine-a:codex:missing-root has no resolvable parent session',
    );
    expect(() =>
      projectSessionCampaignChildren([...classifiers, sourcedRow('valid')], {
        campaignKey: 'machine-a:codex:valid',
        query: defaultRequest({ filters: { ...defaultRequest().filters, query: 'valid' } }),
      }),
    ).toThrow('Classifier campaign machine-a:codex:missing-root has no resolvable parent session');
  });

  test('checks hidden campaign prices after the visible campaigns on a children read', () => {
    const hidden = sourcedRow('hidden', { costApprox: -1 });
    const children = (visible: SerializedRow) =>
      projectSessionCampaignChildren([hidden, visible], {
        campaignKey: 'machine-a:codex:visible',
        query: defaultRequest({ filters: { ...defaultRequest().filters, query: 'visible' } }),
      });
    expect(() => children(sourcedRow('visible'))).toThrow(
      'API price measurement known cost must be non-negative and finite',
    );
    expect(() => children(sourcedRow('visible', { costKnown: false, tokIn: Number.MAX_SAFE_INTEGER }))).toThrow(
      'API price measurement unpriced tokens must be a non-negative safe integer',
    );
  });

  test('uses root duration and model identity for campaigns with overlapping child rollouts', () => {
    const rootDurationMinutes = 517;
    const childDurationsMinutes = [300, 126];
    const root = sourcedRow('campaign-root', {
      activeDate: '2026-06-10T12:00:00.000Z',
      durationMs: rootDurationMinutes * MINUTE_MS,
      model: 'gpt-5.6-sol',
      modelSegments: [
        {
          costApprox: 0.8,
          costKnown: true,
          model: 'gpt-5.6-sol',
          tokCr: 0,
          tokCw: 0,
          tokIn: 10,
          tokOut: 5,
        },
        {
          costApprox: 0.2,
          costKnown: true,
          model: 'gpt-5.6-terra',
          tokCr: 3,
          tokCw: 2,
          tokIn: 0,
          tokOut: 0,
        },
      ],
      models: ['gpt-5.6-sol', 'gpt-5.6-terra'],
    });
    const children = childDurationsMinutes.map((durationMinutes, index) =>
      sourcedRow(`campaign-child-${index}`, {
        activeDate: `2026-06-10T1${index + 3}:00:00.000Z`,
        durationMs: durationMinutes * MINUTE_MS,
        model: 'gpt-5.6-terra',
        models: ['gpt-5.6-terra'],
        source: {
          harnessKey: 'codex',
          machineId: 'machine-a',
          machineLabel: 'Machine A',
          parentSourceSessionId: 'campaign-root',
          rootSourceSessionId: 'campaign-root',
          sourceSessionId: `campaign-child-${index}`,
        },
      }),
    );
    const page = projectSessionPage(
      [root, ...children],
      defaultRequest({ pageSize: 1, sort: [{ desc: false, id: 'model' }] }),
    );
    const item = page.items[0];
    if (item?.kind !== 'campaign') {
      throw new Error('Expected a campaign fixture');
    }
    const cumulativeRolloutDurationMs = [root, ...children].reduce(
      (total, campaignRow) => total + (campaignRow.durationMs ?? 0),
      0,
    );

    expect(cumulativeRolloutDurationMs).toBe(943 * MINUTE_MS);
    expect(item.row.durationMs).toBe(rootDurationMinutes * MINUTE_MS);
    expect(item.row.durationMs).not.toBe(cumulativeRolloutDurationMs);
    expect(item.row.model).toBe('gpt-5.6-sol');
    expect(item.row.modelSegments).toBeUndefined();
    expect(item.row.models).toEqual(['gpt-5.6-sol', 'gpt-5.6-terra']);
    expect(item.row.modelLabel).toBe('gpt-5.6-sol → gpt-5.6-terra');
    expect(item.row.modelKey).toBe('gpt-5.6-sol');
    expect(item.row.sortModel).toBe('gpt-5.6-sol');
    expect(sortValueForSessionColumn(item.row, 'model')).toBe('gpt-5.6-sol');
  });

  test('keeps the known API-value subtotal when one campaign rollout has incomplete pricing', () => {
    const root = sourcedRow('campaign-root', { costApprox: 68.09 });
    const partiallyPricedChild = sourcedRow('campaign-child', {
      costApprox: 1.21,
      costKnown: false,
      source: {
        harnessKey: 'codex',
        machineId: 'machine-a',
        machineLabel: 'Machine A',
        parentSourceSessionId: 'campaign-root',
        rootSourceSessionId: 'campaign-root',
        sourceSessionId: 'campaign-child',
      },
    });
    const page = projectSessionPage(
      [root, partiallyPricedChild],
      defaultRequest({ pageSize: 1, sort: [{ desc: true, id: 'cost' }] }),
    );
    const item = page.items[0];
    if (item?.kind !== 'campaign') {
      throw new Error('Expected a campaign fixture');
    }

    expect(item.row.costKnown).toBe(false);
    expect(item.row.costApprox).toBeCloseTo(69.3);
    expect(item.row.priceMeasurement).toEqual({
      knownCost: 69.3,
      state: 'partially measured',
      unpricedFreshTokens: 17,
    });
  });

  test('preserves partial measurement provenance for a wholly unpriced singleton campaign', () => {
    const unpriced = sourcedRow('unknown-price-root', { costApprox: 0, costKnown: false });
    const page = projectSessionPage([unpriced], defaultRequest({ pageSize: 1 }));
    const item = page.items[0];
    if (item?.kind !== 'campaign') {
      throw new Error('Expected an unpriced campaign fixture');
    }

    expect(item.row.priceMeasurement).toEqual({
      knownCost: 0,
      state: 'partially measured',
      unpricedFreshTokens: 17,
    });
  });

  test('rejects cursors issued for another validated query scope', () => {
    const firstRequest = defaultRequest({ pageSize: 1 });
    const first = projectSessionPage([row('one'), row('two')], firstRequest);
    expect(first.nextCursor).not.toBeNull();
    expect(first.nextCursor).toBe(sessionQueryNextCursor(firstRequest, first.requestFingerprint, 1));
    expect(sessionQueryPageOffset({ ...firstRequest, cursor: first.nextCursor }, first.requestFingerprint)).toBe(1);

    expect(() =>
      projectSessionPage([row('one'), row('two')], defaultRequest({ cursor: first.nextCursor, pageSize: 2 })),
    ).toThrow(SessionQueryCursorError);
    expect(() =>
      projectSessionPage(
        [row('one'), row('two')],
        defaultRequest({ cursor: first.nextCursor, pageSize: 1, revision: 'revision-2' }),
      ),
    ).toThrow(SessionQueryCursorError);
    expect(() =>
      projectSessionPage(
        [row('one'), row('two')],
        defaultRequest({
          cursor: first.nextCursor,
          filters: { ...firstRequest.filters, origin: ['classifier'] },
          pageSize: 1,
        }),
      ),
    ).toThrow(SessionQueryCursorError);
    expect(() =>
      sessionQueryPageOffset({ ...firstRequest, cursor: first.nextCursor }, 'session-query-v1:mismatch'),
    ).toThrow(SessionQueryCursorError);
    expect(() => sessionQueryNextCursor(firstRequest, first.requestFingerprint, -1)).toThrow(SessionQueryCursorError);
  });

  test('distinguishes malformed requests, unsafe offsets, and valid cursors past the final page', () => {
    const query = defaultRequest();
    const fingerprint = sessionQueryFingerprint(query);
    const afterEnd = sessionQueryNextCursor(query, fingerprint, Number.MAX_SAFE_INTEGER);
    const read = (cursor: string) => projectSessionPage([sourcedRow('single')], { ...query, cursor });
    expect(read(afterEnd)).toMatchObject({ itemCount: 1, items: [], nextCursor: null, sessionCount: 1 });
    expect(() => read('')).toThrow(SessionQueryValidationError);
    const unsafe = `${afterEnd}0`;
    expect(() => read(unsafe)).toThrow(SessionQueryCursorError);
    expect(() => read(unsafe)).toThrow('Session query cursor contains an invalid offset');
    expect(() => sessionQueryNextCursor(query, fingerprint, Number.MAX_SAFE_INTEGER + 1)).toThrow(
      SessionQueryCursorError,
    );
    expect(() => sessionQueryPageOffset({ ...query, cursor: 'opaque' }, ' ')).toThrow(SessionQueryValidationError);
  });

  test('pages filtered campaign children independently of top-level results', () => {
    const parent = sourcedRow('root');
    const children = ['child-a', 'child-b', 'child-c'].map((sourceSessionId) =>
      sourcedRow(sourceSessionId, {
        source: {
          harnessKey: 'codex',
          machineId: 'machine-a',
          machineLabel: 'Machine A',
          parentSourceSessionId: 'root',
          rootSourceSessionId: 'root',
          sourceSessionId,
        },
      }),
    );
    const query = defaultRequest({ pageSize: 1, sort: [{ desc: false, id: 'session' }] });
    const campaignKey = 'machine-a:codex:root';
    const request = parseSessionCampaignChildrenRequest({ campaignKey, query });

    const first = projectSessionCampaignChildren([parent, ...children], request);
    expect(first.campaignKey).toBe(campaignKey);
    expect(first.requestFingerprint).toStartWith('session-campaign-children-v2:');
    expect(first.root).toEqual(enrichSessionPresentationRow(parent));
    expect(first.itemCount).toBe(3);
    expect(first.sessionCount).toBe(3);
    expect(first.items.map((item) => item.sessionLabel)).toEqual(['child-a']);
    expect(first.nextCursor).not.toBeNull();
    expect(first.revision).toBe('revision-1');

    const second = projectSessionCampaignChildren(
      [parent, ...children],
      parseSessionCampaignChildrenRequest({
        campaignKey,
        query: { ...query, cursor: first.nextCursor },
      }),
    );
    expect(second.items.map((item) => item.sessionLabel)).toEqual(['child-b']);
  });

  test('reads only the present items of a page or children list with a hole, and keeps the hole', () => {
    const withLeadingHole = <T>(entries: readonly T[]): T[] => {
      const holed: T[] = [];
      holed.length = entries.length + 1;
      entries.forEach((entry, index) => {
        holed[index + 1] = entry;
      });
      return holed;
    };
    const parent = sourcedRow('root');
    const child = sourcedRow('child-a', {
      source: {
        harnessKey: 'codex',
        machineId: 'machine-a',
        machineLabel: 'Machine A',
        parentSourceSessionId: 'root',
        rootSourceSessionId: 'root',
        sourceSessionId: 'child-a',
      },
    });
    const query = defaultRequest({ pageSize: 3 });
    const page = projectSessionPage([parent, sourcedRow('other')], query);
    const holedPage = { ...page, items: withLeadingHole(page.items.slice(0, 1)) };
    const parsedPage = parseSessionPageResult(holedPage, query);
    expect(parsedPage.items).toHaveLength(2);
    expect(Object.hasOwn(parsedPage.items, 0)).toBe(false);
    expect(parsedPage.items[1]).toEqual(page.items[0] as never);

    const request = parseSessionCampaignChildrenRequest({ campaignKey: 'machine-a:codex:root', query });
    const children = projectSessionCampaignChildren([parent, child], request);
    const holedChildren = { ...children, itemCount: 2, items: withLeadingHole(children.items), sessionCount: 2 };
    const parsedChildren = parseSessionCampaignChildrenResult(holedChildren, request);
    expect(parsedChildren.items).toHaveLength(2);
    expect(Object.hasOwn(parsedChildren.items, 0)).toBe(false);
    expect(parsedChildren.items[1]).toBe(children.items[0] as never);
  });

  test('queries neighbors over the full filtered sequence instead of a loaded page', () => {
    const rows = ['alpha', 'beta', 'charlie', 'delta'].map((label) => sourcedRow(label));
    const presentationRows = rows.map(enrichSessionPresentationRow);
    const target = presentationRows.find((candidate) => candidate.sessionLabel === 'charlie');
    expect(target).toBeDefined();

    const request = parseSessionNeighborRequest({
      query: defaultRequest({
        filters: { fields: {}, harness: [], machine: [], query: 'a' },
        pageSize: 1,
        sort: [{ desc: false, id: 'session' }],
      }),
      rowId: target?.rowId,
    });
    const result = projectSessionNeighbors(rows, request);

    expect(result.found).toBe(true);
    expect(result.revision).toBe('revision-1');
    expect(result.previous?.sessionLabel).toBe('beta');
    expect(result.next?.sessionLabel).toBe('delta');
    const neighbors = (rowId: string) => projectSessionNeighbors(rows, { ...request, rowId });
    expect(neighbors(presentationRows[0]!.rowId)).toMatchObject({
      found: true,
      previous: null,
      next: { sessionLabel: 'beta' },
    });
    expect(neighbors(presentationRows[3]!.rowId)).toMatchObject({
      found: true,
      previous: { sessionLabel: 'charlie' },
      next: null,
    });
    expect(neighbors('absent')).toMatchObject({ found: false, previous: null, next: null });
  });

  test('strictly validates child and neighbor protocol envelopes', () => {
    expect(() =>
      parseSessionCampaignChildrenRequest({ campaignKey: 'campaign', extra: true, query: defaultRequest() }),
    ).toThrow(SessionQueryValidationError);
    expect(() => parseSessionNeighborRequest({ query: defaultRequest(), rowId: '' })).toThrow(
      SessionQueryValidationError,
    );
  });

  test('strictly parses every Session query result and server error envelope', () => {
    const rows = [sourcedRow('alpha'), sourcedRow('beta')];
    const pageRequest = defaultRequest();
    const page = projectSessionPage(rows, pageRequest);
    expect(parseSessionPageResult(page, pageRequest)).toEqual(page);
    expect(
      parseSessionPageServerResult(
        {
          data: page,
          ok: true,
          requestFingerprint: page.requestFingerprint,
          revision: page.revision,
        },
        pageRequest,
      ),
    ).toEqual({
      data: page,
      ok: true,
      requestFingerprint: page.requestFingerprint,
      revision: page.revision,
    });

    const childRequest = parseSessionCampaignChildrenRequest({
      campaignKey: 'machine-a:codex:alpha',
      query: pageRequest,
    });
    const children = projectSessionCampaignChildren(rows, childRequest);
    expect(parseSessionCampaignChildrenResult(children, childRequest)).toEqual(children);
    expect(
      parseSessionCampaignChildrenServerResult(
        {
          data: children,
          ok: true,
          requestFingerprint: children.requestFingerprint,
          revision: children.revision,
        },
        childRequest,
      ).ok,
    ).toBe(true);
    expect(() => {
      const { root: _root, ...withoutRoot } = children;
      return parseSessionCampaignChildrenResult(withoutRoot, childRequest);
    }).toThrow(SessionQueryValidationError);
    expect(() =>
      parseSessionCampaignChildrenResult(
        {
          ...children,
          root: enrichSessionPresentationRow(
            sourcedRow('other-root', {
              source: {
                harnessKey: 'codex',
                machineId: 'other-machine',
                machineLabel: 'Other',
                sourceSessionId: 'other-root',
              },
            }),
          ),
        },
        childRequest,
      ),
    ).toThrow(SessionQueryValidationError);

    const neighborRequest = parseSessionNeighborRequest({ query: pageRequest, rowId: page.items[0]?.row.rowId });
    const neighbors = projectSessionNeighbors(rows, neighborRequest);
    expect(parseSessionNeighborResult(neighbors, neighborRequest)).toEqual(neighbors);
    expect(
      parseSessionNeighborServerResult(
        {
          error: { message: 'expired', revision: neighbors.revision, tag: 'RevisionExpired' },
          ok: false,
          requestFingerprint: neighbors.requestFingerprint,
          revision: neighbors.revision,
        },
        neighborRequest,
      ),
    ).toEqual({
      error: { message: 'expired', revision: neighbors.revision, tag: 'RevisionExpired' },
      ok: false,
      requestFingerprint: neighbors.requestFingerprint,
      revision: neighbors.revision,
    });

    const lookupRequest = parseSessionLookupRequest({ revision: pageRequest.revision, rowId: neighborRequest.rowId });
    const lookup = projectSessionLookup(rows, lookupRequest);
    expect(lookup.found).toBe(true);
    expect(lookup.row?.rowId).toBe(neighborRequest.rowId);
    expect(parseSessionLookupResult(lookup, lookupRequest)).toEqual(lookup);
    expect(
      parseSessionLookupServerResult(
        { data: lookup, ok: true, requestFingerprint: lookup.requestFingerprint, revision: lookup.revision },
        lookupRequest,
      ),
    ).toEqual({
      data: lookup,
      ok: true,
      requestFingerprint: lookup.requestFingerprint,
      revision: lookup.revision,
    });
    const missing = projectSessionLookup(rows, { ...lookupRequest, rowId: 'absent-row' });
    expect(missing).toMatchObject({ found: false, row: null });
    expect(() => parseSessionLookupResult({ ...lookup, found: false }, lookupRequest)).toThrow(
      SessionQueryValidationError,
    );
    expect(() => parseSessionLookupResult({ ...lookup, row: null }, lookupRequest)).toThrow(
      SessionQueryValidationError,
    );
    expect(() =>
      parseSessionLookupResult({ ...lookup, row: { ...lookup.row, rowId: 'other-row' } }, lookupRequest),
    ).toThrow(SessionQueryValidationError);
  });

  test('rejects lookup results and expiry envelopes for another exact revision or session', () => {
    const rows = [sourcedRow('alpha'), sourcedRow('beta')];
    const request = { revision: 'revision-1', rowId: sessionRowIdentity(rows[0]!) };
    const result = projectSessionLookup(rows, request);
    const envelope = {
      data: result,
      ok: true,
      requestFingerprint: result.requestFingerprint,
      revision: request.revision,
    };
    for (const otherRequest of [
      { ...request, revision: 'revision-2' },
      { ...request, rowId: sessionRowIdentity(rows[1]!) },
    ]) {
      expect(() => parseSessionLookupResult(result, otherRequest)).toThrow(SessionQueryValidationError);
      expect(() => parseSessionLookupServerResult(envelope, otherRequest)).toThrow(SessionQueryValidationError);
    }
    expect(() =>
      parseSessionLookupServerResult({ ...envelope, data: { ...result, revision: 'revision-2' } }, request),
    ).toThrow(SessionQueryValidationError);
    const expired = {
      error: { message: 'expired', revision: request.revision, tag: 'RevisionExpired' as const },
      ok: false as const,
      requestFingerprint: result.requestFingerprint,
      revision: request.revision,
    };
    expect(parseSessionLookupServerResult(expired, request)).toEqual(expired);
    expect(() => parseSessionLookupServerResult(expired, { ...request, revision: 'revision-2' })).toThrow(
      SessionQueryValidationError,
    );
  });

  describe('a lookup that falls back to the source identity of a session', () => {
    const source = { harness: 'Codex', machineId: 'machine-a', sourceSessionId: 'alpha' };
    // The same source session after a newer revision retitled it: its row identity moved.
    const retitled = sourcedRow('alpha', { name: 'Alpha, retitled', sessionLabel: 'Alpha, retitled' });
    const staleRowId = sessionRowIdentity(sourcedRow('alpha'));

    test('answers the row identity first, and the source identity only when the row identity is absent', () => {
      const rows = [retitled, sourcedRow('beta')];
      const exact = projectSessionLookup(rows, { revision: 'revision-2', rowId: sessionRowIdentity(rows[1]!), source });
      expect(exact.row?.rowId).toBe(sessionRowIdentity(rows[1]!));

      const fallback = projectSessionLookup(rows, { revision: 'revision-2', rowId: staleRowId, source });
      expect(fallback).toMatchObject({ found: true, revision: 'revision-2' });
      expect(fallback.row?.rowId).toBe(sessionRowIdentity(retitled));
      expect(fallback.row?.rowId).not.toBe(staleRowId);

      expect(projectSessionLookup(rows, { revision: 'revision-2', rowId: staleRowId })).toMatchObject({
        found: false,
        row: null,
      });
    });

    test('never guesses: two rows of the same source session, or another machine or harness, answer missing', () => {
      const twice = [retitled, sourcedRow('alpha', { model: 'openai/gpt-5.5' })];
      expect(projectSessionLookup(twice, { revision: 'revision-2', rowId: staleRowId, source })).toMatchObject({
        found: false,
        row: null,
      });
      for (const other of [
        { ...source, machineId: 'machine-b' },
        { ...source, harness: 'Claude Code' },
        { ...source, sourceSessionId: 'gamma' },
      ]) {
        expect(
          projectSessionLookup([retitled], { revision: 'revision-2', rowId: staleRowId, source: other }).found,
        ).toBe(false);
      }
    });

    test('never answers with a row that aggregates a campaign', () => {
      const aggregate = { ...retitled, campaignKey: 'machine-a:codex:alpha', campaignTotalCount: 3 };
      expect(projectSessionLookup([aggregate], { revision: 'revision-2', rowId: staleRowId, source }).found).toBe(
        false,
      );
    });

    test('accepts the source identity as an exact record and keeps it in the fingerprint', () => {
      const request = { revision: 'revision-2', rowId: staleRowId, source };
      expect(parseSessionLookupRequest(request)).toEqual(request);
      expect(() => parseSessionLookupRequest({ ...request, source: { ...source, extra: 'x' } })).toThrow(
        SessionQueryValidationError,
      );
      expect(() =>
        parseSessionLookupRequest({ ...request, source: { harness: 'Codex', machineId: 'machine-a' } }),
      ).toThrow(SessionQueryValidationError);
      expect(() => parseSessionLookupRequest({ ...request, source: { ...source, sourceSessionId: '' } })).toThrow(
        SessionQueryValidationError,
      );
      expect(() =>
        parseSessionLookupRequest({ ...request, source: { ...source, sourceSessionId: 'x'.repeat(4097) } }),
      ).toThrow(SessionQueryValidationError);
      const withSource = projectSessionLookup([retitled], request).requestFingerprint;
      const withoutSource = projectSessionLookup([retitled], {
        revision: 'revision-2',
        rowId: staleRowId,
      }).requestFingerprint;
      expect(withSource).not.toBe(withoutSource);
      expect(
        projectSessionLookup([retitled], { ...request, source: { ...source, sourceSessionId: 'beta' } })
          .requestFingerprint,
      ).not.toBe(withSource);
    });

    test('asks a source identity byte for byte, surrounding whitespace included', () => {
      // A stored source identity may carry surrounding spaces; the lookup asks it unchanged.
      const spacedSource = { harness: 'Codex', machineId: 'machine-a', sourceSessionId: 'alpha ' };
      const spaced = sourcedRow('alpha ', { name: 'Alpha, retitled', sessionLabel: 'Alpha, retitled' });
      expect(sessionLookupSourceFor(spaced)).toEqual(spacedSource);
      const request = { revision: 'revision-2', rowId: staleRowId, source: spacedSource };
      expect(parseSessionLookupRequest(request)).toEqual(request);
      const padded = { harness: ' Codex', machineId: ' ', sourceSessionId: '\talpha' };
      expect(parseSessionLookupRequest({ ...request, source: padded })).toEqual({ ...request, source: padded });
      const found = projectSessionLookup([spaced, retitled], request);
      expect(found.row?.rowId).toBe(sessionRowIdentity(spaced));
      expect(parseSessionLookupResult(found, request)).toEqual(found);
      // The trimmed identity names another session.
      const trimmed = { ...request, source: { ...spacedSource, sourceSessionId: 'alpha' } };
      expect(projectSessionLookup([spaced], trimmed).found).toBe(false);
    });

    test('validates a fallback row by its source identity and still rejects any other row', () => {
      const request = { revision: 'revision-2', rowId: staleRowId, source };
      const fallback = projectSessionLookup([retitled], request);
      expect(parseSessionLookupResult(fallback, request)).toEqual(fallback);
      expect(
        parseSessionLookupServerResult(
          { data: fallback, ok: true, requestFingerprint: fallback.requestFingerprint, revision: 'revision-2' },
          request,
        ),
      ).toMatchObject({ data: fallback, ok: true });
      const other = enrichSessionPresentationRow(sourcedRow('beta'));
      expect(() => parseSessionLookupResult({ ...fallback, row: other }, request)).toThrow(SessionQueryValidationError);
      const withoutSource = { revision: 'revision-2', rowId: staleRowId };
      expect(() =>
        parseSessionLookupResult(
          { ...fallback, requestFingerprint: projectSessionLookup([], withoutSource).requestFingerprint },
          withoutSource,
        ),
      ).toThrow(SessionQueryValidationError);
    });
  });

  test('rejects malformed Session rows, counts, cursors, identities, and error envelopes', () => {
    const request = defaultRequest();
    const page = projectSessionPage([sourcedRow('alpha')], request);
    const invalidResults = [
      { ...page, extra: true },
      { ...page, itemCount: -1 },
      { ...page, nextCursor: 'not-a-query-cursor' },
      { ...page, requestFingerprint: 'session-query-v1:wrong' },
      {
        ...page,
        items: [{ ...page.items[0], row: { ...page.items[0]?.row, tokenTotal: 'invalid' } }],
      },
      {
        ...page,
        items: [
          {
            ...page.items[0],
            row: {
              ...page.items[0]?.row,
              priceMeasurement: { knownCost: 2, state: 'measured', unpricedFreshTokens: 0 },
            },
          },
        ],
      },
    ];
    for (const result of invalidResults) {
      expect(() => parseSessionPageResult(result, request)).toThrow(SessionQueryValidationError);
    }
    const segmentedRoot = sourcedRow('segmented-root');
    const segmentedChild = sourcedRow('segmented-child', {
      modelSegments: [
        {
          costApprox: 1,
          costKnown: true,
          model: 'openai/gpt-5.4-high',
          tokCr: 3,
          tokCw: 2,
          tokIn: 10,
          tokOut: 5,
        },
      ],
      source: {
        harnessKey: 'codex',
        machineId: 'machine-a',
        machineLabel: 'Machine A',
        parentSourceSessionId: 'segmented-root',
        rootSourceSessionId: 'segmented-root',
        sourceSessionId: 'segmented-child',
      },
    });
    const segmentedRequest = parseSessionCampaignChildrenRequest({
      campaignKey: 'machine-a:codex:segmented-root',
      query: request,
    });
    const segmentedChildren = projectSessionCampaignChildren([segmentedRoot, segmentedChild], segmentedRequest);
    const segmentedItem = segmentedChildren.items[0];
    if (!segmentedItem?.modelSegments?.[0]) {
      throw new Error('Expected a segmented campaign child fixture');
    }
    const segment = segmentedItem.modelSegments[0];
    expect(() =>
      parseSessionCampaignChildrenResult(
        {
          ...segmentedChildren,
          items: [
            {
              ...segmentedItem,
              modelSegments: [{ ...segment, tokIn: segment.tokIn + 1 }],
            },
          ],
        },
        segmentedRequest,
      ),
    ).toThrow(SessionQueryValidationError);
    expect(() =>
      parseSessionPageServerResult(
        {
          error: { message: 'failed', revision: request.revision, tag: 'QueryFailed' },
          ok: false,
          requestFingerprint: 'session-query-v1:wrong',
          revision: request.revision,
        },
        request,
      ),
    ).toThrow(SessionQueryValidationError);
  });

  test('requires complete chronology contracts on campaign summaries and rejects inconsistent bounds', () => {
    const request = defaultRequest();
    const page = projectSessionPage([sourcedRow('root')], request);
    const item = page.items[0]!;
    const valid = item.chronology;
    expect(parseSessionPageResult(page, request)).toEqual(page);
    const invalidChronologies = [
      undefined,
      { ...valid, extra: true },
      { ...valid, sessionCount: 0 },
      { ...valid, sessionCount: 2 },
      { ...valid, timedSessionCount: 2 },
      { ...valid, observedFrom: null },
      { ...valid, observedFrom: 'invalid' },
      { ...valid, startedAt: '2026-06-10T10:00:00.000Z' },
      { ...valid, observedFrom: valid.observedTo, observedTo: valid.observedFrom },
      { ...valid, endedAt: null },
      { ...valid, observedFrom: '2026-06-10T10:00:00.000Z' },
      { ...valid, startedAt: null, endedAt: null, timedSessionCount: 0 },
      { ...valid, startedAt: null, observedTo: '2026-06-10T13:00:00.000Z', timedSessionCount: 0 },
      { ...valid, endedAt: null, observedFrom: '2026-06-10T10:00:00.000Z', timedSessionCount: 0 },
    ];
    for (const chronology of invalidChronologies) {
      expect(() => parseSessionPageResult({ ...page, items: [{ ...item, chronology }] }, request)).toThrow(
        SessionQueryValidationError,
      );
    }
  });

  test('accepts partial chronology whose one-sided anchors extend beyond valid paired intervals', () => {
    const request = defaultRequest();
    const instant = (hour: number): string => new Date(Date.UTC(2026, 5, 10, hour)).toISOString();
    const timingCases = [
      [
        { date: instant(11), endDate: instant(12) },
        { date: null, endDate: instant(10) },
        { date: instant(13), endDate: null },
      ],
      [
        { date: instant(10), endDate: null },
        { date: instant(13), endDate: null },
      ],
      [
        { date: null, endDate: instant(10) },
        { date: null, endDate: instant(13) },
      ],
      [{ date: null, endDate: null }],
    ];
    for (const timings of timingCases) {
      const members = timings.map((timing, index) =>
        sourcedRow(`timing-${index}`, {
          ...timing,
          source: {
            harnessKey: 'codex',
            machineId: 'machine-a',
            machineLabel: 'Machine A',
            rootSourceSessionId: 'timing-0',
            sourceSessionId: `timing-${index}`,
          },
        }),
      );
      const page = projectSessionPage(members, request);
      expect(page.items).toHaveLength(1);
      expect(page.items[0]?.chronology.sessionCount).toBe(timings.length);
      expect(parseSessionPageResult(page, request)).toEqual(page);
    }
  });

  test('keeps a maximum Session page within frozen row and byte budgets', () => {
    const request = defaultRequest({ pageSize: MAX_SESSION_QUERY_PAGE_SIZE });
    const result = projectSessionPage(
      Array.from({ length: MAX_SESSION_QUERY_PAGE_SIZE + 1 }, (_, index) => sourcedRow(`budget-${index}`)),
      request,
    );
    const envelope = {
      data: result,
      ok: true,
      requestFingerprint: result.requestFingerprint,
      revision: result.revision,
    } as const;

    expect(result.items).toHaveLength(MAX_SESSION_QUERY_PAGE_SIZE);
    expect(new TextEncoder().encode(JSON.stringify(envelope)).byteLength).toBeLessThanOrEqual(
      MAX_SESSION_QUERY_RESULT_BYTES,
    );
    expect(parseSessionPageServerResult(envelope, request)).toEqual(envelope);
  });

  test('rejects an otherwise valid Session result above the frozen byte budget', () => {
    const request = defaultRequest({ pageSize: 1 });
    const result = projectSessionPage([sourcedRow('oversized')], request);
    const item = result.items[0];
    if (item?.kind !== 'campaign') {
      throw new Error('Expected a campaign fixture');
    }
    const oversizedResult = {
      ...result,
      items: [{ ...item, row: { ...item.row, name: 'x'.repeat(MAX_SESSION_QUERY_RESULT_BYTES) } }],
    };

    expect(() => parseSessionPageResult(oversizedResult, request)).toThrow('byte limit');
  });
});

describe('the advanced Overview fast path', () => {
  const { checkedRow, checkedSource, fullDecodeRow, uncheckedRow, uncheckedSource } = OVERVIEW_FAST_PATH_KEYS;
  // With model segments when `segmented`: their totals pin the token counts and the cost state of the row.
  const sound = (segmented = false): Record<string, unknown> => ({
    ...enrichSessionPresentationRow(
      sourcedRow('fast-path', {
        ambiguous: false,
        costQuota: 0.5,
        ...(segmented
          ? {
              modelSegments: [
                { costApprox: 1, costKnown: true, model: baseRow.model, tokCr: 3, tokCw: 2, tokIn: 10, tokOut: 5 },
              ],
            }
          : {}),
        origin: 'human',
        partial: false,
        rtkCommandCount: 1,
        rtkInputTokens: 4,
        rtkOutputTokens: 2,
        rtkSavedTokens: 2,
        usageUnavailable: false,
      }),
    ),
  });
  const decodes = (value: Record<string, unknown>): boolean => {
    try {
      parseSessionPresentationRow(value, 'row');
      return true;
    } catch (error) {
      if (!(error instanceof SessionQueryValidationError)) {
        throw error;
      }
      return false;
    }
  };
  const derivedTotalsAgree = (value: Record<string, unknown>): boolean => {
    try {
      return hasValidSerializedUsageDerivedFields(value);
    } catch {
      return false;
    }
  };
  // Wrong kinds, and values the derived-totals check reads as the sound value (`Number`, `String`).
  const candidatesFor = (value: unknown): readonly unknown[] => [
    42,
    -1,
    1.5,
    'text',
    '',
    null,
    true,
    false,
    {},
    [],
    undefined,
    { toString: 1 },
    String(value),
    [value],
    { toString: () => String(value), valueOf: () => value },
    // A list of records with every number written as text.
    ...(Array.isArray(value)
      ? [
          value.map((entry: unknown) =>
            isRecord(entry)
              ? Object.fromEntries(
                  Object.entries(entry).map(([key, inner]) => [key, typeof inner === 'number' ? String(inner) : inner]),
                )
              : entry,
          ),
        ]
      : []),
  ];

  test('classifies every key of the presentation-row schema and of its source exactly once', () => {
    const rowKeys: readonly string[] = [...checkedRow, ...uncheckedRow, ...fullDecodeRow];
    const sourceKeys: readonly string[] = [...checkedSource, ...uncheckedSource];
    expect([...rowKeys].sort()).toEqual([...SESSION_PRESENTATION_ROW_KEYS].sort());
    expect([...sourceKeys].sort()).toEqual([...SERIALIZED_SOURCE_KEYS].sort());
  });

  test('accepts a sound row', () => {
    expect(decodes(sound())).toBe(true);
    expect(isOverviewPresentationRow(sound())).toBe(true);
  });

  // A candidate the full decode refuses while the derived totals still agree can only be refused by the key's own
  // rule, so the fast path must refuse it. A key with no such candidate is pinned by the derived-totals check.
  // One token count at `Number.MAX_SAFE_INTEGER`, its totals recomputed in floating point: the derived totals still
  // agree, and only the rules of the totals past 2^53 refuse the row.
  const unsafeCountRows = (base: Record<string, unknown>): readonly Record<string, unknown>[] =>
    (['tokCr', 'tokCw', 'tokIn', 'tokOut'] as const).map((count) => {
      const unsafe = { ...base, [count]: Number.MAX_SAFE_INTEGER };
      const fresh = Number(unsafe.tokIn) + Number(unsafe.tokOut) + Number(unsafe.tokCw);
      // In the order the derived-totals check adds them.
      const total = Number(unsafe.tokIn) + Number(unsafe.tokOut) + Number(unsafe.tokCr) + Number(unsafe.tokCw);
      return { ...unsafe, freshTokens: fresh, tokenTotal: total };
    });
  const usageRules: Readonly<Record<string, (value: unknown) => boolean>> = SERIALIZED_USAGE_FIELD_RULES;
  /** The checked keys whose shared rule refuses the row's value. */
  const refusingRules = (candidate: Record<string, unknown>): readonly string[] =>
    checkedRow.filter((key) => usageRules[key] !== undefined && !usageRules[key](candidate[key]));

  test('applies the rule of every checked key, unless the derived-totals check pins the key', () => {
    const unapplied: string[] = [];
    const pinned: string[] = [];
    for (const key of checkedRow) {
      let isolated = false;
      for (const base of [sound(), sound(true)]) {
        const corruptedRows = [
          ...candidatesFor(base[key]).map((candidate) => ({ ...base, [key]: candidate })),
          // A row past 2^53 is a candidate of the one checked key whose rule alone refuses it.
          ...unsafeCountRows(base).filter((unsafe) => refusingRules(unsafe).join() === key),
        ];
        for (const corrupted of corruptedRows) {
          if (decodes(corrupted) || !derivedTotalsAgree(corrupted)) {
            continue;
          }
          isolated = true;
          if (isOverviewPresentationRow(corrupted)) {
            unapplied.push(`${key}: ${String(JSON.stringify(corrupted[key]))}`);
          }
        }
      }
      if (!isolated) {
        pinned.push(key);
      }
    }
    expect(unapplied).toEqual([]);
    expect(pinned).toEqual(['freshTokens', 'model', 'models']);
  });

  test('refuses a token count whose totals pass 2^53 although the derived totals agree', () => {
    const accepted = unsafeCountRows(sound()).flatMap((unsafe) => {
      expect(derivedTotalsAgree(unsafe)).toBe(true);
      expect(decodes(unsafe)).toBe(false);
      return isOverviewPresentationRow(unsafe) ? [refusingRules(unsafe).join()] : [];
    });
    expect(accepted).toEqual([]);
  });

  test('names in its key constant exactly the usage keys and the presentation schema fields', () => {
    expect([...SESSION_PRESENTATION_ROW_KEYS].sort()).toEqual(
      [...new Set([...SERIALIZED_USAGE_ROW_KEYS, ...SESSION_PRESENTATION_FIELD_KEYS])].sort(),
    );
  });

  test('applies the rule of every checked source key', () => {
    const unapplied: string[] = [];
    for (const key of checkedSource) {
      const base = sound();
      const source = base.source as Record<string, unknown>;
      const refused = candidatesFor(source[key]).filter(
        (candidate) => !decodes({ ...base, source: { ...source, [key]: candidate } }),
      );
      expect(refused.length).toBeGreaterThan(0);
      for (const candidate of refused) {
        if (isOverviewPresentationRow({ ...base, source: { ...source, [key]: candidate } })) {
          unapplied.push(`source.${key}: ${String(JSON.stringify(candidate))}`);
        }
      }
    }
    expect(unapplied).toEqual([]);
  });

  test('leaves a row with a key outside its lists to the full decode, even with a valid value', () => {
    const base = sound();
    const accepted = [...fullDecodeRow, 'unexpected'].filter((key) =>
      isOverviewPresentationRow({ ...base, [key]: key === 'campaignKey' ? 'campaign:fast-path' : 1 }),
    );
    expect(accepted).toEqual([]);
    expect(isOverviewPresentationRow({ ...base, source: { ...(base.source as object), unexpected: 'x' } })).toBe(false);
  });

  test('runs the derived-totals check on every row it accepts', () => {
    expect(isOverviewPresentationRow({ ...sound(), freshTokens: 999 })).toBe(false);
    expect(isOverviewPresentationRow({ ...sound(), sessionLabel: 'INJECTED' })).toBe(false);
  });

  test('never throws: a value it cannot read is left to the full decode', () => {
    const base = sound();
    const hostile = { toString: 1 };
    for (const key of ['name', 'tokIn', 'linesAdded', 'costApprox']) {
      expect(isOverviewPresentationRow({ ...base, [key]: hostile })).toBe(false);
    }
    const throwing = Object.defineProperty(sound(), 'tokIn', {
      enumerable: true,
      get: () => {
        throw new Error('unreadable');
      },
    });
    expect(isOverviewPresentationRow(throwing)).toBe(false);
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    expect(isOverviewPresentationRow(revoked.proxy)).toBe(false);
  });
});
