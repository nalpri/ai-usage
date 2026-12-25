import { afterEach, describe, expect, test } from 'bun:test';
// What the TypeScript application answered to the questions of the tests of the Rust server.
import golden from '../../../crates/ai-usage-web/tests/golden/quota-history.json';
import tasks from '../../../crates/ai-usage-web/tests/golden/work-threads.json';
import { announcements, type HistoryRefusal, history } from '../generated/quota';
import { detail, list } from '../generated/workThreads';
import type { CallFailure } from './call';

const servers: Bun.Server<undefined>[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop(true)));
});

const serverOf = (answer: (request: Request) => Promise<Response> | Response): string => {
  const server = Bun.serve({ fetch: answer, hostname: '127.0.0.1', port: 0 });
  servers.push(server);
  return server.url.origin;
};

const range = { from: '2026-07-15T09:00:00.000Z', to: '2026-07-15T11:00:00.000Z' };
const empty = { coverage: [], generatedAt: range.to, latest: [], points: [], skipped: 0, truncated: false };

describe('a call', () => {
  test('asks as the server expects and gives the whole answer', async () => {
    const asked: unknown[] = [];
    const origin = serverOf(async (request) => {
      asked.push(new URL(request.url).pathname, request.method, request.headers.get('content-type'));
      asked.push(request.headers.get('x-ai-usage-request-owner'));
      asked.push(await request.json());
      return Response.json(empty);
    });
    const headers = { 'x-ai-usage-request-owner': 'a test' };
    expect(await history({ ...range, maximumPoints: 30 }, { headers, origin })).toEqual({ ok: true, value: empty });
    expect(asked).toEqual([
      '/api/v1/quota/history',
      'POST',
      'application/json',
      'a test',
      { ...range, maximumPoints: 30 },
    ]);
  });

  test('understands each answer of the application', async () => {
    let refused = 0;
    for (const { answer, status } of golden.exchanges.filter((exchange) => 'answer' in exchange)) {
      const origin = serverOf(() => Response.json(answer, { status }));
      const called = await history(range, { origin });
      if (called.ok) {
        expect(status).toBe(200);
        expect<unknown>(called.value).toEqual(answer);
      } else {
        refused += 1;
        expect<unknown>({ error: called.error }).toEqual(answer);
        expect(called.status).toBe(status);
      }
    }
    expect(refused).toBeGreaterThan(20);
  });

  test('understands each list of tasks and each task of the application', async () => {
    const threadId = '70000000-0000-4000-8000-000000000001';
    const page = { cursor: null, limit: 50, project: null, search: null, tab: 'open' } as const;
    const understood = async (
      answers: readonly { readonly answer?: unknown; readonly status: number }[],
      ask: (origin: string) => ReturnType<typeof detail | typeof list>,
    ): Promise<number> => {
      let count = 0;
      for (const { answer, status } of answers.filter((answered) => answered.answer !== undefined)) {
        const called = await ask(serverOf(() => Response.json(answer, { status })));
        expect<unknown>(called.ok ? called.value : { error: called.error }).toEqual(answer);
        expect(called.ok).toBe(status === 200);
        count += called.ok ? 1 : 0;
      }
      return count;
    };
    expect(await understood(tasks.exchanges, (origin) => list(page, { origin }))).toBeGreaterThan(10);
    const seen = tasks.seen.flatMap(({ answers }): readonly { answer?: unknown; status: number }[] => answers);
    expect(await understood(seen, (origin) => detail({ threadId }, { origin }))).toBeGreaterThan(10);
  });

  test('gives none of an answer that the description does not allow', async () => {
    const failureOf = async (body: string, status = 200): Promise<unknown> => {
      const called = await history(range, { origin: serverOf(() => new Response(body, { status })) });
      expect(called.ok).toBe(false);
      return called.ok ? null : called.error;
    };
    const incompatible = (expected: string, path: string, status = 200) =>
      expect.objectContaining({ code: 'IncompatibleAnswer', data: { mismatch: { expected, path }, status } });
    expect(await failureOf(JSON.stringify({ ...empty, skipped: '0' }))).toEqual(
      incompatible('a whole number from 0 up to 9007199254740991', '.skipped'),
    );
    expect(await failureOf(JSON.stringify({ ...empty, skipped: -1 }))).toEqual(
      incompatible('a whole number from 0 up to 9007199254740991', '.skipped'),
    );
    expect(await failureOf('<!doctype html>')).toEqual(incompatible('an object', ''));
    expect(await failureOf('')).toEqual(incompatible('an object', ''));
    expect(await failureOf(JSON.stringify({ error: { code: 'Unheard', data: null, message: 'No.' } }), 500)).toEqual(
      incompatible('one of ForbiddenDemo, INTERNAL_SERVER_ERROR, InvalidInput, Unavailable', '.error.code', 500),
    );
    expect(await failureOf('{}', 418)).toEqual(incompatible('another status', '', 418));
  });

  test('says that a server cannot be reached, and does not follow it elsewhere', async () => {
    const origin = serverOf(() => Response.json(empty));
    const elsewhere = serverOf(() => Response.redirect(`${origin}/api/v1/quota/history`, 307));
    const unreachable = {
      error: expect.objectContaining({ code: 'Unreachable', data: null }),
      ok: false,
      status: null,
    };
    expect<unknown>(await history(range, { origin: elsewhere })).toEqual(unreachable);
    await servers[0]?.stop(true);
    expect<unknown>(await history(range, { origin })).toEqual(unreachable);
  });

  test('keeps the status of an answer that breaks off', async () => {
    for (const status of [200, 500]) {
      const broken = new ReadableStream<Uint8Array>({
        start: (body) => body.enqueue(new TextEncoder().encode('{"coverage":')),
      });
      const asked = Promise.withResolvers<void>();
      const origin = serverOf(() => {
        asked.resolve();
        return new Response(broken, { status });
      });
      const called = history(range, { origin });
      await asked.promise;
      // The head and the first bytes are there, and then the connection is gone.
      await Bun.sleep(100);
      await servers.at(-1)?.stop(true);
      expect<unknown>(await called).toEqual({
        error: expect.objectContaining({
          code: 'IncompatibleAnswer',
          data: { mismatch: { expected: 'an answer that is whole', path: '' }, status },
        }),
        ok: false,
        status,
      });
    }
  });

  test('rejects with the reason of a caller who gave up', async () => {
    const asked = Promise.withResolvers<void>();
    const never = Promise.withResolvers<Response>();
    const origin = serverOf(() => {
      asked.resolve();
      return never.promise;
    });
    const controller = new AbortController();
    const called = announcements({}, { origin, signal: controller.signal });
    await asked.promise;
    const reason = new Error('The page was left.');
    controller.abort(reason);
    await expect(called).rejects.toBe(reason);
    never.resolve(new Response());
  });
});

describe('a failure', () => {
  test('does not compile when a code is left out', () => {
    const handled = (_: never): boolean => true;
    const isLasting = (error: CallFailure | HistoryRefusal): boolean => {
      switch (error.code) {
        case 'BAD_REQUEST':
        case 'InvalidInput':
          return true;
        case 'Unavailable':
        case 'Unreachable':
          return false;
        default:
          // @ts-expect-error the other codes are left
          return handled(error);
      }
    };
    expect(isLasting({ code: 'Unreachable', data: null, message: 'No.' })).toBe(false);
  });
});
