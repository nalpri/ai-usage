import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseClaudeSessionFacts } from '@ai-usage/local-machine/claude-session-facts';
import { createCodexSessionParser } from '@ai-usage/local-machine/internal/codex-history';
import { scrubHarnessRecords } from './harness-record-shapes';

const toolPath = path.join(import.meta.dir, 'harness-record-shapes.ts');
const repositoryRoot = path.resolve(import.meta.dir, '..');

const PRIVATE_EMAIL = 'someone.private@example.org';
const PRIVATE_HOME_PATH = '/home/private-person/projects/secret-repo/notes.md';
const PRIVATE_PROMPT = 'Please refactor the payroll export for our biggest customer';
const PRIVATE_TOKEN = 'sk-live-0123456789abcdefghijklmnopqrstuvwxyzABCD';
const PRIVATE_TOOL_TYPE = 'free text';
const PRIVATE_ALIAS = 'my-private-alias';
const UNCATALOGUED_MODEL = 'acme-internal-model-7';
const PLACEHOLDER_KEY_PATTERN = /^k\d+$/;

const jsonLines = (...records: readonly unknown[]): string[] => records.map((record) => JSON.stringify(record));

/** Every number of a parsed result by path, so a scrubbed sample can be held to the original's facts. */
const numericFacts = (value: unknown, prefix = '', found: Record<string, number> = {}): Record<string, number> => {
  if (typeof value === 'number') {
    found[prefix] = value;
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      numericFacts(item, prefix === '' ? key : `${prefix}.${key}`, found);
    }
  }
  return found;
};

const TIMESTAMP_PATTERN = /"(\d{4}-\d{2}-\d{2}T[^"]+Z)"/g;

/**
 * The parsed report of a top-level Claude transcript, named by the session id its last record
 * carries (the scrub replaces it). A session's own records are a suffix of its transcript, and a
 * foreign name would read every record as a copy replayed from another session (ADR 0099).
 */
const reportOf = (recordLines: readonly string[]) => {
  const parsed: { sessionId?: unknown }[] = recordLines.map((line) => JSON.parse(line));
  const sessionId = parsed.findLast((record) => typeof record.sessionId === 'string')?.sessionId;
  if (typeof sessionId !== 'string') {
    throw new Error('expected the records to carry a session id');
  }
  return parseClaudeSessionFacts({ records: parsed, repository: null, sourceSessionId: sessionId })?.report;
};

describe('Claude record shapes', () => {
  const lines = jsonLines(
    {
      cwd: PRIVATE_HOME_PATH,
      message: { content: `${PRIVATE_PROMPT} — mail ${PRIVATE_EMAIL}`, role: 'user' },
      sessionId: 'private-session',
      timestamp: '2026-07-01T08:00:00.000Z',
      type: 'user',
      uuid: 'user-1',
    },
    {
      message: {
        content: [
          {
            id: 'toolu_1',
            input: { model: PRIVATE_ALIAS, path: PRIVATE_HOME_PATH, type: PRIVATE_TOOL_TYPE },
            name: 'Edit',
            type: 'tool_use',
          },
        ],
        id: 'message-1',
        model: UNCATALOGUED_MODEL,
        role: 'assistant',
        stop_reason: 'tool_use',
        usage: { cache_creation_input_tokens: 5, cache_read_input_tokens: 3, input_tokens: 10, output_tokens: 2 },
      },
      parentUuid: 'user-1',
      requestId: 'request-1',
      timestamp: '2026-07-01T08:00:01.000Z',
      toolUseResult: { [PRIVATE_HOME_PATH]: { token: PRIVATE_TOKEN }, agentId: 'agent-1' },
      type: 'assistant',
      uuid: 'assistant-1',
    },
  );

  test('no private value or key survives, while discriminators and counters stay', () => {
    const output = scrubHarnessRecords('claude', lines).join('\n');

    for (const secret of [
      PRIVATE_EMAIL,
      PRIVATE_HOME_PATH,
      '/home/',
      PRIVATE_PROMPT,
      PRIVATE_TOKEN,
      PRIVATE_TOOL_TYPE,
      PRIVATE_ALIAS,
      UNCATALOGUED_MODEL,
      'private-session',
      'Edit',
    ]) {
      expect(output).not.toContain(secret);
    }
    const [user, assistant] = scrubHarnessRecords('claude', lines).map((line) => JSON.parse(line));
    expect(user).toMatchObject({ message: { role: 'user' }, type: 'user' });
    expect(assistant.message.content[0].type).toBe('tool_use');
    expect(assistant.message.model).toBe('model-1');
    expect(assistant.message.usage).toEqual({
      cache_creation_input_tokens: 5,
      cache_read_input_tokens: 3,
      input_tokens: 10,
      output_tokens: 2,
    });
    // A tool call's input is not read field by field: its known-looking names become placeholders.
    expect(Object.keys(assistant.message.content[0].input).every((key) => PLACEHOLDER_KEY_PATTERN.test(key))).toBe(
      true,
    );
    expect(Object.keys(assistant.toolUseResult)).toEqual(['k4', 'agentId']);
    expect(assistant.parentUuid).toBe(user.uuid);
    expect(Date.parse(assistant.timestamp)).toBeGreaterThan(Date.parse(user.timestamp));
  });

  test('keeps a catalogued model and the token facts of the committed streamed sample', async () => {
    const sample = await Bun.file(
      path.join(repositoryRoot, 'packages/local-machine/src/test-fixtures/claude-streamed-usage.jsonl'),
    ).text();
    const factsOf = (records: readonly string[]) =>
      parseClaudeSessionFacts({
        records: records.filter(Boolean).map((line) => JSON.parse(line)),
        repository: null,
        sourceSessionId: 'shape-sample',
      });

    const scrubbed = scrubHarnessRecords('claude', sample.split('\n'));
    const original = factsOf(sample.split('\n'));
    const shaped = factsOf(scrubbed);

    expect(scrubbed.join('\n')).toContain('"model":"claude-sonnet-4-6"');
    expect(shaped?.report.tokens).toEqual(original?.report.tokens);
    expect(shaped?.report.rejectedMetricRecords).toBe(original?.report.rejectedMetricRecords);
    expect(original?.report.tokens).toEqual({ cr: 5, cw: 6, in: 16, out: 13 });
  });

  test('keeps what the parser compares: the synthetic reply, tool names, prompt usability and timing', () => {
    const at = (seconds: number) => new Date(Date.parse('2026-07-14T16:20:07.250Z') + seconds * 1000).toISOString();
    const base = { cwd: PRIVATE_HOME_PATH, isSidechain: false, sessionId: 'private-session' };
    const records = jsonLines(
      { ...base, message: { content: 'ok', role: 'user' }, timestamp: at(0), type: 'user', uuid: 'u0' },
      {
        ...base,
        message: { content: '<command-name>/clear</command-name>', role: 'user' },
        parentUuid: 'u0',
        timestamp: at(1),
        type: 'user',
        uuid: 'u1',
      },
      {
        ...base,
        message: { content: [{ text: PRIVATE_PROMPT, type: 'text' }], role: 'user' },
        parentUuid: 'u1',
        timestamp: at(40),
        type: 'user',
        uuid: 'u2',
      },
      {
        ...base,
        message: {
          content: [
            { id: 'toolu_bash', input: { command: `cat ${PRIVATE_HOME_PATH}` }, name: 'Bash', type: 'tool_use' },
          ],
          id: 'msg-1',
          model: 'claude-sonnet-4-6',
          role: 'assistant',
          usage: { cache_creation_input_tokens: 7, cache_read_input_tokens: 11, input_tokens: 13, output_tokens: 17 },
        },
        parentUuid: 'u2',
        requestId: 'req-1',
        timestamp: at(52),
        type: 'assistant',
        uuid: 'a1',
      },
      {
        ...base,
        message: { content: [{ content: 'done', tool_use_id: 'toolu_bash', type: 'tool_result' }], role: 'user' },
        parentUuid: 'a1',
        timestamp: at(75),
        type: 'user',
        uuid: 'u3',
      },
      {
        ...base,
        message: {
          content: [{ text: 'No response requested.', type: 'text' }],
          id: 'msg-2',
          model: '<synthetic>',
          role: 'assistant',
          usage: { cache_creation_input_tokens: 0, cache_read_input_tokens: 0, input_tokens: 0, output_tokens: 0 },
        },
        parentUuid: 'u3',
        timestamp: at(76),
        type: 'assistant',
        uuid: 'a2',
      },
      { ...base, durationMs: 36_250, parentUuid: 'a2', subtype: 'turn_duration', timestamp: at(77), type: 'system' },
    );
    const scrubbed = scrubHarnessRecords('claude', records);
    const original = reportOf(records);

    expect(original?.turns).toBe(1);
    expect(original?.calls).toBe(1);
    expect(numericFacts(reportOf(scrubbed))).toEqual(numericFacts(original));
    const output = scrubbed.join('\n');
    expect(output).toContain('"model":"<synthetic>"');
    expect(output).toContain('"name":"Bash"');
    expect(output).toContain('"durationMs":36250');
    for (const secret of [PRIVATE_PROMPT, PRIVATE_HOME_PATH, 'private-session', 'command-name', 'No response']) {
      expect(output).not.toContain(secret);
    }
  });

  describe('a forked transcript keeps its replay marks', () => {
    const at = (seconds: number) => new Date(Date.parse('2026-07-14T16:20:07.250Z') + seconds * 1000).toISOString();
    const prompt = (sessionId: string, seconds: number, uuid: string) => ({
      cwd: PRIVATE_HOME_PATH,
      message: { content: [{ text: PRIVATE_PROMPT, type: 'text' }], role: 'user' },
      sessionId,
      timestamp: at(seconds),
      type: 'user',
      uuid,
    });
    const call = (sessionId: string, seconds: number, index: number, inputTokens: number) => ({
      cwd: PRIVATE_HOME_PATH,
      message: {
        content: [{ text: 'Done.', type: 'text' }],
        id: `msg-${index}`,
        model: 'claude-sonnet-4-6',
        role: 'assistant',
        usage: { input_tokens: inputTokens, output_tokens: 10 },
      },
      requestId: `req-${index}`,
      sessionId,
      timestamp: at(seconds),
      type: 'assistant',
      uuid: `a${index}`,
    });
    const ownRecords = (fork: string) => [prompt(fork, 60, 'own-u'), call(fork, 61, 9, 7)];
    const forkedFrom = (record: { sessionId: string; uuid: string }) => ({
      ...record,
      forkedFrom: { messageUuid: record.uuid, sessionId: 'origin-private-session' },
      sessionId: 'fork-private-session',
    });

    test.each([
      {
        name: 'forkedFrom',
        records: () => [
          forkedFrom(prompt('origin-private-session', 0, 'u0')),
          forkedFrom(call('origin-private-session', 1, 1, 100)),
          { snapshot: { [PRIVATE_HOME_PATH]: 'x' }, type: 'file-history-snapshot' },
          forkedFrom(call('origin-private-session', 2, 2, 200)),
          { sessionId: 'fork-private-session', type: 'atis-latch' },
          ...ownRecords('fork-private-session'),
        ],
      },
      {
        name: 'a kept origin session id',
        records: () => [
          prompt('origin-private-session', 0, 'u0'),
          call('origin-private-session', 1, 1, 100),
          { type: 'file-history-delta' },
          { type: 'started' },
          { type: 'launched' },
          call('origin-private-session', 2, 2, 200),
          { customTitle: 'Private title', sessionId: 'fork-private-session', type: 'custom-title' },
          ...ownRecords('fork-private-session'),
        ],
      },
    ])('the replayed calls stay out after scrubbing a fork encoded with $name', ({ records }) => {
      const forkLines = jsonLines(...records());
      const original = reportOf(forkLines);

      expect(original?.calls).toBe(1);
      // The end-of-prefix record types (`atis-latch`, `custom-title`) are outside the kept type
      // literals, so the scrubbed sample counts one unrecognized record more; usage is held exact.
      const { unrecognizedRecords: _scrubbedType, ...scrubbedFacts } = numericFacts(
        reportOf(scrubHarnessRecords('claude', forkLines)),
      );
      const { unrecognizedRecords: _originalType, ...originalFacts } = numericFacts(original);
      expect(scrubbedFacts).toEqual(originalFacts);
    });
  });
});

const codexUsage = (input: number, cached: number, output: number) => ({
  cached_input_tokens: cached,
  input_tokens: input,
  output_tokens: output,
  total_tokens: input + output,
});

/** A Codex rollout of three tasks, each with its start and turn context; the third resets the totals. */
const codexSession = (thirdTask: { last: ReturnType<typeof codexUsage>; total: ReturnType<typeof codexUsage> }) => {
  const at = (seconds: number) => new Date(Date.parse('2026-07-02T09:00:00.000Z') + seconds * 1000).toISOString();
  const task = (index: number, start: number, usage: { last: object; total: object }) => [
    { payload: { turn_id: `turn-${index}`, type: 'task_started' }, timestamp: at(start), type: 'event_msg' },
    { payload: { model: 'gpt-5.6-sol', turn_id: `turn-${index}` }, timestamp: at(start + 1), type: 'turn_context' },
    {
      payload: { message: `${PRIVATE_PROMPT} ${index} at ${PRIVATE_HOME_PATH}`, type: 'user_message' },
      timestamp: at(start + 2),
      type: 'event_msg',
    },
    {
      payload: { info: { last_token_usage: usage.last, total_token_usage: usage.total }, type: 'token_count' },
      timestamp: at(start + 30),
      type: 'event_msg',
    },
    { payload: { turn_id: `turn-${index}`, type: 'task_complete' }, timestamp: at(start + 60), type: 'event_msg' },
  ];
  return jsonLines(
    {
      payload: { cwd: PRIVATE_HOME_PATH, id: 'codex-shape-session', originator: PRIVATE_EMAIL },
      timestamp: at(0),
      type: 'session_meta',
    },
    ...task(1, 10, { last: codexUsage(100, 40, 20), total: codexUsage(100, 40, 20) }),
    ...task(2, 100, { last: codexUsage(150, 60, 30), total: codexUsage(250, 100, 50) }),
    ...task(3, 200, thirdTask),
  );
};

const codexTotals = (lines: readonly string[]) => {
  const parser = createCodexSessionParser(false);
  for (const line of lines) {
    parser.visit(line);
  }
  const { session } = parser.finish();
  return {
    rejectedMetricRecords: session.rejectedMetricRecords,
    tcr: session.tcr,
    tin: session.tin,
    tout: session.tout,
  };
};

describe('Codex record shapes', () => {
  test('a recovered cumulative reset parses to the same totals and rejections after scrubbing', () => {
    const lines = codexSession({ last: codexUsage(30, 10, 5), total: codexUsage(30, 10, 5) });

    const original = codexTotals(lines);
    const scrubbed = scrubHarnessRecords('codex', lines);

    expect(original.rejectedMetricRecords).toBe(0);
    expect(original.tin + original.tout).toBeGreaterThan(0);
    expect(codexTotals(scrubbed)).toEqual(original);
    const output = scrubbed.join('\n');
    for (const secret of [PRIVATE_PROMPT, PRIVATE_HOME_PATH, PRIVATE_EMAIL, 'codex-shape-session']) {
      expect(output).not.toContain(secret);
    }
    expect(output).toContain('"model":"gpt-5.6-sol"');
  });

  test('an unrecoverable decrease stays rejected the same way after scrubbing', () => {
    const lines = codexSession({ last: codexUsage(30, 10, 5), total: codexUsage(40, 10, 5) });

    const original = codexTotals(lines);

    expect(original.rejectedMetricRecords).toBe(1);
    expect(codexTotals(scrubHarnessRecords('codex', lines))).toEqual(original);
  });

  /**
   * Codex writes `timestamp`, `type` and the payload's `type` before anything else, and the parser
   * gates a line on its first 300 bytes, so a fixture keeps that order.
   */
  const codexLine = (record: { payload: Record<string, unknown>; timestamp: string; type: string }): string => {
    const { type: payloadType, ...rest } = record.payload;
    const payload = payloadType === undefined ? rest : { ...Object.fromEntries([['type', payloadType]]), ...rest };
    return JSON.stringify(
      Object.fromEntries([
        ['timestamp', record.timestamp],
        ['type', record.type],
        ['payload', payload],
      ]),
    );
  };
  const birthMs = Date.parse('2026-07-19T21:47:13.418Z');
  const childAt = (seconds: number) => new Date(birthMs + seconds * 1000).toISOString();
  const epochSeconds = (seconds: number) => Math.floor(birthMs / 1000) + seconds;
  /** A spawned child rollout: its tasks carry their recorded start in epoch seconds, as Codex writes them. */
  const childRollout = (source: unknown, extra: Record<string, unknown> = {}) => {
    const task = (index: number, start: number, usage: ReturnType<typeof codexUsage>, total: object) => [
      {
        payload: { started_at: epochSeconds(start), turn_id: `turn-${index}`, type: 'task_started' },
        timestamp: childAt(start),
        type: 'event_msg',
      },
      { payload: { model: 'gpt-5.6-sol', turn_id: `turn-${index}` }, timestamp: childAt(start), type: 'turn_context' },
      {
        payload: {
          content: [{ text: `${PRIVATE_PROMPT} ${index}`, type: 'input_text' }],
          role: 'user',
          type: 'message',
        },
        timestamp: childAt(start + 1),
        type: 'response_item',
      },
      {
        payload: {
          arguments: JSON.stringify({ cmd: `ls ${PRIVATE_HOME_PATH}` }),
          call_id: `call-${index}`,
          internal_chat_message_metadata_passthrough: { turn_id: `turn-${index}` },
          name: 'exec_command',
          type: 'function_call',
        },
        timestamp: childAt(start + 4),
        type: 'response_item',
      },
      {
        payload: { info: { last_token_usage: usage, total_token_usage: total }, type: 'token_count' },
        timestamp: childAt(start + 9),
        type: 'event_msg',
      },
      {
        payload: {
          completed_at: epochSeconds(start + 12),
          duration_ms: 11_600,
          turn_id: `turn-${index}`,
          type: 'task_complete',
        },
        timestamp: childAt(start + 12),
        type: 'event_msg',
      },
    ];
    return [
      {
        payload: { cwd: PRIVATE_HOME_PATH, id: 'child-thread', source, timestamp: childAt(0), ...extra },
        timestamp: childAt(0),
        type: 'session_meta',
      },
      ...task(1, 1, codexUsage(400, 300, 20), codexUsage(400, 300, 20)),
      ...task(2, 30, codexUsage(500, 450, 25), codexUsage(900, 750, 45)),
    ].map(codexLine);
  };
  const codexFacts = (lines: readonly string[]) => {
    const parser = createCodexSessionParser(false);
    for (const line of lines) {
      parser.visit(line);
    }
    return numericFacts(parser.finish().session);
  };

  test('a spawned child rollout keeps its timing, tool calls and totals after scrubbing', () => {
    const lines = childRollout(
      { subagent: { thread_spawn: { agent_nickname: PRIVATE_ALIAS, depth: 1, parent_thread_id: 'parent-thread' } } },
      { thread_source: 'subagent' },
    );

    const original = codexFacts(lines);
    const scrubbed = scrubHarnessRecords('codex', lines);

    expect(original.tin).toBe(150);
    expect(original.tcr).toBe(750);
    expect(original.tools).toBe(2);
    expect(original.activeDurationMs).toBeGreaterThan(0);
    expect(codexFacts(scrubbed)).toEqual(original);
    const output = scrubbed.join('\n');
    expect(output).toContain('"thread_source":"subagent"');
    expect(output).toContain('"name":"exec_command"');
    for (const secret of [PRIVATE_PROMPT, PRIVATE_HOME_PATH, PRIVATE_ALIAS, 'child-thread', 'parent-thread']) {
      expect(output).not.toContain(secret);
    }
  });

  test('a guardian, an exec launch and synthetic turn ids keep the literals the parsers compare', () => {
    const guardian = childRollout(JSON.stringify({ subagent: { other: 'guardian' } }), { parent_thread_id: '' });
    const launched = childRollout('exec').map((line) =>
      line.replaceAll('"turn-1"', '"rollout-1"').replaceAll('"turn-2"', '"external-import-turn-2"'),
    );

    for (const lines of [guardian, launched]) {
      expect(codexFacts(scrubHarnessRecords('codex', lines))).toEqual(codexFacts(lines));
    }
    const [guardianMeta] = scrubHarnessRecords('codex', guardian).map((line) => JSON.parse(line));
    expect(JSON.parse(guardianMeta.payload.source)).toEqual({ subagent: { other: 'guardian' } });
    expect(guardianMeta.payload.parent_thread_id).toBe('');
    const launchedOutput = scrubHarnessRecords('codex', launched).join('\n');
    expect(launchedOutput).toContain('"source":"exec"');
    expect(launchedOutput).toContain('"turn_id":"rollout-1"');
    expect(launchedOutput).toContain('"turn_id":"external-import-turn-2"');
  });

  test('every instant moves by one whole-second shift that starts the first record at its month, durations unchanged', () => {
    // An older instant inside a field the parsers do not read moves too, but does not anchor the shift.
    const lines = childRollout('exec', { snapshot_taken: '2025-03-04T05:06:07.000Z' });
    const scrubbed = scrubHarnessRecords('codex', lines);
    const instants = (text: readonly string[]) => [...text.join('\n').matchAll(TIMESTAMP_PATTERN)].map(([, at]) => at);

    const before = instants(lines).map((at) => Date.parse(at ?? ''));
    const after = instants(scrubbed).map((at) => Date.parse(at ?? ''));
    const shiftMs = (after[0] ?? 0) - (before[0] ?? 0);

    expect(new Date(after[0] ?? 0).toISOString()).toBe('2026-07-01T00:00:00.418Z');
    expect(Number.isInteger(shiftMs / 1000)).toBe(true);
    expect(after).toEqual(before.map((instant) => instant + shiftMs));
    const records = scrubbed.map((line) => JSON.parse(line));
    const started = records.find((record) => record.payload.type === 'task_started');
    const completed = records.find((record) => record.payload.type === 'task_complete');
    expect(started.payload.started_at).toBe(epochSeconds(1) + shiftMs / 1000);
    expect(completed.payload.completed_at).toBe(epochSeconds(13) + shiftMs / 1000);
    expect(completed.payload.duration_ms).toBe(11_600);
    for (const at of instants(lines)) {
      expect(scrubbed.join('\n')).not.toContain(at ?? '');
    }
  });
});

describe('the command line', () => {
  test('prints every record of the named file in order and refuses a line that is not JSON', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'harness-record-shapes-'));
    try {
      const file = path.join(root, 'session.jsonl');
      const lines = codexSession({ last: codexUsage(30, 10, 5), total: codexUsage(30, 10, 5) });
      await writeFile(file, `${lines.join('\n')}\n`);
      const run = Bun.spawnSync(['bun', toolPath, '--harness', 'codex', file], { stderr: 'pipe', stdout: 'pipe' });

      expect(run.exitCode).toBe(0);
      expect(run.stdout.toString()).toBe(`${scrubHarnessRecords('codex', lines).join('\n')}\n`);

      await writeFile(file, `${lines[0]}\n{"type":\n`);
      const broken = Bun.spawnSync(['bun', toolPath, '--harness', 'codex', file], { stderr: 'pipe', stdout: 'pipe' });
      expect(broken.exitCode).not.toBe(0);
      expect(broken.stderr.toString()).toContain('Line 2 is not valid JSON');
      expect(broken.stdout.toString()).toBe('');
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});
