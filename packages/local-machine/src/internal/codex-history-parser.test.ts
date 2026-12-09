import { describe, expect, test } from 'bun:test';
import { parseCodexWorkObservation } from '@ai-usage/report-core/codex-work-observation';
import { parseSessionVcsContext } from '@ai-usage/report-core/session-vcs';
import { createCodexSessionParser } from './codex-history';

// The parser keeps at most this many open native tasks (CODEX_DETAIL_MAX_TURNS).
const MAX_OPEN_TASKS = 1024;

const at = (second: number): string => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();

const sessionMeta = JSON.stringify({
  payload: { cwd: '/fixture/project', id: 'capacity-session', timestamp: at(0) },
  timestamp: at(0),
  type: 'session_meta',
});

const taskStarted = (turnId: string, second: number): string =>
  JSON.stringify({
    payload: { turn_id: turnId, type: 'task_started' },
    timestamp: at(second),
    type: 'event_msg',
  });

const turnContext = (turnId: string, second: number): string =>
  JSON.stringify({
    payload: { model: 'gpt-fixture', turn_id: turnId },
    timestamp: at(second),
    type: 'turn_context',
  });

const fillOpenTasks = (withContext: boolean) => {
  const parser = createCodexSessionParser();
  parser.visit(sessionMeta);
  for (let index = 0; index < MAX_OPEN_TASKS; index++) {
    parser.visit(taskStarted(`turn-${index}`, 1));
    if (withContext) {
      parser.visit(turnContext(`turn-${index}`, 1));
    }
  }
  return parser;
};

describe('Codex session parser open-task capacity (characterization)', () => {
  test('evicts the oldest task without context to admit a new task at capacity', () => {
    const parser = fillOpenTasks(false);
    parser.visit(taskStarted('turn-new', 2));

    expect(parser.evidenceContext('turn-0')).toBeNull();
    expect(parser.evidenceContext('turn-1')).toEqual({ hasContext: false, replayed: false, turnId: 'turn-1' });
    expect(parser.evidenceContext('turn-new')).toEqual({ hasContext: false, replayed: false, turnId: 'turn-new' });
  });

  test('drops a new task at capacity when every open task already has context', () => {
    const parser = fillOpenTasks(true);
    parser.visit(taskStarted('turn-new', 2));

    expect(parser.evidenceContext('turn-new')).toBeNull();
    expect(parser.evidenceContext('turn-0')).toEqual({ hasContext: true, replayed: false, turnId: 'turn-0' });
    expect(parser.finish().session.turns).toBe(MAX_OPEN_TASKS);
  });

  test('restarts an already-open task at capacity without evicting another one', () => {
    const parser = fillOpenTasks(false);
    parser.visit(taskStarted('turn-7', 2));

    expect(parser.evidenceContext('turn-0')).toEqual({ hasContext: false, replayed: false, turnId: 'turn-0' });
    expect(parser.evidenceContext('turn-7')).toEqual({ hasContext: false, replayed: false, turnId: 'turn-7' });
  });
});

describe('Codex session parser counter resets', () => {
  test.each([
    { contextual: true, completeLastUsage: true, rejected: 0 },
    { contextual: true, completeLastUsage: false, rejected: 1 },
    { contextual: false, completeLastUsage: true, rejected: 1 },
  ])(
    'only clears a counter-reset warning when its usage is fully attributable: %j',
    ({ contextual, completeLastUsage, rejected }) => {
      const parser = createCodexSessionParser();
      const visit = (event: object) =>
        parser.visit(JSON.stringify({ timestamp: '2026-10-01T12:00:00.000Z', ...event }));
      visit({ type: 'session_meta', payload: { id: 'reset-session' } });
      if (contextual) {
        visit({ payload: { type: 'task_started', turn_id: 'task' } });
        visit({ type: 'turn_context', payload: { turn_id: 'task', model: 'gpt-5.6-sol' } });
      }
      const usage = (input: number, cache: number, output: number) => ({
        input_tokens: input,
        cached_input_tokens: cache,
        output_tokens: output,
        total_tokens: input + output,
      });
      visit({
        payload: {
          type: 'token_count',
          info: { total_token_usage: usage(100, 60, 20), last_token_usage: usage(100, 60, 20) },
        },
      });
      const reset = {
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: usage(10, 6, 2),
            last_token_usage: completeLastUsage ? usage(10, 6, 2) : usage(5, 3, 1),
          },
        },
      };
      visit(reset);
      visit(reset); // Repeated snapshots must not double-count the recovery.
      const result = parser.finish();
      expect(result.rejectedMetricRecords).toBe(rejected);
      if (contextual && completeLastUsage) {
        expect([result.session.tin, result.session.tcr, result.session.tout]).toEqual([44, 66, 22]);
        expect(result.session.lastRejectedMetricAt).toBeUndefined();
      } else {
        expect(result.session.lastRejectedMetricAt).toBe('2026-10-01T12:00:00.000Z');
      }
    },
  );
});

describe('a finished Codex session is already in the form its cache entry revives to (plan 146 C2)', () => {
  const line = (second: number, type: string, payload: Record<string, unknown>) =>
    // The parser recognises a record by the prefix of its line, as Codex writes it: timestamp and type first.
    JSON.stringify({ timestamp: at(second), type, payload });
  const call = (second: number, callId: string, name: string, questions: unknown[]) =>
    line(second, 'response_item', {
      type: 'function_call',
      name,
      call_id: callId,
      arguments: JSON.stringify({ questions }),
    });
  const output = (second: number, callId: string, value: unknown) =>
    line(second, 'response_item', { type: 'function_call_output', call_id: callId, output: JSON.stringify(value) });

  test('its VCS context and work observation read back unchanged through the parsers the cache applies', () => {
    const parser = createCodexSessionParser();
    for (const recorded of [
      line(0, 'session_meta', {
        cwd: '/fixture/project',
        git: {
          branch: 'recorded/main',
          commit_hash: '0123456789ABCDEF0123456789abcdef01234567',
          repository_url: 'git@github.com:fixture/project.git',
        },
        id: 'stored-form-session',
        originator: '  Codex\tDesktop ',
        source: 'vscode',
        thread_source: 'user',
        timestamp: at(0),
      }),
      line(2, 'event_msg', { message: 'Go on', type: 'user_message' }),
      call(3, 'answered', 'request_user_input', [
        { id: 'q1', question: `Long ${'x'.repeat(600)}` },
        { id: 'q2', isSecret: true, question: 'hidden' },
      ]),
      output(4, 'answered', { answers: { q1: { answers: ['yes'] } } }),
      call(5, 'accepted', 'functions.request_user_input_async', [{ title: 'Pick one' }]),
      output(6, 'accepted', { accepted: true }),
      call(7, 'refused', 'request_user_input', [{ id: 'q', question: 'Continue ?' }]),
      output(8, 'refused', { error: 'not now' }),
    ]) {
      parser.visit(recorded);
    }
    const { session } = parser.finish();

    expect(session.vcs?.headCommit?.hash).toBe('0123456789abcdef0123456789abcdef01234567');
    expect(session.workObservation?.requests.map((request) => request.callId)).toEqual([
      'answered',
      'accepted',
      'refused',
    ]);
    // The collector used to store a re-parsed copy; the session itself is that copy, byte for byte.
    expect(JSON.stringify(parseSessionVcsContext(JSON.parse(JSON.stringify(session.vcs))))).toBe(
      JSON.stringify(session.vcs),
    );
    expect(JSON.stringify(parseCodexWorkObservation(session.workObservation))).toBe(
      JSON.stringify(session.workObservation),
    );
  });
});
