import path from 'node:path';
import { type Check, type CheckContext, type CheckReport, judgeChallenges } from '../checks';
import { concurrently } from '../concurrently';
import { type Mutation, rejectionsExpectedOf } from '../faults/mutation';
import type { ReferenceTree } from '../reference/materialize';
import { VerificationRefusal } from '../refusal';
import type { Observation } from '../replay/action';
import { type Adapter, referenceAdapter } from '../replay/adapter';
import { compareObservations, type Discrepancy, placesOf, rejectionsOf } from '../replay/comparison';
import { type Fault, withFault } from '../replay/faults';
import { REPLAY_TIMEOUT_MS, replay, type Scenario } from '../replay/replay';
import type { HostTools } from '../sandbox/host-tools';
import type { ProductTree } from '../sandbox/namespace';
import { shareCleanRun } from './clean-runs';

/** Sandboxes at once. Each one starts servers that a crowded machine would slow down past their time limits. */
export const AT_ONCE = 4;

export interface Implementation {
  readonly adapter: Adapter;
  readonly hostTools?: HostTools;
  readonly tree: ProductTree;
}

/**
 * How long a check of so many replays may take: as long as each of them may, for as many rounds as they need, and one
 * more for what the check does besides. A replay that hangs is therefore given up first, by the name of its scenario.
 */
export const timeoutFor = (replays: number): number => (1 + Math.ceil(replays / AT_ONCE)) * REPLAY_TIMEOUT_MS;

/** What a comparison is given. `replays` is how many it may make, which the deadline of its check follows. */
export interface Comparing extends Pick<CheckContext, 'temporaryDirectory'> {
  readonly replays: number;
}

/** A check that compares. It says how many replays it makes, and a comparison takes no context without that number. */
export const comparingCheck = ({
  replays,
  run,
  ...check
}: Omit<Check, 'run' | 'timeoutMs'> & {
  readonly replays: number;
  readonly run: (context: CheckContext & Comparing) => Promise<CheckReport>;
}): Check => ({ ...check, run: (context) => run({ ...context, replays }), timeoutMs: timeoutFor(replays) });

/** Runs scenarios for one check, each in a directory of its own. */
export const runnerOf = ({ temporaryDirectory }: Pick<CheckContext, 'temporaryDirectory'>) => {
  let runs = 0;
  return (scenario: Scenario, implementation: Implementation): Promise<Observation> => {
    runs += 1;
    const root = path.join(temporaryDirectory, `run-${runs}`);
    return shareCleanRun(implementation, scenario, () => replay(scenario, { ...implementation, root }));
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
  context: Comparing,
  reference: Implementation,
  others: readonly { readonly implementation: Implementation; readonly scenario: Scenario }[],
): Promise<Pair[]> => {
  const run = runnerOf(context);
  const scenarios = [...new Set(others.map(({ scenario }) => scenario))];
  if (scenarios.length + others.length > context.replays) {
    throw new VerificationRefusal('harness.undeclared-replays', 'A check makes more replays than its deadline is for.');
  }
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

/** The same beside the reference as it is pinned. */
export const runBesideReference = (
  context: Comparing,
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
): Check =>
  comparingCheck({
    ...options,
    faults: mutations.map((mutation) => mutation.id),
    id,
    kind: 'challenge',
    replays: 2 * mutations.length,
    run: async (context) => {
      const tree = await context.webTree();
      const discrepancies = await compareWithReference(context, tree, await faulty(tree, mutations));
      return judgeChallenges(
        mutations.map((mutation, index) => ({
          expected: rejectionsExpectedOf(mutation),
          fault: mutation.id,
          observed: rejectionsOf(discrepancies[index] ?? []),
          places: placesOf(discrepancies[index] ?? []),
        })),
      );
    },
  });
