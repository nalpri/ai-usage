import { describe, expect, test } from 'bun:test';
import { MAX_PORTABLE_USAGE_ROWS } from './portable-usage';
import { createProviderStatusDataset } from './provider-status';
import {
  createUsageSnapshot,
  deserializeSnapshotRow,
  mergeUsageSnapshots,
  parseUsageSnapshot,
  serializeUsageSnapshot,
  snapshotPlatform,
  type UsageSnapshotSource,
} from './snapshot';
import type { SourcedRow } from './types';

const row = (name: string, sourceSessionId: string | null, overrides: Partial<SourcedRow> = {}): SourcedRow => ({
  date: new Date('2026-01-01T00:00:00.000Z'),
  endDate: new Date('2026-01-01T00:01:00.000Z'),
  harness: 'Codex',
  provider: 'Codex API',
  name,
  model: 'gpt-5.3-codex',
  project: 'ai-usage',
  tokIn: 10,
  tokOut: 5,
  tokCr: 0,
  tokCw: 0,
  costActual: 0.1,
  costApprox: 0.1,
  costKnown: true,
  calls: 1,
  durationMs: 60_000,
  turns: 1,
  tools: 0,
  linesAdded: null,
  linesDeleted: null,
  source: { harnessKey: 'codex', sourceSessionId },
  ...overrides,
});

const machine = { id: 'machine-1', label: 'Machine 1' };
const snapshotSource: Required<Pick<UsageSnapshotSource, 'hostname' | 'platform'>> = {
  hostname: 'host-test',
  platform: 'linux',
};

const currentSnapshot = () =>
  createUsageSnapshot({
    source: snapshotSource,
    appVersion: null,
    generatedAt: new Date('2026-01-01T00:00:00.000Z'),
    machine,
    rows: [row('a', 'session-1')],
  });

const parseSnapshot = (snapshot: unknown) => () => parseUsageSnapshot(JSON.stringify(snapshot));

describe('usage snapshots', () => {
  test('records the host facts its caller passes, never its own', () => {
    const snapshot = createUsageSnapshot({
      appVersion: '1.2.3',
      machine,
      rows: [row('a', 'session-1')],
      source: { hostname: 'host-a', platform: 'macos' },
    });

    expect(snapshot.source).toEqual({ appVersion: '1.2.3', hostname: 'host-a', platform: 'macos' });
    expect(parseUsageSnapshot(serializeUsageSnapshot(snapshot)).source).toEqual(snapshot.source);
  });

  test('maps a Node platform name to a snapshot platform', () => {
    expect(snapshotPlatform('darwin')).toBe('macos');
    expect(snapshotPlatform('win32')).toBe('windows');
    expect(snapshotPlatform('linux')).toBe('linux');
    expect(snapshotPlatform('freebsd')).toBe('linux');
  });

  test('serializes rows with machine provenance', () => {
    const snapshot = createUsageSnapshot({
      source: snapshotSource,
      machine,
      rows: [row('a', 'session-1')],
    });

    expect(snapshot.schemaVersion).toBe(3);
    expect(snapshot.rows[0]?.origin).toBeUndefined();
    expect(snapshot.rows[0]?.source).toMatchObject({
      machineId: 'machine-1',
      machineLabel: 'Machine 1',
      harnessKey: 'codex',
      sourceSessionId: 'session-1',
    });
  });

  test('accepts exact legacy marker labels while emitting undecorated labels', () => {
    const snapshot = currentSnapshot();
    const currentRow = snapshot.rows[0];
    if (!currentRow) {
      throw new Error('Expected a current snapshot row');
    }
    const legacyRow = {
      ...currentRow,
      ambiguous: true,
      partial: true,
      sessionLabel: 'a ~ ↳ ? (usage unavailable)',
      subagent: true,
      usageUnavailable: true,
    };

    expect(parseUsageSnapshot(JSON.stringify({ ...snapshot, rows: [legacyRow] })).rows[0]?.sessionLabel).toBe(
      'a ~ ↳ ? (usage unavailable)',
    );
    expect(snapshot.rows[0]?.sessionLabel).toBe('a');
  });

  test('preserves declared origin and preserves legacy absence', () => {
    const classifierParentId = '11111111-2222-4333-8444-555555555555';
    const snapshot = createUsageSnapshot({
      source: snapshotSource,
      machine,
      rows: [
        row('classifier', 'classifier-1', {
          origin: 'classifier',
          source: {
            harnessKey: 'codex',
            rootSourceSessionId: classifierParentId,
            sourceSessionId: 'classifier-1',
          },
        }),
      ],
    });
    const parsed = parseUsageSnapshot(JSON.stringify(snapshot));
    const classifier = parsed.rows[0];
    if (!classifier) {
      throw new Error('Expected classifier snapshot row');
    }
    const { origin: _origin, ...legacyClassifier } = classifier;

    expect(classifier.origin).toBe('classifier');
    expect(classifier.source.rootSourceSessionId).toBe(classifierParentId);
    expect(deserializeSnapshotRow(legacyClassifier).origin).toBeUndefined();
  });

  test('carries attested delegated sessions through a snapshot', () => {
    const delegatedSessions = [{ harness: 'codex' as const, sourceSessionId: '01a00000-0000-7000-8000-000000000001' }];
    const snapshot = createUsageSnapshot({
      source: snapshotSource,
      machine,
      rows: [
        row('parent', 'parent-1', { source: { delegatedSessions, harnessKey: 'claude', sourceSessionId: 'parent-1' } }),
      ],
    });
    const parent = parseUsageSnapshot(JSON.stringify(snapshot)).rows[0];
    if (!parent) {
      throw new Error('Expected the parent snapshot row');
    }

    expect(parent.source.delegatedSessions).toEqual(delegatedSessions);
    expect(deserializeSnapshotRow(parent).source?.delegatedSessions).toEqual(delegatedSessions);
  });

  test('preserves absent-origin provenance through a serialized snapshot merge', () => {
    const snapshot = createUsageSnapshot({
      source: snapshotSource,
      machine,
      rows: [
        row('unsupported', 'unsupported-1', {
          originProvenance: 'origin-unsupported',
        }),
      ],
    });
    const parsed = parseUsageSnapshot(serializeUsageSnapshot(snapshot));
    const mergedRow = mergeUsageSnapshots([parsed]).rows[0];

    expect(mergedRow?.origin).toBeUndefined();
    expect(mergedRow?.originProvenance).toBe('origin-unsupported');
  });

  test('round-trips snapshots emitted without an application version', () => {
    const snapshot = currentSnapshot();

    expect(parseUsageSnapshot(JSON.stringify(snapshot))).toEqual(snapshot);
    expect(snapshot.source.appVersion).toBeNull();
  });

  test('preserves bounded VCS context through a v3 snapshot roundtrip', () => {
    const vcs = {
      branches: [
        {
          firstObservedAt: '2026-01-01T00:00:00.000Z',
          lastObservedAt: '2026-01-01T00:01:00.000Z',
          name: 'main',
          provenance: 'harness-recorded' as const,
          webUrl: 'https://github.com/example/project/tree/main',
        },
      ],
      headCommit: {
        hash: '0123456789abcdef',
        observedAt: '2026-01-01T00:01:00.000Z',
        provenance: 'harness-recorded' as const,
        webUrl: 'https://github.com/example/project/commit/0123456789abcdef',
      },
      partial: false,
      pullRequests: [
        {
          number: 27,
          observedAt: '2026-01-01T00:01:00.000Z',
          repository: 'example/project',
          url: 'https://github.com/example/project/pull/27',
        },
      ],
      repository: {
        host: 'github.com',
        ownerPath: 'example/project',
        provenance: 'harness-recorded' as const,
        webUrl: 'https://github.com/example/project',
      },
    };
    const snapshot = createUsageSnapshot({
      source: snapshotSource,
      machine,
      rows: [{ ...row('vcs', 'vcs'), source: { harnessKey: 'codex', sourceSessionId: 'vcs', vcs } }],
    });

    expect(parseUsageSnapshot(serializeUsageSnapshot(snapshot)).rows[0]?.source.vcs).toEqual(vcs);
  });

  test('migrates legacy v1/v2 snapshots and rejects newer fields under old versions', () => {
    const snapshot = currentSnapshot();

    expect(parseUsageSnapshot(JSON.stringify({ ...snapshot, schemaVersion: 1 })).schemaVersion).toBe(3);
    expect(parseUsageSnapshot(JSON.stringify({ ...snapshot, schemaVersion: 2 })).schemaVersion).toBe(3);

    const segmented = createUsageSnapshot({
      source: snapshotSource,
      machine,
      rows: [
        row('segmented', 'segmented', {
          modelSegments: [
            {
              costApprox: 0.1,
              costKnown: true,
              model: 'gpt-5.3-codex',
              tokCr: 0,
              tokCw: 0,
              tokIn: 10,
              tokOut: 5,
            },
          ],
        }),
      ],
    });
    expect(() => parseUsageSnapshot(JSON.stringify({ ...segmented, schemaVersion: 1 }))).toThrow('legacy v1');

    const withVcs = createUsageSnapshot({
      source: snapshotSource,
      machine,
      rows: [
        {
          ...row('vcs', 'vcs'),
          source: {
            harnessKey: 'codex',
            sourceSessionId: 'vcs',
            vcs: { branches: [], headCommit: null, partial: false, pullRequests: [], repository: null },
          },
        },
      ],
    });
    expect(() => parseUsageSnapshot(JSON.stringify({ ...withVcs, schemaVersion: 2 }))).toThrow('legacy v2');
  });

  test('rejects unknown top-level fields and malformed snapshot identity', () => {
    const snapshot = currentSnapshot();
    const invalidSnapshots = [
      [{ ...snapshot, unexpected: true }, 'unknown fields'],
      [{ ...snapshot, schemaVersion: 4 }, 'schemaVersion'],
      [{ ...snapshot, snapshotId: '' }, 'snapshotId'],
      [{ ...snapshot, generatedAt: '2026-01-01T00:00:00Z' }, 'generatedAt'],
      [{ ...snapshot, machine: { ...snapshot.machine, id: '' } }, 'machine'],
      [{ ...snapshot, machine: { ...snapshot.machine, extra: true } }, 'machine'],
    ] as const;

    for (const [invalidSnapshot, message] of invalidSnapshots) {
      expect(parseSnapshot(invalidSnapshot)).toThrow(message);
    }
  });

  test('validates source platform, hostname, and application version shapes', () => {
    const snapshot = currentSnapshot();
    const withSource = (source: unknown) => ({ ...snapshot, source });
    const invalidSources = [
      { ...snapshot.source, appVersion: '' },
      { ...snapshot.source, appVersion: 1 },
      { ...snapshot.source, hostname: 1 },
      { ...snapshot.source, platform: 'freebsd' },
      { ...snapshot.source, unexpected: true },
      null,
    ];

    for (const source of invalidSources) {
      expect(parseSnapshot(withSource(source))).toThrow('source');
    }

    expect(parseUsageSnapshot(JSON.stringify(withSource({ appVersion: '0.1.0', platform: 'linux' }))).source).toEqual({
      appVersion: '0.1.0',
      platform: 'linux',
    });
  });

  test('rejects malformed metrics, timestamps, and derived row fields atomically', () => {
    const snapshot = currentSnapshot();
    const serialized = snapshot.rows[0]!;
    const invalidRows = [
      { ...serialized, date: 'not-a-date' },
      { ...serialized, endDate: '2026-01-01T00:01:00Z' },
      { ...serialized, tokIn: -1 },
      { ...serialized, tokOut: Number.POSITIVE_INFINITY },
      { ...serialized, calls: 1.5 },
      { ...serialized, durationMs: -1 },
      { ...serialized, costApprox: -0.01 },
      { ...serialized, costActual: -0.01 },
      { ...serialized, linesAdded: 0.5 },
      { ...serialized, activeDate: serialized.date },
      { ...serialized, freshTokens: serialized.freshTokens + 1 },
      { ...serialized, lineDelta: 1 },
      { ...serialized, sessionLabel: 'forged' },
      { ...serialized, tokenTotal: serialized.tokenTotal + 1 },
      { ...serialized, unexpected: true },
    ];

    for (const invalidRow of invalidRows) {
      expect(parseSnapshot({ ...snapshot, rows: [invalidRow] })).toThrow('invalid row');
    }
    expect(() =>
      parseUsageSnapshot(JSON.stringify(snapshot).replace('"costActual":0.1', '"costActual":1e400')),
    ).toThrow('invalid row');
  });

  test('requires strict row source identity and matching machine provenance', () => {
    const snapshot = currentSnapshot();
    const serialized = snapshot.rows[0]!;
    const source = serialized.source;
    const invalidSources = [
      { ...source, harnessKey: '' },
      { ...source, sourceSessionId: 1 },
      { ...source, sourceSessionId: undefined },
      { ...source, machineId: 'forged-machine' },
      { ...source, machineLabel: 'Forged machine' },
      { ...source, unexpected: true },
    ];

    for (const invalidSource of invalidSources) {
      expect(parseSnapshot({ ...snapshot, rows: [{ ...serialized, source: invalidSource }] })).toThrow('row');
    }
  });

  test('validates warnings through the merge-bundle warning contract', () => {
    const snapshot = currentSnapshot();
    const validWarning = {
      groupId: 'group-1',
      groupName: 'Group 1',
      harness: 'codex',
      message: 'Grouping needs attention',
      operation: 'groupProjects',
      path: '/tmp/history.jsonl',
      reason: 'partial-group' as const,
      selectors: [{ machineId: 'machine-1', project: 'ai-usage' }],
      sql: 'select 1',
    };

    expect(parseUsageSnapshot(JSON.stringify({ ...snapshot, warnings: [validWarning] })).warnings).toEqual([
      validWarning,
    ]);

    const invalidWarnings = [
      { ...validWarning, message: 1 },
      { ...validWarning, reason: 'invented-reason' },
      { ...validWarning, selectors: [{}] },
      { ...validWarning, unexpected: true },
    ];
    for (const warning of invalidWarnings) {
      expect(parseSnapshot({ ...snapshot, warnings: [warning] })).toThrow('warnings');
    }
  });

  test('requires JSON-safe object facets', () => {
    const snapshot = currentSnapshot();
    const facets = { nested: { enabled: true, nullable: null }, values: ['a', 1] };

    expect(parseUsageSnapshot(JSON.stringify({ ...snapshot, facets })).facets).toEqual(facets);
    for (const invalidFacets of [null, [], 'facet']) {
      expect(parseSnapshot({ ...snapshot, facets: invalidFacets })).toThrow('facets');
    }
    expect(() =>
      parseUsageSnapshot(JSON.stringify(snapshot).replace('"rows"', '"facets":{"value":1e400},"rows"')),
    ).toThrow('facets');
  });

  test('accepts the manual-merge row boundary and rejects any row beyond it', () => {
    const snapshot = currentSnapshot();
    const rows = Array.from({ length: MAX_PORTABLE_USAGE_ROWS }, () => snapshot.rows[0]);

    expect(parseUsageSnapshot(JSON.stringify({ ...snapshot, rows })).rows).toHaveLength(MAX_PORTABLE_USAGE_ROWS);
    rows.push(snapshot.rows[0]!);
    expect(parseSnapshot({ ...snapshot, rows })).toThrow('50001 rows; maximum is 50000');
  });

  test('serializes one canonical UTF-8 document and enforces its exact byte boundary', () => {
    const snapshot = currentSnapshot();
    const text = serializeUsageSnapshot(snapshot);
    const bytes = new TextEncoder().encode(text).byteLength;
    expect(text.endsWith('\n')).toBe(true);
    expect(serializeUsageSnapshot(snapshot, bytes)).toBe(text);
    expect(() => serializeUsageSnapshot(snapshot, bytes - 1)).toThrow(`${bytes} bytes; maximum is ${bytes - 1}`);
  });

  test('preserves import artifact provenance separately from project paths', () => {
    const artifactPath = '/imports/cursor-usage.csv';
    const snapshot = createUsageSnapshot({
      source: snapshotSource,
      machine,
      rows: [
        {
          ...row('cursor export', ''),
          project: '',
          source: { harnessKey: 'cursor', sourceSessionId: null, artifactPath },
        },
      ],
    });

    const parsed = parseUsageSnapshot(JSON.stringify(snapshot));
    const [mergedRow] = mergeUsageSnapshots([parsed]).rows;

    expect(parsed.rows[0]?.source.artifactPath).toBe(artifactPath);
    expect(parsed.rows[0]?.source.sourcePath).toBeUndefined();
    expect(mergedRow?.source.artifactPath).toBe(artifactPath);
    expect(mergedRow?.source.sourcePath).toBeUndefined();
  });

  test('preserves per-model attribution through snapshot parsing and merging', () => {
    const modelSegments = [
      {
        costApprox: 0.08,
        costKnown: true,
        model: 'gpt-5.3-codex',
        tokCr: 0,
        tokCw: 0,
        tokIn: 10,
        tokOut: 0,
      },
      {
        costApprox: 0.02,
        costKnown: true,
        model: 'gpt-5.3-codex-mini',
        tokCr: 0,
        tokCw: 0,
        tokIn: 0,
        tokOut: 5,
      },
    ];
    const snapshot = createUsageSnapshot({
      source: snapshotSource,
      machine,
      rows: [
        row('mixed-model', 'session-mixed', {
          modelSegments,
          models: ['gpt-5.3-codex', 'gpt-5.3-codex-mini'],
          titleSource: 'first-prompt',
        }),
      ],
    });

    const parsed = parseUsageSnapshot(JSON.stringify(snapshot));
    const [mergedRow] = mergeUsageSnapshots([parsed]).rows;

    expect(parsed.rows[0]?.modelSegments).toEqual(modelSegments);
    expect(mergedRow?.modelSegments).toEqual(modelSegments);
    expect(mergedRow?.titleSource).toBe('first-prompt');
  });

  test('parses and dedupes repeated snapshots by source session', () => {
    const older = createUsageSnapshot({
      source: snapshotSource,
      machine,
      generatedAt: new Date('2026-01-01T00:00:00.000Z'),
      rows: [row('older', 'session-1', { tokIn: 1 })],
    });
    const newer = createUsageSnapshot({
      source: snapshotSource,
      machine,
      generatedAt: new Date('2026-01-01T00:05:00.000Z'),
      rows: [row('newer', 'session-1', { tokIn: 2 })],
    });

    const parsed = parseUsageSnapshot(JSON.stringify(older));
    const merged = mergeUsageSnapshots([parsed, newer]);

    expect(merged.rows).toHaveLength(1);
    expect(merged.rows[0]?.name).toBe('newer');
    expect(merged.duplicatesDropped).toBe(1);
    expect(merged.warnings).toHaveLength(1);
  });

  test('keeps first-key order and compares duplicates against the current winner, including fallback keys', () => {
    const first = row('first', 'a');
    const anonymous = row('anonymous', null);
    const sameExport = createUsageSnapshot({
      source: snapshotSource,
      machine,
      generatedAt: new Date('2026-01-02T00:00:00.000Z'),
      rows: [
        first,
        anonymous,
        row('second', 'b'),
        row('updated', 'a'),
        anonymous,
        { ...anonymous, calls: 2 },
        { ...anonymous, tokIn: 20 },
      ],
    });
    const notice = { operation: 'collect', message: 'Older snapshot warning' };
    const older = createUsageSnapshot({
      source: snapshotSource,
      machine,
      generatedAt: new Date('2026-01-01T00:00:00.000Z'),
      rows: [first],
      warnings: [notice],
    });
    const merged = mergeUsageSnapshots([sameExport, older]);
    expect(merged.rows.map(({ name, calls, tokIn }) => [name, calls, tokIn])).toEqual([
      ['updated', 1, 10],
      ['anonymous', 2, 10],
      ['second', 1, 10],
      ['anonymous', 1, 20],
    ]);
    expect(merged.duplicatesDropped).toBe(4);
    const conflict = (key: string) => ({
      key,
      message: 'Duplicate source row differs; kept newest snapshot row',
      operation: 'mergeUsageSnapshots',
    });
    expect(merged.warnings).toEqual([
      conflict('machine-1|codex|a'),
      conflict('machine-1|Codex|2026-01-01T00:01:00.000Z|gpt-5.3-codex||ai-usage|anonymous|15'),
      notice,
      conflict('machine-1|codex|a'),
    ]);
  });

  test('serializes and merges report warnings', () => {
    const snapshot = createUsageSnapshot({
      source: snapshotSource,
      machine,
      rows: [row('a', 'session-1')],
      warnings: [{ harness: 'opencode', operation: 'sqlite.all', message: 'Failed to read OpenCode history' }],
    });

    const parsed = parseUsageSnapshot(JSON.stringify(snapshot));
    const merged = mergeUsageSnapshots([parsed]);

    expect(parsed.warnings?.[0]?.message).toBe('Failed to read OpenCode history');
    expect(merged.warnings[0]).toMatchObject({
      harness: 'opencode',
      operation: 'sqlite.all',
      message: 'Failed to read OpenCode history',
    });
  });

  test('preserves unknown datasets and merges known provider status datasets', () => {
    const providerStatus = createProviderStatusDataset(
      [
        {
          key: 'codex',
          label: 'Codex',
          generatedAt: '2026-01-01T00:00:00.000Z',
          machineId: 'machine-1',
          machineLabel: 'Machine 1',
          source: 'local-history',
          state: 'ok',
          windows: [],
        },
      ],
      new Date('2026-01-01T00:00:00.000Z'),
    );
    const snapshot = createUsageSnapshot({
      source: snapshotSource,
      machine,
      generatedAt: new Date('2026-01-03T00:00:00.000Z'),
      rows: [row('a', 'session-1')],
      datasets: { providerStatus, futureSkills: { preserved: true } },
    });

    const parsed = parseUsageSnapshot(JSON.stringify(snapshot));
    const observed = new Date('2026-01-02T00:00:00.000Z');
    const fresherStatus = createProviderStatusDataset(
      providerStatus.providers.map((provider) => ({ ...provider, generatedAt: observed.toISOString() })),
      observed,
    );
    const olderSnapshot = createUsageSnapshot({
      source: snapshotSource,
      machine,
      generatedAt: observed,
      rows: [],
      datasets: { providerStatus: fresherStatus, futureSkills: { preserved: false }, other: 'retained' },
    });
    const merged = mergeUsageSnapshots([parsed, olderSnapshot]);

    expect(parsed.datasets?.futureSkills).toEqual({ preserved: true });
    expect(merged.datasets?.futureSkills).toEqual({ preserved: true });
    expect(merged.datasets?.other).toBe('retained');
    expect(merged.datasets?.providerStatus).toEqual(fresherStatus);
    expect(merged.datasets?.providerStatus?.providers[0]).toMatchObject({
      key: 'codex',
      machineId: 'machine-1',
      machineLabel: 'Machine 1',
    });
  });

  test('ignores retired datasets while validating current and retaining JSON-safe future datasets', () => {
    const snapshot = currentSnapshot();
    const futureDataset = { schemaVersion: 2, payload: { values: [1, true, null] } };
    const providerStatus = createProviderStatusDataset([
      {
        generatedAt: '2026-01-01T00:00:00.000Z',
        key: 'codex',
        label: 'Codex',
        source: 'local-history',
        state: 'ok',
        windows: [],
      },
    ]);

    for (const schemaVersion of [1, 2, 3]) {
      for (const retired of [null, [{ commitHash: 'old' }]]) {
        const parsed = parseUsageSnapshot(
          JSON.stringify({
            ...snapshot,
            schemaVersion,
            datasets: { cursorCommitAttribution: retired, futureDataset },
            facets: { cursor: { commitAttribution: retired }, retained: { ok: true } },
          }),
        );
        expect(parsed.datasets).toEqual({ futureDataset });
        expect(parsed.facets).toEqual({ retained: { ok: true } });
        expect(mergeUsageSnapshots([parsed]).datasets).toEqual({ futureDataset });
      }
    }

    const invalidDatasets = [
      null,
      [],
      { providerStatus: { generatedAt: snapshot.generatedAt, providers: [], schemaVersion: 2 } },
      { providerStatus: { ...providerStatus, unexpected: true } },
      {
        providerStatus: {
          ...providerStatus,
          providers: [{ ...providerStatus.providers[0], unexpected: true }],
        },
      },
    ];
    for (const invalid of invalidDatasets) {
      expect(parseSnapshot({ ...snapshot, datasets: invalid })).toThrow('datasets');
    }
    expect(() =>
      parseUsageSnapshot(JSON.stringify(snapshot).replace('"rows"', '"datasets":{"future":1e400},"rows"')),
    ).toThrow('datasets');
  });
});
