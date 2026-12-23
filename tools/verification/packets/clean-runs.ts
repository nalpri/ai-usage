import type { Observation } from '../replay/action';
import { type Adapter, referenceAdapter, relocatedAdapter } from '../replay/adapter';
import type { Scenario } from '../replay/replay';
import type { ProductTree } from '../sandbox/namespace';

/** Where the reference itself runs. An implementation with a fault that is not in its source has another adapter. */
const CLEAN_ADAPTERS: ReadonlySet<Adapter> = new Set([referenceAdapter, relocatedAdapter]);

type Runs = Map<Adapter, Map<Scenario, Promise<Observation>>>;

/** By tree: one with an altered source is another, and a verification makes its own, so that nothing outlives it. */
const runsIn = new WeakMap<ProductTree, Runs>();

/**
 * What the reference did in a scenario, at one of its two places. A verification performs it once: the checks that
 * compare with it, the one that proves coverage and the one that repeats it all mean the same run. A run of anything
 * else is performed each time it is asked for.
 */
export const shareCleanRun = (
  { adapter, tree }: { readonly adapter: Adapter; readonly tree: ProductTree },
  scenario: Scenario,
  perform: () => Promise<Observation>,
): Promise<Observation> => {
  if (!CLEAN_ADAPTERS.has(adapter)) {
    return perform();
  }
  const runs: Runs = runsIn.get(tree) ?? new Map();
  runsIn.set(tree, runs);
  const ofAdapter = runs.get(adapter) ?? new Map<Scenario, Promise<Observation>>();
  runs.set(adapter, ofAdapter);
  const shared = ofAdapter.get(scenario);
  if (shared !== undefined) {
    return shared;
  }
  const run = perform();
  ofAdapter.set(scenario, run);
  // One that came to nothing says nothing of the next one, which another check may ask for.
  run.catch(() => ofAdapter.delete(scenario));
  return run;
};
