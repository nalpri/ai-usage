import path from 'node:path';
import { type Check, type CheckContext, judgeChallenges } from '../checks';
import { concurrently } from '../concurrently';
import { type Mutation, rejectionsExpectedOf } from '../faults/mutation';
import type { ReferenceTree } from '../reference/materialize';
import type { Observation } from '../replay/action';
import { type Adapter, referenceAdapter } from '../replay/adapter';
import { compareObservations, type Discrepancy, rejectionsOf } from '../replay/comparison';
import { type Fault, withFault } from '../replay/faults';
import { replay, type Scenario } from '../replay/replay';
import type { HostTools } from '../sandbox/host-tools';
import type { ProductTree } from '../sandbox/namespace';

/** Sandboxes at once. Each one starts servers that a crowded machine would slow down past their time limits. */
export const AT_ONCE = 4;

export interface Implementation {
  readonly adapter: Adapter;
  readonly hostTools?: HostTools;
  readonly tree: ProductTree;
}

/** Runs scenarios for one check, each in a directory of its own. */
export const runnerOf = ({ temporaryDirectory }: Pick<CheckContext, 'temporaryDirectory'>) => {
  let runs = 0;
  return (scenario: Scenario, implementation: Implementation): Promise<Observation> => {
    runs += 1;
    return replay(scenario, { ...implementation, root: path.join(temporaryDirectory, `run-${runs}`) });
  };
};

/** One scenario on the reference and on another implementation. */
export interface Pair {
  readonly candidate: Observation;
  readonly reference: Observation;
  readonly scenario: Scenario;
}

/** Runs each scenario on what is right, once for all the others that share it, and on another implementation. */
export const runBeside = async (
  context: Pick<CheckContext, 'temporaryDirectory'>,
  reference: Implementation,
  others: readonly { readonly implementation: Implementation; readonly scenario: Scenario }[],
): Promise<Pair[]> => {
  const run = runnerOf(context);
  const scenarios = [...new Set(others.map(({ scenario }) => scenario))];
  const observations = await concurrently(
    [...scenarios.map((scenario) => ({ implementation: reference, scenario })), ...others],
    AT_ONCE,
    ({ implementation, scenario }) => run(scenario, implementation),
  );
  const references = new Map(scenarios.map((scenario, index) => [scenario, observations[index] as Observation]));
  return others.map(({ scenario }, index) => ({
    candidate: observations[scenarios.length + index] as Observation,
    reference: references.get(scenario) as Observation,
    scenario,
  }));
};

export const runBesideReference = (
  context: Pick<CheckContext, 'temporaryDirectory'>,
  tree: ReferenceTree,
  others: Parameters<typeof runBeside>[2],
): Promise<Pair[]> => runBeside(context, { adapter: referenceAdapter, tree }, others);

/** What each implementation does otherwise than the reference, in the order given. */
export const compareWithReference = async (
  ...parameters: Parameters<typeof runBesideReference>
): Promise<Discrepancy[][]> =>
  (await runBesideReference(...parameters)).map(({ candidate, reference, scenario }) =>
    compareObservations(scenario, reference, candidate),
  );

export const faulty = async (
  tree: ReferenceTree,
  faults: readonly { readonly fault: Fault; readonly scenario: Scenario }[],
) =>
  Promise.all(
    faults.map(async ({ fault, scenario }) => ({
      implementation: await withFault({ adapter: referenceAdapter, tree }, fault),
      scenario,
    })),
  );

/** Every fault is rejected by exactly what it breaks. One family of them shows a fast run that the detectors work. */
export const detectsMutations = (
  id: string,
  mutations: readonly Mutation[],
  options: Pick<Check, 'isLeftOutOfFastRun'> = {},
): Check => ({
  ...options,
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
