import { withDeadline } from '../deadline';
import { VerificationRefusal } from '../refusal';
import type { Observation } from '../replay/action';
import type { Adapter } from '../replay/adapter';
import type { ReplayOptions, Scenario } from '../replay/replay';
import type { ProductTree } from '../sandbox/namespace';

export type Replay = (scenario: Scenario, options: ReplayOptions) => Promise<Observation>;

/** Past this, one replay of one scenario is given up. It does not depend on how many others a check makes. */
export const REPLAY_TIMEOUT_MS = 120_000;

const EXPIRED = Symbol('expired');

/**
 * Observes the same implementation on the same scenario once, however many checks ask for it. The checks of one run
 * share the tree, which was verified once for all of them, so a replay found by its tree, its adapter and its scenario
 * was made from the same inputs. A run that came to nothing is not kept: the next check makes its own.
 */
export const observedOnce = (replay: Replay, timeoutMs = REPLAY_TIMEOUT_MS): Replay => {
  const observed = new WeakMap<ProductTree, WeakMap<Adapter, WeakMap<Scenario, Promise<Observation>>>>();
  const madeWith = ({ adapter, tree }: ReplayOptions): WeakMap<Scenario, Promise<Observation>> => {
    const byAdapter = observed.get(tree) ?? new WeakMap<Adapter, WeakMap<Scenario, Promise<Observation>>>();
    observed.set(tree, byAdapter);
    const byScenario = byAdapter.get(adapter) ?? new WeakMap<Scenario, Promise<Observation>>();
    byAdapter.set(adapter, byScenario);
    return byScenario;
  };
  const make: Replay = async (scenario, options) => {
    const observation = await withDeadline(replay(scenario, options), timeoutMs, EXPIRED);
    if (observation === EXPIRED) {
      throw new VerificationRefusal('harness.replay-timeout', `${scenario.id} did not end in ${timeoutMs / 1000} s.`);
    }
    return observation;
  };
  return async (scenario, options) => {
    const made = madeWith(options);
    const earlier = made.get(scenario);
    if (earlier !== undefined) {
      return earlier;
    }
    const making = make(scenario, options);
    made.set(scenario, making);
    try {
      return await making;
    } catch (error) {
      made.delete(scenario);
      throw error;
    }
  };
};
