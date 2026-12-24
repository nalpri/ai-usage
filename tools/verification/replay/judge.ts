import type { Rejection } from '../checks';
import { canonicalJson, type JsonValue, sha256 } from '../digest';
import { errorMessage } from '../refusal';
import type { Observation } from './action';
import { type Difference, differences } from './difference';
import type { Scenario } from './replay';

/** Differences shown for one case or one pair of runs. The first ones tell what went wrong. */
const SHOWN = 5;

/**
 * Where two observations differ, whatever they were made on. What was exercised only repeats what the actions hold, and
 * a slow log tells how busy the machine was.
 */
export const observationDifferences = (left: Observation, right: Observation): Difference[] => {
  const [expected, observed] = [left, right].map(({ exercised: _, slowLogs: __, ...observation }) => observation);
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

/**
 * Whether an error says that a value has another shape than whoever read it took for granted. Every scenario reads the
 * answers of the reference, so what cannot be read in the same way is another answer. Any other error is a failure of
 * the harness.
 */
export const isMisreading = (error: unknown): error is Error =>
  error instanceof TypeError || error instanceof RangeError || error instanceof SyntaxError;

/** What a stated case reads from an observation. An answer that it cannot read is a finding as well. */
export const projected = ({ project }: Scenario['cases'][number], observation: Observation): JsonValue => {
  try {
    return project(observation);
  } catch (error) {
    if (isMisreading(error)) {
      return { unreadable: errorMessage(error) };
    }
    throw error;
  }
};

/** The cases whose projection is not what the harness holds the scenario to, or cannot even be made. */
export const missedCases = (scenario: Scenario, observation: Observation): MissedCase[] =>
  scenario.cases.flatMap((stated) => {
    const found = differences(stated.expected, projected(stated, observation));
    return found.length === 0 ? [] : [{ differences: found, id: stated.id }];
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
