import { describe, expect, test } from 'bun:test';
import { sealInventory } from '../reference/inventory';
import type { ReceiptIdentity } from '../register/records';
import type { Scenario } from '../replay/replay';
import { SHARED_CASES } from '../scenarios/shared-cases';
import { type CoverageInput, closeCoverage } from './closure';
import { aspectsOf, type Obligations } from './obligations';
import { sealProof } from './proof';
import { digestJson } from '../digest';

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
  perform: () => Promise.resolve(),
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

  test('has no rule for a surface nobody knows', () => {
    expect(aspectsOf('web.unheard-of', 'a')).toBeUndefined();
    expect(aspectsOf('store.object', 'index a')).toEqual(['definition']);
    expect(aspectsOf('store.object', 'table a')).toEqual(['definition', 'rows']);
  });
});
