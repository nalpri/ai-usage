import { describe, expect, test } from 'bun:test';
import {
  createUsageMergeBundle,
  deserializeMergeRow,
  mergeRowIdentity,
  parseSerializedMergeRow,
  parseUsageMergeBundle,
  serializeUsageMergeBundle,
  toSerializedMergeRow,
  usageContentHash,
} from './merge-bundle';
import { actualCost, normalizeUsageRow } from './usage-row';

const machine = { id: 'machine-a', label: 'Machine A' };

const row = normalizeUsageRow({
  calls: 1,
  cost: actualCost(null),
  date: new Date('2026-06-01T10:00:00.000Z'),
  durationMs: 1000,
  endDate: new Date('2026-06-01T10:01:00.000Z'),
  harness: 'Codex',
  model: 'gpt-5',
  name: 'Session',
  project: 'ai-usage',
  provider: 'OpenAI',
  tokens: { in: 10, out: 20, cr: 0, cw: 5 },
});

describe('usage merge bundles', () => {
  test('serializes rows with required machine provenance and row hashes', () => {
    const bundle = createUsageMergeBundle({
      generatedAt: new Date('2026-06-19T12:00:00.000Z'),
      machine,
      rows: [{ ...row, source: { harnessKey: 'codex', sourceSessionId: 'session-1' } }],
    });

    expect(bundle.version).toBe(3);
    expect(bundle.rows).toHaveLength(1);
    expect(bundle.rows[0]?.source.machineId).toBe('machine-a');
    expect(bundle.rows[0]?.source.machineLabel).toBe('Machine A');
    expect(bundle.rows[0]?.rowKey).toBe('v1:machine-a:codex:session-1');
    expect(bundle.rows[0]?.contentHash).toHaveLength(64);
    expect(bundle.rows[0]?.origin).toBeUndefined();
  });

  test('round-trips declared origin, absence provenance, and legacy absence', () => {
    const classifierParentId = '11111111-2222-4333-8444-555555555555';
    const serialized = toSerializedMergeRow(
      {
        ...row,
        origin: 'classifier',
        source: {
          harnessKey: 'codex',
          rootSourceSessionId: classifierParentId,
          sourceSessionId: 'classifier-1',
        },
      },
      machine,
    );
    const { origin: _origin, ...legacySerialized } = serialized;
    const unsupported = toSerializedMergeRow(
      {
        ...row,
        originProvenance: 'origin-unsupported',
        source: { harnessKey: 'cursor', sourceSessionId: 'unsupported-1' },
      },
      machine,
    );

    expect(deserializeMergeRow(serialized).origin).toBe('classifier');
    expect(deserializeMergeRow(serialized).source.rootSourceSessionId).toBe(classifierParentId);
    expect(deserializeMergeRow(unsupported).originProvenance).toBe('origin-unsupported');
    expect(deserializeMergeRow(legacySerialized).origin).toBeUndefined();
  });

  test('round-trips attested delegated sessions through merge serialization without changing row identity', () => {
    const source = { harnessKey: 'claude', sourceSessionId: 'synthetic-parent' };
    const parent = { ...row, harness: 'Claude Code', source };
    const legacy = toSerializedMergeRow(parent, machine);
    const delegatedSessions = [
      { harness: 'codex', sourceSessionId: '00000000-0000-4000-8000-000000000001' },
      { harness: 'codex', sourceSessionId: '00000000-0000-4000-8000-000000000002' },
    ] as const;
    const delegated = { ...parent, source: { ...source, delegatedSessions } };
    const serialized = toSerializedMergeRow(delegated, machine);

    expect(serialized.source.delegatedSessions).toEqual(delegatedSessions);
    expect(serialized.rowKey).toBe(legacy.rowKey);
    expect(serialized.sourceFingerprint).toBe(legacy.sourceFingerprint);
    expect(serialized.contentHash).not.toBe(legacy.contentHash);
    expect(parseSerializedMergeRow(JSON.parse(JSON.stringify(serialized)))).toEqual(serialized);
    expect(deserializeMergeRow(serialized).source.delegatedSessions).toEqual(delegatedSessions);
    expect(toSerializedMergeRow(deserializeMergeRow(serialized), machine)).toEqual(serialized);

    const bundle = createUsageMergeBundle({ machine, rows: [parent, delegated] });
    const parsed = parseUsageMergeBundle(serializeUsageMergeBundle(bundle));
    expect(parsed.rows[0]?.source).not.toHaveProperty('delegatedSessions');
    expect(parsed.rows[1]?.source.delegatedSessions).toEqual(delegatedSessions);
    expect(parseSerializedMergeRow(legacy)).toEqual(legacy);
  });

  test('includes delegated sessions in the stored content hash', () => {
    const serialized = toSerializedMergeRow(
      {
        ...row,
        source: {
          harnessKey: 'claude',
          sourceSessionId: 'synthetic-parent',
          delegatedSessions: [{ harness: 'codex', sourceSessionId: 'synthetic-child' }],
        },
      },
      machine,
    );
    const changed = {
      ...serialized,
      source: {
        ...serialized.source,
        delegatedSessions: [{ harness: 'codex', sourceSessionId: 'different-child' }] as const,
      },
    };
    expect(() => parseSerializedMergeRow(changed)).toThrow('invalid row');
    const { contentHash: _staleHash, ...content } = changed;
    const rehashed = { ...content, contentHash: usageContentHash(content) };
    expect(parseSerializedMergeRow(rehashed).source.delegatedSessions).toEqual(changed.source.delegatedSessions);
  });

  test.each([[{ harness: 'claude', sourceSessionId: 'synthetic-child' }], [{ harness: 'codex', sourceSessionId: 42 }]])(
    'rejects malformed persisted delegation facts even with a matching content hash: %j',
    (entry) => {
      const serialized = toSerializedMergeRow(
        { ...row, source: { harnessKey: 'claude', sourceSessionId: 'synthetic-parent' } },
        machine,
      );
      const { contentHash: _previousHash, ...content } = serialized;
      const changed = { ...content, source: { ...content.source, delegatedSessions: [entry] } };
      expect(() => parseSerializedMergeRow({ ...changed, contentHash: usageContentHash(changed) })).toThrow(
        'invalid row',
      );
    },
  );

  test('preserves import artifact provenance separately from project paths', () => {
    const artifactPath = '/imports/cursor-usage.csv';
    const legacy = toSerializedMergeRow(
      {
        ...row,
        project: '',
        source: { harnessKey: 'cursor', sourceSessionId: null, sourcePath: artifactPath },
      },
      machine,
    );
    const bundle = createUsageMergeBundle({
      machine,
      rows: [
        {
          ...row,
          project: '',
          source: { harnessKey: 'cursor', sourceSessionId: null, artifactPath },
        },
      ],
    });
    const parsed = parseUsageMergeBundle(JSON.stringify(bundle));

    expect(parsed.rows[0]?.source.artifactPath).toBe(artifactPath);
    expect(parsed.rows[0]?.source.sourcePath).toBeUndefined();
    expect(parsed.rows[0]?.rowKey).toBe(legacy.rowKey);
    expect(parsed.rows[0]?.sourceFingerprint).toBe(legacy.sourceFingerprint);
  });

  test('carries each row status from a parallel list and keeps row keys and identities', () => {
    const sourced = (sourceSessionId: string) => ({ ...row, source: { harnessKey: 'codex', sourceSessionId } });
    const rows = [sourced('active-1'), sourced('retired-1'), sourced('superseded-1')];
    const bundle = createUsageMergeBundle({ machine, rows, statuses: ['active', 'deleted', 'superseded'] });
    const parsed = parseUsageMergeBundle(serializeUsageMergeBundle(bundle));

    expect(parsed.version).toBe(3);
    expect(parsed.rows.map((item) => [item.source.sourceSessionId, item.status])).toEqual([
      ['active-1', 'active'],
      ['retired-1', 'deleted'],
      ['superseded-1', 'superseded'],
    ]);
    expect(parsed.rows.map((item) => item.rowKey)).toEqual(
      createUsageMergeBundle({ machine, rows }).rows.map((item) => item.rowKey),
    );
    expect(parsed.rows[1]).toEqual(toSerializedMergeRow(sourced('retired-1'), machine, 'deleted'));
    expect(() => createUsageMergeBundle({ machine, rows, statuses: ['active'] })).toThrow(
      'rows and statuses must have the same length',
    );
  });

  test('parses valid bundles and rejects invalid row provenance', () => {
    const bundle = createUsageMergeBundle({ machine, rows: [{ ...row }] });
    expect(parseUsageMergeBundle(JSON.stringify(bundle)).machine.id).toBe('machine-a');
    expect(() => parseUsageMergeBundle(JSON.stringify({ ...bundle, version: 1 }))).toThrow('invalid rows');
    expect(() => parseUsageMergeBundle(JSON.stringify({ ...bundle, version: 2 }))).toThrow('invalid rows');

    const invalid = { ...bundle, rows: [{ ...bundle.rows[0], source: { harnessKey: 'codex' } }] };
    expect(() => parseUsageMergeBundle(JSON.stringify(invalid))).toThrow('invalid rows');
  });

  test('migrates genuine v1 and v2 row hashes created before VCS joined the fingerprint', () => {
    const bundle = createUsageMergeBundle({ generatedAt: new Date('2026-06-19T12:00:00.000Z'), machine, rows: [row] });
    const current = bundle.rows[0]!;
    const legacySourceFingerprint = usageContentHash({
      activeDate: current.activeDate,
      date: current.date,
      endDate: current.endDate,
      harness: current.harness,
      model: current.model,
      models: current.models ?? [],
      name: current.name,
      project: current.project,
      provider: current.provider,
      sourcePath: current.source.sourcePath ?? current.source.artifactPath ?? null,
      tokenTotal: current.tokenTotal,
    });
    const { contentHash: _currentContentHash, ...legacyContent } = current;
    const legacyRow = {
      ...legacyContent,
      sourceFingerprint: legacySourceFingerprint,
      contentHash: usageContentHash({ ...legacyContent, sourceFingerprint: legacySourceFingerprint }),
    };

    for (const version of [1, 2]) {
      const parsed = parseUsageMergeBundle(JSON.stringify({ ...bundle, rows: [legacyRow], version }));
      expect(parsed.version).toBe(3);
      expect(parsed.rows[0]?.source.vcs).toBeUndefined();
      expect(parsed.rows[0]?.sourceFingerprint).not.toBe(legacySourceFingerprint);
      expect(() => parseSerializedMergeRow(parsed.rows[0])).not.toThrow();
    }
  });

  test('preserves VCS in v3, rejects it under v2, and changes content without changing identity', () => {
    const vcs = {
      branches: [],
      headCommit: null,
      partial: false,
      pullRequests: [],
      repository: {
        host: 'github.com',
        ownerPath: 'example/project',
        provenance: 'harness-recorded' as const,
        webUrl: 'https://github.com/example/project',
      },
    };
    const withoutVcs = toSerializedMergeRow(
      { ...row, source: { harnessKey: 'codex', sourceSessionId: 'stable-vcs' } },
      machine,
    );
    const withVcs = toSerializedMergeRow(
      { ...row, source: { harnessKey: 'codex', sourceSessionId: 'stable-vcs', vcs } },
      machine,
    );
    const bundle = createUsageMergeBundle({
      machine,
      rows: [{ ...row, source: { harnessKey: 'codex', sourceSessionId: 'stable-vcs', vcs } }],
    });

    expect(parseUsageMergeBundle(serializeUsageMergeBundle(bundle)).rows[0]?.source.vcs).toEqual(vcs);
    expect(withVcs.rowKey).toBe(withoutVcs.rowKey);
    expect(withVcs.sourceFingerprint).not.toBe(withoutVcs.sourceFingerprint);
    expect(withVcs.contentHash).not.toBe(withoutVcs.contentHash);
    expect(() => parseUsageMergeBundle(JSON.stringify({ ...bundle, version: 2 }))).toThrow('legacy v2');
  });

  test('rejects malformed dates, numbers, derived fields, and unknown row fields', () => {
    const bundle = createUsageMergeBundle({ machine, rows: [{ ...row }] });
    const serialized = bundle.rows[0]!;
    const invalidRows = [
      { ...serialized, date: 'not-a-date' },
      { ...serialized, tokIn: Number.POSITIVE_INFINITY },
      { ...serialized, models: ['gpt-5', 1] },
      { ...serialized, costQuota: -1 },
      { ...serialized, origin: 'automated' },
      { ...serialized, subagent: 'yes' },
      { ...serialized, tokenTotal: serialized.tokenTotal + 1 },
      { ...serialized, unexpected: 'field' },
    ];

    for (const invalidRow of invalidRows) {
      expect(() => parseSerializedMergeRow(invalidRow)).toThrow('invalid row');
    }
    expect(() => parseUsageMergeBundle(JSON.stringify({ ...bundle, generatedAt: '2026-02-31' }))).toThrow(
      'invalid generatedAt',
    );
  });

  test('keeps strict source and warning validation after sharing serialized usage validators', () => {
    const warning = {
      groupId: 'group-1',
      groupName: 'Group 1',
      harness: 'codex',
      message: 'Grouping needs attention',
      operation: 'groupProjects',
      path: '/tmp/history.jsonl',
      reason: 'partial-group' as const,
      selectors: [{ machineId: machine.id, project: 'ai-usage' }],
      sql: 'select 1',
    };
    const bundle = createUsageMergeBundle({ machine, rows: [{ ...row }], warnings: [warning] });

    expect(parseUsageMergeBundle(JSON.stringify(bundle)).warnings).toEqual([warning]);

    const serialized = bundle.rows[0]!;
    const invalidSources = [
      { ...serialized.source, harnessKey: '' },
      { ...serialized.source, sourceSessionId: undefined },
      { ...serialized.source, unexpected: true },
    ];
    for (const source of invalidSources) {
      expect(() => parseSerializedMergeRow({ ...serialized, source })).toThrow('invalid row');
    }
    expect(() =>
      parseUsageMergeBundle(JSON.stringify({ ...bundle, warnings: [{ ...warning, unexpected: true }] })),
    ).toThrow('invalid warnings');
  });

  test('rejects correctly hashed rows with impossible negative or fractional metrics', () => {
    const invalidRows = [
      toSerializedMergeRow({ ...row, tokIn: -1 }, machine),
      toSerializedMergeRow({ ...row, calls: 1.5 }, machine),
      toSerializedMergeRow({ ...row, durationMs: -1 }, machine),
      toSerializedMergeRow({ ...row, costApprox: -0.01 }, machine),
      toSerializedMergeRow({ ...row, linesAdded: 0.5 }, machine),
    ];

    for (const invalidRow of invalidRows) {
      expect(() => parseSerializedMergeRow(invalidRow)).toThrow('invalid row');
    }
  });

  test('preserves model segments and rejects correctly hashed rows with incoherent model attribution', () => {
    const segmented = normalizeUsageRow({
      calls: 2,
      cost: actualCost(null),
      date: new Date('2026-06-01T10:00:00.000Z'),
      endDate: new Date('2026-06-01T10:01:00.000Z'),
      harness: 'Codex',
      model: 'gpt-5',
      modelSegments: [
        {
          costApprox: 1,
          costKnown: true,
          model: 'gpt-5',
          tokCr: 0,
          tokCw: 0,
          tokIn: 10,
          tokOut: 0,
        },
        {
          costApprox: 0,
          costKnown: false,
          model: 'claude-sonnet',
          tokCr: 0,
          tokCw: 0,
          tokIn: 0,
          tokOut: 20,
        },
      ],
      models: ['gpt-5', 'claude-sonnet'],
      name: 'Mixed session',
      project: 'ai-usage',
      provider: 'OpenAI',
      titleSource: 'first-prompt',
      tokens: { cr: 0, cw: 0, in: 0, out: 0 },
    });
    const serialized = toSerializedMergeRow(segmented, machine);
    const { modelSegments, ...unsegmented } = segmented;
    if (!modelSegments) {
      throw new Error('Expected a segmented usage row');
    }

    expect(parseSerializedMergeRow(serialized).modelSegments).toEqual(modelSegments);
    expect(deserializeMergeRow(serialized).titleSource).toBe('first-prompt');
    expect(() =>
      parseUsageMergeBundle(JSON.stringify({ ...createUsageMergeBundle({ machine, rows: [segmented] }), version: 1 })),
    ).toThrow('legacy v1');

    const invalidRows = [
      toSerializedMergeRow({ ...segmented, tokIn: segmented.tokIn + 1 }, machine),
      toSerializedMergeRow({ ...segmented, costApprox: segmented.costApprox + 0.1 }, machine),
      toSerializedMergeRow({ ...segmented, costKnown: true }, machine),
      toSerializedMergeRow(
        {
          ...segmented,
          modelSegments: modelSegments.map((segment, index) => (index === 0 ? { ...segment, model: '' } : segment)),
        },
        machine,
      ),
      toSerializedMergeRow(
        {
          ...segmented,
          modelSegments: modelSegments.map((segment, index) =>
            index === 1 ? { ...segment, model: modelSegments[0]!.model } : segment,
          ),
        },
        machine,
      ),
      toSerializedMergeRow({ ...segmented, model: 'forged-dominant-model' }, machine),
      toSerializedMergeRow({ ...segmented, models: [modelSegments[0]!.model] }, machine),
      toSerializedMergeRow(
        {
          ...unsegmented,
          model: '',
          models: ['gpt-5'],
        },
        machine,
      ),
    ];
    for (const invalidRow of invalidRows) {
      expect(() => parseSerializedMergeRow(invalidRow)).toThrow('invalid row');
    }
  });

  test('rejects tampered identities and content hashes', () => {
    const bundle = createUsageMergeBundle({ machine, rows: [{ ...row }] });
    const serialized = bundle.rows[0]!;

    expect(() => parseSerializedMergeRow({ ...serialized, rowKey: `${serialized.rowKey}-forged` })).toThrow(
      'invalid row',
    );
    expect(() => parseSerializedMergeRow({ ...serialized, contentHash: '0'.repeat(64) })).toThrow('invalid row');
    expect(() => parseSerializedMergeRow({ ...serialized, sourceFingerprint: 'f'.repeat(64) })).toThrow('invalid row');
  });

  test('rejects rows forged into a different machine namespace', () => {
    const machineB = { id: 'machine-b', label: 'Machine B' };
    const bundle = createUsageMergeBundle({ machine: machineB, rows: [] });
    const forgedRow = toSerializedMergeRow(row, machine);

    expect(() => parseUsageMergeBundle(JSON.stringify({ ...bundle, rows: [forgedRow] }))).toThrow(
      'machineId does not match',
    );
  });

  test('keeps row keys stable while content hashes change with row content', () => {
    const first = toSerializedMergeRow(
      { ...row, source: { harnessKey: 'codex', sourceSessionId: 'session-1' } },
      machine,
    );
    const updated = toSerializedMergeRow(
      { ...row, tokOut: row.tokOut + 1, source: { harnessKey: 'codex', sourceSessionId: 'session-1' } },
      machine,
    );

    expect(updated.rowKey).toBe(first.rowKey);
    expect(updated.contentHash).not.toBe(first.contentHash);
  });

  test('uses a deterministic fallback key when a source session id is absent', () => {
    const source = { harnessKey: 'codex', sourceSessionId: null, machineId: machine.id, machineLabel: machine.label };
    const identity = mergeRowIdentity(toSerializedMergeRow({ ...row }, machine), source);

    expect(identity.rowKey.startsWith('v1:machine-a:codex:')).toBe(true);
    expect(identity.sourceFingerprint).toHaveLength(64);
  });

  test('keeps the fallback key stable when only volatile fields change', () => {
    const base = { ...row, source: { harnessKey: 'codex', sourceSessionId: null } };
    const first = toSerializedMergeRow(base, machine);
    const grown = toSerializedMergeRow({ ...base, tokOut: row.tokOut + 100 }, machine);

    // Same logical row recollected with more tokens keeps its key but a fresh content hash and fingerprint.
    expect(grown.rowKey).toBe(first.rowKey);
    expect(grown.contentHash).not.toBe(first.contentHash);
    expect(grown.sourceFingerprint).not.toBe(first.sourceFingerprint);
  });

  test('gives distinct fallback keys to logically distinct rows', () => {
    const source = { harnessKey: 'codex', sourceSessionId: null };
    const a = toSerializedMergeRow({ ...row, project: 'project-a', source }, machine);
    const b = toSerializedMergeRow({ ...row, project: 'project-b', source }, machine);

    expect(a.rowKey).not.toBe(b.rowKey);
  });

  test('parseSerializedMergeRow validates a single row', () => {
    const [serialized] = createUsageMergeBundle({ machine, rows: [{ ...row }] }).rows;
    expect(parseSerializedMergeRow(serialized).rowKey).toBe(serialized!.rowKey);
    expect(() => parseSerializedMergeRow({ ...serialized, source: { harnessKey: 'codex' } })).toThrow('invalid row');
  });

  test('serializes canonical merge bytes and rejects limit plus one', () => {
    const bundle = createUsageMergeBundle({ machine, rows: [{ ...row, name: 'multi-byte café 🚀' }] });
    const text = serializeUsageMergeBundle(bundle);
    const bytes = new TextEncoder().encode(text).byteLength;
    expect(parseUsageMergeBundle(text)).toEqual(bundle);
    expect(serializeUsageMergeBundle(bundle, bytes)).toBe(text);
    expect(() => serializeUsageMergeBundle(bundle, bytes - 1)).toThrow(`${bytes} bytes; maximum is ${bytes - 1}`);
  });
});
