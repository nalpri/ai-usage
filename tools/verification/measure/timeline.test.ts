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

interface Line {
  readonly atMs: number;
  readonly event?: Readonly<Record<string, unknown>>;
  readonly kind: string;
}

const state = (atMs: number, view: View): Line => ({
  atMs,
  event: { event: 'status', status: { sourceControl: viewOf(view) } },
  kind: 'event',
});
const seen = (atMs: number, view: View): Line => ({
  atMs,
  event: { event: 'source-control', snapshot: viewOf(view) },
  kind: 'event',
});
const published = (atMs: number): Line => ({ atMs, event: { event: 'report-published' }, kind: 'event' });

/** Numbers the events as an engine does. */
const print = (...lines: readonly Line[]): string => {
  let sequence = -1;
  return lines
    .map(({ event, ...line }) => {
      if (event === undefined) {
        return `${JSON.stringify(line)}\n`;
      }
      sequence += 1;
      return `${JSON.stringify({ ...line, event: { sequence, ...event } })}\n`;
    })
    .join('');
};

const SESSIONS = { 'claude.sessions': 'a' };
const BOTH = { ...SESSIONS, 'codex.usage-limits': 'b' };
const LATER = { ...BOTH, 'codex.usage-limits': 'c' };

const OUTPUT = print(
  { atMs: 10, kind: 'open' },
  state(10, {}),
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
      settledAfterMs: 25,
    });
  });

  test('count for nothing when nobody listened to the end', () => {
    expect(countersOf(timeline, 45, 101)).toBe('failed');
    expect(countersOf(readTimeline(print({ atMs: 10, kind: 'open' })), 0, 20)).toBe('failed');
    expect(countersOf(readTimeline(''), 0, 20)).toBe('failed');
  });

  test('count for nothing when one is missing, or the state they start from', () => {
    const lines = OUTPUT.trim().split('\n');
    const without = (index: number): string => lines.toSpliced(index, 1).join('\n');
    expect(countersOf(readTimeline(without(4)), 0, 95)).toBe('failed');
    expect(countersOf(readTimeline(without(1)), 0, 95)).toBe('failed');
    expect(countersOf(readTimeline(OUTPUT), 0, 95)).not.toBe('failed');
  });

  test('keep the cause of a report whose first attempt wrote nothing', () => {
    const retried = readTimeline(
      print(
        { atMs: 5, kind: 'open' },
        state(5, {}),
        seen(10, { dirty: 1, finished: SESSIONS }),
        seen(20, { dirty: 1, finished: SESSIONS, isPublishing: true }),
        seen(30, { dirty: 1, finished: SESSIONS }),
        seen(40, { dirty: 1, finished: SESSIONS, isPublishing: true }),
        published(50),
      ),
    );
    expect(retried.publications).toEqual([{ atMs: 50, causes: ['claude.sessions'] }]);
  });

  test('tell a report apart that no run explains', () => {
    const split = readTimeline(
      print(
        { atMs: 5, kind: 'open' },
        state(5, {}),
        seen(10, { finished: { 'codex.usage-limits': 'b' } }),
        seen(11, { dirty: 1, finished: { 'codex.usage-limits': 'b' } }),
        seen(20, { dirty: 1, finished: { 'codex.usage-limits': 'b' }, isPublishing: true }),
        published(30),
        { atMs: 40, kind: 'closed' },
      ),
    );
    expect(countersOf(split, 0, 40)).toMatchObject({
      publications: 1,
      quotaPublications: 0,
      unexplainedPublications: 1,
    });
  });

  test('count a run once, however old the view is that shows it', () => {
    const repeated = readTimeline(
      print(
        { atMs: 5, kind: 'open' },
        state(5, { finished: LATER }),
        seen(6, { finished: BOTH }),
        seen(7, { finished: LATER }),
      ),
    );
    expect(repeated.runs.map(({ atMs, id }) => [atMs, id])).toEqual([
      [5, 'claude.sessions'],
      [5, 'codex.usage-limits'],
    ]);
  });

  test('keep what an engine did before anybody could look', () => {
    const late = readTimeline(print({ atMs: 5, kind: 'open' }, state(5, { dirty: 1, finished: SESSIONS })));
    expect(late.runs).toEqual([{ atMs: 5, id: 'claude.sessions', outcome: 'success', queueDelayMs: 7 }]);
  });

  test('claim no poll that the provider does not confirm', () => {
    const polls = (...arrivals: readonly number[]): number[] =>
      pollsOf(
        timeline,
        'codex.usage-limits',
        arrivals.map((atMs) => ({ atMs })),
      ).map(({ atMs }) => atMs);
    expect(polls(30)).toEqual([35]);
    expect(polls(60)).toEqual([70]);
    expect(polls(30, 60)).toEqual([35, 70]);
    expect(polls()).toEqual([]);
  });

  test('are refused when they lack what they are read for', () => {
    expect(() => readTimeline(print({ atMs: 1, event: { event: 'status' }, kind: 'event' }))).toThrow(
      'lacks something',
    );
  });
});
