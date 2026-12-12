import { describe, expect, test } from 'bun:test';
import { claudeReplayedPrefixLength } from './claude-replayed-records';

const FORK = 'fork-1';
const ORIGIN = 'origin-1';

const user = (index: number, fields: Record<string, unknown>): Record<string, unknown> => ({
  type: 'user',
  timestamp: `2026-07-01T15:0${index}:00.000Z`,
  uuid: `user-${index}`,
  message: { content: `Prompt number ${index}` },
  ...fields,
});
const assistant = (index: number, fields: Record<string, unknown>): Record<string, unknown> => ({
  type: 'assistant',
  timestamp: `2026-07-01T15:0${index}:30.000Z`,
  uuid: `assistant-${index}`,
  requestId: `req-${index}`,
  message: { id: `message-${index}`, model: 'claude-sonnet-4-6', usage: { input_tokens: 10, output_tokens: 5 } },
  ...fields,
});
const housekeeping = (type: string, fields: Record<string, unknown> = {}): Record<string, unknown> => ({
  type,
  ...fields,
});
const forked = (index: number) => ({ forkedFrom: { sessionId: ORIGIN, messageUuid: `origin-uuid-${index}` } });

describe('claudeReplayedPrefixLength', () => {
  test('a transcript without a replay mark has no replayed prefix', () => {
    const records = [
      user(0, { sessionId: FORK }),
      assistant(0, { sessionId: FORK }),
      housekeeping('file-history-snapshot'),
      user(1, { sessionId: FORK }),
    ];
    expect(claudeReplayedPrefixLength({ records, sourceSessionId: FORK })).toBe(0);
  });

  test('a leading forkedFrom block is replayed even though it carries the fork session id', () => {
    const records = [
      user(0, { sessionId: FORK, ...forked(0) }),
      assistant(0, { sessionId: FORK, ...forked(1) }),
      housekeeping('attachment', { sessionId: FORK, ...forked(2) }),
      housekeeping('atis-latch', { sessionId: FORK }),
      user(1, { sessionId: FORK }),
      assistant(1, { sessionId: FORK }),
    ];
    expect(claudeReplayedPrefixLength({ records, sourceSessionId: FORK })).toBe(3);
  });

  test('a leading block that keeps the origin session id is replayed', () => {
    const records = [
      user(0, { sessionId: ORIGIN }),
      assistant(0, { sessionId: ORIGIN }),
      housekeeping('custom-title', { sessionId: FORK, customTitle: 'Fixture title' }),
      user(1, { sessionId: FORK }),
      assistant(1, { sessionId: FORK }),
    ];
    expect(claudeReplayedPrefixLength({ records, sourceSessionId: FORK })).toBe(2);
  });

  test('sessionless housekeeping joins the replay inside the block, not after its last marked record', () => {
    const records = [
      user(0, { sessionId: ORIGIN }),
      housekeeping('file-history-delta', { timestamp: '2026-07-01T15:00:10.000Z' }),
      housekeeping('file-history-snapshot'),
      assistant(0, { sessionId: ORIGIN }),
      housekeeping('started'),
      housekeeping('custom-title', { sessionId: FORK }),
      user(1, { sessionId: FORK }),
    ];
    expect(claudeReplayedPrefixLength({ records, sourceSessionId: FORK })).toBe(4);
  });

  test("a sub-agent transcript's parent session id is not a replay mark, with or without the flag", () => {
    const records = [
      user(0, { sessionId: 'parent-1', isSidechain: true }),
      assistant(0, { sessionId: 'parent-1', isSidechain: true }),
      user(1, { sessionId: 'parent-1', isSidechain: true }),
    ];
    expect(claudeReplayedPrefixLength({ isAgentFile: true, records, sourceSessionId: 'agent-a1' })).toBe(0);
    expect(claudeReplayedPrefixLength({ records, sourceSessionId: 'agent-a1' })).toBe(0);
  });

  test('a marked record after the first own record does not extend the prefix', () => {
    const records = [
      user(0, { sessionId: FORK, ...forked(0) }),
      assistant(0, { sessionId: FORK, ...forked(1) }),
      housekeeping('atis-latch', { sessionId: FORK }),
      user(1, { sessionId: FORK }),
      assistant(1, { sessionId: FORK, ...forked(2) }),
      user(2, { sessionId: ORIGIN }),
    ];
    expect(claudeReplayedPrefixLength({ records, sourceSessionId: FORK })).toBe(2);
  });

  test('a transcript whose every record is marked is replayed whole', () => {
    const records = [
      user(0, { sessionId: FORK, ...forked(0) }),
      assistant(0, { sessionId: FORK, ...forked(1) }),
      user(1, { sessionId: ORIGIN }),
      assistant(1, { sessionId: ORIGIN }),
    ];
    expect(claudeReplayedPrefixLength({ records, sourceSessionId: FORK })).toBe(records.length);
  });

  test('any other leading record ends the scan before the marked records', () => {
    const marked = [user(0, { sessionId: ORIGIN }), assistant(0, { sessionId: FORK, ...forked(1) })];
    const sessionlessReply = assistant(9, {});
    expect(claudeReplayedPrefixLength({ records: [sessionlessReply, ...marked], sourceSessionId: FORK })).toBe(0);
    expect(claudeReplayedPrefixLength({ records: ['not-a-record', ...marked], sourceSessionId: FORK })).toBe(0);
    expect(
      claudeReplayedPrefixLength({ records: [user(9, { sessionId: null }), ...marked], sourceSessionId: FORK }),
    ).toBe(0);
  });
});
