import { describe, expect, test } from 'bun:test';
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
  test('defines five POST query procedures with their exact closed public error families', () => {
    expect(Object.keys(sessionContract).sort()).toEqual([
      'campaignChildren',
      'detail',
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
    expect(sessionContract.vcs['~orpc'].route).toEqual({ method: 'POST', path: '/session/vcs' });

    const exactErrors = ['ForbiddenDemo', 'IncompatibleStore', 'InvalidInput', 'RevisionExpired'];
    const localErrors = ['Forbidden', 'ForbiddenDemo', 'InvalidInput', 'Unavailable'];
    expect(Object.keys(sessionContract.page['~orpc'].errorMap).sort()).toEqual(exactErrors);
    expect(Object.keys(sessionContract.campaignChildren['~orpc'].errorMap).sort()).toEqual(exactErrors);
    expect(Object.keys(sessionContract.neighbors['~orpc'].errorMap).sort()).toEqual(exactErrors);
    expect(Object.keys(sessionContract.detail['~orpc'].errorMap).sort()).toEqual(localErrors);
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

  test('preflights the full JSON envelope once before reading any session data', () => {
    const envelope = { ok: true, requestFingerprint: 'fingerprint', revision: 'revision-1' };
    for (const schema of [
      sessionCampaignChildrenOutputSchema,
      sessionLookupOutputSchema,
      sessionNeighborOutputSchema,
      sessionPageOutputSchema,
    ]) {
      let visits = 0;
      const leaf = new Proxy(
        {},
        {
          getPrototypeOf(target) {
            visits += 1;
            return Reflect.getPrototypeOf(target);
          },
        },
      );
      const output = { ...envelope, data: { items: [leaf] } };
      expect(standardValidate<unknown>(schema, output).ok).toBe(true);
      expect(visits).toBe(1);

      const cycle: unknown[] = [];
      cycle.push(cycle);
      const accessor = Object.defineProperty({}, 'secret', {
        enumerable: true,
        get: () => {
          throw new Error('A nested accessor must never run');
        },
      });
      for (const data of [accessor, cycle, { items: [Number.NaN] }]) {
        expect(standardValidate<unknown>(schema, { ...envelope, data })).toEqual({ ok: false, paths: [''] });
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
