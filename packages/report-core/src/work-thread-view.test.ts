import { describe, expect, test } from 'bun:test';
import { apiPriceMeasurement, combineApiPriceMeasurements } from './provenance';
import { type WorkThreadSessionVolume, workThreadVolumeOf } from './work-thread-view';

const priced = (knownCost: number, overrides: Partial<WorkThreadSessionVolume> = {}): WorkThreadSessionVolume => ({
  apiValue: apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost }),
  partial: false,
  rootOwnedCandidate: false,
  usageUnavailable: false,
  ...overrides,
});
const unavailable = (): WorkThreadSessionVolume =>
  priced(0, {
    apiValue: apiPriceMeasurement({ costKnown: false, freshTokens: 0, knownCost: 0 }),
    usageUnavailable: true,
  });
const rootOwned = (): WorkThreadSessionVolume => priced(0, { rootOwnedCandidate: true, usageUnavailable: true });
const session = (volume: WorkThreadSessionVolume | null, rootMeasuredInTask = false) => ({
  volume,
  rootMeasuredInTask,
});

describe('work thread volume', () => {
  test('measured, priced sessions are complete and sum through the canonical aggregation', () => {
    const parts = [priced(1.25), priced(0.5), priced(0)];
    expect(workThreadVolumeOf({ incomplete: false, sessions: parts.map((part) => session(part)) })).toEqual({
      apiValue: combineApiPriceMeasurements(parts.map((part) => part.apiValue)),
      coverage: 'complete',
      incomplete: false,
      measuredSessions: 3,
      partialSessions: 0,
      rootOwnedSessions: 0,
      unmeasuredSessions: 0,
    });
  });

  test('a usage-unavailable session is unmeasured: the value excludes it and is never a zero because of it', () => {
    const volume = workThreadVolumeOf({ incomplete: false, sessions: [session(priced(2)), session(unavailable())] });
    expect(volume).toMatchObject({ coverage: 'partial', measuredSessions: 1, unmeasuredSessions: 1 });
    expect(volume.apiValue).toEqual(priced(2).apiValue);
    const alone = workThreadVolumeOf({ incomplete: false, sessions: [session(unavailable())] });
    expect(alone).toMatchObject({ coverage: 'partial', measuredSessions: 0, unmeasuredSessions: 1 });
  });

  test('a session without a readable volume is unmeasured and makes the task partial', () => {
    expect(workThreadVolumeOf({ incomplete: false, sessions: [session(priced(1)), session(null)] })).toMatchObject({
      apiValue: priced(1).apiValue,
      coverage: 'partial',
      measuredSessions: 1,
      unmeasuredSessions: 1,
    });
  });

  test('a partial session counts in the value and makes the task partial', () => {
    const cursor = priced(0.75, { partial: true });
    expect(workThreadVolumeOf({ incomplete: false, sessions: [session(priced(1)), session(cursor)] })).toEqual({
      apiValue: combineApiPriceMeasurements([priced(1).apiValue, cursor.apiValue]),
      coverage: 'partial',
      incomplete: false,
      measuredSessions: 2,
      partialSessions: 1,
      rootOwnedSessions: 0,
      unmeasuredSessions: 0,
    });
  });

  test('tokens without a published price leave the coverage complete and the price partially measured', () => {
    const unpriced = priced(0, {
      apiValue: apiPriceMeasurement({ costKnown: false, freshTokens: 400, knownCost: 0.2 }),
    });
    const volume = workThreadVolumeOf({ incomplete: false, sessions: [session(priced(1)), session(unpriced)] });
    expect(volume.coverage).toBe('complete');
    expect(volume.apiValue).toEqual({ knownCost: 1.2, state: 'partially measured', unpricedFreshTokens: 400 });
  });

  test('bounded or unread evidence alone makes the task partial', () => {
    expect(workThreadVolumeOf({ incomplete: true, sessions: [session(priced(1))] })).toMatchObject({
      coverage: 'partial',
      measuredSessions: 1,
      unmeasuredSessions: 0,
    });
  });

  test('a root-owned fork whose root is measured in the task is covered, not unmeasured', () => {
    const volume = workThreadVolumeOf({
      incomplete: false,
      sessions: [session(priced(3)), session(rootOwned(), true)],
    });
    expect(volume).toEqual({
      apiValue: priced(3).apiValue,
      coverage: 'complete',
      incomplete: false,
      measuredSessions: 1,
      partialSessions: 0,
      rootOwnedSessions: 1,
      unmeasuredSessions: 0,
    });
  });

  test('a root-owned candidate whose root is not measured in the task is unmeasured', () => {
    expect(
      workThreadVolumeOf({ incomplete: false, sessions: [session(priced(3)), session(rootOwned(), false)] }),
    ).toMatchObject({
      apiValue: priced(3).apiValue,
      coverage: 'partial',
      measuredSessions: 1,
      rootOwnedSessions: 0,
      unmeasuredSessions: 1,
    });
  });

  test('the volume says which gap made it partial: bounded evidence, a partial row, or unmeasured sessions only', () => {
    const bounded = workThreadVolumeOf({ incomplete: true, sessions: [session(priced(1)), session(null)] });
    expect(bounded).toMatchObject({ coverage: 'partial', incomplete: true, partialSessions: 0, unmeasuredSessions: 1 });
    const partialRow = workThreadVolumeOf({
      incomplete: false,
      sessions: [session(priced(1, { partial: true })), session(priced(2, { partial: true })), session(priced(3))],
    });
    expect(partialRow).toMatchObject({ coverage: 'partial', incomplete: false, partialSessions: 2 });
    const unmeasuredOnly = workThreadVolumeOf({
      incomplete: false,
      sessions: [session(priced(1)), session(unavailable()), session(null)],
    });
    expect(unmeasuredOnly).toMatchObject({
      coverage: 'partial',
      incomplete: false,
      partialSessions: 0,
      unmeasuredSessions: 2,
    });
  });

  test('a partial flag on a session that is not measured counts in no partial row', () => {
    const volume = workThreadVolumeOf({
      incomplete: false,
      sessions: [
        session(priced(3)),
        session(priced(0, { partial: true, usageUnavailable: true })),
        session(priced(0, { partial: true, rootOwnedCandidate: true, usageUnavailable: true }), true),
      ],
    });
    expect(volume).toMatchObject({ partialSessions: 0, rootOwnedSessions: 1, unmeasuredSessions: 1 });
  });

  test('a task without sessions is complete with a zero value', () => {
    expect(workThreadVolumeOf({ incomplete: false, sessions: [] })).toEqual({
      apiValue: { knownCost: 0, state: 'zero', unpricedFreshTokens: 0 },
      coverage: 'complete',
      incomplete: false,
      measuredSessions: 0,
      partialSessions: 0,
      rootOwnedSessions: 0,
      unmeasuredSessions: 0,
    });
  });
});
