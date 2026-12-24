import type { Rejection } from '../checks';
import { digestJson } from '../digest';
import type { Discrepancy } from '../replay/comparison';
import type { ApprovedChange } from '../traceability/approvals';
import type { CoverageInput } from '../traceability/closure';
import type { Obligations } from '../traceability/obligations';
import { type ScenarioProof, sealProof } from '../traceability/proof';

/** One way in which the evidence of a port could be short of what it claims, and what must say so. */
export interface CoverageGap {
  readonly expected: readonly Rejection[];
  readonly id: string;
  readonly open: (closed: CoverageInput) => CoverageInput;
}

const HISTORY = 'web.rpc/quota.history';
const PAGE = 'web.rpc/session.page';
const EXPIRED = 'report.pinned-revision/unknown-revision';
const POLL = 'quota.provider-poll';
const ELSEWHERE = 'f'.repeat(64);

type Operation = Obligations['surfaces'][string][string];

/** The register with one procedure as it is not. */
const procedure = (
  input: CoverageInput,
  name: string,
  change: (operation: Operation) => Operation | undefined,
): CoverageInput => {
  const { obligations } = input;
  const { [name]: operation, ...others } = obligations.surfaces['web.rpc'] ?? {};
  if (operation === undefined) {
    throw new Error(`The register has no procedure ${name}.`);
  }
  const changed = change(operation);
  const procedures = changed === undefined ? others : { ...others, [name]: changed };
  return {
    ...input,
    obligations: { ...obligations, surfaces: { ...obligations.surfaces, 'web.rpc': procedures } },
  };
};

const counting = (input: CoverageInput, group: string, covered: number, pending: number): CoverageInput => {
  const { counts } = input.obligations;
  const count = counts[group] ?? { covered: 0, pending: 0 };
  const moved = { covered: count.covered + covered, pending: count.pending + pending };
  return { ...input, obligations: { ...input.obligations, counts: { ...counts, [group]: moved } } };
};

/** The proofs with one of them as it is not. It is sealed again: the fault is in what it says. */
const proof = (
  input: CoverageInput,
  scenario: string,
  change: (content: Omit<ScenarioProof, 'sha256'>) => Partial<ScenarioProof>,
): CoverageInput => ({
  ...input,
  proofs: input.proofs.map(({ sha256, ...content }) =>
    content.scenario === scenario ? sealProof({ ...content, ...change(content) }) : { ...content, sha256 },
  ),
});

const withCase = (input: CoverageInput, caseId: string): CoverageInput => ({
  ...input,
  scenarios: input.scenarios.map((scenario) =>
    scenario.id === POLL
      ? { ...scenario, cases: [...scenario.cases, { expected: 0, id: caseId, project: () => 0 }] }
      : scenario,
  ),
});

const difference: Discrepancy = {
  caseId: `${POLL}/parity/feed`,
  expected: 1,
  observed: 2,
  path: '/stdout/schemaVersion',
  reason: 'parity.result',
};
const approval: ApprovedChange = {
  ...(difference as unknown as Pick<ApprovedChange, 'caseId' | 'expected' | 'observed' | 'path' | 'reason'>),
  decision: 'docs/adr/0000',
  id: 'second-feed-schema',
  rationale: 'An example that nobody decided',
  regressionCase: `${POLL}/feed`,
};
const differing = (input: CoverageInput, ...discrepancies: readonly Discrepancy[]): CoverageInput =>
  proof(input, POLL, () => ({ discrepancies }));

const one = (code: string, identity: string): readonly Rejection[] => [{ code: `coverage.${code}`, identity }];

export const COVERAGE_GAPS: readonly CoverageGap[] = [
  {
    expected: [
      ...one('operation-missing', PAGE),
      ...one('case-unclaimed', 'report.pinned-revision/next-page'),
      ...one('case-unclaimed', 'web.file-transfer/listed'),
      ...one('count-changed', 'web.rpc'),
    ],
    id: 'procedure omitted from the register',
    open: (closed) => procedure(closed, 'session.page', () => undefined),
  },
  {
    expected: one('operation-unknown', HISTORY),
    id: 'procedure removed from the application',
    open: (closed) => {
      const { inventory } = closed;
      const surface = inventory.surfaces['web.rpc'];
      const items = (surface?.items ?? []).filter(({ id }) => id !== 'quota.history');
      const surfaces = { ...inventory.surfaces, 'web.rpc': { count: items.length, items, sha256: ELSEWHERE } };
      return { ...closed, inventory: { ...inventory, surfaces } };
    },
  },
  {
    expected: one('surface-without-rule', 'web.unheard-of'),
    id: 'operation of a kind that nobody says how to show',
    open: (closed) => {
      const { inventory, obligations } = closed;
      const items = [{ attributes: {}, id: 'a' }];
      const surfaces = { ...inventory.surfaces, 'web.unheard-of': { count: 1, items, sha256: ELSEWHERE } };
      const registered = { ...obligations.surfaces, 'web.unheard-of': { a: { evidence: {}, packet: 'Q' as const } } };
      return {
        ...closed,
        inventory: { ...inventory, surfaces },
        obligations: { ...obligations, surfaces: registered },
      };
    },
  },
  {
    expected: one('aspect-unknown', `${HISTORY}#praise`),
    id: 'aspect that nobody asks for',
    open: (closed) =>
      counting(
        procedure(closed, 'quota.history', ({ evidence, ...rest }) => ({
          ...rest,
          evidence: { ...evidence, praise: [] },
        })),
        'web.rpc',
        0,
        1,
      ),
  },
  {
    expected: one('aspect-missing', `${HISTORY}#refusal`),
    id: 'missing refusal left out instead of pending',
    open: (closed) =>
      counting(
        procedure(closed, 'quota.history', ({ evidence: { refusal: _, ...evidence }, ...rest }) => ({
          ...rest,
          evidence,
        })),
        'web.rpc',
        0,
        -1,
      ),
  },
  {
    expected: one('count-changed', 'web.rpc'),
    id: 'covered aspect that turned pending without a word',
    open: (closed) =>
      procedure(closed, 'quota.history', ({ evidence, ...rest }) => ({
        ...rest,
        evidence: { ...evidence, effects: [] },
      })),
  },
  {
    expected: [...one('case-unknown', EXPIRED), ...one('count-changed', 'cases')],
    id: 'refusal case removed from its scenario',
    open: (closed) => ({
      ...closed,
      scenarios: closed.scenarios.map((scenario) => ({
        ...scenario,
        cases: scenario.cases.filter(({ id }) => id !== EXPIRED),
      })),
    }),
  },
  {
    expected: [...one('case-unclaimed', `${POLL}/new`), ...one('count-changed', 'cases')],
    id: 'case that supports nothing',
    open: (closed) => ({
      ...withCase(closed, `${POLL}/new`),
      proofs: proof(closed, POLL, ({ cases }) => ({ cases: [...cases, `${POLL}/new`] })).proofs,
    }),
  },
  {
    expected: one('shared-case-missing', `${POLL}/left-running`),
    id: 'scenario that no longer looks for processes left running',
    open: (closed) => ({
      ...closed,
      scenarios: closed.scenarios.map((scenario) => ({
        ...scenario,
        cases: scenario.cases.filter(({ id }) => id !== `${POLL}/left-running`),
      })),
    }),
  },
  {
    expected: [...one('case-repeated', `${POLL}/feed`), ...one('count-changed', 'cases')],
    id: 'two cases under one name',
    open: (closed) => withCase(closed, `${POLL}/feed`),
  },
  {
    expected: [
      ...one('case-misnamed', 'elsewhere/feed'),
      ...one('case-unclaimed', 'elsewhere/feed'),
      ...one('case-unproven', 'elsewhere/feed'),
      ...one('count-changed', 'cases'),
    ],
    id: 'case named after no scenario',
    open: (closed) => withCase(closed, 'elsewhere/feed'),
  },
  {
    expected: one('case-unproven', EXPIRED),
    id: 'refusal case that did not run',
    open: (closed) =>
      proof(closed, 'report.pinned-revision', ({ cases }) => ({ cases: cases.filter((id) => id !== EXPIRED) })),
  },
  {
    expected: one('not-exercised', 'web.rpc/quota.announcements#answer'),
    id: 'operation said to be shown by a scenario that never asks for it',
    open: (closed) =>
      counting(
        procedure(closed, 'quota.announcements', ({ evidence, ...rest }) => ({
          ...rest,
          evidence: { ...evidence, answer: ['quota.window-coverage/history'] },
        })),
        'web.rpc',
        1,
        -1,
      ),
  },
  {
    expected: one('proof-missing', POLL),
    id: 'proof of one scenario left out',
    open: (closed) => ({ ...closed, proofs: closed.proofs.filter(({ scenario }) => scenario !== POLL) }),
  },
  {
    expected: one('proof-unknown', 'quota.unheard-of'),
    id: 'proof of a scenario that is gone',
    open: (closed) => ({
      ...closed,
      proofs: closed.proofs.flatMap((made) => {
        const { sha256: _, ...content } = made;
        return made.scenario === POLL ? [made, sealProof({ ...content, scenario: 'quota.unheard-of' })] : [made];
      }),
    }),
  },
  {
    expected: one('proof-repeated', POLL),
    id: 'two proofs of one scenario',
    open: (closed) => ({
      ...closed,
      proofs: [...closed.proofs, ...closed.proofs.filter(({ scenario }) => scenario === POLL)],
    }),
  },
  {
    expected: [...one('proof-altered', POLL), ...one('difference-unapproved', `parity.result ${difference.caseId}`)],
    id: 'proof edited after it was made',
    open: (closed) => ({
      ...closed,
      proofs: closed.proofs.map((made) => (made.scenario === POLL ? { ...made, discrepancies: [difference] } : made)),
    }),
  },
  ...(
    [
      ['candidateCommit', { candidateCommit: ELSEWHERE }],
      ['locks', { locks: { 'bun.lock': ELSEWHERE } }],
      ['referenceSourceSha256', { referenceSourceSha256: ELSEWHERE }],
      ['verifierSha256', { verifierSha256: ELSEWHERE }],
    ] as const
  ).map(([field, moved]) => ({
    expected: one('proof-stale', `${POLL}: ${field}`),
    id: `proof made before a change of ${field}`,
    open: (closed: CoverageInput) => proof(closed, POLL, ({ identity }) => ({ identity: { ...identity, ...moved } })),
  })),
  {
    expected: one('proof-stale', `${POLL}: fixtureSha256`),
    id: 'proof made from another fixture',
    open: (closed) => proof(closed, POLL, () => ({ fixtureSha256: digestJson('another') })),
  },
  {
    expected: one('difference-unapproved', `parity.result ${difference.caseId}`),
    id: 'difference that nobody decided',
    open: (closed) => differing(closed, difference),
  },
  {
    expected: [
      ...one('difference-unapproved', `parity.result ${difference.caseId}`),
      ...one('approval-unused', approval.id),
    ],
    id: 'difference beside the one that was decided',
    open: (closed) => ({ ...differing(closed, { ...difference, observed: 3 }), approvals: [approval] }),
  },
  {
    expected: one('approval-unused', approval.id),
    id: 'decision that describes no difference any more',
    open: (closed) => ({ ...closed, approvals: [approval] }),
  },
  ...(
    [
      ['with a case nobody has', `${POLL}/none`],
      ['with a case that every scenario shares', `${POLL}/left-running`],
      ['with a case of another scenario', EXPIRED],
    ] as const
  ).map(([named, regressionCase]) => ({
    expected: one('approval-without-a-case', approval.id),
    id: `decision ${named}`,
    open: (closed: CoverageInput) => ({
      ...differing(closed, difference),
      approvals: [{ ...approval, regressionCase }],
    }),
  })),
  {
    expected: one('approval-repeated', approval.id),
    id: 'two decisions under one name',
    open: (closed) => ({ ...differing(closed, difference), approvals: [approval, approval] }),
  },
  {
    expected: one('case-failed', `${POLL}/feed`),
    id: 'failed fact beside an approved difference',
    open: (closed) => ({
      ...differing(closed, difference, { ...difference, caseId: `${POLL}/feed`, reason: 'invariant' }),
      approvals: [approval],
    }),
  },
  {
    expected: one('other-reference', ELSEWHERE),
    id: 'register written for another reference',
    open: (closed) => ({ ...closed, obligations: { ...closed.obligations, referenceCommit: ELSEWHERE } }),
  },
];

/** What a decided difference leaves: nothing. */
export const withApprovedDifference = (closed: CoverageInput): CoverageInput => ({
  ...differing(closed, difference),
  approvals: [approval],
});
