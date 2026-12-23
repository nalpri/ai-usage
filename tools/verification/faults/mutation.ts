import type { Rejection } from '../checks';
import type { Reason } from '../replay/comparison';
import type { Fault } from '../replay/faults';
import type { Scenario } from '../replay/replay';

type ParityReason = Exclude<Reason, 'invariant'>;

/** One deliberate fault, and exactly what must reject it: nothing less, and nothing beside. */
export interface Mutation {
  readonly fault: Fault;
  readonly id: string;
  /** Cases of the scenario it breaks, without the scenario's name. */
  readonly invariants: readonly string[];
  /** Actions in which it leaves the reference, by what differs. */
  readonly parity: Readonly<Partial<Record<ParityReason, readonly string[]>>>;
  readonly scenario: Scenario;
}

export const rejectionsExpectedOf = ({ invariants, parity, scenario }: Mutation): Rejection[] => [
  ...invariants.map((name) => ({ code: 'invariant', identity: `${scenario.id}/${name}` })),
  ...Object.entries(parity).flatMap(([code, actions]) =>
    actions.map((action) => ({ code, identity: `${scenario.id}/parity/${action}` })),
  ),
];
