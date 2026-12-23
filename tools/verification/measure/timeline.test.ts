import { describe, expect, test } from 'bun:test';
import { countersOf, pollsOf, readTimeline } from './timeline';

interface View {
  readonly dirty?: number;
  readonly finished?: Readonly<Record<string, string>>;
  readonly isPublishing?: boolean;
}

const viewOf = ({ dirty = 0, finished = {}, isPublishing = false }: View) => ({
  publication: { dirtyGeneration: dirty, extra: 'not looked at', requestedGeneration: dirty, running: isPublishing },
  queueDepth: 0,
  sources: ['claude.sessions', 'codex.usage-limits'].map((id) => ({
    id,
    lastOutcome: finished[id] === undefined ? 'not-run' : 'success',
    queueDelayMs: 7,
    ...(finished[id] === undefined ? {} : { lastFinishedAt: finished[id] }),
  })),
});

const seen = (atMs: number, view: View) => ({
  atMs,
  event: { event: 'source-control', snapshot: viewOf(view) },
  kind: 'event',
});
const published = (atMs: number) => ({ atMs, event: { event: 'report-published' }, kind: 'event' });
const print = (...lines: readonly unknown[]): string => lines.map((line) => `${JSON.stringify(line)}\n`).join('');

const SESSIONS = { 'claude.sessions': 'a' };
const BOTH = { ...SESSIONS, 'codex.usage-limits': 'b' };
const LATER = { ...BOTH, 'codex.usage-limits': 'c' };

const OUTPUT = print(
  { atMs: 10, kind: 'open' },
  { atMs: 10, event: { event: 'status', status: { sourceControl: viewOf({}) } }, kind: 'event' },
  seen(20, { dirty: 1, finished: SESSIONS }),
  seen(30, { dirty: 1, finished: SESSIONS, isPublishing: true }),
  // It finishes while the report is written, so it belongs to the next one.
  seen(35, { dirty: 2, finished: BOTH, isPublishing: true }),
  seen(40, { dirty: 2, finished: BOTH }),
  published(40),
  seen(50, { dirty: 2, finished: BOTH, isPublishing: true }),
  seen(60, { dirty: 2, finished: BOTH }),
  published(60),
  // Nothing changed, so nothing is written.
  seen(70, { dirty: 2, finished: LATER }),
  seen(80, { dirty: 2, finished: LATER, isPublishing: true }),
  seen(90, { dirty: 2, finished: LATER }),
  { atMs: 100, kind: 'closed' },
);

describe('the events of an engine', () => {
  const timeline = readTimeline(OUTPUT);

  test('name the sources that made each report necessary', () => {
    expect(timeline.publications).toEqual([
      { atMs: 40, causes: ['claude.sessions'] },
      { atMs: 60, causes: ['codex.usage-limits'] },
    ]);
    expect(timeline.attempts).toEqual([30, 50, 80]);
  });

  test('are counted between two moments', () => {
    expect(countersOf(timeline, 0, 45)).toMatchObject({
      firstAnswerMs: 10,
      publicationAttempts: 1,
      publications: 1,
      quotaPublications: 0,
      sourceRuns: 2,
    });
    expect(countersOf(timeline, 45, 95)).toMatchObject({
      publicationAttempts: 2,
      publications: 1,
      quotaPublications: 1,
      sourceRuns: 1,
      workMs: 25,
    });
  });

  test('count for nothing when nobody listened to the end', () => {
    expect(countersOf(timeline, 45, 101)).toBe('failed');
    expect(countersOf(readTimeline(print({ atMs: 10, kind: 'open' })), 0, 20)).toBe('failed');
    expect(countersOf(readTimeline(''), 0, 20)).toBe('failed');
  });

  test('keep what an engine did before anybody could look', () => {
    const late = readTimeline(print({ atMs: 5, kind: 'open' }, seen(5, { dirty: 1, finished: SESSIONS })));
    expect(late.runs).toEqual([{ atMs: 5, id: 'claude.sessions', outcome: 'success', queueDelayMs: 7 }]);
  });

  test('claim no poll that the provider does not confirm', () => {
    expect(pollsOf(timeline, 'codex.usage-limits', [{ atMs: 30 }])).toEqual([35, 70]);
    expect(pollsOf(timeline, 'codex.usage-limits', [{ atMs: 60 }])).toEqual([70]);
    expect(pollsOf(timeline, 'codex.usage-limits', [])).toEqual([]);
  });

  test('are refused when they lack what they are read for', () => {
    expect(() => readTimeline(print({ atMs: 1, event: { event: 'status' }, kind: 'event' }))).toThrow(
      'lacks something',
    );
  });
});
