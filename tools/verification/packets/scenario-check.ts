import path from 'node:path';
import { type Check, type CheckContext, failed, passed } from '../checks';
import { referenceAdapter } from '../replay/adapter';
import { describeDifferences, missedCases, observationDifferences } from '../replay/judge';
import { type ReplayOptions, replay, type Scenario } from '../replay/replay';
import type { ProductTree } from '../sandbox/namespace';

/** The reference in a directory of its own. */
export const referenceRun = ({ temporaryDirectory }: CheckContext, name: string, tree: ProductTree): ReplayOptions => ({
  adapter: referenceAdapter,
  root: path.join(temporaryDirectory, name),
  tree,
});

/** Two clean runs at once: they must agree with each other, then with what the scenario expects. */
export const scenarioCheck = (packet: string, scenario: Scenario): Check => ({
  id: `${packet}.${scenario.id.replaceAll('.', '-')}`,
  kind: 'requirement',
  run: async (context) => {
    const tree = await context.webTree();
    const [first, second] = await Promise.all([
      replay(scenario, referenceRun(context, 'first', tree)),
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
});
