import { expect, test } from 'bun:test';
import type { Observation } from '../replay/action';
import { referenceAdapter } from '../replay/adapter';
import { storeMissing } from '../scenarios/store-missing';
import { timeoutFor } from './comparisons';
import { inTime, REPLAY_TIMEOUT_MS } from './replay-deadline';

const OPTIONS = { adapter: referenceAdapter, root: '/nowhere', tree: { bun: '/nowhere/bun', directory: '/nowhere' } };

test('a replay that does not end is given up by the name of its scenario', async () => {
  const replay = inTime(() => Promise.withResolvers<Observation>().promise, 5);
  await expect(replay(storeMissing, OPTIONS)).rejects.toMatchObject({
    code: 'harness.replay-timeout',
    message: expect.stringContaining(storeMissing.id),
  });
});

test('a replay that ends in time says what it saw, or why it saw nothing', async () => {
  const seen = { actions: [], exercised: [], fixtureSha256: '', inputsSha256: '', scenario: storeMissing.id };
  expect(await inTime(() => Promise.resolve(seen))(storeMissing, OPTIONS)).toBe(seen);
  await expect(inTime(() => Promise.reject(new Error('no sandbox')))(storeMissing, OPTIONS)).rejects.toThrow(
    'no sandbox',
  );
});

test('a check of many replays never ends before one of them is given up', () => {
  for (const replays of [1, 4, 5, 200]) {
    expect(timeoutFor(replays)).toBeGreaterThan(Math.ceil(replays / 4) * REPLAY_TIMEOUT_MS);
  }
});
