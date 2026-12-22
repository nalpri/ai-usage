import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createUsageSnapshot } from '@ai-usage/report-core/snapshot';
import type { SourcedRow } from '@ai-usage/report-core/types';
import { approximateApiCost, normalizeUsageRow } from '@ai-usage/report-core/usage-row';
import { assembleMergedUsageReport, collectProjectSourcesFromSnapshots } from './portable-report';
import { buildProjectProjection, defaultReadGitFile } from './project-projection';

type AuthorizedRows = Parameters<typeof buildProjectProjection>[0];

const authorizeRows = (rows: readonly SourcedRow[], authority: AuthorizedRows[number]['authority']): AuthorizedRows =>
  rows.map((row) => ({ authority, row }));

const sourcedRow = (sessionId: string, sourcePath: string): SourcedRow => ({
  ...normalizeUsageRow({
    calls: 1,
    cost: approximateApiCost,
    date: new Date('2026-01-01T00:00:00.000Z'),
    endDate: new Date('2026-01-01T00:01:00.000Z'),
    harness: 'Claude Code',
    model: 'claude-sonnet-4-6',
    name: sessionId,
    project: sessionId,
    provider: 'Claude API',
    tokens: { cr: 0, cw: 0, in: 10, out: 5 },
  }),
  source: { harnessKey: 'claude', sourcePath, sourceSessionId: sessionId },
});

const legacyGroupMembers = (sourcePaths: readonly string[], pattern: string): string[] => {
  const projection = buildProjectProjection(
    authorizeRows(
      sourcePaths.map((sourcePath, index) => sourcedRow(`session-${index}`, sourcePath)),
      'local-observed',
    ),
    [],
    [{ match: [pattern], name: 'Legacy' }],
  );
  return projection.rows
    .filter((row) => row.projectGroupId === 'legacy-alias:Legacy')
    .map((row) => row.source.sourcePath ?? '')
    .sort();
};

describe('snapshot winner authority', () => {
  for (const { scenario, localDay, localWins, sameRow } of [
    { scenario: 'newer import', localDay: 1, localWins: false },
    { scenario: 'newer local snapshot', localDay: 3, localWins: true },
    { scenario: 'equal timestamps', localDay: 2, localWins: true },
    { scenario: 'identical rows and timestamps', localDay: 2, localWins: true, sameRow: true },
  ]) {
    test(`only resolves the worktree and remote for a local winner with ${scenario}`, () => {
      const root = mkdtempSync(path.join(tmpdir(), 'snapshot-winner-'));
      try {
        const parent = path.join(root, 'parent');
        const worktree = path.join(root, 'checkout');
        const gitDir = path.join(parent, '.git', 'worktrees', 'checkout');
        const gitFile = path.join(worktree, '.git');
        const commonFile = path.join(gitDir, 'commondir');
        const config = path.join(parent, '.git', 'config');
        mkdirSync(worktree);
        mkdirSync(gitDir, { recursive: true });
        writeFileSync(gitFile, `gitdir: ${gitDir}\n`);
        writeFileSync(commonFile, '../..\n');
        writeFileSync(config, '[remote "origin"]\n  url = git@github.com:owner/parent.git\n');

        const snapshot = (day: number, tokIn: number) =>
          createUsageSnapshot({
            machine: { id: 'm', label: 'Machine' },
            source: { hostname: 'test', platform: 'linux' },
            generatedAt: new Date(Date.UTC(2026, 0, day)),
            rows: [{ ...sourcedRow('checkout', worktree), tokIn }],
          });
        const request = {
          harness: null,
          includeCursor: false,
          snapshots: [snapshot(2, 10)],
          localSnapshots: [snapshot(localDay, sameRow ? 10 : 20)],
        };
        const merged = assembleMergedUsageReport({
          ...request,
          generatedAt: new Date('2026-01-04T00:00:00.000Z'),
          options: { limit: null, minTokens: 1, project: null, since: null, sort: 'date' },
        });
        const reads: string[] = [];
        const listed = collectProjectSourcesFromSnapshots({
          ...request,
          includeGitRemote: true,
          readGitFile: (file) => {
            reads.push(file);
            return defaultReadGitFile(file);
          },
        });

        const project = localWins ? 'parent' : 'checkout';
        const sourcePath = localWins ? parent : worktree;
        const expectedInput = localWins && !sameRow ? 20 : 10;
        expect(merged.rows).toMatchObject([{ project: `${project} — Machine`, tokIn: expectedInput }]);
        expect(merged.payload.projectGroups?.[0]?.sources).toMatchObject([{ project, sourcePath }]);
        expect(merged.duplicatesDropped).toBe(1);
        expect(merged.warnings).toHaveLength(sameRow ? 0 : 1);
        expect(listed.warnings).toEqual(merged.warnings);
        expect(listed.sources).toMatchObject([
          { gitRemote: localWins ? 'owner/parent' : '', project, sourcePath, tokens: expectedInput + 5 },
        ]);
        expect(reads).toEqual(localWins ? [gitFile, commonFile, config] : []);
      } finally {
        rmSync(root, { force: true, recursive: true });
      }
    });
  }
});

describe('legacy project aliases', () => {
  test('match every character but the * wildcard literally', () => {
    // `?`, `.`, `(`, `+` and `[` are path characters, not regular-expression syntax.
    expect(legacyGroupMembers(['/work/proj?', '/work/pro', '/work/proj'], '/work/proj?')).toEqual(['/work/proj?']);
    expect(legacyGroupMembers(['/work/a.b', '/work/aXb'], '/work/a.b')).toEqual(['/work/a.b']);
    expect(legacyGroupMembers(['/work/c++ (v2) [x]', '/work/cc (v2) x'], '/work/c++ (v2) [x]')).toEqual([
      '/work/c++ (v2) [x]',
    ]);
    // `*` still spans any run of characters.
    expect(legacyGroupMembers(['/work/deep/tree/name', '/other/name'], '/work/*/name')).toEqual([
      '/work/deep/tree/name',
    ]);
  });
});

describe('project group API value', () => {
  test('sums the known subtotal of a partially priced session', () => {
    const fullyPriced = sourcedRow('priced', '/work/app');
    const partiallyPriced: SourcedRow = {
      ...sourcedRow('partial', '/work/app'),
      costActual: null,
      costApprox: 4,
      costKnown: false,
      modelSegments: [
        { costApprox: 4, costKnown: true, model: 'claude-sonnet-4-6', tokCr: 0, tokCw: 0, tokIn: 10, tokOut: 0 },
        { costApprox: 0, costKnown: false, model: 'unpriced-model', tokCr: 0, tokCw: 0, tokIn: 0, tokOut: 5 },
      ],
      models: ['claude-sonnet-4-6', 'unpriced-model'],
    };

    const projection = buildProjectProjection(authorizeRows([fullyPriced, partiallyPriced], 'local-observed'));
    const group = projection.projectGroups[0];

    expect(projection.projectGroups).toHaveLength(1);
    expect(group?.sessions).toBe(2);
    expect(group?.priced).toBe(1);
    expect(group?.cost).toBeCloseTo(fullyPriced.costApprox + 4, 10);
  });
});
