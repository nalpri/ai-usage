import { describe, expect, test } from 'bun:test';
import {
  isSerializedMergeRow,
  mergeRowIdentity,
  migrateLegacySerializedMergeRow,
  parseUsageMergeBundle,
  type SerializedMergeRow,
  usageContentHash,
} from './merge-bundle';
import { GOLDEN_V2_BUNDLE_TEXT, GOLDEN_V3_BUNDLE_TEXT } from './merge-row-identity.test-fixture';
import { isSerializedUsageRowWithSource } from './serialized-usage-validation';
import { STORED_USAGE_ROW_GUARD_OUTCOMES } from './stored-usage-row-guards.test-fixture';

// Characterization of the stored usage-row guards (plan 148 packet E1). Every stored `usage_rows.row_json`
// is re-validated on each read through `isSerializedMergeRow`; legacy v2 rows go through
// `migrateLegacySerializedMergeRow`; snapshot rows through the snapshot-row guard
// (`isSerializedUsageRowWithSource`). A stored row a guard newly rejects leaves the report (ADR 0075 rule 3:
// reads only widen). The outcomes in the fixture were recorded once on the hand-written guards, before
// their translation to Effect Schema, and pasted as literals. A guard may accept more than recorded,
// never less: do not flip a `1` to `0` to make this pass.

type JsonRecord = Record<string, unknown>;

const DELETE = Symbol('delete');

/** Values tried at every path, in this order; each outcome string has one character per value. */
const PROBES: readonly unknown[] = [
  DELETE,
  null,
  undefined,
  '',
  'x',
  0,
  1,
  -1,
  1.5,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  2 ** 53,
  true,
  false,
  [],
  ['x'],
  {},
  '2026-05-04T08:30:00.000Z',
  '2026-05-04T08:30:00Z',
  'human',
  'origin-absent',
  'desktop',
  'exec',
  'codex',
  'active',
];

const MERGE_KEYS = ['contentHash', 'rowKey', 'sourceFingerprint', 'status'] as const;

const goldenRow = (text: string): JsonRecord => {
  const parsed = JSON.parse(text) as { rows: JsonRecord[] };
  const [row] = parsed.rows;
  if (row === undefined) {
    throw new Error('golden bundle has no row');
  }
  return row;
};

const clone = <T>(value: T): T => structuredClone(value);

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Reseals a candidate merge row: identity, then content hash, except the merge keys a case tampers with. */
const sealV3 = (candidate: JsonRecord, keep: ReadonlySet<string>): JsonRecord => {
  const sealed = { ...candidate };
  try {
    const identity = mergeRowIdentity(
      sealed as unknown as SerializedMergeRow,
      sealed.source as SerializedMergeRow['source'],
    );
    if (!keep.has('rowKey')) {
      sealed.rowKey = identity.rowKey;
    }
    if (!keep.has('sourceFingerprint')) {
      sealed.sourceFingerprint = identity.sourceFingerprint;
    }
  } catch {
    // An identity that cannot be computed (no source) leaves the stored values; the guard decides.
  }
  if (!keep.has('contentHash')) {
    const { contentHash: _contentHash, ...content } = sealed;
    sealed.contentHash = usageContentHash(content);
  }
  return sealed;
};

/** The v2 writer's fingerprint: the v3 identity without `vcs` (v2 rows predate it). */
const legacyFingerprint = (row: JsonRecord): string => {
  const source = isRecord(row.source) ? row.source : {};
  return usageContentHash({
    activeDate: row.activeDate,
    date: row.date,
    endDate: row.endDate,
    harness: row.harness,
    model: row.model,
    models: row.models ?? [],
    name: row.name,
    project: row.project,
    provider: row.provider,
    sourcePath: source.sourcePath ?? source.artifactPath ?? null,
    tokenTotal: row.tokenTotal,
  });
};

const sealV2 = (candidate: JsonRecord, keep: ReadonlySet<string>): JsonRecord => {
  const sealed = sealV3(candidate, new Set([...keep, 'sourceFingerprint', 'contentHash']));
  if (!keep.has('sourceFingerprint')) {
    try {
      sealed.sourceFingerprint = legacyFingerprint(sealed);
    } catch {
      // Same as sealV3: the guard decides.
    }
  }
  if (!keep.has('contentHash')) {
    const { contentHash: _contentHash, ...content } = sealed;
    sealed.contentHash = usageContentHash(content);
  }
  return sealed;
};

const withoutMergeKeys = (row: JsonRecord): JsonRecord => {
  const { contentHash: _c, rowKey: _r, sourceFingerprint: _s, status: _t, ...rest } = row;
  return rest;
};

const GOLDEN_V3 = goldenRow(GOLDEN_V3_BUNDLE_TEXT);
const GOLDEN_V2 = goldenRow(GOLDEN_V2_BUNDLE_TEXT);

/** Every optional row and source field present, with neutral values. */
const RICH_V3 = sealV3(
  {
    ...clone(GOLDEN_V3),
    ambiguous: false,
    costQuota: 0.5,
    origin: 'human',
    partial: false,
    projectGroupId: 'group-a',
    projectSourceId: 'source-a',
    rawProject: 'raw-project',
    rtkCommandCount: 1,
    rtkInputTokens: 2,
    rtkOutputTokens: 3,
    rtkSavedTokens: 4,
    source: {
      ...clone(GOLDEN_V3.source as JsonRecord),
      artifactPath: '/fixture/golden/artifact',
      delegatedSessions: [{ harness: 'codex', sourceSessionId: 'child-a' }],
      launchMode: 'exec',
      parentSourceSessionId: null,
      rootSourceSessionId: 'root-a',
    },
    subagent: false,
    titleSource: 'desktop',
    usageUnavailable: false,
  },
  new Set(),
);

/** Nullable fields null, optional fields absent, the legacy session label and an origin provenance. */
const SPARSE_V3 = (() => {
  const {
    modelSegments: _segments,
    models: _models,
    ...rest
  } = clone(GOLDEN_V3) as JsonRecord & { modelSegments?: unknown; models?: unknown };
  const { vcs: _vcs, sourcePath: _path, ...source } = rest.source as JsonRecord;
  return sealV3(
    {
      ...rest,
      activeDate: null,
      costActual: 0.25,
      costApprox: 0.25,
      date: null,
      durationMs: null,
      endDate: null,
      lineDelta: null,
      linesAdded: null,
      linesDeleted: null,
      originProvenance: 'origin-absent',
      partial: true,
      sessionLabel: 'Golden session ~',
      source: { ...source, sourceSessionId: null },
    },
    new Set(),
  );
})();

/** The rich row as a v2 writer stored it: no `vcs`, v2 fingerprint. */
const RICH_V2 = (() => {
  const { vcs: _vcs, ...source } = RICH_V3.source as JsonRecord;
  return sealV2({ ...RICH_V3, source }, new Set());
})();

type Path = readonly (string | number)[];

const pathsOf = (row: JsonRecord): Path[] => {
  const paths: Path[] = [];
  for (const key of Object.keys(row).sort()) {
    paths.push([key]);
  }
  paths.push(['extraKey']);
  const source = row.source as JsonRecord;
  for (const key of Object.keys(source).sort()) {
    paths.push(['source', key]);
  }
  paths.push(['source', 'extraKey']);
  if (Array.isArray(row.modelSegments)) {
    for (const key of Object.keys(row.modelSegments[0] as JsonRecord).sort()) {
      paths.push(['modelSegments', 0, key]);
    }
    paths.push(['modelSegments', 0, 'extraKey']);
  }
  if (Array.isArray(source.delegatedSessions)) {
    for (const key of Object.keys(source.delegatedSessions[0] as JsonRecord).sort()) {
      paths.push(['source', 'delegatedSessions', 0, key]);
    }
    paths.push(['source', 'delegatedSessions', 0, 'extraKey']);
  }
  return paths;
};

const withProbe = (row: JsonRecord, path: Path, probe: unknown): JsonRecord => {
  const copy = clone(row);
  let target: Record<string | number, unknown> = copy;
  for (const segment of path.slice(0, -1)) {
    target = target[segment] as Record<string | number, unknown>;
  }
  const last = path.at(-1) as string | number;
  if (probe === DELETE) {
    delete target[last];
  } else {
    target[last] = clone(probe);
  }
  return copy;
};

type Guard = 'legacy' | 'merge' | 'snapshot';

const outcome = (guard: Guard, row: JsonRecord, path: Path, probe: unknown): boolean => {
  const mutated = withProbe(row, path, probe);
  const top = path.length === 1 ? String(path[0]) : '';
  const keep = new Set((MERGE_KEYS as readonly string[]).includes(top) ? [top] : []);
  switch (guard) {
    case 'snapshot':
      return isSerializedUsageRowWithSource(withoutMergeKeys(mutated));
    case 'merge':
      return isSerializedMergeRow(sealV3(mutated, keep));
    default:
      return migrateLegacySerializedMergeRow(sealV2(mutated, keep)) !== null;
  }
};

const BASES: readonly { readonly guard: Guard; readonly name: string; readonly row: JsonRecord }[] = [
  { guard: 'merge', name: 'golden-v3', row: GOLDEN_V3 },
  { guard: 'merge', name: 'rich-v3', row: RICH_V3 },
  { guard: 'merge', name: 'sparse-v3', row: SPARSE_V3 },
  { guard: 'snapshot', name: 'golden-v3', row: GOLDEN_V3 },
  { guard: 'snapshot', name: 'rich-v3', row: RICH_V3 },
  { guard: 'snapshot', name: 'sparse-v3', row: SPARSE_V3 },
  { guard: 'legacy', name: 'golden-v2', row: GOLDEN_V2 },
  { guard: 'legacy', name: 'rich-v2', row: RICH_V2 },
];

const recordOutcomes = (): Record<string, string> => {
  const outcomes: Record<string, string> = {};
  for (const base of BASES) {
    for (const path of pathsOf(base.row)) {
      if (
        base.guard === 'snapshot' &&
        path.length === 1 &&
        (MERGE_KEYS as readonly string[]).includes(String(path[0]))
      ) {
        continue;
      }
      outcomes[`${base.guard} ${base.name} ${path.join('.')}`] = PROBES.map((probe) =>
        outcome(base.guard, base.row, path, probe) ? '1' : '0',
      ).join('');
    }
  }
  return outcomes;
};

const NAMED_CASES: Record<string, () => boolean> = {
  'merge accepts golden v3': () => isSerializedMergeRow(clone(GOLDEN_V3)),
  'merge accepts rich v3': () => isSerializedMergeRow(clone(RICH_V3)),
  'merge accepts sparse v3': () => isSerializedMergeRow(clone(SPARSE_V3)),
  'merge accepts golden v2': () => isSerializedMergeRow(clone(GOLDEN_V2)),
  'merge accepts rich v2': () => isSerializedMergeRow(clone(RICH_V2)),
  'merge accepts tampered contentHash': () =>
    isSerializedMergeRow({ ...clone(GOLDEN_V3), contentHash: `${'0'.repeat(63)}1` }),
  'merge accepts tampered rowKey': () =>
    isSerializedMergeRow(sealV3({ ...clone(GOLDEN_V3), rowKey: 'v1:golden-machine:codex:other' }, new Set(['rowKey']))),
  'merge accepts tampered sourceFingerprint': () =>
    isSerializedMergeRow(
      sealV3({ ...clone(GOLDEN_V3), sourceFingerprint: 'f'.repeat(64) }, new Set(['sourceFingerprint'])),
    ),
  'merge accepts uppercase contentHash': () =>
    isSerializedMergeRow({ ...clone(GOLDEN_V3), contentHash: String(GOLDEN_V3.contentHash).toUpperCase() }),
  'merge accepts a __proto__ key': () =>
    isSerializedMergeRow(JSON.parse(`{"__proto__":1,${JSON.stringify(GOLDEN_V3).slice(1)}`)),
  'merge accepts null': () => isSerializedMergeRow(null),
  'merge accepts an array': () => isSerializedMergeRow([clone(GOLDEN_V3)]),
  'merge accepts a string': () => isSerializedMergeRow(JSON.stringify(GOLDEN_V3)),
  'merge accepts originProvenance with origin': () =>
    isSerializedMergeRow(sealV3({ ...clone(RICH_V3), originProvenance: 'origin-absent' }, new Set())),
  'merge accepts a superseded status': () =>
    isSerializedMergeRow(sealV3({ ...clone(GOLDEN_V3), status: 'superseded' }, new Set())),
  'merge accepts a deleted status': () =>
    isSerializedMergeRow(sealV3({ ...clone(GOLDEN_V3), status: 'deleted' }, new Set())),
  'merge accepts no model segments': () =>
    isSerializedMergeRow(sealV3({ ...clone(GOLDEN_V3), modelSegments: [] }, new Set())),
  'merge accepts the legacy session label': () =>
    isSerializedMergeRow(sealV3({ ...clone(GOLDEN_V3), partial: true, sessionLabel: 'Golden session ~' }, new Set())),
  'merge accepts a wrong session label': () =>
    isSerializedMergeRow(sealV3({ ...clone(GOLDEN_V3), sessionLabel: 'Other' }, new Set())),
  'legacy migrates golden v2': () => migrateLegacySerializedMergeRow(clone(GOLDEN_V2)) !== null,
  'legacy migrates rich v2': () => migrateLegacySerializedMergeRow(clone(RICH_V2)) !== null,
  'legacy migrates golden v3': () => migrateLegacySerializedMergeRow(clone(GOLDEN_V3)) !== null,
  'legacy migrates v2 with vcs': () =>
    migrateLegacySerializedMergeRow(
      sealV2(
        { ...clone(RICH_V2), source: { ...(RICH_V2.source as JsonRecord), vcs: (GOLDEN_V3.source as JsonRecord).vcs } },
        new Set(),
      ),
    ) !== null,
  'snapshot accepts golden v3 row': () => isSerializedUsageRowWithSource(withoutMergeKeys(clone(GOLDEN_V3))),
  'snapshot accepts a merge row': () => isSerializedUsageRowWithSource(clone(GOLDEN_V3)),
  'snapshot accepts null': () => isSerializedUsageRowWithSource(null),
  'snapshot accepts an array': () => isSerializedUsageRowWithSource([withoutMergeKeys(clone(GOLDEN_V3))]),
};

const NAMED_OUTCOMES: Record<string, boolean> = {
  'merge accepts golden v3': true,
  'merge accepts rich v3': true,
  'merge accepts sparse v3': true,
  'merge accepts golden v2': false,
  'merge accepts rich v2': false,
  'merge accepts tampered contentHash': false,
  'merge accepts tampered rowKey': false,
  'merge accepts tampered sourceFingerprint': false,
  'merge accepts uppercase contentHash': false,
  'merge accepts a __proto__ key': false,
  'merge accepts null': false,
  'merge accepts an array': false,
  'merge accepts a string': false,
  'merge accepts originProvenance with origin': false,
  'merge accepts a superseded status': true,
  'merge accepts a deleted status': true,
  'merge accepts no model segments': false,
  'merge accepts the legacy session label': true,
  'merge accepts a wrong session label': false,
  'legacy migrates golden v2': true,
  'legacy migrates rich v2': true,
  'legacy migrates golden v3': false,
  'legacy migrates v2 with vcs': false,
  'snapshot accepts golden v3 row': true,
  'snapshot accepts a merge row': false,
  'snapshot accepts null': false,
  'snapshot accepts an array': false,
};

describe('stored usage-row guards (characterization, recorded on the hand guards)', () => {
  test('the golden bundles still parse, so the bases are rows a real store holds', () => {
    expect(parseUsageMergeBundle(GOLDEN_V3_BUNDLE_TEXT).rows).toHaveLength(1);
    expect(parseUsageMergeBundle(GOLDEN_V2_BUNDLE_TEXT).rows).toHaveLength(1);
    expect(legacyFingerprint(GOLDEN_V2)).toBe(String(GOLDEN_V2.sourceFingerprint));
  });

  test('named corpus and hostile cases keep their recorded outcome', () => {
    const actual = Object.fromEntries(Object.entries(NAMED_CASES).map(([name, run]) => [name, run()]));
    expect(actual).toEqual(NAMED_OUTCOMES);
  });

  test('every path probed with every value keeps its recorded outcome', () => {
    expect(recordOutcomes()).toEqual(STORED_USAGE_ROW_GUARD_OUTCOMES);
  });
});
