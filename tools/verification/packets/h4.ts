import { lstat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type Check, type CheckContext, failed, judgeChallenges, passed, refusalOf } from '../checks';
import { loadApprovals } from '../coverage/approvals';
import { type Coverage, type CoverageInput, closeCoverage } from '../coverage/closure';
import { loadObligations, type Obligations } from '../coverage/obligations';
import { proveScenario, sealProof } from '../coverage/proof';
import { digestJson, type JsonValue } from '../digest';
import { COVERAGE_GAPS, withApprovedDifference } from '../faults/coverage';
import { STORE_MUTATIONS } from '../faults/store';
import { loadRegisteredInventory } from '../reference/inventory-check';
import { VerificationRefusal } from '../refusal';
import { relocatedAdapter } from '../replay/adapter';
import { SCENARIOS } from '../scenarios/scenarios';
import { storeInterruptedWrite } from '../scenarios/store-interrupted-write';
import { storeMissing } from '../scenarios/store-missing';
import { detectsMutations, runBesideReference } from './comparisons';
import { definePacket } from './define';
import { scenarioCheck } from './scenario-check';

/** Rejections shown as evidence. */
const SHOWN = 10;

const totalOf = ({ counts }: Coverage, of: 'covered' | 'pending'): number =>
  Object.values(counts).reduce((total, count) => total + count[of], 0);

/** The behaviours whose deciding file the reference does not have. */
const withoutSource = async ({ behaviours }: Obligations, tree: string): Promise<string[]> => {
  const found = await Promise.all(
    Object.entries(behaviours).map(async ([id, { source }]) => {
      const stats = await lstat(path.join(tree, source)).catch(() => undefined);
      return stats?.isFile() === true ? [] : [id];
    }),
  );
  return found.flat();
};

/** What the register, the scenarios and the inventory say today, without a proof. */
const loadCoverage = async ({ identity }: CheckContext): Promise<Omit<CoverageInput, 'proofs'>> => ({
  approvals: await loadApprovals(),
  identity,
  inventory: await loadRegisteredInventory(),
  obligations: await loadObligations(),
  scenarios: SCENARIOS,
});

const closedCoverage: Check = {
  id: 'H4.closed-coverage',
  kind: 'requirement',
  run: async (context) => {
    const tree = await context.webTree();
    const input = await loadCoverage(context);
    const missing = await withoutSource(input.obligations, tree.directory);
    if (missing.length > 0) {
      return failed('coverage.source-missing', { behaviours: missing });
    }
    const others = SCENARIOS.map((scenario) => ({ implementation: { adapter: relocatedAdapter, tree }, scenario }));
    const pairs = await runBesideReference(context, tree, others);
    const proofs = pairs.map(({ scenario, ...pair }) => proveScenario(scenario, context.identity, pair));
    const coverage = closeCoverage({ ...input, proofs });
    return coverage.rejections.length === 0
      ? {
          ...passed('coverage.closed', {
            counts: coverage.counts as unknown as JsonValue,
            covered: totalOf(coverage, 'covered'),
            pending: totalOf(coverage, 'pending'),
            proofs: Object.fromEntries(
              proofs.map(({ cases, scenario, sha256 }) => [scenario, { cases: cases.length, sha256 }]),
            ),
          }),
          approvedDifferences: input.approvals.map(({ id }) => id),
        }
      : failed('coverage.open', {
          found: coverage.rejections.length,
          rejections: coverage.rejections.slice(0, SHOWN).map((rejection) => ({ ...rejection })),
        });
  },
};

/** The register as if every scenario had just run and agreed: what a gap is then opened in. */
const assumeProofs = (input: Omit<CoverageInput, 'proofs'>): CoverageInput => {
  const claims = Object.entries(input.obligations.surfaces).flatMap(([surface, operations]) =>
    Object.entries(operations).flatMap(([id, { evidence }]) =>
      Object.values(evidence).flatMap((cases) => cases.map((caseId) => ({ caseId, operation: `${surface}/${id}` }))),
    ),
  );
  const proofs = input.scenarios.map(({ cases, fixture, id }) => {
    const own = claims.filter(({ caseId }) => caseId.startsWith(`${id}/`));
    return sealProof({
      cases: [...new Set([...cases.map((declared) => declared.id), ...own.map(({ caseId }) => caseId)])],
      discrepancies: [],
      exercised: own.map(({ operation }) => operation),
      fixtureSha256: digestJson(fixture),
      identity: input.identity,
      scenario: id,
    });
  });
  return { ...input, proofs };
};

const detectsCoverageGaps: Check = {
  id: 'H4.detects-coverage-gaps',
  kind: 'challenge',
  run: async (context) => {
    // The gaps are opened in the register of today, so one that is already open is no control at all.
    const closed = assumeProofs({ ...(await loadCoverage(context)), approvals: [] });
    for (const input of [closed, withApprovedDifference(closed)]) {
      const [open] = closeCoverage(input).rejections;
      if (open !== undefined) {
        throw new VerificationRefusal('coverage.already-open', `The register is open: ${open.code} ${open.identity}.`);
      }
    }
    return judgeChallenges(
      COVERAGE_GAPS.map(({ expected, id, open }) => ({
        expected,
        fault: id,
        observed: closeCoverage(open(closed)).rejections,
      })),
    );
  },
};

const rejectsInvalidRecords: Check = {
  id: 'H4.rejects-invalid-records',
  kind: 'challenge',
  run: async ({ temporaryDirectory }) => {
    const written = async (name: string, text: string): Promise<string> => {
      const file = path.join(temporaryDirectory, `${name}.json`);
      await writeFile(file, text);
      return file;
    };
    const register = await loadObligations();
    const change = {
      caseId: 'quota.provider-poll/feed',
      decision: 'docs/adr/0000',
      id: 'a',
      path: '/provider',
      rationale: 'None',
      regressionCase: 'quota.provider-poll/feed',
    };
    const approving = (more: Readonly<Record<string, JsonValue>>) =>
      JSON.stringify({ changes: [{ ...change, ...more }], version: 1 });
    const invalidRegister = { code: 'coverage.invalid-obligations' };
    const invalidApprovals = { code: 'coverage.invalid-approvals' };
    const registerOf = async (name: string, text: string) => {
      const file = await written(name, text);
      return refusalOf(() => loadObligations(file));
    };
    const approvalsOf = async (name: string, text: string) => {
      const file = await written(name, text);
      return refusalOf(() => loadApprovals(file));
    };
    return judgeChallenges([
      {
        expected: invalidRegister,
        fault: 'operation registered twice',
        observed: await registerOf(
          'twice',
          JSON.stringify(register).replace(
            '"quota.history":',
            '"quota.history":{"evidence":{},"packet":"Q"},"quota.history":',
          ),
        ),
      },
      {
        expected: invalidRegister,
        fault: 'owner that is no packet of the port',
        observed: await registerOf('owner', JSON.stringify(register).replace('"packet":"Q"', '"packet":"none"')),
      },
      {
        expected: invalidRegister,
        fault: 'property nobody reads',
        observed: await registerOf('property', JSON.stringify({ ...register, waived: ['web.page'] })),
      },
      {
        expected: invalidApprovals,
        fault: 'fact of a scenario approved away',
        observed: await approvalsOf('fact', approving({ reason: 'invariant' })),
      },
      {
        expected: invalidApprovals,
        fault: 'approval of whatever is found',
        observed: await approvalsOf('any', approving({ any: true, reason: 'parity.result' })),
      },
    ]);
  },
};

export const h4 = definePacket(import.meta.path, [
  scenarioCheck('H4', storeInterruptedWrite),
  scenarioCheck('H4', storeMissing),
  detectsMutations('H4.detects-store-mutations', STORE_MUTATIONS),
  closedCoverage,
  detectsCoverageGaps,
  rejectsInvalidRecords,
]);
