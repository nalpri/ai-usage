import { describe, expect, test } from 'bun:test';
import { passed } from '../checks';
import { loadReferencePin } from '../reference/pin';
import { referenceAdapter } from '../replay/adapter';
import { REPLAY_TIMEOUT_MS } from '../replay/replay';
import { storeMissing } from '../scenarios/store-missing';
import { AT_ONCE, compareWithReference, comparingCheck } from './comparisons';

const checkOf = (replays: number) =>
  comparingCheck({ id: 'check', kind: 'requirement', replays, run: () => Promise.resolve(passed('done')) });

describe('a check that compares', () => {
  test('has more time than all its replays may take, however many they are', () => {
    for (const replays of [1, 4, 5, 200]) {
      expect(checkOf(replays).timeoutMs).toBeGreaterThan(Math.ceil(replays / AT_ONCE) * REPLAY_TIMEOUT_MS);
    }
  });

  test('makes no more replays than it has declared', async () => {
    const tree = { bun: '/nowhere/bun', directory: '/nowhere', pin: await loadReferencePin() };
    const others = Array.from({ length: 2 }, () => ({
      implementation: { adapter: referenceAdapter, tree },
      scenario: storeMissing,
    }));
    // The reference once, and each of the two others. Nothing was run: there is no sandbox to run it in.
    await expect(
      compareWithReference({ replays: 2, temporaryDirectory: '/nowhere' }, tree, others),
    ).rejects.toMatchObject({
      code: 'harness.undeclared-replays',
    });
  });
});
