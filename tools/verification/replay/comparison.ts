import type { Rejection } from '../checks';
import type { JsonValue } from '../digest';
import { VerificationRefusal } from '../refusal';
import type { ActionRecord, Observation } from './action';
import { withCorrespondingIdentifiers } from './correspondence';
import { type Difference, differences } from './difference';
import { type FileRecord, isPrivateFile } from './files';
import { describeDifference, missedCases } from './judge';
import type { Scenario } from './replay';
import { withRowsInOrder } from './store-content';

/** `invariant`: a fact the scenario states on its own. `parity.*`: the two implementations do not do the same. */
export type Reason =
  | 'invariant'
  | 'parity.calls'
  | 'parity.files'
  | 'parity.left-running'
  | 'parity.result'
  | 'parity.stored';

/** One smallest differing part, under an identifier that names the same case in every run. */
export interface Discrepancy extends Difference {
  readonly caseId: string;
  readonly reason: Reason;
}

/** Two implementations need not keep the same private files. Two runs of one implementation do. */
export const comparedFiles = (files: readonly FileRecord[]): FileRecord[] =>
  files.filter((file) => !isPrivateFile(file));

type ComparedParts = Readonly<Record<Exclude<Reason, 'invariant'>, JsonValue>>;

/** Everything of one action that is compared, by the reason a difference in it is given. */
const partsOf = ({ calls, files, leftRunning, result, store, stored, written = null }: ActionRecord): ComparedParts =>
  ({
    'parity.calls': calls,
    'parity.files': comparedFiles(files),
    'parity.left-running': leftRunning,
    'parity.result': result,
    'parity.stored': { stored, store, written },
  }) as unknown as ComparedParts;

const withStoredRowsInOrder = (parts: ComparedParts): ComparedParts => {
  const stored = parts['parity.stored'] as { readonly written: JsonValue };
  return { ...parts, 'parity.stored': { ...stored, written: withRowsInOrder(stored.written) } };
};

const assertComparable = (reference: Observation, candidate: Observation): void => {
  const [one, other] = [reference, candidate].map(({ actions, fixtureSha256, inputsSha256, scenario }) =>
    JSON.stringify([
      scenario,
      fixtureSha256,
      inputsSha256,
      actions.map(({ clock, name }) => [name, clock.at, clock.mode]),
    ]),
  );
  if (one !== other) {
    throw new VerificationRefusal('comparison.inputs-differ', 'Two observations of different inputs were compared.');
  }
};

/**
 * Everything the candidate does otherwise than the reference, and every fact of the scenario it misses. The second
 * list does not depend on the reference: two implementations that share a fault still miss it.
 */
export const compareObservations = (
  scenario: Scenario,
  reference: Observation,
  candidate: Observation,
): Discrepancy[] => {
  assertComparable(reference, candidate);
  const parts = reference.actions.map(partsOf);
  const renamed = withCorrespondingIdentifiers(parts, candidate.actions.map(partsOf)) as unknown as ComparedParts[];
  // Named otherwise, a row may have another place.
  const [expected, observed] = [parts, renamed].map((actions) => actions.map(withStoredRowsInOrder)) as [
    ComparedParts[],
    ComparedParts[],
  ];
  const parity = reference.actions.flatMap(({ name }, index) =>
    Object.entries(expected[index] ?? {}).flatMap(([reason, part]) =>
      differences(part, observed[index]?.[reason as keyof ComparedParts]).map((difference) => ({
        ...difference,
        caseId: `${scenario.id}/parity/${name}`,
        reason: reason as Reason,
      })),
    ),
  );
  const invariants = missedCases(scenario, candidate).flatMap(({ differences: found, id }) =>
    found.map((difference) => ({ ...difference, caseId: id, reason: 'invariant' as const })),
  );
  return [...invariants, ...parity];
};

/** Each failed case once per reason. */
export const rejectionsOf = (discrepancies: readonly Discrepancy[]): Rejection[] => {
  const named = new Map(discrepancies.map(({ caseId, reason }) => [`${reason} ${caseId}`, { caseId, reason }]));
  return [...named.values()].map(({ caseId, reason }) => ({ code: reason, identity: caseId }));
};

/** Where each rejection differs first. Its values stay out: a report is kept, and a place is enough to go on. */
export const placesOf = (discrepancies: readonly Discrepancy[]): { readonly [rejection: string]: string } =>
  Object.fromEntries(discrepancies.toReversed().map(({ caseId, path, reason }) => [`${reason} ${caseId}`, path]));

/** Discrepancies shown as evidence. The first ones tell what went wrong. */
const SHOWN = 5;

export const describeDiscrepancies = (discrepancies: readonly Discrepancy[]): JsonValue =>
  discrepancies.slice(0, SHOWN).map(({ caseId, reason, ...difference }) => ({
    caseId,
    reason,
    ...describeDifference(difference),
  }));
