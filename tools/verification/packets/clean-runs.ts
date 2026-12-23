import { canonicalJson } from '../digest';
import type { Observation } from '../replay/action';
import { type Adapter, referenceAdapter, relocatedAdapter } from '../replay/adapter';
import type { ReplayOptions, Scenario } from '../replay/replay';
import type { ProductTree } from '../sandbox/namespace';

/** Where the reference itself runs. An implementation with a fault that is not in its source has another adapter. */
const CLEAN_ADAPTERS: readonly Adapter[] = [referenceAdapter, relocatedAdapter];

/** By scenario, then by the place and the time zone it runs in. */
type Runs = Map<Scenario, Map<string, Promise<Observation>>>;

/** By tree: one with an altered source is another, and a verification makes its own, so that nothing outlives it. */
const runsIn = new WeakMap<ProductTree, Runs>();

/**
 * What the reference did in a scenario, at one of its two places and in one time zone. A verification performs it once:
 * the checks that compare with it, the one that proves coverage and the one that repeats it all mean the same run. A
 * run of anything else is performed each time it is asked for.
 */
export const shareCleanRun = (
  { adapter, timeZone, tree }: Pick<ReplayOptions, 'adapter' | 'timeZone' | 'tree'>,
  scenario: Scenario,
  perform: () => Promise<Observation>,
): Promise<Observation> => {
  if (!CLEAN_ADAPTERS.includes(adapter)) {
    return perform();
  }
  const conditions = canonicalJson([CLEAN_ADAPTERS.indexOf(adapter), timeZone ?? null]);
  const runs: Runs = runsIn.get(tree) ?? new Map();
  runsIn.set(tree, runs);
  const ofScenario = runs.get(scenario) ?? new Map<string, Promise<Observation>>();
  runs.set(scenario, ofScenario);
  const shared = ofScenario.get(conditions);
  if (shared !== undefined) {
    return shared;
  }
  const run = perform();
  ofScenario.set(conditions, run);
  // One that came to nothing says nothing of the next one, which another check may ask for.
  run.catch(() => ofScenario.delete(conditions));
  return run;
};
