import { withDeadline } from '../deadline';
import { VerificationRefusal } from '../refusal';
import type { Observation } from '../replay/action';
import type { ReplayOptions, Scenario } from '../replay/replay';

export type Replay = (scenario: Scenario, options: ReplayOptions) => Promise<Observation>;

/** Past this, one replay of one scenario is given up. It does not depend on how many others a check makes. */
export const REPLAY_TIMEOUT_MS = 120_000;

const EXPIRED = Symbol('expired');

/** The same replay, given up past its deadline by the name of its scenario. */
export const inTime =
  (replay: Replay, timeoutMs = REPLAY_TIMEOUT_MS): Replay =>
  async (scenario, options) => {
    const observation = await withDeadline(replay(scenario, options), timeoutMs, EXPIRED);
    if (observation === EXPIRED) {
      throw new VerificationRefusal('harness.replay-timeout', `${scenario.id} did not end in ${timeoutMs / 1000} s.`);
    }
    return observation;
  };
