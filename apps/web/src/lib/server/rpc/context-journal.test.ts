import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { WorkJournal } from '@ai-usage/report-core/work-journal';
import {
  WORK_JOURNAL_E2E_EARLIER_TITLE,
  WORK_JOURNAL_E2E_LIVE_TITLE,
  WORK_JOURNAL_E2E_TERMINAL_PROMPT,
} from '../../../server/work-journal-e2e-fixture.server';
import { createWebRpcRouterDependencies } from './context.server';

// The Journal's privacy rests on one branch: the demo reads no local history, the e2e runtime reads
// only its fixture home, and live mode reads the runtime's usage home. These tests reach the real
// `work.readJournal` dependency with each mode set the way the dev and demo servers set it, and a
// temporary usage home in place of the operator's.

const MODE_KEYS = ['AI_USAGE_HOME', 'VITE_AI_USAGE_DEMO', 'VITE_AI_USAGE_E2E'] as const;
const LIVE_HOME_PROMPT = 'Live home: only this session is in the temporary home';

let saved: Partial<Record<(typeof MODE_KEYS)[number], string>> = {};
let home = '';

beforeEach(async () => {
  saved = Object.fromEntries(
    MODE_KEYS.flatMap((key) => (process.env[key] === undefined ? [] : [[key, process.env[key]]])),
  );
  for (const key of MODE_KEYS) {
    delete process.env[key];
  }
  home = await mkdtemp(path.join(tmpdir(), 'context-journal-'));
  const transcript = path.join(home, '.claude', 'projects', '-work-live', 'live-home.jsonl');
  await mkdir(path.dirname(transcript), { recursive: true });
  await writeFile(
    transcript,
    `${JSON.stringify({ cwd: '/work/live', message: { content: LIVE_HOME_PROMPT }, type: 'user' })}\n`,
  );
  const seconds = (Date.now() - 60_000) / 1000;
  await utimes(transcript, seconds, seconds);
  process.env.AI_USAGE_HOME = home;
});

afterEach(async () => {
  for (const key of MODE_KEYS) {
    delete process.env[key];
  }
  Object.assign(process.env, saved);
  await rm(home, { force: true, recursive: true });
});

const readJournal = async (): Promise<WorkJournal> => {
  const dependencies = await createWebRpcRouterDependencies(new Request('http://127.0.0.1/rpc/work/journal'));
  return (await dependencies.work.readJournal(undefined)) as WorkJournal;
};

const titles = (journal: WorkJournal): string[] =>
  [...journal.entries, ...journal.workers].map((entry) => entry.title).sort();

describe('work.readJournal by runtime mode', () => {
  test('the demo answers every source as not read and reads no home, not even the usage home', async () => {
    process.env.VITE_AI_USAGE_DEMO = '1';
    const journal = await readJournal();
    expect(journal.entries).toEqual([]);
    expect(journal.workers).toEqual([]);
    expect(journal.sources.map((source) => [source.key, source.outcome])).toEqual([
      ['claude-desktop', 'not-read'],
      ['claude-terminal', 'not-read'],
      ['codex', 'not-read'],
      ['opencode', 'not-read'],
    ]);
    expect(journal.sources[0]).toMatchObject({ message: 'The isolated demo reads no local history.' });
  });

  test('the e2e runtime answers the fixture sessions only, never the usage home', async () => {
    process.env.VITE_AI_USAGE_E2E = '1';
    const journal = await readJournal();
    expect(titles(journal)).toEqual(
      [
        WORK_JOURNAL_E2E_EARLIER_TITLE,
        WORK_JOURNAL_E2E_LIVE_TITLE,
        WORK_JOURNAL_E2E_TERMINAL_PROMPT,
        'You are a fixture worker launched by another session.',
      ].sort(),
    );
    expect(titles(journal)).not.toContain(LIVE_HOME_PROMPT);
  });

  test('live mode reads the usage home the runtime resolves', async () => {
    const journal = await readJournal();
    expect(titles(journal)).toEqual([LIVE_HOME_PROMPT]);
    expect(journal.sources[1]).toMatchObject({ filesRead: 1, key: 'claude-terminal', outcome: 'read', sessions: 1 });
  });
});

describe('work.readJournalSession by runtime mode', () => {
  const readSession = async (cliSessionId: string): Promise<unknown> => {
    const dependencies = await createWebRpcRouterDependencies(
      new Request('http://127.0.0.1/rpc/work/journal/session', { method: 'POST' }),
    );
    return await dependencies.work.readJournalSession({ cliSessionId }, undefined);
  };

  test('the demo refuses: it has no store to read a session from', async () => {
    process.env.VITE_AI_USAGE_DEMO = '1';
    await expect(readSession('abc-123')).rejects.toMatchObject({ tag: 'ForbiddenDemo' });
  });

  test('the e2e runtime answers its synthetic card', async () => {
    process.env.VITE_AI_USAGE_E2E = '1';
    expect(await readSession('fixture-live-cli')).toMatchObject({
      cliSessionId: 'fixture-live-cli',
      report: { rowId: 'e2e-journal-live-row' },
    });
  });
});
