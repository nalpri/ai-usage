import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { parseCanonicalInstant } from '@ai-usage/report-core/canonical-instant';
import { claudeDesktopFixtureRegistry } from '@ai-usage/report-core/test-fixtures/claude-desktop-sessions';
import type { ClaudeDesktopSessionObservation } from '@ai-usage/report-core/work-attention';
import { parseClaudeDesktopSessionFile } from '@ai-usage/report-core/work-attention-native';
import type { WorkContextDataset, WorkContextThread } from '@ai-usage/report-data/work-context-read';
import { importClaudeDesktopSessions, initializeUsageStore } from '@ai-usage/usage-store/testing';
import { Effect } from 'effect';
import { withCliSandbox } from './test-support/run-cli';
import { renderWorkContext, WORK_CONTEXT_RETRIEVED_DATA_NOTICE, workContextCheckoutLine } from './work-context';

const MACHINE = 'machine-cli-work-context';
const TEST_TIMEOUT_MS = 30_000;

/** The minimal Desktop registry, normalized as the collector does and imported as the engine does. */
const seedStore = async (dbPath: string, repository: string): Promise<void> => {
  const registry = claudeDesktopFixtureRegistry({
    cliSessionIdWithTranscript: 'cli-fixture-transcript',
    epoch: new Date(),
    repository,
    variant: 'minimal',
  });
  const observations: ClaudeDesktopSessionObservation[] = [];
  for (const entry of registry.documents) {
    const result = parseClaudeDesktopSessionFile(entry.document, {
      accountDirectory: entry.account,
      fileModifiedAt: entry.modifiedAt.toISOString(),
      machineId: MACHINE,
      observedAt: entry.modifiedAt.toISOString(),
      organizationDirectory: entry.organization,
      relativeFilePath: `.config/Claude/claude-code-sessions/${entry.account}/${entry.organization}/${entry.fileName}`,
    });
    if (result.kind === 'observation') {
      observations.push(result.observation);
    }
  }
  await mkdir(path.dirname(dbPath), { recursive: true });
  await Effect.runPromise(initializeUsageStore({ dbPath }));
  await Effect.runPromise(
    importClaudeDesktopSessions({
      collectedAt: new Date(),
      completeness: {
        filesParsed: observations.length,
        filesSeen: registry.documents.length,
        rejected: 0,
        truncated: false,
        unsupported: registry.documents.length - observations.length,
      },
      dbPath,
      machineId: MACHINE,
      observations,
    }),
  );
};

test(
  'work context reads a checkout from the stored registry without starting an engine, as JSON and as text',
  async () => {
    await withCliSandbox(async ({ environment, root, runCli }) => {
      const dbPath = environment.AI_USAGE_DATABASE_PATH ?? '';
      const repository = path.join(root, 'work', 'fixture');
      await seedStore(dbPath, repository);
      const storeBytes = Bun.hash(await Bun.file(dbPath).arrayBuffer());

      // A relative checkout resolves against the operator's working directory (the sandbox root).
      const json = await runCli(['work', 'context', '--checkout', 'work/fixture', '--json']);
      expect(json.stderr).toBe('');
      expect(json.exitCode).toBe(0);
      const context = JSON.parse(json.stdout) as {
        readonly coverage: { readonly notes: readonly { readonly code: string }[] };
        readonly schemaVersion: number;
        readonly scope: unknown;
        readonly waiting: readonly { readonly attention: string; readonly root: { readonly title: string } }[];
      };
      expect(context.schemaVersion).toBe(2);
      expect(context.scope).toEqual({ checkoutPath: repository, kind: 'checkout', match: 'same-or-inside' });
      expect(context.waiting.map(({ attention, root: { title } }) => [title, attention])).toEqual([
        ['Fixture: investigate checkout 3', 'human-request'],
      ]);
      expect(context.coverage.notes.map(({ code }) => code)).toContain('claude-desktop-only');

      const text = await runCli(['work', 'context', '--project-label', 'fixture']);
      expect(text.exitCode).toBe(0);
      expect(text.stdout.startsWith(`${WORK_CONTEXT_RETRIEVED_DATA_NOTICE}\n`)).toBe(true);
      expect(text.stdout).toContain('Work context · project fixture');
      expect(text.stdout).toContain('Waiting (1)');
      expect(text.stdout).toContain('Confirm whether the fixture should keep checkout 3 or delete it.');
      expect(text.stdout).toContain('Waits and sessions represent only Claude Desktop sessions.');
      expect(text.stdout).toContain(
        'Work threads (candidates by branch evidence) (0)\n  not resolved for a project label',
      );
      expect(text.stdout).toContain(
        '· Codex 0 in scope (native structured requests; general status unknown; 0 of 0 recent campaigns read).',
      );

      const explicit = await runCli([
        'work',
        'context',
        '--checkout',
        'work/fixture',
        '--checkout',
        'outside',
        '--since-days',
        '180',
        '--branch',
        'feat/a',
        '--branch',
        'feat/b',
        '--json',
      ]);
      expect(explicit.exitCode).toBe(0);
      expect(JSON.parse(explicit.stdout)).toMatchObject({
        scope: {
          branches: ['feat/a', 'feat/b'],
          checkoutPaths: [repository, path.join(root, 'outside')],
          kind: 'checkouts',
          match: 'same-or-inside',
        },
        threads: {
          applicability: 'checkout-scope',
          index: { builtAt: null, state: 'not-built' },
          items: [],
          resolutions: [
            { outcome: 'no-candidate', reason: 'local-machine-unknown', scopeIndex: 0, branchSupplied: true },
            { outcome: 'no-candidate', reason: 'local-machine-unknown', scopeIndex: 1, branchSupplied: true },
          ],
        },
        coverage: { scopeAppliedBeforeBounds: true, attention: { window: { sinceDays: 180 } } },
        sessions: [
          { root: { title: 'Fixture: investigate checkout 3' } },
          { root: { title: 'Fixture: ship the collector' } },
        ],
      });

      // Read-only: the database is unchanged, its write-ahead log empty, no engine started.
      expect(Bun.hash(await Bun.file(dbPath).arrayBuffer())).toBe(storeBytes);
      expect(Bun.file(`${dbPath}-wal`).size).toBe(0);
      expect(await Bun.file(`${dbPath}.engine.lock`).exists()).toBe(false);
      expect(await Bun.file(path.join(root, 'state', 'rendezvous.json')).exists()).toBe(false);
    });
  },
  TEST_TIMEOUT_MS,
);

test(
  'work context fails visibly on a missing store and never creates one',
  async () => {
    await withCliSandbox(async ({ environment, runCli }) => {
      const dbPath = environment.AI_USAGE_DATABASE_PATH ?? '';
      const result = await runCli(['work', 'context', '--checkout', '/fixture/checkout', '--json']);
      expect(result).toMatchObject({
        exitCode: 1,
        stderr: 'Error: No usage store exists yet; the usage engine creates it on its first run.\n',
        stdout: '',
      });
      expect(await Bun.file(dbPath).exists()).toBe(false);

      const invalid = await runCli(['work', 'context', '--project-label', 'a/b']);
      expect(invalid.exitCode).toBe(1);
      expect(invalid.stderr).toBe(
        'Error: The Work context scope is invalid: projectLabel is a directory name; pass a checkout path to scope by path.\n',
      );
    });
  },
  TEST_TIMEOUT_MS,
);

test(
  'work context prints the scope-too-large refusal unchanged, naming no path',
  async () => {
    await withCliSandbox(async ({ environment, root, runCli }) => {
      const dbPath = environment.AI_USAGE_DATABASE_PATH ?? '';
      await seedStore(dbPath, path.join(root, 'work', 'fixture'));
      // A quote encodes as two JSON bytes: ten such paths at the path bound cannot fit the answer.
      const checkouts = Array.from({ length: 10 }, (_value, index) => [
        '--checkout',
        `/fixture/${String(index)}${'"'.repeat(4096 - 12)}`,
      ]).flat();
      const result = await runCli(['work', 'context', ...checkouts, '--json']);
      expect(result).toMatchObject({
        exitCode: 1,
        stderr:
          'Error: The Work context scope is too large to answer within its output bound; pass fewer or shorter checkout paths, or no branches.\n',
        stdout: '',
      });
    });
  },
  TEST_TIMEOUT_MS,
);

test(
  'work context answers store-not-upgraded on a store the engine has not reopened since the declaration history',
  async () => {
    await withCliSandbox(async ({ environment, root, runCli }) => {
      const dbPath = environment.AI_USAGE_DATABASE_PATH ?? '';
      const repository = path.join(root, 'work', 'fixture');
      await seedStore(dbPath, repository);
      const db = new Database(dbPath);
      try {
        db.exec('DROP TABLE claude_desktop_turn_declarations');
      } finally {
        db.close();
      }
      const result = await runCli(['work', 'context', '--checkout', repository, '--json']);
      expect(result).toMatchObject({
        exitCode: 1,
        stderr:
          'Error: The usage store has not been upgraded for this version yet; the engine upgrades it when it next starts.\n',
        stdout: '',
      });
      expect(result.stderr).not.toContain(dbPath);
    });
  },
  TEST_TIMEOUT_MS,
);

test('a checkout line names the counts git reported, never one count for all of them', () => {
  const observedAt = parseCanonicalInstant('2026-10-22T16:20:00.000Z');
  const checkout = (counts: {
    readonly ahead: number | null;
    readonly dirty: boolean;
    readonly modifiedCount: number;
    readonly stagedCount: number;
    readonly untrackedCount: number;
  }) =>
    workContextCheckoutLine({
      fact: {
        ...counts,
        behind: 0,
        branch: 'fixture/branch',
        checkoutPath: '/fixture/checkout',
        id: 'checkout-1',
        kind: 'checkout-status',
        lastCommitAt: null,
        outcome: 'observed',
        provenance: { coverage: 'complete', machineId: MACHINE, observedAt, source: 'local-checkout' },
      },
      roots: [],
    });
  expect(checkout({ ahead: 2, dirty: true, modifiedCount: 0, stagedCount: 28, untrackedCount: 1 })).toBe(
    `  - /fixture/checkout fixture/branch 28 staged · 1 untracked · 2 ahead (observed ${observedAt})`,
  );
  expect(checkout({ ahead: 0, dirty: true, modifiedCount: 0, stagedCount: 0, untrackedCount: 2 })).toBe(
    `  - /fixture/checkout fixture/branch 2 untracked (observed ${observedAt})`,
  );
  expect(checkout({ ahead: null, dirty: false, modifiedCount: 0, stagedCount: 0, untrackedCount: 0 })).toBe(
    `  - /fixture/checkout fixture/branch clean (observed ${observedAt})`,
  );
});

test('a checkout without a git status says why in plain words: gone since the session, or a failed read', () => {
  const observedAt = parseCanonicalInstant('2026-10-22T16:20:00.000Z');
  const unread = (outcome: 'missing' | 'not-a-repository' | 'timeout') =>
    workContextCheckoutLine({
      fact: {
        ahead: null,
        behind: null,
        branch: null,
        checkoutPath: '/fixture/worktree',
        dirty: null,
        id: 'checkout-1',
        kind: 'checkout-status',
        lastCommitAt: null,
        modifiedCount: null,
        outcome,
        provenance: { coverage: 'complete', machineId: MACHINE, observedAt, source: 'local-checkout' },
        stagedCount: null,
        untrackedCount: null,
      },
      roots: [],
    });
  expect(unread('missing')).toBe(
    `  - /fixture/worktree (no branch) no longer on disk (removed since the session) (observed ${observedAt})`,
  );
  expect(unread('not-a-repository')).toBe(
    `  - /fixture/worktree (no branch) not a git repository (observed ${observedAt})`,
  );
  expect(unread('timeout')).toBe(`  - /fixture/worktree (no branch) not read (git timed out) (observed ${observedAt})`);
});

test(
  'work context lists candidate tasks per checkout: one, several or none with its reason, never a choice',
  async () => {
    await withCliSandbox(async ({ environment, root, runCli }) => {
      const dbPath = environment.AI_USAGE_DATABASE_PATH ?? '';
      const repository = path.join(root, 'work', 'fixture');
      await seedStore(dbPath, repository);
      const json = await runCli(['work', 'context', '--checkout', repository, '--json']);
      expect(json.exitCode).toBe(0);
      const base = JSON.parse(json.stdout) as WorkContextDataset;
      expect(renderWorkContext(base, false)).toContain(
        `Work threads (candidates by branch evidence) (0)
  the engine has not built its branch index yet
  checkout ${repository}: none (local-machine-unknown), branch not observed`,
      );

      const observedAt = parseCanonicalInstant('2026-11-20T10:00:00.000Z');
      const thread = (threadId: string, title: string, objective: string | null): WorkContextThread => ({
        doneAt: null,
        evidence: [],
        evidenceOmitted: 0,
        followState: 'following',
        intent: 'change',
        links: [{ key: `branch:git.fixture.test/owner/repo@${title}`, kind: 'branch', provenance: 'origin' }],
        linksOmitted: 0,
        note: null,
        objective,
        projectLabel: 'repo',
        threadId,
        title,
        updatedAt: observedAt,
        waitingFor: null,
        waitingOn: null,
      });
      const ids = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'];
      const withThreads = (
        items: readonly WorkContextThread[],
        resolution: WorkContextDataset['threads']['resolutions'][number],
      ): WorkContextDataset => ({
        ...base,
        threads: {
          applicability: 'checkout-scope',
          index: { builtAt: observedAt, state: 'built' },
          items,
          resolutions: [resolution],
        },
      });
      const one = renderWorkContext(
        withThreads([thread(ids[0] ?? '', 'feat/parser', 'Finish the parser')], {
          checkoutBranch: { branch: 'feat/parser', observedAt, outcome: 'observed' },
          narrowedByCheckoutBranch: true,
          omitted: 0,
          outcome: 'one-candidate',
          reason: null,
          scopeIndex: 0,
          branchSupplied: false,
          threadIds: [ids[0] ?? ''],
        }),
        false,
      );
      expect(one).toContain(
        `Work threads (candidates by branch evidence) (1)
  checkout ${repository}: one candidate, on feat/parser observed ${observedAt}
  - feat/parser [following] Finish the parser
    links: branch:git.fixture.test/owner/repo@feat/parser`,
      );
      const several = renderWorkContext(
        withThreads([thread(ids[0] ?? '', 'feat/a', null), thread(ids[1] ?? '', 'feat/b', null)], {
          checkoutBranch: null,
          narrowedByCheckoutBranch: false,
          omitted: 1,
          outcome: 'several-candidates',
          reason: null,
          scopeIndex: 0,
          branchSupplied: false,
          threadIds: ids,
        }),
        false,
      );
      expect(several).toContain(`checkout ${repository}: 3 candidates, branch not observed`);
      expect(several).toContain('  - feat/a [following] no objective');
      expect(several).toContain('  - feat/b [following] no objective');
      const none = renderWorkContext(
        {
          ...withThreads([], {
            branchSupplied: true,
            checkoutBranch: { branch: 'feat/c', observedAt, outcome: 'observed' },
            narrowedByCheckoutBranch: true,
            omitted: 0,
            outcome: 'no-candidate',
            reason: 'supplied-branch-not-recorded',
            scopeIndex: 0,
            threadIds: [],
          }),
          // The supplied branch is carried once, in the applied scope.
          scope: { branch: 'feat/d', checkoutPath: repository, kind: 'checkout', match: 'same-or-inside' },
        },
        false,
      );
      expect(none).toContain(`checkout ${repository}: none (supplied-branch-not-recorded), on feat/d (supplied)`);
    });
  },
  TEST_TIMEOUT_MS,
);
