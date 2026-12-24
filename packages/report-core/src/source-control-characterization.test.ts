/**
 * Characterization of the five source-control parsers, recorded on the hand-written parsers before
 * their conversion to Effect Schema (plan 148, packet C1). Each case pins the outcome (accepted or
 * refused), the thrown class, the exact message and, on acceptance, the output (`toStrictEqual`, so an
 * `undefined`-valued key counts). The table must pass unchanged on the converted parsers: the messages
 * reach the Sources page, so they stay byte-identical.
 */
import { describe, expect, test } from 'bun:test';
import {
  type CollectionSourceId,
  collectionSourceDefinitions,
  collectionSourceIds,
  getCollectionSourceDefinition,
  parseReportPublishedEvent,
  parseSourceControlCommand,
  parseSourceControlCommandResponse,
  parseSourceControlEntryView,
  parseSourceControlSnapshot,
  SourceControlParseError,
  sourceControlBounds,
} from './source-control';

type Outcome =
  | { readonly kind: 'accepted'; readonly output: unknown }
  | { readonly errorClass: string; readonly kind: 'refused'; readonly message: string };

interface Case {
  readonly input: unknown;
  readonly name: string;
  readonly outcome: Outcome;
}

type JsonRecord = Record<string, unknown>;

const accepted = (output: unknown): Outcome => ({ kind: 'accepted', output });
const refused = (message: string): Outcome => ({ errorClass: 'SourceControlParseError', kind: 'refused', message });
const refusedPlain = (message: string): Outcome => ({ errorClass: 'Error', kind: 'refused', message });

const errorClassOf = (error: Error): string => {
  if (error.constructor === SourceControlParseError) {
    return 'SourceControlParseError';
  }
  return error.constructor === Error ? 'Error' : `other:${error.constructor.name}`;
};

const outcomeOf = (parse: (value: unknown) => unknown, input: unknown): Outcome => {
  try {
    return { kind: 'accepted', output: parse(input) };
  } catch (error) {
    if (!(error instanceof Error)) {
      throw error;
    }
    return { errorClass: errorClassOf(error), kind: 'refused', message: error.message };
  }
};

const runCases = (parse: (value: unknown) => unknown, cases: readonly Case[]): void => {
  const names = new Set<string>();
  for (const entry of cases) {
    if (names.has(entry.name)) {
      throw new Error(`Duplicate characterization case: ${entry.name}`);
    }
    names.add(entry.name);
    test(entry.name, () => {
      const actual = outcomeOf(parse, entry.input);
      expect(actual).toStrictEqual(entry.outcome);
      if (actual.kind === 'accepted' && typeof entry.input === 'object' && entry.input !== null) {
        // A fresh object, never the input.
        expect(actual.output).not.toBe(entry.input);
      }
    });
  }
};

const withoutKey = (record: JsonRecord, key: string): JsonRecord =>
  Object.fromEntries(Object.entries(record).filter(([candidate]) => candidate !== key));

const cyclic = (record: JsonRecord): JsonRecord => {
  const value: JsonRecord = { ...record };
  value.self = value;
  return value;
};

const textEncoder = new TextEncoder();
const jsonBytes = (value: unknown): number => textEncoder.encode(JSON.stringify(value)).byteLength;

// One UTF-8 byte against the string bounds, six bytes once serialized (`\u0001`): lets a valid payload
// reach the serialized size bounds.
const controlCharacter = '\u0001';

/** A message whose serialized JSON (without quotes) is `bytes` bytes long, within 240 UTF-8 bytes. */
const messageOfJsonBytes = (bytes: number): string => {
  const sixes = Math.floor(bytes / 6);
  return controlCharacter.repeat(sixes) + 'a'.repeat(bytes - sixes * 6);
};

type WarningGroups = { code: string; message: string }[][];

/** Grows warnings, group by group, until `build(groups)` serializes to exactly `target` bytes. */
const padWithWarnings = (build: (groups: WarningGroups) => unknown, groupCount: number, target: number): unknown => {
  const groups: WarningGroups = Array.from({ length: groupCount }, () => []);
  for (const group of groups) {
    for (let index = 0; index < sourceControlBounds.maxWarningsPerSource; index += 1) {
      const code = `pad-${index}`;
      group.push({ code, message: 'a' });
      const remaining = target - jsonBytes(build(groups));
      if (remaining < 0) {
        throw new Error('Padding overshot its target.');
      }
      if (remaining <= 1400) {
        group[index] = { code, message: messageOfJsonBytes(1 + remaining) };
        return build(groups);
      }
      group[index] = { code, message: messageOfJsonBytes(1201) };
    }
  }
  throw new Error('Padding needs more room.');
};

const T0 = '2026-07-16T10:00:00.000Z';
const MAX_SAFE = Number.MAX_SAFE_INTEGER;

const invalidIntegers = (limit: number): readonly [string, unknown][] => [
  ['limit + 1', limit + 1],
  ['-1', -1],
  ['1.5', 1.5],
  ['NaN', Number.NaN],
  ['MAX_SAFE_INTEGER + 1', MAX_SAFE + 1],
  ['a numeric string', '1'],
  ['null', null],
];

/** A bounded, non-empty string of at most `maximum` UTF-8 bytes: accepted and refused values. */
const boundedStringValues = (maximum: number): readonly [string, unknown, boolean][] => [
  ['ASCII at the limit', 'a'.repeat(maximum), true],
  ['ASCII one byte over', 'a'.repeat(maximum + 1), false],
  ['two-byte characters at the limit', 'é'.repeat(maximum / 2), true],
  ['two-byte characters one byte over', `${'é'.repeat(maximum / 2)}a`, false],
  ['four-byte characters at the limit', '😀'.repeat(maximum / 4), true],
  ['four-byte characters one byte over', `${'😀'.repeat(maximum / 4)}a`, false],
  ['a lone surrogate', '\uD800', true],
  ['lone surrogates within the limit (three bytes each)', '\uD800'.repeat(Math.floor(maximum / 3)), true],
  ['lone surrogates one over', '\uD800'.repeat(Math.floor(maximum / 3) + 1), false],
  ['the empty string', '', false],
  ['a number', 1, false],
];

const timestampValues: readonly [string, unknown, boolean][] = [
  ['canonical', T0, true],
  ['without milliseconds', '2026-07-16T10:00:00Z', false],
  ['a date only', '2026-07-16', false],
  ['the empty string', '', false],
  ['a number', 0, false],
];

const codeValues: readonly [string, unknown, boolean][] = [
  ['64 characters', 'a'.repeat(64), true],
  ['65 characters', 'a'.repeat(65), false],
  ['mixed allowed characters', 'A.b_c-1', true],
  ['the empty string', '', false],
  ['a space', 'a b', false],
  ['a non-ASCII letter', 'é', false],
  ['a number', 1, false],
];

// ---------------------------------------------------------------------------------------------------
// Command
// ---------------------------------------------------------------------------------------------------

const COMMAND_OBJECT = 'Source control command must be an object.';
const COMMAND_FIELDS = 'Source control command contains unknown fields.';
const COMMAND_RUN_NOW = 'Run-now requires one known source ID.';
const COMMAND_SET_ENABLED = 'Set-enabled requires one known source ID and a boolean policy.';
const COMMAND_UNKNOWN = 'Unknown source control command.';

const commandCases: Case[] = [
  { input: { command: 'run-all' }, name: 'run-all', outcome: accepted({ command: 'run-all' }) },
  { input: { command: 'detect-all' }, name: 'detect-all', outcome: accepted({ command: 'detect-all' }) },
  ...collectionSourceIds.map(
    (sourceId): Case => ({
      input: { command: 'run-now', sourceId },
      name: `run-now ${sourceId}`,
      outcome: accepted({ command: 'run-now', sourceId }),
    }),
  ),
  {
    input: { command: 'set-enabled', enabled: true, sourceId: 'codex.sessions' },
    name: 'set-enabled true',
    outcome: accepted({ command: 'set-enabled', enabled: true, sourceId: 'codex.sessions' }),
  },
  {
    input: { command: 'set-enabled', enabled: false, sourceId: 'jira.issues' },
    name: 'set-enabled false',
    outcome: accepted({ command: 'set-enabled', enabled: false, sourceId: 'jira.issues' }),
  },
  { input: null, name: 'null', outcome: refusedPlain(COMMAND_OBJECT) },
  { input: undefined, name: 'undefined', outcome: refusedPlain(COMMAND_OBJECT) },
  { input: 'run-all', name: 'a string', outcome: refusedPlain(COMMAND_OBJECT) },
  { input: [], name: 'an array', outcome: refusedPlain(COMMAND_OBJECT) },
  {
    input: Object.assign([], { command: 'run-all' }),
    name: 'an array with a command key',
    outcome: refusedPlain(COMMAND_OBJECT),
  },
  { input: {}, name: 'an object without command', outcome: refusedPlain(COMMAND_OBJECT) },
  { input: { command: 1 }, name: 'a numeric command', outcome: refusedPlain(COMMAND_OBJECT) },
  { input: { command: null }, name: 'a null command', outcome: refusedPlain(COMMAND_OBJECT) },
  { input: { command: 'stop' }, name: 'an unknown command', outcome: refusedPlain(COMMAND_UNKNOWN) },
  { input: { command: '' }, name: 'an empty command', outcome: refusedPlain(COMMAND_UNKNOWN) },
  { input: { command: 'RUN-ALL' }, name: 'a command in another case', outcome: refusedPlain(COMMAND_UNKNOWN) },
  { input: { command: 'run-all', extra: true }, name: 'run-all extra key', outcome: refusedPlain(COMMAND_FIELDS) },
  {
    input: { command: 'run-all', extra: undefined },
    name: 'run-all extra key holding undefined',
    outcome: refusedPlain(COMMAND_FIELDS),
  },
  {
    input: { command: 'detect-all', token: 'private' },
    name: 'detect-all extra key',
    outcome: refusedPlain(COMMAND_FIELDS),
  },
  {
    input: { command: 'run-all', sourceId: 'claude.sessions' },
    name: 'run-all with a source id',
    outcome: refusedPlain(COMMAND_FIELDS),
  },
  {
    input: JSON.parse('{"command":"run-all","__proto__":{"command":"run-all"}}'),
    name: 'run-all with an own __proto__ key from JSON',
    outcome: refusedPlain(COMMAND_FIELDS),
  },
  { input: { command: 'run-now' }, name: 'run-now without sourceId', outcome: refusedPlain(COMMAND_RUN_NOW) },
  {
    input: { command: 'run-now', sourceId: undefined },
    name: 'run-now sourceId undefined',
    outcome: refusedPlain(COMMAND_RUN_NOW),
  },
  {
    input: { command: 'run-now', sourceId: 'unknown.sessions' },
    name: 'run-now unknown sourceId',
    outcome: refusedPlain(COMMAND_RUN_NOW),
  },
  {
    input: { command: 'run-now', sourceId: 'cursor.commit-attribution' },
    name: 'run-now retired sourceId',
    outcome: refusedPlain(COMMAND_RUN_NOW),
  },
  {
    input: { command: 'run-now', sourceId: 1 },
    name: 'run-now numeric sourceId',
    outcome: refusedPlain(COMMAND_RUN_NOW),
  },
  {
    input: { command: 'run-now', extra: 1, sourceId: 'claude.sessions' },
    name: 'run-now extra key',
    outcome: refusedPlain(COMMAND_RUN_NOW),
  },
  {
    input: { command: 'run-now', enabled: true, sourceId: 'claude.sessions' },
    name: 'run-now with enabled',
    outcome: refusedPlain(COMMAND_RUN_NOW),
  },
  {
    input: { command: 'set-enabled', sourceId: 'claude.sessions' },
    name: 'set-enabled without enabled',
    outcome: refusedPlain(COMMAND_SET_ENABLED),
  },
  {
    input: { command: 'set-enabled', enabled: true },
    name: 'set-enabled without sourceId',
    outcome: refusedPlain(COMMAND_SET_ENABLED),
  },
  {
    input: { command: 'set-enabled', enabled: 'true', sourceId: 'claude.sessions' },
    name: 'set-enabled string enabled',
    outcome: refusedPlain(COMMAND_SET_ENABLED),
  },
  {
    input: { command: 'set-enabled', enabled: 1, sourceId: 'claude.sessions' },
    name: 'set-enabled numeric enabled',
    outcome: refusedPlain(COMMAND_SET_ENABLED),
  },
  {
    input: { command: 'set-enabled', enabled: undefined, sourceId: 'claude.sessions' },
    name: 'set-enabled enabled undefined',
    outcome: refusedPlain(COMMAND_SET_ENABLED),
  },
  {
    input: { command: 'set-enabled', enabled: true, sourceId: 'unknown.sessions' },
    name: 'set-enabled unknown sourceId',
    outcome: refusedPlain(COMMAND_SET_ENABLED),
  },
  {
    input: { command: 'set-enabled', enabled: true, extra: 1, sourceId: 'claude.sessions' },
    name: 'set-enabled extra key',
    outcome: refusedPlain(COMMAND_SET_ENABLED),
  },
];

// ---------------------------------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------------------------------

const ENTRY_INVALID = 'Source control entry is invalid.';
const ENTRY_SIZE = 'Source control entry exceeds its size limit.';
const ENTRY_SERIAL = 'Source control entry is not serializable.';

const baseEntry = (id: CollectionSourceId = 'claude.sessions', overrides: JsonRecord = {}): JsonRecord => {
  const definition = getCollectionSourceDefinition(id);
  return {
    availability: 'detected',
    cadenceMs: definition.cadenceMs,
    id,
    label: definition.label,
    lastOutcome: 'success',
    lifecycle: 'scheduled',
    policy: 'enabled',
    reason: { code: 'none' },
    warnings: [],
    ...overrides,
  };
};

const fullEntry = (overrides: JsonRecord = {}): JsonRecord =>
  baseEntry('claude.sessions', {
    durationMs: 1200,
    inputCount: 3,
    lastFinishedAt: T0,
    lastStartedAt: T0,
    lastSuccessAt: T0,
    lifecycle: 'running',
    nextDueAt: T0,
    outputCount: 2,
    progress: { completed: 1, message: 'Reading files', phase: 'reading', total: 2 },
    queueDelayMs: 5,
    reason: { code: 'partial-results', message: 'Some files were skipped' },
    warnings: [{ code: 'file.skipped', message: 'One file was skipped' }, { code: 'slow-read' }],
    ...overrides,
  });

const entryRequiredKeys = [
  'availability',
  'cadenceMs',
  'id',
  'label',
  'lastOutcome',
  'lifecycle',
  'policy',
  'reason',
  'warnings',
] as const;
const entryOptionalKeys = [
  'durationMs',
  'inputCount',
  'lastFinishedAt',
  'lastStartedAt',
  'lastSuccessAt',
  'nextDueAt',
  'outputCount',
  'progress',
  'queueDelayMs',
] as const;

const runningProgress = (progress: JsonRecord): JsonRecord =>
  baseEntry('claude.sessions', { lifecycle: 'running', progress });

const integerFieldCases = (
  label: string,
  limit: number,
  build: (value: unknown) => unknown,
  refusal: Outcome,
): Case[] => [
  { input: build(0), name: `${label} 0`, outcome: accepted(build(0)) },
  { input: build(limit), name: `${label} at its limit`, outcome: accepted(build(limit)) },
  ...invalidIntegers(limit).map(
    ([name, value]): Case => ({ input: build(value), name: `${label} ${name}`, outcome: refusal }),
  ),
];

const stringFieldCases = (
  label: string,
  values: readonly [string, unknown, boolean][],
  build: (value: unknown) => unknown,
  refusal: Outcome,
): Case[] =>
  values.map(
    ([name, value, ok]): Case => ({
      input: build(value),
      name: `${label} ${name}`,
      outcome: ok ? accepted(build(value)) : refusal,
    }),
  );

const lifecycles = ['dormant', 'scheduled', 'queued', 'running', 'pausing'] as const;
const policies = ['enabled', 'disabled'] as const;
const availabilities = ['detected', 'not-detected', 'unsupported', 'misconfigured'] as const;

// Recorded from the hand parser: running needs enabled, pausing needs disabled, scheduled and queued
// need enabled and detected, dormant takes any policy and availability.
const consistentLifecycleCombinations = new Set([
  ...policies.flatMap((policy) => availabilities.map((availability) => `dormant/${policy}/${availability}`)),
  ...availabilities.map((availability) => `running/enabled/${availability}`),
  ...availabilities.map((availability) => `pausing/disabled/${availability}`),
  'scheduled/enabled/detected',
  'queued/enabled/detected',
]);

const lifecycleCombinationCases = (): Case[] =>
  lifecycles.flatMap((lifecycle) =>
    policies.flatMap((policy) =>
      availabilities.map((availability): Case => {
        const key = `${lifecycle}/${policy}/${availability}`;
        const entry = baseEntry('claude.sessions', { availability, lifecycle, policy });
        return {
          input: entry,
          name: `lifecycle ${key}`,
          outcome: consistentLifecycleCombinations.has(key) ? accepted({ ...entry }) : refused(ENTRY_INVALID),
        };
      }),
    ),
  );

const progressCases = (): Case[] => [
  ...(['dormant', 'scheduled', 'queued'] as const).map(
    (lifecycle): Case => ({
      input: baseEntry('claude.sessions', { lifecycle, progress: { phase: 'reading' } }),
      name: `progress while ${lifecycle}`,
      outcome: refused(ENTRY_INVALID),
    }),
  ),
  {
    input: baseEntry('claude.sessions', { lifecycle: 'running', progress: { phase: 'reading' } }),
    name: 'progress while running',
    outcome: accepted(baseEntry('claude.sessions', { lifecycle: 'running', progress: { phase: 'reading' } })),
  },
  {
    input: baseEntry('claude.sessions', { lifecycle: 'pausing', policy: 'disabled', progress: { phase: 'importing' } }),
    name: 'progress while pausing',
    outcome: accepted(
      baseEntry('claude.sessions', { lifecycle: 'pausing', policy: 'disabled', progress: { phase: 'importing' } }),
    ),
  },
  ...(['discovering', 'reading', 'normalizing', 'importing'] as const).map(
    (phase): Case => ({
      input: runningProgress({ phase }),
      name: `progress phase ${phase}`,
      outcome: accepted(runningProgress({ phase })),
    }),
  ),
  { input: runningProgress({ phase: 'waiting' }), name: 'progress unknown phase', outcome: refused(ENTRY_INVALID) },
  { input: runningProgress({}), name: 'progress without phase', outcome: refused(ENTRY_INVALID) },
  {
    input: runningProgress({ phase: 'reading', extra: 1 }),
    name: 'progress extra key',
    outcome: refused(ENTRY_INVALID),
  },
  {
    input: runningProgress({ completed: undefined, message: undefined, phase: 'reading', total: undefined }),
    name: 'progress optional keys holding undefined',
    outcome: accepted(
      runningProgress({ completed: undefined, message: undefined, phase: 'reading', total: undefined }),
    ),
  },
  {
    input: baseEntry('claude.sessions', { lifecycle: 'running', progress: null }),
    name: 'progress null',
    outcome: refused(ENTRY_INVALID),
  },
  {
    input: baseEntry('claude.sessions', { lifecycle: 'running', progress: 'reading' }),
    name: 'progress a string',
    outcome: refused(ENTRY_INVALID),
  },
  ...integerFieldCases(
    'progress completed',
    sourceControlBounds.maxCount,
    (completed) => runningProgress({ completed, phase: 'reading' }),
    refused(ENTRY_INVALID),
  ),
  ...integerFieldCases(
    'progress total',
    sourceControlBounds.maxCount,
    (total) => runningProgress({ phase: 'reading', total }),
    refused(ENTRY_INVALID),
  ),
  {
    input: runningProgress({ completed: 5, phase: 'reading', total: 2 }),
    name: 'progress completed above total',
    outcome: accepted(runningProgress({ completed: 5, phase: 'reading', total: 2 })),
  },
  ...stringFieldCases(
    'progress message',
    boundedStringValues(sourceControlBounds.maxMessageLength),
    (message) => runningProgress({ message, phase: 'reading' }),
    refused(ENTRY_INVALID),
  ),
];

const wrongTypeEntryValues: readonly [string, unknown][] = [
  ['availability', 1],
  ['availability', 'present'],
  ['cadenceMs', '60000'],
  ['cadenceMs', null],
  ['id', 1],
  ['label', 1],
  ['label', null],
  ['lastOutcome', 'done'],
  ['lastOutcome', true],
  ['lifecycle', 'invented'],
  ['policy', true],
  ['policy', 'paused'],
  ['reason', 'none'],
  ['reason', null],
  ['reason', []],
  ['warnings', {}],
  ['warnings', null],
  ['warnings', 'none'],
  ['durationMs', '1'],
  ['inputCount', true],
  ['outputCount', null],
  ['queueDelayMs', '5'],
  ['lastStartedAt', null],
  ['nextDueAt', 1],
];

const entryCases = (): Case[] => [
  { input: baseEntry(), name: 'minimal entry', outcome: accepted(baseEntry()) },
  { input: fullEntry(), name: 'entry with every optional field', outcome: accepted(fullEntry()) },
  ...collectionSourceIds.map(
    (id): Case => ({ input: baseEntry(id), name: `minimal entry ${id}`, outcome: accepted(baseEntry(id)) }),
  ),
  ...entryRequiredKeys.map(
    (key): Case => ({
      input: withoutKey(baseEntry(), key),
      name: `entry without ${key}`,
      outcome: refused(ENTRY_INVALID),
    }),
  ),
  ...entryOptionalKeys.map(
    (key): Case => ({
      input: withoutKey(fullEntry(), key),
      name: `full entry without ${key}`,
      outcome: accepted(withoutKey(fullEntry(), key)),
    }),
  ),
  ...entryOptionalKeys.map(
    (key): Case => ({
      input: { ...baseEntry(), [key]: undefined },
      name: `entry ${key} holding undefined`,
      outcome: accepted(baseEntry()),
    }),
  ),
  { input: { ...baseEntry(), extra: 1 }, name: 'entry extra key', outcome: refused(ENTRY_INVALID) },
  {
    input: { ...baseEntry(), extra: undefined },
    name: 'entry extra key holding undefined',
    outcome: refused(ENTRY_INVALID),
  },
  ...wrongTypeEntryValues.map(
    ([key, value]): Case => ({
      input: { ...baseEntry(), [key]: value },
      name: `entry ${key} = ${JSON.stringify(value)}`,
      outcome: refused(ENTRY_INVALID),
    }),
  ),
  { input: null, name: 'entry null', outcome: refused(ENTRY_INVALID) },
  { input: undefined, name: 'entry undefined', outcome: refused(ENTRY_INVALID) },
  { input: [], name: 'entry an array', outcome: refused(ENTRY_INVALID) },
  { input: 'entry', name: 'entry a string', outcome: refused(ENTRY_INVALID) },
  {
    input: baseEntry('claude.sessions', { id: 'unknown.sessions' }),
    name: 'entry unknown id',
    outcome: refused(ENTRY_INVALID),
  },
  {
    input: baseEntry('claude.sessions', { label: 'Codex sessions' }),
    name: 'entry label of another source',
    outcome: refused(ENTRY_INVALID),
  },
  {
    input: baseEntry('claude.sessions', { label: 'claude sessions' }),
    name: 'entry label in another case',
    outcome: refused(ENTRY_INVALID),
  },
  {
    input: baseEntry('claude.sessions', { cadenceMs: 300_000 }),
    name: 'entry cadence of another source',
    outcome: refused(ENTRY_INVALID),
  },
  {
    input: baseEntry('claude.sessions', { cadenceMs: 60_000.5 }),
    name: 'entry fractional cadence',
    outcome: refused(ENTRY_INVALID),
  },
  ...lifecycleCombinationCases(),
  ...(['not-run', 'success', 'warning', 'failed', 'skipped', 'timed-out'] as const).map(
    (lastOutcome): Case => ({
      input: baseEntry('claude.sessions', { lastOutcome }),
      name: `entry lastOutcome ${lastOutcome}`,
      outcome: accepted(baseEntry('claude.sessions', { lastOutcome })),
    }),
  ),
  ...integerFieldCases(
    'entry durationMs',
    sourceControlBounds.maxDurationMs,
    (durationMs) => baseEntry('claude.sessions', { durationMs }),
    refused(ENTRY_INVALID),
  ),
  ...integerFieldCases(
    'entry inputCount',
    sourceControlBounds.maxCount,
    (inputCount) => baseEntry('claude.sessions', { inputCount }),
    refused(ENTRY_INVALID),
  ),
  ...integerFieldCases(
    'entry outputCount',
    sourceControlBounds.maxCount,
    (outputCount) => baseEntry('claude.sessions', { outputCount }),
    refused(ENTRY_INVALID),
  ),
  ...integerFieldCases(
    'entry queueDelayMs',
    sourceControlBounds.maxQueueDelayMs,
    (queueDelayMs) => baseEntry('claude.sessions', { queueDelayMs }),
    refused(ENTRY_INVALID),
  ),
  ...(['lastFinishedAt', 'lastStartedAt', 'lastSuccessAt', 'nextDueAt'] as const).flatMap((key) =>
    stringFieldCases(
      `entry ${key}`,
      timestampValues,
      (value) => baseEntry('claude.sessions', { [key]: value }),
      refused(ENTRY_INVALID),
    ),
  ),
  // Reason
  ...[
    'none',
    'input-missing',
    'input-unreadable',
    'unsupported-platform',
    'misconfigured',
    'policy-disabled',
    'stale-policy',
    'already-pending',
    'run-unavailable',
    'run-failed',
    'timed-out',
    'shutting-down',
    'partial-results',
  ].map(
    (code): Case => ({
      input: baseEntry('claude.sessions', { reason: { code } }),
      name: `reason code ${code}`,
      outcome: accepted(baseEntry('claude.sessions', { reason: { code } })),
    }),
  ),
  {
    input: baseEntry('claude.sessions', { reason: { code: 'other' } }),
    name: 'reason unknown code',
    outcome: refused(ENTRY_INVALID),
  },
  { input: baseEntry('claude.sessions', { reason: {} }), name: 'reason without code', outcome: refused(ENTRY_INVALID) },
  {
    input: baseEntry('claude.sessions', { reason: { code: 'none', extra: 1 } }),
    name: 'reason extra key',
    outcome: refused(ENTRY_INVALID),
  },
  {
    input: baseEntry('claude.sessions', { reason: { code: 'none', message: undefined } }),
    name: 'reason message holding undefined',
    outcome: accepted(baseEntry('claude.sessions', { reason: { code: 'none', message: undefined } })),
  },
  ...stringFieldCases(
    'reason message',
    boundedStringValues(sourceControlBounds.maxMessageLength),
    (message) => baseEntry('claude.sessions', { reason: { code: 'none', message } }),
    refused(ENTRY_INVALID),
  ),
  // Warnings
  {
    input: baseEntry('claude.sessions', {
      warnings: Array.from({ length: sourceControlBounds.maxWarningsPerSource }, (_, index) => ({
        code: `w-${index}`,
      })),
    }),
    name: 'warnings at their count limit',
    outcome: accepted(
      baseEntry('claude.sessions', {
        warnings: Array.from({ length: sourceControlBounds.maxWarningsPerSource }, (_, index) => ({
          code: `w-${index}`,
        })),
      }),
    ),
  },
  {
    input: baseEntry('claude.sessions', {
      warnings: Array.from({ length: sourceControlBounds.maxWarningsPerSource + 1 }, (_, index) => ({
        code: `w-${index}`,
      })),
    }),
    name: 'warnings one over their count limit',
    outcome: refused(ENTRY_INVALID),
  },
  {
    input: baseEntry('claude.sessions', { warnings: [{ code: 'same' }, { code: 'same' }] }),
    name: 'warnings with a repeated code',
    outcome: accepted(baseEntry('claude.sessions', { warnings: [{ code: 'same' }, { code: 'same' }] })),
  },
  {
    input: baseEntry('claude.sessions', { warnings: [{}] }),
    name: 'warning without code',
    outcome: refused(ENTRY_INVALID),
  },
  { input: baseEntry('claude.sessions', { warnings: [null] }), name: 'warning null', outcome: refused(ENTRY_INVALID) },
  {
    input: baseEntry('claude.sessions', { warnings: ['code'] }),
    name: 'warning a string',
    outcome: refused(ENTRY_INVALID),
  },
  {
    input: baseEntry('claude.sessions', { warnings: [{ code: 'a', extra: 1 }] }),
    name: 'warning extra key',
    outcome: refused(ENTRY_INVALID),
  },
  {
    input: baseEntry('claude.sessions', { warnings: [{ code: 'a', message: undefined }] }),
    name: 'warning message holding undefined',
    outcome: accepted(baseEntry('claude.sessions', { warnings: [{ code: 'a', message: undefined }] })),
  },
  ...stringFieldCases(
    'warning code',
    codeValues,
    (code) => baseEntry('claude.sessions', { warnings: [{ code }] }),
    refused(ENTRY_INVALID),
  ),
  ...stringFieldCases(
    'warning message',
    boundedStringValues(sourceControlBounds.maxMessageLength),
    (message) => baseEntry('claude.sessions', { warnings: [{ code: 'a', message }] }),
    refused(ENTRY_INVALID),
  ),
  ...progressCases(),
  // Serialized size
  ...[sourceControlBounds.maxEventBytes - 1, sourceControlBounds.maxEventBytes].map((target): Case => {
    const padded = padWithWarnings((groups) => baseEntry('claude.sessions', { warnings: groups[0] }), 1, target);
    return { input: padded, name: `entry of ${target} serialized bytes`, outcome: accepted(structuredClone(padded)) };
  }),
  {
    input: padWithWarnings(
      (groups) => baseEntry('claude.sessions', { warnings: groups[0] }),
      1,
      sourceControlBounds.maxEventBytes + 1,
    ),
    name: `entry of ${sourceControlBounds.maxEventBytes + 1} serialized bytes`,
    outcome: refused(ENTRY_SIZE),
  },
  {
    input: { ...baseEntry(), extra: 'x'.repeat(sourceControlBounds.maxEventBytes) },
    name: 'entry oversized by an extra key',
    outcome: refused(ENTRY_SIZE),
  },
  { input: cyclic(baseEntry()), name: 'entry with a cycle', outcome: refused(ENTRY_SERIAL) },
  {
    input: baseEntry('claude.sessions', { durationMs: 1n }),
    name: 'entry with a BigInt',
    outcome: refused(ENTRY_SERIAL),
  },
];

// ---------------------------------------------------------------------------------------------------
// Snapshot
// ---------------------------------------------------------------------------------------------------

const SNAPSHOT_INVALID = 'Source control snapshot is invalid.';
const SNAPSHOT_SIZE = 'Source control snapshot exceeds its size limit.';
const SNAPSHOT_SERIAL = 'Source control snapshot is not serializable.';

const basePublication = (overrides: JsonRecord = {}): JsonRecord => ({
  acknowledgedRequestGeneration: 1,
  dirty: false,
  dirtyGeneration: 1,
  lastOutcome: 'success',
  pendingDemand: false,
  publishedGeneration: 1,
  queued: false,
  requestedGeneration: 1,
  rtkCompletedGeneration: 1,
  rtkRequiredGeneration: 1,
  running: false,
  ...overrides,
});

const fullPublication = (overrides: JsonRecord = {}): JsonRecord =>
  basePublication({ lastDurationMs: 250, lastPublishedAt: T0, revision: 'revision-1', ...overrides });

const baseSources = (): JsonRecord[] => collectionSourceDefinitions.map((definition) => baseEntry(definition.id));

const sourcesWith = (changes: Record<number, JsonRecord>): JsonRecord[] =>
  baseSources().map((source, index) => ({ ...source, ...changes[index] }));

const baseSnapshot = (overrides: JsonRecord = {}): JsonRecord => ({
  generatedAt: T0,
  generation: 1,
  instanceId: 'instance-a',
  publication: fullPublication(),
  queueDepth: 0,
  runningCount: 0,
  sources: baseSources(),
  ...overrides,
});

const withPublication = (overrides: JsonRecord): JsonRecord =>
  baseSnapshot({ publication: fullPublication(overrides) });

const snapshotRequiredKeys = [
  'generatedAt',
  'generation',
  'instanceId',
  'publication',
  'queueDepth',
  'runningCount',
  'sources',
];
const publicationRequiredKeys = [
  'acknowledgedRequestGeneration',
  'dirty',
  'dirtyGeneration',
  'lastOutcome',
  'pendingDemand',
  'publishedGeneration',
  'queued',
  'requestedGeneration',
  'rtkCompletedGeneration',
  'rtkRequiredGeneration',
  'running',
];
const publicationOptionalKeys = ['lastDurationMs', 'lastPublishedAt', 'revision'];
const generationKeys = [
  'acknowledgedRequestGeneration',
  'dirtyGeneration',
  'publishedGeneration',
  'requestedGeneration',
  'rtkCompletedGeneration',
  'rtkRequiredGeneration',
];

const padSnapshot = (target: number): JsonRecord =>
  padWithWarnings(
    (groups) =>
      baseSnapshot({ sources: baseSources().map((source, index) => ({ ...source, warnings: groups[index] ?? [] })) }),
    collectionSourceDefinitions.length,
    target,
  ) as JsonRecord;

const valid = (input: JsonRecord, name: string): Case => ({ input, name, outcome: accepted(structuredClone(input)) });
const invalidSnapshot = (input: unknown, name: string): Case => ({ input, name, outcome: refused(SNAPSHOT_INVALID) });

const publicationCases = (): Case[] => [
  ...publicationRequiredKeys.map((key) =>
    invalidSnapshot(baseSnapshot({ publication: withoutKey(fullPublication(), key) }), `publication without ${key}`),
  ),
  ...publicationOptionalKeys.map((key) =>
    valid(baseSnapshot({ publication: withoutKey(fullPublication(), key) }), `publication without ${key}`),
  ),
  ...publicationOptionalKeys.map(
    (key): Case => ({
      input: baseSnapshot({ publication: { ...fullPublication(), [key]: undefined } }),
      name: `publication ${key} holding undefined`,
      outcome: accepted(baseSnapshot({ publication: withoutKey(fullPublication(), key) })),
    }),
  ),
  invalidSnapshot(withPublication({ extra: 1 }), 'publication extra key'),
  invalidSnapshot(baseSnapshot({ publication: null }), 'publication null'),
  invalidSnapshot(baseSnapshot({ publication: [] }), 'publication an array'),
  ...(['dirty', 'pendingDemand', 'queued', 'running'] as const).map((key) =>
    invalidSnapshot(withPublication({ [key]: 'false' }), `publication ${key} a string`),
  ),
  ...(['not-run', 'success', 'failed'] as const).map((lastOutcome) =>
    valid(withPublication({ lastOutcome }), `publication lastOutcome ${lastOutcome}`),
  ),
  ...stringFieldCases(
    'publication lastFailure',
    [
      ['of 240 bytes', 'a'.repeat(240), true],
      ['of 241 bytes', 'a'.repeat(241), false],
      ['the empty string', '', false],
      ['a number', 1, false],
    ],
    (lastFailure) => withPublication({ lastFailure, lastOutcome: 'failed' }),
    refused(SNAPSHOT_INVALID),
  ),
  invalidSnapshot(withPublication({ lastFailure: 'too large' }), 'publication lastFailure beside a success'),
  invalidSnapshot(withPublication({ lastOutcome: 'warning' }), 'publication lastOutcome warning'),
  invalidSnapshot(withPublication({ lastOutcome: 1 }), 'publication lastOutcome a number'),
  valid(
    withPublication(Object.fromEntries(generationKeys.map((key) => [key, MAX_SAFE]))),
    'publication generations all at MAX_SAFE_INTEGER',
  ),
  valid(withPublication(Object.fromEntries(generationKeys.map((key) => [key, 0]))), 'publication generations all 0'),
  ...generationKeys.flatMap((key) =>
    invalidIntegers(MAX_SAFE)
      .filter(([name]) => name !== 'limit + 1')
      .map(([name, value]) => invalidSnapshot(withPublication({ [key]: value }), `publication ${key} ${name}`)),
  ),
  ...integerFieldCases(
    'publication lastDurationMs',
    sourceControlBounds.maxDurationMs,
    (lastDurationMs) => withPublication({ lastDurationMs }),
    refused(SNAPSHOT_INVALID),
  ),
  ...stringFieldCases(
    'publication lastPublishedAt',
    timestampValues,
    (lastPublishedAt) => withPublication({ lastPublishedAt }),
    refused(SNAPSHOT_INVALID),
  ),
  ...stringFieldCases(
    'publication revision',
    [
      ['160 characters', 'a'.repeat(160), true],
      ['161 characters', 'a'.repeat(161), false],
      ['with allowed punctuation', 'r1._-x', true],
      ['starting with punctuation', '-revision', false],
      ['with a space', 'revision 1', false],
      ['the empty string', '', false],
      ['a number', 1, false],
    ],
    (revision) => withPublication({ revision }),
    refused(SNAPSHOT_INVALID),
  ),
  // Generation inequalities and equalities
  invalidSnapshot(withPublication({ acknowledgedRequestGeneration: 2 }), 'acknowledged above requested'),
  valid(withPublication({ pendingDemand: true, requestedGeneration: 2 }), 'requested above acknowledged with demand'),
  invalidSnapshot(withPublication({ requestedGeneration: 2 }), 'requested above acknowledged without demand'),
  invalidSnapshot(withPublication({ publishedGeneration: 2 }), 'published above dirty'),
  valid(
    withPublication({ dirty: true, dirtyGeneration: 2, pendingDemand: true }),
    'dirty above published, dirty, with demand',
  ),
  invalidSnapshot(withPublication({ dirtyGeneration: 2, pendingDemand: true }), 'dirty above published, not dirty'),
  invalidSnapshot(withPublication({ dirty: true, dirtyGeneration: 2 }), 'dirty above published, without demand'),
  invalidSnapshot(withPublication({ dirty: true }), 'dirty without a dirty generation'),
  invalidSnapshot(withPublication({ pendingDemand: true }), 'demand without a cause'),
  invalidSnapshot(withPublication({ rtkCompletedGeneration: 2 }), 'RTK completed above required'),
  invalidSnapshot(withPublication({ rtkCompletedGeneration: 2, rtkRequiredGeneration: 2 }), 'RTK required above dirty'),
  valid(withPublication({ rtkCompletedGeneration: 0 }), 'RTK completed below required'),
  valid(
    withPublication({
      dirty: true,
      dirtyGeneration: 3,
      pendingDemand: true,
      rtkCompletedGeneration: 2,
      rtkRequiredGeneration: 3,
    }),
    'RTK required at dirty',
  ),
  valid(baseSnapshot({ publication: fullPublication({ queued: true }), queueDepth: 1 }), 'publication queued'),
  valid(withPublication({ running: true }), 'publication running'),
  invalidSnapshot(
    baseSnapshot({ publication: fullPublication({ queued: true, running: true }), queueDepth: 1 }),
    'publication queued and running',
  ),
];

const runningSources = (count: number): JsonRecord[] =>
  baseSources().map((source, index) => (index < count ? { ...source, lifecycle: 'running' } : source));
const queuedSources = (count: number): JsonRecord[] =>
  baseSources().map((source, index) => (index < count ? { ...source, lifecycle: 'queued' } : source));

const snapshotCases = (): Case[] => [
  valid(baseSnapshot(), 'complete snapshot'),
  valid(baseSnapshot({ publication: basePublication() }), 'snapshot with a minimal publication'),
  valid(baseSnapshot({ sources: baseSources().reverse() }), 'snapshot with sources in reverse order'),
  valid(
    baseSnapshot({ runningCount: 1, sources: sourcesWith({ 0: fullEntry() }) }),
    'snapshot with a full running entry',
  ),
  ...snapshotRequiredKeys.map((key) => invalidSnapshot(withoutKey(baseSnapshot(), key), `snapshot without ${key}`)),
  invalidSnapshot({ ...baseSnapshot(), extra: 1 }, 'snapshot extra key'),
  invalidSnapshot(null, 'snapshot null'),
  invalidSnapshot(undefined, 'snapshot undefined'),
  invalidSnapshot([], 'snapshot an array'),
  invalidSnapshot('snapshot', 'snapshot a string'),
  invalidSnapshot(baseSnapshot({ sources: {} }), 'snapshot sources an object'),
  ...stringFieldCases(
    'snapshot generatedAt',
    timestampValues,
    (generatedAt) => baseSnapshot({ generatedAt }),
    refused(SNAPSHOT_INVALID),
  ),
  ...integerFieldCases(
    'snapshot generation',
    MAX_SAFE,
    (generation) => baseSnapshot({ generation }),
    refused(SNAPSHOT_INVALID),
  ),
  ...stringFieldCases(
    'snapshot instanceId',
    boundedStringValues(160),
    (instanceId) => baseSnapshot({ instanceId }),
    refused(SNAPSHOT_INVALID),
  ),
  ...integerFieldCases(
    'snapshot queueDepth',
    sourceControlBounds.maxQueueDepth,
    (queueDepth) => baseSnapshot({ queueDepth }),
    refused(SNAPSHOT_INVALID),
  ),
  ...invalidIntegers(sourceControlBounds.maxRunningCount).map(([name, runningCount]) =>
    invalidSnapshot(baseSnapshot({ runningCount }), `snapshot runningCount ${name}`),
  ),
  // Running and queue counts
  valid(
    baseSnapshot({
      runningCount: sourceControlBounds.maxRunningCount,
      sources: runningSources(sourceControlBounds.maxRunningCount),
    }),
    'running sources at the running limit',
  ),
  invalidSnapshot(
    baseSnapshot({
      publication: fullPublication({ running: true }),
      runningCount: sourceControlBounds.maxRunningCount,
      sources: runningSources(sourceControlBounds.maxRunningCount),
    }),
    'running sources at the limit plus a running publication',
  ),
  valid(
    baseSnapshot({
      publication: fullPublication({ running: true }),
      runningCount: sourceControlBounds.maxRunningCount - 1,
      sources: runningSources(sourceControlBounds.maxRunningCount - 1),
    }),
    'running sources one under the limit plus a running publication',
  ),
  invalidSnapshot(
    baseSnapshot({
      runningCount: sourceControlBounds.maxRunningCount + 1,
      sources: runningSources(sourceControlBounds.maxRunningCount + 1),
    }),
    'running sources one over the running limit',
  ),
  invalidSnapshot(baseSnapshot({ sources: runningSources(1) }), 'one running source counted as zero'),
  invalidSnapshot(baseSnapshot({ runningCount: 1 }), 'no running source counted as one'),
  valid(
    baseSnapshot({ runningCount: 1, sources: sourcesWith({ 0: { lifecycle: 'pausing', policy: 'disabled' } }) }),
    'a pausing source counts as running',
  ),
  valid(baseSnapshot({ queueDepth: 2, sources: queuedSources(2) }), 'two queued sources with queue depth two'),
  invalidSnapshot(
    baseSnapshot({ queueDepth: 1, sources: queuedSources(2) }),
    'two queued sources with queue depth one',
  ),
  valid(
    baseSnapshot({ publication: fullPublication({ queued: true }), queueDepth: 3, sources: queuedSources(2) }),
    'two queued sources and a queued publication with queue depth three',
  ),
  invalidSnapshot(
    baseSnapshot({ publication: fullPublication({ queued: true }), queueDepth: 2, sources: queuedSources(2) }),
    'two queued sources and a queued publication with queue depth two',
  ),
  invalidSnapshot(
    baseSnapshot({ publication: fullPublication({ queued: true }) }),
    'queued publication with queue depth zero',
  ),
  // Catalogue
  invalidSnapshot(baseSnapshot({ sources: [] }), 'no sources'),
  invalidSnapshot(baseSnapshot({ sources: baseSources().slice(1) }), 'a missing source'),
  invalidSnapshot(
    baseSnapshot({ sources: [...baseSources().slice(0, -1), baseEntry(collectionSourceIds[0])] }),
    'a duplicate replacing the last source',
  ),
  invalidSnapshot(
    baseSnapshot({ sources: [...baseSources(), baseEntry(collectionSourceIds[0])] }),
    'one source too many',
  ),
  invalidSnapshot(baseSnapshot({ sources: sourcesWith({ 0: { id: 'unknown.sessions' } }) }), 'an unknown source id'),
  invalidSnapshot(
    baseSnapshot({ sources: sourcesWith({ 0: { label: 'Other' } }) }),
    'a source label that does not match',
  ),
  invalidSnapshot(
    baseSnapshot({ sources: sourcesWith({ 0: { cadenceMs: 1 } }) }),
    'a source cadence that does not match',
  ),
  invalidSnapshot(
    baseSnapshot({ sources: sourcesWith({ 0: { lifecycle: 'invented' } }) }),
    'a source with an invalid lifecycle',
  ),
  invalidSnapshot(baseSnapshot({ sources: sourcesWith({ 0: { extra: 1 } }) }), 'a source with an extra key'),
  invalidSnapshot(
    baseSnapshot({ sources: sourcesWith({ 0: { reason: { code: 'none', extra: 1 } } }) }),
    'a source reason with an extra key',
  ),
  invalidSnapshot(
    baseSnapshot({ sources: sourcesWith({ 0: { policy: 'disabled' } }) }),
    'a scheduled source that is disabled',
  ),
  invalidSnapshot(
    baseSnapshot({ sources: sourcesWith({ 0: { progress: { phase: 'reading' } } }) }),
    'a scheduled source with progress',
  ),
  invalidSnapshot(baseSnapshot({ sources: [...baseSources().slice(0, -1), null] }), 'a null source'),
  {
    input: baseSnapshot({
      sources: sourcesWith({ 0: { durationMs: undefined, reason: { code: 'none', message: undefined } } }),
    }),
    name: 'a source with optional keys holding undefined',
    outcome: accepted(baseSnapshot({ sources: sourcesWith({ 0: { reason: { code: 'none', message: undefined } } }) })),
  },
  valid(
    padWithWarnings(
      (groups) => baseSnapshot({ sources: sourcesWith({ 0: { warnings: groups[0] } }) }),
      1,
      baseSnapshotBytes() + sourceControlBounds.maxEventBytes + 1000,
    ) as JsonRecord,
    'a source larger than the entry size bound',
  ),
  ...publicationCases(),
  // Serialized size
  valid(
    padSnapshot(sourceControlBounds.maxSnapshotBytes - 1),
    `snapshot of ${sourceControlBounds.maxSnapshotBytes - 1} serialized bytes`,
  ),
  valid(
    padSnapshot(sourceControlBounds.maxSnapshotBytes),
    `snapshot of ${sourceControlBounds.maxSnapshotBytes} serialized bytes`,
  ),
  {
    input: padSnapshot(sourceControlBounds.maxSnapshotBytes + 1),
    name: `snapshot of ${sourceControlBounds.maxSnapshotBytes + 1} serialized bytes`,
    outcome: refused(SNAPSHOT_SIZE),
  },
  {
    input: { ...baseSnapshot(), extra: 'x'.repeat(sourceControlBounds.maxSnapshotBytes) },
    name: 'snapshot oversized by an extra key',
    outcome: refused(SNAPSHOT_SIZE),
  },
  { input: cyclic(baseSnapshot()), name: 'snapshot with a cycle', outcome: refused(SNAPSHOT_SERIAL) },
  { input: baseSnapshot({ generation: 1n }), name: 'snapshot with a BigInt', outcome: refused(SNAPSHOT_SERIAL) },
];

function baseSnapshotBytes(): number {
  return jsonBytes(baseSnapshot());
}

// ---------------------------------------------------------------------------------------------------
// Command response
// ---------------------------------------------------------------------------------------------------

const RESPONSE_INVALID = 'Source control command response is invalid.';
const RESPONSE_SIZE = 'Command response exceeds its size limit.';
const RESPONSE_SERIAL = 'Command response is not serializable.';
const maxResponseBytes = sourceControlBounds.maxSnapshotBytes + sourceControlBounds.maxEventBytes;

const okResponse = (overrides: JsonRecord = {}): JsonRecord => ({
  accepted: true,
  ok: true,
  snapshot: baseSnapshot(),
  ...overrides,
});
const baseError = (overrides: JsonRecord = {}): JsonRecord => ({
  message: 'The engine is unavailable.',
  reason: 'engine-unavailable',
  tag: 'SourceControlCommandError',
  ...overrides,
});
const errorResponse = (overrides: JsonRecord = {}): JsonRecord => ({ error: baseError(overrides), ok: false });

const padResponse = (target: number): JsonRecord =>
  padWithWarnings(
    (groups) =>
      okResponse({
        snapshot: baseSnapshot({
          sources: baseSources().map((source, index) => ({ ...source, warnings: groups[index] ?? [] })),
        }),
      }),
    collectionSourceDefinitions.length,
    target,
  ) as JsonRecord;

const invalidResponse = (input: unknown, name: string): Case => ({ input, name, outcome: refused(RESPONSE_INVALID) });

const responseCases = (): Case[] => [
  ...[true, false, 0, 1, collectionSourceIds.length].map((value) =>
    valid(okResponse({ accepted: value }), `accepted ${String(value)}`),
  ),
  ...[collectionSourceIds.length + 1, -1, 1.5, Number.NaN, MAX_SAFE + 1, '1', null].map((value) =>
    invalidResponse(
      okResponse({ accepted: value }),
      `accepted ${typeof value === 'string' ? `'${value}'` : String(value)}`,
    ),
  ),
  invalidResponse(withoutKey(okResponse(), 'accepted'), 'ok response without accepted'),
  invalidResponse(okResponse({ accepted: undefined }), 'ok response accepted undefined'),
  {
    input: withoutKey(okResponse(), 'snapshot'),
    name: 'ok response without snapshot',
    outcome: refused(SNAPSHOT_INVALID),
  },
  {
    input: okResponse({ snapshot: undefined }),
    name: 'ok response snapshot undefined',
    outcome: refused(SNAPSHOT_INVALID),
  },
  { input: okResponse({ snapshot: null }), name: 'ok response snapshot null', outcome: refused(SNAPSHOT_INVALID) },
  {
    input: okResponse({ snapshot: { ...baseSnapshot(), queueDepth: -1 } }),
    name: 'ok response with an invalid snapshot',
    outcome: refused(SNAPSHOT_INVALID),
  },
  invalidResponse(
    okResponse({ accepted: 'yes', snapshot: { ...baseSnapshot(), queueDepth: -1 } }),
    'ok response with an invalid accepted and an invalid snapshot',
  ),
  invalidResponse(okResponse({ extra: 1 }), 'ok response extra key'),
  invalidResponse(okResponse({ error: baseError() }), 'ok response with an error'),
  invalidResponse(withoutKey(okResponse(), 'ok'), 'response without ok'),
  invalidResponse(okResponse({ ok: 'true' }), 'response ok a string'),
  invalidResponse(okResponse({ ok: 1 }), 'response ok a number'),
  invalidResponse(null, 'response null'),
  invalidResponse(undefined, 'response undefined'),
  invalidResponse([], 'response an array'),
  invalidResponse('ok', 'response a string'),
  valid(errorResponse(), 'error response'),
  invalidResponse({ ...errorResponse(), extra: 1 }, 'error response extra key'),
  invalidResponse({ ...errorResponse(), snapshot: baseSnapshot() }, 'error response with a snapshot'),
  invalidResponse({ ok: false }, 'error response without error'),
  invalidResponse({ error: null, ok: false }, 'error response error null'),
  invalidResponse({ error: 'unavailable', ok: false }, 'error response error a string'),
  invalidResponse({ error: [], ok: false }, 'error response error an array'),
  invalidResponse(errorResponse({ extra: 1 }), 'error extra key'),
  ...['message', 'reason', 'tag'].map((key) =>
    invalidResponse({ error: withoutKey(baseError(), key), ok: false }, `error without ${key}`),
  ),
  invalidResponse(errorResponse({ tag: 'OtherError' }), 'error with another tag'),
  ...stringFieldCases(
    'error message',
    boundedStringValues(sourceControlBounds.maxMessageLength),
    (message) => errorResponse({ message }),
    refused(RESPONSE_INVALID),
  ),
  ...stringFieldCases('error reason', codeValues, (reason) => errorResponse({ reason }), refused(RESPONSE_INVALID)),
  // Serialized size
  valid(
    okResponse({ snapshot: padSnapshot(sourceControlBounds.maxSnapshotBytes) }),
    'ok response with a snapshot at its size limit',
  ),
  {
    input: okResponse({ snapshot: padSnapshot(sourceControlBounds.maxSnapshotBytes + 1) }),
    name: 'ok response with a snapshot one byte over its size limit',
    outcome: refused(SNAPSHOT_SIZE),
  },
  {
    input: padResponse(maxResponseBytes),
    name: `ok response of ${maxResponseBytes} serialized bytes`,
    outcome: refused(SNAPSHOT_SIZE),
  },
  {
    input: padResponse(maxResponseBytes + 1),
    name: `ok response of ${maxResponseBytes + 1} serialized bytes`,
    outcome: refused(RESPONSE_SIZE),
  },
  {
    input: { ...errorResponse(), extra: 'x'.repeat(maxResponseBytes) },
    name: 'error response oversized by an extra key',
    outcome: refused(RESPONSE_SIZE),
  },
  { input: cyclic(errorResponse()), name: 'response with a cycle', outcome: refused(RESPONSE_SERIAL) },
  { input: okResponse({ accepted: 1n }), name: 'response with a BigInt', outcome: refused(RESPONSE_SERIAL) },
];

// ---------------------------------------------------------------------------------------------------
// Publication event
// ---------------------------------------------------------------------------------------------------

const EVENT_INVALID = 'Report publication event is invalid.';
const EVENT_SIZE = 'Report publication event exceeds its size limit.';
const EVENT_SERIAL = 'Report publication event is not serializable.';

const baseEvent = (overrides: JsonRecord = {}): JsonRecord => ({
  instanceId: 'instance-a',
  publishedAt: T0,
  revision: 'revision-1',
  sourceControlGeneration: 1,
  ...overrides,
});

const invalidEvent = (input: unknown, name: string): Case => ({ input, name, outcome: refused(EVENT_INVALID) });

const padEvent = (target: number): JsonRecord => {
  const base = { ...baseEvent(), extra: '' };
  return { ...baseEvent(), extra: 'x'.repeat(target - jsonBytes(base)) };
};

const eventCases = (): Case[] => [
  valid(baseEvent(), 'publication event'),
  ...['instanceId', 'publishedAt', 'revision', 'sourceControlGeneration'].map((key) =>
    invalidEvent(withoutKey(baseEvent(), key), `event without ${key}`),
  ),
  ...['instanceId', 'publishedAt', 'revision', 'sourceControlGeneration'].map((key) =>
    invalidEvent({ ...baseEvent(), [key]: undefined }, `event ${key} undefined`),
  ),
  invalidEvent({ ...baseEvent(), extra: 1 }, 'event extra key'),
  invalidEvent(null, 'event null'),
  invalidEvent(undefined, 'event undefined'),
  invalidEvent([], 'event an array'),
  invalidEvent('event', 'event a string'),
  ...stringFieldCases(
    'event instanceId',
    boundedStringValues(160),
    (instanceId) => baseEvent({ instanceId }),
    refused(EVENT_INVALID),
  ),
  ...stringFieldCases(
    'event publishedAt',
    timestampValues,
    (publishedAt) => baseEvent({ publishedAt }),
    refused(EVENT_INVALID),
  ),
  ...stringFieldCases(
    'event revision',
    [
      ['160 characters', 'a'.repeat(160), true],
      ['161 characters', 'a'.repeat(161), false],
      ['starting with punctuation', '.revision', false],
      ['the empty string', '', false],
      ['a number', 1, false],
    ],
    (revision) => baseEvent({ revision }),
    refused(EVENT_INVALID),
  ),
  valid(baseEvent({ sourceControlGeneration: 0 }), 'event generation 0'),
  valid(baseEvent({ sourceControlGeneration: MAX_SAFE }), 'event generation MAX_SAFE_INTEGER'),
  ...invalidIntegers(MAX_SAFE)
    .filter(([name]) => name !== 'limit + 1')
    .map(([name, sourceControlGeneration]) =>
      invalidEvent(baseEvent({ sourceControlGeneration }), `event generation ${name}`),
    ),
  invalidEvent(
    padEvent(sourceControlBounds.maxEventBytes),
    `event with an extra key at ${sourceControlBounds.maxEventBytes} serialized bytes`,
  ),
  {
    input: padEvent(sourceControlBounds.maxEventBytes + 1),
    name: `event with an extra key at ${sourceControlBounds.maxEventBytes + 1} serialized bytes`,
    outcome: refused(EVENT_SIZE),
  },
  { input: cyclic(baseEvent()), name: 'event with a cycle', outcome: refused(EVENT_SERIAL) },
  { input: baseEvent({ sourceControlGeneration: 1n }), name: 'event with a BigInt', outcome: refused(EVENT_SERIAL) },
];

describe('source-control characterization: parseSourceControlCommand', () => {
  runCases(parseSourceControlCommand, commandCases);
});

describe('source-control characterization: parseSourceControlEntryView', () => {
  runCases(parseSourceControlEntryView, entryCases());
});

describe('source-control characterization: parseSourceControlSnapshot', () => {
  runCases(parseSourceControlSnapshot, snapshotCases());
});

describe('source-control characterization: parseSourceControlCommandResponse', () => {
  runCases(parseSourceControlCommandResponse, responseCases());
});

describe('source-control characterization: parseReportPublishedEvent', () => {
  runCases(parseReportPublishedEvent, eventCases());
});

describe('source-control characterization: fixtures', () => {
  test('the size fixtures land on their exact byte targets', () => {
    expect(jsonBytes(padSnapshot(sourceControlBounds.maxSnapshotBytes))).toBe(sourceControlBounds.maxSnapshotBytes);
    expect(jsonBytes(padResponse(maxResponseBytes + 1))).toBe(maxResponseBytes + 1);
    expect(jsonBytes(padEvent(sourceControlBounds.maxEventBytes))).toBe(sourceControlBounds.maxEventBytes);
    expect(
      jsonBytes(
        padWithWarnings(
          (groups) => baseEntry('claude.sessions', { warnings: groups[0] }),
          1,
          sourceControlBounds.maxEventBytes,
        ),
      ),
    ).toBe(sourceControlBounds.maxEventBytes);
  });
});
