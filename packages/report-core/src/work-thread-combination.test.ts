import { describe, expect, test } from 'bun:test';
import { parseCanonicalInstant } from './canonical-instant';
import { decideWorkThreadCombination } from './work-thread';

const ticket = 'jira:default/SHOP-7';
const createdAt = parseCanonicalInstant('2026-10-24T10:00:00.000Z');
const later = parseCanonicalInstant('2026-10-24T11:00:00.000Z');
const facts = { combinedThreadIds: new Set<string>(), distinctActiveLinks: 0, vetoedKeys: [] };

type Participant = Parameters<typeof decideWorkThreadCombination>[1][number];
const task = (threadId: string, overrides: Partial<Participant> = {}): Participant => ({
  createdAt,
  followState: 'following',
  intent: 'change',
  note: null,
  originKey: null,
  threadId,
  title: threadId,
  ...overrides,
});

describe('Work task combination', () => {
  test('keeps the ticket task before the oldest task and breaks ties by id without reordering participants', () => {
    const threads = [task('c'), task('b'), task('a', { createdAt: later })];
    expect(decideWorkThreadCombination(ticket, []).keptThreadId).toBeUndefined();
    expect(decideWorkThreadCombination(ticket, threads).keptThreadId).toBe('b');
    expect(threads.map(({ threadId }) => threadId)).toEqual(['c', 'b', 'a']);
    expect(
      decideWorkThreadCombination(ticket, [...threads, task('ticket', { createdAt: later, originKey: ticket })])
        .keptThreadId,
    ).toBe('ticket');
  });

  test('accepts eight tasks and 64 active links and reports each excess independently', () => {
    const threads = Array.from({ length: 8 }, (_, index) => task(String(index)));
    const decision = decideWorkThreadCombination(ticket, threads);
    expect(decision.blockers({ ...facts, distinctActiveLinks: 64 })).toEqual([]);
    expect(decision.blockers({ ...facts, distinctActiveLinks: 65 })).toEqual([
      'Together they hold more than 64 links.',
    ]);
    expect(decideWorkThreadCombination(ticket, [...threads, task('extra')]).blockers(facts)).toEqual([
      'More than 8 tasks follow this ticket.',
    ]);
  });

  test('orders all participant reasons before bounds and vetoes and shortens only the displayed title', () => {
    const threads = [
      task('first', { followState: 'waiting', intent: 'review', note: 'note', title: 'Review' }),
      task('second', { followState: 'done', title: 'x'.repeat(61) }),
      ...Array.from({ length: 7 }, (_, index) => task(String(index))),
    ];
    expect(
      decideWorkThreadCombination(ticket, threads).blockers({
        combinedThreadIds: new Set(['first']),
        distinctActiveLinks: 65,
        vetoedKeys: ['link-b', 'link-a'],
      }),
    ).toEqual([
      '“Review” is Waiting; resume following it first.',
      '“Review” is a review; a review stays its own task.',
      '“Review” has a note; move or clear it first.',
      '“Review” is already part of a combination.',
      `“${'x'.repeat(60)}” is Done; resume following it first.`,
      'More than 8 tasks follow this ticket.',
      'Together they hold more than 64 links.',
      'link-b is detached from one task but active on another.',
      'link-a is detached from one task but active on another.',
    ]);
  });
});
