import { describe, expect, test } from 'bun:test';
import type { WorkJournalEntryWire, WorkJournalOutput } from '@ai-usage/web-contract/work';
import {
  filterJournalEntries,
  groupJournalDays,
  isJournalFiltered,
  journalClock,
  journalDateTime,
  journalDayKey,
  journalNowAge,
  journalProjectSlot,
  journalProjectSlots,
  journalProjectTally,
  journalPullRequestKey,
  journalPullRequestWords,
  journalSourceText,
  NO_JOURNAL_FILTER,
  steadyJournalOrder,
} from './work-journal-model';

const entry = (id: string, lastWriteAt: string, project: string | null = 'ai-usage'): WorkJournalEntryWire => ({
  harness: 'claude',
  id,
  lastWriteAt,
  lastWriteSource: 'transcript',
  project,
  pullRequests: { merged: [], open: [], other: 0 },
  resume: null,
  status: null,
  subAgents: [],
  surface: 'desktop',
  title: id,
  writtenNow: false,
});

const journal = (entries: readonly WorkJournalEntryWire[], workers: readonly WorkJournalEntryWire[] = []) =>
  ({
    entries,
    generatedAt: '2026-12-11T00:10:00.000Z',
    nowWindowSeconds: 180,
    omittedEntries: 0,
    sources: [],
    windowDays: 14,
    workers,
  }) satisfies WorkJournalOutput;

describe('day grouping', () => {
  test('midnight in the reader’s zone splits Today from Yesterday', () => {
    const generatedAt = '2026-12-11T00:10:00.000Z';
    const days = groupJournalDays(
      [
        entry('after-midnight', '2026-12-11T00:01:00.000Z'),
        entry('before-midnight', '2026-12-10T23:59:00.000Z'),
        entry('two-days', '2026-12-09T10:00:00.000Z'),
      ],
      generatedAt,
      'UTC',
    );
    expect(days.map((day) => [day.label, day.entries.map((item) => item.id)])).toEqual([
      ['Today', ['after-midnight']],
      ['Yesterday', ['before-midnight']],
      ['Wednesday 9 Dec', ['two-days']],
    ]);
  });

  test('the same instants group by the reader’s own zone', () => {
    // 23:59 UTC on the 10th is 00:59 on the 11th in Paris: both writes are Today there.
    const days = groupJournalDays(
      [entry('a', '2026-12-11T00:01:00.000Z'), entry('b', '2026-12-10T23:59:00.000Z')],
      '2026-12-11T00:10:00.000Z',
      'Europe/Paris',
    );
    expect(days.map((day) => [day.label, day.entries.length])).toEqual([['Today', 2]]);
    expect(journalDayKey('2026-12-10T23:59:00.000Z', 'Europe/Paris')).toBe('2026-12-11');
  });

  test('Yesterday is the previous calendar day across a month boundary', () => {
    const days = groupJournalDays([entry('a', '2026-11-30T12:00:00.000Z')], '2026-12-01T08:00:00.000Z', 'UTC');
    expect(days[0]?.label).toBe('Yesterday');
  });
});

describe('time as text', () => {
  test('a detail line gives the day and the 24-hour time in the reader’s zone', () => {
    expect(journalDateTime('2026-12-11T19:58:00.000Z', 'UTC')).toBe('11 Dec, 19:58');
    expect(journalDateTime('2026-12-11T23:30:00.000Z', 'Europe/Paris')).toBe('12 Dec, 00:30');
  });

  test('clock times are 24-hour in the reader’s zone', () => {
    expect(journalClock('2026-12-11T21:05:00.000Z', 'UTC')).toBe('21:05');
    expect(journalClock('2026-12-11T21:05:00.000Z', 'Europe/Paris')).toBe('22:05');
  });
});

describe('provenance', () => {
  test('each source says what it read, what it skipped, or why it was not read', () => {
    expect(
      journalSourceText({
        filesRead: 164,
        key: 'claude-desktop',
        label: 'Claude Desktop',
        outcome: 'read',
        sessions: 12,
        skipped: [
          { count: 1, reason: 'invalid-json' },
          { count: 2, reason: 'duplicate-session' },
        ],
        windowDays: 14,
      }),
    ).toBe(
      'Claude Desktop: 164 session files read, 12 in the last 14 days (1 not valid JSON, 2 duplicate session files)',
    );
    expect(
      journalSourceText({
        filesRead: 1,
        key: 'claude-terminal',
        label: 'Claude terminal',
        outcome: 'read',
        sessions: 1,
        skipped: [],
        windowDays: 3,
      }),
    ).toBe('Claude terminal: 1 transcript read, 1 in the last 3 days');
    expect(
      journalSourceText({
        key: 'claude-terminal',
        label: 'Claude terminal',
        message: 'Listing Claude transcripts failed (EACCES).',
        outcome: 'failed',
      }),
    ).toBe('Claude terminal: could not be read. Listing Claude transcripts failed (EACCES).');
    expect(
      journalSourceText({ key: 'codex', label: 'Codex', message: 'Not read in this version.', outcome: 'not-read' }),
    ).toBe('Codex: not read. Not read in this version.');
  });
});

describe('project colours', () => {
  test('every project shown, workers included, gets a slot; a session without a project gets none', () => {
    const slots = journalProjectSlots(
      journal(
        [entry('a', '2026-12-11T00:01:00.000Z'), entry('b', '2026-12-11T00:01:00.000Z', null)],
        [entry('w', '2026-12-11T00:01:00.000Z', 'NixOS')],
      ),
    );
    expect(slots.size).toBe(2);
    expect(journalProjectSlot(slots, 'nixos')).not.toBeNull();
    expect(journalProjectSlot(slots, 'AI-usage')).toBe(journalProjectSlot(slots, 'ai-usage'));
    expect(journalProjectSlot(slots, 'unknown')).toBeNull();
  });
});

describe('pull request keys', () => {
  test('two open pull requests with one number, or one link listed twice, get distinct keys', () => {
    const open = [
      { number: 7, url: 'https://github.com/o/first/pull/7' },
      { number: 7, url: 'https://github.com/o/second/pull/7' },
      { number: 7, url: 'https://github.com/o/second/pull/7' },
      { number: 8, url: null },
      { number: 8, url: null },
    ];
    const keys = open.map((pullRequest, index) => journalPullRequestKey(pullRequest, index));
    expect(new Set(keys).size).toBe(open.length);
  });
});

describe('the age of a write inside the Now window', () => {
  const generatedAt = '2026-12-11T12:00:00.000Z';

  test('under a minute it is "just now", then whole minutes', () => {
    expect(journalNowAge('2026-12-11T11:59:58.000Z', generatedAt)).toBe('just now');
    expect(journalNowAge('2026-12-11T11:59:01.000Z', generatedAt)).toBe('just now');
    expect(journalNowAge('2026-12-11T11:59:00.000Z', generatedAt)).toBe('1 min ago');
    expect(journalNowAge('2026-12-11T11:57:10.000Z', generatedAt)).toBe('2 min ago');
  });

  test('a write dated after the read is still "just now"', () => {
    expect(journalNowAge('2026-12-11T12:00:05.000Z', generatedAt)).toBe('just now');
  });
});

describe('pull requests in words', () => {
  test('open, merged and closed ones are counted; none gives no words', () => {
    const link = (number: number) => ({ number, url: null });
    expect(journalPullRequestWords(entry('none', '2026-12-11T00:00:00.000Z'))).toBeNull();
    expect(
      journalPullRequestWords({
        ...entry('all', '2026-12-11T00:00:00.000Z'),
        pullRequests: { merged: [link(1), link(2)], open: [link(3)], other: 4 },
      }),
    ).toBe('1 open, 2 merged, 4 closed');
  });
});

describe('filters', () => {
  const at = '2026-12-11T00:00:00.000Z';
  const waiting = { ...entry('waiting', at, 'nixos'), status: { kind: 'your-move' as const, text: 'Run the Check' } };
  const said = { ...entry('said', at, 'AI-Usage'), status: { kind: 'detail' as const, text: 'Flake rebuilt' } };
  const bare = entry('bare', at, null);
  const all = [waiting, said, bare];

  test('no filter keeps every entry in order', () => {
    expect(isJournalFiltered(NO_JOURNAL_FILTER)).toBe(false);
    expect(isJournalFiltered({ ...NO_JOURNAL_FILTER, search: '  ' })).toBe(false);
    expect(filterJournalEntries(all, NO_JOURNAL_FILTER)).toEqual(all);
  });

  test('a project keeps its sessions whatever the case, and never one without a project', () => {
    const filter = { ...NO_JOURNAL_FILTER, project: 'ai-usage' };
    expect(isJournalFiltered(filter)).toBe(true);
    expect(filterJournalEntries(all, filter).map((item) => item.id)).toEqual(['said']);
  });

  test('"your move" keeps only the sessions that ask something', () => {
    const filter = { ...NO_JOURNAL_FILTER, yourMoveOnly: true };
    expect(filterJournalEntries(all, filter).map((item) => item.id)).toEqual(['waiting']);
  });

  test('the search reads titles, project names and status text, without case', () => {
    const found = (search: string) =>
      filterJournalEntries(all, { ...NO_JOURNAL_FILTER, search }).map((item) => item.id);
    expect(found('BARE')).toEqual(['bare']);
    expect(found('nixos')).toEqual(['waiting']);
    expect(found(' check ')).toEqual(['waiting']);
    expect(found('nothing like it')).toEqual([]);
  });

  test('filters combine', () => {
    const filter = { project: 'nixos', search: 'flake', yourMoveOnly: false };
    expect(filterJournalEntries(all, filter)).toEqual([]);
  });
});

describe('projects with their session counts', () => {
  test('the busiest first, then by name, with the slot of each; sessions without a project are not counted', () => {
    const at = '2026-12-11T00:00:00.000Z';
    const entries = [
      entry('a', at, 'nixos'),
      entry('b', at, 'ai-usage'),
      entry('c', at, 'Nixos'),
      entry('d', at, null),
    ];
    const slots = journalProjectSlots(journal(entries));
    expect(journalProjectTally(entries, slots)).toEqual([
      { count: 2, key: 'nixos', name: 'nixos', slot: journalProjectSlot(slots, 'nixos') },
      { count: 1, key: 'ai-usage', name: 'ai-usage', slot: journalProjectSlot(slots, 'ai-usage') },
    ]);
  });
});

describe('a steady order for the Now rows', () => {
  const at = '2026-12-11T00:00:00.000Z';
  const ids = (shown: readonly string[], order: readonly string[]) =>
    steadyJournalOrder(
      shown,
      order.map((id) => entry(id, at)),
    ).map((item) => item.id);

  test('two sessions that swap in the Journal keep the place they were shown in', () => {
    expect(ids(['a', 'b'], ['b', 'a'])).toEqual(['a', 'b']);
  });

  test('a new session goes first, a session that left is dropped', () => {
    expect(ids(['a', 'b'], ['b', 'c'])).toEqual(['c', 'b']);
  });

  test('with nothing shown before, the Journal’s own order stands', () => {
    expect(ids([], ['b', 'a'])).toEqual(['b', 'a']);
  });
});
