import { describe, expect, test } from 'bun:test';
import * as Schema from 'effect/Schema';
import {
  parseFocusedBreakdownRequest,
  parseFocusedOverviewRequest,
  parseFocusedRevisionRequest,
  prepareFocusedBreakdown,
  prepareFocusedOverview,
} from './focused-report-query';
import {
  parseSessionCampaignChildrenRequest,
  parseSessionLookupRequest,
  parseSessionNeighborRequest,
  parseSessionPageServerResult,
  parseSessionQueryRequest,
  prepareSessionCampaignChildren,
  prepareSessionNeighbor,
  prepareSessionQuery,
  projectSessionPage,
  type SessionQueryRequest,
  SessionQueryRequestSchema,
  SessionQueryValidationError,
  sessionQueryFingerprint,
} from './session-query';

const page: SessionQueryRequest = {
  cursor: null,
  filters: { fields: {}, harness: [], machine: [], origin: [], query: '' },
  pageSize: 2,
  range: { from: null, to: null },
  revision: 'revision-1',
  sort: [{ desc: true, id: 'date' }],
};
type Filters = SessionQueryRequest['filters'];
const scope = (filters: Filters) => ({ filters, range: page.range, revision: page.revision });
const parsers = {
  sessions: (filters: Filters) => parseSessionQueryRequest({ ...page, filters }).filters,
  children: (filters: Filters) =>
    parseSessionCampaignChildrenRequest({ campaignKey: 'campaign', query: { ...page, filters } }).query.filters,
  neighbors: (filters: Filters) =>
    parseSessionNeighborRequest({ rowId: 'row', query: { ...page, filters } }).query.filters,
  overview: (filters: Filters) =>
    parseFocusedOverviewRequest({
      query: scope(filters),
      includeAdvanced: false,
      timeline: { dimension: 'model', granularity: 'day' },
    }).query.filters,
  breakdown: (filters: Filters) => parseFocusedBreakdownRequest({ query: scope(filters) }).query.filters,
};

for (const [kind, parse] of Object.entries(parsers)) {
  describe(kind, () => {
    test('normalizes only the validated value even for an unstable caller', () => {
      let reads = 0;
      const allowed = kind === 'overview' || kind === 'breakdown' ? 2 : 1;
      const filters = parse({
        ...page.filters,
        get query() {
          reads++;
          return reads <= allowed ? 'HELLO' : 'x'.repeat(513);
        },
      });
      expect(filters.query).toBe('hello');
    });

    test('bounds raw UTF-16 before trimming and retains all normalized text', () => {
      for (const query of [
        'x'.repeat(512),
        'İ'.repeat(512),
        `${'İ'.repeat(255)}ab`,
        `${'İ'.repeat(256)}a`,
        '🎒'.repeat(256),
        'e\u0301'.repeat(256),
        '  TeSt  ',
        '',
        ' '.repeat(512),
      ]) {
        expect(parse({ ...page.filters, query }).query).toBe(query.trim().toLowerCase());
      }
      for (const query of [
        'x'.repeat(513),
        'İ'.repeat(513),
        `${'İ'.repeat(512)} `,
        `${'x'.repeat(512)} `,
        ' '.repeat(513),
        'i\u0307'.repeat(257),
        `${'🎒'.repeat(256)}x`,
      ]) {
        expect(() => parse({ ...page.filters, query })).toThrow(SessionQueryValidationError);
      }
    });
  });
}

test('support retains the revision that passed validation', () => {
  let reads = 0;
  const request = parseFocusedRevisionRequest({
    get revision() {
      return ++reads === 1 ? page.revision : ' ';
    },
  });
  expect(request.revision).toBe(page.revision);
});

test('a session lookup retains the row and source identity that passed validation', () => {
  let rowReads = 0;
  let sourceReads = 0;
  const request = parseSessionLookupRequest({
    revision: page.revision,
    get rowId() {
      return ++rowReads === 1 ? 'row' : ' ';
    },
    source: {
      harness: 'Codex',
      machineId: 'machine-a',
      get sourceSessionId() {
        return ++sourceReads === 1 ? 'source' : '';
      },
    },
  });
  expect(request.rowId).toBe('row');
  expect(request.source?.sourceSessionId).toBe('source');
});

test('prepared searches keep a fixed revision and filter snapshot without freezing caller data', () => {
  const filters = { ...page.filters, harness: ['Codex'], fields: { model: ['a', 'b'] }, query: 'İ'.repeat(300) };
  const input = { ...page, filters, sort: [{ desc: true, id: 'date' as const }] };
  const query = scope(filters);
  const timeline = { dimension: 'model', granularity: 'day' };
  const partition = ['model'];
  const session = prepareSessionQuery(input);
  const children = prepareSessionCampaignChildren({ campaignKey: 'one', query: input });
  const neighbor = prepareSessionNeighbor({ query: input, rowId: 'two' });
  const overview = prepareFocusedOverview({ query, timeline, includeAdvanced: false });
  const breakdown = prepareFocusedBreakdown({ query, partition });
  const data = projectSessionPage([], input);
  Reflect.set(session.request, 'revision', 'revision-b');
  expect(() => session.validateResult({ ...data, revision: 'revision-b' })).toThrow(SessionQueryValidationError);
  expect(session.validateResult(data)).toEqual(data);
  for (const prepared of [session, children, neighbor, overview, breakdown]) {
    expect(Reflect.set(prepared, 'fingerprint', 'wrong')).toBe(false);
    for (const value of [prepared.request, prepared.transport]) {
      const subject = 'query' in value ? value.query : value;
      expect(Reflect.set(subject, 'revision', 'revision-b')).toBe(false);
      expect(Reflect.set(subject.filters.harness, 0, 'later')).toBe(false);
      expect(Reflect.set(subject.range, 'from', 'later')).toBe(false);
      if (Array.isArray(subject.filters.fields.model)) {
        expect(Reflect.set(subject.filters.fields.model, 0, 'later')).toBe(false);
      }
    }
  }
  expect(Reflect.set(session.request.sort[0]!, 'desc', false)).toBe(false);
  expect(Reflect.set(overview.transport.timeline, 'dimension', 'project')).toBe(false);
  expect(Reflect.set(breakdown.request.partition!, 0, 'project')).toBe(false);
  filters.harness.push('later');
  filters.fields.model.push('later');
  input.sort[0]!.desc = false;
  timeline.dimension = 'project';
  partition.push('project');
  expect(session.transport.filters.harness).toEqual(['Codex']);
  expect(overview.request.timeline.dimension).toBe('model');
  expect(breakdown.transport.partition).toEqual(['model']);
});

test('ordinary normalized requests still encode to the original wire shape', () => {
  expect(Schema.encodeUnknownSync(SessionQueryRequestSchema)(page)).toEqual(page);
});

test('binds the full normalized spelling to the response and keeps list order irrelevant', () => {
  const text = 'İ'.repeat(300);
  const input = { ...page, filters: { ...page.filters, query: text, harness: ['b', 'a', 'a'] } };
  const prepared = prepareSessionQuery(input);
  const equivalent = { ...input, filters: { ...input.filters, query: ` ${text} `, harness: ['a', 'b'] } };
  expect(prepared.transport.filters.query).toBe(text);
  expect(prepared.request.filters.query).toBe(text.toLowerCase());
  expect(prepared.fingerprint).toBe(sessionQueryFingerprint(equivalent));
  expect(prepared.fingerprint).not.toBe(
    sessionQueryFingerprint({ ...input, filters: { ...input.filters, query: text.slice(1) } }),
  );
  const data = projectSessionPage([], input);
  const answer = { ok: true as const, data, revision: page.revision, requestFingerprint: prepared.fingerprint };
  expect(parseSessionPageServerResult(answer, equivalent)).toEqual(answer);
  for (const wrong of [
    { ...answer, revision: 'another' },
    { ...answer, requestFingerprint: 'wrong' },
    { ...answer, data: { ...data, revision: 'another' } },
    { ...answer, data: { ...data, requestFingerprint: 'wrong' } },
    { ...answer, data: { ...data, items: [{}, {}, {}] } },
    { ...answer, data: { ...data, items: 'malformed' } },
  ]) {
    expect(() => parseSessionPageServerResult(wrong, input)).toThrow(SessionQueryValidationError);
  }
  expect(() => sessionQueryFingerprint(prepared.request)).toThrow(SessionQueryValidationError);
});

test('retains the validated grouping even when the caller edits the partition', () => {
  const partition = ['project'];
  const query = scope(page.filters);
  const parsed = parseFocusedBreakdownRequest({ query, partition });
  partition.push('provider');
  expect(parsed.partition).toEqual(['project']);
  expect(parseFocusedBreakdownRequest({ query, partition: [] })).toHaveProperty('partition', []);
  expect(parseFocusedBreakdownRequest({ query })).not.toHaveProperty('partition');
});
