import { describe, expect, test } from 'bun:test';
import type { Observation } from '../replay/action';
import { referenceAdapter, relocatedAdapter } from '../replay/adapter';
import type { Scenario } from '../replay/replay';
import { shareCleanRun } from './clean-runs';

const scenarioNamed = (id: string): Scenario => ({
  cases: [],
  fixture: { files: {}, id, tools: {}, version: 1 },
  id,
  perform: () => Promise.resolve(),
});
const observationOf = (scenario: string): Observation => ({
  actions: [],
  exercised: [],
  fixtureSha256: '',
  inputsSha256: '',
  scenario,
  slowLogs: [],
});
const treeOf = (directory: string) => ({ bun: 'bun', directory });

/** Counts the runs that really took place. */
const counted = () => {
  let runs = 0;
  return {
    perform: () => {
      runs += 1;
      return Promise.resolve(observationOf(`run ${runs}`));
    },
    runs: () => runs,
  };
};

describe('a clean run', () => {
  test('is performed once for one scenario, place, time zone and tree', async () => {
    const { perform, runs } = counted();
    const [tree, scenario] = [treeOf('one'), scenarioNamed('a')];
    const at = { adapter: referenceAdapter, tree };
    const [first, again] = await Promise.all([
      shareCleanRun(at, scenario, perform),
      shareCleanRun(at, scenario, perform),
    ]);
    expect(again).toBe(first);
    await shareCleanRun({ adapter: relocatedAdapter, tree }, scenario, perform);
    await shareCleanRun(at, scenarioNamed('a'), perform);
    await shareCleanRun({ ...at, timeZone: 'Europe/Paris' }, scenario, perform);
    // The same files with one of them replaced.
    await shareCleanRun({ adapter: referenceAdapter, tree: { ...tree, replacements: { a: '' } } }, scenario, perform);
    expect(runs()).toBe(5);
  });

  test('is never one of an implementation with a fault', async () => {
    const { perform, runs } = counted();
    const [tree, scenario] = [treeOf('two'), scenarioNamed('b')];
    const misbehaving = { ...referenceAdapter };
    await shareCleanRun({ adapter: misbehaving, tree }, scenario, perform);
    await shareCleanRun({ adapter: misbehaving, tree }, scenario, perform);
    expect(runs()).toBe(2);
  });

  test('that came to nothing is performed again', async () => {
    const [tree, scenario] = [treeOf('three'), scenarioNamed('c')];
    const at = { adapter: referenceAdapter, tree };
    const { perform } = counted();
    await expect(shareCleanRun(at, scenario, () => Promise.reject(new Error('stopped')))).rejects.toThrow('stopped');
    expect(await shareCleanRun(at, scenario, perform)).toEqual(observationOf('run 1'));
  });
});
