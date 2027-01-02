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

describe('Codex context compaction', () => {
  const event = (second: number, type: string, payload: Record<string, unknown>) =>
    JSON.stringify({ timestamp: at(second), ordinal: second, type, payload });
  const start = [sessionMeta, taskStarted('own', 1), turnContext('own', 2)];
  const usage = (input: number, cached: number, output: number) => ({
    input_tokens: input,
    cached_input_tokens: cached,
    output_tokens: output,
    total_tokens: input + output,
  });
  const count = (second: number, total: ReturnType<typeof usage>, last = total) =>
    event(second, 'event_msg', { type: 'token_count', info: { total_token_usage: total, last_token_usage: last } });
  const response = {
    thread_id: 'capacity-session',
    session_id: 'root',
    turn_id: 'own',
    response_id: 'summary',
    usage: usage(15, 10, 3),
    turn_token_usage: usage(100, 20, 9),
    thread_token_usage: usage(9000, 1000, 90),
  };
  const summary = event(4, 'token_usage_record', response);
  const compacted = event(5, 'compacted', { compaction_response_id: 'summary', latest_token_usage_record: response });
  const read = (...lines: string[]) => {
    const parser = createCodexSessionParser(true);
    for (const line of lines) {
      parser.visit(line);
    }
    const { session } = parser.finish();
    return { session, ...parser.analysis() };
  };

  test('adds a confirmed response once to the active task and phase without changing ordinary deltas or resets', () => {
    const { session, detail, projection } = read(
      ...start,
      count(3, usage(100, 60, 20)),
      summary,
      compacted,
      summary,
      compacted,
      event(6, 'turn_context', { turn_id: 'own', model: 'gpt-second' }),
      count(7, usage(120, 72, 24), usage(20, 12, 4)),
      count(8, usage(10, 6, 2)),
      event(9, 'event_msg', { type: 'task_complete', turn_id: 'own' }),
    );
    expect(session).toMatchObject({ maxTotal: 144, turns: 1, tin: 57, tcr: 88, tout: 29, rejectedMetricRecords: 0 });
    expect(detail?.phases.map(({ model, tokens }) => [model, tokens.total])).toEqual([
      ['gpt-fixture', 138],
      ['gpt-second', 36],
    ]);
    expect(projection?.tokens).toEqual({ cacheRead: 88, cacheWrite: 0, input: 57, output: 29, total: 174 });
    expect(projection?.tokens).toEqual(detail?.turns[0]?.tokens);
    expect(detail?.turns).toHaveLength(1);
  });

  const started = (second: number, turnId = 'own', startedSecond = second) =>
    event(second, 'event_msg', {
      type: 'task_started',
      turn_id: turnId,
      started_at: Date.parse(at(startedSecond)) / 1000,
    });
  const completed = (second: number, turnId = 'own') =>
    event(second, 'event_msg', { type: 'task_complete', turn_id: turnId });

  const openingPair = [
    event(2, 'token_usage_record', response),
    event(3, 'compacted', { compaction_response_id: 'summary', latest_token_usage_record: response }),
  ];
  test.each([
    { name: 'recorded once', before: openingPair, after: [] },
    { name: 'repeated before the context', before: [...openingPair, ...openingPair], after: [] },
    { name: 'repeated after the context', before: openingPair, after: openingPair },
  ])('counts a compaction that opens a turn once, under the context recorded next ($name)', ({ before, after }) => {
    const { session, detail, projection } = read(
      sessionMeta,
      started(1),
      ...before,
      turnContext('own', 4),
      ...after,
      count(6, usage(100, 60, 20)),
      completed(7),
    );
    expect(session).toMatchObject({ turns: 1, tin: 45, tcr: 70, tout: 23, reportPartial: false });
    expect(session.models).toEqual(['gpt-fixture']);
    expect(detail?.phases.map(({ model, startAt, endAt, tokens }) => [model, startAt, endAt, tokens.total])).toEqual([
      ['gpt-fixture', at(1), at(7), 138],
    ]);
    expect(detail?.turns.map(({ model, tokens }) => [model, tokens.total])).toEqual([['gpt-fixture', 138]]);
    expect(projection?.tokens?.total).toBe(138);
  });

  test('a response model recorded before the context prices only that response', () => {
    const { session, detail } = read(
      sessionMeta,
      started(1),
      event(2, 'token_usage_record', { ...response, model: 'gpt-5.4' }),
      event(3, 'compacted', { compaction_response_id: 'summary' }),
      event(4, 'turn_context', { turn_id: 'own', model: 'gpt-5.2' }),
      count(6, usage(100, 60, 20)),
      completed(7),
    );
    expect(session.model).toBe('gpt-5.2');
    expect(detail?.turns.map(({ model, tokens }) => [model, tokens.total])).toEqual([['gpt-5.2', 138]]);
    expect(detail?.phases.map(({ model, startAt, endAt, tokens }) => [model, startAt, endAt, tokens.total])).toEqual([
      ['gpt-5.4', at(1), at(4), 18],
      ['gpt-5.2', at(4), at(7), 120],
    ]);
  });

  test.each([
    { name: 'closed', end: [completed(9, 'manual')], partial: false, endedAt: at(9) },
    { name: 'still open', end: [], partial: true, endedAt: at(7) },
  ])('a manual compaction turn without any context is a round of its own ($name)', ({ end, partial, endedAt }) => {
    const manual = { ...response, turn_id: 'manual', response_id: 'manual-summary' };
    const { session, detail, projection } = read(
      sessionMeta,
      started(1),
      turnContext('own', 2),
      count(3, usage(100, 60, 20)),
      completed(4),
      started(6, 'manual'),
      event(7, 'token_usage_record', manual),
      event(8, 'compacted', { compaction_response_id: 'manual-summary' }),
      event(8, 'token_usage_record', manual),
      event(8, 'compacted', { compaction_response_id: 'manual-summary' }),
      ...end,
    );
    expect(session).toMatchObject({ turns: 2, tin: 45, tcr: 70, tout: 23, reportPartial: partial });
    expect(session.models).toEqual(['gpt-fixture']);
    expect(detail?.turns.map(({ model, startAt, endAt, tokens }) => [model, startAt, endAt, tokens.total])).toEqual([
      ['gpt-fixture', at(1), at(4), 120],
      ['gpt-fixture', at(6), endedAt, 18],
    ]);
    expect(detail?.phases.map(({ model, tokens }) => [model, tokens.total])).toEqual([['gpt-fixture', 138]]);
    expect(projection?.tokens?.total).toBe(138);
    expect(detail?.endedAt).toBe(endedAt);
  });

  /** A closed turn that records no context: only its compaction says which model it used, when it says so. */
  const manualTurn = (turnId: string, second: number, model?: string, end = [completed(second + 3, turnId)]) => [
    started(second, turnId),
    event(second + 1, 'token_usage_record', {
      ...response,
      turn_id: turnId,
      response_id: `${turnId}-summary`,
      ...(model === undefined ? {} : { model }),
    }),
    event(second + 2, 'compacted', { compaction_response_id: `${turnId}-summary` }),
    ...end,
  ];
  const contextTurn = (turnId: string, second: number, model: string, tokens: ReturnType<typeof usage>) => [
    started(second, turnId),
    event(second + 1, 'turn_context', { turn_id: turnId, model, effort: 'high' }),
    count(second + 2, tokens, usage(100, 60, 20)),
    completed(second + 3, turnId),
  ];
  /** What the report row and the drawer say of each model and each round. */
  const attribution = ({ detail, projection }: ReturnType<typeof read>) => ({
    segments: projection?.modelSegments?.map(({ model, tokens }) => [model, tokens.total]),
    turns: detail?.turns.map(({ effort, effortKind, model, tokens }) => [model, effort, effortKind, tokens.total]),
  });
  const costOf = (parts: readonly { readonly cost: number | null }[] | undefined): number =>
    parts?.reduce((sum, { cost }) => sum + (cost ?? Number.NaN), 0) ?? Number.NaN;

  test.each([
    { name: 'its response names', named: 'gpt-5.4', shown: 'gpt-5.4', open: false },
    { name: 'its response names, still open', named: 'gpt-5.4', shown: 'gpt-5.4', open: true },
    { name: 'in effect when its response names none', named: undefined, shown: 'gpt-5.2', open: false },
  ])('a manual compaction turn shows the model $name, and no recorded effort', ({ named, shown, open }) => {
    const result = read(
      sessionMeta,
      ...contextTurn('own', 1, 'gpt-5.2', usage(100, 60, 20)),
      ...manualTurn('manual', 6, named, open ? [] : undefined),
    );
    expect(attribution(result).turns).toEqual([
      ['gpt-5.2', 'high', 'recorded', 120],
      [shown, null, 'default', 18],
    ]);
    expect(result.detail?.phases.map(({ effort, model, tokens }) => [model, effort, tokens.total])).toEqual([
      ['gpt-5.2', 'high', 120],
      [shown, null, 18],
    ]);
    expect(costOf(result.detail?.turns)).toBeCloseTo(costOf(result.detail?.phases), 10);
  });

  const beforeAnyModel = manualTurn('manual', 1);
  test.each<{ lines: string[]; models: string[]; name: string; segments: (number | string)[][]; shown: string }>([
    {
      name: 'the context of a later turn',
      lines: [
        ...beforeAnyModel,
        ...contextTurn('small', 6, 'gpt-5.2', usage(100, 60, 20)),
        ...contextTurn('large', 11, 'gpt-5.4', usage(200, 120, 40)),
        ...contextTurn('larger', 16, 'gpt-5.4', usage(300, 180, 60)),
      ],
      models: ['gpt-5.2', 'gpt-5.4'],
      segments: [
        ['gpt-5.2', 138],
        ['gpt-5.4', 240],
      ],
      shown: 'gpt-5.2',
    },
    {
      name: 'a later compaction',
      lines: [...beforeAnyModel, ...manualTurn('next', 6, 'gpt-5.4')],
      models: ['gpt-5.4'],
      segments: [['gpt-5.4', 36]],
      shown: 'gpt-5.4',
    },
    {
      name: 'the context of a turn opened while it was still running',
      lines: [
        ...manualTurn('manual', 1, undefined, []),
        ...contextTurn('own', 4, 'gpt-5.2', usage(100, 60, 20)),
        completed(9, 'manual'),
      ],
      models: ['gpt-5.2'],
      segments: [['gpt-5.2', 138]],
      shown: 'gpt-5.2',
    },
    {
      name: 'nothing, so the session stays unnamed',
      lines: beforeAnyModel,
      models: ['codex'],
      segments: [['codex', 18]],
      shown: 'codex',
    },
  ])('a compaction recorded before any model takes the one named next: $name', ({ lines, models, segments, shown }) => {
    const result = read(sessionMeta, ...lines);
    expect(result.session.models).toEqual(models);
    expect(attribution(result).segments).toEqual(segments);
    expect(attribution(result).turns?.[0]).toEqual([shown, null, 'default', 18]);
    expect(result.session.hasTokenUsage).toBe(true);
    if (shown !== 'codex') {
      expect(costOf(result.detail?.turns)).toBeCloseTo(costOf(result.detail?.phases), 10);
    }
  });

  test('a compaction named only by an earlier one takes that model, and a fork ignores the models it copied', () => {
    const named = read(sessionMeta, ...manualTurn('first', 1, 'gpt-5.4'), ...manualTurn('second', 6));
    expect(attribution(named)).toEqual({
      segments: [['gpt-5.4', 36]],
      turns: [
        ['gpt-5.4', null, 'default', 18],
        ['gpt-5.4', null, 'default', 18],
      ],
    });

    const forked = read(
      event(0, 'session_meta', { id: response.thread_id, forked_from_id: 'root', timestamp: at(0) }),
      started(0, 'copied', -50),
      event(0, 'turn_context', { turn_id: 'copied', model: 'gpt-5.4', effort: 'low' }),
      completed(0, 'copied'),
      ...beforeAnyModel,
      ...contextTurn('own', 6, 'gpt-5.2', usage(100, 60, 20)),
    );
    expect(attribution(forked)).toEqual({
      segments: [['gpt-5.2', 138]],
      turns: [
        ['gpt-5.2', null, 'default', 18],
        ['gpt-5.2', 'high', 'recorded', 120],
      ],
    });
  });

  test('a context whose turn lost its start still names the compaction recorded before it', () => {
    const second = (value: number) => Date.parse(at(value)) / 1000;
    const child = read(
      event(0, 'session_meta', { id: response.thread_id, forked_from_id: 'root', timestamp: at(0) }),
      ...beforeAnyModel,
      event(6, 'turn_context', { turn_id: 'paged', model: 'gpt-5.2', effort: 'high' }),
      count(7, usage(100, 60, 20)),
      event(8, 'event_msg', {
        type: 'task_complete',
        turn_id: 'paged',
        started_at: second(5),
        completed_at: second(8),
      }),
      ...contextTurn('own', 10, 'gpt-5.4', usage(200, 120, 40)),
    );
    expect(attribution(child)).toEqual({
      segments: [
        ['gpt-5.2', 138],
        ['gpt-5.4', 120],
      ],
      turns: [
        ['gpt-5.2', null, 'default', 18],
        ['gpt-5.4', 'high', 'recorded', 120],
      ],
    });
  });

  test('a manual compaction leaves no phase for a model it did not use and keeps the counters outside tasks', () => {
    const { session, detail } = read(
      sessionMeta,
      count(0, usage(100, 60, 20)),
      started(1),
      event(2, 'token_usage_record', { ...response, model: 'gpt-5.4' }),
      event(3, 'compacted', { compaction_response_id: 'summary' }),
      count(4, usage(100, 60, 20)),
      completed(5),
      started(8, 'next'),
      turnContext('next', 9),
      completed(10, 'next'),
    );
    expect(session).toMatchObject({ turns: 2, tin: 45, tcr: 70, tout: 23 });
    expect(detail?.phases.map(({ model, startAt, endAt, tokens }) => [model, startAt, endAt, tokens.total])).toEqual([
      ['gpt-5.4', at(1), at(9), 18],
      ['gpt-fixture', at(8), at(10), 0],
    ]);
  });

  test('never counts, before a context, a response the task cannot prove it owns', () => {
    const forked = event(0, 'session_meta', { id: response.thread_id, forked_from_id: 'root', timestamp: at(0) });
    const early = (record: Record<string, unknown>) => [
      event(4, 'token_usage_record', record),
      event(5, 'compacted', { compaction_response_id: 'summary' }),
    ];
    const cases = {
      foreignThread: [sessionMeta, started(1), ...early({ ...response, thread_id: 'foreign' })],
      forkedStart: [forked, started(3, 'own', -50), ...early(response)],
      importedReplay: [sessionMeta, started(3, 'own', -50), ...early(response)],
      outOfWindow: [sessionMeta, started(5), ...early(response)],
      // A start with no recorded time is dated by its own line: a copied task then looks like a live one.
      startNotRecorded: [sessionMeta, taskStarted('own', 1), ...early(response)],
    };
    for (const [name, lines] of Object.entries(cases)) {
      const { session } = read(...lines, turnContext('own', 6), completed(7));
      expect([name, session.tin + session.tcr + session.tout, session.hasTokenUsage]).toEqual([name, 0, false]);
      const withoutContext = read(...lines, completed(7)).session;
      expect([name, withoutContext.turns, withoutContext.hasTokenUsage]).toEqual([name, 0, false]);
    }
  });

  test('keeps a compaction held by a task that restarts or outlives the open-task capacity', () => {
    const early = [
      event(1, 'token_usage_record', response),
      event(2, 'compacted', { compaction_response_id: 'summary' }),
    ];
    const restarted = read(sessionMeta, started(1), ...early, started(1), turnContext('own', 3), completed(4));
    expect(restarted.session).toMatchObject({ turns: 1, tin: 5, tcr: 10, tout: 3 });

    const crowd = Array.from({ length: MAX_OPEN_TASKS }, (_, index) => started(2, `crowd-${index}`));
    const crowded = read(sessionMeta, started(1), ...early, ...crowd, turnContext('own', 3), completed(4));
    expect(crowded.session).toMatchObject({ turns: 1, tin: 5, tcr: 10, tout: 3 });
  });

  test('a child owns its own response even when session_id names the parent, and never inherits a copied summary', () => {
    const { session, detail, projection } = read(
      event(0, 'session_meta', { id: response.thread_id, forked_from_id: 'root', timestamp: at(0) }),
      compacted,
      event(1, 'event_msg', { type: 'task_started', turn_id: 'own', started_at: Date.parse(at(0)) / 1000 - 50 }),
      turnContext('own', 1),
      summary,
      compacted,
      event(2, 'event_msg', { type: 'task_started', turn_id: 'own', started_at: Date.parse(at(2)) / 1000 }),
      turnContext('own', 3),
      summary,
      compacted,
    );
    expect(session).toMatchObject({ turns: 1, tin: 5, tcr: 10, tout: 3, hasTokenUsage: true });
    expect(detail?.turns[0]?.tokens.total).toBe(18);
    expect(projection?.tokens?.total).toBe(18);
    expect(detail?.endedAt).toBe(at(4));
  });

  test('does not count ordinary, unpaired, foreign or unmatched responses', () => {
    const { session } = read(
      ...start,
      compacted,
      summary,
      count(5, response.usage),
      compacted,
      summary,
      event(6, 'compacted', { compaction_response_id: 'other' }),
      event(4, 'token_usage_record', { ...response, thread_id: 'foreign' }),
      compacted,
      event(4, 'token_usage_record', { ...response, turn_id: 'unrelated' }),
      compacted,
      summary,
    );
    expect(session).toMatchObject({ tin: 5, tcr: 10, tout: 3, rejectedMetricRecords: 0 });
  });

  test('a response model prices only that response and leaves the turn context in effect', () => {
    const { projection, detail } = read(
      sessionMeta,
      taskStarted('own', 1),
      event(2, 'turn_context', { turn_id: 'own', model: 'gpt-5.2', effort: 'high' }),
      event(4, 'token_usage_record', { ...response, model: 'gpt-5.4' }),
      compacted,
      count(6, usage(100, 60, 20)),
      event(7, 'event_msg', { type: 'task_complete', turn_id: 'own' }),
    );
    expect(projection?.modelSegments?.map(({ model, tokens }) => [model, tokens.total])).toEqual([
      ['gpt-5.2', 120],
      ['gpt-5.4', 18],
    ]);
    expect(detail?.turns[0]?.model).toBe('gpt-5.2');
    expect(detail?.phases.map((phase) => [phase.model, phase.startAt, phase.endAt])).toEqual([
      ['gpt-5.2', at(1), at(4)],
      ['gpt-5.4', at(4), at(6)],
      ['gpt-5.2', at(6), at(7)],
    ]);
    expect(detail?.turns[0]?.costKind).toBe('approximate');
    expect(detail?.turns[0]?.cost).toBeCloseTo(
      detail?.phases.reduce((sum, phase) => sum + (phase.cost ?? 0), 0) ?? -1,
      10,
    );
  });

  test('keeps a legacy counter outside a native task alongside an independently attributed response', () => {
    const { session } = read(
      sessionMeta,
      count(0, usage(100, 60, 20)),
      taskStarted('own', 1),
      turnContext('own', 2),
      summary,
      compacted,
    );
    expect(session).toMatchObject({ tin: 45, tcr: 70, tout: 23, maxTotal: 120, turns: 1 });
  });

  test.each([
    { ...response, thread_id: 'foreign' },
    { ...response, usage: { ...response.usage, cache_write_input_tokens: 99 } },
    { ...response, model: 'gpt-5.4' },
  ])('a contradictory embedded record cannot confirm a response (%j)', (latest) => {
    const { session } = read(
      ...start,
      event(4, 'token_usage_record', { ...response, model: 'gpt-5.2' }),
      event(5, 'compacted', {
        compaction_response_id: 'summary',
        latest_token_usage_record: latest,
      }),
    );
    expect(session).toMatchObject({ hasTokenUsage: false, rejectedMetricRecords: 1, reportPartial: true });
  });

  const maximum = usage(Number.MAX_SAFE_INTEGER, 0, 0);
  const complete = event(7, 'event_msg', { type: 'task_complete', turn_id: 'own' });
  test.each([
    {
      name: 'contextual count followed by compaction',
      lines: [...start, count(3, maximum), summary, compacted, complete],
      kept: Number.MAX_SAFE_INTEGER,
      rejected: at(4),
    },
    {
      name: 'compaction followed by contextual count',
      lines: [...start, summary, compacted, count(6, maximum), complete],
      kept: 18,
      rejected: at(6),
    },
    {
      name: 'legacy count before the task',
      lines: [
        sessionMeta,
        count(0, maximum),
        taskStarted('own', 1),
        turnContext('own', 2),
        summary,
        compacted,
        complete,
      ],
      kept: 18,
      rejected: at(0),
    },
    {
      name: 'legacy count after the task',
      lines: [...start, summary, compacted, complete, count(8, maximum)],
      kept: 18,
      rejected: at(8),
    },
  ])('keeps the previous safe total on overflow: $name', ({ lines, kept, rejected }) => {
    const { session, detail, projection } = read(...lines);
    expect(session).toMatchObject({ reportPartial: true, rejectedMetricRecords: 1, lastRejectedMetricAt: rejected });
    expect(projection?.tokens?.total).toBe(kept);
    expect(projection?.tokens).toEqual(detail?.turns[0]?.tokens);
    expect(projection?.tokens).toEqual(detail?.phases[0]?.tokens);
  });

  test('bounds the deduplication set without forgetting earlier responses or counting the excess', () => {
    const parser = createCodexSessionParser();
    for (const line of start) {
      parser.visit(line);
    }
    const pair = (id: string) => {
      parser.visit(event(4, 'token_usage_record', { ...response, response_id: id }));
      parser.visit(event(5, 'compacted', { compaction_response_id: id }));
    };
    pair('x'.repeat(513));
    pair('x'.repeat(32_768));
    for (let index = 0; index < 4097; index++) {
      pair(`summary-${index}`);
    }
    pair('summary-0');
    expect(parser.finish().session).toMatchObject({
      tin: 4096 * 5,
      tcr: 4096 * 10,
      tout: 4096 * 3,
      rejectedMetricRecords: 3,
      reportPartial: true,
    });
  });

  test('leaves ordinary responses and stand-alone replacement histories unparsed', () => {
    const parser = createCodexSessionParser();
    const skipped = event(6, 'compacted', { replacement_history: [{ role: 'user', content: 'copy' }] });
    for (const line of [...start, summary, count(5, response.usage), skipped]) {
      parser.visit(line);
    }
    expect(parser.finish()).toMatchObject({ parsedLines: 4, skippedLines: 2, session: { turns: 1, tout: 3 } });
  });

  test.each([
    null,
    usage(15, 16, 3),
    usage(1.5, 0, 4),
    { ...response.usage, total_tokens: 999 },
    { ...response.usage, cache_write_input_tokens: 1 },
  ])('rejects invalid response counters without accepting their cumulative substitutes (%j)', (invalid) => {
    const { session } = read(...start, event(4, 'token_usage_record', { ...response, usage: invalid }), compacted);
    expect(session).toMatchObject({
      tin: 0,
      tcr: 0,
      tout: 0,
      hasTokenUsage: false,
      rejectedMetricRecords: 1,
      lastRejectedMetricAt: at(4),
      reportPartial: true,
    });
  });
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
