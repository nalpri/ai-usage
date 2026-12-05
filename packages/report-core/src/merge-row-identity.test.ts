import { describe, expect, test } from 'bun:test';
import {
  mergeRowIdentity,
  parseUsageMergeBundle,
  stableUsageJson,
  toSerializedMergeRow,
  usageContentHash,
} from './merge-bundle';
import { GOLDEN_V1_BUNDLE_TEXT, GOLDEN_V2_BUNDLE_TEXT, GOLDEN_V3_BUNDLE_TEXT } from './merge-row-identity.test-fixture';
import type { SerializedUsageRow } from './report-data';
import type { SessionVcsContext } from './session-vcs';
import type { UsageRow } from './types';

// Every stored usage row carries the row key, source fingerprint and content hash these functions
// compute, and `isSerializedMergeRow` recomputes them on every read: a stored row whose values no
// longer match is skipped and leaves the report. The values below were recorded once from the
// implementation at plan 142 and pasted as literals; nothing here calls the implementation to compute
// an expectation. A change that moves one of them changes the identity of rows already stored. Do not
// update a value to make a test pass: decide first how existing stores migrate or retire those rows
// (`docs/local-store-upgrade.md`, ADR 0089 collector-declared row retirement). Plan 129 owns any
// intentional identity change.

const MACHINE = { id: 'golden-machine', label: 'Golden machine' };

const GOLDEN_VCS: SessionVcsContext = {
  branches: [
    {
      firstObservedAt: '2026-05-04T08:00:00.000Z',
      lastObservedAt: '2026-05-04T08:30:00.000Z',
      name: 'feature/golden',
      provenance: 'harness-recorded',
      webUrl: 'https://github.com/example/golden/tree/feature/golden',
    },
  ],
  headCommit: {
    hash: '0123456789abcdef0123456789abcdef01234567',
    observedAt: '2026-05-04T08:30:00.000Z',
    provenance: 'local-derived',
    webUrl: 'https://github.com/example/golden/commit/0123456789abcdef0123456789abcdef01234567',
  },
  partial: false,
  pullRequests: [],
  repository: {
    host: 'github.com',
    ownerPath: 'example/golden',
    provenance: 'harness-recorded',
    webUrl: 'https://github.com/example/golden',
  },
};

const GOLDEN_USAGE_ROW: UsageRow = {
  calls: 3,
  costActual: null,
  costApprox: 0.125,
  costKnown: true,
  date: new Date('2026-05-04T08:00:00.000Z'),
  durationMs: 1_800_000,
  endDate: new Date('2026-05-04T08:30:00.000Z'),
  harness: 'Codex',
  linesAdded: 12,
  linesDeleted: 4,
  model: 'gpt-5',
  modelSegments: [
    { costApprox: 0.093_75, costKnown: true, model: 'gpt-5', tokCr: 300, tokCw: 0, tokIn: 700, tokOut: 200 },
    { costApprox: 0.031_25, costKnown: true, model: 'gpt-5-mini', tokCr: 100, tokCw: 0, tokIn: 300, tokOut: 50 },
  ],
  models: ['gpt-5', 'gpt-5-mini'],
  name: 'Golden session',
  project: 'golden-project',
  provider: 'OpenAI',
  tokCr: 400,
  tokCw: 0,
  tokIn: 1000,
  tokOut: 250,
  tools: 2,
  turns: 4,
};

// `GOLDEN_USAGE_ROW` as `serializeUsageRow` writes it, as a literal.
const GOLDEN_SERIALIZED_ROW: SerializedUsageRow = {
  activeDate: '2026-05-04T08:30:00.000Z',
  calls: 3,
  costActual: null,
  costApprox: 0.125,
  costKnown: true,
  date: '2026-05-04T08:00:00.000Z',
  durationMs: 1_800_000,
  endDate: '2026-05-04T08:30:00.000Z',
  freshTokens: 1250,
  harness: 'Codex',
  lineDelta: 16,
  linesAdded: 12,
  linesDeleted: 4,
  model: 'gpt-5',
  modelSegments: [
    { costApprox: 0.093_75, costKnown: true, model: 'gpt-5', tokCr: 300, tokCw: 0, tokIn: 700, tokOut: 200 },
    { costApprox: 0.031_25, costKnown: true, model: 'gpt-5-mini', tokCr: 100, tokCw: 0, tokIn: 300, tokOut: 50 },
  ],
  models: ['gpt-5', 'gpt-5-mini'],
  name: 'Golden session',
  project: 'golden-project',
  provider: 'OpenAI',
  sessionLabel: 'Golden session',
  tokCr: 400,
  tokCw: 0,
  tokIn: 1000,
  tokenTotal: 1650,
  tokOut: 250,
  tools: 2,
  turns: 4,
};

const SESSION_SOURCE = {
  harnessKey: 'codex',
  machineId: MACHINE.id,
  machineLabel: MACHINE.label,
  sourcePath: '/fixture/golden/rollout.jsonl',
  sourceSessionId: 'golden-session-1',
  vcs: GOLDEN_VCS,
};

describe('canonical usage JSON', () => {
  test('sorts keys, drops undefined fields and writes non-finite numbers as null, on one literal', () => {
    const input = {
      zeta: 1,
      alpha: {
        delta: [
          { b: 2, a: 1 },
          { d: undefined, c: Number.NaN },
        ],
        beta: Number.POSITIVE_INFINITY,
      },
      omitted: undefined,
      middle: 'é \u{1F600}',
      negative: Number.NEGATIVE_INFINITY,
      nothing: null,
      flag: false,
      list: [undefined, -0, 0.1, 1e21],
    };

    expect(stableUsageJson(input)).toBe(
      '{"alpha":{"beta":null,"delta":[{"a":1,"b":2},{"c":null}]},"flag":false,"list":[null,0,0.1,1e+21],"middle":"é \u{1F600}","negative":null,"nothing":null,"zeta":1}',
    );
    expect(usageContentHash(input)).toBe('6b85f7f49922894a413da6b92dc7cc8ca81f5eea2d595332271685d38a9a6b40');
  });
});

describe('merge row identity goldens', () => {
  test('a row with a source session id keeps its literal row key, fingerprint and content hash', () => {
    expect(mergeRowIdentity(GOLDEN_SERIALIZED_ROW, SESSION_SOURCE)).toEqual({
      rowKey: 'v1:golden-machine:codex:golden-session-1',
      sourceFingerprint: '0c0d45ae71e6d8ea54b85448d5e3397221a7b64347d029e9de5a5d6be6c5cceb',
    });

    const merged = toSerializedMergeRow(
      {
        ...GOLDEN_USAGE_ROW,
        source: {
          harnessKey: 'codex',
          sourcePath: '/fixture/golden/rollout.jsonl',
          sourceSessionId: 'golden-session-1',
          vcs: GOLDEN_VCS,
        },
      },
      MACHINE,
    );
    expect(merged.rowKey).toBe('v1:golden-machine:codex:golden-session-1');
    expect(merged.sourceFingerprint).toBe('0c0d45ae71e6d8ea54b85448d5e3397221a7b64347d029e9de5a5d6be6c5cceb');
    expect(merged.contentHash).toBe('3fde476a8ab72123e35b5010570f555f77f5a75053d49738b3348d889848064c');
  });

  test('a row without a source session id keeps its literal fallback row key', () => {
    expect(mergeRowIdentity(GOLDEN_SERIALIZED_ROW, { ...SESSION_SOURCE, sourceSessionId: null })).toEqual({
      rowKey: 'v1:golden-machine:codex:3bb6554a777d8f15b2c47c7f753418c22043f27ec3b29ea2cb7cac456213c9ac',
      sourceFingerprint: '0c0d45ae71e6d8ea54b85448d5e3397221a7b64347d029e9de5a5d6be6c5cceb',
    });

    const merged = toSerializedMergeRow(
      {
        ...GOLDEN_USAGE_ROW,
        source: {
          harnessKey: 'codex',
          sourcePath: '/fixture/golden/rollout.jsonl',
          sourceSessionId: null,
          vcs: GOLDEN_VCS,
        },
      },
      MACHINE,
    );
    expect(merged.rowKey).toBe(
      'v1:golden-machine:codex:3bb6554a777d8f15b2c47c7f753418c22043f27ec3b29ea2cb7cac456213c9ac',
    );
    expect(merged.contentHash).toBe('36511e08dbaa236b2b49d75646a7680cd63d4a352aa1c962c52a062d5ffade44');
  });

  test('a row with an artifact path and no source path keeps its literal fingerprint and content hash', () => {
    const merged = toSerializedMergeRow(
      {
        ...GOLDEN_USAGE_ROW,
        source: {
          artifactPath: '/fixture/golden/artifact.json',
          harnessKey: 'codex',
          sourceSessionId: 'golden-session-2',
        },
      },
      MACHINE,
    );

    expect(merged.rowKey).toBe('v1:golden-machine:codex:golden-session-2');
    expect(merged.sourceFingerprint).toBe('7c933cfa2ff35ef30667a672e167f36b688230d0e9c5b70fd939e184a28788b1');
    expect(merged.contentHash).toBe('578e7cf52372900e87638cacff8c11dc6551de17bf43c92da6ee4ea436f57342');
  });
});

describe('merge bundle goldens per version', () => {
  test('a v1 bundle row is accepted and migrates to literal v3 hashes', () => {
    const [row] = parseUsageMergeBundle(GOLDEN_V1_BUNDLE_TEXT).rows;

    expect(row?.rowKey).toBe('v1:golden-machine:codex:golden-v1');
    expect(row?.sourceFingerprint).toBe('6f78213a71a31c8ad1c67e05a2af4c8505733944c194940c1784ff2f9007fd9c');
    expect(row?.contentHash).toBe('5d49bddbf139fdfcccb7c70207c829d8a10952f7b1244fafac2b753b94874729');
  });

  test('a v2 bundle row is accepted and migrates to literal v3 hashes', () => {
    const [row] = parseUsageMergeBundle(GOLDEN_V2_BUNDLE_TEXT).rows;

    expect(row?.rowKey).toBe('v1:golden-machine:codex:golden-v2');
    expect(row?.sourceFingerprint).toBe('edcf2eb0e2c01dcb158683c0fae0cc74b78c679fc9f8c8cb8568c9746e37d829');
    expect(row?.contentHash).toBe('66b769c172b401282df7e549d77c672c8d32bd879dc84559c586424c7b4220c5');
  });

  test('a v3 bundle row is accepted with its literal hashes unchanged', () => {
    const [row] = parseUsageMergeBundle(GOLDEN_V3_BUNDLE_TEXT).rows;

    expect(row?.rowKey).toBe('v1:golden-machine:codex:golden-v3');
    expect(row?.sourceFingerprint).toBe('df2ba859591e107383029d417c147137a9526a8ed1a0ad0fcb8de2f4f84d0481');
    expect(row?.contentHash).toBe('4f94aac7d52f91dae0da900e773cff9bd9f35767d71041fed11602c9479682f7');
  });

  test('a v3 row whose token total changed under its old hashes is rejected', () => {
    const tampered = GOLDEN_V3_BUNDLE_TEXT.replace('"tokenTotal": 1650', '"tokenTotal": 1651');

    expect(tampered).not.toBe(GOLDEN_V3_BUNDLE_TEXT);
    expect(() => parseUsageMergeBundle(tampered)).toThrow('Usage merge bundle contains invalid rows');
  });
});
