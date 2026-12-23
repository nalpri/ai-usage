import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { type Check, failed, judgeChallenges, passed, refusalOf } from '../checks';
import { concurrently } from '../concurrently';
import { QUOTA_MUTATIONS } from '../faults/quota';
import { REFUSAL_MUTATIONS } from '../faults/refusal';
import { REPORT_MUTATIONS } from '../faults/report';
import { VARIATIONS } from '../faults/variations';
import type { Observation } from '../replay/action';
import { relocatedAdapter } from '../replay/adapter';
import { alterOnce } from '../replay/alterations';
import { compareObservations, describeDiscrepancies } from '../replay/comparison';
import { NORMALIZATIONS } from '../replay/normalizations';
import { SCENARIOS } from '../scenarios/scenarios';
import { AT_ONCE, compareWithReference, detectsMutations, faulty, timeoutFor } from './comparisons';
import { definePacket } from './define';

const referenceAgainstReference: Check = {
  id: 'H3.reference-against-reference',
  kind: 'requirement',
  run: async (context) => {
    const tree = await context.webTree();
    const others = SCENARIOS.map((scenario) => ({ implementation: { adapter: relocatedAdapter, tree }, scenario }));
    const discrepancies = (await compareWithReference(context, tree, others)).flat();
    return discrepancies.length === 0
      ? passed('comparison.agrees', { scenarios: SCENARIOS.map(({ id }) => id) })
      : failed('comparison.false-difference', { differences: describeDiscrepancies(discrepancies) });
  },
  timeoutMs: timeoutFor(2 * SCENARIOS.length),
};

const normalizations: Check = {
  id: 'H3.normalizations',
  kind: 'requirement',
  run: async ({ temporaryDirectory }) => {
    const judged = await concurrently(NORMALIZATIONS, AT_ONCE, async ({ faults, id }) => {
      const scratch = path.join(temporaryDirectory, id);
      await mkdir(scratch, { mode: 0o700 });
      return { faults: await faults(scratch), id };
    });
    const wrong = judged.filter(({ faults }) => faults.length > 0);
    return wrong.length === 0
      ? passed(
          'comparison.normalizations-hold',
          NORMALIZATIONS.map(({ id, owner }) => ({ id, owner })),
        )
      : failed('comparison.normalization-wrong', wrong);
  },
};

const permittedVariations: Check = {
  id: 'H3.permitted-variations',
  kind: 'requirement',
  run: async (context) => {
    const tree = await context.webTree();
    const others = await faulty(
      tree,
      VARIATIONS.map(({ change, scenario }) => ({ fault: change, scenario })),
    );
    const discrepancies = (await compareWithReference(context, tree, others)).flat();
    return discrepancies.length === 0
      ? passed('comparison.agrees', { variations: VARIATIONS.map(({ id }) => id) })
      : failed('comparison.false-difference', { differences: describeDiscrepancies(discrepancies) });
  },
  timeoutMs: timeoutFor(2 * VARIATIONS.length),
};

const rejectsUnlikeInputs: Check = {
  id: 'H3.rejects-unlike-inputs',
  kind: 'challenge',
  run: async () => {
    const [scenario] = SCENARIOS;
    if (scenario === undefined) {
      throw new Error('There is no scenario.');
    }
    const clock = { at: '2026-07-15T10:00:00.000Z', mode: 'frozen' } as const;
    const action = {
      calls: [],
      clock,
      files: [],
      leftRunning: 0,
      name: 'read',
      result: 0,
      rewrittenByReader: false,
      store: { exists: false, integrity: null, isPrivate: true, userVersion: null },
      stored: 'unchanged',
    } as const;
    const observation: Observation = {
      actions: [action],
      exercised: [],
      fixtureSha256: 'a',
      inputsSha256: 'a',
      scenario: scenario.id,
    };
    const comparedWith = (candidate: Observation) =>
      refusalOf(async () => {
        await Promise.resolve();
        return compareObservations(scenario, observation, candidate);
      });
    const unlike = { code: 'comparison.inputs-differ' };
    return judgeChallenges([
      {
        expected: unlike,
        fault: 'other fixture',
        observed: await comparedWith({ ...observation, fixtureSha256: 'b' }),
      },
      {
        expected: unlike,
        fault: 'other question, file added on the way or time zone',
        observed: await comparedWith({ ...observation, inputsSha256: 'b' }),
      },
      {
        expected: unlike,
        fault: 'other scenario',
        observed: await comparedWith({ ...observation, scenario: 'other' }),
      },
      { expected: unlike, fault: 'action left out', observed: await comparedWith({ ...observation, actions: [] }) },
      {
        expected: unlike,
        fault: 'action at another instant',
        observed: await comparedWith({
          ...observation,
          actions: [{ ...action, clock: { ...clock, at: '2026-07-15T10:00:00.001Z' } }],
        }),
      },
      {
        expected: { code: 'fault.not-applicable' },
        fault: 'deliberate fault that alters nothing',
        observed: await refusalOf(async () => {
          await Promise.resolve();
          return alterOnce('one two', 'three', 'four');
        }),
      },
    ]);
  },
};

export const h3 = definePacket(import.meta.path, [
  normalizations,
  referenceAgainstReference,
  permittedVariations,
  detectsMutations('H3.detects-quota-mutations', QUOTA_MUTATIONS),
  detectsMutations('H3.detects-report-mutations', REPORT_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H3.detects-refusal-mutations', REFUSAL_MUTATIONS, { isLeftOutOfFastRun: true }),
  rejectsUnlikeInputs,
]);
