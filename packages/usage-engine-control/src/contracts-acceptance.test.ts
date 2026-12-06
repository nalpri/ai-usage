/**
 * Acceptance corpus of the control-plane parsers, recorded on the hand parsers before the Effect Schema
 * migration (plan 148, packet A2). For each exported parser and one valid payload per shape, single
 * mutations are generated (each top-level key removed, one unknown key, each string field replaced by
 * a number, `protocolVersion` + 1) beside hand-picked bound and shape cases. Each case records only
 * what a caller can observe: accepted (and the output when it is not the input) or the thrown class
 * and reason. Messages are deliberately not recorded.
 */
import { describe, expect, test } from 'bun:test';
import {
  parseUsageEngineCollectionOutput,
  parseUsageEngineCommand,
  parseUsageEngineCommandCancellationResult,
  parseUsageEngineCommandCompletion,
  parseUsageEngineCommandId,
  parseUsageEngineCommandRequest,
  parseUsageEngineCommandResult,
  parseUsageEngineCursorImportOutput,
  parseUsageEngineDelegationCancelOutput,
  parseUsageEngineDelegationConfigOutput,
  parseUsageEngineDelegationEvaluationOutput,
  parseUsageEngineDelegationQualificationOutput,
  parseUsageEngineDelegationStartOutput,
  parseUsageEngineErrorResponse,
  parseUsageEngineEvent,
  parseUsageEngineEventId,
  parseUsageEngineEventSequence,
  parseUsageEngineForegroundOutcome,
  parseUsageEngineHandoffId,
  parseUsageEngineInstanceId,
  parseUsageEngineMachineOutput,
  parseUsageEngineMergePreviewOutput,
  parseUsageEngineProjectGroupReferenceCommand,
  parseUsageEngineProjectSourceReference,
  parseUsageEngineProtocolVersion,
  parseUsageEnginePublicationOutput,
  parseUsageEnginePublicationRevision,
  parseUsageEngineReplayCursor,
  parseUsageEngineReviewAttemptOutput,
  parseUsageEngineReviewAttemptStopOutput,
  parseUsageEngineReviewReservationReleaseOutput,
  parseUsageEngineRoutingQualificationOutput,
  parseUsageEngineStatus,
  parseUsageEngineWorkThreadOutput,
  parseWebUsageEngineCommand,
  USAGE_ENGINE_PROTOCOL_VERSION,
  usageEngineControlBounds,
} from './contracts';
import { parseUsageEngineLoopbackOrigin, parseUsageEngineRendezvous, parseUsageEngineTargetId } from './rendezvous';
import { fixtureGeneratedAt, fixtureInstanceId, fixtureSourceControl } from './test-fixtures';

type Parse = (value: unknown) => unknown;
type Payload = Record<string, unknown>;

const sortedKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(sortedKeys);
  }
  if (value !== null && typeof value === 'object' && !('toJSON' in value)) {
    return Object.fromEntries(
      Object.keys(value)
        .toSorted()
        .map((key) => [key, sortedKeys((value as Payload)[key])]),
    );
  }
  return value;
};

/** What a caller observes: accepted (with the output only when it differs from the input), or class and reason. */
const outcomeOf = (parse: Parse, input: unknown): string => {
  try {
    const output = parse(input);
    return Bun.deepEquals(output, input) ? 'accepted' : `accepted as ${JSON.stringify(sortedKeys(output))}`;
  } catch (error) {
    if (!(error instanceof Error)) {
      return 'threw a non-error';
    }
    const reason = 'reason' in error ? ` ${String(error.reason)}` : '';
    return `${error.name}${reason}`;
  }
};

const withoutKey = (payload: Payload, key: string): Payload =>
  Object.fromEntries(Object.entries(payload).filter(([candidate]) => candidate !== key));

/** The generated single mutations of one valid object payload. */
const generatedCases = (payload: Payload): Record<string, unknown> => {
  const cases: Record<string, unknown> = { valid: payload };
  for (const key of Object.keys(payload)) {
    cases[`removed ${key}`] = withoutKey(payload, key);
  }
  cases['extra zzExtra'] = { ...payload, zzExtra: 1 };
  for (const [key, value] of Object.entries(payload)) {
    if (typeof value === 'string') {
      cases[`${key} as number`] = { ...payload, [key]: 42 };
    }
  }
  if (typeof payload.protocolVersion === 'number') {
    cases['protocolVersion + 1'] = { ...payload, protocolVersion: payload.protocolVersion + 1 };
  }
  return cases;
};

const outcomes = (parse: Parse, payload: Payload, extra: Record<string, unknown> = {}): Record<string, string> =>
  Object.fromEntries(
    Object.entries({ ...generatedCases(payload), ...extra }).map(([name, input]) => [name, outcomeOf(parse, input)]),
  );

const scalarOutcomes = (parse: Parse, cases: Record<string, unknown>): Record<string, string> =>
  Object.fromEntries(Object.entries(cases).map(([name, input]) => [name, outcomeOf(parse, input)]));

const over = (bytes: number): string => 'x'.repeat(bytes + 1);
const maxMessage = usageEngineControlBounds.maxMessageBytes;
const reference = `project-source:${'a'.repeat(64)}`;
const qualificationId = '0c1d2e3f-4a5b-4c6d-8e9f-a0b1c2d3e4f5';
const proof = { confirmationToken: `v1.${'b'.repeat(64)}`, documentDigest: 'a'.repeat(64) };
const status = {
  currentPublication: null,
  degradedReason: null,
  generatedAt: fixtureGeneratedAt,
  generation: 0,
  instanceId: fixtureInstanceId,
  protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
  readiness: 'ready',
  sourceControl: fixtureSourceControl(),
  storeSchemaVersion: 1,
};
const mergePreview = {
  bundle: { generatedAt: fixtureGeneratedAt, machineId: 'machine-b', machineLabel: 'Peer MacBook' },
  bytes: 1024,
  ...proof,
  kind: 'merge-preview',
  result: { deleted: 0, fleetChanged: false, inserted: 2, superseded: 0, unchanged: 1, updated: 0, warnings: 1 },
  rows: 3,
  warningCount: 1,
  warningItems: ['One row was skipped.'],
};
const routingQualification = {
  candidates: [],
  chosenCandidateId: null,
  executors: { outcome: 'success', refreshed: true },
  omittedCandidates: 0,
  qualifiedAt: '2026-10-22T08:00:01.000Z',
  reasons: ['Simulation only: no harness is started and no permission is granted.'],
  recommendation: { candidateId: null, kind: 'none', missing: null },
};

const commands: Record<string, Payload> = {
  'cancel-delegation': { command: 'cancel-delegation', jobId: 'job-1' },
  'collect-fresh-quota': { command: 'collect-fresh-quota' },
  'collect-fresh-report': { command: 'collect-fresh-report', harness: 'codex', includeCursor: false },
  'confirm-merge': { command: 'confirm-merge', ...proof, input: { handoffId: 'handoff-2', kind: 'inbox-handoff' } },
  'detect-all': { command: 'detect-all' },
  'import-cursor': { command: 'import-cursor', input: { handoffId: 'handoff-1', kind: 'inbox-handoff' } },
  'preview-merge (operator file)': {
    command: 'preview-merge',
    input: { filePath: '/operator/merge.json', kind: 'operator-file' },
  },
  publish: { command: 'publish' },
  'qualify-delegation': { command: 'qualify-delegation', purpose: 'simulation', request: { schemaVersion: 1 } },
  'qualify-review-routing': {
    command: 'qualify-review-routing',
    target: { desktopSessionId: null, harness: 'claude', sourceSessionId: 'session-a' },
  },
  'record-delegation-evaluation': {
    author: 'operator',
    authorLabel: 'operator',
    command: 'record-delegation-evaluation',
    evaluation: { kind: 'acceptance', verdict: 'accepted' },
    jobId: 'job-1',
  },
  'release-review-reservation': { attemptId: 'attempt-lost', command: 'release-review-reservation' },
  'replace-project-aliases': {
    command: 'replace-project-aliases',
    projectAliases: [{ match: ['fixture/*'], name: 'F' }],
  },
  'replace-project-groups': {
    command: 'replace-project-groups',
    projectGroups: [{ id: 'group-1', name: 'Group 1', sources: [{ machineId: 'machine-1', project: 'project-1' }] }],
  },
  'replace-project-groups-by-reference': {
    command: 'replace-project-groups-by-reference',
    projectGroups: [{ id: 'group-1', name: 'Group 1', sources: [reference] }],
    revision: 'revision-a',
  },
  'run-all-enabled': { command: 'run-all-enabled' },
  'run-source': { command: 'run-source', sourceId: 'codex.sessions' },
  'set-campaign-label-override': {
    campaignKey: 'machine-a:codex:root-a',
    command: 'set-campaign-label-override',
    label: 'Launch',
  },
  'set-machine-label': { command: 'set-machine-label', label: 'Workstation' },
  'set-source-enabled': { command: 'set-source-enabled', enabled: false, sourceId: 'rtk.savings' },
  'start-delegation': {
    command: 'start-delegation',
    idempotencyKey: 'claude-code:session-a:1',
    request: { schemaVersion: 1 },
    selection: { kind: 'abstain', qualificationId },
  },
  'start-review-attempt': {
    action: 'read-only-review',
    candidateId: 'candidate-a',
    command: 'start-review-attempt',
    target: { harness: 'claude', sourceSessionId: 'session-a' },
  },
  'stop-review-attempt': { attemptId: 'attempt-a', command: 'stop-review-attempt' },
  'update-delegation-config': {
    command: 'update-delegation-config',
    delegation: { defaults: { reservePercent: 25 } },
    executors: [],
    expectedRevision: '0123456789abcdef',
    reviewTargets: [],
  },
  'work-thread': {
    command: 'work-thread',
    input: {
      commandId: '22222222-2222-4222-8222-222222222222',
      note: 'Keep following',
      op: 'set-note',
      threadId: '11111111-1111-4111-8111-111111111111',
    },
  },
};

/** Bound and nested-shape cases of the commands, beside the generated mutations. */
const commandExtras: Record<string, Record<string, unknown>> = {
  'cancel-delegation': { 'jobId over 512 bytes': { ...commands['cancel-delegation'], jobId: over(512) } },
  'collect-fresh-report': {
    'harness null': { ...commands['collect-fresh-report'], harness: null },
    'harness unknown': { ...commands['collect-fresh-report'], harness: 'other' },
  },
  'confirm-merge': {
    'digest malformed': { ...commands['confirm-merge'], documentDigest: 'A'.repeat(64) },
    'input with unknown key': {
      ...commands['confirm-merge'],
      input: { handoffId: 'handoff-2', kind: 'inbox-handoff', path: '/private' },
    },
  },
  'import-cursor': {
    'handoffId over 160 characters': {
      ...commands['import-cursor'],
      input: { handoffId: over(160), kind: 'inbox-handoff' },
    },
    'input kind unknown': { ...commands['import-cursor'], input: { handoffId: 'handoff-1', kind: 'other' } },
  },
  'preview-merge (operator file)': {
    'filePath over 4096 bytes': {
      ...commands['preview-merge (operator file)'],
      input: { filePath: over(4096), kind: 'operator-file' },
    },
    'filePath with NUL': {
      ...commands['preview-merge (operator file)'],
      input: { filePath: '/operator/a\0b', kind: 'operator-file' },
    },
  },
  'qualify-delegation': {
    'purpose unknown': { ...commands['qualify-delegation'], purpose: 'dry-run' },
    'request array': { ...commands['qualify-delegation'], request: [] },
  },
  'qualify-review-routing': {
    'target without desktop session': {
      ...commands['qualify-review-routing'],
      target: { harness: 'claude', sourceSessionId: 'session-a' },
    },
    'target with unknown key': {
      ...commands['qualify-review-routing'],
      target: { harness: 'claude', sourceSessionId: 'session-a', zzExtra: 1 },
    },
  },
  'record-delegation-evaluation': {
    'author automated-check': { ...commands['record-delegation-evaluation'], author: 'automated-check' },
    'authorLabel null': { ...commands['record-delegation-evaluation'], authorLabel: null },
    'authorLabel over bound': { ...commands['record-delegation-evaluation'], authorLabel: over(maxMessage) },
  },
  'replace-project-aliases': {
    'alias name over bound': {
      ...commands['replace-project-aliases'],
      projectAliases: [{ match: ['fixture/*'], name: over(maxMessage) }],
    },
  },
  'replace-project-groups': {
    'source with sourcePath': {
      ...commands['replace-project-groups'],
      projectGroups: [{ id: 'group-1', name: 'Group 1', sources: [{ sourcePath: '/private/history' }] }],
    },
    'source empty': {
      ...commands['replace-project-groups'],
      projectGroups: [{ id: 'group-1', name: 'Group 1', sources: [{}] }],
    },
  },
  'replace-project-groups-by-reference': {
    'duplicate group ids': {
      ...commands['replace-project-groups-by-reference'],
      projectGroups: [
        { id: 'group-1', name: 'Group 1', sources: [reference] },
        { id: 'group-1', name: 'Group 2', sources: [`project-source:${'b'.repeat(64)}`] },
      ],
    },
    'group name over bound': {
      ...commands['replace-project-groups-by-reference'],
      projectGroups: [{ id: 'group-1', name: over(maxMessage), sources: [reference] }],
    },
    'no sources': {
      ...commands['replace-project-groups-by-reference'],
      projectGroups: [{ id: 'group-1', name: 'Group 1', sources: [] }],
    },
  },
  'set-machine-label': {
    'label over bound': { ...commands['set-machine-label'], label: over(maxMessage) },
    'label empty': { ...commands['set-machine-label'], label: '' },
  },
  'start-delegation': {
    'idempotencyKey too short': { ...commands['start-delegation'], idempotencyKey: 'short' },
    'selection null': { ...commands['start-delegation'], selection: null },
  },
  'start-review-attempt': {
    'action unknown': { ...commands['start-review-attempt'], action: 'write' },
    'candidateId over 512 bytes': { ...commands['start-review-attempt'], candidateId: over(512) },
  },
  'stop-review-attempt': { 'attemptId over 512 bytes': { ...commands['stop-review-attempt'], attemptId: over(512) } },
  'update-delegation-config': {
    'executors object': { ...commands['update-delegation-config'], executors: {} },
    'expectedRevision over 64 bytes': { ...commands['update-delegation-config'], expectedRevision: over(64) },
    'no section': { command: 'update-delegation-config', expectedRevision: '0123456789abcdef' },
  },
  'work-thread': {
    'input malformed': { ...commands['work-thread'], input: { op: 'set-note' } },
  },
};

const completion = (command: string, output: unknown): Payload => ({
  command,
  commandId: 'command-1',
  completedAt: fixtureGeneratedAt,
  output,
  state: 'succeeded',
});

const outputs: Record<string, { readonly command: string; readonly output: Payload; readonly parse: Parse }> = {
  'cancel-delegation': {
    command: 'cancel-delegation',
    output: { jobId: 'job-1', kind: 'delegation-cancel', result: 'cancelling', state: 'running' },
    parse: parseUsageEngineDelegationCancelOutput,
  },
  'collect-fresh-report': {
    command: 'collect-fresh-report',
    output: {
      kind: 'collection',
      publication: { publishedAt: fixtureGeneratedAt, revision: 'revision-1' },
      sources: [fixtureSourceControl().sources[0]],
    },
    parse: parseUsageEngineCollectionOutput,
  },
  'import-cursor': {
    command: 'import-cursor',
    output: { alreadyImported: false, artifactName: 'abc123-export.csv', kind: 'cursor-import' },
    parse: parseUsageEngineCursorImportOutput,
  },
  'preview-merge': { command: 'preview-merge', output: mergePreview, parse: parseUsageEngineMergePreviewOutput },
  publish: {
    command: 'publish',
    output: { kind: 'publication', publication: { publishedAt: fixtureGeneratedAt, revision: 'revision-1' } },
    parse: parseUsageEnginePublicationOutput,
  },
  'qualify-delegation': {
    command: 'qualify-delegation',
    output: {
      kind: 'delegation-qualification',
      qualification: {
        admissibleRouteIds: [],
        outcome: 'no-admissible-route',
        qualificationId,
        routes: [],
        schemaVersion: 1,
      },
    },
    parse: parseUsageEngineDelegationQualificationOutput,
  },
  'qualify-review-routing': {
    command: 'qualify-review-routing',
    output: { kind: 'routing-qualification', qualification: routingQualification },
    parse: parseUsageEngineRoutingQualificationOutput,
  },
  'record-delegation-evaluation': {
    command: 'record-delegation-evaluation',
    output: { evaluationId: 'evaluation-1', kind: 'delegation-evaluation', refusal: null },
    parse: parseUsageEngineDelegationEvaluationOutput,
  },
  'release-review-reservation': {
    command: 'release-review-reservation',
    output: {
      attemptId: 'attempt-lost',
      evidence: 'operator-declared-ended',
      kind: 'review-reservation-release',
      pids: [],
      releasedAt: fixtureGeneratedAt,
      result: 'released',
    },
    parse: parseUsageEngineReviewReservationReleaseOutput,
  },
  'set-machine-label': {
    command: 'set-machine-label',
    output: { kind: 'machine', machine: { id: 'machine-a', label: 'Workstation' } },
    parse: parseUsageEngineMachineOutput,
  },
  'start-delegation': {
    command: 'start-delegation',
    output: { job: { jobId: 'job-1', reused: false, state: 'starting' }, kind: 'delegation-start', refusal: null },
    parse: parseUsageEngineDelegationStartOutput,
  },
  'start-review-attempt': {
    command: 'start-review-attempt',
    output: {
      attempt: { attemptId: 'attempt-refused', reused: false, state: 'refused' },
      kind: 'review-attempt',
      refusal: { message: 'The pool is busy.', reason: 'pool-busy' },
    },
    parse: parseUsageEngineReviewAttemptOutput,
  },
  'stop-review-attempt': {
    command: 'stop-review-attempt',
    output: { attemptId: 'attempt-a', kind: 'review-attempt-stop', result: 'requested' },
    parse: parseUsageEngineReviewAttemptStopOutput,
  },
  'update-delegation-config': {
    command: 'update-delegation-config',
    output: {
      issues: [{ path: 'delegation.rules.0.id', reason: 'must match the rule id pattern' }],
      kind: 'delegation-config',
      result: 'invalid',
      revision: '0123456789abcdef',
    },
    parse: parseUsageEngineDelegationConfigOutput,
  },
  'work-thread': {
    command: 'work-thread',
    output: {
      kind: 'work-thread',
      result: { currentRevision: 2, failure: 'revision-conflict', message: 'Refresh the thread.', ok: false },
    },
    parse: parseUsageEngineWorkThreadOutput,
  },
};

const nestedOutputCases = (name: string, output: Payload): Record<string, unknown> => {
  const cases: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(output)) {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      cases[`${key} with zzExtra`] = { ...output, [key]: { ...value, zzExtra: 1 } };
    }
  }
  return Object.fromEntries(Object.entries(cases).map(([caseName, input]) => [`${name}: ${caseName}`, input]));
};

describe('control-plane acceptance corpus', () => {
  test('scalar parsers', () => {
    expect({
      commandId: scalarOutcomes(parseUsageEngineCommandId, {
        '160 characters': 'c'.repeat(160),
        '161 characters': 'c'.repeat(161),
        'leading dot': '.command',
        number: 42,
        valid: 'command-1',
      }),
      eventId: scalarOutcomes(parseUsageEngineEventId, { number: 7, slash: 'event/1', valid: 'event-1' }),
      eventSequence: scalarOutcomes(parseUsageEngineEventSequence, {
        fraction: 1.5,
        max: Number.MAX_SAFE_INTEGER,
        negative: -1,
        string: '1',
        valid: 0,
      }),
      handoffId: scalarOutcomes(parseUsageEngineHandoffId, { empty: '', valid: 'handoff-1' }),
      instanceId: scalarOutcomes(parseUsageEngineInstanceId, { null: null, space: 'a b', valid: fixtureInstanceId }),
      projectSourceReference: scalarOutcomes(parseUsageEngineProjectSourceReference, {
        short: `project-source:${'a'.repeat(63)}`,
        upper: `project-source:${'A'.repeat(64)}`,
        valid: reference,
      }),
      protocolVersion: scalarOutcomes(parseUsageEngineProtocolVersion, {
        current: USAGE_ENGINE_PROTOCOL_VERSION,
        next: USAGE_ENGINE_PROTOCOL_VERSION + 1,
        previous: USAGE_ENGINE_PROTOCOL_VERSION - 1,
        string: String(USAGE_ENGINE_PROTOCOL_VERSION),
      }),
      publicationRevision: scalarOutcomes(parseUsageEnginePublicationRevision, {
        empty: '',
        spaces: 'revision with spaces',
        valid: 'revision-1',
      }),
      replayCursor: scalarOutcomes(parseUsageEngineReplayCursor, {
        engine: 'engine:42',
        leadingZero: 'engine:01',
        number: 42,
        snapshot: 'snapshot:0',
        unknownKind: 'event:1',
      }),
    }).toMatchInlineSnapshot(`
      {
        "commandId": {
          "160 characters": "accepted",
          "161 characters": "UsageEngineContractError invalid-contract",
          "leading dot": "UsageEngineContractError invalid-contract",
          "number": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "eventId": {
          "number": "UsageEngineContractError invalid-contract",
          "slash": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "eventSequence": {
          "fraction": "UsageEngineContractError invalid-contract",
          "max": "accepted",
          "negative": "UsageEngineContractError invalid-contract",
          "string": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "handoffId": {
          "empty": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "instanceId": {
          "null": "UsageEngineContractError invalid-contract",
          "space": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "projectSourceReference": {
          "short": "UsageEngineContractError invalid-contract",
          "upper": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "protocolVersion": {
          "current": "accepted",
          "next": "UsageEngineContractError protocol-mismatch",
          "previous": "UsageEngineContractError protocol-mismatch",
          "string": "UsageEngineContractError protocol-mismatch",
        },
        "publicationRevision": {
          "empty": "UsageEngineContractError invalid-contract",
          "spaces": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "replayCursor": {
          "engine": "accepted as {"eventId":"engine:42","kind":"engine","replaySequence":42}",
          "leadingZero": "UsageEngineContractError invalid-contract",
          "number": "UsageEngineContractError invalid-contract",
          "snapshot": "accepted as {"eventId":"snapshot:0","kind":"snapshot","replaySequence":0}",
          "unknownKind": "UsageEngineContractError invalid-contract",
        },
      }
    `);
  });

  test('rendezvous parsers', () => {
    const rendezvous = {
      instanceId: fixtureInstanceId,
      port: 41_321,
      protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
      targetId: 'a'.repeat(64),
      token: 'fixture-token-with-at-least-thirty-two-bytes',
    };
    expect({
      loopbackOrigin: scalarOutcomes(parseUsageEngineLoopbackOrigin, {
        host: 'http://localhost:41321',
        leadingZero: 'http://127.0.0.1:041321',
        number: 41_321,
        portTooHigh: 'http://127.0.0.1:65536',
        valid: 'http://127.0.0.1:41321',
      }),
      rendezvous: outcomes(parseUsageEngineRendezvous, rendezvous, {
        'port 0': { ...rendezvous, port: 0 },
        'port 65536': { ...rendezvous, port: 65_536 },
        'protocolVersion - 1': { ...rendezvous, protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION - 1 },
        'token over 256 bytes': { ...rendezvous, token: over(256) },
        'token too short': { ...rendezvous, token: 'x'.repeat(31) },
      }),
      targetId: scalarOutcomes(parseUsageEngineTargetId, {
        short: 'a'.repeat(63),
        upper: 'A'.repeat(64),
        valid: 'a'.repeat(64),
      }),
    }).toMatchInlineSnapshot(`
      {
        "loopbackOrigin": {
          "host": "Error",
          "leadingZero": "Error",
          "number": "Error",
          "portTooHigh": "Error",
          "valid": "accepted",
        },
        "rendezvous": {
          "extra zzExtra": "Error",
          "instanceId as number": "UsageEngineContractError invalid-contract",
          "port 0": "Error",
          "port 65536": "Error",
          "protocolVersion + 1": "UsageEngineRendezvousError protocol-mismatch",
          "protocolVersion - 1": "UsageEngineRendezvousError protocol-mismatch",
          "removed instanceId": "Error",
          "removed port": "Error",
          "removed protocolVersion": "Error",
          "removed targetId": "Error",
          "removed token": "Error",
          "targetId as number": "Error",
          "token as number": "Error",
          "token over 256 bytes": "Error",
          "token too short": "Error",
          "valid": "accepted as {"instanceId":"11111111-1111-4111-8111-111111111111","port":41321,"protocolVersion":4,"targetId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","token":"[REDACTED]"}",
        },
        "targetId": {
          "short": "Error",
          "upper": "Error",
          "valid": "accepted",
        },
      }
    `);
  });

  test('engine and web command parsers', () => {
    const parsed: Record<string, Record<string, string>> = {};
    for (const [name, payload] of Object.entries(commands)) {
      const cases = { ...generatedCases(payload), ...commandExtras[name] };
      parsed[name] = Object.fromEntries(
        Object.entries(cases).map(([caseName, input]) => [
          caseName,
          `${outcomeOf(parseUsageEngineCommand, input)} | web: ${outcomeOf(parseWebUsageEngineCommand, input)}`,
        ]),
      );
    }
    parsed['non-object envelopes'] = scalarOutcomes(parseUsageEngineCommand, {
      array: [],
      'command number': { command: 7 },
      'kind unknown': { command: 'replication-status' },
      null: null,
      string: 'publish',
    });
    expect(parsed).toMatchInlineSnapshot(`
      {
        "cancel-delegation": {
          "command as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "jobId as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "jobId over 512 bytes": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed jobId": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "valid": "accepted | web: accepted",
        },
        "collect-fresh-quota": {
          "command as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "valid": "accepted | web: accepted",
        },
        "collect-fresh-report": {
          "command as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "harness as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "harness null": "accepted | web: accepted",
          "harness unknown": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed harness": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed includeCursor": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "valid": "accepted | web: accepted",
        },
        "confirm-merge": {
          "command as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "confirmationToken as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "digest malformed": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "documentDigest as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "input with unknown key": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed confirmationToken": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed documentDigest": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed input": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "valid": "accepted | web: accepted",
        },
        "detect-all": {
          "command as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "valid": "accepted | web: accepted",
        },
        "import-cursor": {
          "command as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "handoffId over 160 characters": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "input kind unknown": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed input": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "valid": "accepted | web: accepted",
        },
        "non-object envelopes": {
          "array": "UsageEngineContractError invalid-contract",
          "command number": "UsageEngineContractError invalid-contract",
          "kind unknown": "UsageEngineContractError invalid-contract",
          "null": "UsageEngineContractError invalid-contract",
          "string": "UsageEngineContractError invalid-contract",
        },
        "preview-merge (operator file)": {
          "command as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "filePath over 4096 bytes": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "filePath with NUL": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed input": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "valid": "accepted | web: UsageEngineContractError invalid-contract",
        },
        "publish": {
          "command as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "valid": "accepted | web: accepted",
        },
        "qualify-delegation": {
          "command as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "purpose as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "purpose unknown": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed purpose": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed request": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "request array": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "valid": "accepted | web: accepted",
        },
        "qualify-review-routing": {
          "command as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed target": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "target with unknown key": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "target without desktop session": "accepted as {"command":"qualify-review-routing","target":{"desktopSessionId":null,"harness":"claude","sourceSessionId":"session-a"}} | web: accepted as {"command":"qualify-review-routing","target":{"desktopSessionId":null,"harness":"claude","sourceSessionId":"session-a"}}",
          "valid": "accepted | web: accepted",
        },
        "record-delegation-evaluation": {
          "author as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "author automated-check": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "authorLabel as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "authorLabel null": "accepted | web: accepted",
          "authorLabel over bound": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "command as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "jobId as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed author": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed authorLabel": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed evaluation": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed jobId": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "valid": "accepted | web: accepted",
        },
        "release-review-reservation": {
          "attemptId as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "command as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed attemptId": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "valid": "accepted | web: accepted",
        },
        "replace-project-aliases": {
          "alias name over bound": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "command as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed projectAliases": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "valid": "accepted | web: UsageEngineContractError invalid-contract",
        },
        "replace-project-groups": {
          "command as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed projectGroups": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "source empty": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "source with sourcePath": "accepted | web: UsageEngineContractError invalid-contract",
          "valid": "accepted | web: accepted",
        },
        "replace-project-groups-by-reference": {
          "command as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "duplicate group ids": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "group name over bound": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "no sources": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed projectGroups": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed revision": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "revision as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "valid": "accepted | web: accepted",
        },
        "run-all-enabled": {
          "command as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "valid": "accepted | web: accepted",
        },
        "run-source": {
          "command as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed sourceId": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "sourceId as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "valid": "accepted | web: accepted",
        },
        "set-campaign-label-override": {
          "campaignKey as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "command as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "label as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed campaignKey": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed label": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "valid": "accepted | web: accepted",
        },
        "set-machine-label": {
          "command as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "label as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "label empty": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "label over bound": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed label": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "valid": "accepted | web: accepted",
        },
        "set-source-enabled": {
          "command as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed enabled": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed sourceId": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "sourceId as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "valid": "accepted | web: accepted",
        },
        "start-delegation": {
          "command as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "idempotencyKey as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "idempotencyKey too short": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed idempotencyKey": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed request": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed selection": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "selection null": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "valid": "accepted | web: UsageEngineContractError invalid-contract",
        },
        "start-review-attempt": {
          "action as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "action unknown": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "candidateId as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "candidateId over 512 bytes": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "command as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed action": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed candidateId": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed target": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "valid": "accepted as {"action":"read-only-review","candidateId":"candidate-a","command":"start-review-attempt","target":{"desktopSessionId":null,"harness":"claude","sourceSessionId":"session-a"}} | web: accepted as {"action":"read-only-review","candidateId":"candidate-a","command":"start-review-attempt","target":{"desktopSessionId":null,"harness":"claude","sourceSessionId":"session-a"}}",
        },
        "stop-review-attempt": {
          "attemptId as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "attemptId over 512 bytes": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "command as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed attemptId": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "valid": "accepted | web: accepted",
        },
        "update-delegation-config": {
          "command as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "executors object": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "expectedRevision as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "expectedRevision over 64 bytes": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "no section": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed delegation": "accepted | web: accepted",
          "removed executors": "accepted | web: accepted",
          "removed expectedRevision": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed reviewTargets": "accepted | web: accepted",
          "valid": "accepted | web: accepted",
        },
        "work-thread": {
          "command as number": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "input malformed": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "removed input": "UsageEngineContractError invalid-contract | web: UsageEngineContractError invalid-contract",
          "valid": "accepted | web: accepted",
        },
      }
    `);
  });

  test('project group reference command parser', () => {
    const payload = commands['replace-project-groups-by-reference'] as Payload;
    expect(
      outcomes(parseUsageEngineProjectGroupReferenceCommand, payload, {
        ...commandExtras['replace-project-groups-by-reference'],
        'other command': { command: 'publish' },
      }),
    ).toMatchInlineSnapshot(`
      {
        "command as number": "UsageEngineContractError invalid-contract",
        "duplicate group ids": "UsageEngineContractError invalid-contract",
        "extra zzExtra": "UsageEngineContractError invalid-contract",
        "group name over bound": "UsageEngineContractError invalid-contract",
        "no sources": "UsageEngineContractError invalid-contract",
        "other command": "UsageEngineContractError invalid-contract",
        "removed command": "UsageEngineContractError invalid-contract",
        "removed projectGroups": "UsageEngineContractError invalid-contract",
        "removed revision": "UsageEngineContractError invalid-contract",
        "revision as number": "UsageEngineContractError invalid-contract",
        "valid": "accepted",
      }
    `);
  });

  test('command request parser', () => {
    const request = {
      command: commands.publish,
      commandId: 'command-1',
      protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
    };
    expect(
      outcomes(parseUsageEngineCommandRequest, request, {
        'command malformed': { ...request, command: { command: 'publish', zzExtra: 1 } },
      }),
    ).toMatchInlineSnapshot(`
      {
        "command malformed": "UsageEngineContractError invalid-contract",
        "commandId as number": "UsageEngineContractError invalid-contract",
        "extra zzExtra": "UsageEngineContractError invalid-contract",
        "protocolVersion + 1": "UsageEngineContractError protocol-mismatch",
        "removed command": "UsageEngineContractError invalid-contract",
        "removed commandId": "UsageEngineContractError invalid-contract",
        "removed protocolVersion": "UsageEngineContractError invalid-contract",
        "valid": "accepted",
      }
    `);
  });

  test('command result and cancellation parsers', () => {
    const accepted = {
      admission: 'accepted',
      commandId: 'command-1',
      instanceId: fixtureInstanceId,
      ok: true,
      protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
    };
    const rejected = {
      commandId: 'command-1',
      error: { code: 'engine-busy', message: 'The writer lock is held.' },
      instanceId: fixtureInstanceId,
      ok: false,
      protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
    };
    const cancellation = {
      commandId: 'command-1',
      disposition: 'cancelled',
      instanceId: fixtureInstanceId,
      protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
    };
    expect({
      accepted: outcomes(parseUsageEngineCommandResult, accepted, {
        'admission unknown': { ...accepted, admission: 'queued' },
      }),
      cancellation: outcomes(parseUsageEngineCommandCancellationResult, cancellation, {
        'disposition unknown': { ...cancellation, disposition: 'deleted' },
      }),
      rejected: outcomes(parseUsageEngineCommandResult, rejected, {
        'error code unknown': { ...rejected, error: { code: 'other', message: 'x' } },
        'error message over bound': { ...rejected, error: { code: 'engine-busy', message: over(maxMessage) } },
        'error with zzExtra': { ...rejected, error: { ...rejected.error, zzExtra: 1 } },
      }),
    }).toMatchInlineSnapshot(`
      {
        "accepted": {
          "admission as number": "UsageEngineContractError invalid-contract",
          "admission unknown": "UsageEngineContractError invalid-contract",
          "commandId as number": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "instanceId as number": "UsageEngineContractError invalid-contract",
          "protocolVersion + 1": "UsageEngineContractError protocol-mismatch",
          "removed admission": "UsageEngineContractError invalid-contract",
          "removed commandId": "UsageEngineContractError invalid-contract",
          "removed instanceId": "UsageEngineContractError invalid-contract",
          "removed ok": "UsageEngineContractError invalid-contract",
          "removed protocolVersion": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "cancellation": {
          "commandId as number": "UsageEngineContractError invalid-contract",
          "disposition as number": "UsageEngineContractError invalid-contract",
          "disposition unknown": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "instanceId as number": "UsageEngineContractError invalid-contract",
          "protocolVersion + 1": "UsageEngineContractError protocol-mismatch",
          "removed commandId": "UsageEngineContractError invalid-contract",
          "removed disposition": "UsageEngineContractError invalid-contract",
          "removed instanceId": "UsageEngineContractError invalid-contract",
          "removed protocolVersion": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "rejected": {
          "commandId as number": "UsageEngineContractError invalid-contract",
          "error code unknown": "UsageEngineContractError invalid-contract",
          "error message over bound": "UsageEngineContractError invalid-contract",
          "error with zzExtra": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "instanceId as number": "UsageEngineContractError invalid-contract",
          "protocolVersion + 1": "UsageEngineContractError protocol-mismatch",
          "removed commandId": "UsageEngineContractError invalid-contract",
          "removed error": "UsageEngineContractError invalid-contract",
          "removed instanceId": "UsageEngineContractError invalid-contract",
          "removed ok": "UsageEngineContractError invalid-contract",
          "removed protocolVersion": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
      }
    `);
  });

  test('command output parsers', () => {
    const parsed: Record<string, Record<string, string>> = {};
    for (const [name, { output, parse }] of Object.entries(outputs)) {
      parsed[name] = outcomes(parse, output, nestedOutputCases(name, output));
    }
    expect(parsed).toMatchInlineSnapshot(`
      {
        "cancel-delegation": {
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "jobId as number": "UsageEngineContractError invalid-contract",
          "kind as number": "UsageEngineContractError invalid-contract",
          "removed jobId": "UsageEngineContractError invalid-contract",
          "removed kind": "UsageEngineContractError invalid-contract",
          "removed result": "UsageEngineContractError invalid-contract",
          "removed state": "UsageEngineContractError invalid-contract",
          "result as number": "UsageEngineContractError invalid-contract",
          "state as number": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "collect-fresh-report": {
          "collect-fresh-report: publication with zzExtra": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "kind as number": "UsageEngineContractError invalid-contract",
          "removed kind": "UsageEngineContractError invalid-contract",
          "removed publication": "UsageEngineContractError invalid-contract",
          "removed sources": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "import-cursor": {
          "artifactName as number": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "kind as number": "UsageEngineContractError invalid-contract",
          "removed alreadyImported": "UsageEngineContractError invalid-contract",
          "removed artifactName": "UsageEngineContractError invalid-contract",
          "removed kind": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "preview-merge": {
          "confirmationToken as number": "UsageEngineContractError invalid-contract",
          "documentDigest as number": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "kind as number": "UsageEngineContractError invalid-contract",
          "preview-merge: bundle with zzExtra": "UsageEngineContractError invalid-contract",
          "preview-merge: result with zzExtra": "UsageEngineContractError invalid-contract",
          "removed bundle": "UsageEngineContractError invalid-contract",
          "removed bytes": "UsageEngineContractError invalid-contract",
          "removed confirmationToken": "UsageEngineContractError invalid-contract",
          "removed documentDigest": "UsageEngineContractError invalid-contract",
          "removed kind": "UsageEngineContractError invalid-contract",
          "removed result": "UsageEngineContractError invalid-contract",
          "removed rows": "UsageEngineContractError invalid-contract",
          "removed warningCount": "UsageEngineContractError invalid-contract",
          "removed warningItems": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "publish": {
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "kind as number": "UsageEngineContractError invalid-contract",
          "publish: publication with zzExtra": "UsageEngineContractError invalid-contract",
          "removed kind": "UsageEngineContractError invalid-contract",
          "removed publication": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "qualify-delegation": {
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "kind as number": "UsageEngineContractError invalid-contract",
          "qualify-delegation: qualification with zzExtra": "accepted",
          "removed kind": "UsageEngineContractError invalid-contract",
          "removed qualification": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "qualify-review-routing": {
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "kind as number": "UsageEngineContractError invalid-contract",
          "qualify-review-routing: qualification with zzExtra": "UsageEngineContractError invalid-contract",
          "removed kind": "UsageEngineContractError invalid-contract",
          "removed qualification": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "record-delegation-evaluation": {
          "evaluationId as number": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "kind as number": "UsageEngineContractError invalid-contract",
          "removed evaluationId": "UsageEngineContractError invalid-contract",
          "removed kind": "UsageEngineContractError invalid-contract",
          "removed refusal": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "release-review-reservation": {
          "attemptId as number": "UsageEngineContractError invalid-contract",
          "evidence as number": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "kind as number": "UsageEngineContractError invalid-contract",
          "releasedAt as number": "UsageEngineContractError invalid-contract",
          "removed attemptId": "UsageEngineContractError invalid-contract",
          "removed evidence": "UsageEngineContractError invalid-contract",
          "removed kind": "UsageEngineContractError invalid-contract",
          "removed pids": "UsageEngineContractError invalid-contract",
          "removed releasedAt": "UsageEngineContractError invalid-contract",
          "removed result": "UsageEngineContractError invalid-contract",
          "result as number": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "set-machine-label": {
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "kind as number": "UsageEngineContractError invalid-contract",
          "removed kind": "UsageEngineContractError invalid-contract",
          "removed machine": "UsageEngineContractError invalid-contract",
          "set-machine-label: machine with zzExtra": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "start-delegation": {
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "kind as number": "UsageEngineContractError invalid-contract",
          "removed job": "UsageEngineContractError invalid-contract",
          "removed kind": "UsageEngineContractError invalid-contract",
          "removed refusal": "UsageEngineContractError invalid-contract",
          "start-delegation: job with zzExtra": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "start-review-attempt": {
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "kind as number": "UsageEngineContractError invalid-contract",
          "removed attempt": "UsageEngineContractError invalid-contract",
          "removed kind": "UsageEngineContractError invalid-contract",
          "removed refusal": "UsageEngineContractError invalid-contract",
          "start-review-attempt: attempt with zzExtra": "UsageEngineContractError invalid-contract",
          "start-review-attempt: refusal with zzExtra": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "stop-review-attempt": {
          "attemptId as number": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "kind as number": "UsageEngineContractError invalid-contract",
          "removed attemptId": "UsageEngineContractError invalid-contract",
          "removed kind": "UsageEngineContractError invalid-contract",
          "removed result": "UsageEngineContractError invalid-contract",
          "result as number": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "update-delegation-config": {
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "kind as number": "UsageEngineContractError invalid-contract",
          "removed issues": "UsageEngineContractError invalid-contract",
          "removed kind": "UsageEngineContractError invalid-contract",
          "removed result": "UsageEngineContractError invalid-contract",
          "removed revision": "UsageEngineContractError invalid-contract",
          "result as number": "UsageEngineContractError invalid-contract",
          "revision as number": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "work-thread": {
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "kind as number": "UsageEngineContractError invalid-contract",
          "removed kind": "UsageEngineContractError invalid-contract",
          "removed result": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
          "work-thread: result with zzExtra": "UsageEngineContractError invalid-contract",
        },
      }
    `);
  });

  test('command output bound and cross-field cases', () => {
    const preview = outputs['preview-merge']?.output as typeof mergePreview;
    expect({
      'cursor-import artifact path': outcomeOf(parseUsageEngineCursorImportOutput, {
        ...outputs['import-cursor']?.output,
        artifactName: '../private.csv',
      }),
      'delegation-config invalid without issues': outcomeOf(parseUsageEngineDelegationConfigOutput, {
        ...outputs['update-delegation-config']?.output,
        issues: [],
      }),
      'delegation-config issue path over 1024 bytes': outcomeOf(parseUsageEngineDelegationConfigOutput, {
        ...outputs['update-delegation-config']?.output,
        issues: [{ path: over(1024), reason: 'r' }],
      }),
      'delegation-evaluation both null': outcomeOf(parseUsageEngineDelegationEvaluationOutput, {
        evaluationId: null,
        kind: 'delegation-evaluation',
        refusal: null,
      }),
      'delegation-qualification extra field kept': outcomeOf(parseUsageEngineDelegationQualificationOutput, {
        kind: 'delegation-qualification',
        qualification: { outcome: 'no-admissible-route', qualificationId, schemaVersion: 1, zzExtra: 1 },
      }),
      'delegation-qualification over 48 KiB': outcomeOf(parseUsageEngineDelegationQualificationOutput, {
        kind: 'delegation-qualification',
        qualification: { outcome: 'no-admissible-route', qualificationId, routes: [over(48 * 1024)], schemaVersion: 1 },
      }),
      'delegation-start neither job nor refusal': outcomeOf(parseUsageEngineDelegationStartOutput, {
        job: null,
        kind: 'delegation-start',
        refusal: null,
      }),
      'machine id over 160 bytes': outcomeOf(parseUsageEngineMachineOutput, {
        kind: 'machine',
        machine: { id: over(160), label: 'Workstation' },
      }),
      'merge-preview counts do not match rows': outcomeOf(parseUsageEngineMergePreviewOutput, { ...preview, rows: 4 }),
      'merge-preview more items than warnings': outcomeOf(parseUsageEngineMergePreviewOutput, {
        ...preview,
        result: { ...preview.result, warnings: 0 },
        warningCount: 0,
      }),
      'merge-preview warning item over 512 characters': outcomeOf(parseUsageEngineMergePreviewOutput, {
        ...preview,
        warningItems: [over(512)],
      }),
      'release pid negative': outcomeOf(parseUsageEngineReviewReservationReleaseOutput, {
        ...outputs['release-review-reservation']?.output,
        pids: [-1],
      }),
      'review refusal message over 1024 bytes': outcomeOf(parseUsageEngineReviewAttemptOutput, {
        ...outputs['start-review-attempt']?.output,
        refusal: { message: over(1024), reason: 'pool-busy' },
      }),
      'work-thread success': outcomeOf(parseUsageEngineWorkThreadOutput, {
        kind: 'work-thread',
        result: { applied: true, followRevision: 1, ok: true, threadId: null },
      }),
    }).toMatchInlineSnapshot(`
      {
        "cursor-import artifact path": "UsageEngineContractError invalid-contract",
        "delegation-config invalid without issues": "UsageEngineContractError invalid-contract",
        "delegation-config issue path over 1024 bytes": "UsageEngineContractError invalid-contract",
        "delegation-evaluation both null": "UsageEngineContractError invalid-contract",
        "delegation-qualification extra field kept": "accepted",
        "delegation-qualification over 48 KiB": "UsageEngineContractError invalid-contract",
        "delegation-start neither job nor refusal": "UsageEngineContractError invalid-contract",
        "machine id over 160 bytes": "UsageEngineContractError invalid-contract",
        "merge-preview counts do not match rows": "UsageEngineContractError invalid-contract",
        "merge-preview more items than warnings": "UsageEngineContractError invalid-contract",
        "merge-preview warning item over 512 characters": "UsageEngineContractError invalid-contract",
        "release pid negative": "UsageEngineContractError invalid-contract",
        "review refusal message over 1024 bytes": "UsageEngineContractError invalid-contract",
        "work-thread success": "accepted",
      }
    `);
  });

  test('command completion parser', () => {
    const parsed: Record<string, Record<string, string>> = {};
    for (const [name, { command, output }] of Object.entries(outputs)) {
      parsed[name] = outcomes(parseUsageEngineCommandCompletion, completion(command, output), {
        'output of another command': completion(command, { kind: 'none' }),
      });
    }
    const failed = {
      command: 'publish',
      commandId: 'command-1',
      completedAt: fixtureGeneratedAt,
      error: { code: 'command-failed', message: 'The command failed.' },
      state: 'failed',
    };
    parsed.failed = outcomes(parseUsageEngineCommandCompletion, failed, {
      'state unknown': { ...failed, state: 'cancelled' },
    });
    parsed.none = outcomes(parseUsageEngineCommandCompletion, completion('detect-all', { kind: 'none' }), {
      'output with zzExtra': completion('detect-all', { kind: 'none', zzExtra: 1 }),
      'unknown command': completion('replication-status', { kind: 'none' }),
    });
    expect(parsed).toMatchInlineSnapshot(`
      {
        "cancel-delegation": {
          "command as number": "UsageEngineContractError invalid-contract",
          "commandId as number": "UsageEngineContractError invalid-contract",
          "completedAt as number": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "output of another command": "UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract",
          "removed commandId": "UsageEngineContractError invalid-contract",
          "removed completedAt": "UsageEngineContractError invalid-contract",
          "removed output": "UsageEngineContractError invalid-contract",
          "removed state": "UsageEngineContractError invalid-contract",
          "state as number": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "collect-fresh-report": {
          "command as number": "UsageEngineContractError invalid-contract",
          "commandId as number": "UsageEngineContractError invalid-contract",
          "completedAt as number": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "output of another command": "UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract",
          "removed commandId": "UsageEngineContractError invalid-contract",
          "removed completedAt": "UsageEngineContractError invalid-contract",
          "removed output": "UsageEngineContractError invalid-contract",
          "removed state": "UsageEngineContractError invalid-contract",
          "state as number": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "failed": {
          "command as number": "UsageEngineContractError invalid-contract",
          "commandId as number": "UsageEngineContractError invalid-contract",
          "completedAt as number": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract",
          "removed commandId": "UsageEngineContractError invalid-contract",
          "removed completedAt": "UsageEngineContractError invalid-contract",
          "removed error": "UsageEngineContractError invalid-contract",
          "removed state": "UsageEngineContractError invalid-contract",
          "state as number": "UsageEngineContractError invalid-contract",
          "state unknown": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "import-cursor": {
          "command as number": "UsageEngineContractError invalid-contract",
          "commandId as number": "UsageEngineContractError invalid-contract",
          "completedAt as number": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "output of another command": "UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract",
          "removed commandId": "UsageEngineContractError invalid-contract",
          "removed completedAt": "UsageEngineContractError invalid-contract",
          "removed output": "UsageEngineContractError invalid-contract",
          "removed state": "UsageEngineContractError invalid-contract",
          "state as number": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "none": {
          "command as number": "UsageEngineContractError invalid-contract",
          "commandId as number": "UsageEngineContractError invalid-contract",
          "completedAt as number": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "output with zzExtra": "UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract",
          "removed commandId": "UsageEngineContractError invalid-contract",
          "removed completedAt": "UsageEngineContractError invalid-contract",
          "removed output": "UsageEngineContractError invalid-contract",
          "removed state": "UsageEngineContractError invalid-contract",
          "state as number": "UsageEngineContractError invalid-contract",
          "unknown command": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "preview-merge": {
          "command as number": "UsageEngineContractError invalid-contract",
          "commandId as number": "UsageEngineContractError invalid-contract",
          "completedAt as number": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "output of another command": "UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract",
          "removed commandId": "UsageEngineContractError invalid-contract",
          "removed completedAt": "UsageEngineContractError invalid-contract",
          "removed output": "UsageEngineContractError invalid-contract",
          "removed state": "UsageEngineContractError invalid-contract",
          "state as number": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "publish": {
          "command as number": "UsageEngineContractError invalid-contract",
          "commandId as number": "UsageEngineContractError invalid-contract",
          "completedAt as number": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "output of another command": "UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract",
          "removed commandId": "UsageEngineContractError invalid-contract",
          "removed completedAt": "UsageEngineContractError invalid-contract",
          "removed output": "UsageEngineContractError invalid-contract",
          "removed state": "UsageEngineContractError invalid-contract",
          "state as number": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "qualify-delegation": {
          "command as number": "UsageEngineContractError invalid-contract",
          "commandId as number": "UsageEngineContractError invalid-contract",
          "completedAt as number": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "output of another command": "UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract",
          "removed commandId": "UsageEngineContractError invalid-contract",
          "removed completedAt": "UsageEngineContractError invalid-contract",
          "removed output": "UsageEngineContractError invalid-contract",
          "removed state": "UsageEngineContractError invalid-contract",
          "state as number": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "qualify-review-routing": {
          "command as number": "UsageEngineContractError invalid-contract",
          "commandId as number": "UsageEngineContractError invalid-contract",
          "completedAt as number": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "output of another command": "UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract",
          "removed commandId": "UsageEngineContractError invalid-contract",
          "removed completedAt": "UsageEngineContractError invalid-contract",
          "removed output": "UsageEngineContractError invalid-contract",
          "removed state": "UsageEngineContractError invalid-contract",
          "state as number": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "record-delegation-evaluation": {
          "command as number": "UsageEngineContractError invalid-contract",
          "commandId as number": "UsageEngineContractError invalid-contract",
          "completedAt as number": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "output of another command": "UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract",
          "removed commandId": "UsageEngineContractError invalid-contract",
          "removed completedAt": "UsageEngineContractError invalid-contract",
          "removed output": "UsageEngineContractError invalid-contract",
          "removed state": "UsageEngineContractError invalid-contract",
          "state as number": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "release-review-reservation": {
          "command as number": "UsageEngineContractError invalid-contract",
          "commandId as number": "UsageEngineContractError invalid-contract",
          "completedAt as number": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "output of another command": "UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract",
          "removed commandId": "UsageEngineContractError invalid-contract",
          "removed completedAt": "UsageEngineContractError invalid-contract",
          "removed output": "UsageEngineContractError invalid-contract",
          "removed state": "UsageEngineContractError invalid-contract",
          "state as number": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "set-machine-label": {
          "command as number": "UsageEngineContractError invalid-contract",
          "commandId as number": "UsageEngineContractError invalid-contract",
          "completedAt as number": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "output of another command": "UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract",
          "removed commandId": "UsageEngineContractError invalid-contract",
          "removed completedAt": "UsageEngineContractError invalid-contract",
          "removed output": "UsageEngineContractError invalid-contract",
          "removed state": "UsageEngineContractError invalid-contract",
          "state as number": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "start-delegation": {
          "command as number": "UsageEngineContractError invalid-contract",
          "commandId as number": "UsageEngineContractError invalid-contract",
          "completedAt as number": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "output of another command": "UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract",
          "removed commandId": "UsageEngineContractError invalid-contract",
          "removed completedAt": "UsageEngineContractError invalid-contract",
          "removed output": "UsageEngineContractError invalid-contract",
          "removed state": "UsageEngineContractError invalid-contract",
          "state as number": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "start-review-attempt": {
          "command as number": "UsageEngineContractError invalid-contract",
          "commandId as number": "UsageEngineContractError invalid-contract",
          "completedAt as number": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "output of another command": "UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract",
          "removed commandId": "UsageEngineContractError invalid-contract",
          "removed completedAt": "UsageEngineContractError invalid-contract",
          "removed output": "UsageEngineContractError invalid-contract",
          "removed state": "UsageEngineContractError invalid-contract",
          "state as number": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "stop-review-attempt": {
          "command as number": "UsageEngineContractError invalid-contract",
          "commandId as number": "UsageEngineContractError invalid-contract",
          "completedAt as number": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "output of another command": "UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract",
          "removed commandId": "UsageEngineContractError invalid-contract",
          "removed completedAt": "UsageEngineContractError invalid-contract",
          "removed output": "UsageEngineContractError invalid-contract",
          "removed state": "UsageEngineContractError invalid-contract",
          "state as number": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "update-delegation-config": {
          "command as number": "UsageEngineContractError invalid-contract",
          "commandId as number": "UsageEngineContractError invalid-contract",
          "completedAt as number": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "output of another command": "UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract",
          "removed commandId": "UsageEngineContractError invalid-contract",
          "removed completedAt": "UsageEngineContractError invalid-contract",
          "removed output": "UsageEngineContractError invalid-contract",
          "removed state": "UsageEngineContractError invalid-contract",
          "state as number": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "work-thread": {
          "command as number": "UsageEngineContractError invalid-contract",
          "commandId as number": "UsageEngineContractError invalid-contract",
          "completedAt as number": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "output of another command": "UsageEngineContractError invalid-contract",
          "removed command": "UsageEngineContractError invalid-contract",
          "removed commandId": "UsageEngineContractError invalid-contract",
          "removed completedAt": "UsageEngineContractError invalid-contract",
          "removed output": "UsageEngineContractError invalid-contract",
          "removed state": "UsageEngineContractError invalid-contract",
          "state as number": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
      }
    `);
  });

  test('status parser', () => {
    expect(
      outcomes(parseUsageEngineStatus, status, {
        'degraded with reason': {
          ...status,
          degradedReason: { code: 'store-missing', message: 'The store is missing.' },
          readiness: 'degraded',
        },
        'degraded without reason': { ...status, readiness: 'degraded' },
        'degraded reason code malformed': {
          ...status,
          degradedReason: { code: '-bad' },
          readiness: 'degraded',
        },
        'publication without source revision': {
          ...status,
          currentPublication: { publishedAt: fixtureGeneratedAt, revision: 'revision-1' },
        },
        'ready without store schema': { ...status, storeSchemaVersion: null },
        'source-control of another instance': {
          ...status,
          sourceControl: fixtureSourceControl('22222222-2222-4222-8222-222222222222'),
        },
        'starting without store schema': { ...status, readiness: 'starting', storeSchemaVersion: null },
      }),
    ).toMatchInlineSnapshot(`
      {
        "degraded reason code malformed": "UsageEngineContractError invalid-contract",
        "degraded with reason": "accepted",
        "degraded without reason": "UsageEngineContractError invalid-contract",
        "extra zzExtra": "UsageEngineContractError invalid-contract",
        "generatedAt as number": "UsageEngineContractError invalid-contract",
        "instanceId as number": "UsageEngineContractError invalid-contract",
        "protocolVersion + 1": "UsageEngineContractError protocol-mismatch",
        "publication without source revision": "UsageEngineContractError invalid-contract",
        "readiness as number": "UsageEngineContractError invalid-contract",
        "ready without store schema": "UsageEngineContractError invalid-contract",
        "removed currentPublication": "UsageEngineContractError invalid-contract",
        "removed degradedReason": "UsageEngineContractError invalid-contract",
        "removed generatedAt": "UsageEngineContractError invalid-contract",
        "removed generation": "UsageEngineContractError invalid-contract",
        "removed instanceId": "UsageEngineContractError invalid-contract",
        "removed protocolVersion": "UsageEngineContractError invalid-contract",
        "removed readiness": "UsageEngineContractError invalid-contract",
        "removed sourceControl": "UsageEngineContractError invalid-contract",
        "removed storeSchemaVersion": "UsageEngineContractError invalid-contract",
        "source-control of another instance": "UsageEngineContractError invalid-contract",
        "starting without store schema": "accepted",
        "valid": "accepted",
      }
    `);
  });

  test('foreground outcome parser', () => {
    const completed = {
      completion: completion('detect-all', { kind: 'none' }),
      instanceId: fixtureInstanceId,
      kind: 'command-completed',
      protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
      status,
    };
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
    expect({
      completed: outcomes(parseUsageEngineForegroundOutcome, completed, {
        'instance differs from status': { ...completed, instanceId: '22222222-2222-4222-8222-222222222222' },
        'status protocol + 1': {
          ...completed,
          status: { ...status, protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION + 1 },
        },
      }),
      rejected: outcomes(parseUsageEngineForegroundOutcome, rejected, {
        'accepted admission': {
          kind: 'admission-rejected',
          result: {
            admission: 'accepted',
            commandId: 'command-1',
            instanceId: fixtureInstanceId,
            ok: true,
            protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
          },
        },
        'kind unknown': { ...rejected, kind: 'other' },
      }),
    }).toMatchInlineSnapshot(`
      {
        "completed": {
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "instance differs from status": "UsageEngineContractError invalid-contract",
          "instanceId as number": "UsageEngineContractError invalid-contract",
          "kind as number": "UsageEngineContractError invalid-contract",
          "protocolVersion + 1": "UsageEngineContractError protocol-mismatch",
          "removed completion": "UsageEngineContractError invalid-contract",
          "removed instanceId": "UsageEngineContractError invalid-contract",
          "removed kind": "UsageEngineContractError invalid-contract",
          "removed protocolVersion": "UsageEngineContractError invalid-contract",
          "removed status": "UsageEngineContractError invalid-contract",
          "status protocol + 1": "UsageEngineContractError protocol-mismatch",
          "valid": "accepted",
        },
        "rejected": {
          "accepted admission": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "kind as number": "UsageEngineContractError invalid-contract",
          "kind unknown": "UsageEngineContractError invalid-contract",
          "removed kind": "UsageEngineContractError invalid-contract",
          "removed result": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
      }
    `);
  });

  test('event parser', () => {
    const base = { eventId: 'event-1', instanceId: fixtureInstanceId, sequence: 1 };
    const published = {
      ...base,
      event: 'report-published',
      publication: {
        instanceId: fixtureInstanceId,
        publishedAt: fixtureGeneratedAt,
        revision: 'revision-1',
        sourceControlGeneration: 1,
      },
    };
    const statusEvent = { ...base, event: 'status', status };
    const sourceControl = { ...base, event: 'source-control', snapshot: fixtureSourceControl() };
    const completed = { ...base, completion: completion('detect-all', { kind: 'none' }), event: 'command-completed' };
    const other = '22222222-2222-4222-8222-222222222222';
    expect({
      'command-completed': outcomes(parseUsageEngineEvent, completed),
      'report-published': outcomes(parseUsageEngineEvent, published, {
        'publication of another instance': {
          ...published,
          publication: { ...published.publication, instanceId: other },
        },
      }),
      'source-control': outcomes(parseUsageEngineEvent, sourceControl, {
        'snapshot of another instance': { ...sourceControl, snapshot: fixtureSourceControl(other) },
      }),
      status: outcomes(parseUsageEngineEvent, statusEvent, {
        'status of another instance': { ...statusEvent, instanceId: other },
        'status protocol + 1': {
          ...statusEvent,
          status: { ...status, protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION + 1 },
        },
      }),
      unknown: outcomeOf(parseUsageEngineEvent, { ...base, event: 'other' }),
    }).toMatchInlineSnapshot(`
      {
        "command-completed": {
          "event as number": "UsageEngineContractError invalid-contract",
          "eventId as number": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "instanceId as number": "UsageEngineContractError invalid-contract",
          "removed completion": "UsageEngineContractError invalid-contract",
          "removed event": "UsageEngineContractError invalid-contract",
          "removed eventId": "UsageEngineContractError invalid-contract",
          "removed instanceId": "UsageEngineContractError invalid-contract",
          "removed sequence": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "report-published": {
          "event as number": "UsageEngineContractError invalid-contract",
          "eventId as number": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "instanceId as number": "UsageEngineContractError invalid-contract",
          "publication of another instance": "UsageEngineContractError invalid-contract",
          "removed event": "UsageEngineContractError invalid-contract",
          "removed eventId": "UsageEngineContractError invalid-contract",
          "removed instanceId": "UsageEngineContractError invalid-contract",
          "removed publication": "UsageEngineContractError invalid-contract",
          "removed sequence": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "source-control": {
          "event as number": "UsageEngineContractError invalid-contract",
          "eventId as number": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "instanceId as number": "UsageEngineContractError invalid-contract",
          "removed event": "UsageEngineContractError invalid-contract",
          "removed eventId": "UsageEngineContractError invalid-contract",
          "removed instanceId": "UsageEngineContractError invalid-contract",
          "removed sequence": "UsageEngineContractError invalid-contract",
          "removed snapshot": "UsageEngineContractError invalid-contract",
          "snapshot of another instance": "UsageEngineContractError invalid-contract",
          "valid": "accepted",
        },
        "status": {
          "event as number": "UsageEngineContractError invalid-contract",
          "eventId as number": "UsageEngineContractError invalid-contract",
          "extra zzExtra": "UsageEngineContractError invalid-contract",
          "instanceId as number": "UsageEngineContractError invalid-contract",
          "removed event": "UsageEngineContractError invalid-contract",
          "removed eventId": "UsageEngineContractError invalid-contract",
          "removed instanceId": "UsageEngineContractError invalid-contract",
          "removed sequence": "UsageEngineContractError invalid-contract",
          "removed status": "UsageEngineContractError invalid-contract",
          "status of another instance": "UsageEngineContractError invalid-contract",
          "status protocol + 1": "UsageEngineContractError protocol-mismatch",
          "valid": "accepted",
        },
        "unknown": "UsageEngineContractError invalid-contract",
      }
    `);
  });

  test('error response parser', () => {
    const response = {
      error: { code: 'engine-unavailable', message: 'The engine is not running.' },
      instanceId: fixtureInstanceId,
      ok: false,
      protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
    };
    expect(
      outcomes(parseUsageEngineErrorResponse, response, {
        'ok true': { ...response, ok: true },
      }),
    ).toMatchInlineSnapshot(`
      {
        "extra zzExtra": "UsageEngineContractError invalid-contract",
        "instanceId as number": "UsageEngineContractError invalid-contract",
        "ok true": "UsageEngineContractError invalid-contract",
        "protocolVersion + 1": "UsageEngineContractError protocol-mismatch",
        "removed error": "UsageEngineContractError invalid-contract",
        "removed instanceId": "accepted",
        "removed ok": "UsageEngineContractError invalid-contract",
        "removed protocolVersion": "UsageEngineContractError invalid-contract",
        "valid": "accepted",
      }
    `);
  });
});
