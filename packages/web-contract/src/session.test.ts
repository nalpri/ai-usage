import { describe, expect, test } from 'bun:test';
import { serializeUsageRow } from '@ai-usage/report-core/report-data';
import { parseSessionQueryRequest, projectSessionPage } from '@ai-usage/report-core/session-query';
import {
  sessionCampaignChildrenOutputSchema,
  sessionCampaignChildrenRequestSchema,
  sessionContract,
  sessionDetailRequestSchema,
  sessionDetailResponseSchema,
  sessionLookupOutputSchema,
  sessionLookupRequestSchema,
  sessionNeighborOutputSchema,
  sessionNeighborRequestSchema,
  sessionPageOutputSchema,
  sessionQueryRequestSchema,
  sessionVcsResolveRequestSchema,
  sessionVcsResolveResponseSchema,
} from './session';
import { standardValidate } from './test-fixtures/standard-schema';

const queryRequest = {
  cursor: null,
  filters: {
    fields: {},
    harness: ['codex', 'claude', 'codex'],
    machine: [],
    query: '  SEARCH  ',
  },
  pageSize: 25,
  range: { from: null, to: null },
  revision: 'revision-1',
  sort: [{ desc: true, id: 'date' }],
} as const;

describe('Session contract', () => {
  test('procedure inputs preserve the bounded spelling even for a changing getter', () => {
    const text = 'İ'.repeat(300);
    const input = () => {
      let read = false;
      return {
        ...queryRequest,
        filters: {
          ...queryRequest.filters,
          get query() {
            if (read) {
              return 'x'.repeat(513);
            }
            read = true;
            return text;
          },
        },
      };
    };
    expect(standardValidate(sessionContract.page['~orpc'].inputSchema!, input())).toMatchObject({
      ok: true,
      value: { filters: { query: text } },
    });
    expect(
      standardValidate(sessionContract.campaignChildren['~orpc'].inputSchema!, { campaignKey: 'one', query: input() }),
    ).toMatchObject({ ok: true, value: { query: { filters: { query: text } } } });
    expect(
      standardValidate(sessionContract.neighbors['~orpc'].inputSchema!, { rowId: 'one', query: input() }),
    ).toMatchObject({ ok: true, value: { query: { filters: { query: text } } } });
  });

  test('defines its POST query procedures with their exact closed public error families', () => {
    expect(Object.keys(sessionContract).sort()).toEqual([
      'campaignChildren',
      'detail',
      'launches',
      'lookup',
      'neighbors',
      'page',
      'vcs',
    ]);
    expect(sessionContract.page['~orpc'].route).toEqual({ method: 'POST', path: '/session/page' });
    expect(sessionContract.campaignChildren['~orpc'].route).toEqual({
      method: 'POST',
      path: '/session/campaign-children',
    });
    expect(sessionContract.neighbors['~orpc'].route).toEqual({ method: 'POST', path: '/session/neighbors' });
    expect(sessionContract.detail['~orpc'].route).toEqual({ method: 'POST', path: '/session/detail' });
    expect(sessionContract.launches['~orpc'].route).toEqual({ method: 'POST', path: '/session/launches' });
    expect(sessionContract.vcs['~orpc'].route).toEqual({ method: 'POST', path: '/session/vcs' });

    const exactErrors = ['ForbiddenDemo', 'IncompatibleStore', 'InvalidInput', 'RevisionExpired'];
    const localErrors = ['Forbidden', 'ForbiddenDemo', 'InvalidInput', 'Unavailable'];
    expect(Object.keys(sessionContract.page['~orpc'].errorMap).sort()).toEqual(exactErrors);
    expect(Object.keys(sessionContract.campaignChildren['~orpc'].errorMap).sort()).toEqual(exactErrors);
    expect(Object.keys(sessionContract.neighbors['~orpc'].errorMap).sort()).toEqual(exactErrors);
    expect(Object.keys(sessionContract.detail['~orpc'].errorMap).sort()).toEqual(localErrors);
    expect(Object.keys(sessionContract.launches['~orpc'].errorMap).sort()).toEqual(localErrors);
    expect(Object.keys(sessionContract.vcs['~orpc'].errorMap).sort()).toEqual(localErrors);
  });

  test('preserves canonical page input parsing and rejects unknown or invalid fields', () => {
    const parsed = standardValidate(sessionQueryRequestSchema, queryRequest);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.filters.harness).toEqual(['claude', 'codex']);
      expect(parsed.value.filters.origin).toEqual([]);
      expect(parsed.value.filters.query).toBe('search');
    }

    expect(
      standardValidate(sessionQueryRequestSchema, { ...queryRequest, privatePath: '/private/store.sqlite' }).ok,
    ).toBe(false);
    expect(standardValidate(sessionQueryRequestSchema, { ...queryRequest, pageSize: 0 }).ok).toBe(false);
    expect(
      standardValidate(sessionQueryRequestSchema, {
        ...queryRequest,
        revision: ' revision-1 ',
      }).ok,
    ).toBe(false);
  });

  test('validates campaign, neighbor, detail, and VCS request identities exactly', () => {
    expect(
      standardValidate(sessionCampaignChildrenRequestSchema, {
        campaignKey: 'campaign-1',
        query: queryRequest,
      }).ok,
    ).toBe(true);
    expect(
      standardValidate(sessionCampaignChildrenRequestSchema, {
        campaignKey: 'campaign-1',
        extra: true,
        query: queryRequest,
      }).ok,
    ).toBe(false);
    expect(standardValidate(sessionNeighborRequestSchema, { query: queryRequest, rowId: 'row-1' }).ok).toBe(true);
    expect(standardValidate(sessionLookupRequestSchema, { revision: 'revision-1', rowId: 'row-1' }).ok).toBe(true);
    expect(standardValidate(sessionLookupRequestSchema, { revision: 'revision-1', rowId: 'row-1', extra: 1 }).ok).toBe(
      false,
    );
    // A source identity is asked as stored: surrounding whitespace passes untrimmed, byte for byte.
    const lookupSource = { harness: 'Codex ', machineId: ' machine-1', sourceSessionId: 'session-1 ' };
    const withSource = (source: unknown) =>
      standardValidate(sessionLookupRequestSchema, { revision: 'revision-1', rowId: 'row-1', source });
    expect(withSource(lookupSource)).toEqual({
      ok: true,
      value: { revision: 'revision-1', rowId: 'row-1', source: lookupSource },
    });
    expect(withSource({ ...lookupSource, sourceSessionId: 'x'.repeat(4096) }).ok).toBe(true);
    // Each field is a non-empty string of at most 4096 characters; the source has exactly its three keys.
    for (const field of ['harness', 'machineId', 'sourceSessionId'] as const) {
      expect(withSource({ ...lookupSource, [field]: '' }).ok).toBe(false);
      expect(withSource({ ...lookupSource, [field]: 'x'.repeat(4097) }).ok).toBe(false);
      expect(withSource({ ...lookupSource, [field]: 1 }).ok).toBe(false);
    }
    expect(withSource({ ...lookupSource, extra: 'x' }).ok).toBe(false);
    expect(withSource({ harness: 'Codex', machineId: 'machine-1' }).ok).toBe(false);
    expect(withSource(null).ok).toBe(false);
    expect(
      standardValidate(sessionNeighborRequestSchema, {
        query: queryRequest,
        rowId: '',
      }).ok,
    ).toBe(false);
    expect(standardValidate(sessionDetailRequestSchema, { revision: 'revision-1', rowId: 'row-1' }).ok).toBe(true);
    expect(
      standardValidate(sessionDetailRequestSchema, {
        revision: 'revision-1',
        rowId: 'row-1',
        token: 'secret',
      }).ok,
    ).toBe(false);
    expect(standardValidate(sessionVcsResolveRequestSchema, { revision: 'revision-1', rowId: 'row-1' }).ok).toBe(true);
    expect(
      standardValidate(sessionVcsResolveRequestSchema, {
        revision: 'revision-1',
        rowId: 'row-1',
        repositoryPath: '/private/repository',
      }).ok,
    ).toBe(false);
  });

  test('keeps exact-query envelopes JSON-only and validates detail/VCS outputs deeply', () => {
    expect(
      standardValidate(sessionPageOutputSchema, {
        data: {
          itemCount: 0,
          items: [],
          nextCursor: null,
          requestFingerprint: 'fingerprint',
          revision: 'revision-1',
          sessionCount: 0,
        },
        ok: true,
        requestFingerprint: 'fingerprint',
        revision: 'revision-1',
      }).ok,
    ).toBe(true);
    expect(
      standardValidate(sessionPageOutputSchema, {
        data: new Date(),
        ok: true,
        requestFingerprint: 'fingerprint',
        revision: 'revision-1',
      }).ok,
    ).toBe(false);

    expect(
      standardValidate(sessionPageOutputSchema, {
        data: {
          itemCount: 0,
          items: [],
          nextCursor: null,
          requestFingerprint: 'fingerprint',
          revision: 'revision-1',
          sessionCount: 0,
        },
        ok: true,
        privatePath: '/private/store.sqlite',
        requestFingerprint: 'fingerprint',
        revision: 'revision-1',
      }).ok,
    ).toBe(false);
    expect(
      standardValidate(sessionPageOutputSchema, {
        error: {
          message: 'The revision expired.',
          privateReason: '/private/store.sqlite',
          revision: 'revision-1',
          tag: 'RevisionExpired',
        },
        ok: false,
        requestFingerprint: 'fingerprint',
        revision: 'revision-1',
      }).ok,
    ).toBe(false);
    expect(
      standardValidate(sessionPageOutputSchema, {
        ok: true,
        requestFingerprint: 'fingerprint',
        revision: 'revision-1',
      }).ok,
    ).toBe(false);

    expect(
      standardValidate(sessionDetailResponseSchema, {
        message: 'Local history is unavailable.',
        reason: 'history-unavailable',
        status: 'unavailable',
      }).ok,
    ).toBe(true);
    expect(
      standardValidate(sessionDetailResponseSchema, {
        message: 'Local history is unavailable.',
        privatePath: '/private/history.jsonl',
        reason: 'history-unavailable',
        status: 'unavailable',
      }).ok,
    ).toBe(false);
    expect(
      standardValidate(sessionDetailResponseSchema, {
        lastReadFromLocalHistoryAt: '2026-07-29T11:00:00.000Z',
        message: 'Local history is no longer available.',
        reason: 'not-found',
        status: 'unavailable',
      }).ok,
    ).toBe(true);
    expect(
      standardValidate(sessionDetailResponseSchema, {
        lastReadFromLocalHistoryAt: '2026-07-29T11:00:00.000Z',
        message: 'Local history is unavailable.',
        reason: 'history-unavailable',
        status: 'unavailable',
      }).ok,
    ).toBe(false);

    expect(
      standardValidate(sessionVcsResolveResponseSchema, {
        reason: 'not-local',
        status: 'unavailable',
      }).ok,
    ).toBe(true);
    expect(
      standardValidate(sessionVcsResolveResponseSchema, {
        pullRequests: [],
        repositoryUrl: 'file:///private/repository',
        status: 'available',
      }).ok,
    ).toBe(false);
  });

  test('preserves a projected page and rejects an undeclared field in a session row', () => {
    const session = serializeUsageRow({
      calls: 1,
      costActual: null,
      costApprox: 1,
      costKnown: true,
      date: new Date('2026-07-01T12:00:00Z'),
      durationMs: 60_000,
      endDate: new Date('2026-07-01T12:01:00Z'),
      harness: 'Codex',
      linesAdded: 4,
      linesDeleted: 1,
      model: 'gpt-5.4',
      name: 'Example session',
      project: 'alpha',
      provider: 'OpenAI',
      tokCr: 2,
      tokCw: 0,
      tokIn: 10,
      tokOut: 5,
      tools: 1,
      turns: 1,
    });
    const query = parseSessionQueryRequest({
      ...queryRequest,
      filters: { ...queryRequest.filters, harness: [], query: '' },
    });
    const data = projectSessionPage([session], query);
    const output = { data, ok: true as const, requestFingerprint: data.requestFingerprint, revision: data.revision };
    expect(data.items).toHaveLength(1);
    expect(standardValidate(sessionPageOutputSchema, output)).toEqual({ ok: true, value: output });
    const items = data.items.map((item) => ({ ...item, row: { ...item.row, privatePath: '/private' } }));
    expect(standardValidate(sessionPageOutputSchema, { ...output, data: { ...data, items } }).ok).toBe(false);
  });

  test('refuses a custom items prototype before invoking its methods', () => {
    const identity = { requestFingerprint: 'fingerprint', revision: 'revision-1' };
    const items = [{}];
    const calls: string[] = [];
    Object.setPrototypeOf(items, {
      every() {
        calls.push('every');
        return true;
      },
      toJSON() {
        calls.push('toJSON');
        return [];
      },
    });
    const data = { ...identity, itemCount: 1, items, nextCursor: null, sessionCount: 1 };
    const result = standardValidate(sessionPageOutputSchema, { ...identity, data, ok: true });
    expect(calls).toEqual([]);
    expect(result.ok).toBe(false);
  });

  test('preflights JSON once and validates each exact query against its own result structure', () => {
    const identity = { requestFingerprint: 'fingerprint', revision: 'revision-1' };
    const envelope = { ...identity, ok: true };
    const page = { ...identity, itemCount: 0, items: [], nextCursor: null, sessionCount: 0 };
    const children = { ...page, campaignKey: 'campaign-1', root: null };
    const lookup = { ...identity, found: false, row: null };
    const neighbors = { ...identity, found: false, next: null, previous: null };
    for (const [schema, valid, invalid] of [
      [sessionCampaignChildrenOutputSchema, children, { ...children, root: {} }],
      [sessionLookupOutputSchema, lookup, { ...lookup, found: true }],
      [sessionNeighborOutputSchema, neighbors, { ...neighbors, next: {} }],
      [sessionPageOutputSchema, page, { ...page, sessionCount: -1 }],
    ] as const) {
      let visits = 0;
      const data = new Proxy(valid, {
        getPrototypeOf(target) {
          visits += 1;
          return Reflect.getPrototypeOf(target);
        },
      });
      const result = standardValidate<unknown>(schema, { ...envelope, data });
      expect(visits).toBe(1);
      expect(result).toEqual({ ok: true, value: { ...envelope, data: valid } });
      expect(standardValidate<unknown>(schema, { ...envelope, data: invalid }).ok).toBe(false);

      const cycle: unknown[] = [];
      cycle.push(cycle);
      const accessor = Object.defineProperty({}, 'secret', {
        enumerable: true,
        get: () => {
          throw new Error('A nested accessor must never run');
        },
      });
      for (const unsafe of [accessor, cycle, { items: [Number.NaN] }]) {
        expect(standardValidate<unknown>(schema, { ...envelope, data: unsafe })).toEqual({ ok: false, paths: [''] });
      }
    }
  });

  test('rejects non-JSON accessors before an output can cross the contract boundary', () => {
    const output = {
      ok: true,
      requestFingerprint: 'fingerprint',
      revision: 'revision-1',
    } as Record<string, unknown>;
    Object.defineProperty(output, 'data', {
      enumerable: true,
      get: () => ({ privatePath: '/private/store.sqlite' }),
    });

    expect(standardValidate(sessionPageOutputSchema, output).ok).toBe(false);
  });

  test('an envelope with an undeclared key names that key', () => {
    const failure = {
      error: { message: 'Revision expired.', revision: 'revision-a', tag: 'RevisionExpired' },
      ok: false,
      requestFingerprint: 'fingerprint-a',
      revision: 'revision-a',
    };
    expect<unknown>(standardValidate(sessionPageOutputSchema, failure)).toEqual({ ok: true, value: failure });
    expect(standardValidate(sessionPageOutputSchema, { ...failure, zzExtra: 1 })).toEqual({
      ok: false,
      paths: ['zzExtra'],
    });
  });
});
