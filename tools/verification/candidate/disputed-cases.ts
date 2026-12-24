import type { JsonValue } from '../digest';
import type { Observation } from '../replay/action';
import { differences } from '../replay/difference';
import { projected } from '../replay/judge';
import type { Scenario } from '../replay/replay';
import { parityCaseOf } from '../traceability/proof';

/** What was done and on what, as opposed to what came of it. */
const conditionsOf = ({ actions, fixtureSha256, inputsSha256, scenario }: Observation): JsonValue => ({
  fixtureSha256,
  inputsSha256,
  scenario,
  steps: actions.map(({ clock, name }) => ({ clock: { ...clock }, name })),
});

const differ = (left: unknown, right: unknown): boolean =>
  differences(left as JsonValue, right as JsonValue).length > 0;

/**
 * The cases that two runs of one implementation answer differently: neither answer is that of the implementation. All
 * the others can still be compared. Runs that did not take the same steps on the same inputs have no case in common.
 */
export const disputedCases = (scenario: Scenario, left: Observation, right: Observation): string[] => {
  const isComparable = !differ(conditionsOf(left), conditionsOf(right));
  const stated = scenario.cases.filter((one) => !isComparable || differ(projected(one, left), projected(one, right)));
  const actions = left.actions.filter((action, index) => !isComparable || differ(action, right.actions[index]));
  // An action that only one of them performed is in dispute as well, whichever it was.
  const names = new Set([...actions, ...(isComparable ? [] : right.actions)].map(({ name }) => name));
  return [...stated.map(({ id }) => id), ...[...names].map((name) => parityCaseOf(scenario.id, name))];
};
