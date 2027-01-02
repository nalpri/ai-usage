import { describe, expect, test } from 'bun:test';
import { completeCoverage, type SessionDetail, type SessionDetailInteraction } from './session-detail';
import {
  claudeLaunchEvidenceFromDetail,
  mergeSessionLaunchEvidence,
  nativeLaunchEvidence,
  normalizeSessionLineage,
  parseSessionLaunchEdge,
  parseSessionLaunchEvidence,
} from './session-lineage';
import type { CollectedUsageRow, UsageRowWithOptionalSource } from './types';

const row = (sourceSessionId: string | null, overrides: Partial<CollectedUsageRow> = {}): CollectedUsageRow => ({
  date: new Date('2026-01-01T00:00:00.000Z'),
  endDate: new Date('2026-01-01T00:01:00.000Z'),
  harness: 'Codex',
  provider: 'Codex API',
  name: sourceSessionId ?? 'missing-source',
  model: 'gpt-5.3-codex',
  project: 'ai-usage',
  tokIn: 100,
  tokOut: 50,
  tokCr: 0,
  tokCw: 0,
  costActual: 1,
  costApprox: 1,
  costKnown: true,
  calls: 1,
  durationMs: 60_000,
  turns: 1,
  tools: 2,
  linesAdded: 1,
  linesDeleted: 0,
  source: {
    harnessKey: 'codex',
    sourceSessionId,
  },
  ...overrides,
});

describe('normalizeSessionLineage', () => {
  test('computes root ids for parent and child rows without mutating input order', () => {
    const parent = row('parent');
    const child = row('child', {
      source: { harnessKey: 'codex', sourceSessionId: 'child', parentSourceSessionId: 'parent' },
    });
    const rows = [child, parent];

    const normalized = normalizeSessionLineage(rows);

    expect(normalized.map((item) => item.source.sourceSessionId)).toEqual(['child', 'parent']);
    expect(normalized[0]?.source.rootSourceSessionId).toBe('parent');
    expect(normalized[1]?.source.rootSourceSessionId).toBe('parent');
    expect(normalized[0]).not.toBe(child);
    expect(normalized[0]?.source).not.toBe(child.source);
    expect(child.source.rootSourceSessionId).toBeUndefined();
  });

  test("resolves a classifier's declared campaign through its subagent parent", () => {
    const normalized = normalizeSessionLineage([
      row('human-root', { origin: 'human' }),
      row('delegated-worker', {
        origin: 'subagent',
        source: {
          harnessKey: 'codex',
          parentSourceSessionId: 'human-root',
          sourceSessionId: 'delegated-worker',
        },
      }),
      row('classifier-review', {
        origin: 'classifier',
        source: {
          harnessKey: 'codex',
          rootSourceSessionId: 'delegated-worker',
          sourceSessionId: 'classifier-review',
        },
      }),
    ]);

    expect(normalized.map((item) => item.source.rootSourceSessionId)).toEqual([
      'human-root',
      'human-root',
      'human-root',
    ]);
  });

  test('uses the row id as root when the parent is absent', () => {
    const normalized = normalizeSessionLineage([
      row('child', { source: { harnessKey: 'codex', sourceSessionId: 'child', parentSourceSessionId: 'missing' } }),
    ]);

    expect(normalized[0]?.source.rootSourceSessionId).toBe('child');
  });

  test('uses the row id as root when a cycle is detected', () => {
    const normalized = normalizeSessionLineage([
      row('a', { source: { harnessKey: 'codex', sourceSessionId: 'a', parentSourceSessionId: 'b' } }),
      row('b', { source: { harnessKey: 'codex', sourceSessionId: 'b', parentSourceSessionId: 'a' } }),
    ]);

    expect(normalized[0]?.source.rootSourceSessionId).toBe('a');
    expect(normalized[1]?.source.rootSourceSessionId).toBe('b');
  });

  test('treats a self-parented row as the root of its children', () => {
    const normalized = normalizeSessionLineage([
      row('root', {
        source: { harnessKey: 'codex', sourceSessionId: 'root', parentSourceSessionId: 'root' },
      }),
      row('child', {
        source: { harnessKey: 'codex', sourceSessionId: 'child', parentSourceSessionId: 'root' },
      }),
    ]);

    expect(normalized[0]?.source.rootSourceSessionId).toBe('root');
    expect(normalized[1]?.source.rootSourceSessionId).toBe('root');
  });

  test('groups identity by machine and harness to avoid source id collisions', () => {
    const normalized = normalizeSessionLineage([
      row('parent', { source: { harnessKey: 'codex', sourceSessionId: 'parent', machineId: 'a' } }),
      row('child', {
        source: { harnessKey: 'codex', sourceSessionId: 'child', parentSourceSessionId: 'parent', machineId: 'b' },
      }),
      row('child', {
        source: { harnessKey: 'opencode', sourceSessionId: 'child', parentSourceSessionId: 'parent', machineId: 'a' },
      }),
    ]);

    expect(normalized[0]?.source.rootSourceSessionId).toBe('parent');
    expect(normalized[1]?.source.rootSourceSessionId).toBe('child');
    expect(normalized[2]?.source.rootSourceSessionId).toBe('child');
  });

  test('keeps source-less and null-source rows rootless', () => {
    const sourceLess: UsageRowWithOptionalSource = (({ source: _source, ...rest }) => rest)(row('source-less'));
    const nullSource: UsageRowWithOptionalSource = row(null);

    const normalized = normalizeSessionLineage([sourceLess, nullSource]);

    expect(normalized[0]).not.toBe(sourceLess);
    expect(normalized[0]?.source).toBeUndefined();
    expect(normalized[1]?.source?.rootSourceSessionId).toBeNull();
  });
});

const interaction = (overrides: Partial<SessionDetailInteraction> = {}): SessionDetailInteraction => ({
  at: '2026-08-17T10:00:10.000Z',
  childSourceSessionId: 'agent-a1',
  kind: 'spawn',
  label: 'Review the loader',
  toolUseId: 'toolu-1',
  turnIndex: 0,
  ...overrides,
});

const detailOf = (
  interactions: SessionDetailInteraction[],
  coverage: Partial<SessionDetail['coverage']> = {},
): Pick<SessionDetail, 'coverage' | 'interactions'> => ({
  coverage: {
    childDiscovery: completeCoverage(),
    grouping: completeCoverage(),
    interactionAttribution: completeCoverage(),
    promptBodies: completeCoverage(),
    recordedTiming: completeCoverage(),
    ...coverage,
  },
  interactions,
});

const edge = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  childSourceSessionId: 'agent-a1',
  evidence: 'claude-tool-call',
  kind: 'spawn',
  launchKey: 'toolu-1',
  occurredAt: '2026-08-17T10:00:10.000Z',
  parentSourceSessionId: 'parent',
  ...overrides,
});

describe('claudeLaunchEvidenceFromDetail', () => {
  test('maps spawns and messages to dated edges keyed by their tool call, without label or turn', () => {
    const evidence = claudeLaunchEvidenceFromDetail(
      'parent',
      detailOf([
        interaction(),
        interaction({ at: '2026-08-17T11:00:00.000Z', kind: 'message', label: 'Go deeper', toolUseId: 'toolu-2' }),
      ]),
      0,
    );

    expect(evidence).toEqual({
      complete: true,
      edges: [
        {
          childSourceSessionId: 'agent-a1',
          evidence: 'claude-tool-call',
          kind: 'spawn',
          launchKey: 'toolu-1',
          occurredAt: '2026-08-17T10:00:10.000Z',
          parentSourceSessionId: 'parent',
        },
        {
          childSourceSessionId: 'agent-a1',
          evidence: 'claude-tool-call',
          kind: 'message',
          launchKey: 'toolu-2',
          occurredAt: '2026-08-17T11:00:00.000Z',
          parentSourceSessionId: 'parent',
        },
      ],
      parentSourceSessionId: 'parent',
    });
    expect(JSON.stringify(evidence)).not.toContain('Review the loader');
    expect(JSON.stringify(evidence)).not.toContain('turnIndex');
  });

  test('keeps a spawn whose child is unknown with a null child', () => {
    const evidence = claudeLaunchEvidenceFromDetail(
      'parent',
      detailOf([interaction({ childSourceSessionId: null })]),
      0,
    );

    expect(evidence.edges.map((item) => item.childSourceSessionId)).toEqual([null]);
  });

  test('records one edge per tool call', () => {
    const evidence = claudeLaunchEvidenceFromDetail('parent', detailOf([interaction(), interaction()]), 0);

    expect(evidence.edges).toHaveLength(1);
  });

  test('is partial when the interaction budget or child discovery is', () => {
    const budget = { omittedCount: 1, reasons: ['interaction-budget' as const], status: 'partial' as const };
    const missing = { omittedCount: 1, reasons: ['child-result-missing' as const], status: 'partial' as const };

    expect(
      claudeLaunchEvidenceFromDetail('parent', detailOf([interaction()], { interactionAttribution: budget }), 0)
        .complete,
    ).toBe(false);
    expect(
      claudeLaunchEvidenceFromDetail('parent', detailOf([interaction()], { childDiscovery: missing }), 0).complete,
    ).toBe(false);
  });

  test('an unattributed interaction does not make the launch capture partial', () => {
    const unattributed = { omittedCount: 0, reasons: ['unattributed-activity' as const], status: 'partial' as const };
    const evidence = claudeLaunchEvidenceFromDetail(
      'parent',
      detailOf([interaction({ turnIndex: null })], { interactionAttribution: unattributed }),
      0,
    );

    expect(evidence.complete).toBe(true);
  });

  test('a dropped line makes the capture partial even with complete coverage and no edges', () => {
    expect(claudeLaunchEvidenceFromDetail('parent', detailOf([]), 1)).toEqual({
      complete: false,
      edges: [],
      parentSourceSessionId: 'parent',
    });
  });

  test('an interaction that cannot become a valid edge is left out and makes the capture partial', () => {
    const evidence = claudeLaunchEvidenceFromDetail('parent', detailOf([interaction({ toolUseId: ' ' })]), 0);

    expect(evidence).toEqual({ complete: false, edges: [], parentSourceSessionId: 'parent' });
  });

  test('a call id that is not well-formed UTF-16 is left out and makes the capture partial', () => {
    const evidence = claudeLaunchEvidenceFromDetail(
      'parent',
      detailOf([interaction({ toolUseId: 'toolu-\uD800' }), interaction({ toolUseId: 'toolu-\uD801' })]),
      0,
    );

    expect(evidence).toEqual({ complete: false, edges: [], parentSourceSessionId: 'parent' });
  });
});

describe('parseSessionLaunchEdge', () => {
  test('accepts a valid edge, with or without a child', () => {
    expect(parseSessionLaunchEdge(edge())).toEqual(edge() as never);
    expect(parseSessionLaunchEdge(edge({ childSourceSessionId: null }))?.childSourceSessionId).toBeNull();
  });

  test.each([
    ['an extra key', edge({ label: 'Review the loader' })],
    ['a missing key', (({ launchKey: _launchKey, ...rest }) => rest)(edge())],
    ['an empty parent', edge({ parentSourceSessionId: '' })],
    ['a blank launch key', edge({ launchKey: '  ' })],
    ['an empty child', edge({ childSourceSessionId: '' })],
    ['an over-long id', edge({ launchKey: 'x'.repeat(513) })],
    ['a control character', edge({ launchKey: 'toolu\u0000' })],
    ['a lone surrogate in a launch key', edge({ launchKey: 'toolu-\uD800' })],
    ['a lone surrogate in a child', edge({ childSourceSessionId: 'agent-\uDC00' })],
    ['an invalid instant', edge({ occurredAt: '2026-08-17 10:00' })],
    ['an unknown kind', edge({ kind: 'fork' })],
    ['an unknown evidence', edge({ evidence: 'matched-by-time' })],
  ])('rejects %s', (_name, value) => {
    expect(parseSessionLaunchEdge(value)).toBeNull();
  });
});

describe('parseSessionLaunchEvidence', () => {
  test('accepts evidence whose edges all belong to its parent', () => {
    const value = { complete: false, edges: [edge()], parentSourceSessionId: 'parent' };

    expect(parseSessionLaunchEvidence(value)).toEqual(value as never);
  });

  const tooMany = Array.from({ length: 2049 }, (_, index) => edge({ launchKey: `toolu-${index}` }));
  test.each([
    ['an edge of another parent', { complete: true, edges: [edge({ parentSourceSessionId: 'other' })] }],
    ['an invalid edge', { complete: true, edges: [edge({ kind: 'fork' })] }],
    ['a repeated launch key', { complete: true, edges: [edge(), edge({ kind: 'message' })] }],
    ['a non-boolean completeness', { complete: 1, edges: [] }],
    ['an extra key', { complete: true, edges: [], label: 'x' }],
    ['too many edges', { complete: true, edges: tooMany }],
  ])('rejects %s', (_name, value) => {
    expect(parseSessionLaunchEvidence({ ...value, parentSourceSessionId: 'parent' })).toBeNull();
  });
});

describe('nativeLaunchEvidence', () => {
  const launch = (callId: string, childSourceSessionId: string | null, at = '2026-11-05T09:00:00.000Z') => ({
    at,
    callId,
    childSourceSessionId,
    kind: 'spawn' as const,
  });
  const project = (complete: boolean, launches: ReturnType<typeof launch>[], parentSourceSessionId = 'parent') =>
    nativeLaunchEvidence({ complete, evidence: 'codex-spawn-output', launches, parentSourceSessionId });

  test('keeps one text-free edge per native call', () => {
    expect(project(true, [launch('call-1', 'child'), launch('call-1', 'other')])).toEqual({
      complete: true,
      edges: [
        {
          childSourceSessionId: 'child',
          evidence: 'codex-spawn-output',
          kind: 'spawn',
          launchKey: 'call-1',
          occurredAt: '2026-11-05T09:00:00.000Z',
          parentSourceSessionId: 'parent',
        },
      ],
      parentSourceSessionId: 'parent',
    });
  });

  test('is partial when the reader said so, a call named no child, an edge is refused or the budget is passed', () => {
    expect(project(false, [launch('call-1', 'child')])?.complete).toBe(false);
    expect(project(true, [launch('call-1', null)])).toMatchObject({
      complete: false,
      edges: [{ launchKey: 'call-1' }],
    });
    expect(project(true, [launch('call-1', 'child', 'yesterday')])).toMatchObject({ complete: false, edges: [] });
    const many = Array.from({ length: 2049 }, (_, index) => launch(`call-${index}`, 'child'));
    const cut = project(true, many);
    expect(cut?.edges).toHaveLength(2048);
    expect(cut?.complete).toBe(false);
  });

  test('is null for a parent id the contract refuses', () => {
    expect(project(true, [], ' ')).toBeNull();
  });
});

describe('mergeSessionLaunchEvidence', () => {
  const capture = (complete: boolean, ...edges: Record<string, unknown>[]) => {
    const evidence = parseSessionLaunchEvidence({ complete, edges, parentSourceSessionId: 'parent' });
    if (evidence === null) {
      throw new Error('Expected valid evidence');
    }
    return evidence;
  };

  test('unions the edges of every capture, each launch key once, the first capture first', () => {
    const merged = mergeSessionLaunchEvidence(capture(true, edge()), [
      capture(true, edge({ launchKey: 'toolu-2', kind: 'message' }), edge({ childSourceSessionId: 'agent-other' })),
    ]);

    expect(merged).toEqual(capture(true, edge(), edge({ launchKey: 'toolu-2', kind: 'message' })));
  });

  test('fills a child the first capture left unknown and never forgets a known one', () => {
    expect(
      mergeSessionLaunchEvidence(capture(true, edge({ childSourceSessionId: null })), [capture(true, edge())]),
    ).toEqual(capture(true, edge()));
    expect(
      mergeSessionLaunchEvidence(capture(true, edge()), [capture(true, edge({ childSourceSessionId: null }))]),
    ).toEqual(capture(true, edge()));
  });

  test('is complete only when every capture is complete; an unknown capture makes it partial', () => {
    expect(mergeSessionLaunchEvidence(capture(true), [capture(false, edge())]).complete).toBe(false);
    expect(mergeSessionLaunchEvidence(capture(false, edge()), [capture(true)]).complete).toBe(false);
    expect(mergeSessionLaunchEvidence(capture(true, edge()), [null])).toEqual(capture(false, edge()));
  });

  test('a union past the edge bound is cut to the bound and partial', () => {
    const half = (offset: number) =>
      Array.from({ length: 1025 }, (_, index) => edge({ launchKey: `toolu-${offset + index}` }));
    const merged = mergeSessionLaunchEvidence(capture(true, ...half(0)), [capture(true, ...half(1025))]);

    expect(merged.edges).toHaveLength(2048);
    expect(merged.complete).toBe(false);
  });
});
