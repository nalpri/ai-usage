import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseCanonicalInstant } from '@ai-usage/report-core/canonical-instant';
import { Effect } from 'effect';
import type { UsageStoreError } from './errors';
import { countWorkThreads } from './reader';
import { applyWorkThreadCommand } from './work-thread-commands';
import {
  attachDeclaredWorkThreadSessions,
  initializeUsageStore,
  seedWorkThreads,
  type UsageStoreWriteTarget,
  withUsageStoreUnit,
} from './writer';

const roots: string[] = [];
const MACHINE = 'seed-unit-machine';
const NOW = parseCanonicalInstant('2026-10-24T10:00:00.000Z');
const PR = 'github.com/fixture/repo#42';
const SESSION = `session:${MACHINE}/codex/session-one`;

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

const createStore = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'usage-store-seed-unit-'));
  roots.push(root);
  const dbPath = path.join(root, 'usage.sqlite');
  await Effect.runPromise(initializeUsageStore({ dbPath }));
  return dbPath;
};

/** Runs `write` in a write unit and returns its result with the unit, which is closed by then. */
const inUnit = <Value>(
  dbPath: string,
  write: (store: UsageStoreWriteTarget) => Effect.Effect<Value, UsageStoreError>,
) =>
  Effect.runPromise(
    withUsageStoreUnit(dbPath, (store) => Effect.map(write(store), (result) => ({ result, unit: store }))),
  );

const failureReason = async (effect: Effect.Effect<unknown, UsageStoreError>): Promise<unknown> => {
  const result = await Effect.runPromise(Effect.result(effect));
  return result._tag === 'Failure' ? result.failure.reason : result;
};

describe('work thread seeding in a write unit', () => {
  test('seeds through a write unit, and refuses a unit that already closed', async () => {
    const dbPath = await createStore();
    const input = {
      machineId: MACHINE,
      now: NOW,
      seeds: [
        {
          discoveredAt: NOW,
          intent: 'change' as const,
          linkKind: 'pull-request' as const,
          origin: 'pull-request' as const,
          originKey: PR,
          projectLabel: 'fixture/repo',
          title: 'PR 42',
        },
      ],
    };
    const { result, unit } = await inUnit(dbPath, (store) => seedWorkThreads({ ...input, store }));
    expect(result).toEqual({ created: 1, existing: 0, uncertain: 0 });
    expect(await Effect.runPromise(countWorkThreads({ dbPath }))).toEqual({ done: 0, open: 1 });
    expect(await failureReason(seedWorkThreads({ ...input, store: unit }))).toBe('invalid-input');
  });

  test('attaches declared sessions through a write unit, and refuses a unit that already closed', async () => {
    const dbPath = await createStore();
    const created = await Effect.runPromise(
      applyWorkThreadCommand({
        command: {
          commandId: randomUUID(),
          intent: null,
          links: [{ key: PR, kind: 'pull-request' }],
          objective: null,
          op: 'create',
          projectLabel: null,
          title: 'A task with a pull request',
        },
        dbPath,
        machineId: MACHINE,
        now: NOW,
      }),
    );
    expect(created.ok).toBe(true);
    const input = { declarations: [{ pullRequestKey: PR, sessionKey: SESSION }], machineId: MACHINE, now: NOW };
    const { result, unit } = await inUnit(dbPath, (store) => attachDeclaredWorkThreadSessions({ ...input, store }));
    expect(result).toEqual({ detached: 0, existing: 0, linked: 1, truncated: false });
    expect(await failureReason(attachDeclaredWorkThreadSessions({ ...input, store: unit }))).toBe('invalid-input');
  });
});
