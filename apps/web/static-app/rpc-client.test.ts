import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { ORPCError } from '@orpc/client';
import { createBrowserWebRpcClient } from './rpc-client';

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
let requests: { readonly body: unknown; readonly path: string }[] = [];
let answer: (signal: AbortSignal | null) => Promise<Response>;

beforeEach(() => {
  requests = [];
  answer = () => Promise.resolve(Response.json(HISTORY));
  const fetchStandIn = (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    requests.push({ body: JSON.parse(String(init?.body)), path: String(input) });
    return answer(init?.signal ?? null);
  };
  globalThis.fetch = Object.assign(fetchStandIn, { preconnect: realFetch.preconnect });
});
afterEach(() => {
  globalThis.fetch = realFetch;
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
    expect(requests).toEqual([{ body: request, path: '/api/v1/quota/history' }]);
  });

  test('tells a refusal of the contract from a failure on the way', async () => {
    const rpc = createBrowserWebRpcClient();
    answer = () =>
      Promise.resolve(
        Response.json({ error: { code: 'Unavailable', data: null, message: 'No reading.' } }, { status: 500 }),
      );
    expect(await refusalOf(rpc.quota.history(RANGE))).toMatchObject({
      code: 'Unavailable',
      defined: true,
      message: 'No reading.',
    });

    answer = () => Promise.reject(new TypeError('refused'));
    expect(await refusalOf(rpc.quota.history(RANGE))).toMatchObject({ code: 'Unreachable', defined: false });

    answer = () => Promise.resolve(Response.json({ ...HISTORY, skipped: 'none' }));
    expect(await refusalOf(rpc.quota.history(RANGE))).toMatchObject({ code: 'IncompatibleAnswer', defined: false });
  });

  test('fails an operation that the server does not have, and names it', async () => {
    const rpc = createBrowserWebRpcClient();
    expect(await refusalOf(rpc.report.revisionBootstrap({}))).toMatchObject({
      code: 'Unavailable',
      defined: true,
      message: 'This server does not answer report.revisionBootstrap yet.',
    });
    expect(requests).toEqual([]);
  });

  test('gives up with the caller', async () => {
    const rpc = createBrowserWebRpcClient();
    const abort = new AbortController();
    const reason = new Error('left');
    answer = (signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason));
      });
    const call = rpc.quota.history(RANGE, { signal: abort.signal });
    abort.abort(reason);
    expect(await call.catch((error: unknown) => error)).toBe(reason);

    expect(await rpc.quota.history(RANGE, { signal: abort.signal }).catch((error: unknown) => error)).toBe(reason);
    expect(requests).toHaveLength(1);
  });
});
