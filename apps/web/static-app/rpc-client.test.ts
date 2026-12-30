import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { isDefinedError, ORPCError } from '@orpc/client';
import { isExpectedPrefetchFailure } from '../src/lib/features/shell/prefetch-errors';
import { createBrowserWebRpcClient, createLimitedWebRpcClient, UnreadableAnswerError } from './rpc-client';

const RANGE = { from: '2026-07-15T09:00:00.000Z', to: '2026-07-15T11:00:00.000Z' };
const HISTORY = {
  coverage: [],
  generatedAt: '2026-07-15T12:00:00.000Z',
  latest: [],
  points: [],
  skipped: 0,
  truncated: false,
};

const realFetch = globalThis.fetch;
let requests: { readonly body: unknown; readonly owner: string | null; readonly path: string }[] = [];
let answer: (signal: AbortSignal | null) => Promise<Response>;

beforeEach(() => {
  requests = [];
  answer = () => Promise.resolve(Response.json(HISTORY));
  const fetchStandIn = (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    requests.push({
      body: JSON.parse(String(init?.body)),
      owner: new Headers(init?.headers).get('x-ai-usage-request-owner'),
      path: String(input),
    });
    return answer(init?.signal ?? null);
  };
  globalThis.fetch = Object.assign(fetchStandIn, { preconnect: realFetch.preconnect });
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** A server that never answers: the request ends when who made it gives it up. */
const neverAnswers = (signal: AbortSignal | null): Promise<Response> =>
  new Promise((_, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason));
  });

const refusalOf = async (call: Promise<unknown>): Promise<ORPCError<string, unknown>> => {
  const refusal: unknown = await call.then(
    () => undefined,
    (error: unknown) => error,
  );
  if (refusal instanceof ORPCError) {
    return refusal;
  }
  throw new Error('It did not fail as a procedure of the contract does.');
};

describe('the client of the static pages', () => {
  test('asks the generated API and gives its answer', async () => {
    const request = { ...RANGE, maximumPoints: 2 };
    expect(await createBrowserWebRpcClient().quota.history(request)).toEqual(HISTORY);
    expect(requests).toEqual([{ body: request, owner: null, path: '/api/v1/quota/history' }]);
  });

  // No page that works on the static pages asks for these two yet, so no scenario in a browser sees them.
  test('asks for the Sessions beside one', async () => {
    const request = {
      query: {
        cursor: null,
        filters: { fields: {}, harness: [], machine: [], query: '' },
        pageSize: 40,
        range: { from: null, to: null },
        revision: 'revision-one',
        sort: [{ desc: true, id: 'date' as const }],
      },
      rowId: 'row-one',
    };
    const neighbors = {
      data: {
        found: false,
        next: null,
        previous: null,
        requestFingerprint: 'fingerprint',
        revision: 'revision-one',
      },
      ok: true,
      requestFingerprint: 'fingerprint',
      revision: 'revision-one',
    };
    answer = () => Promise.resolve(Response.json(neighbors));
    expect<unknown>(await createBrowserWebRpcClient().session.neighbors(request)).toEqual(neighbors);
    expect(requests).toEqual([{ body: request, owner: null, path: '/api/v1/session/neighbors' }]);
  });

  test('asks for the revision that is served', async () => {
    const current = {
      manifest: {
        captureFingerprint: 'capture',
        expiresAt: 2,
        generatedAt: '2026-07-15T12:00:00.000Z',
        publishedAt: 1,
        revision: 'revision-one',
        rowsBytes: 1,
        supportBytes: 1,
      },
      ok: true,
      requestFingerprint: 'report-manifest:v1:{}',
    };
    answer = () => Promise.resolve(Response.json(current));
    expect<unknown>(await createBrowserWebRpcClient().report.revisionManifest({})).toEqual(current);
    expect(requests).toEqual([{ body: {}, owner: null, path: '/api/v1/report/revisionManifest' }]);
  });

  test.each([
    { effort: null, managedSettings: 'absent', model: null, safeMode: true, settingSources: [], tools: ['Read'] },
    {
      accountFingerprint: '0123456789abcdef',
      approvalPolicy: 'never',
      effort: null,
      externalTools: 'disabled',
      kind: 'codex-app-server',
      managedPolicy: 'inherited',
      model: 'gpt-5.4',
      networkAccess: false,
      sandbox: 'read-only',
    },
  ])('gives what either client of a review was started with: %j', async (members) => {
    const reviews = {
      attempts: [
        {
          acceptance: 'pending',
          attemptId: 'review-one',
          candidateId: 'candidate-one',
          declared: null,
          durationMs: null,
          endedAt: null,
          executorHarness: 'codex',
          exitCode: null,
          failureReason: null,
          guarantee: { cliVersion: '1.2.3', ...members },
          machineId: 'machine-one',
          nativeSessionId: null,
          nativeSessionRowId: null,
          nativeTurnId: null,
          numTurns: null,
          requestedAt: HISTORY.generatedAt,
          reservation: { held: true, releasedAt: null, releaseEvidence: null },
          resultExcerpt: null,
          resultKind: null,
          scope: null,
          startedAt: null,
          state: 'running',
          stopConfirmedAt: null,
          stopRequestedAt: null,
          target: {
            checkoutOrigin: null,
            checkoutPath: null,
            desktopSessionId: null,
            harness: 'codex',
            projectLabel: null,
            sessionTitle: null,
            sourceSessionId: 'parser',
          },
          updatedAt: HISTORY.generatedAt,
          validations: [],
        },
      ],
      generatedAt: HISTORY.generatedAt,
      skipped: 0,
      target: null,
      truncated: false,
      unreadable: [],
    };
    answer = () => Promise.resolve(Response.json(reviews));
    const request = { target: { harness: 'codex', sourceSessionId: 'parser' } };
    expect<unknown>(await createBrowserWebRpcClient().workAttempts.list(request)).toEqual(reviews);
    expect(requests).toEqual([{ body: request, owner: null, path: '/api/v1/workAttempts/list' }]);
  });

  test('says who asks, as the current client does', async () => {
    await createBrowserWebRpcClient('web-query-browser').quota.history(RANGE);
    expect(requests).toMatchObject([{ owner: 'web-query-browser' }]);
  });

  test.each([
    ['InvalidInput', 500, { reason: 'range-invalid' }, true],
    ['Unavailable', 500, {}, true],
    ['Unavailable', 500, null, false],
    ['ForbiddenDemo', 500, {}, true],
    ['INTERNAL_SERVER_ERROR', 500, null, false],
    ['UntrustedHost', 403, null, false],
    ['NotFound', 404, null, false],
    ['RequestTooLarge', 413, null, false],
    ['ResponseTooLarge', 502, null, false],
  ])('keeps %s with its status %i, and with the data %j is defined: %p', async (code, status, data, isDefined) => {
    answer = () => Promise.resolve(Response.json({ error: { code, data, message: 'No reading.' } }, { status }));
    const refusal = await refusalOf(createBrowserWebRpcClient().quota.history(RANGE));
    expect(refusal).toMatchObject({ code, data, message: 'No reading.', status });
    expect(isDefinedError(refusal)).toBe(isDefined);
  });

  test('does not take an answer of another shape for one', async () => {
    const rpc = createBrowserWebRpcClient();
    answer = () => Promise.resolve(Response.json({ ...HISTORY, skipped: 'none' }));
    const unread: unknown = await rpc.quota.history(RANGE).catch((error: unknown) => error);
    expect(unread).toBeInstanceOf(UnreadableAnswerError);
    expect(unread).not.toBeInstanceOf(ORPCError);
    answer = () => Promise.resolve(new Response('', { status: 502 }));
    expect(await refusalOf(rpc.quota.history(RANGE))).toMatchObject({ code: 'IncompatibleAnswer', status: 502 });
  });

  test('fails as the browser does when the server is gone, which pages expect', async () => {
    answer = () => Promise.reject(new TypeError('refused'));
    const failure: unknown = await createBrowserWebRpcClient()
      .quota.history(RANGE)
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(TypeError);
    expect(isExpectedPrefetchFailure(failure)).toBe(true);
  });

  test('fails an operation that the server does not have, and names it', async () => {
    const rpc = createBrowserWebRpcClient();
    expect(await refusalOf(rpc.delegation.cancel({ jobId: 'job-one' }))).toMatchObject({
      code: 'Unavailable',
      defined: true,
      message: 'This server does not answer delegation.cancel yet.',
    });
    // This one declares no such error, so its page tells a failure of the server.
    expect(await refusalOf(rpc.runtime.reportPerfEnabled({}))).toMatchObject({
      code: 'Unavailable',
      defined: false,
      status: 501,
    });
    expect(requests).toEqual([]);
  });

  test('gives up with the caller', async () => {
    const rpc = createBrowserWebRpcClient();
    const abort = new AbortController();
    const reason = new Error('left');
    answer = neverAnswers;
    const call = rpc.quota.history(RANGE, { signal: abort.signal });
    abort.abort(reason);
    expect(await call.catch((error: unknown) => error)).toBe(reason);

    expect(await rpc.quota.history(RANGE, { signal: abort.signal }).catch((error: unknown) => error)).toBe(reason);
    expect(requests).toHaveLength(1);
  });

  test('waits for an answer as long as its limit, and tells that it did not come', async () => {
    answer = neverAnswers;
    const limit = new AbortController();
    const rpc = createLimitedWebRpcClient((operation) => (operation === 'quota/history' ? [limit.signal] : []));
    const call = refusalOf(rpc.quota.history(RANGE));
    limit.abort();
    const refusal = await call;
    expect(refusal).toMatchObject({ code: 'TIMEOUT', message: 'The web server did not answer in time.' });
    expect(isExpectedPrefetchFailure(refusal)).toBe(true);

    answer = () => Promise.resolve(Response.json({}));
    const unread: unknown = await rpc.quota.announcements({}).catch((error: unknown) => error);
    expect(unread).toBeInstanceOf(UnreadableAnswerError);
  });

  test('gives up with the caller before its limit', async () => {
    answer = neverAnswers;
    const [caller, limit] = [new AbortController(), new AbortController()];
    const reason = new Error('left');
    const call = createLimitedWebRpcClient(() => [limit.signal]).quota.history(RANGE, { signal: caller.signal });
    caller.abort(reason);
    expect(await call.catch((error: unknown) => error)).toBe(reason);
  });
});
