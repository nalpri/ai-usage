import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { isDefinedError, ORPCError } from '@orpc/client';
// What the TypeScript application answered to the questions of the tests of the Rust server.
import golden from '../../../crates/ai-usage-web/tests/golden/review-commands.json';
import details from '../../../crates/ai-usage-web/tests/golden/session-detail.json';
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

const JOB = '10000000-0000-4000-8000-000000000001';
const TARGET = { harness: 'codex' as const, sourceSessionId: 'session-one' };
type Rpc = ReturnType<typeof createBrowserWebRpcClient>;
/** What a page asks for each command of a review or a delegation. */
const COMMANDS: Readonly<Record<string, (rpc: Rpc) => Promise<unknown>>> = {
  'delegation/cancel': (rpc) => rpc.delegation.cancel({ jobId: JOB }),
  'delegation/recordAcceptance': (rpc) =>
    rpc.delegation.recordAcceptance({ jobId: JOB, note: 'Two findings kept.', verdict: 'accepted' }),
  'delegation/saveSettings': (rpc) =>
    rpc.delegation.saveSettings({
      delegation: {
        models: [],
        rules: [{ effect: 'forbid', id: 'never', match: { checkoutPath: '/fixture/secret' } }],
      },
      executors: [
        {
          accountScope: 'work',
          declaredAt: '2026-07-15T12:00:00.000Z',
          harness: 'claude-code',
          subscription: 'verified',
        },
      ],
      expectedRevision: '0123456789abcdef',
      reviewTargets: [{ checkoutPath: '/fixture/shop', label: 'The shop' }],
    }),
  'delegation/simulate': (rpc) =>
    rpc.delegation.simulate({
      checkoutPath: '/fixture/shop',
      objective: 'Review the parser',
      scope: { commit: 'HEAD', kind: 'commit' },
      taskCategory: 'correctness',
    }),
  'workAttempts/release': (rpc) => rpc.workAttempts.release({ attemptId: 'attempt-one' }),
  'workAttempts/start': (rpc) =>
    rpc.workAttempts.start({ action: 'read-only-review', candidateId: 'claude-code|work|large', target: TARGET }),
  'workAttempts/stop': (rpc) => rpc.workAttempts.stop({ attemptId: 'attempt-one' }),
  'workRouting/qualify': (rpc) => rpc.workRouting.qualify({ target: TARGET }),
};
const askFor = (operation: string): Promise<unknown> => {
  const ask = COMMANDS[operation];
  if (ask === undefined) {
    throw new Error(`No page asks for ${operation} here.`);
  }
  return ask(createBrowserWebRpcClient());
};
interface Exchange {
  readonly answer?: unknown;
  readonly operation: string;
  readonly status?: number;
}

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

  test('asks for each command of a review or a delegation, and gives its answer', async () => {
    expect(golden.usual.map(({ operation }) => operation).toSorted()).toEqual(Object.keys(COMMANDS));
    for (const { answer: told, operation, request } of golden.usual) {
      requests = [];
      answer = () => Promise.resolve(Response.json(told));
      expect<unknown>(await askFor(operation)).toEqual(told);
      expect(requests).toEqual([{ body: request, owner: null, path: `/api/v1/${operation}` }]);
    }
  });

  test('gives a page all that the application says of such a command', async () => {
    const count = { given: 0, invalid: 0, longer: 0, refused: 0 };
    const exchanges: readonly Exchange[] = [...golden.questions, ...golden.outputs, ...golden.engines, ...golden.waits];
    for (const { answer: told, operation, status } of exchanges) {
      if (told === undefined) {
        // This question is sent to the engine.
        continue;
      }
      answer = () => Promise.resolve(Response.json(told, { status: status ?? 200 }));
      if (status === 200) {
        expect<unknown>(await askFor(operation)).toEqual(told);
        count.given += 1;
        continue;
      }
      const refusal = await refusalOf(askFor(operation));
      const { code, data, message } = (told as { readonly error: ORPCError<string, unknown> }).error;
      if (code === 'Unavailable' && message.length > 512) {
        // The API describes shorter words for this one, and the engine has no such words.
        expect(refusal).toMatchObject({ code: 'IncompatibleAnswer', defined: false, status });
        count.longer += 1;
        continue;
      }
      expect(refusal).toMatchObject({ code, data, message, status });
      expect(isDefinedError(refusal)).toBe(status === 500);
      count[status === 500 ? 'refused' : 'invalid'] += 1;
    }
    expect(count.given).toBeGreaterThan(50);
    expect(count.invalid).toBeGreaterThan(200);
    expect(count.refused).toBeGreaterThan(150);
    expect(count.longer).toBe(1);
  });

  test('gives a page the chronology of a Session, or why there is none, as the application tells it', async () => {
    const request = { revision: 'revision-one', rowId: 'row-one' };
    const ask = () => createBrowserWebRpcClient().session.detail(request);
    const count = { given: 0, invalid: 0 };
    const exchanges: readonly Omit<Exchange, 'operation'>[] = details.exchanges;
    for (const { answer: told, status } of exchanges) {
      if (told === undefined) {
        // It is too long to be kept.
        continue;
      }
      answer = () => Promise.resolve(Response.json(told, { status: status ?? 200 }));
      if (status === 200) {
        expect<unknown>(await ask()).toEqual(told);
        count.given += 1;
        continue;
      }
      expect(await refusalOf(ask())).toMatchObject({ code: 'BAD_REQUEST', defined: false, status });
      count.invalid += 1;
    }
    expect(count.given).toBeGreaterThan(70);
    expect(count.invalid).toBeGreaterThan(5);
    expect(requests[0]).toEqual({ body: request, owner: null, path: '/api/v1/session/detail' });

    const { answer: told, status } = details.failed;
    answer = () => Promise.resolve(Response.json(told, { status }));
    expect(await refusalOf(ask())).toMatchObject({ ...told.error, defined: true, status });
  });

  test('tells what came of a save: the text that is there now, or why nothing was saved', async () => {
    const request = { baseSha256: 'a'.repeat(64), content: 'Notes.\n', skillName: 'write-notes' };
    const document = {
      content: request.content,
      path: '/library/skills/write-notes/SKILL.md',
      sha256: 'b'.repeat(64),
      skillName: request.skillName,
    };
    const snapshot = {
      config: {},
      configured: false,
      diagnostics: [],
      nativeRuleFindings: [],
      projections: [],
      skills: [],
      sourceState: { skillEnabledByName: {}, version: 1 },
      summary: {
        activeSkillCount: 0,
        diagnosticCount: 0,
        healthyProjectionCount: 0,
        skillCount: 0,
        targetCount: 0,
        unhealthyProjectionCount: 0,
        unmanagedEntryCount: 0,
      },
      targets: [],
      unmanagedEntries: [],
    };
    const save = () => createBrowserWebRpcClient().skills.saveManagedMarkdown(request);
    for (const result of [{ document, snapshot }, { reason: 'conflict' }]) {
      answer = () => Promise.resolve(Response.json(result));
      expect<unknown>(await save()).toEqual(result);
    }
    expect(requests[0]).toEqual({ body: request, owner: null, path: '/api/v1/skills/saveManagedMarkdown' });
    const reason = 'conflict';
    const unclear = [
      {},
      { document },
      { snapshot },
      { document, reason },
      { reason, snapshot },
      { document, reason, snapshot },
    ];
    for (const result of unclear) {
      answer = () => Promise.resolve(Response.json(result));
      const unread: unknown = await save().catch((error: unknown) => error);
      expect(unread, Object.keys(result).join()).toBeInstanceOf(UnreadableAnswerError);
    }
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
    // It declares no such error, so its page tells a failure of the server.
    expect(await refusalOf(rpc.runtime.reportPerfEnabled({}))).toMatchObject({
      code: 'Unavailable',
      defined: false,
      message: 'This server does not answer runtime.reportPerfEnabled yet.',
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
