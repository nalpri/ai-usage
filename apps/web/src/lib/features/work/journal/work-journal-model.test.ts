import { describe, expect, test } from 'bun:test';
import type { WorkJournalEntryWire, WorkJournalOutput } from '@ai-usage/web-contract/work';
import {
  groupJournalDays,
  journalAge,
  journalClock,
  journalDayKey,
  journalProjectSlot,
  journalProjectSlots,
  journalPullRequestKey,
  journalSourceText,
} from './work-journal-model';

const entry = (id: string, lastWriteAt: string, project: string | null = 'ai-usage'): WorkJournalEntryWire => ({
  harness: 'claude',
  id,
  lastWriteAt,
  lastWriteSource: 'transcript',
  project,
  pullRequests: { merged: 0, open: [], other: 0 },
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
  test('ages in seconds, minutes, hours and days', () => {
    const at = '2026-12-11T12:00:00.000Z';
    expect(journalAge('2026-12-11T11:59:20.000Z', at)).toBe('40 s ago');
    expect(journalAge('2026-12-11T11:58:31.000Z', at)).toBe('89 s ago');
    expect(journalAge('2026-12-11T11:40:00.000Z', at)).toBe('20 min ago');
    expect(journalAge('2026-12-11T09:00:00.000Z', at)).toBe('3 h ago');
    expect(journalAge('2026-12-08T12:00:00.000Z', at)).toBe('3 d ago');
    expect(journalAge('2026-12-11T12:00:05.000Z', at)).toBe('0 s ago');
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
