import { describe, expect, test } from 'bun:test';
import type { WorkAttentionDatasetWire, WorkJournalOutput } from '@ai-usage/web-contract/work';
import { ORPCError } from '@orpc/client';
import { call } from '@orpc/server';
import { createWorkRpcRouter, WorkAttentionReadError } from './work';

const AT = '2026-10-20T12:00:00.000Z';

const dataset: WorkAttentionDatasetWire = {
  coverage: {
    checkouts: { failed: 0, lastRunAt: null, observed: 0 },
    codexSessions: { campaignsInWindow: 0, campaignsRead: 0 },
    jira: { disabled: false, failed: 0, lastRunAt: null, observed: 0, reason: null },
    desktopSessions: {
      collectedAt: AT,
      filesParsed: 0,
      filesSeen: 0,
      refusedRows: 0,
      sessionsRead: 0,
      sessionsStored: 0,
      truncated: false,
      unsupported: 0,
    },
    pullRequests: { disabled: true, failed: 0, lastRunAt: null, observed: 0 },
    sessions: { joined: 0, revision: null, unmatched: 0 },
    window: { excludedRoots: 0, sinceDays: 30 },
  },
  generatedAt: AT,
  machineId: 'machine-a',
  roots: [],
  totalRoots: 0,
  truncated: false,
};

const unusedJournal = () => Promise.reject(new Error('This test does not read the Journal.'));
const unusedAttention = () => Promise.reject(new Error('This test does not read Work attention.'));

const journal: WorkJournalOutput = {
  entries: [],
  generatedAt: AT,
  nowWindowSeconds: 180,
  omittedEntries: 0,
  sources: [
    {
      key: 'claude-desktop',
      label: 'Claude Desktop',
      message: 'Listing the Claude Desktop registry failed.',
      outcome: 'failed',
    },
  ],
  windowDays: 14,
  workers: [],
};

const rejection = async (operation: Promise<unknown>): Promise<ORPCError<string, unknown>> => {
  try {
    await operation;
  } catch (error) {
    if (error instanceof ORPCError) {
      return error;
    }
    throw error;
  }
  throw new Error('Expected the read to reject.');
};

describe('work rpc router', () => {
  test('passes the input through and answers the validated dataset itself', async () => {
    const inputs: unknown[] = [];
    const router = createWorkRpcRouter({
      readJournal: unusedJournal,
      readAttention: (input) => {
        inputs.push(input);
        return Promise.resolve(dataset);
      },
    });
    const result = await call(router.attention, { limit: 25, machineId: 'machine-a' }, { context: {} });
    expect(result).toEqual(dataset);
    expect(inputs).toEqual([{ limit: 25, machineId: 'machine-a' }]);
  });

  test('a worded failure rejects as the declared error of its tag, with its message and cause', async () => {
    for (const tag of ['ForbiddenDemo', 'IncompatibleStore', 'Unavailable'] as const) {
      const failure = new WorkAttentionReadError(tag, `Work attention: ${tag}.`, { cause: new Error('/private/db') });
      const router = createWorkRpcRouter({ readJournal: unusedJournal, readAttention: () => Promise.reject(failure) });
      const error = await rejection(call(router.attention, {}, { context: {} }));
      expect(error.code).toBe(tag);
      expect(error.defined).toBe(true);
      expect(error.message).toBe(`Work attention: ${tag}.`);
      expect(error.cause).toBe(failure);
      expect(error.toJSON()).toMatchObject({ code: tag, data: {}, defined: true });
      expect(JSON.stringify(error.toJSON())).not.toContain('/private');
    }
  });

  test('answers Unavailable when the dependency throws or returns a shape outside the contract', async () => {
    const throwing = createWorkRpcRouter({
      readJournal: unusedJournal,
      readAttention: () => Promise.reject(new Error('/private/path leaked')),
    });
    const thrown = await rejection(call(throwing.attention, {}, { context: {} }));
    expect(thrown.code).toBe('Unavailable');
    expect(thrown.defined).toBe(true);
    expect(thrown.message).toBe('Work attention is unavailable.');
    expect(JSON.stringify(thrown.toJSON())).not.toContain('/private');

    for (const answer of [
      { ...dataset, roots: [{ bogus: true }] },
      { data: dataset, ok: true },
    ]) {
      const malformed = createWorkRpcRouter({
        readJournal: unusedJournal,
        readAttention: () => Promise.resolve(answer),
      });
      const refused = await rejection(call(malformed.attention, {}, { context: {} }));
      expect(refused.code).toBe('Unavailable');
      expect(refused.message).toBe('Work attention is unavailable.');
    }
  });

  test('answers Unavailable, with the refusal as the cause, when the dataset breaks the contract', async () => {
    const cyclic: Record<string, unknown> = { ...dataset };
    cyclic.self = cyclic;
    const throwing = Object.defineProperty({ ...dataset }, 'roots', {
      enumerable: true,
      get: () => {
        throw new Error('/private/getter');
      },
    });
    for (const answer of [{ ...dataset, zz: 1 }, [dataset], cyclic, throwing, { ...dataset, totalRoots: Number.NaN }]) {
      const malformed = createWorkRpcRouter({
        readJournal: unusedJournal,
        readAttention: () => Promise.resolve(answer),
      });
      const refused = await rejection(call(malformed.attention, {}, { context: {} }));
      expect(refused.code).toBe('Unavailable');
      expect(refused.defined).toBe(true);
      expect(refused.message).toBe('Work attention is unavailable.');
      expect(refused.cause).toBeInstanceOf(Error);
      expect(JSON.stringify(refused.toJSON())).not.toContain('/private');
    }
  });

  test('propagates an abort instead of answering a failure', async () => {
    const controller = new AbortController();
    const router = createWorkRpcRouter({
      readJournal: unusedJournal,
      readAttention: () => {
        controller.abort();
        return Promise.reject(new DOMException('Aborted', 'AbortError'));
      },
    });
    const pending = call(router.attention, {}, { context: {}, signal: controller.signal });
    await expect(pending).rejects.toThrow();
    await pending.catch((error: unknown) => {
      expect(error instanceof ORPCError && error.code === 'Unavailable').toBe(false);
    });
  });

  test('passes both valid history window boundaries to the dependency', async () => {
    const inputs: unknown[] = [];
    const router = createWorkRpcRouter({
      readJournal: unusedJournal,
      readAttention: (input) => {
        inputs.push(input);
        return Promise.resolve(dataset);
      },
    });
    for (const sinceDays of [1, 3650]) {
      expect(await call(router.attention, { sinceDays }, { context: {} })).toEqual(dataset);
    }
    expect(inputs).toEqual([{ sinceDays: 1 }, { sinceDays: 3650 }]);
  });

  test('rejects an input outside the contract before reaching the dependency', async () => {
    let reached = false;
    const router = createWorkRpcRouter({
      readJournal: unusedJournal,
      readAttention: () => {
        reached = true;
        return Promise.resolve(dataset);
      },
    });
    await expect(call(router.attention, { limit: 0 }, { context: {} })).rejects.toThrow();
    await expect(call(router.attention, { sinceDays: 0 }, { context: {} })).rejects.toThrow();
    await expect(call(router.attention, { sinceDays: 3661 }, { context: {} })).rejects.toThrow();
    expect(reached).toBe(false);
  });
});

describe('work.journal rpc', () => {
  test('answers the Journal, a failed source inside it', async () => {
    const router = createWorkRpcRouter({ readAttention: unusedAttention, readJournal: () => Promise.resolve(journal) });
    expect(await call(router.journal, {}, { context: {} })).toEqual(journal);
  });

  test('a failed read, or an answer outside the contract, is Unavailable with a fixed message', async () => {
    for (const readJournal of [
      () => Promise.reject(new Error('/private/home leaked')),
      () => Promise.resolve({ ...journal, entries: [{ running: true }] }),
    ]) {
      const router = createWorkRpcRouter({ readAttention: unusedAttention, readJournal });
      const refused = await rejection(call(router.journal, {}, { context: {} }));
      expect(refused.code).toBe('Unavailable');
      expect(refused.defined).toBe(true);
      expect(refused.message).toBe('The Work Journal could not be read.');
      expect(JSON.stringify(refused.toJSON())).not.toContain('/private');
    }
  });

  test('propagates an abort instead of answering a failure', async () => {
    const controller = new AbortController();
    const router = createWorkRpcRouter({
      readAttention: unusedAttention,
      readJournal: () => {
        controller.abort();
        return Promise.reject(new DOMException('Aborted', 'AbortError'));
      },
    });
    const pending = call(router.journal, {}, { context: {}, signal: controller.signal });
    await expect(pending).rejects.toThrow();
    await pending.catch((error: unknown) => {
      expect(error instanceof ORPCError && error.code === 'Unavailable').toBe(false);
    });
  });
});
