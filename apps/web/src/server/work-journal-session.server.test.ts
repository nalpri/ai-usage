import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseWorkJournalSessionOutput } from '@ai-usage/web-contract/work';
import { WorkAttentionReadError } from '../lib/server/rpc/work';
import { WORK_JOURNAL_E2E_BRANCH, WORK_JOURNAL_E2E_PULL_REQUEST } from './work-journal-e2e-fixture.server';
import { readWorkJournalSessionForServer } from './work-journal-session.server';

const failureOf = async (read: Promise<unknown>): Promise<unknown> => {
  try {
    await read;
  } catch (error) {
    return error;
  }
  throw new Error('The read was expected to fail.');
};

describe('work.journalSession by runtime mode', () => {
  test('the demo has no store to read: the read is refused, worded for the browser', async () => {
    const failure = await failureOf(readWorkJournalSessionForServer({ cliSessionId: 'abc-123' }, { mode: 'demo' }));
    expect(failure).toBeInstanceOf(WorkAttentionReadError);
    expect(failure).toMatchObject({ message: 'Session cards are unavailable in demo mode.', tag: 'ForbiddenDemo' });
  });

  test('the e2e runtime answers a synthetic card the contract accepts, and opens no store', async () => {
    const live = await readWorkJournalSessionForServer(
      { cliSessionId: 'fixture-live-cli' },
      { dbPath: '/nonexistent/usage.sqlite', mode: 'e2e' },
    );
    expect(parseWorkJournalSessionOutput(live)).toEqual(live);
    expect(live.branches[0]).toMatchObject({
      name: WORK_JOURNAL_E2E_BRANCH,
      pullRequests: [{ number: WORK_JOURNAL_E2E_PULL_REQUEST, state: 'open' }],
    });
    const other = await readWorkJournalSessionForServer({ cliSessionId: 'another' }, { mode: 'e2e' });
    expect(parseWorkJournalSessionOutput(other)).toEqual(other);
    expect(other).toMatchObject({ branches: [], cliSessionId: 'another', report: null });
  });

  test('a store that cannot be opened is a worded failure without its path', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'journal-session-'));
    try {
      const dbPath = path.join(directory, 'missing', 'usage.sqlite');
      const failure = await failureOf(
        readWorkJournalSessionForServer({ cliSessionId: 'abc-123' }, { dbPath, mode: 'live' }),
      );
      expect(failure).toBeInstanceOf(WorkAttentionReadError);
      expect(failure).toMatchObject({ tag: 'Unavailable' });
      expect((failure as Error).message).not.toContain(directory);
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  test('an aborted request is not answered', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      readWorkJournalSessionForServer(
        { cliSessionId: 'abc-123' },
        { dbPath: '/nonexistent/usage.sqlite', mode: 'live', signal: controller.signal },
      ),
    ).rejects.toThrow();
  });
});
