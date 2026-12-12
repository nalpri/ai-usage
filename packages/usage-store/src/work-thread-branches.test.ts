import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseCanonicalInstant } from '@ai-usage/report-core/canonical-instant';
import type { FocusedReportSupport } from '@ai-usage/report-core/focused-report-query';
import { branchLinkKey } from '@ai-usage/report-core/work-thread';
import { Effect } from 'effect';
import { queryWorkThreadLinks } from './reader';
import { applyWorkThreadCommand } from './work-thread-commands';
import {
  importPullRequestObservations,
  initializeUsageStore,
  publishServedReportRevision,
  reconcileWorkBranches,
  updateUsageMachineLabel,
  withUsageStoreUnit,
} from './writer';

const roots: string[] = [];
const MACHINE = 'branch-unit-machine';
const NOW = parseCanonicalInstant('2026-10-24T10:00:00.000Z');
const PR = 'github.com/fixture/repo#42';

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

const emptySupport: FocusedReportSupport = {
  analytics: {
    averageDurationMs: null,
    byHarness: [],
    byModel: [],
    byProvider: [],
    costPer100Lines: null,
    durationMs: 0,
    durationRows: 0,
    lineCount: 0,
    linesA: 0,
    linesD: 0,
    meanCost: 0,
    medianCost: 0,
    pricedCount: 0,
    recentSessions: 0,
    sessionCount: 0,
    tools: 0,
    totalCost: 0,
    turns: 0,
    unpricedCount: 0,
  },
  filters: { limit: null, minTokens: 0, project: null, since: null, sort: 'date' },
  generatedAt: NOW,
  machineFreshness: {
    kind: 'available',
    machines: [{ id: MACHINE, label: 'Branch fixture', lastSeenAt: NOW }],
    observedAt: NOW,
    omittedMachines: 0,
    skippedRows: 0,
  },
  omittedRows: 0,
  timeZone: 'UTC',
};

/** A served revision, and a task following a pull request whose head branch GitHub reported. */
const storeWithFollowedPullRequest = async (): Promise<{ dbPath: string; threadId: string }> => {
  const root = await mkdtemp(path.join(tmpdir(), 'usage-store-branch-unit-'));
  roots.push(root);
  const dbPath = path.join(root, 'usage.sqlite');
  await Effect.runPromise(initializeUsageStore({ dbPath }));
  await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine: { id: MACHINE, label: 'Branch fixture' } }));
  await Effect.runPromise(
    publishServedReportRevision({
      assemble: () => ({
        configFingerprint: 'c'.repeat(64),
        generatedAt: NOW,
        projectAliases: [],
        projectGroupConfigs: [],
        rows: [],
        sourceAuthorities: [],
        support: emptySupport,
      }),
      dbPath,
      now: Date.parse(NOW),
      revision: `branch-unit-${randomUUID()}`,
      ttlMs: 300_000,
    }),
  );
  const created = await Effect.runPromise(
    applyWorkThreadCommand({
      command: {
        commandId: randomUUID(),
        intent: null,
        links: [{ key: PR, kind: 'pull-request' }],
        objective: null,
        op: 'create',
        projectLabel: null,
        title: 'Follows a pull request',
      },
      dbPath,
      machineId: MACHINE,
      now: NOW,
    }),
  );
  if (!created.ok) {
    throw new Error(created.message);
  }
  await Effect.runPromise(
    importPullRequestObservations({
      dbPath,
      observations: [
        {
          accountLabel: null,
          baseRef: 'main',
          checksRollup: 'pending',
          crossRepository: false,
          draft: false,
          headRef: 'feature/unit-branch',
          host: 'github.com',
          machineId: MACHINE,
          mergedAt: null,
          number: 42,
          observedAt: NOW,
          outcome: 'observed',
          outcomeMessage: null,
          repository: 'fixture/repo',
          reviewDecision: 'REVIEW_REQUIRED',
          state: 'OPEN',
          title: 'Change',
          updatedAt: NOW,
          url: 'https://github.com/fixture/repo/pull/42',
        },
      ],
    }),
  );
  return { dbPath, threadId: created.threadId };
};

describe('branch reconciliation in a write unit', () => {
  test('reconciles through a write unit as through a path, and refuses a unit that already closed', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-store-branch-unit-'));
    roots.push(root);
    const dbPath = path.join(root, 'usage.sqlite');
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const byPath = await Effect.runPromise(reconcileWorkBranches({ dbPath, machineId: MACHINE, now: NOW }));
    const { result, unit } = await Effect.runPromise(
      withUsageStoreUnit(dbPath, (store) =>
        Effect.map(reconcileWorkBranches({ machineId: MACHINE, now: NOW, store }), (reconciled) => ({
          result: reconciled,
          unit: store,
        })),
      ),
    );
    // A store without a served revision has no branch to index: both forms answer the same empty pass.
    expect(result).toEqual(byPath);
    expect(result).toMatchObject({ created: 0, indexed: false, truncated: false });
    const late = await Effect.runPromise(
      Effect.result(reconcileWorkBranches({ machineId: MACHINE, now: NOW, store: unit })),
    );
    expect(late._tag === 'Failure' ? late.failure.reason : late).toBe('invalid-input');
  });

  test('indexes the served revision and stores the head branch link through a write unit', async () => {
    const { dbPath, threadId } = await storeWithFollowedPullRequest();
    const result = await Effect.runPromise(
      withUsageStoreUnit(dbPath, (store) => reconcileWorkBranches({ machineId: MACHINE, now: NOW, store })),
    );
    expect(result).toMatchObject({ branchLinks: 1, indexed: true, truncated: false });
    const links = await Effect.runPromise(queryWorkThreadLinks({ dbPath, threadIds: [threadId] }));
    expect(
      links.filter(({ detachedAt, kind }) => kind === 'branch' && detachedAt === null).map(({ key }) => key),
    ).toEqual([branchLinkKey({ host: 'github.com', ref: 'feature/unit-branch', repository: 'fixture/repo' })]);
  });
});
