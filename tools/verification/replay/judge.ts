import type { Rejection } from '../checks';
import { canonicalJson, type JsonValue, sha256 } from '../digest';
import type { Observation } from './action';
import { type Difference, differences } from './difference';
import type { Scenario } from './replay';

/** Differences shown for one case or one pair of runs. The first ones tell what went wrong. */
const SHOWN = 5;

/** Where two observations differ, whatever they were made on. What was exercised only repeats what the actions hold. */
export const observationDifferences = (left: Observation, right: Observation): Difference[] => {
  const [expected, observed] = [left, right].map(({ exercised: _, ...observation }) => observation);
  return differences(expected as unknown as JsonValue, observed as unknown as JsonValue);
};

const ACTION_PATH = /^\/actions\/(\d+)/;

/**
 * Two clean runs of one implementation must observe the same thing, failures included. One rejection per action that
 * differs, under the name the first run gives it, and one per other part.
 */
export const rejectDisagreement = (left: Observation, right: Observation): Rejection[] => {
  const nameOf = (path: string): string => {
    const index = ACTION_PATH.exec(path)?.[1];
    const action = index === undefined ? undefined : (left.actions[Number(index)] ?? right.actions[Number(index)]);
    return action?.name ?? path.slice(1);
  };
  const names = new Set(observationDifferences(left, right).map(({ path }) => nameOf(path)));
  return [...names].map((name) => ({ code: 'replay.runs-disagree', identity: `${left.scenario}/${name}` }));
};

export interface MissedCase {
  readonly differences: readonly Difference[];
  readonly id: string;
}

/** The cases whose projection is not what the harness holds the scenario to. */
export const missedCases = (scenario: Scenario, observation: Observation): MissedCase[] =>
  scenario.cases.flatMap(({ expected, id, project }) => {
    const found = differences(expected, project(observation));
    return found.length === 0 ? [] : [{ differences: found, id }];
  });

/** Each missed case as the rejection it is. */
export const rejectMissedCases = (scenario: Scenario, observation: Observation): Rejection[] =>
  missedCases(scenario, observation).map(({ id }) => ({ code: 'replay.unexpected-result', identity: id }));

/** Characters of one side shown as evidence. A whole store may stand where the other side has none. */
const SHOWN_LENGTH = 1000;

const shown = (value: JsonValue): JsonValue => {
  const text = canonicalJson(value);
  return text.length > SHOWN_LENGTH
    ? { length: text.length, sha256: sha256(text), start: text.slice(0, SHOWN_LENGTH) }
    : value;
};

/** A difference as evidence: the value of an absent side is left out. */
export const describeDifference = ({ expected, observed, path }: Difference): Readonly<Record<string, JsonValue>> => ({
  ...(expected === undefined ? {} : { expected: shown(expected) }),
  ...(observed === undefined ? {} : { observed: shown(observed) }),
  path,
});

export const describeDifferences = (found: readonly Difference[]): JsonValue =>
  found.slice(0, SHOWN).map(describeDifference);
