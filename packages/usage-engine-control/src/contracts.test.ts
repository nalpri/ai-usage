import { describe, expect, test } from 'bun:test';
import { parseCanonicalInstant } from '@ai-usage/report-core/canonical-instant';
import { harnessKeys } from '@ai-usage/report-core/harness-metadata';
import { sessionSourceDefinitions } from '@ai-usage/report-core/source-control';
import type { WorkThreadCommand, WorkThreadCommandResult } from '@ai-usage/report-core/work-thread';
import {
  boundUsageEngineDelegationConfigIssues,
  boundUsageEngineReviewMessage,
  classifyUsageEngineRetry,
  parseUsageEngineCommand,
  parseUsageEngineCommandCancellationResult,
  parseUsageEngineCommandCompletion,
  parseUsageEngineCommandId,
  parseUsageEngineCommandRequest,
  parseUsageEngineCommandResult,
  parseUsageEngineDelegationConfigOutput,
  parseUsageEngineDelegationStartOutput,
  parseUsageEngineErrorResponse,
  parseUsageEngineEvent,
  parseUsageEngineForegroundOutcome,
  parseUsageEngineMergePreviewOutput,
  parseUsageEngineProjectGroupReferenceCommand,
  parseUsageEngineProtocolVersion,
  parseUsageEngineReplayCursor,
  parseUsageEngineReviewAttemptOutput,
  parseUsageEngineStatus,
  parseUsageEngineWorkThreadOutput,
  parseWebUsageEngineCommand,
  USAGE_ENGINE_PROTOCOL_VERSION,
  type UsageEngineCommandCompletion,
  UsageEngineContractError,
  usageEngineControlBounds,
  usageEngineMaxReviewMessageBytes,
  usageEngineReportSourceIdsFor,
} from './contracts';
import { stabilizeUsageEngineCommandResult, stabilizeUsageEngineEvent } from './errors';
import { fixtureGeneratedAt, fixtureInstanceId, fixtureStatus } from './test-fixtures';

/** What a contract failure exposes besides its message: its reason and the first issue path. */
const contractFailure = (parse: () => unknown): { readonly path: string | null; readonly reason: string } => {
  try {
    parse();
  } catch (error) {
    if (error instanceof UsageEngineContractError) {
      return { path: error.issues[0]?.path ?? null, reason: error.reason };
    }
    throw error;
  }
  throw new Error('Expected a contract failure.');
};

const WORK_THREAD_ID = '11111111-1111-4111-8111-111111111111';
const WORK_THREAD_COMMAND_ID = '22222222-2222-4222-8222-222222222222';
const WORK_THREAD_LINK_ID = '33333333-3333-4333-8333-333333333333';

describe('fresh report selection', () => {
  test.each([
    [null, false, ['claude.sessions', 'codex.sessions', 'opencode.sessions', 'rtk.savings']],
    [null, true, ['claude.sessions', 'codex.sessions', 'opencode.sessions', 'cursor.sessions', 'rtk.savings']],
    ['claude', false, ['claude.sessions', 'rtk.savings']],
    ['claude', true, ['claude.sessions', 'rtk.savings']],
    ['codex', false, ['codex.sessions', 'rtk.savings']],
    ['codex', true, ['codex.sessions', 'rtk.savings']],
    ['opencode', false, ['opencode.sessions', 'rtk.savings']],
    ['opencode', true, ['opencode.sessions', 'rtk.savings']],
    ['cursor', false, []],
    ['cursor', true, ['cursor.sessions', 'rtk.savings']],
  ] as const)('selects %s with includeCursor=%s in catalogue order', (harness, includeCursor, expected) => {
    expect(usageEngineReportSourceIdsFor({ harness, includeCursor })).toEqual(expected);
  });

  test.each(harnessKeys)('refreshes the only session source for %s', (harness) => {
    const selection = { harness, includeCursor: true };
    const command = { command: 'collect-fresh-report', ...selection } as const;
    expect(parseUsageEngineCommand(command)).toEqual(command);
    const matches = sessionSourceDefinitions.filter(({ harnessKey }) => harnessKey === harness);
    expect(matches).toHaveLength(1);
    expect(usageEngineReportSourceIdsFor(selection)).toEqual([...matches.map(({ id }) => id), 'rtk.savings']);
  });
});

describe('narrow project group reference command parser', () => {
  const reference = `project-source:${'a'.repeat(64)}`;
  const group = { id: 'group-a', name: 'Group A', sources: [reference] };
  const command = { command: 'replace-project-groups-by-reference', projectGroups: [group], revision: 'revision-a' };

  test.each([
    { ...command, projectGroups: [] },
    command,
    { ...command, projectGroups: [{ ...group, sources: [reference, `project-source:${'b'.repeat(64)}`] }] },
    { ...command, projectGroups: [{ ...group, name: 'é'.repeat(usageEngineControlBounds.maxMessageBytes / 2) }] },
  ])('accepts and preserves the same reference command as the general parsers: %j', (input) => {
    expect(parseUsageEngineProjectGroupReferenceCommand(input) as unknown).toEqual(input);
    expect(parseUsageEngineProjectGroupReferenceCommand(input) as unknown).toEqual(parseUsageEngineCommand(input));
    expect(parseUsageEngineProjectGroupReferenceCommand(input) as unknown).toEqual(parseWebUsageEngineCommand(input));
  });

  test.each([
    { ...command, extra: true },
    { command: command.command, projectGroups: command.projectGroups },
    { ...command, projectGroups: null },
    { ...command, projectGroups: null, 'projectGroups.0': 1 },
    { ...command, projectGroups: Array.from({ length: usageEngineControlBounds.maxProjectGroups + 1 }, () => group) },
    { ...command, projectGroups: [group, group] },
    { ...command, projectGroups: [{ ...group, extra: true }] },
    { ...command, projectGroups: [{ id: group.id, name: group.name }] },
    { ...command, projectGroups: [{ ...group, id: '' }] },
    { ...command, projectGroups: [{ ...group, name: '' }] },
    { ...command, projectGroups: [{ ...group, name: 'é'.repeat(usageEngineControlBounds.maxMessageBytes / 2 + 1) }] },
    { ...command, projectGroups: [{ ...group, sources: [] }] },
    { ...command, projectGroups: [{ ...group, sources: [reference, reference] }] },
    { ...command, projectGroups: [{ ...group, sources: ['/private/worktree'] }] },
    { ...command, projectGroups: [{ ...group, sources: [`project-source:${'A'.repeat(64)}`] }] },
    { ...command, projectGroups: [{ ...group, sources: [`project-source:${'a'.repeat(63)}`] }] },
    { ...command, revision: '' },
    { ...command, revision: null },
    { ...command, revision: 'revision with spaces' },
    { ...command, revision: 'x'.repeat(usageEngineControlBounds.maxCommandBytes) },
  ])('rejects malformed reference commands with the same typed failure: %j', (input) => {
    expect(() => parseUsageEngineProjectGroupReferenceCommand(input)).toThrow(UsageEngineContractError);
    let generalError: unknown;
    try {
      parseUsageEngineCommand(input);
    } catch (error) {
      generalError = error;
    }
    expect(generalError).toBeInstanceOf(UsageEngineContractError);
    expect(() => parseUsageEngineProjectGroupReferenceCommand(input)).toThrow(
      generalError instanceof Error ? generalError.message : 'Expected general parser rejection',
    );
    expect(() => parseWebUsageEngineCommand(input)).toThrow(UsageEngineContractError);
  });

  test.each([null, [], undefined, 7, 'publish', {}, { command: 7 }].map((input) => ({ input })))(
    'rejects a non-command envelope: %j',
    ({ input }) => {
      expect(() => parseUsageEngineProjectGroupReferenceCommand(input)).toThrow(UsageEngineContractError);
    },
  );

  test.each(['publish', 'detect-all', 'run-all-enabled', 'collect-fresh-quota'])(
    'rejects the otherwise valid unrelated %s command',
    (kind) => {
      const unrelated = { command: kind };
      expect(parseUsageEngineCommand(unrelated)).toEqual(unrelated);
      expect(() => parseUsageEngineProjectGroupReferenceCommand(unrelated)).toThrow('command kind is invalid');
    },
  );

  test.each([
    [{ ...command, extra: true }, 'Usage engine replace-project-groups-by-reference command contains unknown fields.'],
    [
      { command: command.command, projectGroups: [] },
      'Usage engine replace-project-groups-by-reference command contains unknown fields.',
    ],
    [{ ...command, projectGroups: null }, 'Usage engine project group references are invalid or exceed their limit.'],
    [
      { ...command, projectGroups: Array.from({ length: usageEngineControlBounds.maxProjectGroups + 1 }, () => group) },
      'Usage engine project group references are invalid or exceed their limit.',
    ],
    [{ ...command, projectGroups: [group, group] }, 'Usage engine project group reference IDs must be unique.'],
    [
      { ...command, projectGroups: [{ ...group, extra: true }] },
      'Usage engine project group reference contains unknown or missing fields.',
    ],
    [
      { ...command, projectGroups: [{ id: group.id, name: group.name }] },
      'Usage engine project group reference contains unknown or missing fields.',
    ],
    [
      { ...command, projectGroups: ['group'] },
      'Usage engine project group reference contains unknown or missing fields.',
    ],
    [{ ...command, projectGroups: [{ ...group, id: '' }] }, 'Project group ID is invalid or exceeds its byte limit.'],
    [
      { ...command, projectGroups: [{ ...group, name: '' }] },
      'Project group name is invalid or exceeds its byte limit.',
    ],
    [
      { ...command, projectGroups: [{ ...group, sources: [] }] },
      'Usage engine project group source references are invalid.',
    ],
    [
      { ...command, projectGroups: [{ ...group, sources: [reference, reference] }] },
      'Usage engine project group source references must be unique.',
    ],
    [
      { ...command, projectGroups: [{ ...group, sources: ['/private/worktree'] }] },
      'Usage engine project source reference is invalid.',
    ],
    [{ ...command, revision: '' }, 'Usage engine publication revision is invalid.'],
    [null, 'Usage engine command must be an object.'],
    [{ command: 7 }, 'Usage engine command must be an object.'],
    // Several faults at once: the editor shows the first one in the order the hand parser checked
    // (command keys, then each group in turn: its keys, sources, ID, ID uniqueness, each source,
    // source uniqueness, name; then the revision).
    [
      { ...command, projectGroups: null, 'projectGroups.0': 1 },
      'Usage engine replace-project-groups-by-reference command contains unknown fields.',
    ],
    [
      { ...command, extra: true, projectGroups: [{ ...group, id: '' }] },
      'Usage engine replace-project-groups-by-reference command contains unknown fields.',
    ],
    [
      { ...command, projectGroups: null, revision: '' },
      'Usage engine project group references are invalid or exceed their limit.',
    ],
    [
      { ...command, projectGroups: [{ ...group, id: '' }], revision: '' },
      'Project group ID is invalid or exceeds its byte limit.',
    ],
    [
      { ...command, projectGroups: [{ id: 'g', name: '', sources: [] }] },
      'Usage engine project group source references are invalid.',
    ],
    [
      { ...command, projectGroups: [{ id: '', name: 'n', sources: [] }] },
      'Usage engine project group source references are invalid.',
    ],
    [
      { ...command, projectGroups: [{ id: 'g', name: '', sources: ['bad'] }] },
      'Usage engine project source reference is invalid.',
    ],
    [
      { ...command, projectGroups: [{ ...group, id: 7, sources: [reference, reference] }] },
      'Project group ID is invalid or exceeds its byte limit.',
    ],
    [
      { ...command, projectGroups: [{ ...group, name: '', sources: [reference, reference] }] },
      'Usage engine project group source references must be unique.',
    ],
    [
      { ...command, projectGroups: [group, group, { ...group, id: 'group-b', name: '' }] },
      'Usage engine project group reference IDs must be unique.',
    ],
    [
      { ...command, projectGroups: [group, { ...group, extra: true }, group] },
      'Usage engine project group reference contains unknown or missing fields.',
    ],
    [
      { ...command, projectGroups: [{ ...group, name: '' }, { id: 'group-b' }] },
      'Project group name is invalid or exceeds its byte limit.',
    ],
  ])('keeps the text the project group editor shows for %j', (input, message) => {
    let thrown: unknown;
    try {
      parseUsageEngineProjectGroupReferenceCommand(input);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(UsageEngineContractError);
    expect(thrown instanceof Error ? thrown.message : null).toBe(message);
  });

  test('rejects cyclic and oversized envelopes before reading their fields', () => {
    const cyclic: Record<string, unknown> = { ...command };
    cyclic.extra = cyclic;
    expect(() => parseUsageEngineProjectGroupReferenceCommand(cyclic)).toThrow('not serializable');
    expect(() =>
      parseUsageEngineProjectGroupReferenceCommand({
        ...command,
        extra: 'x'.repeat(usageEngineControlBounds.maxCommandBytes),
      }),
    ).toThrow('exceeds its byte limit');
  });
});

describe('work-thread control contracts', () => {
  const create: WorkThreadCommand = {
    commandId: WORK_THREAD_COMMAND_ID,
    intent: 'change',
    links: [{ key: 'github.com/owner/repo#7', kind: 'pull-request' }],
    objective: null,
    op: 'create',
    projectLabel: 'Project',
    title: 'Follow the change',
  };
  const wait: Extract<WorkThreadCommand, { op: 'set-follow-state' }> = {
    acknowledgedRemainders: [],
    commandId: WORK_THREAD_COMMAND_ID,
    expectedRevision: 1,
    op: 'set-follow-state',
    reason: null,
    threadId: WORK_THREAD_ID,
    to: 'waiting',
    waitingFor: 'A review',
    waitingOn: {
      kind: 'pull-request-review',
      linkKey: 'github.com/owner/repo#7',
      since: parseCanonicalInstant(fixtureGeneratedAt),
    },
  };

  test('round-trips every operation through the engine and browser parsers', () => {
    const inputs: readonly WorkThreadCommand[] = [
      create,
      wait,
      {
        commandId: WORK_THREAD_COMMAND_ID,
        key: 'session:machine/claude/session',
        kind: 'session',
        op: 'link',
        threadId: WORK_THREAD_ID,
      },
      { commandId: WORK_THREAD_COMMAND_ID, linkId: WORK_THREAD_LINK_ID, op: 'detach-link', threadId: WORK_THREAD_ID },
      { commandId: WORK_THREAD_COMMAND_ID, note: 'Keep following', op: 'set-note', threadId: WORK_THREAD_ID },
      { commandId: WORK_THREAD_COMMAND_ID, op: 'rename', threadId: WORK_THREAD_ID, title: 'Renamed' },
    ];
    for (const input of inputs) {
      const command = { command: 'work-thread', input } as const;
      expect(parseUsageEngineCommand(JSON.parse(JSON.stringify(command)))).toEqual(command);
      expect(parseWebUsageEngineCommand(command)).toEqual(command);
    }
  });

  test('rejects unknown wrapper, command, link, and waiting fields and malformed inputs', () => {
    expect(() => parseUsageEngineCommand({ command: 'work-thread', input: create, extra: true })).toThrow();
    expect(() => parseUsageEngineCommand({ command: 'work-thread' })).toThrow();
    const invalidInputs = [
      { ...create, extra: true },
      { ...create, commandId: 'not-an-id' },
      { ...create, links: [{ ...create.links[0], extra: true }] },
      { ...create, links: [{ key: '/local/path', kind: 'pull-request' }] },
      { ...wait, expectedRevision: 0 },
      { ...wait, waitingOn: { ...wait.waitingOn, extra: true } },
      { ...wait, to: 'done' },
    ];
    for (const input of invalidInputs) {
      expect(() => parseUsageEngineCommand({ command: 'work-thread', input })).toThrow();
    }
  });

  test('successes, replay, and typed failures all round-trip as succeeded completions', () => {
    const results: readonly WorkThreadCommandResult[] = [
      { applied: true, followRevision: 2, ok: true, threadId: WORK_THREAD_ID },
      { applied: false, followRevision: 2, ok: true, threadId: WORK_THREAD_ID },
      { currentRevision: 2, failure: 'revision-conflict', message: 'Refresh the thread.', ok: false },
      { currentRevision: null, failure: 'not-found', message: 'Thread is missing.', ok: false },
      { currentRevision: 2, failure: 'invalid-transition', message: 'Already following.', ok: false },
      { currentRevision: 2, failure: 'invalid-link', message: 'Link is unavailable.', ok: false },
    ];
    for (const result of results) {
      const completion: UsageEngineCommandCompletion = {
        command: 'work-thread',
        commandId: parseUsageEngineCommandId(WORK_THREAD_COMMAND_ID),
        completedAt: fixtureGeneratedAt,
        output: { kind: 'work-thread', result },
        state: 'succeeded',
      };
      expect(parseUsageEngineCommandCompletion(JSON.parse(JSON.stringify(completion)))).toEqual(completion);
    }
  });

  test('rejects malformed outputs and unknown nested result fields', () => {
    const success = { applied: true, followRevision: 1, ok: true, threadId: WORK_THREAD_ID };
    const failure = { currentRevision: 1, failure: 'revision-conflict', message: 'Refresh.', ok: false };
    const results = [
      { ...success, extra: true },
      { ...success, applied: 1 },
      { ...success, followRevision: 0 },
      { ...success, followRevision: 1.5 },
      { ...success, followRevision: Number.MAX_SAFE_INTEGER + 1 },
      { ...success, threadId: 'not-an-id' },
      { ...failure, extra: true },
      { ...failure, currentRevision: 0 },
      { ...failure, currentRevision: undefined },
      { ...failure, failure: 'unknown' },
      { ...failure, message: '' },
      { ...failure, message: 'x'.repeat(usageEngineControlBounds.maxMessageBytes + 1) },
      { ...failure, ok: 'false' },
    ];
    for (const result of results) {
      expect(() => parseUsageEngineWorkThreadOutput({ kind: 'work-thread', result })).toThrow();
    }
    expect(() => parseUsageEngineWorkThreadOutput({ kind: 'work-thread', result: success, extra: true })).toThrow();
    expect(() => parseUsageEngineWorkThreadOutput({ kind: 'none', result: success })).toThrow();
    expect(() => parseUsageEngineWorkThreadOutput({ kind: 'work-thread' })).toThrow();
  });
});

describe('version before structure (ADR 0106)', () => {
  const next = USAGE_ENGINE_PROTOCOL_VERSION + 1;
  const request = { command: { command: 'publish' }, commandId: 'command-1', protocolVersion: next, zzExtra: 1 };
  const result = { commandId: 'command-1', instanceId: fixtureInstanceId, ok: 'yes', protocolVersion: next };
  const cancellation = { commandId: 'command-1', disposition: 'deleted', protocolVersion: next };

  test.each([
    ['command request', () => parseUsageEngineCommandRequest(request)],
    ['command result', () => parseUsageEngineCommandResult(result)],
    ['cancellation result', () => parseUsageEngineCommandCancellationResult(cancellation)],
    ['status', () => parseUsageEngineStatus({ ...fixtureStatus(), protocolVersion: next, zzExtra: 1 })],
    ['foreground outcome', () => parseUsageEngineForegroundOutcome({ outcome: 'lost', protocolVersion: next })],
    ['error response', () => parseUsageEngineErrorResponse({ error: null, ok: true, protocolVersion: next })],
  ])('a %s with another version and an invalid structure is a protocol mismatch', (_name, parse) => {
    expect(contractFailure(parse)).toEqual({ path: null, reason: 'protocol-mismatch' });
  });

  test('the same status with the current version fails on its structure', () => {
    expect(contractFailure(() => parseUsageEngineStatus({ ...fixtureStatus(), zzExtra: 1 }))).toEqual({
      path: 'zzExtra',
      reason: 'invalid-contract',
    });
  });

  test('a missing version or a non-object keeps its structural failure', () => {
    const { protocolVersion: _version, ...withoutVersion } = request;
    expect(contractFailure(() => parseUsageEngineCommandRequest(withoutVersion)).reason).toBe('invalid-contract');
    expect(contractFailure(() => parseUsageEngineCommandRequest([])).reason).toBe('invalid-contract');
  });
});

describe('usage engine control contracts', () => {
  test('parses replay identity and sequence as one cursor', () => {
    expect(parseUsageEngineReplayCursor('engine:42')).toMatchObject({
      eventId: 'engine:42',
      kind: 'engine',
      replaySequence: 42,
    });
    expect(parseUsageEngineReplayCursor('snapshot:0')).toMatchObject({ kind: 'snapshot', replaySequence: 0 });
    expect(() => parseUsageEngineReplayCursor('engine:01')).toThrow('replay cursor');
    expect(() => parseUsageEngineReplayCursor('event-42')).toThrow('replay cursor');
  });

  test('parses the complete operational command catalogue without report data', () => {
    const commands = [
      { command: 'detect-all' },
      { command: 'run-all-enabled' },
      { command: 'run-source', sourceId: 'codex.sessions' },
      { command: 'collect-fresh-report', harness: null, includeCursor: false },
      { command: 'publish' },
      { command: 'set-source-enabled', enabled: false, sourceId: 'rtk.savings' },
      { command: 'replace-project-aliases', projectAliases: [{ match: ['fixture/*'], name: 'Fixture' }] },
      { command: 'replace-project-groups', projectGroups: [] },
      {
        command: 'replace-project-groups-by-reference',
        projectGroups: [
          {
            id: 'group-1',
            name: 'Group 1',
            sources: [`project-source:${'a'.repeat(64)}`],
          },
        ],
        revision: 'revision-a',
      },
      { command: 'set-machine-label', label: 'Workstation' },
      { campaignKey: 'machine-a:codex:root-a', command: 'set-campaign-label-override', label: 'Launch' },
      {
        action: 'read-only-review',
        candidateId: 'declared:["machine-a","claude-code","personal"]',
        command: 'start-review-attempt',
        target: { desktopSessionId: 'local_one', harness: 'claude', sourceSessionId: 'session-a' },
      },
      {
        command: 'qualify-review-routing',
        target: { desktopSessionId: null, harness: 'claude', sourceSessionId: 'session-a' },
      },
      {
        command: 'qualify-delegation',
        purpose: 'simulation',
        request: { action: 'read-only-review', checkout: { path: '/home/operator/src/project' }, schemaVersion: 1 },
      },
      {
        command: 'start-delegation',
        idempotencyKey: 'claude-code:session-a:1',
        request: { action: 'read-only-review', schemaVersion: 1 },
        selection: { kind: 'abstain', qualificationId: '0c1d2e3f-4a5b-4c6d-8e9f-a0b1c2d3e4f5' },
      },
      { command: 'cancel-delegation', jobId: '0c1d2e3f-4a5b-4c6d-8e9f-a0b1c2d3e4f5' },
      {
        author: 'calling-model',
        authorLabel: 'claude-code',
        command: 'record-delegation-evaluation',
        evaluation: { kind: 'verification', verdict: 'confirmed' },
        jobId: '0c1d2e3f-4a5b-4c6d-8e9f-a0b1c2d3e4f5',
      },
      {
        command: 'update-delegation-config',
        delegation: { defaults: { reservePercent: 25 } },
        expectedRevision: '0123456789abcdef',
      },
      {
        command: 'update-delegation-config',
        executors: [{ harness: 'claude-code' }],
        expectedRevision: '0123456789abcdef',
        reviewTargets: [{ checkoutPath: '/home/operator/src' }],
      },
      { command: 'collect-fresh-quota' },
      { command: 'import-cursor', input: { handoffId: 'handoff-1', kind: 'inbox-handoff' } },
      {
        command: 'preview-merge',
        input: { filePath: '/operator/merge.json', kind: 'operator-file' },
      },
      {
        command: 'confirm-merge',
        confirmationToken: `v1.${'b'.repeat(64)}`,
        documentDigest: 'a'.repeat(64),
        input: { handoffId: 'handoff-2', kind: 'inbox-handoff' },
      },
    ] as const;

    for (const command of commands) {
      expect(parseUsageEngineCommand(command) as unknown).toEqual(command);
    }
  });

  test('rejects the removed replication-status command and its completion', () => {
    expect(() => parseUsageEngineCommand({ command: 'replication-status' })).toThrow('command kind is unknown');
    expect(
      contractFailure(() =>
        parseUsageEngineCommandCompletion({
          command: 'replication-status',
          commandId: 'command-1',
          completedAt: fixtureGeneratedAt,
          output: {
            kind: 'replication-status',
            lastDiagnostic: null,
            memory: null,
            mode: 'local-only',
            runtimeState: 'disabled',
            usage: null,
          },
          state: 'succeeded',
        }),
      ),
    ).toEqual({ path: 'command', reason: 'invalid-contract' });
  });

  test('rejects unknown fields, source IDs, data payloads, and over-budget UTF-8', () => {
    const invalid = (path: string) => ({ path, reason: 'invalid-contract' });
    expect(contractFailure(() => parseUsageEngineCommand({ command: 'publish', unexpected: true }))).toEqual(
      invalid('unexpected'),
    );
    expect(
      contractFailure(() => parseUsageEngineCommand({ command: 'run-source', sourceId: 'other.sessions' })),
    ).toEqual(invalid('sourceId'));
    expect(
      contractFailure(() =>
        parseUsageEngineCommand({ command: 'collect-fresh-report', harness: 'other', includeCursor: true }),
      ),
    ).toEqual(invalid('harness'));
    expect(contractFailure(() => parseUsageEngineCommand({ command: 'publish', rows: [] }))).toEqual(invalid('rows'));
    expect(
      contractFailure(() =>
        parseUsageEngineCommand({
          command: 'set-machine-label',
          label: 'é'.repeat(usageEngineControlBounds.maxMessageBytes),
        }),
      ),
    ).toEqual(invalid('label'));
    expect(
      contractFailure(() =>
        parseUsageEngineCommand({
          command: 'import-cursor',
          input: { handoffId: 'handoff', kind: 'inbox-handoff', path: '/private' },
        }),
      ),
    ).toEqual(invalid('input.path'));
    expect(() => parseUsageEngineCommand({ command: 'publish', unexpected: true })).toThrow(
      'Usage engine publish command is invalid: unexpected',
    );
  });

  test('gives web commands a path-free parser', () => {
    expect(
      parseWebUsageEngineCommand({
        command: 'preview-merge',
        input: { handoffId: 'handoff-1', kind: 'inbox-handoff' },
      }) as unknown,
    ).toEqual({
      command: 'preview-merge',
      input: { handoffId: 'handoff-1', kind: 'inbox-handoff' },
    });
    expect(() =>
      parseWebUsageEngineCommand({
        command: 'preview-merge',
        input: { filePath: '/operator/merge.json', kind: 'operator-file' },
      }),
    ).toThrow('operator');
    expect(() =>
      parseWebUsageEngineCommand({
        command: 'replace-project-groups',
        projectGroups: [
          {
            id: 'group-1',
            name: 'Group 1',
            sources: [{ sourcePath: '/private/history' }],
          },
        ],
      }),
    ).toThrow('path');
    expect(() =>
      parseWebUsageEngineCommand({
        command: 'replace-project-aliases',
        projectAliases: [{ match: ['/private/*'], name: 'Private' }],
      }),
    ).toThrow('path');
    expect(
      parseWebUsageEngineCommand({
        command: 'replace-project-groups-by-reference',
        projectGroups: [
          {
            id: 'group-1',
            name: 'Group 1',
            sources: [`project-source:${'a'.repeat(64)}`],
          },
        ],
        revision: 'revision-a',
      }) as unknown,
    ).toEqual({
      command: 'replace-project-groups-by-reference',
      projectGroups: [
        {
          id: 'group-1',
          name: 'Group 1',
          sources: [`project-source:${'a'.repeat(64)}`],
        },
      ],
      revision: 'revision-a',
    });
    expect(() =>
      parseWebUsageEngineCommand({
        command: 'replace-project-groups-by-reference',
        projectGroups: [{ id: 'group-1', name: 'Group 1', sources: ['/private/history'] }],
        revision: 'revision-a',
      }),
    ).toThrow('reference');
    expect(
      parseWebUsageEngineCommand({
        command: 'replace-project-groups',
        projectGroups: [
          {
            id: 'group-1',
            name: 'Group 1',
            sources: [{ machineId: 'machine-1', project: 'project-1' }],
          },
        ],
      }) as unknown,
    ).toEqual({
      command: 'replace-project-groups',
      projectGroups: [
        {
          id: 'group-1',
          name: 'Group 1',
          sources: [{ machineId: 'machine-1', project: 'project-1' }],
        },
      ],
    });
  });

  test('rejects protocol mismatches and inconsistent status identities', () => {
    expect(Number(parseUsageEngineProtocolVersion(USAGE_ENGINE_PROTOCOL_VERSION))).toBe(5);
    expect(() => parseUsageEngineProtocolVersion(1)).toThrow('protocol');
    // Protocol 3 still offered `replication-status`; a protocol-3 peer fails closed.
    expect(() => parseUsageEngineProtocolVersion(3)).toThrow('protocol');
    // Protocol 4's merge preview result lacks `reactivated`; a protocol-4 peer fails closed.
    expect(() => parseUsageEngineProtocolVersion(4)).toThrow('protocol');
    expect(parseUsageEngineStatus(fixtureStatus()) as unknown).toEqual(fixtureStatus());
    expect(() =>
      parseUsageEngineStatus({
        ...fixtureStatus(),
        sourceControl: { ...fixtureStatus().sourceControl, instanceId: 'other-instance' },
      }),
    ).toThrow('Usage engine status is inconsistent: sourceControl.instanceId');
    expect(contractFailure(() => parseUsageEngineStatus({ ...fixtureStatus(), sessions: [] }))).toEqual({
      path: 'sessions',
      reason: 'invalid-contract',
    });
  });

  test('parses admission results, bounded completion events, and error responses', () => {
    const accepted = {
      admission: 'accepted',
      commandId: 'command-1',
      instanceId: fixtureInstanceId,
      ok: true,
      protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
    };
    expect(parseUsageEngineCommandResult(accepted) as unknown).toEqual(accepted);
    expect(contractFailure(() => parseUsageEngineCommandResult({ ...accepted, payload: { rows: [] } }))).toEqual({
      path: 'payload',
      reason: 'invalid-contract',
    });
    const cancellation = {
      commandId: 'command-1',
      disposition: 'cancelled',
      instanceId: fixtureInstanceId,
      protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
    };
    expect(parseUsageEngineCommandCancellationResult(cancellation) as unknown).toEqual(cancellation);
    expect(
      contractFailure(() => parseUsageEngineCommandCancellationResult({ ...cancellation, disposition: 'deleted' })),
    ).toEqual({ path: 'disposition', reason: 'invalid-contract' });
    expect(contractFailure(() => parseUsageEngineCommandCancellationResult({ ...cancellation, rows: [] }))).toEqual({
      path: 'rows',
      reason: 'invalid-contract',
    });

    const event = {
      event: 'report-published',
      eventId: 'event-1',
      instanceId: fixtureInstanceId,
      publication: {
        instanceId: fixtureInstanceId,
        publishedAt: fixtureGeneratedAt,
        revision: 'revision-1',
        sourceControlGeneration: 1,
      },
      sequence: 1,
    };
    expect(parseUsageEngineEvent(event) as unknown).toEqual(event);
    expect(contractFailure(() => parseUsageEngineEvent({ ...event, quotaHistory: [] }))).toEqual({
      path: 'quotaHistory',
      reason: 'invalid-contract',
    });

    const completionEvent = {
      completion: {
        command: 'preview-merge',
        commandId: 'command-1',
        completedAt: fixtureGeneratedAt,
        output: {
          bundle: {
            generatedAt: fixtureGeneratedAt,
            machineId: 'machine-b',
            machineLabel: 'Peer MacBook',
          },
          bytes: 1024,
          confirmationToken: `v1.${'b'.repeat(64)}`,
          documentDigest: 'a'.repeat(64),
          kind: 'merge-preview',
          result: {
            deleted: 0,
            fleetChanged: false,
            inserted: 2,
            reactivated: 0,
            superseded: 0,
            unchanged: 1,
            updated: 0,
            warnings: 1,
          },
          rows: 3,
          warningCount: 1,
          warningItems: ['One row was skipped.'],
        },
        state: 'succeeded',
      },
      event: 'command-completed',
      eventId: 'event-2',
      instanceId: fixtureInstanceId,
      sequence: 2,
    };
    expect(parseUsageEngineEvent(completionEvent) as unknown).toEqual(completionEvent);
    expect(() =>
      parseUsageEngineEvent({
        ...completionEvent,
        completion: { ...completionEvent.completion, output: { kind: 'none' } },
      }),
    ).toThrow('Usage engine merge preview output is invalid');
    expect(() =>
      parseUsageEngineEvent({
        ...completionEvent,
        completion: {
          ...completionEvent.completion,
          output: {
            ...completionEvent.completion.output,
            result: { ...completionEvent.completion.output.result, inserted: 1 },
          },
        },
      }),
    ).toThrow('Usage engine merge preview output is invalid: rows');
    expect(
      parseUsageEngineEvent({
        ...completionEvent,
        completion: {
          ...completionEvent.completion,
          output: {
            ...completionEvent.completion.output,
            result: { ...completionEvent.completion.output.result, warnings: 100_000 },
            warningCount: 100_000,
          },
        },
      }),
    ).toBeDefined();

    const confirmedEvent = {
      ...completionEvent,
      completion: {
        command: 'confirm-merge',
        commandId: 'command-2',
        completedAt: fixtureGeneratedAt,
        output: { kind: 'none' },
        state: 'succeeded',
      },
      eventId: 'event-3',
      sequence: 3,
    };
    expect(parseUsageEngineEvent(confirmedEvent) as unknown).toEqual(confirmedEvent);
    expect(() =>
      parseUsageEngineEvent({
        ...confirmedEvent,
        completion: { ...confirmedEvent.completion, output: { kind: 'merge-confirmed' } },
      }),
    ).toThrow('Only a preview command may carry merge preview output: kind');

    const cursorImportEvent = {
      ...completionEvent,
      completion: {
        command: 'import-cursor',
        commandId: 'command-3',
        completedAt: fixtureGeneratedAt,
        output: { alreadyImported: false, artifactName: 'abc123-export.csv', kind: 'cursor-import' },
        state: 'succeeded',
      },
      eventId: 'event-4',
      sequence: 4,
    };
    expect(parseUsageEngineEvent(cursorImportEvent) as unknown).toEqual(cursorImportEvent);
    expect(() =>
      parseUsageEngineEvent({
        ...cursorImportEvent,
        completion: {
          ...cursorImportEvent.completion,
          output: { ...cursorImportEvent.completion.output, artifactName: '../private.csv' },
        },
      }),
    ).toThrow('Usage engine Cursor import output is invalid: artifactName');

    const error = {
      error: { code: 'engine-unavailable', message: 'The engine is not running.' },
      ok: false,
      protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
    };
    expect(parseUsageEngineErrorResponse(error) as unknown).toEqual(error);
    const stalePreview = {
      error: { code: 'preview-stale', message: 'Preview the merge file again.' },
      ok: false,
      protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
    };
    expect(parseUsageEngineErrorResponse(stalePreview) as unknown).toEqual(stalePreview);
    const staleProjectGroups = {
      error: { code: 'project-groups-stale', message: 'Group "Alpha" changed in /private/config.json.' },
      ok: false,
      protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
    };
    expect(parseUsageEngineErrorResponse(staleProjectGroups) as unknown).toEqual(staleProjectGroups);
    expect(contractFailure(() => parseUsageEngineErrorResponse({ ...error, detail: '/private/token' }))).toEqual({
      path: 'detail',
      reason: 'invalid-contract',
    });
  });

  test('carries bounded merge bundle identity and warning items into the preview output', () => {
    const preview = {
      bundle: { generatedAt: fixtureGeneratedAt, machineId: 'machine-b', machineLabel: 'Peer MacBook' },
      bytes: 1024,
      confirmationToken: `v1.${'b'.repeat(64)}`,
      documentDigest: 'a'.repeat(64),
      kind: 'merge-preview',
      result: {
        deleted: 0,
        fleetChanged: false,
        inserted: 2,
        reactivated: 0,
        superseded: 0,
        unchanged: 1,
        updated: 0,
        warnings: 2,
      },
      rows: 3,
      warningCount: 2,
      warningItems: ['A row was skipped.', 'x'.repeat(512)],
    };
    expect(parseUsageEngineMergePreviewOutput(preview) as unknown).toEqual(preview);

    const { bundle: _bundle, ...withoutBundle } = preview;
    const previewFailure = (input: unknown) => contractFailure(() => parseUsageEngineMergePreviewOutput(input));
    expect(previewFailure(withoutBundle)).toEqual({ path: 'bundle', reason: 'invalid-contract' });
    expect(previewFailure({ ...preview, bundle: { ...preview.bundle, machineLabel: '' } })).toEqual({
      path: 'bundle.machineLabel',
      reason: 'invalid-contract',
    });
    expect(
      parseUsageEngineMergePreviewOutput({
        ...preview,
        bundle: { ...preview.bundle, machineLabel: 'L'.repeat(121) },
      }) as unknown,
    ).toEqual({ ...preview, bundle: { ...preview.bundle, machineLabel: 'L'.repeat(121) } });
    expect(previewFailure({ ...preview, bundle: { ...preview.bundle, machineLabel: 'é'.repeat(121) } })).toEqual({
      path: 'bundle.machineLabel',
      reason: 'invalid-contract',
    });
    expect(previewFailure({ ...preview, bundle: { ...preview.bundle, generatedAt: 'yesterday' } })).toEqual({
      path: 'bundle.generatedAt',
      reason: 'invalid-contract',
    });
    expect(previewFailure({ ...preview, bundle: { ...preview.bundle, hostname: 'peer.local' } })).toEqual({
      path: 'bundle.hostname',
      reason: 'invalid-contract',
    });
    expect(
      previewFailure({ ...preview, warningItems: Array.from({ length: 21 }, () => 'A row was skipped.') }),
    ).toEqual({ path: 'warningItems', reason: 'invalid-contract' });
    expect(previewFailure({ ...preview, warningItems: ['x'.repeat(513)] })).toEqual({
      path: 'warningItems.0',
      reason: 'invalid-contract',
    });
    expect(previewFailure({ ...preview, warningItems: [{ message: 'skipped' }] })).toEqual({
      path: 'warningItems.0',
      reason: 'invalid-contract',
    });
    expect(previewFailure({ ...preview, result: { ...preview.result, warnings: 0 }, warningCount: 0 })).toEqual({
      path: 'warningItems',
      reason: 'invalid-contract',
    });
    // The warning items stay frozen, as the hand parser returned them.
    expect(Object.isFrozen(parseUsageEngineMergePreviewOutput(preview).warningItems)).toBe(true);
  });

  test('requires a reactivated count that is a part of the updated rows', () => {
    const preview = {
      bundle: { generatedAt: fixtureGeneratedAt, machineId: 'machine-b', machineLabel: 'Peer MacBook' },
      bytes: 1024,
      confirmationToken: `v1.${'b'.repeat(64)}`,
      documentDigest: 'a'.repeat(64),
      kind: 'merge-preview',
      result: {
        deleted: 0,
        fleetChanged: true,
        inserted: 0,
        reactivated: 1,
        superseded: 0,
        unchanged: 1,
        updated: 2,
        warnings: 0,
      },
      rows: 3,
      warningCount: 0,
      warningItems: [],
    };
    expect(parseUsageEngineMergePreviewOutput(preview).result.reactivated).toBe(1);
    expect(
      parseUsageEngineMergePreviewOutput({ ...preview, result: { ...preview.result, reactivated: 2 } }).result
        .reactivated,
    ).toBe(2);

    const previewFailure = (input: unknown) => contractFailure(() => parseUsageEngineMergePreviewOutput(input));
    const { reactivated: _reactivated, ...withoutReactivated } = preview.result;
    expect(previewFailure({ ...preview, result: withoutReactivated })).toEqual({
      path: 'result.reactivated',
      reason: 'invalid-contract',
    });
    expect(previewFailure({ ...preview, result: { ...preview.result, reactivated: -1 } })).toEqual({
      path: 'result.reactivated',
      reason: 'invalid-contract',
    });
    // `reactivated` is a part of `updated`, never a sixth classification: it is not in the row sum.
    expect(previewFailure({ ...preview, result: { ...preview.result, reactivated: 3 } })).toEqual({
      path: 'result.reactivated',
      reason: 'invalid-contract',
    });
  });

  test('parses bounded foreground completion and rejection outcomes without report data', () => {
    const completed = {
      completion: {
        command: 'publish',
        commandId: 'command-1',
        completedAt: fixtureGeneratedAt,
        output: {
          kind: 'publication',
          publication: { publishedAt: fixtureGeneratedAt, revision: 'revision-1' },
        },
        state: 'succeeded',
      },
      instanceId: fixtureInstanceId,
      kind: 'command-completed',
      protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
      status: fixtureStatus(),
    };
    expect(parseUsageEngineForegroundOutcome(completed) as unknown).toEqual(completed);

    const rejected = {
      kind: 'admission-rejected',
      result: {
        commandId: 'command-1',
        error: { code: 'engine-busy', message: 'The writer lock is held.' },
        instanceId: fixtureInstanceId,
        ok: false,
        protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
      },
    };
    expect(parseUsageEngineForegroundOutcome(rejected) as unknown).toEqual(rejected);
    expect(
      contractFailure(() => parseUsageEngineForegroundOutcome({ ...completed, rows: [{ private: true }] })),
    ).toEqual({ path: 'rows', reason: 'invalid-contract' });
  });

  test('enforces serialized limits before parsing result, status, event, and error payloads', () => {
    const oversized = 'é'.repeat(usageEngineControlBounds.maxStatusEventBytes);
    expect(() =>
      parseUsageEngineCommandResult({
        admission: 'accepted',
        commandId: 'command-1',
        instanceId: fixtureInstanceId,
        ok: true,
        protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
        unexpected: oversized,
      }),
    ).toThrow('byte limit');
    expect(() => parseUsageEngineStatus({ ...fixtureStatus(), unexpected: oversized })).toThrow('byte limit');
    expect(() =>
      parseUsageEngineEvent({
        event: 'report-published',
        eventId: 'event-1',
        instanceId: fixtureInstanceId,
        publication: { unexpected: oversized },
        sequence: 1,
      }),
    ).toThrow('byte limit');
    expect(() =>
      parseUsageEngineErrorResponse({
        error: { code: 'engine-unavailable', message: oversized },
        ok: false,
        protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
      }),
    ).toThrow('byte limit');
  });

  test('carries a bounded routing qualification and refuses one that does not conform (ADR 0057)', () => {
    const qualification = {
      candidates: [
        {
          accountScope: 'personal',
          actions: [],
          candidateId: 'declared:["machine-a","claude-code","personal"]',
          eligible: true,
          exclusionReasons: [],
          harness: 'claude-code',
          identity: {
            declared: '0123456789abcdef',
            observed: '0123456789abcdef',
            observedAt: '2026-10-22T08:00:00.000Z',
            state: 'confirmed',
          },
          missingData: ['Effort was not observed (optional).'],
          model: 'Opus',
        },
      ],
      chosenCandidateId: 'declared:["machine-a","claude-code","personal"]',
      executors: { outcome: 'success', refreshed: true },
      omittedCandidates: 0,
      qualifiedAt: '2026-10-22T08:00:01.000Z',
      reasons: ['Simulation only: no harness is started and no permission is granted.'],
      recommendation: { candidateId: 'declared:["machine-a","claude-code","personal"]', kind: 'real', missing: null },
    };
    const completion = {
      command: 'qualify-review-routing',
      commandId: 'command-1',
      completedAt: '2026-10-22T08:00:02.000Z',
      output: { kind: 'routing-qualification', qualification },
      state: 'succeeded',
    };
    expect(parseUsageEngineCommandCompletion(completion)).toEqual(completion as never);
    for (const output of [
      { kind: 'routing-qualification', qualification: { ...qualification, report: [] } },
      { kind: 'routing-qualification', qualification: { ...qualification, recommendation: { kind: 'maybe' } } },
      { kind: 'none' },
      { kind: 'routing-qualification', qualification, rows: [] },
    ]) {
      expect(() => parseUsageEngineCommandCompletion({ ...completion, output })).toThrow();
    }
    expect(() =>
      parseUsageEngineCommand({ command: 'qualify-review-routing', target: { harness: 'claude' } }),
    ).toThrow();
    expect(() =>
      parseUsageEngineCommand({
        candidateId: 'x',
        command: 'qualify-review-routing',
        target: { harness: 'claude', sourceSessionId: 'session-a' },
      }),
    ).toThrow();
  });

  test('carries the common review policy refusals of a legacy review attempt (PR #73 F1)', () => {
    const completion = {
      command: 'start-review-attempt',
      commandId: 'command-1',
      completedAt: '2026-10-25T08:00:02.000Z',
      output: {
        attempt: { attemptId: 'attempt-refused', reused: false, state: 'refused' },
        kind: 'review-attempt',
        refusal: {
          message: 'The delegation policy does not admit route r: Forbidden by rule no-acme',
          reason: 'policy-refused',
        },
      },
      state: 'succeeded',
    };
    for (const reason of ['policy-refused', 'scope-unavailable', 'target-reserved', 'pool-busy']) {
      const refused = {
        ...completion,
        output: { ...completion.output, refusal: { ...completion.output.refusal, reason } },
      };
      expect(parseUsageEngineCommandCompletion(refused)).toEqual(refused as never);
    }
    expect(() =>
      parseUsageEngineCommandCompletion({
        ...completion,
        output: { ...completion.output, refusal: { ...completion.output.refusal, reason: 'rule-said-no' } },
      }),
    ).toThrow();
  });

  test('carries the operator release of a held review reservation and its bounded answer (ADR 0055)', () => {
    const command = { attemptId: 'attempt-lost', command: 'release-review-reservation' };
    expect(parseUsageEngineCommand(command)).toEqual(command as never);
    expect(parseWebUsageEngineCommand(command)).toEqual(command as never);
    expect(() => parseUsageEngineCommand({ ...command, reason: 'free text' })).toThrow();
    expect(() => parseUsageEngineCommand({ command: 'release-review-reservation' })).toThrow();

    const completion = {
      command: 'release-review-reservation',
      commandId: 'command-1',
      completedAt: '2026-10-22T08:00:02.000Z',
      output: {
        attemptId: 'attempt-lost',
        evidence: 'operator-declared-ended',
        kind: 'review-reservation-release',
        pids: [],
        releasedAt: '2026-10-22T08:00:02.000Z',
        result: 'released',
      },
      state: 'succeeded',
    };
    expect(parseUsageEngineCommandCompletion(completion)).toEqual(completion as never);
    const found = {
      ...completion,
      output: { ...completion.output, evidence: null, pids: [4242], releasedAt: null, result: 'process-found' },
    };
    expect(parseUsageEngineCommandCompletion(found)).toEqual(found as never);
    for (const output of [
      { ...completion.output, result: 'maybe' },
      { ...completion.output, evidence: 'age' },
      { ...completion.output, pids: [-1] },
      { ...completion.output, rows: [] },
      { kind: 'none' },
    ]) {
      expect(() => parseUsageEngineCommandCompletion({ ...completion, output })).toThrow();
    }
  });

  test('carries the delegation commands as bounded objects and keeps the start out of the web (ADR 0077)', () => {
    const request = { action: 'read-only-review', checkout: { path: '/home/operator/src/project' }, schemaVersion: 1 };
    const selection = { kind: 'choice', qualificationId: '0c1d2e3f-4a5b-4c6d-8e9f-a0b1c2d3e4f5', routeId: 'r' };
    const qualify = { command: 'qualify-delegation', purpose: 'delegation', request };
    const start = { command: 'start-delegation', idempotencyKey: 'session-a:turn-7', request, selection };
    const cancel = { command: 'cancel-delegation', jobId: 'job-1' };
    const evaluate = {
      author: 'operator',
      authorLabel: null,
      command: 'record-delegation-evaluation',
      evaluation: { kind: 'acceptance', verdict: 'accepted' },
      jobId: 'job-1',
    };
    const configure = { command: 'update-delegation-config', expectedRevision: 'abcdef0123456789', reviewTargets: [] };
    for (const command of [qualify, cancel, evaluate, configure]) {
      expect(parseWebUsageEngineCommand(command) as unknown).toEqual(command);
    }
    expect(parseUsageEngineCommand(start) as unknown).toEqual(start);
    expect(() => parseWebUsageEngineCommand(start)).toThrow('start a delegation');

    // The nested payloads are objects the engine parses; the control plane refuses only non-objects.
    const firstPath = (input: unknown) => contractFailure(() => parseUsageEngineCommand(input));
    const invalid = (path: string | null) => ({ path, reason: 'invalid-contract' });
    expect(firstPath({ ...qualify, request: 'review HEAD' })).toEqual(invalid('request'));
    expect(firstPath({ ...qualify, purpose: 'dry-run' })).toEqual(invalid('purpose'));
    expect(firstPath({ ...qualify, extra: true })).toEqual(invalid('extra'));
    expect(firstPath({ ...start, idempotencyKey: 'short' })).toEqual(invalid('idempotencyKey'));
    expect(firstPath({ ...start, idempotencyKey: 'has space in it' })).toEqual(invalid('idempotencyKey'));
    expect(firstPath({ ...start, selection: [] })).toEqual(invalid('selection'));
    expect(firstPath({ command: 'cancel-delegation' })).toEqual(invalid('jobId'));
    // The engine's own author is never accepted from a caller.
    expect(firstPath({ ...evaluate, author: 'automated-check' })).toEqual(invalid('author'));
    expect(firstPath({ ...evaluate, evaluation: null })).toEqual(invalid('evaluation'));
    expect(firstPath({ command: 'update-delegation-config', expectedRevision: 'abc' })).toEqual(invalid(null));
    expect(() => parseUsageEngineCommand({ command: 'update-delegation-config', expectedRevision: 'abc' })).toThrow(
      'no section',
    );
    expect(firstPath({ ...configure, executors: 'all' })).toEqual(invalid('executors'));
    expect(firstPath({ ...configure, delegation: [] })).toEqual(invalid('delegation'));
    expect(firstPath({ ...configure, expectedRevision: 'x'.repeat(65) })).toEqual(invalid('expectedRevision'));
  });

  test('carries the delegation answers and refuses outputs that do not conform (ADR 0077)', () => {
    const base = { commandId: 'command-1', completedAt: '2026-10-25T08:00:02.000Z', state: 'succeeded' };
    const qualification = {
      admissibleRouteIds: [],
      outcome: 'no-admissible-route',
      qualificationId: '0c1d2e3f-4a5b-4c6d-8e9f-a0b1c2d3e4f5',
      routes: [],
      schemaVersion: 1,
    };
    const qualified = {
      ...base,
      command: 'qualify-delegation',
      output: { kind: 'delegation-qualification', qualification },
    };
    expect(parseUsageEngineCommandCompletion(qualified)).toEqual(qualified as never);
    for (const output of [
      { kind: 'delegation-qualification', qualification: { ...qualification, schemaVersion: 2 } },
      { kind: 'delegation-qualification', qualification: { ...qualification, outcome: 'maybe' } },
      { kind: 'delegation-qualification', qualification: { ...qualification, qualificationId: 7 } },
      { kind: 'delegation-qualification', qualification: { ...qualification, routes: ['x'.repeat(49 * 1024)] } },
      { kind: 'delegation-qualification', qualification, rows: [] },
      { kind: 'none' },
    ]) {
      expect(() => parseUsageEngineCommandCompletion({ ...qualified, output })).toThrow();
    }

    const started = {
      ...base,
      command: 'start-delegation',
      output: { job: { jobId: 'job-1', reused: false, state: 'starting' }, kind: 'delegation-start', refusal: null },
    };
    expect(parseUsageEngineCommandCompletion(started)).toEqual(started as never);
    const refused = {
      ...started,
      output: {
        job: { jobId: 'job-2', reused: false, state: 'refused' },
        kind: 'delegation-start',
        refusal: { message: 'The cited qualification expired.', reason: 'qualification-expired' },
      },
    };
    expect(parseUsageEngineCommandCompletion(refused)).toEqual(refused as never);
    const refusedWithoutRow = { ...started, output: { ...refused.output, job: null } };
    expect(parseUsageEngineCommandCompletion(refusedWithoutRow)).toEqual(refusedWithoutRow as never);
    for (const output of [
      { ...started.output, job: null },
      { ...started.output, job: { ...started.output.job, state: 'queued' } },
      { ...refused.output, refusal: { ...refused.output.refusal, reason: 'busy' } },
      { ...refused.output, refusal: { message: 'x'.repeat(1025), reason: 'pool-busy' } },
      { ...started.output, rows: [] },
    ]) {
      expect(() => parseUsageEngineCommandCompletion({ ...started, output })).toThrow();
    }

    const cancelled = {
      ...base,
      command: 'cancel-delegation',
      output: { jobId: 'job-1', kind: 'delegation-cancel', result: 'cancelling', state: 'running' },
    };
    expect(parseUsageEngineCommandCompletion(cancelled)).toEqual(cancelled as never);
    const unknownJob = { ...cancelled, output: { ...cancelled.output, result: 'not-found', state: null } };
    expect(parseUsageEngineCommandCompletion(unknownJob)).toEqual(unknownJob as never);
    expect(() =>
      parseUsageEngineCommandCompletion({ ...cancelled, output: { ...cancelled.output, result: 'killed' } }),
    ).toThrow();

    const evaluated = {
      ...base,
      command: 'record-delegation-evaluation',
      output: { evaluationId: 'evaluation-1', kind: 'delegation-evaluation', refusal: null },
    };
    expect(parseUsageEngineCommandCompletion(evaluated)).toEqual(evaluated as never);
    const notEnded = {
      ...evaluated,
      output: {
        evaluationId: null,
        kind: 'delegation-evaluation',
        refusal: { message: 'The job is still running.', reason: 'not-ended' },
      },
    };
    expect(parseUsageEngineCommandCompletion(notEnded)).toEqual(notEnded as never);
    for (const output of [
      { evaluationId: null, kind: 'delegation-evaluation', refusal: null },
      { ...notEnded.output, evaluationId: 'evaluation-1' },
      { ...notEnded.output, refusal: { ...notEnded.output.refusal, reason: 'forbidden' } },
    ]) {
      expect(() => parseUsageEngineCommandCompletion({ ...evaluated, output })).toThrow();
    }

    const written = {
      ...base,
      command: 'update-delegation-config',
      output: { issues: [], kind: 'delegation-config', result: 'written', revision: '0123456789abcdef' },
    };
    expect(parseUsageEngineCommandCompletion(written)).toEqual(written as never);
    const invalid = {
      ...written,
      output: {
        issues: [{ path: 'delegation.rules[0].id', reason: 'must match the rule id pattern' }],
        kind: 'delegation-config',
        result: 'invalid',
        revision: '0123456789abcdef',
      },
    };
    expect(parseUsageEngineCommandCompletion(invalid)).toEqual(invalid as never);
    for (const output of [
      { ...written.output, result: 'invalid' },
      { ...invalid.output, result: 'written' },
      { ...invalid.output, issues: [{ path: 'delegation', reason: 'x', value: 'secret' }] },
      { ...written.output, result: 'skipped' },
    ]) {
      expect(() => parseUsageEngineCommandCompletion({ ...written, output })).toThrow();
    }
  });

  test('replaces the engine sentence of a stale project group replacement with its stable message', () => {
    const failed = {
      commandId: 'command-1',
      error: { code: 'project-groups-stale', message: 'Group "Alpha" changed in /private/config.json.' },
      instanceId: fixtureInstanceId,
      ok: false,
      protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
    } as const;
    const stable = {
      code: 'project-groups-stale',
      message: 'The project groups changed after they were read.',
    } as const;
    const result = parseUsageEngineCommandResult(failed);
    if (result.ok) {
      throw new Error('Expected a failed command result.');
    }
    expect(stabilizeUsageEngineCommandResult(result)).toEqual({ ...result, error: stable });
    const completed = parseUsageEngineEvent({
      completion: {
        command: 'replace-project-groups-by-reference',
        commandId: 'command-1',
        completedAt: fixtureGeneratedAt,
        error: failed.error,
        state: 'failed',
      },
      event: 'command-completed',
      eventId: 'event-1',
      instanceId: fixtureInstanceId,
      sequence: 1,
    });
    expect(stabilizeUsageEngineEvent(completed)).toMatchObject({ completion: { error: stable, state: 'failed' } });
  });

  test('classifies retries by operation without trusting server input', () => {
    expect(classifyUsageEngineRetry('transport-failed', 'command')).toBe('same-command-id');
    expect(classifyUsageEngineRetry('transport-failed', 'status')).toBe('safe-request');
    expect(classifyUsageEngineRetry('transport-failed', 'events')).toBe('reconnect');
    expect(classifyUsageEngineRetry('authentication-failed', 'events')).toBe('never');
    expect(classifyUsageEngineRetry('protocol-mismatch', 'status')).toBe('never');
    expect(classifyUsageEngineRetry('preview-stale', 'command')).toBe('never');
    expect(classifyUsageEngineRetry('project-groups-stale', 'command')).toBe('never');
    expect(classifyUsageEngineRetry('merge-invalid-json', 'command')).toBe('never');
    expect(classifyUsageEngineRetry('merge-invalid-input', 'command')).toBe('never');
    expect(classifyUsageEngineRetry('merge-self-merge', 'command')).toBe('never');
    expect(classifyUsageEngineRetry('merge-store-failed', 'command')).toBe('never');
  });

  test('bounds a review or delegation message by UTF-8 bytes on a code-point boundary', () => {
    const limit = usageEngineMaxReviewMessageBytes;
    const bytesOf = (value: string): number => new TextEncoder().encode(value).byteLength;
    expect(limit).toBe(1024);

    const ascii = 'a'.repeat(limit);
    expect(boundUsageEngineReviewMessage(ascii)).toBe(ascii);
    const asciiCut = boundUsageEngineReviewMessage(`${ascii}b`);
    expect(asciiCut).toBe(`${'a'.repeat(limit - 3)}…`);
    expect(bytesOf(asciiCut)).toBe(limit);

    // CJK: three bytes per character, never cut inside one (341 characters fit, 342 do not).
    const cjk = '日'.repeat(341);
    expect(bytesOf(cjk)).toBe(limit - 1);
    expect(boundUsageEngineReviewMessage(cjk)).toBe(cjk);
    const cjkCut = boundUsageEngineReviewMessage(`${cjk}本`);
    expect(cjkCut).toBe(`${'日'.repeat(340)}…`);
    expect(bytesOf(cjkCut)).toBe(limit - 1);

    // Emoji: four bytes and a surrogate pair in UTF-16, never split (256 fit exactly, 257 do not).
    const emoji = '🧪'.repeat(limit / 4);
    expect(bytesOf(emoji)).toBe(limit);
    expect(boundUsageEngineReviewMessage(emoji)).toBe(emoji);
    const emojiCut = boundUsageEngineReviewMessage(`${emoji}🧪`);
    expect(emojiCut).toBe(`${'🧪'.repeat(limit / 4 - 1)}…`);
    expect(bytesOf(emojiCut)).toBe(limit - 1);

    // An ASCII run that ends where a four-byte character would overflow the budget: the marker takes its place.
    const mixedCut = boundUsageEngineReviewMessage(`${'a'.repeat(limit - 4)}🧪🧪`);
    expect(mixedCut).toBe(`${'a'.repeat(limit - 4)}…`);

    // What the helper answers is exactly what the two start-output parsers accept.
    for (const message of [asciiCut, cjkCut, emojiCut, mixedCut]) {
      expect(
        parseUsageEngineDelegationStartOutput({
          job: null,
          kind: 'delegation-start',
          refusal: { message, reason: 'pool-busy' },
        }).refusal?.message,
      ).toBe(message);
      expect(
        parseUsageEngineReviewAttemptOutput({
          attempt: { attemptId: 'attempt-1', reused: false, state: 'refused' },
          kind: 'review-attempt',
          refusal: { message, reason: 'pool-busy' },
        }).refusal?.message,
      ).toBe(message);
    }
    expect(
      contractFailure(() =>
        parseUsageEngineDelegationStartOutput({
          job: null,
          kind: 'delegation-start',
          refusal: { message: `${cjk}本`, reason: 'pool-busy' },
        }),
      ),
    ).toEqual({ path: 'refusal.message', reason: 'invalid-contract' });
  });
});

describe('narrow project-group command parser', () => {
  test('answers exactly what the full command parser and the web projection answer', () => {
    const command = {
      command: 'replace-project-groups-by-reference',
      projectGroups: [{ id: 'group-1', name: 'Group 1', sources: [`project-source:${'b'.repeat(64)}`] }],
      revision: 'revision-b',
    };
    const narrow = parseUsageEngineProjectGroupReferenceCommand(command) as unknown;
    expect(narrow).toEqual(parseUsageEngineCommand(command));
    expect(narrow).toEqual(parseWebUsageEngineCommand(command));
    expect(() => parseUsageEngineProjectGroupReferenceCommand({ ...command, extra: true })).toThrow('unknown fields');
    expect(() => parseUsageEngineProjectGroupReferenceCommand({ command: 'publish' })).toThrow(
      'command kind is invalid',
    );
    expect(() =>
      parseUsageEngineProjectGroupReferenceCommand({
        ...command,
        projectGroups: [{ id: 'group-1', name: 'Group 1', sources: ['/private/history'] }],
      }),
    ).toThrow('reference');
  });
});

describe('the delegation config issues an invalid answer lists', () => {
  const issuesBytes = (issues: readonly object[]): number => Buffer.byteLength(JSON.stringify(issues), 'utf8');
  const answer = (issues: readonly { path: string; reason: string }[]) => ({
    issues,
    kind: 'delegation-config' as const,
    result: 'invalid' as const,
    revision: '0123456789abcdef',
  });

  test('keeps a short list whole and empty stays empty', () => {
    expect(boundUsageEngineDelegationConfigIssues([])).toEqual([]);
    const few = [
      { path: 'delegation.rules[0].effect', reason: 'must be forbid, restrict or require' },
      { path: 'delegation.defaults.reservePercent', reason: 'must be a number between 0 and 100' },
    ];
    expect(boundUsageEngineDelegationConfigIssues(few)).toEqual(few);
  });

  test('counts the issues beyond the count bound in a closing entry instead of dropping them', () => {
    const many = Array.from({ length: 100 }, (_, index) => ({
      path: `delegation.rules[${index}]`,
      reason: 'unknown field(s): x',
    }));
    const listed = boundUsageEngineDelegationConfigIssues(many);
    expect(listed).toHaveLength(64);
    expect(listed.slice(0, 63)).toEqual(many.slice(0, 63));
    expect(listed[63]?.reason).toStartWith('37 more issue(s) not listed');
    expect(parseUsageEngineDelegationConfigOutput(answer(listed)).issues).toHaveLength(64);
  });

  test('keeps sixty-four issues of a kilobyte each under half the completion bound', () => {
    // One unknown key of about a kilobyte in each of the 64 rules the policy admits.
    const wide = Array.from({ length: 64 }, (_, index) => ({
      path: `delegation.rules[${index}]`,
      reason: `unknown field(s): ${'k'.repeat(1000)}${index}`,
    }));
    expect(issuesBytes(wide)).toBeGreaterThan(usageEngineControlBounds.maxCommandCompletionEventBytes);
    const listed = boundUsageEngineDelegationConfigIssues(wide);
    expect(issuesBytes(listed)).toBeLessThanOrEqual(usageEngineControlBounds.maxCommandCompletionEventBytes / 2);
    expect(listed.length).toBeLessThan(wide.length);
    const omitted = wide.length - (listed.length - 1);
    expect(listed.at(-1)?.reason).toStartWith(`${omitted} more issue(s) not listed`);
    expect(listed.slice(0, -1)).toEqual(
      wide
        .slice(0, listed.length - 1)
        .map((issue) => ({ ...issue, reason: boundUsageEngineReviewMessage(issue.reason) })),
    );
    expect(parseUsageEngineDelegationConfigOutput(answer(listed)).issues).toEqual(listed);
  });
});

describe('review stop contract', () => {
  test('a review stop command identifies an owned attempt without claiming confirmed termination', () => {
    const command = { attemptId: 'attempt-owned', command: 'stop-review-attempt' };
    expect(parseUsageEngineCommand(command)).toEqual(command as never);
    expect(parseWebUsageEngineCommand(command)).toEqual(command as never);
    expect(() => parseUsageEngineCommand({ ...command, pid: 123 })).toThrow();
    expect(() => parseUsageEngineCommand({ command: 'stop-review-attempt' })).toThrow();
    const completion = {
      command: 'stop-review-attempt',
      commandId: 'command-stop',
      completedAt: '2026-10-22T08:00:02.000Z',
      output: { attemptId: 'attempt-owned', kind: 'review-attempt-stop', result: 'requested' },
      state: 'succeeded',
    };
    for (const result of ['requested', 'not-owned', 'already-ended']) {
      const value = { ...completion, output: { ...completion.output, result } };
      expect(parseUsageEngineCommandCompletion(value)).toEqual(value as never);
    }
    for (const output of [
      { ...completion.output, result: 'all-descendants-killed' },
      { ...completion.output, pid: 123 },
      { ...completion.output, attemptId: '' },
    ]) {
      expect(() => parseUsageEngineCommandCompletion({ ...completion, output })).toThrow();
    }
  });
});
