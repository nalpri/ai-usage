import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { type Check, type CheckContext, failed, judgeChallenges, passed, refusalOf } from '../checks';
import { concurrently } from '../concurrently';
import { type Mutation, rejectionsExpectedOf } from '../faults/mutation';
import { QUOTA_MUTATIONS } from '../faults/quota';
import { REFUSAL_MUTATIONS } from '../faults/refusal';
import { REPORT_MUTATIONS } from '../faults/report';
import { VARIATIONS } from '../faults/variations';
import type { ReferenceTree } from '../reference/materialize';
import type { Observation } from '../replay/action';
import { type Adapter, referenceAdapter, relocatedAdapter } from '../replay/adapter';
import { alterOnce } from '../replay/alterations';
import { compareObservations, type Discrepancy, describeDiscrepancies, rejectionsOf } from '../replay/comparison';
import { type Fault, withFault } from '../replay/faults';
import { NORMALIZATIONS } from '../replay/normalizations';
import { replay, type Scenario } from '../replay/replay';
import type { ProductTree } from '../sandbox/namespace';
import { SCENARIOS } from '../scenarios/scenarios';
import { definePacket } from './define';

/** Sandboxes at once. Each one starts servers that a crowded machine would slow down past their time limits. */
const AT_ONCE = 4;

interface Implementation {
  readonly adapter: Adapter;
  readonly tree: ProductTree;
}

/** Runs scenarios for one check, each in a directory of its own. */
const runnerOf = ({ temporaryDirectory }: CheckContext) => {
  let runs = 0;
  return (scenario: Scenario, implementation: Implementation): Promise<Observation> => {
    runs += 1;
    return replay(scenario, { ...implementation, root: path.join(temporaryDirectory, `run-${runs}`) });
  };
};

/** Every scenario on the reference and on another implementation, and what they do differently. */
const compareWithReference = async (
  context: CheckContext,
  tree: ReferenceTree,
  others: readonly { readonly implementation: Implementation; readonly scenario: Scenario }[],
): Promise<Discrepancy[][]> => {
  const run = runnerOf(context);
  const scenarios = [...new Set(others.map(({ scenario }) => scenario))];
  const observations = await concurrently(
    [...scenarios.map((scenario) => ({ implementation: { adapter: referenceAdapter, tree }, scenario })), ...others],
    AT_ONCE,
    ({ implementation, scenario }) => run(scenario, implementation),
  );
  const references = new Map(scenarios.map((scenario, index) => [scenario, observations[index] as Observation]));
  return others.map(({ scenario }, index) =>
    compareObservations(
      scenario,
      references.get(scenario) as Observation,
      observations[scenarios.length + index] as Observation,
    ),
  );
};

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

const faulty = async (tree: ReferenceTree, faults: readonly { readonly fault: Fault; readonly scenario: Scenario }[]) =>
  Promise.all(
    faults.map(async ({ fault, scenario }) => ({
      implementation: await withFault({ adapter: referenceAdapter, tree }, fault),
      scenario,
    })),
  );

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
};

const detectsMutations = (id: string, mutations: readonly Mutation[]): Check => ({
  id,
  kind: 'challenge',
  run: async (context) => {
    const tree = await context.webTree();
    const discrepancies = await compareWithReference(context, tree, await faulty(tree, mutations));
    return judgeChallenges(
      mutations.map((mutation, index) => ({
        expected: rejectionsExpectedOf(mutation),
        fault: mutation.id,
        observed: rejectionsOf(discrepancies[index] ?? []),
      })),
    );
  },
});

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
      store: { exists: false, integrity: null, isPrivate: true, userVersion: null },
      stored: 'unchanged',
    } as const;
    const observation: Observation = {
      actions: [action],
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
  detectsMutations('H3.detects-report-mutations', REPORT_MUTATIONS),
  detectsMutations('H3.detects-refusal-mutations', REFUSAL_MUTATIONS),
  rejectsUnlikeInputs,
]);
