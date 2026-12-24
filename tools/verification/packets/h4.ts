import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type Check, type CheckContext, failed, judgeChallenges, passed, type Rejection, refusalOf } from '../checks';
import { digestJson, type JsonValue } from '../digest';
import { COVERAGE_GAPS, withApprovedDifference } from '../faults/coverage';
import { STORE_MUTATIONS } from '../faults/store';
import { loadRegisteredInventory } from '../reference/inventory-check';
import { VerificationRefusal } from '../refusal';
import { relocatedAdapter } from '../replay/adapter';
import { hostToolEnvironment, requireCommand } from '../run-command';
import { engineToldToEnd } from '../scenarios/engine-told-to-end';
import { SCENARIOS } from '../scenarios/scenarios';
import { storeInterruptedWrite } from '../scenarios/store-interrupted-write';
import { storeMissing } from '../scenarios/store-missing';
import { loadApprovals } from '../traceability/approvals';
import { type Coverage, type CoverageInput, closeCoverage, unsoundExpectations } from '../traceability/closure';
import { loadObligations, type Obligations } from '../traceability/obligations';
import { proveScenario, sealProof } from '../traceability/proof';
import { comparingCheck, detectsMutations, runBesideReference } from './comparisons';
import { definePacket } from './define';
import { scenarioCheck } from './scenario-check';

/** Rejections shown as evidence. */
const SHOWN = 10;

const totalOf = ({ counts }: Coverage, of: 'covered' | 'pending'): number =>
  Object.values(counts).reduce((total, count) => total + count[of], 0);

/** The behaviours whose deciding file is none of the pinned commit's own. */
const rejectSourceless = async (
  { behaviours }: Obligations,
  { pin, repository }: CheckContext,
): Promise<Rejection[]> => {
  const listing = await requireCommand(
    ['git', '-C', repository, 'ls-tree', '-r', '-z', '--name-only', pin.commit],
    { cwd: repository, env: hostToolEnvironment() },
    'reference.commit-unavailable',
  );
  // The listing ends with the separator too, and nothing is no file.
  const files = new Set(listing.split('\0').filter((file) => file !== ''));
  return Object.entries(behaviours)
    .filter(([, { source }]) => !files.has(source))
    .map(([id]) => ({ code: 'coverage.source-missing', identity: id }));
};

/** What the register, the scenarios and the inventory say today, without a proof. */
const loadCoverage = async ({ identity }: CheckContext): Promise<Omit<CoverageInput, 'proofs'>> => ({
  approvals: await loadApprovals(),
  identity,
  inventory: await loadRegisteredInventory(),
  obligations: await loadObligations(),
  scenarios: SCENARIOS,
});

const closedCoverage = comparingCheck({
  id: 'H4.closed-coverage',
  kind: 'requirement',
  replays: 2 * SCENARIOS.length,
  run: async (context) => {
    const tree = await context.webTree();
    const input = await loadCoverage(context);
    const others = SCENARIOS.map((scenario) => ({ implementation: { adapter: relocatedAdapter, tree }, scenario }));
    const pairs = await runBesideReference(context, tree, others);
    const proofs = pairs.map(({ scenario, ...pair }) => proveScenario(scenario, context.identity, pair));
    // The reference is compared with itself, so nothing that was decided for a port may excuse a difference here.
    const coverage = closeCoverage({ ...input, approvals: [], proofs });
    const rejections = [
      ...(await rejectSourceless(input.obligations, context)),
      ...coverage.rejections,
      // What was decided for a port must be sound all the same.
      ...(await unsoundExpectations(input)),
    ];
    return rejections.length === 0
      ? passed('coverage.closed', {
          counts: coverage.counts as unknown as JsonValue,
          covered: totalOf(coverage, 'covered'),
          pending: totalOf(coverage, 'pending'),
          proofs: Object.fromEntries(
            proofs.map(({ cases, scenario, sha256 }) => [scenario, { cases: cases.length, sha256 }]),
          ),
        })
      : failed('coverage.open', {
          found: rejections.length,
          rejections: rejections.slice(0, SHOWN).map((rejection) => ({ ...rejection })),
        });
  },
});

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
  run: async (context) => {
    const { temporaryDirectory } = context;
    const written = async (name: string, text: string): Promise<string> => {
      const file = path.join(temporaryDirectory, `${name}.json`);
      await writeFile(file, text);
      return file;
    };
    const register = await loadObligations();
    const decidedIn = (source: string): Obligations => ({
      ...register,
      behaviours: { decided: { evidence: [], packet: 'Q', source, statement: 'It is decided' } },
    });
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
    const sourceless = { code: 'coverage.source-missing', identity: 'decided' };
    return judgeChallenges([
      {
        expected: sourceless,
        fault: 'behaviour decided in a file that is gone',
        observed: await rejectSourceless(decidedIn('packages/gone.ts'), context),
      },
      {
        expected: sourceless,
        fault: 'behaviour decided outside the reference',
        observed: await rejectSourceless(decidedIn('packages/../bun.lock'), context),
      },
      {
        expected: sourceless,
        fault: 'behaviour decided nowhere',
        observed: await rejectSourceless(decidedIn(''), context),
      },
      {
        expected: invalidApprovals,
        fault: 'decision nobody can look up',
        observed: await approvalsOf('unsaid', approving({ decision: ' ', reason: 'parity.result' })),
      },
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
  scenarioCheck('H4', engineToldToEnd),
  detectsMutations('H4.detects-store-mutations', STORE_MUTATIONS, { isLeftOutOfFastRun: true }),
  closedCoverage,
  detectsCoverageGaps,
  rejectsInvalidRecords,
]);
