import { digestJson, type JsonValue } from '../digest';
import type { ReceiptIdentity } from '../register/records';
import type { Observation } from '../replay/action';
import { compareObservations, type Discrepancy } from '../replay/comparison';
import type { Scenario } from '../replay/replay';

/** What one comparison of one scenario showed, and what it rests on. It holds only while none of that moves. */
export interface ScenarioProof {
  /** Every case that was judged, with those that found nothing. */
  readonly cases: readonly string[];
  readonly discrepancies: readonly Discrepancy[];
  readonly exercised: readonly string[];
  readonly fixtureSha256: string;
  readonly identity: ReceiptIdentity;
  readonly scenario: string;
  /** Of all the rest. */
  readonly sha256: string;
}

const PARITY = '/parity/';

export const parityCaseOf = (scenario: string, action: string): string => `${scenario}${PARITY}${action}`;

export const isParityCase = (caseId: string): boolean => caseId.includes(PARITY);

/** Its digest catches a proof altered or cut short on the way, not a forger, who can compute it again. */
export const sealProof = (content: Omit<ScenarioProof, 'sha256'>): ScenarioProof => ({
  ...content,
  sha256: digestJson(content as unknown as JsonValue),
});

export const isSealed = ({ sha256, ...content }: ScenarioProof): boolean =>
  sha256 === digestJson(content as unknown as JsonValue);

export const proveScenario = (
  scenario: Scenario,
  identity: ReceiptIdentity,
  { candidate, reference }: { readonly candidate: Observation; readonly reference: Observation },
): ScenarioProof =>
  sealProof({
    cases: [
      ...scenario.cases.map(({ id }) => id),
      ...candidate.actions.map(({ name }) => parityCaseOf(scenario.id, name)),
    ],
    discrepancies: compareObservations(scenario, reference, candidate),
    exercised: candidate.exercised,
    fixtureSha256: candidate.fixtureSha256,
    identity,
    scenario: scenario.id,
  });
