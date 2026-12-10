import { expect, test } from 'bun:test';
import { LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { TestMemoryStorage } from '@ai-usage/local-machine/testing/memory-storage';
import { Effect } from 'effect';
import { CodexSessionCacheStore, createMemoryCodexSessionCacheStore } from './codex-history';
import { collectCodexResult } from './collectors/codex';

test('C05: Codex request observations survive warm cache and an old parser version forces recollection', async () => {
  const storage = new TestMemoryStorage();
  const store = createMemoryCodexSessionCacheStore();
  const events = [
    {
      timestamp: '2026-10-22T10:00:00.000Z',
      type: 'session_meta',
      payload: { id: 'cache-work', cwd: '/work/fixture', originator: 'Codex Desktop', source: 'vscode' },
    },
    {
      timestamp: '2026-10-22T10:00:01.000Z',
      type: 'response_item',
      payload: {
        type: 'function_call',
        call_id: 'q',
        name: 'request_user_input_async',
        arguments: JSON.stringify({ questions: [{ title: 'Faut-il continuer ?' }] }),
      },
    },
    {
      timestamp: '2026-10-22T10:00:02.000Z',
      type: 'response_item',
      payload: { type: 'function_call_output', call_id: 'q', output: JSON.stringify({ accepted: true }) },
    },
    {
      timestamp: 'invalid',
      type: 'response_item',
      payload: {
        type: 'function_call',
        call_id: 'undated',
        name: 'request_user_input_async',
        arguments: JSON.stringify({ questions: [{ title: 'Lost undated question' }] }),
      },
    },
  ];
  storage.writeText('.codex/sessions/2026/fixture.jsonl', events.map((event) => JSON.stringify(event)).join('\n'));
  const collect = () =>
    Effect.runPromise(
      collectCodexResult.pipe(
        Effect.provideService(LocalHistoryStorage, storage),
        Effect.provideService(CodexSessionCacheStore, store),
      ),
    );
  const cache = async () => {
    const connection = await store.open(storage.home);
    if (!connection) {
      throw new Error('The memory adapter keeps a cache for every home.');
    }
    return connection.db;
  };
  const cold = await collect();
  const hot = await collect();
  expect(hot.workObservations).toEqual(cold.workObservations);
  expect(hot.workObservations[0]?.rejectedRecords).toBe(1);
  expect(hot.workObservations[0]?.requests[0]).toMatchObject({
    acknowledgedAt: events[2]?.timestamp,
    questions: [{ answeredAt: null }],
  });
  expect(JSON.stringify(hot.rows)).not.toContain('Faut-il continuer');
  (await cache()).exec(
    "UPDATE codex_session_cache SET version = 25, session_json = json_remove(session_json, '$.workObservation')",
  );
  expect((await collect()).workObservations).toEqual(cold.workObservations);
  // v26 parsed the request tools but silently lost recognized records with invalid dates.
  (await cache()).exec(
    "UPDATE codex_session_cache SET version = 26, session_json = json_set(session_json, '$.workObservation.rejectedRecords', 0)",
  );
  expect((await collect()).workObservations).toEqual(cold.workObservations);
});
