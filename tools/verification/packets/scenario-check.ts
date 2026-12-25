import path from 'node:path';
import { type Check, type CheckContext, failed, passed } from '../checks';
import { referenceAdapter } from '../replay/adapter';
import { describeDifferences, missedCases, observationDifferences } from '../replay/judge';
import { type ReplayOptions, replay, type Scenario } from '../replay/replay';
import type { ProductTree } from '../sandbox/namespace';
import { shareCleanRun } from './clean-runs';

/** Dependencies, then a production build: only for the first check that needs them on a machine that has neither. */
export const FIRST_BUILD_TIMEOUT_MS = 900_000;

/** The reference in a directory of its own. */
export const referenceRun = ({ temporaryDirectory }: CheckContext, name: string, tree: ProductTree): ReplayOptions => ({
  adapter: referenceAdapter,
  root: path.join(temporaryDirectory, name),
  tree,
});

/**
 * Two clean runs: they must agree with each other, then with what the scenario expects. The first one is the run that
 * the other checks of this verification compare with. The second is this check's own. A replay that hangs is given up
 * by its own limit.
 */
export const scenarioCheck = (packet: string, scenario: Scenario): Check => ({
  id: `${packet}.${scenario.id.replaceAll('.', '-')}`,
  kind: 'requirement',
  run: async (context) => {
    const tree = await context.webTree();
    const [first, second] = await Promise.all([
      shareCleanRun({ adapter: referenceAdapter, tree }, scenario, () =>
        replay(scenario, referenceRun(context, 'first', tree)),
      ),
      replay(scenario, referenceRun(context, 'second', tree)),
    ]);
    const disagreements = observationDifferences(first, second);
    if (disagreements.length > 0) {
      return failed('replay.runs-disagree', { differences: describeDifferences(disagreements) });
    }
    const [missed] = missedCases(scenario, first);
    if (missed !== undefined) {
      return failed('replay.unexpected-result', {
        case: missed.id,
        differences: describeDifferences(missed.differences),
      });
    }
    return passed('replay.agrees', {
      actions: first.actions.length,
      cases: scenario.cases.map(({ id }) => id),
      fixtureSha256: first.fixtureSha256,
    });
  },
  scenario: scenario.id,
  timeoutMs: FIRST_BUILD_TIMEOUT_MS,
});
