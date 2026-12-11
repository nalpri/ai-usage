import { describe, expect, test } from 'bun:test';
import { apiPriceMeasurement } from '@ai-usage/report-core/provenance';
import type { WorkThreadVolume } from '@ai-usage/report-core/work-thread-view';
import { workThreadVolumePresentation } from './work-thread-volume';

/** A task volume as the Work read serves it; every gap off unless the case turns it on. */
const volumeOf = (
  patch: Partial<WorkThreadVolume> & { readonly knownCost?: number; readonly unpricedFreshTokens?: number } = {},
): WorkThreadVolume => {
  const { knownCost = 12.4, unpricedFreshTokens = 0, ...rest } = patch;
  const measuredSessions = rest.measuredSessions ?? 3;
  const unmeasuredSessions = rest.unmeasuredSessions ?? 0;
  const partialSessions = rest.partialSessions ?? 0;
  const incomplete = rest.incomplete ?? false;
  return {
    apiValue: apiPriceMeasurement({
      costKnown: unpricedFreshTokens === 0,
      freshTokens: unpricedFreshTokens,
      knownCost: measuredSessions === 0 ? 0 : knownCost,
    }),
    coverage: incomplete || unmeasuredSessions > 0 || partialSessions > 0 ? 'partial' : 'complete',
    incomplete,
    measuredSessions,
    partialSessions,
    rootOwnedSessions: 0,
    unmeasuredSessions,
    ...rest,
  };
};

const presented = (volume: WorkThreadVolume) => {
  const presentation = workThreadVolumePresentation(volume);
  if (presentation === null) {
    throw new Error('Expected a presentation');
  }
  return presentation;
};
const factLabels = (volume: WorkThreadVolume) => presented(volume).facts.map((fact) => fact.label);
const BOUNDED = 'Sessions not read';
const PARTIAL_ROWS = 'Partial session counters';
const PRICE = 'Partially measured';
const ROOT_OWNED = 'Codex forks counted in their root';

describe('a Work task volume as the task list and the task summary show it', () => {
  test('a complete, priced volume is its figure, with no mention and no marker', () => {
    expect(presented(volumeOf())).toEqual({ facts: [], label: '$12.40', mention: null, text: '$12.40 API value' });
  });

  test('a task with no session says nothing', () => {
    expect(workThreadVolumePresentation(volumeOf({ measuredSessions: 0 }))).toBeNull();
  });

  test('unmeasured sessions are named in words beside the exact figure, never by a lower bound (ADR 0118)', () => {
    const presentation = presented(volumeOf({ measuredSessions: 3, unmeasuredSessions: 1 }));
    expect(presentation).toEqual({
      facts: [],
      label: '$12.40',
      mention: '1 of 4 sessions without token counters',
      text: '$12.40 API value',
    });
    expect(presentation.text).not.toContain('≥');
  });

  test('a measured zero beside an unmeasured session is a known zero, with the mention', () => {
    expect(presented(volumeOf({ knownCost: 0, measuredSessions: 1, unmeasuredSessions: 1 }))).toEqual({
      facts: [],
      label: '$0.00',
      mention: '1 of 2 sessions without token counters',
      text: '$0.00 API value',
    });
  });

  test('a task none of whose sessions has token counters reads "—" with the mention, never a zero', () => {
    const presentation = presented(volumeOf({ measuredSessions: 0, unmeasuredSessions: 2 }));
    expect(presentation).toEqual({
      facts: [],
      label: '—',
      mention: '2 of 2 sessions without token counters',
      text: '— API value',
    });
    expect(presentation.text).not.toContain('Usage not measured');
  });

  test('a task none of whose sessions could be read is "Usage not measured", standing alone', () => {
    const presentation = presented(volumeOf({ incomplete: true, measuredSessions: 0 }));
    expect(presentation).toMatchObject({ label: 'Usage not measured', mention: null, text: 'Usage not measured' });
    // No value is shown, so its fact does not speak of a lower bound.
    expect(presentation.facts).toEqual([
      {
        description: "None of this task's sessions could be read, so its usage is not measured.",
        label: BOUNDED,
        severity: 'warning',
      },
    ]);
  });

  test('bounded or unread evidence is a lower bound with its own fact, beside the mention', () => {
    const volume = volumeOf({ incomplete: true, unmeasuredSessions: 1 });
    expect(presented(volume)).toMatchObject({
      label: '≥ $12.40',
      mention: '1 of 4 sessions without token counters',
      text: '≥ $12.40 API value',
    });
    expect(factLabels(volume)).toEqual([BOUNDED]);
    // True for every cause of an incomplete read: a bound of the read, or a link without exactly one served row.
    expect(presented(volume).facts[0]?.description).toBe(
      'Some sessions of this task were not reached by the read (a read bound, or a link that does not resolve to one served row): the API value is a lower bound.',
    );
  });

  test('a session whose counters are partial is a lower bound that names how many', () => {
    const volume = volumeOf({ partialSessions: 2 });
    const presentation = presented(volume);
    expect(presentation).toMatchObject({ label: '≥ $12.40', mention: null });
    expect(presentation.facts).toEqual([
      {
        description:
          '2 sessions of this task recorded their token counters only in part: the API value is a lower bound.',
        label: PARTIAL_ROWS,
        severity: 'warning',
      },
    ]);
  });

  test('a lower bound whose known part is zero reads "—", never "≥ $0.00"', () => {
    const presentation = presented(volumeOf({ incomplete: true, knownCost: 0 }));
    expect(presentation).toMatchObject({ label: '—', text: '— API value' });
    expect(factLabels(volumeOf({ incomplete: true, knownCost: 0 }))).toEqual([BOUNDED]);
  });

  test('tokens without a price give one lower-bound sign and the price fact, beside the mention', () => {
    const volume = volumeOf({ unmeasuredSessions: 1, unpricedFreshTokens: 400 });
    expect(presented(volume)).toMatchObject({
      label: '≥ $12.40',
      mention: '1 of 4 sessions without token counters',
      text: '≥ $12.40 API value',
    });
    expect(factLabels(volume)).toEqual([PRICE]);
    const everyGap = volumeOf({ incomplete: true, partialSessions: 1, unpricedFreshTokens: 400 });
    expect(presented(everyGap).label).toBe('≥ $12.40');
    expect(factLabels(everyGap)).toEqual([BOUNDED, PARTIAL_ROWS, PRICE]);
  });

  test('Codex forks counted in their measured root add an information fact, no mention and no lower bound', () => {
    const volume = volumeOf({ measuredSessions: 1, rootOwnedSessions: 2 });
    expect(presented(volume)).toMatchObject({ label: '$12.40', mention: null, text: '$12.40 API value' });
    expect(presented(volume).facts).toEqual([
      {
        description:
          '2 Codex forks of this task record their usage in their root session, which the API value already counts.',
        label: ROOT_OWNED,
        severity: 'info',
      },
    ]);
  });

  test('the mention counts every session the volume covers, root-owned forks included', () => {
    expect(presented(volumeOf({ measuredSessions: 1, rootOwnedSessions: 2, unmeasuredSessions: 1 })).mention).toBe(
      '1 of 4 sessions without token counters',
    );
  });

  test('one session or one fork is named in the singular', () => {
    expect(presented(volumeOf({ partialSessions: 1 })).facts[0]?.description).toBe(
      '1 session of this task recorded its token counters only in part: the API value is a lower bound.',
    );
    expect(presented(volumeOf({ measuredSessions: 1, rootOwnedSessions: 1 })).facts).toEqual([
      {
        description:
          '1 Codex fork of this task records its usage in its root session, which the API value already counts.',
        label: ROOT_OWNED,
        severity: 'info',
      },
    ]);
  });
});
