import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseWorkJournalOutput } from '@ai-usage/web-contract/work';
import { readWorkJournalForServer } from './work-journal.server';
import {
  e2eWorkJournalHome,
  WORK_JOURNAL_E2E_EARLIER_TITLE,
  WORK_JOURNAL_E2E_LIVE_ACTION,
  WORK_JOURNAL_E2E_LIVE_TITLE,
  WORK_JOURNAL_E2E_PULL_REQUEST,
  WORK_JOURNAL_E2E_SUB_AGENT,
  WORK_JOURNAL_E2E_TERMINAL_PROMPT,
} from './work-journal-e2e-fixture.server';

describe('readWorkJournalForServer', () => {
  test('an empty home answers an empty Journal that the contract accepts', async () => {
    const home = await mkdtemp(path.join(tmpdir(), 'work-journal-server-'));
    try {
      const now = Date.parse('2026-12-11T12:00:00.000Z');
      const journal = await readWorkJournalForServer({ homeDirectory: home, now: () => now });
      expect(parseWorkJournalOutput(journal)).toEqual(journal);
      expect(journal.entries).toEqual([]);
      expect(String(journal.generatedAt)).toBe('2026-12-11T12:00:00.000Z');
      expect(journal.sources.map((source) => [source.key, source.outcome])).toEqual([
        ['claude-desktop', 'read'],
        ['claude-terminal', 'read'],
        ['codex', 'not-read'],
        ['opencode', 'not-read'],
      ]);
    } finally {
      await rm(home, { force: true, recursive: true });
    }
  });

  test('an aborted request reads nothing', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      readWorkJournalForServer({ homeDirectory: '/nonexistent', signal: controller.signal }),
    ).rejects.toThrow();
  });

  test('the e2e fixture home reads through the production reader into the expected Journal', async () => {
    const now = Date.now();
    const homeDirectory = await e2eWorkJournalHome(now);
    const journal = await readWorkJournalForServer({ homeDirectory, now: () => now });
    expect(parseWorkJournalOutput(journal)).toEqual(journal);
    const live = journal.entries.find((entry) => entry.title === WORK_JOURNAL_E2E_LIVE_TITLE);
    expect(live).toMatchObject({
      project: 'ai-usage',
      pullRequests: { merged: [{}], open: [{ number: WORK_JOURNAL_E2E_PULL_REQUEST }], other: 0 },
      status: { kind: 'your-move', text: WORK_JOURNAL_E2E_LIVE_ACTION },
      subAgents: [{ agentType: 'implementer', description: WORK_JOURNAL_E2E_SUB_AGENT }],
      writtenNow: true,
    });
    expect(journal.entries.map((entry) => [entry.title, entry.writtenNow])).toEqual([
      [WORK_JOURNAL_E2E_LIVE_TITLE, true],
      [WORK_JOURNAL_E2E_TERMINAL_PROMPT, false],
      [WORK_JOURNAL_E2E_EARLIER_TITLE, false],
    ]);
    expect(journal.workers).toHaveLength(1);
    // Re-stamped at each read: a later read still finds the live session inside the Now window.
    const later = now + 10 * 60_000;
    const again = await readWorkJournalForServer({
      homeDirectory: await e2eWorkJournalHome(later),
      now: () => later,
    });
    expect(again.entries[0]).toMatchObject({ title: WORK_JOURNAL_E2E_LIVE_TITLE, writtenNow: true });
  });
});
