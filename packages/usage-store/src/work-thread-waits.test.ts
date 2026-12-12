import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseCanonicalInstant } from '@ai-usage/report-core/canonical-instant';
import type { PullRequestObservation } from '@ai-usage/report-core/work-attention';
import { Effect } from 'effect';
import { queryWorkThreadById } from './reader';
import { applyWorkThreadCommand } from './work-thread-commands';
import {
  applyWorkThreadWaitObservations,
  importPullRequestObservations,
  initializeUsageStore,
  queryWorkThreadWaitCandidates,
  withUsageStoreUnit,
} from './writer';

const roots: string[] = [];
const MACHINE = 'wait-unit-machine';
const PR = 'github.com/fixture/repo#42';
const at = (minute: number) => parseCanonicalInstant(new Date(Date.UTC(2026, 9, 24, 10, minute)).toISOString());

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

const pullRequest = (overrides: Partial<PullRequestObservation> = {}): PullRequestObservation => ({
  accountLabel: null,
  baseRef: 'main',
  checksRollup: 'pending',
  draft: false,
  headRef: 'feature',
  host: 'github.com',
  machineId: MACHINE,
  mergedAt: null,
  number: 42,
  observedAt: at(20),
  outcome: 'observed',
  outcomeMessage: null,
  repository: 'fixture/repo',
  reviewDecision: 'REVIEW_REQUIRED',
  state: 'OPEN',
  title: 'Change',
  updatedAt: at(15),
  url: 'https://github.com/fixture/repo/pull/42',
  ...overrides,
});

const waitingStore = async (): Promise<{ dbPath: string; threadId: string }> => {
  const root = await mkdtemp(path.join(tmpdir(), 'usage-store-wait-unit-'));
  roots.push(root);
  const dbPath = path.join(root, 'usage.sqlite');
  await Effect.runPromise(initializeUsageStore({ dbPath }));
  const created = await Effect.runPromise(
    applyWorkThreadCommand({
      command: {
        commandId: randomUUID(),
        intent: null,
        links: [{ key: PR, kind: 'pull-request' }],
        objective: null,
        op: 'create',
        projectLabel: null,
        title: 'Waiting for a review',
      },
      dbPath,
      machineId: MACHINE,
      now: at(0),
    }),
  );
  if (!created.ok) {
    throw new Error(created.message);
  }
  const waiting = await Effect.runPromise(
    applyWorkThreadCommand({
      command: {
        acknowledgedRemainders: [],
        commandId: randomUUID(),
        expectedRevision: 1,
        op: 'set-follow-state',
        reason: null,
        threadId: created.threadId,
        to: 'waiting',
        waitingFor: 'A review',
        waitingOn: { kind: 'pull-request-review', linkKey: PR, since: at(10) },
      },
      dbPath,
      machineId: MACHINE,
      now: at(10),
    }),
  );
  if (!waiting.ok) {
    throw new Error(waiting.message);
  }
  return { dbPath, threadId: created.threadId };
};

describe('work thread waits in a write unit', () => {
  test('applies wait observations through a write unit, and refuses a unit that already closed', async () => {
    const { dbPath, threadId } = await waitingStore();
    await Effect.runPromise(importPullRequestObservations({ dbPath, observations: [pullRequest()] }));
    const { candidates } = await Effect.runPromise(
      queryWorkThreadWaitCandidates({ dbPath, kind: 'pull-request-review', linkKeys: [PR], machineId: MACHINE }),
    );
    expect(candidates).toHaveLength(1);
    const approved = pullRequest({ observedAt: at(50), reviewDecision: 'APPROVED', updatedAt: at(40) });
    await Effect.runPromise(importPullRequestObservations({ dbPath, observations: [approved] }));
    const input = { candidates, machineId: MACHINE, now: at(50), pullRequests: [approved] };
    const { applied, unit } = await Effect.runPromise(
      withUsageStoreUnit(dbPath, (store) =>
        Effect.map(applyWorkThreadWaitObservations({ ...input, store }), (result) => ({
          applied: result,
          unit: store,
        })),
      ),
    );
    expect(applied).toEqual({ satisfied: 1, unchanged: 0, unproven: 0 });
    expect(await Effect.runPromise(queryWorkThreadById({ dbPath, threadId }))).toMatchObject({
      followState: 'following',
      waitingOn: null,
    });
    const late = await Effect.runPromise(Effect.result(applyWorkThreadWaitObservations({ ...input, store: unit })));
    expect(late._tag === 'Failure' ? late.failure.reason : late).toBe('invalid-input');
  });
});
