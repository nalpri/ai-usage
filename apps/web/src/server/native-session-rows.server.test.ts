import { describe, expect, test } from 'bun:test';
import { UsageStoreError } from '@ai-usage/usage-store/reader';
import {
  COLLECTED_HARNESS_KEY,
  type ResolveSessionRows,
  resolveNativeSessionRowIds,
} from './native-session-rows.server';

type ResolveInput = Parameters<ResolveSessionRows>[0];

/** A fake served revision: rows keyed by machine, harness key and source session id. */
const servedRows = (rows: Readonly<Record<string, string>>) => {
  const calls: ResolveInput[] = [];
  const resolve: ResolveSessionRows = (input) => {
    calls.push(input);
    return Promise.resolve(
      new Map(
        input.sourceSessionIds.flatMap((id) => {
          const rowId = rows[`${input.machineId}/${input.harnessKey}/${id}`];
          return rowId === undefined ? [] : [[id, rowId] as const];
        }),
      ),
    );
  };
  return { calls, resolve };
};

describe('native session rows', () => {
  test('maps each executor harness to the key its sessions are collected under', () => {
    expect(COLLECTED_HARNESS_KEY).toEqual({ 'claude-code': 'claude', codex: 'codex' });
  });

  test('resolves two harnesses with one call each and maps every item back to its row', async () => {
    const served = servedRows({
      'machine-a/claude/claude-session-1': 'row-claude-1',
      'machine-a/claude/claude-session-2': 'row-claude-2',
      'machine-a/codex/codex-thread-1': 'row-codex-1',
    });
    const rows = await resolveNativeSessionRowIds(
      [
        { executorHarness: 'claude-code', machineId: 'machine-a', nativeSessionId: 'claude-session-1' },
        { executorHarness: 'codex', machineId: 'machine-a', nativeSessionId: 'codex-thread-1' },
        { executorHarness: 'claude-code', machineId: 'machine-a', nativeSessionId: 'claude-session-2' },
        { executorHarness: 'claude-code', machineId: 'machine-a', nativeSessionId: 'claude-session-1' },
      ],
      served.resolve,
    );
    expect(rows).toEqual(['row-claude-1', 'row-codex-1', 'row-claude-2', 'row-claude-1']);
    expect(served.calls).toEqual([
      { harnessKey: 'claude', machineId: 'machine-a', sourceSessionIds: ['claude-session-1', 'claude-session-2'] },
      { harnessKey: 'codex', machineId: 'machine-a', sourceSessionIds: ['codex-thread-1'] },
    ]);
  });

  test('groups by machine too: the same session id on another machine is another row', async () => {
    const served = servedRows({ 'machine-a/codex/t-1': 'row-a', 'machine-b/codex/t-1': 'row-b' });
    const rows = await resolveNativeSessionRowIds(
      [
        { executorHarness: 'codex', machineId: 'machine-a', nativeSessionId: 't-1' },
        { executorHarness: 'codex', machineId: 'machine-b', nativeSessionId: 't-1' },
      ],
      served.resolve,
    );
    expect(rows).toEqual(['row-a', 'row-b']);
    expect(served.calls).toHaveLength(2);
  });

  test('an item without a session id or a harness resolves to null without a call', async () => {
    const served = servedRows({});
    const rows = await resolveNativeSessionRowIds(
      [
        { executorHarness: 'claude-code', machineId: 'machine-a', nativeSessionId: null },
        { executorHarness: null, machineId: 'machine-a', nativeSessionId: 'orphan' },
      ],
      served.resolve,
    );
    expect(rows).toEqual([null, null]);
    expect(served.calls).toEqual([]);
  });

  test('an id with no served row resolves to null', async () => {
    const served = servedRows({ 'machine-a/claude/known': 'row-known' });
    const rows = await resolveNativeSessionRowIds(
      [
        { executorHarness: 'claude-code', machineId: 'machine-a', nativeSessionId: 'known' },
        { executorHarness: 'claude-code', machineId: 'machine-a', nativeSessionId: 'not-collected-yet' },
      ],
      served.resolve,
    );
    expect(rows).toEqual(['row-known', null]);
  });

  test('a failing reader propagates its error to the caller', async () => {
    const failure = new UsageStoreError({
      message: 'The usage store is unreadable',
      operation: 'querySessionRowsBySourceSessionIds',
      reason: 'corrupt',
    });
    await expect(
      resolveNativeSessionRowIds([{ executorHarness: 'codex', machineId: 'machine-a', nativeSessionId: 't-1' }], () =>
        Promise.reject(failure),
      ),
    ).rejects.toBe(failure);
  });
});
