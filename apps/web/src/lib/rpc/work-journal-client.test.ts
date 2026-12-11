import { describe, expect, test } from 'bun:test';
import type { WorkJournalOutput, WorkJournalSessionOutput } from '@ai-usage/web-contract/work';
import { ORPCError } from '@orpc/client';
import {
  workJournalKey,
  workJournalQueryOptions,
  workJournalSessionKey,
  workJournalSessionQueryOptions,
} from '../query/options/work-journal';
import { webQueryPolicies } from '../query/policies';
import { WorkRequestError } from './work-attempts-client';
import {
  createWorkJournalClient,
  WORK_JOURNAL_SESSION_UNAVAILABLE,
  WORK_JOURNAL_UNAVAILABLE,
  type WorkJournalRpcTransport,
} from './work-journal-client';

const journal: WorkJournalOutput = {
  entries: [],
  generatedAt: '2026-12-11T12:00:00.000Z',
  nowWindowSeconds: 180,
  omittedEntries: 0,
  sources: [{ key: 'codex', label: 'Codex', message: 'Not read in this version.', outcome: 'not-read' }],
  windowDays: 14,
  workers: [],
};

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
  reportGeneratedAt: '2026-12-11T12:00:00.000Z',
  repository: null,
};

const transport = (
  answer: () => Promise<unknown>,
  session: (input: unknown) => Promise<unknown> = () => Promise.reject(new Error('No session card in this test.')),
): WorkJournalRpcTransport => ({
  journal: (() => answer()) as WorkJournalRpcTransport['journal'],
  journalSession: ((input: unknown) => session(input)) as WorkJournalRpcTransport['journalSession'],
});
const sessionTransport = (session: (input: unknown) => Promise<unknown>): WorkJournalRpcTransport =>
  transport(() => Promise.resolve(journal), session);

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

describe('work journal client: a session card', () => {
  test('asks by CLI session id and answers the parsed card', async () => {
    const asked: unknown[] = [];
    const client = createWorkJournalClient(
      sessionTransport((input) => {
        asked.push(input);
        return Promise.resolve(sessionCard);
      }),
    );
    expect(await client.session('abc-123')).toEqual(sessionCard);
    expect(asked).toEqual([{ cliSessionId: 'abc-123' }]);
  });

  test('a declared error rejects as itself; a card outside the contract as a WorkRequestError with fixed text', async () => {
    const declared = new ORPCError('IncompatibleStore', { defined: true, message: 'The usage store is newer.' });
    expect(
      await rejectionOf(createWorkJournalClient(sessionTransport(() => Promise.reject(declared))).session('abc-123')),
    ).toBe(declared);
    const malformed = await rejectionOf(
      createWorkJournalClient(sessionTransport(() => Promise.resolve({ ...sessionCard, branches: 'x' }))).session(
        'abc-123',
      ),
    );
    expect(malformed).toBeInstanceOf(WorkRequestError);
    expect(malformed).toMatchObject({ message: WORK_JOURNAL_SESSION_UNAVAILABLE });
  });

  test('each session is its own query identity on the collection-facts policy, asked only when enabled', () => {
    const client = createWorkJournalClient(sessionTransport(() => Promise.resolve(sessionCard)));
    const open = workJournalSessionQueryOptions(client, 'abc-123', { browser: true, enabled: true });
    expect([...open.queryKey]).toEqual([...workJournalSessionKey('abc-123')]);
    expect([...workJournalSessionKey('abc-123')]).not.toEqual([...workJournalSessionKey('def-456')]);
    expect([...workJournalSessionKey('abc-123')]).not.toEqual([...workJournalKey()]);
    expect(open.staleTime).toBe(webQueryPolicies.collectionFactsSwr.staleTime);
    expect(open.enabled).toBe(true);
    expect(workJournalSessionQueryOptions(client, 'abc-123', { browser: true, enabled: false }).enabled).toBe(false);
    expect(workJournalSessionQueryOptions(client, 'abc-123', { browser: false, enabled: true }).enabled).toBe(false);
  });
});
