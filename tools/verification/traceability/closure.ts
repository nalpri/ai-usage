import type { Rejection } from '../checks';
import { canonicalJson, digestJson, type JsonValue } from '../digest';
import type { Inventory } from '../reference/inventory';
import type { ReceiptIdentity } from '../register/records';
import { movedFields } from '../register/register';
import type { Scenario } from '../replay/replay';
import { SHARED_CASES } from '../scenarios/shared-cases';
import { type ApprovedChange, judgeByApprovals } from './approvals';
import { APPROVED_BEHAVIOURS, type ApprovedBehaviour, heldToByPort } from './approved-behaviours';
import { aspectsOf, type Count, type Obligations } from './obligations';
import { isParityCase, isSealed, parityCaseOf, type ScenarioProof } from './proof';

export interface CoverageInput {
  readonly approvals: readonly ApprovedChange[];
  /** What a proof made now would rest on. */
  readonly identity: ReceiptIdentity;
  readonly inventory: Inventory;
  readonly obligations: Obligations;
  readonly proofs: readonly ScenarioProof[];
  readonly scenarios: readonly Scenario[];
}

export interface Coverage {
  readonly counts: Readonly<Record<string, Count>>;
  /** None when everything is accounted for. What is pending is counted, and is no rejection. */
  readonly rejections: readonly Rejection[];
}

/** One thing that must be shown, and the cases said to show it. */
interface Claim {
  readonly evidence: readonly string[];
  readonly group: string;
  readonly identity: string;
  /** What the scenario of a case must have exercised. A behaviour names no operation. */
  readonly operation?: string;
}

const reject = (code: string, identity: string): Rejection => ({ code: `coverage.${code}`, identity });

const without = (left: Iterable<string>, right: ReadonlySet<string>): string[] =>
  [...left].filter((entry) => !right.has(entry));

const repeatedIn = (values: readonly string[]): string[] => [
  ...new Set(values.filter((value, index) => values.indexOf(value) !== index)),
];

const claimsOf = ({ behaviours, surfaces }: Obligations): Claim[] => [
  ...Object.entries(surfaces).flatMap(([surface, operations]) =>
    Object.entries(operations).flatMap(([id, { evidence }]) =>
      Object.entries(evidence).map(([aspect, cases]) => ({
        evidence: cases,
        group: surface,
        identity: `${surface}/${id}#${aspect}`,
        operation: `${surface}/${id}`,
      })),
    ),
  ),
  ...Object.entries(behaviours).map(([id, { evidence }]) => ({
    evidence,
    group: 'behaviours',
    identity: `behaviours/${id}`,
  })),
];

/** The inventory and the register name the same operations, and each one all that must be shown of it. */
const unlikeInventory = ({ surfaces }: Obligations, inventory: Inventory): Rejection[] => {
  const registered = Object.entries(surfaces).flatMap(([surface, operations]) =>
    Object.keys(operations).map((id) => `${surface}/${id}`),
  );
  const exposed = Object.entries(inventory.surfaces).flatMap(([surface, { items }]) =>
    items.map(({ id }) => `${surface}/${id}`),
  );
  const aspects = Object.entries(surfaces).flatMap(([surface, operations]) =>
    Object.entries(operations).flatMap(([id, { evidence }]) => {
      const owed = aspectsOf(surface, id);
      if (owed === undefined) {
        return [reject('surface-without-rule', surface)];
      }
      const required = new Set(owed);
      const named = new Set(Object.keys(evidence));
      return [
        ...without(required, named).map((aspect) => reject('aspect-missing', `${surface}/${id}#${aspect}`)),
        ...without(named, required).map((aspect) => reject('aspect-unknown', `${surface}/${id}#${aspect}`)),
      ];
    }),
  );
  return [
    ...without(exposed, new Set(registered)).map((operation) => reject('operation-missing', operation)),
    ...without(registered, new Set(exposed)).map((operation) => reject('operation-unknown', operation)),
    ...aspects,
  ];
};

const scenarioOf = (caseId: string): string => caseId.slice(0, caseId.indexOf('/'));

/** The comparisons a scenario leads to, by performing it on nothing at all. What needs an answer to go on is not known. */
const parityCasesOf = async ({ id, perform }: Scenario): Promise<string[]> => {
  const cases: string[] = [];
  const play = (name: string): Promise<JsonValue> => {
    cases.push(parityCaseOf(id, name));
    return Promise.resolve(null);
  };
  const nothing = () => Promise.resolve();
  const start = () => Promise.resolve({ close: nothing, kill: nothing });
  await perform({ configure: nothing, play, remove: nothing, start, write: nothing }).catch(() => undefined);
  return cases;
};

/** The cases a claim must rest on. What every scenario is held to alike supports a claim without needing one. */
const casesOwed = (scenarios: readonly Scenario[]): string[] =>
  scenarios
    .flatMap(({ cases }) => cases.map(({ id }) => id))
    .filter((id) => !SHARED_CASES.has(id.slice(id.indexOf('/') + 1)));

/** A scenario names its cases after itself, once each, and leaves out none that every scenario is held to. */
const unsoundCases = (scenarios: readonly Scenario[]): Rejection[] => {
  const declared = scenarios.flatMap(({ cases, id }) => cases.map((entry) => ({ caseId: entry.id, scenario: id })));
  const shared = scenarios.flatMap(({ id }) => [...SHARED_CASES].map((name) => `${id}/${name}`));
  const names = declared.map(({ caseId }) => caseId);
  return [
    ...repeatedIn(names).map((caseId) => reject('case-repeated', caseId)),
    ...declared
      .filter(({ caseId, scenario }) => scenarioOf(caseId) !== scenario)
      .map(({ caseId }) => reject('case-misnamed', caseId)),
    ...without(shared, new Set(names)).map((caseId) => reject('shared-case-missing', caseId)),
  ];
};

/** An approval stands beside a case that goes on holding the implementation, and is there once. */
const unsoundApprovals = (approvals: readonly ApprovedChange[], scenarios: readonly Scenario[]): Rejection[] => {
  const cases = new Set(casesOwed(scenarios));
  return [
    ...approvals
      .filter(
        ({ caseId, regressionCase }) => !cases.has(regressionCase) || scenarioOf(regressionCase) !== scenarioOf(caseId),
      )
      .map(({ id }) => reject('approval-without-a-case', id)),
    ...repeatedIn(approvals.map(({ id }) => id)).map((id) => reject('approval-repeated', id)),
  ];
};

/** What a scenario holds a port alone to was decided, and what was decided is held by the scenario it names. */
const unsoundDecisions = (
  behaviours: readonly Pick<ApprovedBehaviour, 'cases'>[],
  scenarios: readonly Scenario[],
): Rejection[] => {
  const decided = behaviours.flatMap(({ cases }) => cases);
  const held = scenarios.flatMap(({ portCases = [] }) => portCases.map(({ id }) => id));
  return [
    ...without(held, new Set(decided)).map((caseId) => reject('case-undecided', caseId)),
    ...without(decided, new Set(held)).map((caseId) => reject('decision-without-a-case', caseId)),
  ];
};

/** An approval excuses a difference in an action. One that no scenario performs would never be missed. */
const approvalsOfNothing = async (
  approvals: readonly ApprovedChange[],
  scenarios: readonly Scenario[],
): Promise<Rejection[]> => {
  const approved = new Set(approvals.map(({ caseId }) => scenarioOf(caseId)));
  const named = await Promise.all(scenarios.filter(({ id }) => approved.has(id)).map(parityCasesOf));
  const compared = new Set(named.flat());
  return approvals.filter(({ caseId }) => !compared.has(caseId)).map(({ id }) => reject('approval-of-nothing', id));
};

/**
 * Why a verdict about a port would rest on nothing, whatever was observed of it: a scenario that states too little, a
 * decision that no case holds, an approval that excuses a difference without anything beside it. Every scenario there
 * is must be given, whichever of them are judged.
 */
export const unsoundExpectations = async (
  { approvals, scenarios }: Pick<CoverageInput, 'approvals' | 'scenarios'>,
  behaviours: readonly Pick<ApprovedBehaviour, 'cases'>[] = APPROVED_BEHAVIOURS,
): Promise<Rejection[]> => [
  ...unsoundCases(scenarios.map(heldToByPort)),
  ...unsoundDecisions(behaviours, scenarios),
  ...unsoundApprovals(approvals, scenarios),
  ...(await approvalsOfNothing(approvals, scenarios)),
];

const countsOf = (claims: readonly Claim[], scenarios: readonly Scenario[]): Record<string, Count> => {
  const counts: Record<string, { covered: number; pending: number }> = {
    cases: { covered: casesOwed(scenarios).length, pending: 0 },
  };
  for (const { evidence, group } of claims) {
    const count = counts[group] ?? { covered: 0, pending: 0 };
    count[evidence.length === 0 ? 'pending' : 'covered'] += 1;
    counts[group] = count;
  }
  return counts;
};

const miscounted = (written: Obligations['counts'], counted: Obligations['counts']): Rejection[] =>
  [...new Set([...Object.keys(written), ...Object.keys(counted)])]
    .filter((group) => canonicalJson(written[group] ?? null) !== canonicalJson(counted[group] ?? null))
    .map((group) => reject('count-changed', group));

/** Each scenario has one whole and current proof, and no proof stands for anything else. */
const unsoundProofs = ({ identity, proofs, scenarios }: CoverageInput): Rejection[] => {
  const known = new Map(scenarios.map((scenario) => [scenario.id, scenario]));
  const proven = proofs.map(({ scenario }) => scenario);
  return [
    ...without(known.keys(), new Set(proven)).map((scenario) => reject('proof-missing', scenario)),
    ...without(proven, new Set(known.keys())).map((scenario) => reject('proof-unknown', scenario)),
    ...repeatedIn(proven).map((scenario) => reject('proof-repeated', scenario)),
    ...proofs.flatMap((proof) => {
      const scenario = known.get(proof.scenario);
      if (scenario === undefined) {
        return [];
      }
      if (!isSealed(proof)) {
        return [reject('proof-altered', proof.scenario)];
      }
      const moved = [
        ...movedFields(proof.identity, identity),
        ...(proof.fixtureSha256 === digestJson(scenario.fixture as unknown as JsonValue) ? [] : ['fixtureSha256']),
      ];
      const judged = new Set(proof.cases);
      return [
        ...moved.map((field) => reject('proof-stale', `${proof.scenario}: ${field}`)),
        ...without(
          scenario.cases.map(({ id }) => id),
          judged,
        ).map((caseId) => reject('case-unproven', caseId)),
      ];
    }),
  ];
};

/** What each claim rests on exists, and the scenario behind it asked for the operation. */
const unfoundedClaims = (claims: readonly Claim[], { proofs, scenarios }: CoverageInput): Rejection[] => {
  const declared = scenarios.flatMap(({ cases }) => cases.map(({ id }) => id));
  const compared = proofs.flatMap(({ cases }) => cases.filter(isParityCase));
  const known = new Set([...declared, ...compared]);
  const exercised = new Map(proofs.map((proof) => [proof.scenario, new Set(proof.exercised)]));
  const unproven = new Set(
    without(
      scenarios.map(({ id }) => id),
      new Set(exercised.keys()),
    ),
  );
  const claimed = new Set(claims.flatMap(({ evidence }) => evidence));
  return [
    ...without(casesOwed(scenarios), claimed).map((caseId) => reject('case-unclaimed', caseId)),
    ...claims.flatMap(({ evidence, identity, operation }) => {
      // Without its proof nothing is known of a comparison, and the missing proof is a rejection of its own.
      const missing = evidence.filter(
        (caseId) => !(known.has(caseId) || (isParityCase(caseId) && unproven.has(scenarioOf(caseId)))),
      );
      if (missing.length > 0) {
        return missing.map((caseId) => reject('case-unknown', caseId));
      }
      const asked = evidence
        .map((caseId) => exercised.get(scenarioOf(caseId)))
        .filter((operations) => operations !== undefined);
      const isAsked =
        operation === undefined || asked.every((operations) => operations.has(operation) || operations.has(identity));
      return isAsked ? [] : [reject('not-exercised', identity)];
    }),
  ];
};

/** Every difference that nobody decided, and every decision that no longer describes a difference. */
const undecided = ({ approvals, proofs, scenarios }: CoverageInput): Rejection[] => {
  const { open, unused } = judgeByApprovals(
    proofs.flatMap(({ discrepancies }) => discrepancies),
    approvals,
  );
  const failed = open.map(({ caseId, reason }) =>
    reason === 'invariant' ? reject('case-failed', caseId) : reject('difference-unapproved', `${reason} ${caseId}`),
  );
  return [
    ...failed,
    ...unused.map(({ id }) => reject('approval-unused', id)),
    ...unsoundApprovals(approvals, scenarios),
  ];
};

/**
 * Joins what the application exposes to what holds an implementation to it, in both directions: every operation is
 * registered, every case is claimed, every claim has a case that ran, and every proof is whole, current and agreed.
 */
export const closeCoverage = (input: CoverageInput): Coverage => {
  const claims = claimsOf(input.obligations);
  const counts = countsOf(claims, input.scenarios);
  const found = [
    ...(input.obligations.referenceCommit === input.inventory.commit
      ? []
      : [reject('other-reference', input.obligations.referenceCommit)]),
    ...unlikeInventory(input.obligations, input.inventory),
    ...miscounted(input.obligations.counts, counts),
    ...unsoundCases(input.scenarios),
    ...unsoundProofs(input),
    ...unfoundedClaims(claims, input),
    ...undecided(input),
  ];
  // One case may be claimed or differ at many places: it is rejected once.
  return { counts, rejections: [...new Map(found.map((entry) => [canonicalJson(entry), entry])).values()] };
};
