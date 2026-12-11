import { describe, expect, test } from 'bun:test';
import type { WorkJournalOutput } from '@ai-usage/web-contract/work';
import { ORPCError } from '@orpc/client';
import { workJournalKey, workJournalQueryOptions } from '../query/options/work-journal';
import { webQueryPolicies } from '../query/policies';
import { WorkRequestError } from './work-attempts-client';
import { createWorkJournalClient, WORK_JOURNAL_UNAVAILABLE, type WorkJournalRpcTransport } from './work-journal-client';

const journal: WorkJournalOutput = {
  entries: [],
  generatedAt: '2026-12-11T12:00:00.000Z',
  nowWindowSeconds: 180,
  omittedEntries: 0,
  sources: [{ key: 'codex', label: 'Codex', message: 'Not read in this version.', outcome: 'not-read' }],
  windowDays: 14,
  workers: [],
};

const transport = (answer: () => Promise<unknown>): WorkJournalRpcTransport => ({
  journal: (() => answer()) as WorkJournalRpcTransport['journal'],
});

const rejectionOf = async (call: Promise<unknown>): Promise<unknown> => {
  try {
    await call;
  } catch (error) {
    return error;
  }
  throw new Error('Expected the read to reject.');
};

describe('work journal client', () => {
  test('answers the parsed Journal', async () => {
    expect(await createWorkJournalClient(transport(() => Promise.resolve(journal))).read()).toEqual(journal);
  });

  test('a declared error rejects as itself; anything else as a WorkRequestError with fixed text', async () => {
    const declared = new ORPCError('Unavailable', { defined: true, message: 'The Work Journal could not be read.' });
    expect(await rejectionOf(createWorkJournalClient(transport(() => Promise.reject(declared))).read())).toBe(declared);
    const malformed = await rejectionOf(
      createWorkJournalClient(transport(() => Promise.resolve({ ...journal, entries: 'x' }))).read(),
    );
    expect(malformed).toBeInstanceOf(WorkRequestError);
    expect(malformed).toMatchObject({ message: WORK_JOURNAL_UNAVAILABLE });
  });

  test('the query reads on the live-local-read policy under its own identity, in the browser only', () => {
    const client = createWorkJournalClient(transport(() => Promise.resolve(journal)));
    const browser = workJournalQueryOptions(client, { browser: true, enabled: true });
    expect([...browser.queryKey]).toEqual([...workJournalKey()]);
    expect(browser.refetchInterval).toBe(webQueryPolicies.liveLocalRead.refetchInterval);
    expect(browser.staleTime).toBe(webQueryPolicies.liveLocalRead.staleTime);
    expect(browser.enabled).toBe(true);
    expect(workJournalQueryOptions(client, { browser: false, enabled: true }).enabled).toBe(false);
  });
});
