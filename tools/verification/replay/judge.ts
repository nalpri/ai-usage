import type { Rejection } from '../checks';
import type { JsonValue } from '../digest';
import type { Observation } from './action';
import { type Difference, differences } from './difference';
import type { Scenario } from './replay';

/** Differences shown for one case or one pair of runs. The first ones tell what went wrong. */
const SHOWN = 5;

/** Where two observations differ, whatever they were made on. */
export const observationDifferences = (left: Observation, right: Observation): Difference[] =>
  differences(left as unknown as JsonValue, right as unknown as JsonValue);

/** Two clean runs of one implementation must observe the same thing, failures included. */
export const rejectDisagreement = (left: Observation, right: Observation): Rejection[] =>
  observationDifferences(left, right).length === 0 ? [] : [{ code: 'replay.runs-disagree', identity: left.scenario }];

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

/** Differences as evidence: the value of an absent side is left out. */
export const describeDifferences = (found: readonly Difference[]): JsonValue =>
  found.slice(0, SHOWN).map(({ expected, observed, path }) => ({
    ...(expected === undefined ? {} : { expected }),
    ...(observed === undefined ? {} : { observed }),
    path,
  }));
