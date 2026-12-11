import { describe, expect, test } from 'bun:test';
import type {
  WorkAttentionDatasetWire,
  WorkJournalOutput,
  WorkJournalSessionOutput,
} from '@ai-usage/web-contract/work';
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
const unusedJournalSession = () => Promise.reject(new Error('This test does not read a session card.'));

const sessionCard: WorkJournalSessionOutput = {
  branches: [],
  branchesPartial: false,
  desktopRefused: 0,
  cliSessionId: 'abc-123',
  launched: [],
  launchedCount: 0,
  launchedFrom: null,
  omittedBranches: 0,
  pullRequests: [],
  report: null,
  reportGeneratedAt: AT,
  repository: null,
};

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
      readJournalSession: unusedJournalSession,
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
      const router = createWorkRpcRouter({
        readJournal: unusedJournal,
        readJournalSession: unusedJournalSession,
        readAttention: () => Promise.reject(failure),
      });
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
      readJournalSession: unusedJournalSession,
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
        readJournalSession: unusedJournalSession,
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
        readJournalSession: unusedJournalSession,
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
      readJournalSession: unusedJournalSession,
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
      readJournalSession: unusedJournalSession,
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
      readJournalSession: unusedJournalSession,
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
    const router = createWorkRpcRouter({
      readAttention: unusedAttention,
      readJournalSession: unusedJournalSession,
      readJournal: () => Promise.resolve(journal),
    });
    expect(await call(router.journal, {}, { context: {} })).toEqual(journal);
  });

  test('a failed read, or an answer outside the contract, is Unavailable with a fixed message', async () => {
    for (const readJournal of [
      () => Promise.reject(new Error('/private/home leaked')),
      () => Promise.resolve({ ...journal, entries: [{ running: true }] }),
    ]) {
      const router = createWorkRpcRouter({
        readAttention: unusedAttention,
        readJournalSession: unusedJournalSession,
        readJournal,
      });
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
      readJournalSession: unusedJournalSession,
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

describe('work.journalSession rpc', () => {
  const routerWith = (readJournalSession: (input: { cliSessionId: string }) => Promise<unknown>) =>
    createWorkRpcRouter({ readAttention: unusedAttention, readJournal: unusedJournal, readJournalSession });

  test('passes the CLI session id through and answers the validated card', async () => {
    const asked: string[] = [];
    const router = routerWith((input) => {
      asked.push(input.cliSessionId);
      return Promise.resolve(sessionCard);
    });
    expect(await call(router.journalSession, { cliSessionId: 'abc-123' }, { context: {} })).toEqual(sessionCard);
    expect(asked).toEqual(['abc-123']);
  });

  test('refuses an id that is not a plain CLI session id before reaching the store', async () => {
    let reached = false;
    const router = routerWith(() => {
      reached = true;
      return Promise.resolve(sessionCard);
    });
    for (const cliSessionId of ['', "x' OR 1=1", '../etc', 'a'.repeat(129)]) {
      await expect(call(router.journalSession, { cliSessionId }, { context: {} })).rejects.toThrow();
    }
    expect(reached).toBe(false);
  });

  test('a worded failure keeps its tag and message; anything else is Unavailable with a fixed message', async () => {
    const worded = await rejection(
      call(
        routerWith(() => Promise.reject(new WorkAttentionReadError('IncompatibleStore', 'The usage store is newer.')))
          .journalSession,
        { cliSessionId: 'abc-123' },
        { context: {} },
      ),
    );
    expect(worded.code).toBe('IncompatibleStore');
    expect(worded.defined).toBe(true);
    expect(worded.message).toBe('The usage store is newer.');
    for (const readJournalSession of [
      () => Promise.reject(new Error('/private/store leaked')),
      () => Promise.resolve({ ...sessionCard, branches: [{ running: true }] }),
    ]) {
      const refused = await rejection(
        call(routerWith(readJournalSession).journalSession, { cliSessionId: 'abc-123' }, { context: {} }),
      );
      expect(refused.code).toBe('Unavailable');
      expect(refused.defined).toBe(true);
      expect(refused.message).toBe('The session could not be read from the usage store.');
      expect(JSON.stringify(refused.toJSON())).not.toContain('/private');
    }
  });

  test('propagates an abort instead of answering a failure', async () => {
    const controller = new AbortController();
    const router = routerWith(() => {
      controller.abort();
      return Promise.reject(new DOMException('Aborted', 'AbortError'));
    });
    const pending = call(
      router.journalSession,
      { cliSessionId: 'abc-123' },
      { context: {}, signal: controller.signal },
    );
    await expect(pending).rejects.toThrow();
    await pending.catch((error: unknown) => {
      expect(error instanceof ORPCError && error.code === 'Unavailable').toBe(false);
    });
  });
});
