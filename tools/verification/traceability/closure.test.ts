import { describe, expect, test } from 'bun:test';
import { digestJson } from '../digest';
import { sealInventory } from '../reference/inventory';
import type { ReceiptIdentity } from '../register/records';
import type { Scenario } from '../replay/replay';
import { SHARED_CASES } from '../scenarios/shared-cases';
import type { ApprovedChange } from './approvals';
import { type CoverageInput, closeCoverage, unsoundExpectations } from './closure';
import { aspectsOf, type Obligations } from './obligations';
import { sealProof } from './proof';

const COMMIT = 'c'.repeat(40);
const DIGEST = 'a'.repeat(64);

const identity: ReceiptIdentity = {
  candidateCommit: null,
  clock: 'none',
  locks: {},
  packetSha256: DIGEST,
  platform: 'linux',
  referenceCommit: COMMIT,
  referenceSourceSha256: DIGEST,
  seed: 1,
  toolchain: {},
  verifierSha256: DIGEST,
};

const scenario: Scenario = {
  cases: [
    { expected: 0, id: 'one/shown', project: () => 0 },
    ...[...SHARED_CASES].map((name) => ({ expected: [], id: `one/${name}`, project: () => [] })),
  ],
  fixture: { files: {}, id: 'one', tools: {}, version: 1 },
  id: 'one',
  perform: async ({ play }) => {
    await play('read', { kind: 'store' }, '2026-07-15T10:00:00.000Z');
  },
};

const obligations: Obligations = {
  behaviours: { kept: { evidence: ['one/shown'], packet: 'Q', source: 'a.ts', statement: 'It is kept' } },
  counts: {
    behaviours: { covered: 1, pending: 0 },
    cases: { covered: 1, pending: 0 },
    'web.redirect': { covered: 1, pending: 1 },
  },
  referenceCommit: COMMIT,
  surfaces: {
    'web.redirect': {
      '/a': { evidence: { behaviour: ['one/parity/read'] }, packet: 'C5' },
      '/b': { evidence: { behaviour: [] }, packet: 'C5' },
    },
  },
  version: 1,
};

const closed: CoverageInput = {
  approvals: [],
  identity,
  inventory: sealInventory(COMMIT, {
    'web.redirect': ['/a', '/b'].map((id) => ({ attributes: {}, id })),
  }),
  obligations,
  proofs: [
    sealProof({
      cases: ['one/parity/read', ...scenario.cases.map(({ id }) => id)],
      discrepancies: [],
      exercised: ['web.redirect//a'],
      fixtureSha256: digestJson(scenario.fixture),
      identity,
      scenario: 'one',
    }),
  ],
  scenarios: [scenario],
};

describe('the coverage of a port', () => {
  test('is closed with what is pending in plain sight', () => {
    expect(closeCoverage(closed)).toEqual({ counts: obligations.counts, rejections: [] });
  });

  test('owes no claim to the cases that every scenario shares, and misses the one left out', () => {
    const cases = scenario.cases.filter(({ id }) => id !== 'one/endings');
    expect(closeCoverage({ ...closed, scenarios: [{ ...scenario, cases }] }).rejections).toEqual([
      { code: 'coverage.shared-case-missing', identity: 'one/endings' },
    ]);
  });

  test('is not granted by the same operation shown for another aspect alone', () => {
    const [proof] = closed.proofs;
    const showing = (...exercised: readonly string[]) => {
      const { sha256: _, ...content } = proof as NonNullable<typeof proof>;
      return closeCoverage({ ...closed, proofs: [sealProof({ ...content, exercised })] }).rejections;
    };
    expect(showing('web.redirect//a#behaviour')).toEqual([]);
    expect(showing('web.redirect//a#other', 'web.redirect//b')).toEqual([
      { code: 'coverage.not-exercised', identity: 'web.redirect//a#behaviour' },
    ]);
  });

  test('rests on nothing when what a port is held to is unsound', async () => {
    const decided = [{ cases: ['one/decided'] }];
    const port: Scenario = { ...scenario, portCases: [{ expected: 1, id: 'one/decided', project: () => 1 }] };
    const approval: ApprovedChange = {
      caseId: 'one/parity/read',
      decision: 'A decision record',
      id: 'a',
      path: '',
      rationale: 'It is better.',
      reason: 'parity.result',
      regressionCase: 'one/shown',
    };
    const codes = async (
      input: { approvals?: readonly ApprovedChange[]; scenarios?: readonly Scenario[] },
      by = decided,
    ) =>
      (await unsoundExpectations({ approvals: [approval], scenarios: [port], ...input }, by)).map(
        (rejection) => `${rejection.code} ${rejection.identity}`,
      );
    expect(await codes({})).toEqual([]);
    expect(await codes({ approvals: [approval, approval] })).toEqual(['coverage.approval-repeated a']);
    // A case that only a port is held to is itself about what was decided, so it stands beside no approval.
    for (const regressionCase of ['one/none', 'one/decided', 'other/shown']) {
      expect(await codes({ approvals: [{ ...approval, regressionCase }] })).toEqual([
        'coverage.approval-without-a-case a',
      ]);
    }
    for (const caseId of ['one/parity/other', 'one/shown', 'one']) {
      expect(await codes({ approvals: [{ ...approval, caseId }] })).toContain('coverage.approval-of-nothing a');
    }
    // The scenario that holds it is gone, and with it all that said so.
    expect(await codes({ approvals: [], scenarios: [] })).toEqual(['coverage.decision-without-a-case one/decided']);
    expect(await codes({ scenarios: [scenario] })).toEqual(['coverage.decision-without-a-case one/decided']);
    expect(await codes({}, [])).toEqual(['coverage.case-undecided one/decided']);
    const misnamed = { expected: 1, id: 'other/decided', project: () => 1 };
    expect(await codes({ scenarios: [{ ...port, portCases: [misnamed] }] })).toContain(
      'coverage.case-misnamed other/decided',
    );
    const [first] = scenario.cases;
    expect(
      await codes({ scenarios: [{ ...port, portCases: [...(port.portCases ?? []), ...(first ? [first] : [])] }] }),
    ).toContain('coverage.case-repeated one/shown');
    expect(await codes({ approvals: [], scenarios: [{ ...port, cases: [] }] })).toHaveLength(4);
  });

  test('has no rule for a surface nobody knows', () => {
    expect(aspectsOf('web.unheard-of', 'a')).toBeUndefined();
    expect(aspectsOf('store.object', 'index a')).toEqual(['definition']);
    expect(aspectsOf('store.object', 'table a')).toEqual(['definition', 'rows']);
  });
});
