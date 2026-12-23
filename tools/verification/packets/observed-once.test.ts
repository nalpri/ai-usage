import { describe, expect, test } from 'bun:test';
import type { Observation } from '../replay/action';
import { referenceAdapter, relocatedAdapter } from '../replay/adapter';
import type { ReplayOptions } from '../replay/replay';
import { SCENARIOS } from '../scenarios/scenarios';
import { storeMissing } from '../scenarios/store-missing';
import { timeoutFor } from './comparisons';
import { observedOnce, REPLAY_TIMEOUT_MS, type Replay } from './observed-once';

const optionsOf = (more: Partial<ReplayOptions> = {}): ReplayOptions => ({
  adapter: referenceAdapter,
  root: '/nowhere',
  tree: { bun: '/nowhere/bun', directory: '/nowhere' },
  ...more,
});

const observationOf = (scenario: string): Observation => ({
  actions: [],
  exercised: [],
  fixtureSha256: '',
  inputsSha256: '',
  scenario,
});

const counted = () => {
  const made: string[] = [];
  const replay: Replay = async ({ id }, { adapter }) => {
    made.push(`${id} ${adapter.id}`);
    await Promise.resolve();
    return observationOf(id);
  };
  return { made, replay };
};

describe('an implementation observed on a scenario', () => {
  test('is replayed once for all the checks that share its tree', async () => {
    const { made, replay } = counted();
    const observe = observedOnce(replay);
    const options = optionsOf();
    const [first, second] = await Promise.all([observe(storeMissing, options), observe(storeMissing, options)]);
    const third = await observe(storeMissing, { ...options, root: '/elsewhere' });
    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(made).toHaveLength(1);
  });

  test('is replayed again for another scenario, adapter or tree', async () => {
    const { made, replay } = counted();
    const observe = observedOnce(replay);
    const options = optionsOf();
    const [other] = SCENARIOS;
    await observe(storeMissing, options);
    await observe(other ?? storeMissing, options);
    await observe(storeMissing, { ...options, adapter: relocatedAdapter });
    await observe(storeMissing, optionsOf());
    expect(made).toHaveLength(4);
  });

  test('is replayed again after a run that came to nothing', async () => {
    let runs = 0;
    const observe = observedOnce(async ({ id }) => {
      runs += 1;
      await Promise.resolve();
      if (runs === 1) {
        throw new Error('no sandbox');
      }
      return observationOf(id);
    });
    const options = optionsOf();
    await expect(observe(storeMissing, options)).rejects.toThrow('no sandbox');
    expect(await observe(storeMissing, options)).toMatchObject({ scenario: storeMissing.id });
  });

  test('is given up on its own, by the name of its scenario', async () => {
    const observe = observedOnce(() => Promise.withResolvers<Observation>().promise, 5);
    await expect(observe(storeMissing, optionsOf())).rejects.toMatchObject({
      code: 'harness.replay-timeout',
      message: expect.stringContaining(storeMissing.id),
    });
  });
});

test('a check of many replays never ends before one of them is given up', () => {
  for (const replays of [1, 4, 5, 200]) {
    expect(timeoutFor(replays)).toBeGreaterThan(Math.ceil(replays / 4) * REPLAY_TIMEOUT_MS);
  }
});
