import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import {
  CLAUDE_SYNTHETIC_MODEL,
  extractClaudeSkillObservations,
  MAX_CLAUDE_RECORDS,
  MAX_CLAUDE_SOURCE_PATHS,
  parseClaudeSessionFacts,
  parseClaudeTranscript,
} from '@ai-usage/local-machine/claude-session-facts';
import { approxCost, priceFor } from '@ai-usage/report-core/pricing';
import { normalizeSessionVcsRepository } from '@ai-usage/report-core/session-vcs';

const event = (value: Record<string, unknown>): Record<string, unknown> => value;

describe('parseClaudeSessionFacts', () => {
  test('counts the final streamed output once across report, models, phases, and turns', async () => {
    const jsonl = await Bun.file(new URL('./test-fixtures/claude-streamed-usage.jsonl', import.meta.url)).text();
    const facts = parseClaudeSessionFacts({
      records: jsonl
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
      repository: null,
      sourceSessionId: 'streamed-usage',
    });
    const tokens = { cacheRead: 5, cacheWrite: 6, input: 16, output: 13, total: 40 };
    expect(facts?.report.tokens).toEqual({ cr: 5, cw: 6, in: 16, out: 13 });
    expect(facts?.projection).toMatchObject({ calls: 2, tokens, tools: 0, turns: 1 });
    expect(facts?.report.rejectedMetricRecords).toBe(0);
    expect(facts?.report.modelSegments).toEqual([
      expect.objectContaining({ model: 'claude-sonnet-4-6', tokIn: 10, tokOut: 9, tokCr: 3, tokCw: 5 }),
      expect.objectContaining({ model: 'claude-opus-4-1', tokIn: 6, tokOut: 4, tokCr: 2, tokCw: 1 }),
    ]);
    expect(facts?.projection.modelSegments).toEqual([
      { model: 'claude-opus-4-1', tokens: { cacheRead: 2, cacheWrite: 1, input: 6, output: 4, total: 13 } },
      { model: 'claude-sonnet-4-6', tokens: { cacheRead: 3, cacheWrite: 5, input: 10, output: 9, total: 27 } },
    ]);
    expect(facts?.detailFacts.phases.map((phase) => phase.tokens.output)).toEqual([9, 4]);
    expect(facts?.detailFacts.turns).toHaveLength(1);
    expect(facts?.detailFacts.turns[0]).toMatchObject({ calls: 2, tokens });
    expect(facts?.detailFacts.turns[0]?.cost).toBeCloseTo(
      approxCost(priceFor('claude-sonnet-4-6').rates, { cr: 3, cw: 5, in: 10, out: 9 }) +
        approxCost(priceFor('claude-opus-4-1').rates, { cr: 2, cw: 1, in: 6, out: 4 }),
      12,
    );
  });

  test.each([
    { outputs: [2, 9, 4], output: 9, rejected: 0 },
    { outputs: [-1, 2, 9], output: 9, rejected: 1 },
    { outputs: [2, -1, 9], output: 9, rejected: 1 },
    { outputs: [2, 9, Number.MAX_SAFE_INTEGER], output: 9, rejected: 1 },
  ])('retains valid streamed maxima and rejects invalid metrics: $outputs', ({ outputs, output, rejected }) => {
    const facts = parseClaudeSessionFacts({
      records: outputs.map((outputTokens, index) => ({
        type: 'assistant',
        timestamp: `2026-07-01T08:00:0${index}.000Z`,
        message: { id: 'message', usage: { input_tokens: 10, output_tokens: outputTokens } },
      })),
      repository: null,
      sourceSessionId: 'streamed-usage',
    });
    expect(facts?.report.tokens).toEqual({ cr: 0, cw: 0, in: 10, out: output });
    expect(facts?.report.calls).toBe(1);
    expect(facts?.report.rejectedMetricRecords).toBe(rejected);
  });

  test('preserves first input/cache fields and rejects an unsafe merged total', () => {
    const facts = parseClaudeSessionFacts({
      records: [
        { input_tokens: 10, cache_read_input_tokens: 3, cache_creation_input_tokens: 5, output_tokens: 2 },
        { input_tokens: 100, cache_read_input_tokens: 30, cache_creation_input_tokens: 50, output_tokens: 9 },
        { output_tokens: Number.MAX_SAFE_INTEGER },
      ].map((usage, index) => ({
        type: 'assistant',
        timestamp: `2026-07-01T08:00:0${index}.000Z`,
        message: { id: 'message', usage },
      })),
      repository: null,
      sourceSessionId: 'streamed-usage',
    });
    expect(facts?.projection.tokens).toEqual({ cacheRead: 3, cacheWrite: 5, input: 10, output: 9, total: 27 });
    expect(facts?.report.rejectedMetricRecords).toBe(1);
  });

  const streamedBlock = (
    uuid: string,
    parentUuid: string,
    second: number,
    content: unknown[],
    usage: Record<string, unknown> | undefined = { input_tokens: 10, output_tokens: 2 },
  ): Record<string, unknown> =>
    event({
      type: 'assistant',
      timestamp: `2026-07-01T08:00:${String(second).padStart(2, '0')}.000Z`,
      uuid,
      parentUuid,
      requestId: 'request-1',
      message: { id: 'message-1', model: 'claude-sonnet-4-6', content, ...(usage ? { usage } : {}) },
    });
  const streamedPrompt = event({
    type: 'user',
    timestamp: '2026-07-01T08:00:00.000Z',
    uuid: 'user-1',
    message: { role: 'user', content: 'Synthetic prompt' },
  });

  test('counts a tool_use streamed in a later content-block record of the same message', () => {
    const facts = parseClaudeSessionFacts({
      records: [
        streamedPrompt,
        streamedBlock('assistant-1', 'user-1', 1, [{ type: 'thinking', thinking: 'Synthetic thought' }]),
        streamedBlock('assistant-1-tool', 'assistant-1', 2, [
          { type: 'tool_use', id: 'toolu-read', name: 'Read', input: {} },
        ]),
      ],
      repository: null,
      sourceSessionId: 'streamed-tools',
    });
    expect(facts?.report).toMatchObject({ calls: 1, tools: 1 });
    expect(facts?.projection).toMatchObject({ calls: 1, tools: 1, turns: 1 });
    expect(facts?.detailFacts.turns).toEqual([expect.objectContaining({ calls: 1, tools: 1 })]);
  });

  test('adds later streamed tool uses once, whether replayed, id-less, or carried by invalid usage', () => {
    const facts = parseClaudeSessionFacts({
      records: [
        streamedPrompt,
        streamedBlock('assistant-1', 'user-1', 1, [{ type: 'text', text: 'Synthetic answer' }]),
        streamedBlock('assistant-1-tool', 'assistant-1', 2, [
          { type: 'tool_use', id: 'toolu-read', name: 'Read', input: {} },
        ]),
        // A replayed record repeats an id already counted.
        streamedBlock('assistant-1-replay', 'assistant-1-tool', 3, [
          { type: 'tool_use', id: 'toolu-read', name: 'Read', input: {} },
        ]),
        // An id-less block in a later record cannot be told apart from a replay.
        streamedBlock('assistant-1-anonymous', 'assistant-1-replay', 4, [{ type: 'tool_use', name: 'Read' }]),
        // The tool use is real even when this record's usage is rejected or absent.
        streamedBlock(
          'assistant-1-invalid',
          'assistant-1-anonymous',
          5,
          [{ type: 'tool_use', id: 'toolu-grep', name: 'Grep', input: {} }],
          { input_tokens: 10, output_tokens: -1 },
        ),
        streamedBlock(
          'assistant-1-unmetered',
          'assistant-1-invalid',
          6,
          [{ type: 'tool_use', id: 'toolu-glob', name: 'Glob', input: {} }],
          undefined,
        ),
      ],
      repository: null,
      sourceSessionId: 'streamed-tools',
    });
    expect(facts?.projection).toMatchObject({ calls: 1, tools: 3, turns: 1 });
    expect(facts?.projection.tokens).toEqual({ cacheRead: 0, cacheWrite: 0, input: 10, output: 2, total: 12 });
    expect(facts?.report.rejectedMetricRecords).toBe(1);
    expect(facts?.detailFacts.turns).toEqual([expect.objectContaining({ calls: 1, tools: 3 })]);
  });

  test('anchors a later streamed launch and its result to the round that counts the tool', () => {
    const facts = parseClaudeSessionFacts({
      isAgentFile: false,
      records: [
        streamedPrompt,
        streamedBlock('assistant-1', 'user-1', 1, [{ type: 'thinking', thinking: 'Synthetic thought' }]),
        // Its parent chain is broken, so only the shared message identity ties
        // this record to the round of the first observation.
        streamedBlock('assistant-1-tool', 'missing-parent', 2, [
          { type: 'tool_use', id: 'toolu-spawn', name: 'Task', input: { description: 'Synthetic launch' } },
        ]),
        event({
          type: 'user',
          timestamp: '2026-07-01T08:00:30.000Z',
          uuid: 'result-1',
          parentUuid: 'assistant-1-tool',
          toolUseResult: { agentId: 'synthetic-agent' },
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 'toolu-spawn', content: 'launched' }],
          },
        }),
        event({
          type: 'system',
          subtype: 'turn_duration',
          timestamp: '2026-07-01T08:00:31.000Z',
          parentUuid: 'result-1',
          durationMs: 31_000,
        }),
      ],
      repository: null,
      sourceSessionId: 'streamed-launch',
    });
    expect(facts?.detailFacts.turns).toEqual([
      expect.objectContaining({
        durationMs: 31_000,
        endAt: '2026-07-01T08:00:31.000Z',
        index: 0,
        timingStatus: 'recorded',
        tools: 1,
      }),
    ]);
    expect(facts?.detailFacts.interactions).toEqual([
      expect.objectContaining({ toolUseId: 'toolu-spawn', turnIndex: 0 }),
    ]);
    expect(facts?.detailFacts.children).toEqual([expect.objectContaining({ spawnTurnIndex: 0 })]);
  });

  test('owns prompt graph, duplicate usage, model attribution, timing, tools, and VCS facts', () => {
    const repository = normalizeSessionVcsRepository('git@github.com:fixture/project.git', 'local-derived');
    const facts = parseClaudeSessionFacts({
      isAgentFile: false,
      records: [
        event({
          type: 'user',
          timestamp: '2026-07-01T08:00:00.000Z',
          uuid: 'user-1',
          cwd: '/work/project',
          gitBranch: 'main',
          message: { role: 'user', content: [{ type: 'text', text: 'private prompt' }] },
        }),
        event({
          type: 'assistant',
          timestamp: '2026-07-01T08:01:00.000Z',
          uuid: 'assistant-1',
          parentUuid: 'user-1',
          requestId: 'request-1',
          gitBranch: 'main',
          message: {
            id: 'message-1',
            model: 'claude-sonnet-4-6',
            content: [{ type: 'tool_use', name: 'Read' }],
            usage: { input_tokens: 10, output_tokens: 4, cache_read_input_tokens: 3 },
          },
        }),
        event({
          type: 'assistant',
          timestamp: '2026-07-01T08:01:00.000Z',
          uuid: 'assistant-1-copy',
          parentUuid: 'user-1',
          requestId: 'request-1',
          message: {
            id: 'message-1',
            model: 'claude-sonnet-4-6',
            content: [{ type: 'tool_use', name: 'Read' }],
            usage: { input_tokens: 10, output_tokens: 4, cache_read_input_tokens: 3 },
          },
        }),
        event({
          type: 'user',
          timestamp: '2026-07-01T08:01:10.000Z',
          uuid: 'tool-result',
          parentUuid: 'assistant-1',
          message: { role: 'user', content: [{ type: 'tool_result', content: 'not a prompt' }] },
        }),
        event({
          type: 'assistant',
          timestamp: '2026-07-01T08:01:20.000Z',
          uuid: 'assistant-2',
          parentUuid: 'tool-result',
          requestId: 'request-2',
          gitBranch: 'topic/a',
          message: {
            id: 'message-2',
            model: 'claude-opus-4-1',
            content: [{ type: 'text', text: 'assistant text must not escape' }],
            usage: { input_tokens: 8, output_tokens: 2, cache_creation_input_tokens: 1 },
          },
        }),
        event({
          type: 'system',
          subtype: 'turn_duration',
          timestamp: '2026-07-01T08:01:30.000Z',
          parentUuid: 'assistant-2',
          durationMs: 60_000,
        }),
        event({
          type: 'pr-link',
          timestamp: '2026-07-01T08:01:31.000Z',
          prUrl: 'https://github.com/fixture/project/pull/27',
          prNumber: 27,
          prRepository: 'fixture/project',
        }),
      ],
      repository,
      sourceSessionId: 'session-1',
    });

    expect(facts).not.toBeNull();
    expect(facts?.projection).toMatchObject({ calls: 2, tools: 1, turns: 1 });
    expect(facts?.projection.tokens).toEqual({ cacheRead: 3, cacheWrite: 1, input: 18, output: 6, total: 28 });
    expect(facts?.detailFacts.prompts.map(({ text }) => text)).toEqual(['private prompt']);
    expect(facts?.report.name).toBe('claude session-');
    expect(JSON.stringify(facts?.report)).not.toContain('private prompt');
    expect(facts?.detailFacts.turns).toHaveLength(1);
    expect(facts?.detailFacts.turns[0]).toMatchObject({
      durationMs: 60_000,
      index: 0,
      timingStatus: 'recorded',
      tools: 1,
    });
    expect(facts?.detailFacts.durationStatus).toBe('recorded');
    expect(facts?.source.vcs?.branches.map(({ name }) => name)).toEqual(['main', 'topic/a']);
    expect(facts?.source.vcs?.pullRequests).toEqual([
      {
        number: 27,
        observedAt: '2026-07-01T08:01:31.000Z',
        provenance: 'session-pr-link',
        repository: 'fixture/project',
        url: 'https://github.com/fixture/project/pull/27',
      },
    ]);
    expect(JSON.stringify(facts)).not.toContain('assistant text must not escape');
  });

  test('represents mixed and absent timings honestly while retaining unattributed metrics', () => {
    const mixed = parseClaudeSessionFacts({
      isAgentFile: false,
      records: [
        event({
          type: 'user',
          timestamp: '2026-07-01T09:00:00.000Z',
          uuid: 'user-1',
          message: { content: 'first' },
        }),
        event({
          type: 'assistant',
          timestamp: '2026-07-01T09:00:10.000Z',
          uuid: 'assistant-1',
          parentUuid: 'user-1',
          requestId: 'one',
          message: { id: 'one', model: 'claude-a', usage: { input_tokens: 2, output_tokens: 1 } },
        }),
        event({
          type: 'system',
          subtype: 'turn_duration',
          timestamp: '2026-07-01T09:00:10.000Z',
          parentUuid: 'assistant-1',
          durationMs: 5000,
        }),
        event({
          type: 'user',
          timestamp: '2026-07-01T09:01:00.000Z',
          uuid: 'user-2',
          message: { content: 'second' },
        }),
        event({
          type: 'assistant',
          timestamp: '2026-07-01T09:02:00.000Z',
          uuid: 'assistant-2',
          parentUuid: 'missing-parent',
          requestId: 'two',
          message: { id: 'two', model: 'claude-b', usage: { input_tokens: 4, output_tokens: 2 } },
        }),
      ],
      repository: null,
      sourceSessionId: 'mixed',
    });
    expect(mixed?.detailFacts.durationStatus).toBe('partial');
    expect(mixed?.detailFacts.turns.some(({ timingStatus }) => timingStatus === 'unavailable')).toBe(true);
    expect(mixed?.detailFacts.turnsStatus).toBe('partial');
    expect(mixed?.projection.tokens?.total).toBe(9);

    const unavailable = parseClaudeSessionFacts({
      isAgentFile: false,
      records: [
        event({ type: 'user', timestamp: '2026-07-01T10:00:00.000Z', uuid: 'u', message: { content: 'prompt' } }),
        event({
          type: 'assistant',
          timestamp: '2026-07-01T10:00:01.000Z',
          parentUuid: 'u',
          requestId: 'r',
          message: { id: 'm', model: 'claude-a', usage: { input_tokens: 1, output_tokens: 1 } },
        }),
      ],
      repository: null,
      sourceSessionId: 'untimed',
    });
    expect(unavailable?.detailFacts).toMatchObject({
      activeDurationMs: null,
      durationStatus: 'unavailable',
      idleDurationMs: null,
    });
    expect(unavailable?.detailFacts.turns[0]).toMatchObject({
      durationMs: null,
      intervals: [],
      timingStatus: 'unavailable',
    });
  });

  test('rejects malformed metrics and unsafe VCS facts without losing valid neighbors', () => {
    const facts = parseClaudeSessionFacts({
      isAgentFile: true,
      records: [
        event({ type: 'user', timestamp: '2026-07-01T11:00:00.000Z', sessionId: 'root', message: { content: 'go' } }),
        event({
          type: 'assistant',
          timestamp: '2026-07-01T11:00:01.000Z',
          requestId: 'bad',
          message: { id: 'bad', usage: { input_tokens: -1 } },
        }),
        event({
          type: 'assistant',
          timestamp: '2026-07-01T11:00:02.000Z',
          requestId: 'good',
          message: { id: 'good', model: 'claude-a', usage: { input_tokens: 3, output_tokens: 2 } },
        }),
        event({ type: 'pr-link', timestamp: '2026-07-01T11:00:03.000Z', prUrl: 'javascript:secret' }),
      ],
      repository: null,
      sourceSessionId: 'agent-child',
    });
    expect(facts?.report.rejectedMetricRecords).toBe(1);
    expect(facts?.projection.tokens?.total).toBe(5);
    expect(facts?.source.parentSourceSessionId).toBe('root');
    expect(facts?.source.vcs?.partial).toBe(true);
    expect(facts?.source.vcs?.pullRequests).toEqual([]);
  });

  test('unions overlapping recorded intervals and rejects outliers without inventing activity', () => {
    const baseRecords = [
      event({ type: 'user', timestamp: '2026-07-01T12:00:00.000Z', uuid: 'u', message: { content: 'go' } }),
      event({
        type: 'assistant',
        timestamp: '2026-07-01T12:00:05.000Z',
        uuid: 'a',
        parentUuid: 'u',
        requestId: 'r',
        message: { id: 'm', model: 'claude-a', usage: { input_tokens: 2, output_tokens: 1 } },
      }),
      event({
        type: 'system',
        subtype: 'turn_duration',
        timestamp: '2026-07-01T12:00:10.000Z',
        parentUuid: 'a',
        durationMs: 8000,
      }),
      event({
        type: 'system',
        subtype: 'turn_duration',
        timestamp: '2026-07-01T12:00:15.000Z',
        parentUuid: 'a',
        durationMs: 10_000,
      }),
    ];
    const overlapping = parseClaudeSessionFacts({
      isAgentFile: false,
      records: baseRecords,
      repository: null,
      sourceSessionId: 'overlap',
    });
    expect(overlapping?.detailFacts.activeDurationMs).toBe(13_000);
    expect(overlapping?.detailFacts.turns[0]?.durationMs).toBe(13_000);

    const outlier = parseClaudeSessionFacts({
      isAgentFile: false,
      records: [
        ...baseRecords,
        event({
          type: 'system',
          subtype: 'turn_duration',
          timestamp: '2026-07-01T12:00:16.000Z',
          parentUuid: 'a',
          durationMs: 60_000,
        }),
      ],
      repository: null,
      sourceSessionId: 'outlier',
    });
    expect(outlier?.projection.tokens?.total).toBe(3);
    expect(outlier?.detailFacts).toMatchObject({
      activeDurationMs: null,
      durationStatus: 'unavailable',
      idleDurationMs: null,
    });
  });

  test('treats zero timing and timing followed by later turn activity as unavailable', () => {
    const records = [
      event({
        type: 'user',
        timestamp: '2026-07-01T13:00:00.000Z',
        uuid: 'user',
        message: { content: 'Investigate timing closure' },
      }),
      event({
        type: 'assistant',
        timestamp: '2026-07-01T13:00:05.000Z',
        uuid: 'assistant-1',
        parentUuid: 'user',
        requestId: 'request-1',
        message: { id: 'message-1', model: 'claude-a', usage: { input_tokens: 1, output_tokens: 1 } },
      }),
      event({
        type: 'system',
        subtype: 'turn_duration',
        timestamp: '2026-07-01T13:00:10.000Z',
        parentUuid: 'assistant-1',
        durationMs: 5000,
      }),
      event({
        type: 'assistant',
        timestamp: '2026-07-01T13:00:20.000Z',
        uuid: 'assistant-2',
        parentUuid: 'assistant-1',
        requestId: 'request-2',
        message: { id: 'message-2', model: 'claude-a', usage: { input_tokens: 1, output_tokens: 1 } },
      }),
    ];
    const followedByActivity = parseClaudeSessionFacts({
      records,
      repository: null,
      sourceSessionId: 'later-activity',
    });
    const zeroTiming = parseClaudeSessionFacts({
      records: [
        ...records.slice(0, 2),
        event({
          type: 'system',
          subtype: 'turn_duration',
          timestamp: '2026-07-01T13:00:10.000Z',
          parentUuid: 'assistant-1',
          durationMs: 0,
        }),
      ],
      repository: null,
      sourceSessionId: 'zero-timing',
    });

    expect(followedByActivity?.detailFacts).toMatchObject({
      activeDurationMs: null,
      durationStatus: 'unavailable',
      idleDurationMs: null,
    });
    expect(zeroTiming?.detailFacts).toMatchObject({
      activeDurationMs: null,
      durationStatus: 'unavailable',
      idleDurationMs: null,
    });
  });

  test('isolates conflicting UUIDs instead of reparenting metrics to the last duplicate', () => {
    const facts = parseClaudeSessionFacts({
      records: [
        event({
          type: 'user',
          timestamp: '2026-07-01T14:00:00.000Z',
          uuid: 'user-1',
          message: { content: 'First eligible prompt' },
        }),
        event({
          type: 'system',
          timestamp: '2026-07-01T14:00:01.000Z',
          uuid: 'conflict',
          parentUuid: 'user-1',
        }),
        event({
          type: 'user',
          timestamp: '2026-07-01T14:00:02.000Z',
          uuid: 'user-2',
          message: { content: 'Second eligible prompt' },
        }),
        event({
          type: 'system',
          timestamp: '2026-07-01T14:00:03.000Z',
          uuid: 'conflict',
          parentUuid: 'user-2',
        }),
        event({
          type: 'assistant',
          timestamp: '2026-07-01T14:00:04.000Z',
          uuid: 'assistant',
          parentUuid: 'conflict',
          requestId: 'request',
          message: { id: 'message', model: 'claude-a', usage: { input_tokens: 1, output_tokens: 1 } },
        }),
      ],
      repository: null,
      sourceSessionId: 'conflicting-uuid',
    });

    const metricTurn = facts?.detailFacts.turns.find((turn) => turn.tokens.total === 2);
    expect(metricTurn?.promptIds).toEqual([]);
    expect(facts?.detailFacts.turnsStatus).toBe('partial');
  });

  test('does not attach branches from multiple cwd values to one repository', () => {
    const repository = normalizeSessionVcsRepository('https://github.com/second/repository.git', 'local-derived');
    const facts = parseClaudeSessionFacts({
      records: [
        event({
          type: 'user',
          timestamp: '2026-07-01T15:00:00.000Z',
          uuid: 'user-1',
          cwd: '/first/repository',
          gitBranch: 'first-branch',
          message: { content: 'Work in the first repository' },
        }),
        event({
          type: 'user',
          timestamp: '2026-07-01T15:01:00.000Z',
          uuid: 'user-2',
          cwd: '/second/repository',
          gitBranch: 'second-branch',
          message: { content: 'Work in the second repository' },
        }),
      ],
      repository,
      sourceSessionId: 'multiple-repositories',
    });

    expect(facts?.source.vcs?.partial).toBe(true);
    expect(facts?.source.vcs?.repository).toEqual(repository);
    expect(facts?.source.vcs?.branches.every(({ webUrl }) => webUrl === null)).toBe(true);
  });

  test('folders of one clone are not ambiguous when each resolves to the session repository', () => {
    const repository = normalizeSessionVcsRepository('git@github.com:owner/repository.git', 'local-derived');
    const records = [
      event({
        type: 'user',
        timestamp: '2026-07-01T15:00:00.000Z',
        uuid: 'user-1',
        cwd: '/clone',
        gitBranch: 'feat/one',
        message: { content: 'Start at the root' },
      }),
      event({
        type: 'user',
        timestamp: '2026-07-01T15:01:00.000Z',
        uuid: 'user-2',
        cwd: '/clone/packages/app',
        gitBranch: 'feat/one',
        message: { content: 'Continue in a package' },
      }),
    ];
    const same = parseClaudeSessionFacts({
      records,
      repository,
      sourcePathRepository: () => repository,
      sourceSessionId: 'one-clone',
    });
    expect(same?.source.vcs?.partial).toBe(false);
    expect(same?.source.vcs?.branches.map(({ name }) => name)).toEqual(['feat/one']);
    const other = normalizeSessionVcsRepository('git@github.com:owner/other.git', 'local-derived');
    const mixed = parseClaudeSessionFacts({
      records,
      repository,
      sourcePathRepository: (sourcePath) => (sourcePath === '/clone' ? repository : other),
      sourceSessionId: 'two-clones',
    });
    expect(mixed?.source.vcs?.partial).toBe(true);
  });

  describe('resolves the repository inside its one parse (plan 146 decision 5)', () => {
    const repository = normalizeSessionVcsRepository('git@github.com:owner/repository.git', 'local-derived');
    const other = normalizeSessionVcsRepository('git@github.com:owner/other.git', 'local-derived');
    const records = (secondFolder: string) => [
      event({
        type: 'user',
        timestamp: '2026-07-01T15:00:00.000Z',
        uuid: 'user-1',
        cwd: '/clone',
        gitBranch: 'feat/one',
        message: { content: 'Start at the root' },
      }),
      event({
        type: 'assistant',
        timestamp: '2026-07-01T15:00:30.000Z',
        uuid: 'assistant-1',
        parentUuid: 'user-1',
        requestId: 'request-1',
        cwd: '/clone',
        message: { id: 'message-1', model: 'claude-sonnet-4-6', usage: { input_tokens: 10, output_tokens: 2 } },
      }),
      event({
        type: 'user',
        timestamp: '2026-07-01T15:01:00.000Z',
        uuid: 'user-2',
        parentUuid: 'assistant-1',
        cwd: secondFolder,
        gitBranch: 'feat/one',
        message: { content: 'Continue elsewhere' },
      }),
    ];
    type Resolver = (sourcePath: string) => ReturnType<typeof normalizeSessionVcsRepository> | null;
    const oneClone: Resolver = (sourcePath) => (sourcePath.startsWith('/clone') ? repository : null);
    const resolvers: Record<string, Resolver> = {
      'every folder in one clone': oneClone,
      'the last folder in another clone': (sourcePath) => (sourcePath.startsWith('/clone') ? repository : other),
      'no folder in a clone': () => null,
    };

    afterEach(() => {
      setSystemTime();
    });

    test.each(['/clone/packages/app', '/elsewhere/app'])(
      'equals the two-step parse for every resolver, second folder %s',
      (secondFolder) => {
        setSystemTime(new Date('2026-07-02T00:00:00.000Z'));
        for (const resolve of Object.values(resolvers)) {
          const input = { records: records(secondFolder), sourceSessionId: 'one-parse' };
          const initial = parseClaudeSessionFacts({ ...input, repository: null });
          const resolved = initial?.source.sourcePath ? resolve(initial.source.sourcePath) : null;
          const twoStep = resolved
            ? parseClaudeSessionFacts({ ...input, repository: resolved, sourcePathRepository: resolve })
            : initial;
          const onePass = parseClaudeSessionFacts({ ...input, repository: null, sourcePathRepository: resolve });
          expect(onePass).not.toBeNull();
          expect(onePass).toEqual(twoStep);
        }
      },
    );

    test('takes the repository of the last recorded folder', () => {
      const facts = parseClaudeSessionFacts({
        records: records('/clone/packages/app'),
        repository: null,
        sourcePathRepository: oneClone,
        sourceSessionId: 'one-parse',
      });
      expect(facts?.source.vcs).toMatchObject({ partial: false, repository });
      const elsewhere = parseClaudeSessionFacts({
        records: records('/elsewhere/app'),
        repository: null,
        sourcePathRepository: oneClone,
        sourceSessionId: 'one-parse',
      });
      // The last folder lies in no clone: no repository, and the branch from two folders is partial.
      expect(elsewhere?.source.vcs).toMatchObject({ partial: true, repository: null });
    });
  });

  test('keeps one round per prompt across deep ancestry and broken chains, with observed bounds', () => {
    const records: Record<string, unknown>[] = [
      event({
        type: 'user',
        timestamp: '2026-08-17T10:00:00.000Z',
        uuid: 'prompt-1',
        promptId: 'recorded-prompt-1',
        message: { role: 'user', content: [{ type: 'text', text: 'Migrate every route' }] },
      }),
    ];
    // 150 alternating assistant/tool-result hops, far past the former 64-hop cap.
    let parent = 'prompt-1';
    for (let hop = 0; hop < 150; hop += 1) {
      const at = new Date(Date.parse('2026-08-17T10:00:00.000Z') + (hop + 1) * 10_000).toISOString();
      records.push(
        event({
          type: 'assistant',
          timestamp: at,
          uuid: `assistant-${hop}`,
          parentUuid: parent,
          requestId: `request-${hop}`,
          message: {
            id: `message-${hop}`,
            model: 'claude-sonnet-4-6',
            content: [{ type: 'tool_use', id: `toolu-${hop}`, name: 'Read', input: {} }],
            usage: { input_tokens: 5, output_tokens: 1 },
          },
        }),
        event({
          type: 'user',
          timestamp: at,
          uuid: `result-${hop}`,
          parentUuid: `assistant-${hop}`,
          promptId: 'recorded-prompt-1',
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu-${hop}`, content: 'ok' }] },
        }),
      );
      parent = `result-${hop}`;
    }
    // A record whose parent was dropped as oversized: only Claude's promptId stamp links it back.
    records.push(
      event({
        type: 'assistant',
        timestamp: '2026-08-17T10:30:00.000Z',
        uuid: 'assistant-orphan',
        parentUuid: 'dropped-oversized-record',
        requestId: 'request-orphan',
        message: {
          id: 'message-orphan',
          model: 'claude-sonnet-4-6',
          content: [{ type: 'text', text: 'done' }],
          usage: { input_tokens: 2, output_tokens: 2 },
        },
      }),
      event({
        type: 'user',
        timestamp: '2026-08-17T10:31:00.000Z',
        uuid: 'result-orphan',
        parentUuid: 'assistant-orphan',
        promptId: 'recorded-prompt-1',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu-x', content: 'late result' }] },
      }),
    );
    // The orphan assistant's own parent is missing, but its child tool result carries the stamp;
    // model the real transcript shape where the assistant's parent is the stamped tool result.
    const orphan = records.find((record) => record.uuid === 'assistant-orphan');
    if (orphan) {
      orphan.parentUuid = 'result-orphan-parent';
    }
    records.push(
      event({
        type: 'user',
        timestamp: '2026-08-17T10:29:00.000Z',
        uuid: 'result-orphan-parent',
        parentUuid: 'dropped-oversized-record',
        promptId: 'recorded-prompt-1',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu-w', content: 'earlier' }] },
      }),
    );

    const facts = parseClaudeSessionFacts({ isAgentFile: false, records, repository: null, sourceSessionId: 'deep' });
    expect(facts?.detailFacts.turns).toHaveLength(1);
    expect(facts?.detailFacts.turns[0]).toMatchObject({
      calls: 151,
      costKind: 'approximate',
      endAt: '2026-08-17T10:31:00.000Z',
      promptIds: ['prompt-1'],
      startAt: '2026-08-17T10:00:00.000Z',
      timingStatus: 'unavailable',
      tools: 150,
    });
    expect(facts?.detailFacts.coverage.grouping.status).toBe('complete');
    expect(facts?.detailFacts.coverage.recordedTiming).toEqual({
      omittedCount: 1,
      reasons: ['timing-not-recorded'],
      status: 'unavailable',
    });
  });

  test('links sub-agents to the round that launched or messaged them, once per agent', () => {
    const facts = parseClaudeSessionFacts({
      agentMetas: [
        {
          agentId: 'agent-ae',
          agentType: 'codex:codex-rescue',
          description: 'Independent UI critique',
          parentAgentId: null,
          toolUseId: 'toolu-spawn',
          workflowRunId: null,
        },
        {
          agentId: 'agent-meta-only',
          agentType: 'Explore',
          description: 'Locate loaders',
          parentAgentId: null,
          toolUseId: 'toolu-lost',
          workflowRunId: null,
        },
        {
          agentId: 'agent-wf-1',
          agentType: 'workflow-subagent',
          description: null,
          parentAgentId: null,
          toolUseId: null,
          workflowRunId: 'wf_run',
        },
        {
          agentId: 'agent-wf-2',
          agentType: 'workflow-subagent',
          description: null,
          parentAgentId: null,
          toolUseId: null,
          workflowRunId: 'wf_run',
        },
      ],
      agentMetasUnreadable: 1,
      isAgentFile: false,
      records: [
        event({
          type: 'user',
          timestamp: '2026-08-17T10:00:00.000Z',
          uuid: 'prompt-1',
          message: { role: 'user', content: 'Start the migration' },
        }),
        event({
          type: 'assistant',
          timestamp: '2026-08-17T10:00:10.000Z',
          uuid: 'assistant-1',
          parentUuid: 'prompt-1',
          requestId: 'request-1',
          message: {
            id: 'message-1',
            model: 'claude-sonnet-4-6',
            content: [
              {
                type: 'tool_use',
                id: 'toolu-spawn',
                name: 'Agent',
                input: { description: 'Independent UI critique', subagent_type: 'codex:codex-rescue' },
              },
            ],
            usage: { input_tokens: 5, output_tokens: 1 },
          },
        }),
        event({
          type: 'user',
          timestamp: '2026-08-17T10:00:20.000Z',
          uuid: 'result-1',
          parentUuid: 'assistant-1',
          toolUseResult: { agentId: 'agent-ae', status: 'async_launched' },
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 'toolu-spawn', content: 'launched' }],
          },
        }),
        event({
          type: 'user',
          timestamp: '2026-08-17T11:00:00.000Z',
          uuid: 'prompt-2',
          message: { role: 'user', content: 'Ask the critic to go deeper' },
        }),
        event({
          type: 'assistant',
          timestamp: '2026-08-17T11:00:10.000Z',
          uuid: 'assistant-2',
          parentUuid: 'prompt-2',
          requestId: 'request-2',
          message: {
            id: 'message-2',
            model: 'claude-sonnet-4-6',
            content: [
              {
                type: 'tool_use',
                id: 'toolu-message',
                name: 'SendMessage',
                input: { to: 'agent-ae', summary: 'Go deeper' },
              },
              { type: 'tool_use', id: 'toolu-unanswered', name: 'Task', input: { description: 'Never answered' } },
              { type: 'tool_use', id: 'toolu-workflow', name: 'Workflow', input: { description: 'Audit in parallel' } },
            ],
            usage: { input_tokens: 5, output_tokens: 1 },
          },
        }),
        event({
          type: 'user',
          timestamp: '2026-08-17T11:00:20.000Z',
          uuid: 'result-workflow',
          parentUuid: 'assistant-2',
          toolUseResult: { runId: 'wf_run', status: 'async_launched' },
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 'toolu-workflow', content: 'started' }],
          },
        }),
      ],
      repository: null,
      sourceSessionId: 'links',
    });

    expect(facts?.detailFacts.children).toEqual([
      {
        agentType: 'codex:codex-rescue',
        evidence: 'claude-agent-link',
        label: 'Independent UI critique',
        sourceSessionId: 'agent-ae',
        spawnTurnIndex: 0,
      },
      {
        agentType: 'workflow-subagent',
        evidence: 'claude-agent-meta',
        label: null,
        sourceSessionId: 'agent-wf-1',
        spawnTurnIndex: 1,
      },
      {
        agentType: 'workflow-subagent',
        evidence: 'claude-agent-meta',
        label: null,
        sourceSessionId: 'agent-wf-2',
        spawnTurnIndex: 1,
      },
      {
        agentType: 'Explore',
        evidence: 'claude-agent-meta',
        label: 'Locate loaders',
        sourceSessionId: 'agent-meta-only',
        spawnTurnIndex: null,
      },
    ]);
    expect(facts?.detailFacts.interactions).toEqual([
      {
        at: '2026-08-17T10:00:10.000Z',
        childSourceSessionId: 'agent-ae',
        kind: 'spawn',
        label: 'Independent UI critique',
        toolUseId: 'toolu-spawn',
        turnIndex: 0,
      },
      {
        at: '2026-08-17T11:00:10.000Z',
        childSourceSessionId: 'agent-ae',
        kind: 'message',
        label: 'Go deeper',
        toolUseId: 'toolu-message',
        turnIndex: 1,
      },
      {
        at: '2026-08-17T11:00:10.000Z',
        childSourceSessionId: null,
        kind: 'spawn',
        label: 'Never answered',
        toolUseId: 'toolu-unanswered',
        turnIndex: 1,
      },
      {
        at: '2026-08-17T11:00:10.000Z',
        childSourceSessionId: null,
        kind: 'spawn',
        label: 'Audit in parallel',
        toolUseId: 'toolu-workflow',
        turnIndex: 1,
      },
    ]);
    expect(facts?.detailFacts.coverage.childDiscovery).toEqual({
      omittedCount: 2,
      reasons: ['child-result-missing', 'child-metadata-unreadable'],
      status: 'partial',
    });
    expect(facts?.detailFacts.coverage.interactionAttribution.status).toBe('complete');
    expect(facts?.detailFacts.turns[0]?.endAt).toBe('2026-08-17T10:00:20.000Z');
    expect(facts?.detailFacts.turns[1]?.endAt).toBe('2026-08-17T11:00:20.000Z');
    expect(JSON.stringify(facts?.report)).not.toContain('Independent UI critique');
  });

  test('tells a nested agent from a direct one and never turns a message recipient name into a child', () => {
    const siblingId = `a${'0'.repeat(16)}`;
    const agent = (agentId: string, parentAgentId: string | null, toolUseId: string) => ({
      agentId,
      agentType: 'Explore',
      description: null,
      parentAgentId,
      toolUseId,
      workflowRunId: null,
    });
    const message = (id: string, to: string) => ({ type: 'tool_use', id, name: 'SendMessage', input: { to } });
    const facts = parseClaudeSessionFacts({
      agentMetas: [agent('outer', null, 'toolu-outer'), agent('inner', 'outer', 'toolu-in-the-outer-transcript')],
      isAgentFile: false,
      records: [
        event({
          type: 'user',
          timestamp: '2026-08-17T10:00:00.000Z',
          uuid: 'prompt-1',
          message: { role: 'user', content: 'Go' },
        }),
        event({
          type: 'assistant',
          timestamp: '2026-08-17T10:00:10.000Z',
          uuid: 'assistant-1',
          parentUuid: 'prompt-1',
          requestId: 'request-1',
          message: {
            id: 'message-1',
            model: 'claude-sonnet-4-6',
            content: [
              { type: 'tool_use', id: 'toolu-outer', name: 'Agent', input: { description: 'Outer' } },
              message('toolu-known', 'outer'),
              message('toolu-sibling', siblingId),
              message('toolu-main', 'main'),
            ],
            usage: { input_tokens: 5, output_tokens: 1 },
          },
        }),
      ],
      repository: null,
      sourceSessionId: 'nested',
    });

    expect(
      facts?.detailFacts.children.map(({ evidence, sourceSessionId, spawnTurnIndex }) => [
        sourceSessionId,
        evidence,
        spawnTurnIndex,
      ]),
    ).toEqual([
      ['agent-outer', 'claude-agent-meta', 0],
      [`agent-${siblingId}`, 'claude-agent-link', null],
      ['agent-inner', 'claude-agent-parent', null],
    ]);
    expect(
      facts?.detailFacts.interactions.map(({ childSourceSessionId, toolUseId }) => [toolUseId, childSourceSessionId]),
    ).toEqual([
      ['toolu-outer', 'agent-outer'],
      ['toolu-known', 'agent-outer'],
      ['toolu-sibling', `agent-${siblingId}`],
      ['toolu-main', null],
    ]);
    expect(facts?.detailFacts.coverage.interactionAttribution).toEqual({
      omittedCount: 1,
      reasons: ['interaction-target-unknown'],
      status: 'partial',
    });
  });

  test('keeps prompt identities past the body budget so late rounds still group', () => {
    const records: Record<string, unknown>[] = [];
    const bigBody = 'x'.repeat(32 * 1024);
    for (let index = 0; index < 34; index += 1) {
      const at = new Date(Date.parse('2026-08-17T10:00:00.000Z') + index * 60_000);
      records.push(
        event({
          type: 'user',
          timestamp: at.toISOString(),
          uuid: `prompt-${index}`,
          message: { role: 'user', content: `${index} ${bigBody}` },
        }),
        event({
          type: 'assistant',
          timestamp: new Date(at.getTime() + 1000).toISOString(),
          uuid: `assistant-${index}`,
          parentUuid: `prompt-${index}`,
          requestId: `request-${index}`,
          message: {
            id: `message-${index}`,
            model: 'claude-sonnet-4-6',
            content: [{ type: 'text', text: 'ok' }],
            usage: { input_tokens: 1, output_tokens: 1 },
          },
        }),
      );
    }
    const facts = parseClaudeSessionFacts({ isAgentFile: false, records, repository: null, sourceSessionId: 'budget' });
    expect(facts?.detailFacts.prompts).toHaveLength(34);
    expect(facts?.detailFacts.turns).toHaveLength(34);
    expect(facts?.detailFacts.turns.every((turn) => turn.promptIds.length === 1)).toBe(true);
    const emptyBodies = facts?.detailFacts.prompts.filter(({ text }) => text.length === 0) ?? [];
    expect(emptyBodies.length).toBeGreaterThan(0);
    expect(emptyBodies.every(({ truncated }) => truncated)).toBe(true);
    expect(facts?.detailFacts.coverage.promptBodies).toMatchObject({
      reasons: ['prompt-body-budget'],
      status: 'partial',
    });
    expect(facts?.detailFacts.coverage.grouping.status).toBe('complete');
  });

  test('names child sessions the way the collector does and bounds link labels', () => {
    const facts = parseClaudeSessionFacts({
      agentMetas: [
        {
          agentId: 'a6331997c22b0d1fb',
          agentType: 'general-purpose',
          description: 'y'.repeat(300),
          parentAgentId: null,
          toolUseId: 'toolu-1',
          workflowRunId: null,
        },
      ],
      isAgentFile: false,
      records: [
        event({
          type: 'user',
          timestamp: '2026-08-17T10:00:00.000Z',
          uuid: 'prompt-1',
          message: { role: 'user', content: 'Go' },
        }),
        event({
          type: 'assistant',
          timestamp: '2026-08-17T10:00:10.000Z',
          uuid: 'assistant-1',
          parentUuid: 'prompt-1',
          requestId: 'request-1',
          message: {
            id: 'message-1',
            model: 'claude-sonnet-4-6',
            content: [{ type: 'tool_use', id: 'toolu-1', name: 'Task', input: { description: 'x'.repeat(300) } }],
            usage: { input_tokens: 1, output_tokens: 1 },
          },
        }),
        event({
          type: 'assistant',
          timestamp: '2026-08-17T10:00:10.000Z',
          uuid: 'assistant-1-streamed',
          parentUuid: 'prompt-1',
          requestId: 'request-1',
          message: {
            id: 'message-1',
            model: 'claude-sonnet-4-6',
            content: [{ type: 'tool_use', id: 'toolu-1', name: 'Task', input: { description: 'x'.repeat(300) } }],
            usage: { input_tokens: 1, output_tokens: 1 },
          },
        }),
        event({
          type: 'user',
          timestamp: '2026-08-17T10:00:20.000Z',
          uuid: 'result-1',
          parentUuid: 'assistant-1',
          toolUseResult: { agentId: 'a6331997c22b0d1fb' },
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu-1', content: 'launched' }] },
        }),
      ],
      repository: null,
      sourceSessionId: 'prefix',
    });
    expect(facts?.detailFacts.children.map(({ sourceSessionId }) => sourceSessionId)).toEqual([
      'agent-a6331997c22b0d1fb',
    ]);
    expect(facts?.detailFacts.children[0]?.label).toHaveLength(256);
    expect(facts?.detailFacts.interactions).toHaveLength(1);
    expect(facts?.detailFacts.interactions[0]?.childSourceSessionId).toBe('agent-a6331997c22b0d1fb');
    expect(facts?.detailFacts.interactions[0]?.label).toHaveLength(256);
  });
});

test.each([
  { name: 'root native association', isAgentFile: false, sessionId: 'native', sidechain: false, proven: true },
  { name: 'foreign inherited session', isAgentFile: false, sessionId: 'other', sidechain: false, proven: false },
  { name: 'agent transcript', isAgentFile: true, sessionId: 'native', sidechain: false, proven: false },
  { name: 'sidechain transcript', isAgentFile: false, sessionId: 'native', sidechain: true, proven: false },
])('qualifies PR identity evidence: $name', ({ isAgentFile, sessionId, sidechain, proven }) => {
  const facts = parseClaudeSessionFacts({
    isAgentFile,
    sourceSessionId: 'native',
    repository: null,
    records: [
      {
        type: 'assistant',
        timestamp: '2026-10-24T10:00:00.000Z',
        isSidechain: sidechain,
        message: { id: 'm', usage: { input_tokens: 1, output_tokens: 1 } },
      },
      {
        type: 'pr-link',
        timestamp: '2026-10-24T10:01:00.000Z',
        sessionId,
        prUrl: 'https://github.com/fixture/project/pull/12',
        prNumber: 12,
        prRepository: 'fixture/project',
      },
    ],
  });
  expect(facts?.source.vcs?.pullRequests).toHaveLength(1);
  expect(facts?.source.vcs?.pullRequests[0]?.provenance).toBe(proven ? 'session-pr-link' : undefined);
});

describe('parseClaudeSessionFacts working folders', () => {
  const prompt = (index: number, cwd: string) =>
    event({
      type: 'user',
      timestamp: new Date(Date.UTC(2026, 6, 1, 15, 0, index)).toISOString(),
      uuid: `user-${index}`,
      cwd,
      message: { content: `Prompt ${index}` },
    });

  test('records distinct folders in order of first observation and keeps the last as sourcePath', () => {
    const facts = parseClaudeSessionFacts({
      records: [prompt(0, '/clone'), prompt(1, '/clone/packages/app'), prompt(2, '/clone'), prompt(3, '/elsewhere')],
      repository: null,
      sourceSessionId: 'folders',
    });
    expect(facts?.source.sourcePaths).toEqual(['/clone', '/clone/packages/app', '/elsewhere']);
    expect(facts?.source.sourcePath).toBe('/elsewhere');
  });

  test('bounds the distinct folders without losing the last one', () => {
    const facts = parseClaudeSessionFacts({
      records: Array.from({ length: MAX_CLAUDE_SOURCE_PATHS + 5 }, (_, index) => prompt(index, `/folder-${index}`)),
      repository: null,
      sourceSessionId: 'many-folders',
    });
    expect(facts?.source.sourcePaths).toHaveLength(MAX_CLAUDE_SOURCE_PATHS);
    expect(facts?.source.sourcePaths[0]).toBe('/folder-0');
    expect(facts?.source.sourcePath).toBe(`/folder-${MAX_CLAUDE_SOURCE_PATHS + 4}`);
  });

  test('reports no folders for a transcript that recorded no cwd', () => {
    const facts = parseClaudeSessionFacts({
      records: [
        event({ type: 'user', timestamp: '2026-07-01T15:00:00.000Z', uuid: 'user-0', message: { content: 'Hello' } }),
      ],
      repository: null,
      sourceSessionId: 'no-cwd',
    });
    expect(facts?.source.sourcePaths).toEqual([]);
    expect(facts?.source.sourcePath).toBeNull();
  });
});

describe('parseClaudeSessionFacts synthetic records', () => {
  const synthetic = (index: number) =>
    event({
      type: 'assistant',
      timestamp: `2026-07-01T15:0${index}:30.000Z`,
      uuid: `synthetic-${index}`,
      parentUuid: `user-${index}`,
      requestId: `req-synthetic-${index}`,
      error: 'rate_limit',
      isApiErrorMessage: true,
      message: {
        id: `synthetic-message-${index}`,
        model: CLAUDE_SYNTHETIC_MODEL,
        content: [{ type: 'text', text: "You've hit your monthly spend limit" }],
        usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    });
  const user = (index: number) =>
    event({
      type: 'user',
      timestamp: `2026-07-01T15:0${index}:00.000Z`,
      uuid: `user-${index}`,
      cwd: '/clone',
      message: { content: `Prompt ${index}` },
    });
  const real = (index: number) =>
    event({
      type: 'assistant',
      timestamp: `2026-07-01T15:0${index}:20.000Z`,
      uuid: `assistant-${index}`,
      parentUuid: `user-${index}`,
      requestId: `req-${index}`,
      message: {
        id: `message-${index}`,
        model: 'claude-sonnet-4-6',
        content: [{ type: 'text', text: 'Answer' }],
        usage: { input_tokens: 10, output_tokens: 5 },
      },
    });

  test('keeps the session of a human prompt answered only by a synthetic record, with no model or call', () => {
    const facts = parseClaudeSessionFacts({
      records: [user(0), synthetic(0)],
      repository: null,
      sourceSessionId: 'spend-limit',
    });
    expect(facts).not.toBeNull();
    expect(facts?.report).toMatchObject({
      calls: 0,
      model: 'unknown',
      modelSegments: [],
      models: [],
      tokens: { cr: 0, cw: 0, in: 0, out: 0 },
      turns: 1,
    });
    expect(facts?.projection).toMatchObject({ calls: 0, modelSegments: [], turns: 1 });
    expect(facts?.detailFacts.phases).toEqual([]);
    expect(facts?.detailFacts.turns[0]).toMatchObject({ calls: 0 });
  });

  test('excludes synthetic records from model attribution, calls and segments next to real usage', () => {
    const facts = parseClaudeSessionFacts({
      records: [user(0), real(0), user(1), synthetic(1)],
      repository: null,
      sourceSessionId: 'mixed',
    });
    expect(facts?.report).toMatchObject({ calls: 1, model: 'claude-sonnet-4-6', models: ['claude-sonnet-4-6'] });
    expect(facts?.report.modelSegments.map(({ model }) => model)).toEqual(['claude-sonnet-4-6']);
    expect(facts?.report.rejectedMetricRecords).toBe(0);
    expect(facts?.detailFacts.phases.map(({ model }) => model)).toEqual(['claude-sonnet-4-6']);
    expect(facts?.detailFacts.turns).toHaveLength(2);
  });

  test('yields no session for synthetic records without a human prompt', () => {
    expect(
      parseClaudeSessionFacts({ records: [synthetic(0)], repository: null, sourceSessionId: 'synthetic-only' }),
    ).toBeNull();
  });
});

describe('parseClaudeTranscript', () => {
  const stamp = (index: number) => `2026-07-01T15:0${index}:00.000Z`;
  const prompt = (index: number) =>
    event({ type: 'user', timestamp: stamp(index), uuid: `user-${index}`, message: { content: `Prompt ${index}` } });
  const reply = (index: number, message: Record<string, unknown>) =>
    event({
      type: 'assistant',
      timestamp: stamp(index),
      uuid: `assistant-${index}`,
      parentUuid: `user-${index}`,
      requestId: `req-${index}`,
      message: { id: `message-${index}`, content: [{ type: 'text', text: 'Answer' }], ...message },
    });
  const usage = { input_tokens: 10, output_tokens: 5 };
  /** What Claude Code writes for a session opened and closed without a prompt. */
  const housekeeping = [
    event({ type: 'mode', mode: 'normal', sessionId: 'idle' }),
    event({ type: 'permission-mode', permissionMode: 'default', sessionId: 'idle' }),
    event({
      type: 'system',
      subtype: 'local_command',
      timestamp: stamp(0),
      uuid: 'system-idle',
      parentUuid: null,
      content: '<command-name>/resume</command-name>',
    }),
    event({ type: 'last-prompt', leafUuid: 'system-idle', sessionId: 'idle' }),
  ];

  test('returns the facts of a transcript with usage', () => {
    const result = parseClaudeTranscript({
      records: [prompt(0), reply(0, { model: 'claude-sonnet-4-6', usage })],
      repository: null,
      sourceSessionId: 'active',
    });
    expect(result.kind).toBe('facts');
    expect(result.kind === 'facts' && result.facts.report.calls).toBe(1);
  });

  test.each([
    { name: 'housekeeping records only', records: housekeeping },
    {
      name: 'a synthetic reply without a human prompt',
      records: [reply(0, { model: CLAUDE_SYNTHETIC_MODEL, usage: { input_tokens: 0, output_tokens: 0 } })],
    },
    {
      name: 'a slash command answered by a synthetic reply',
      records: [
        event({
          type: 'user',
          timestamp: stamp(0),
          uuid: 'user-0',
          message: { content: '<command-name>/clear</command-name>\n<command-message>clear</command-message>' },
        }),
        reply(1, { model: CLAUDE_SYNTHETIC_MODEL, usage: { input_tokens: 0, output_tokens: 0 } }),
      ],
    },
  ])('observes an explicit empty transcript: $name', ({ records }) => {
    expect(parseClaudeTranscript({ records, repository: null, sourceSessionId: 'idle' })).toEqual({
      kind: 'empty',
      unrecognizedRecords: 0,
      unrecognizedTypes: [],
    });
    expect(parseClaudeSessionFacts({ records, repository: null, sourceSessionId: 'idle' })).toBeNull();
  });

  test.each([
    {
      name: 'no record carries a timestamp',
      records: [event({ type: 'bridge-session', sessionId: 'bridge' }), event({ type: 'mode', mode: 'normal' })],
      rejection: {
        kind: 'rejected',
        reason: 'no-timestamped-record',
        rejectedMetricRecords: 0,
        unrecognizedRecords: 0,
        unrecognizedTypes: [],
      },
    },
    {
      name: 'no record at all',
      records: [],
      rejection: {
        kind: 'rejected',
        reason: 'no-timestamped-record',
        rejectedMetricRecords: 0,
        unrecognizedRecords: 0,
        unrecognizedTypes: [],
      },
    },
    {
      name: 'the only usage is malformed',
      records: [reply(0, { model: 'claude-sonnet-4-6', usage: { input_tokens: -1, output_tokens: 'many' } })],
      rejection: {
        kind: 'rejected',
        reason: 'rejected-usage',
        rejectedMetricRecords: 1,
        unrecognizedRecords: 0,
        unrecognizedTypes: [],
      },
    },
    {
      name: 'a model reply carries no usage',
      records: [reply(0, { model: 'claude-sonnet-4-6' })],
      rejection: {
        kind: 'rejected',
        reason: 'usage-absent',
        rejectedMetricRecords: 0,
        unrecognizedRecords: 0,
        unrecognizedTypes: [],
      },
    },
    {
      name: 'the transcript exceeds the record budget',
      records: Array.from({ length: MAX_CLAUDE_RECORDS + 1 }, () => event({ type: 'mode', mode: 'normal' })),
      rejection: {
        kind: 'rejected',
        reason: 'record-budget',
        rejectedMetricRecords: 0,
        unrecognizedRecords: 0,
        unrecognizedTypes: [],
      },
    },
    {
      // A JSON line that is not an object record: nothing says what it was.
      name: 'a record is not an object',
      records: [...housekeeping, 'not-a-record'],
      rejection: {
        kind: 'rejected',
        reason: 'unreadable-record',
        rejectedMetricRecords: 0,
        unrecognizedRecords: 0,
        unrecognizedTypes: [],
      },
    },
    {
      name: 'a model reply carries no readable timestamp',
      records: [
        ...housekeeping,
        event({ type: 'assistant', uuid: 'undated', message: { model: 'claude-sonnet-4-6', usage } }),
      ],
      rejection: {
        kind: 'rejected',
        reason: 'unreadable-record',
        rejectedMetricRecords: 0,
        unrecognizedRecords: 0,
        unrecognizedTypes: [],
      },
    },
    {
      name: 'a human prompt carries no readable timestamp',
      records: [
        ...housekeeping,
        event({ type: 'user', timestamp: 'yesterday', uuid: 'undated', message: { content: 'Hi' } }),
      ],
      rejection: {
        kind: 'rejected',
        reason: 'unreadable-record',
        rejectedMetricRecords: 0,
        unrecognizedRecords: 0,
        unrecognizedTypes: [],
      },
    },
    {
      name: 'an untyped record carries no readable timestamp',
      records: [...housekeeping, event({ uuid: 'shapeless' })],
      rejection: {
        kind: 'rejected',
        reason: 'unreadable-record',
        rejectedMetricRecords: 0,
        unrecognizedRecords: 0,
        unrecognizedTypes: [],
      },
    },
    {
      // The reply is declared by its type; a `message` that is not an object is a lost usage record.
      name: "a model reply's message is not an object",
      records: [event({ type: 'assistant', timestamp: stamp(0), uuid: 'assistant-0', message: 'cut' })],
      rejection: {
        kind: 'rejected',
        reason: 'rejected-usage',
        rejectedMetricRecords: 1,
        unrecognizedRecords: 0,
        unrecognizedTypes: [],
      },
    },
  ])('rejects instead of observing an empty transcript when $name', ({ records, rejection }) => {
    expect(parseClaudeTranscript({ records, repository: null, sourceSessionId: 'unknown' })).toEqual(rejection);
    expect(parseClaudeSessionFacts({ records, repository: null, sourceSessionId: 'unknown' })).toBeNull();
  });

  test('keeps the facts of a transcript with usage next to a reply whose message is not an object', () => {
    const result = parseClaudeTranscript({
      records: [
        prompt(0),
        reply(0, { model: 'claude-sonnet-4-6', usage }),
        event({ type: 'assistant', timestamp: stamp(1), uuid: 'assistant-cut', message: 'cut' }),
      ],
      repository: null,
      sourceSessionId: 'mixed',
    });
    expect(result.kind).toBe('facts');
    if (result.kind !== 'facts') {
      throw new Error('expected facts');
    }
    expect(result.facts.report).toMatchObject({ calls: 1, rejectedMetricRecords: 1, tokens: { in: 10, out: 5 } });
  });

  test('rejects a transcript without a session id', () => {
    expect(parseClaudeTranscript({ records: housekeeping, repository: null, sourceSessionId: '' })).toEqual({
      kind: 'rejected',
      reason: 'no-session-id',
      rejectedMetricRecords: 0,
      unrecognizedRecords: 0,
      unrecognizedTypes: [],
    });
  });

  test('counts every malformed usage record of a transcript it rejects', () => {
    const result = parseClaudeTranscript({
      records: [
        reply(0, { model: 'claude-sonnet-4-6', usage: { input_tokens: 'ten' } }),
        reply(1, { model: 'claude-sonnet-4-6', usage: { output_tokens: -5 } }),
      ],
      repository: null,
      sourceSessionId: 'broken',
    });
    expect(result).toEqual({
      kind: 'rejected',
      reason: 'rejected-usage',
      rejectedMetricRecords: 2,
      unrecognizedRecords: 0,
      unrecognizedTypes: [],
    });
  });

  describe('unrecognized record types', () => {
    const exchange = [prompt(0), reply(0, { model: 'claude-sonnet-4-6', usage })];
    /** The facts with the observation time and the unrecognized-record fields neutralised. */
    const comparable = (result: ReturnType<typeof parseClaudeTranscript>) => {
      if (result.kind !== 'facts') {
        throw new Error('expected facts');
      }
      const { facts } = result;
      return {
        ...facts,
        detailFacts: { ...facts.detailFacts, observedAt: '' },
        report: { ...facts.report, unrecognizedRecords: 0, unrecognizedTypes: [] },
      };
    };

    test('counts records of a type it does not know without changing the facts', () => {
      const withUnknown = parseClaudeTranscript({
        records: [
          exchange[0],
          event({ type: 'future-kind', timestamp: stamp(0), payload: { size: 1 } }),
          exchange[1],
          event({ type: 'future-kind', sessionId: 'future' }),
        ],
        repository: null,
        sourceSessionId: 'future',
      });
      const plain = parseClaudeTranscript({ records: exchange, repository: null, sourceSessionId: 'future' });
      expect(withUnknown.kind === 'facts' && withUnknown.facts.report).toMatchObject({
        unrecognizedRecords: 2,
        unrecognizedTypes: ['future-kind'],
      });
      expect(plain.kind === 'facts' && plain.facts.report).toMatchObject({
        unrecognizedRecords: 0,
        unrecognizedTypes: [],
      });
      expect(comparable(withUnknown)).toEqual(comparable(plain));
    });

    test('keeps at most eight distinct names, reduced to the warning-code alphabet', () => {
      const names = ['kind one', 'x'.repeat(80), ...Array.from({ length: 8 }, (_, index) => `kind-${index}`)];
      const result = parseClaudeTranscript({
        records: [...housekeeping, ...names.map((type) => event({ type })), event({ type: 'kind one' })],
        repository: null,
        sourceSessionId: 'idle',
      });
      expect(result).toEqual({
        kind: 'empty',
        unrecognizedRecords: 11,
        unrecognizedTypes: ['kind-one', 'x'.repeat(64), 'kind-0', 'kind-1', 'kind-2', 'kind-3', 'kind-4', 'kind-5'],
      });
    });

    test('counts them on a rejected transcript too', () => {
      const result = parseClaudeTranscript({
        records: [event({ type: 'future-kind' }), event({ type: 'mode', mode: 'normal' })],
        repository: null,
        sourceSessionId: 'unknown',
      });
      expect(result).toEqual({
        kind: 'rejected',
        reason: 'no-timestamped-record',
        rejectedMetricRecords: 0,
        unrecognizedRecords: 1,
        unrecognizedTypes: ['future-kind'],
      });
    });
  });

  describe('records that may have held a launch', () => {
    test('counts an undated conversation record and a launch or message call without a call id', () => {
      const launchCall = (name: string, id?: string) => ({ type: 'tool_use', name, input: {}, ...(id ? { id } : {}) });
      const result = parseClaudeTranscript({
        records: [
          prompt(0),
          reply(0, {
            model: 'claude-sonnet-4-6',
            usage,
            content: [launchCall('Agent'), launchCall('SendMessage'), launchCall('Bash'), launchCall('Agent', 'keyed')],
          }),
          event({ type: 'assistant', message: { content: [launchCall('Agent', 'undated')] } }),
          42,
        ],
        repository: null,
        sourceSessionId: 'unread',
      });
      expect(result.kind === 'facts' && result.facts.report).toMatchObject({
        unkeyedLaunchCalls: 2,
        unreadableRecords: 2,
      });
    });

    test('counts nothing on a clean transcript', () => {
      const result = parseClaudeTranscript({
        records: [prompt(0), reply(0, { model: 'claude-sonnet-4-6', usage })],
        repository: null,
        sourceSessionId: 'clean',
      });
      expect(result.kind === 'facts' && result.facts.report).toMatchObject({
        unkeyedLaunchCalls: 0,
        unreadableRecords: 0,
      });
    });
  });

  describe('over the record budget', () => {
    const skill = {
      type: 'tool_use',
      id: 'skill-within',
      name: 'Skill',
      input: { skill: 'review' },
    };
    /** `MAX_CLAUDE_RECORDS` dated records opening with one usage reply, then `after` beyond the budget. */
    const overBudget = (after: readonly Record<string, unknown>[]) => [
      prompt(0),
      reply(0, { model: 'claude-sonnet-4-6', usage, content: [skill] }),
      ...Array.from({ length: MAX_CLAUDE_RECORDS - 2 }, () => event({ type: 'system', timestamp: stamp(1) })),
      ...after,
    ];

    test('reads the records within the budget into a lower-bound session', () => {
      const records = overBudget(Array.from({ length: 5 }, () => event({ type: 'system', timestamp: stamp(2) })));
      const result = parseClaudeTranscript({ records, repository: null, sourceSessionId: 'long' });
      expect(result.kind).toBe('facts');
      if (result.kind !== 'facts') {
        throw new Error('expected facts');
      }
      expect(result.facts.report).toMatchObject({ calls: 1, omittedRecords: 5, tokens: { in: 10, out: 5 } });
      expect(result.facts.projection.partial).toBe(true);
      expect(result.facts.detailFacts.coverage.grouping).toMatchObject({ omittedCount: null, status: 'partial' });
      expect(result.facts.detailFacts.coverage.grouping.reasons).toContain('record-budget');
      const extraction = extractClaudeSkillObservations({ records, sourceSessionId: 'long' });
      expect(extraction.truncated).toBe(true);
      expect(extraction.observations.map(({ observationKey }) => observationKey)).toEqual(['skill-within']);
    });

    test('does not count a usage reply past the budget', () => {
      const records = overBudget([
        prompt(3),
        reply(3, { model: 'claude-sonnet-4-6', usage: { input_tokens: 1000, output_tokens: 500 } }),
      ]);
      const result = parseClaudeTranscript({ records, repository: null, sourceSessionId: 'long' });
      expect(result.kind === 'facts' && result.facts.report).toMatchObject({
        calls: 1,
        omittedRecords: 2,
        tokens: { in: 10, out: 5 },
      });
    });

    test('reports a transcript within the budget as complete', () => {
      const result = parseClaudeTranscript({
        records: [prompt(0), reply(0, { model: 'claude-sonnet-4-6', usage })],
        repository: null,
        sourceSessionId: 'short',
      });
      expect(result.kind === 'facts' && result.facts.report.omittedRecords).toBe(0);
      expect(result.kind === 'facts' && result.facts.detailFacts.coverage.grouping.reasons).not.toContain(
        'record-budget',
      );
    });
  });
});

describe('replayed prefix of a forked or resumed session', () => {
  const ORIGIN = 'origin-1';
  const FORK = 'fork-1';
  const originStart = '2026-07-01T15:00:00.000Z';
  const ownStart = '2026-07-01T16:00:00.000Z';
  const sonnet = 'claude-sonnet-4-6';
  /** The origin session as its own transcript writes it: one prompt and two calls. */
  const originRecords = (): Record<string, unknown>[] => [
    event({
      type: 'user',
      timestamp: originStart,
      uuid: 'origin-user-0',
      parentUuid: null,
      sessionId: ORIGIN,
      message: { role: 'user', content: 'Review the fixture module please' },
    }),
    event({
      type: 'assistant',
      timestamp: '2026-07-01T15:00:10.000Z',
      uuid: 'origin-assistant-0',
      parentUuid: 'origin-user-0',
      requestId: 'req-origin-0',
      sessionId: ORIGIN,
      message: { id: 'message-origin-0', model: sonnet, usage: { input_tokens: 100, output_tokens: 10 } },
    }),
    event({
      type: 'assistant',
      timestamp: '2026-07-01T15:00:20.000Z',
      uuid: 'origin-assistant-1',
      parentUuid: 'origin-assistant-0',
      requestId: 'req-origin-1',
      sessionId: ORIGIN,
      message: { id: 'message-origin-1', model: sonnet, usage: { input_tokens: 200, output_tokens: 20 } },
    }),
  ];
  /** The `sdk-ts` encoding: the copy carries the fork's ids and a `forkedFrom` naming the origin record. */
  const forkedFromCopy = (records: readonly Record<string, unknown>[]) =>
    records.map((record, index) =>
      event({
        ...record,
        uuid: `fork-copy-${index}`,
        parentUuid: index === 0 ? null : `fork-copy-${index - 1}`,
        sessionId: FORK,
        forkedFrom: { sessionId: ORIGIN, messageUuid: record.uuid },
      }),
    );
  /** The `claude-desktop` encoding: the copy keeps the origin's session id and uuid. */
  const keptOriginCopy = (records: readonly Record<string, unknown>[]) => records.map((record) => event({ ...record }));
  const ownRecords = (parentUuid: string): Record<string, unknown>[] => [
    event({
      type: 'user',
      timestamp: ownStart,
      uuid: 'fork-user-0',
      parentUuid,
      sessionId: FORK,
      message: { role: 'user', content: 'Now continue with the next step' },
    }),
    event({
      type: 'assistant',
      timestamp: '2026-07-01T16:00:10.000Z',
      uuid: 'fork-assistant-0',
      parentUuid: 'fork-user-0',
      requestId: 'req-fork-0',
      sessionId: FORK,
      message: { id: 'message-fork-0', model: sonnet, usage: { input_tokens: 30, output_tokens: 3 } },
    }),
  ];
  const forkedFromFork = (): Record<string, unknown>[] => [
    ...forkedFromCopy(originRecords()),
    event({ type: 'atis-latch', sessionId: FORK }),
    ...ownRecords('fork-copy-2'),
  ];
  const keptOriginFork = (): Record<string, unknown>[] => {
    const [prompt, ...replies] = keptOriginCopy(originRecords());
    return [
      prompt as Record<string, unknown>,
      event({ type: 'file-history-delta', timestamp: '2026-07-01T15:00:05.000Z' }),
      ...replies,
      event({ type: 'custom-title', sessionId: FORK, customTitle: 'Fixture title' }),
      ...ownRecords('origin-assistant-1'),
    ];
  };
  const factsOf = (records: readonly unknown[], sourceSessionId = FORK) => {
    const result = parseClaudeTranscript({ records, repository: null, sourceSessionId });
    if (result.kind !== 'facts') {
      throw new Error(`expected facts, got ${result.kind}`);
    }
    return result.facts;
  };

  test.each([
    { name: 'forkedFrom', records: forkedFromFork },
    { name: 'a kept origin session id', records: keptOriginFork },
  ])('counts only the calls the session made itself, replayed with $name', ({ records }) => {
    const facts = factsOf(records());
    expect(facts.report).toMatchObject({ calls: 1, tokens: { cr: 0, cw: 0, in: 30, out: 3 }, turns: 1 });
    expect(facts.report.start.toISOString()).toBe(ownStart);
    expect(facts.projection.partial).toBe(false);
    expect(facts.detailFacts.coverage.grouping.status).toBe('complete');
    const origin = factsOf(originRecords(), ORIGIN);
    expect(origin.report).toMatchObject({ calls: 2, tokens: { in: 300, out: 30 }, turns: 1 });
  });

  test('a spawn inside the replayed prefix is not declared by the fork', () => {
    const spawning = originRecords();
    spawning.push(
      event({
        type: 'assistant',
        timestamp: '2026-07-01T15:00:30.000Z',
        uuid: 'origin-assistant-2',
        parentUuid: 'origin-assistant-1',
        requestId: 'req-origin-2',
        sessionId: ORIGIN,
        message: {
          id: 'message-origin-2',
          model: sonnet,
          content: [{ type: 'tool_use', id: 'toolu-spawn', name: 'Task', input: { description: 'Child work' } }],
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      }),
      event({
        type: 'user',
        timestamp: '2026-07-01T15:00:40.000Z',
        uuid: 'origin-result-2',
        parentUuid: 'origin-assistant-2',
        sessionId: ORIGIN,
        toolUseResult: { agentId: 'c1' },
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu-spawn', content: 'done' }] },
      }),
    );
    expect(factsOf(spawning, ORIGIN).detailFacts.interactions.map((entry) => entry.childSourceSessionId)).toEqual([
      'agent-c1',
    ]);
    const fork = [
      ...forkedFromCopy(spawning),
      event({ type: 'atis-latch', sessionId: FORK }),
      ...ownRecords('fork-copy-4'),
    ];
    expect(factsOf(fork).detailFacts.interactions).toEqual([]);
  });

  test('a Skill call inside the replayed prefix is not observed for the fork', () => {
    const skillReply = (uuid: string, toolUseId: string, sessionId: string, timestamp: string) =>
      event({
        type: 'assistant',
        timestamp,
        uuid,
        sessionId,
        requestId: `req-${uuid}`,
        message: {
          id: `message-${uuid}`,
          model: sonnet,
          content: [{ type: 'tool_use', id: toolUseId, name: 'Skill', input: { skill: 'review' } }],
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      });
    const records = [
      ...forkedFromCopy([...originRecords(), skillReply('origin-skill', 'toolu-replayed', ORIGIN, originStart)]),
      event({ type: 'atis-latch', sessionId: FORK }),
      ...ownRecords('fork-copy-3'),
      skillReply('fork-skill', 'toolu-own', FORK, '2026-07-01T16:00:20.000Z'),
    ];
    const extraction = extractClaudeSkillObservations({ records, sourceSessionId: FORK });
    expect(extraction.observations.map(({ observationKey }) => observationKey)).toEqual(['toolu-own']);
  });

  test('the record budget counts only the own records', () => {
    const housekeeping = Array.from({ length: MAX_CLAUDE_RECORDS }, (_, index) =>
      event({ type: 'file-history-snapshot', messageId: `snapshot-${index}` }),
    );
    const records = [
      ...forkedFromCopy(originRecords()),
      ...housekeeping.slice(0, 10),
      ...forkedFromCopy(originRecords()).map((record) => event({ ...record, uuid: `${record.uuid}-again` })),
      event({ type: 'atis-latch', sessionId: FORK }),
      ...ownRecords('fork-copy-2'),
      ...housekeeping.slice(0, MAX_CLAUDE_RECORDS - 3),
    ];
    expect(records.length).toBeGreaterThan(MAX_CLAUDE_RECORDS);
    const facts = factsOf(records);
    expect(facts.report.omittedRecords).toBe(0);
    expect(facts.projection.partial).toBe(false);
    expect(facts.report.calls).toBe(1);
  });

  test('a transcript that only replays its origin is observed empty, even with an undated own title', () => {
    const empty = { kind: 'empty' as const, unrecognizedRecords: 0, unrecognizedTypes: [] };
    const replayed = forkedFromCopy(originRecords());
    expect(parseClaudeTranscript({ records: replayed, repository: null, sourceSessionId: FORK })).toEqual(empty);
    expect(
      parseClaudeTranscript({
        records: [...replayed, event({ type: 'custom-title', sessionId: FORK, customTitle: 'Fixture title' })],
        repository: null,
        sourceSessionId: FORK,
      }),
    ).toEqual(empty);
  });

  test('an undated own conversation record after the replayed prefix stays rejected', () => {
    const records = [
      ...forkedFromCopy(originRecords()),
      event({ type: 'user', uuid: 'fork-undated', sessionId: FORK, message: { content: 'Undated prompt here' } }),
    ];
    expect(parseClaudeTranscript({ records, repository: null, sourceSessionId: FORK })).toEqual({
      kind: 'rejected',
      reason: 'no-timestamped-record',
      rejectedMetricRecords: 0,
      unrecognizedRecords: 0,
      unrecognizedTypes: [],
    });
  });

  test('own records over the budget after a dated replayed prefix stay rejected for the budget', () => {
    const records = [
      ...forkedFromCopy(originRecords()),
      ...Array.from({ length: MAX_CLAUDE_RECORDS + 1 }, () => event({ type: 'mode', mode: 'normal', sessionId: FORK })),
    ];
    expect(parseClaudeTranscript({ records, repository: null, sourceSessionId: FORK })).toEqual({
      kind: 'rejected',
      reason: 'record-budget',
      rejectedMetricRecords: 0,
      unrecognizedRecords: 0,
      unrecognizedTypes: [],
    });
  });

  test('an own Skill call without a tool use id keeps its position in the whole transcript', () => {
    const records = [
      ...forkedFromCopy(originRecords()),
      event({ type: 'atis-latch', sessionId: FORK }),
      ...ownRecords('fork-copy-2'),
      event({
        type: 'assistant',
        timestamp: '2026-07-01T16:00:30.000Z',
        uuid: 'fork-skill',
        sessionId: FORK,
        requestId: 'req-fork-skill',
        message: {
          id: 'message-fork-skill',
          model: sonnet,
          content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'review' } }],
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      }),
    ];
    const extraction = extractClaudeSkillObservations({ records, sourceSessionId: FORK });
    expect(extraction.observations.map(({ observationKey }) => observationKey)).toEqual([
      `record-${records.length - 1}-block-0`,
    ]);
  });
});

describe('commands queued in the parent that open an agent transcript', () => {
  const queued = (timestamp: string, uuid: string, parentUuid: string | null, isSidechain: boolean) =>
    event({
      attachment: { type: 'queued_command' },
      gitBranch: 'parent-branch',
      isSidechain,
      parentUuid,
      timestamp,
      type: 'attachment',
      uuid,
    });
  const conversation = (isSidechain: boolean) => [
    event({
      gitBranch: 'agent-branch',
      isSidechain,
      message: { content: 'Review the change' },
      parentUuid: 'queued-1',
      timestamp: '2026-07-11T22:54:54.000Z',
      type: 'user',
      uuid: 'user-0',
    }),
    event({
      gitBranch: 'agent-branch',
      isSidechain,
      message: { content: [], id: 'message-0', model: 'claude-opus-5-6', usage: { input_tokens: 3, output_tokens: 2 } },
      parentUuid: 'user-0',
      requestId: 'request-0',
      timestamp: '2026-07-11T22:55:54.000Z',
      type: 'assistant',
      uuid: 'assistant-0',
    }),
  ];
  const inherited = (isSidechain: boolean) => [
    queued('2026-07-01T11:27:42.000Z', 'queued-0', null, isSidechain),
    queued('2026-07-11T22:51:27.000Z', 'queued-1', 'queued-0', isSidechain),
  ];
  const parse = (records: readonly unknown[], isAgentFile: boolean) =>
    parseClaudeSessionFacts({ isAgentFile, records, repository: null, sourceSessionId: 'agent-a' });

  test('do not date the agent, its elapsed time or its branches', () => {
    const facts = parse([...inherited(true), ...conversation(true)], true);
    expect(facts?.report.start.toISOString()).toBe('2026-07-11T22:54:54.000Z');
    expect(facts?.detailFacts.startedAt).toBe('2026-07-11T22:54:54.000Z');
    expect(facts?.detailFacts.elapsedDurationMs).toBe(60_000);
    expect(facts?.source.vcs?.branches.map(({ name }) => name)).toEqual(['agent-branch']);
    expect(facts?.detailFacts.turns).toEqual(parse(conversation(true), true)?.detailFacts.turns ?? []);
  });

  test('do not date the agent when a compaction writes them again further down', () => {
    const [first, ...rest] = inherited(true);
    const facts = parse([first, ...conversation(true), first, ...rest], true);
    expect(facts?.detailFacts.startedAt).toBe('2026-07-11T22:54:54.000Z');
    expect(facts?.detailFacts.endedAt).toBe('2026-07-11T22:55:54.000Z');
  });

  test('keep a message chained to one of them in its round', () => {
    const facts = parse(
      [
        ...conversation(true),
        queued('2026-07-01T11:27:42.000Z', 'queued-again', 'assistant-0', true),
        event({
          isSidechain: true,
          message: {
            content: [],
            id: 'message-1',
            model: 'claude-opus-5-6',
            usage: { input_tokens: 5, output_tokens: 1 },
          },
          parentUuid: 'queued-again',
          requestId: 'request-1',
          timestamp: '2026-07-11T22:56:54.000Z',
          type: 'assistant',
          uuid: 'assistant-1',
        }),
      ],
      true,
    );
    expect(facts?.detailFacts.startedAt).toBe('2026-07-11T22:54:54.000Z');
    expect(facts?.detailFacts.turns).toHaveLength(1);
    expect(facts?.detailFacts.coverage.grouping.status).toBe('complete');
  });

  test('still count once the agent has started', () => {
    const facts = parse(
      [...conversation(true), queued('2026-07-11T22:58:54.000Z', 'queued-2', 'assistant-0', true)],
      true,
    );
    expect(facts?.detailFacts.endedAt).toBe('2026-07-11T22:58:54.000Z');
  });

  test('date a root session, whose own queue they are', () => {
    const facts = parse([...inherited(false), ...conversation(false)], false);
    expect(facts?.detailFacts.startedAt).toBe('2026-07-01T11:27:42.000Z');
  });

  test('leave an agent that recorded nothing else observed empty', () => {
    const result = parseClaudeTranscript({
      isAgentFile: true,
      records: inherited(true),
      repository: null,
      sourceSessionId: 'agent-a',
    });
    expect(result.kind).toBe('empty');
  });
});

describe('launch mode declared by the transcript entrypoint', () => {
  const SESSION = 'launch-1';
  const prompt = (timestamp: string | undefined, entrypoint?: unknown, extra: Record<string, unknown> = {}) =>
    event({
      type: 'user',
      ...(timestamp === undefined ? {} : { timestamp }),
      uuid: `user-${timestamp ?? 'undated'}`,
      sessionId: SESSION,
      ...(entrypoint === undefined ? {} : { entrypoint }),
      message: { role: 'user', content: 'Run the fixture check' },
      ...extra,
    });
  const reply = (timestamp: string, entrypoint?: unknown, extra: Record<string, unknown> = {}) =>
    event({
      type: 'assistant',
      timestamp,
      uuid: `assistant-${timestamp}`,
      parentUuid: 'user-2026-07-01T15:00:00.000Z',
      requestId: `req-${timestamp}`,
      sessionId: SESSION,
      ...(entrypoint === undefined ? {} : { entrypoint }),
      message: {
        id: `message-${timestamp}`,
        model: 'claude-sonnet-4-6',
        usage: { input_tokens: 10, output_tokens: 5 },
      },
      ...extra,
    });
  const parse = (records: readonly unknown[], input: { isAgentFile?: boolean; sourceSessionId?: string } = {}) => {
    const facts = parseClaudeSessionFacts({ records, repository: null, sourceSessionId: SESSION, ...input });
    if (!facts) {
      throw new Error('expected facts');
    }
    return facts.source;
  };

  test('a print-mode run (sdk-cli) declares a non-interactive launch', () => {
    const source = parse([prompt('2026-07-01T15:00:00.000Z', 'sdk-cli'), reply('2026-07-01T15:00:10.000Z', 'sdk-cli')]);
    expect(source.launchMode).toBe('exec');
  });

  test('an interactive terminal run (cli) declares an interactive launch', () => {
    const source = parse([prompt('2026-07-01T15:00:00.000Z', 'cli'), reply('2026-07-01T15:00:10.000Z')]);
    expect(source.launchMode).toBe('interactive');
  });

  // A host keeps its own value even for a process it runs without a TTY, so a host label is not a
  // launch mode, the same as `sdk-ts`.
  test.each(['claude-desktop', 'claude-vscode', 'sdk-ts', 'sdk-py', 'opencode', 'mcp', 'remote', '', 42])(
    'an ambiguous or unrecognised entrypoint %p leaves the launch mode absent',
    (entrypoint) => {
      const source = parse([prompt('2026-07-01T15:00:00.000Z', entrypoint), reply('2026-07-01T15:00:10.000Z')]);
      expect('launchMode' in source).toBe(false);
    },
  );

  test('a transcript without entrypoint has no launch mode', () => {
    const source = parse([prompt('2026-07-01T15:00:00.000Z'), reply('2026-07-01T15:00:10.000Z')]);
    expect('launchMode' in source).toBe(false);
  });

  test('a later record with another value does not override the first', () => {
    const source = parse([prompt('2026-07-01T15:00:00.000Z', 'cli'), reply('2026-07-01T15:00:10.000Z', 'sdk-cli')]);
    expect(source.launchMode).toBe('interactive');
  });

  test('the first declaration skips a non-string entrypoint', () => {
    const source = parse([prompt('2026-07-01T15:00:00.000Z', null), reply('2026-07-01T15:00:10.000Z', 'sdk-cli')]);
    expect(source.launchMode).toBe('exec');
  });

  test('file order wins over time order, and an undated first record counts', () => {
    const outOfOrder = parse([
      reply('2026-07-01T15:00:30.000Z', 'sdk-cli'),
      prompt('2026-07-01T15:00:00.000Z', 'cli'),
      reply('2026-07-01T15:00:10.000Z'),
    ]);
    expect(outOfOrder.launchMode).toBe('exec');
    const undatedFirst = parse([
      event({ type: 'permission-mode', sessionId: SESSION, entrypoint: 'sdk-cli' }),
      prompt('2026-07-01T15:00:00.000Z', 'cli'),
      reply('2026-07-01T15:00:10.000Z'),
    ]);
    expect(undatedFirst.launchMode).toBe('exec');
  });

  test('an agent file or a sidechain transcript declares no launch mode', () => {
    const agent = parse(
      [
        prompt('2026-07-01T15:00:00.000Z', 'sdk-cli', { isSidechain: true }),
        reply('2026-07-01T15:00:10.000Z', 'sdk-cli', { isSidechain: true }),
      ],
      { isAgentFile: true, sourceSessionId: 'agent-child' },
    );
    expect('launchMode' in agent).toBe(false);
    const sidechain = parse([
      prompt('2026-07-01T15:00:00.000Z', 'sdk-cli'),
      reply('2026-07-01T15:00:10.000Z', 'sdk-cli', { isSidechain: true }),
    ]);
    expect('launchMode' in sidechain).toBe(false);
  });

  test("a fork's launch mode comes from its own records, not the prefix it replays", () => {
    const origin = 'origin-launch';
    const replayed = [
      event({
        type: 'user',
        timestamp: '2026-07-01T14:00:00.000Z',
        uuid: 'fork-copy-0',
        parentUuid: null,
        sessionId: SESSION,
        entrypoint: 'cli',
        forkedFrom: { sessionId: origin, messageUuid: 'origin-user-0' },
        message: { role: 'user', content: 'Original prompt' },
      }),
      event({
        type: 'assistant',
        timestamp: '2026-07-01T14:00:10.000Z',
        uuid: 'fork-copy-1',
        parentUuid: 'fork-copy-0',
        requestId: 'req-origin-0',
        sessionId: SESSION,
        entrypoint: 'cli',
        forkedFrom: { sessionId: origin, messageUuid: 'origin-assistant-0' },
        message: {
          id: 'message-origin-0',
          model: 'claude-sonnet-4-6',
          usage: { input_tokens: 100, output_tokens: 10 },
        },
      }),
    ];
    const source = parse([
      ...replayed,
      event({ type: 'atis-latch', sessionId: SESSION }),
      prompt('2026-07-01T15:00:00.000Z', 'sdk-cli', { parentUuid: 'fork-copy-1' }),
      reply('2026-07-01T15:00:10.000Z', 'sdk-cli'),
    ]);
    expect(source.launchMode).toBe('exec');
  });
});
