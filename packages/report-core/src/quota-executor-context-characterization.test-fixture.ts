/**
 * Inputs of the stored provider quota, executor observation and project group characterization (plan 148,
 * packet E2): a few valid values per parser (every provider, window scope, account scope, executor state and
 * optional field), each run through the single and paired faults of `parser-characterization.test-fixture.ts`,
 * plus the cases a generic fault cannot reach (holes, coercing values, bounds at and over, non-canonical
 * instants, duplicate and overlapping groups, empty sources).
 */
import {
  type CharacterizationCase,
  casesFor,
  deepCopy,
  pairedFaults,
  singleFaults,
  withLeadingHole,
} from './parser-characterization.test-fixture';
import { isProjectGroupConfigArray, parseProjectGroupConfigs } from './project-group';
import {
  PROVIDER_QUOTA_MAXIMUM_POINTS,
  parseProviderQuotaHistoryRequest,
  parseProviderQuotaHistoryResult,
  parseProviderQuotaObservation,
} from './provider-quota';
import { EXECUTOR_BOUNDS, parseExecutorObservation } from './work-executors';

type Json = Record<string, unknown>;
type Input = readonly [name: string, input: unknown];

const AT = '2026-07-01T10:00:00.000Z';
const LATER = '2026-07-01T12:00:00.000Z';
const FINGERPRINT = 'a'.repeat(EXECUTOR_BOUNDS.accountFingerprintLength);

/** An array with a hole at `index` and every other element kept. */
const holed = (values: readonly unknown[], index: number): unknown[] => {
  const copy: unknown[] = new Array(values.length + 1);
  for (let position = 0; position < copy.length; position += 1) {
    if (position < index) {
      copy[position] = deepCopy(values[position]);
    } else if (position > index) {
      copy[position] = deepCopy(values[position - 1]);
    }
  }
  return copy;
};

const named = (label: string, inputs: readonly Input[]): Input[] =>
  inputs.map(([name, input]) => [`${label}: ${name}`, input] as const);

// --- Provider quota observations -------------------------------------------------------------------------

const window = (id: string, overrides: Json = {}): Json => ({
  blocked: false,
  group: 'weekly',
  id,
  label: `Window ${id}`,
  limitSeconds: 604_800,
  remainingPercent: 60,
  resetsAt: LATER,
  scope: 'provider',
  usedPercent: 40,
  ...overrides,
});

const codexScoped: Json = {
  accountScope: FINGERPRINT,
  machineId: 'machine-a',
  machineLabel: 'Machine A',
  observedAt: AT,
  plan: 'pro',
  providerGeneratedAt: null,
  providerKey: 'codex',
  providerLabel: 'Codex',
  source: { confidence: 'authoritative', key: 'codex-app-server', mode: 'poll' },
  state: 'ok',
  windows: [window('primary', { group: '5h', limitSeconds: 18_000 }), window('secondary', { scope: 'model' })],
};

const claudeUnscoped: Json = {
  accountScope: null,
  machineId: 'machine-b',
  machineLabel: null,
  observedAt: AT,
  plan: null,
  providerGeneratedAt: LATER,
  providerKey: 'claude',
  providerLabel: 'Claude',
  source: { confidence: 'historical', key: 'claude-agent-sdk', mode: 'backfill' },
  state: 'auth-required',
  windows: [],
};

const openCodeGo: Json = {
  accountScope: '',
  machineId: 'machine-c',
  machineLabel: 'Machine C',
  observedAt: AT,
  plan: 'go',
  providerGeneratedAt: null,
  providerKey: 'opencode',
  providerLabel: 'OpenCode',
  source: { confidence: 'derived', key: 'opencode-usage-limits', mode: 'push' },
  state: 'partial',
  windows: [
    window('go:rolling', {
      blocked: true,
      group: null,
      limitSeconds: null,
      remainingPercent: 0,
      resetsAt: null,
      scope: 'global',
      usedPercent: 100,
    }),
  ],
};

const observationInputs = (): Input[] => {
  const withWindows = (windows: unknown): Json => ({ ...deepCopy(codexScoped), windows });
  const primary = (codexScoped.windows as Json[])[0] as Json;
  const secondary = (codexScoped.windows as Json[])[1] as Json;
  const special: Input[] = [
    ...(['ok', 'partial', 'auth-required', 'unsupported', 'stale', 'error'] as const).map(
      (state): Input => [`state ${state}`, { ...deepCopy(codexScoped), state }],
    ),
    ...(['authoritative', 'historical', 'derived'] as const).flatMap((confidence) =>
      (['poll', 'push', 'backfill'] as const).map(
        (mode): Input => [
          `source ${confidence} ${mode}`,
          { ...deepCopy(codexScoped), source: { confidence, key: 'k', mode } },
        ],
      ),
    ),
    [
      'source confidence as a one-element list',
      { ...deepCopy(codexScoped), source: { confidence: ['derived'], key: 'k', mode: 'poll' } },
    ],
    [
      'source mode as a one-element list',
      { ...deepCopy(codexScoped), source: { confidence: 'derived', key: 'k', mode: ['push'] } },
    ],
    ['state as a one-element list', { ...deepCopy(codexScoped), state: ['ok'] }],
    ['source key padded', { ...deepCopy(codexScoped), source: { confidence: 'derived', key: ' k ', mode: 'poll' } }],
    ['source key blank', { ...deepCopy(codexScoped), source: { confidence: 'derived', key: '   ', mode: 'poll' } }],
    ['source with no key', { ...deepCopy(codexScoped), source: { confidence: 'derived', mode: 'poll' } }],
    ['source as a list', { ...deepCopy(codexScoped), source: ['derived', 'k', 'poll'] }],
    ['machineId padded', { ...deepCopy(codexScoped), machineId: ' machine-a ' }],
    ['machineId blank', { ...deepCopy(codexScoped), machineId: ' \t ' }],
    ['providerKey blank', { ...deepCopy(codexScoped), providerKey: '  ' }],
    ['providerLabel padded', { ...deepCopy(codexScoped), providerLabel: ' Codex ' }],
    ['accountScope blank', { ...deepCopy(codexScoped), accountScope: '   ' }],
    ['machineLabel empty', { ...deepCopy(codexScoped), machineLabel: '' }],
    ['plan empty', { ...deepCopy(codexScoped), plan: '' }],
    ['observedAt without milliseconds', { ...deepCopy(codexScoped), observedAt: '2026-07-01T10:00:00Z' }],
    ['observedAt with an offset', { ...deepCopy(codexScoped), observedAt: '2026-07-01T12:00:00.000+02:00' }],
    ['observedAt as a Date', { ...deepCopy(codexScoped), observedAt: new Date(AT) }],
    ['observedAt as epoch milliseconds', { ...deepCopy(codexScoped), observedAt: Date.parse(AT) }],
    ['observedAt in another year format', { ...deepCopy(codexScoped), observedAt: '+002026-07-01T10:00:00.000Z' }],
    [
      'providerGeneratedAt without milliseconds',
      { ...deepCopy(codexScoped), providerGeneratedAt: '2026-07-01T10:00:00Z' },
    ],
    ['providerGeneratedAt canonical', { ...deepCopy(codexScoped), providerGeneratedAt: LATER }],
    ['windows absent', Object.fromEntries(Object.entries(deepCopy(codexScoped)).filter(([key]) => key !== 'windows'))],
    ['windows undefined', withWindows(undefined)],
    ['windows null', withWindows(null)],
    ['windows a string', withWindows('primary')],
    ['windows an object', withWindows({ 0: primary })],
    ['windows empty', withWindows([])],
    ['windows with one hole after them', withWindows(holed([primary, secondary], 2))],
    ['windows with one hole between them', withWindows(holed([primary, secondary], 1))],
    ['windows of one hole', withWindows(new Array(1))],
    ['windows of two holes', withWindows(new Array(2))],
    ['windows with two holes', withWindows(holed(holed([primary, secondary], 1), 0))],
    ['windows with an undefined entry', withWindows([primary, undefined])],
    ['windows with a null entry', withWindows([primary, null])],
    ['windows with a repeated id', withWindows([primary, { ...primary, label: 'Other' }])],
    ['windows whose ids differ only by case', withWindows([primary, { ...primary, id: 'PRIMARY' }])],
    [
      'windows whose ids are one key once well formed',
      withWindows([
        { ...primary, id: '\uD800:primary' },
        { ...primary, id: '�:primary' },
      ]),
    ],
    ['a window id with a lone surrogate', withWindows([{ ...primary, id: '\uDC00:primary' }])],
    ['a window id padded', withWindows([{ ...primary, id: ' primary ' }])],
    ['a window id blank', withWindows([{ ...primary, id: '  ' }])],
    ['a window usedPercent at 0', withWindows([{ ...primary, usedPercent: 0 }])],
    ['a window usedPercent at 100', withWindows([{ ...primary, usedPercent: 100 }])],
    ['a window usedPercent over 100', withWindows([{ ...primary, usedPercent: 100.5 }])],
    ['a window usedPercent below 0', withWindows([{ ...primary, usedPercent: -0.5 }])],
    ['a window remainingPercent -0', withWindows([{ ...primary, remainingPercent: -0 }])],
    [
      'a window limitSeconds at the smallest positive number',
      withWindows([{ ...primary, limitSeconds: Number.MIN_VALUE }]),
    ],
    ['a window limitSeconds unsafe', withWindows([{ ...primary, limitSeconds: Number.MAX_SAFE_INTEGER + 2 }])],
    ['a window limitSeconds 0', withWindows([{ ...primary, limitSeconds: 0 }])],
    ['a window resetsAt with an offset', withWindows([{ ...primary, resetsAt: '2026-07-01T14:00:00+02:00' }])],
    ['a window resetsAt on 30 February', withWindows([{ ...primary, resetsAt: '2026-02-30T10:00:00Z' }])],
    ['a window group blank', withWindows([{ ...primary, group: ' ' }])],
    ['a window scope unknown', withWindows([{ ...primary, scope: 'account' }])],
    ['a window scope inherited name', withWindows([{ ...primary, scope: 'toString' }])],
    ['a window blocked as 1', withWindows([{ ...primary, blocked: 1 }])],
    [
      'a window with every optional key removed',
      withWindows([{ blocked: false, id: 'p', label: 'P', scope: 'global' }]),
    ],
    ['a window as a class instance', withWindows([Object.assign(Object.create({ inherited: 1 }), primary)])],
    ['256 windows', withWindows(Array.from({ length: 256 }, (_, index) => window(`w${index}`)))],
    ['257 windows', withWindows(Array.from({ length: 257 }, (_, index) => window(`w${index}`)))],
    ['the observation as a class instance', Object.assign(Object.create({ inherited: 1 }), deepCopy(codexScoped))],
    ['the observation with a symbol key', { ...deepCopy(codexScoped), [Symbol('extra')]: 1 }],
    // A vocabulary field whose text cannot be read: `String()` throws on an object whose `toString` is not
    // callable, which JSON can write. The answers of these cases differ from the hand guard's (see the test).
    ['state as an object whose toString is null', { ...deepCopy(codexScoped), state: { toString: null } }],
    [
      'source confidence as an object whose toString is a string',
      { ...deepCopy(codexScoped), source: { ...(codexScoped.source as Json), confidence: { toString: 'x' } } },
    ],
    [
      'source mode as an object whose toString is null',
      { ...deepCopy(codexScoped), source: { ...(codexScoped.source as Json), mode: { toString: null } } },
    ],
    ['a list', [deepCopy(codexScoped)]],
    ['a string', 'observation'],
    ['undefined', undefined],
  ];
  return [
    ['codex fingerprint-scoped', deepCopy(codexScoped)],
    ['claude unscoped', deepCopy(claudeUnscoped)],
    ['opencode empty scope', deepCopy(openCodeGo)],
    ...special,
    ...singleFaults('codex', codexScoped),
    ...singleFaults('claude', claudeUnscoped, { maxDepth: 1 }),
    ...singleFaults('opencode', openCodeGo),
    ...pairedFaults('codex', codexScoped, { limit: 200 }),
  ];
};

// --- Provider quota history (wire) ---------------------------------------------------------------------

const historyRequest: Json = { from: AT, machineId: 'machine-a', maximumPoints: 500, providerKey: 'codex', to: LATER };

const historyRequestInputs = (): Input[] => {
  const request = (overrides: Json): Json => ({ ...deepCopy(historyRequest), ...overrides });
  const without = (...keys: string[]): Json =>
    Object.fromEntries(Object.entries(deepCopy(historyRequest)).filter(([key]) => !keys.includes(key)));
  return [
    ['valid', deepCopy(historyRequest)],
    ['only the range', without('machineId', 'maximumPoints', 'providerKey')],
    ['maximumPoints absent', without('maximumPoints')],
    ['maximumPoints undefined', request({ maximumPoints: undefined })],
    ['maximumPoints null', request({ maximumPoints: null })],
    ['maximumPoints at 2', request({ maximumPoints: 2 })],
    ['maximumPoints at 1', request({ maximumPoints: 1 })],
    ['maximumPoints at its maximum', request({ maximumPoints: PROVIDER_QUOTA_MAXIMUM_POINTS })],
    ['maximumPoints over its maximum', request({ maximumPoints: PROVIDER_QUOTA_MAXIMUM_POINTS + 1 })],
    ['maximumPoints fractional', request({ maximumPoints: 2.5 })],
    ['maximumPoints -0', request({ maximumPoints: -0 })],
    ['maximumPoints as text', request({ maximumPoints: '500' })],
    ['maximumPoints unsafe', request({ maximumPoints: Number.MAX_SAFE_INTEGER + 1 })],
    ['machineId padded', request({ machineId: ' machine-a ' })],
    ['machineId blank', request({ machineId: '  ' })],
    ['machineId undefined', request({ machineId: undefined })],
    ['machineId null', request({ machineId: null })],
    ['providerKey padded', request({ providerKey: '\tcodex\n' })],
    ['providerKey empty', request({ providerKey: '' })],
    ['providerKey undefined', request({ providerKey: undefined })],
    ['from equal to', request({ to: AT })],
    ['from after to', request({ from: LATER, to: AT })],
    ['from after to and a bad maximumPoints', request({ from: LATER, maximumPoints: 1, to: AT })],
    ['from without milliseconds', request({ from: '2026-07-01T10:00:00Z' })],
    ['to with an offset', request({ to: '2026-07-01T14:00:00+02:00' })],
    ['from absent', without('from')],
    ['to as a Date', request({ to: new Date(LATER) })],
    ['a bad maximumPoints and a blank machineId', request({ machineId: ' ', maximumPoints: 0 })],
    ['an unknown key', request({ machine: 'machine-a' })],
    ['an unknown key and a bad range', request({ from: 'x', machine: 'machine-a' })],
    ['a class instance', Object.assign(Object.create({ inherited: 1 }), deepCopy(historyRequest))],
    ['a list', [deepCopy(historyRequest)]],
    ['null', null],
    ...singleFaults('request', historyRequest),
  ];
};

const point = (overrides: Json = {}): Json => ({
  accountScope: FINGERPRINT,
  blocked: false,
  firstObservedAt: AT,
  group: '5h',
  lastObservedAt: LATER,
  limitSeconds: 18_000,
  machineId: 'machine-a',
  machineLabel: 'Machine A',
  providerKey: 'codex',
  providerLabel: 'Codex',
  resetAt: LATER,
  source: { confidence: 'authoritative', key: 'codex-app-server', mode: 'poll' },
  usedPercent: 40,
  windowId: 'primary',
  windowLabel: '5h',
  ...overrides,
});

const coverage = (overrides: Json = {}): Json => ({
  accountScope: null,
  firstObservedAt: AT,
  largestGapMs: 0,
  lastObservedAt: LATER,
  machineId: 'machine-a',
  pointCount: 2,
  providerKey: 'codex',
  sourceConfidence: 'authoritative',
  sourceKey: 'codex-app-server',
  windowId: 'primary',
  ...overrides,
});

const latestProvider: Json = {
  generatedAt: LATER,
  key: `codex:${FINGERPRINT}`,
  label: 'Codex',
  machineId: 'machine-a',
  machineLabel: 'Machine A',
  plan: 'pro',
  source: 'live-api',
  state: 'ok',
  windows: [window('primary')],
};

const historyResult: Json = {
  coverage: [coverage()],
  generatedAt: LATER,
  latest: [latestProvider],
  points: [point(), point({ accountScope: null, group: null, limitSeconds: null, resetAt: null, usedPercent: null })],
  skipped: 0,
  truncated: false,
};

const historyResultInputs = (): Input[] => {
  const result = (overrides: Json): Json => ({ ...deepCopy(historyResult), ...overrides });
  return [
    ['valid', deepCopy(historyResult)],
    ['empty', result({ coverage: [], latest: [], points: [] })],
    ['truncated with skipped rows', result({ skipped: 3, truncated: true })],
    ['skipped unsafe', result({ skipped: Number.MAX_SAFE_INTEGER + 1 })],
    ['skipped -0', result({ skipped: -0 })],
    ['a point with usedPercent at 100', result({ points: [point({ usedPercent: 100 })] })],
    ['a point with usedPercent over 100', result({ points: [point({ usedPercent: 101 })] })],
    ['a point with usedPercent NaN', result({ points: [point({ usedPercent: Number.NaN })] })],
    ['a point with usedPercent Infinity', result({ points: [point({ usedPercent: Number.POSITIVE_INFINITY })] })],
    ['a point with limitSeconds Infinity', result({ points: [point({ limitSeconds: Number.POSITIVE_INFINITY })] })],
    ['a point with a padded group', result({ points: [point({ group: ' 5h ' })] })],
    ['a point with an empty accountScope', result({ points: [point({ accountScope: '' })] })],
    [
      'a point with a non-canonical first observation',
      result({ points: [point({ firstObservedAt: '2026-07-01T10:00:00Z' })] }),
    ],
    [
      'a point source with an extra key',
      result({ points: [point({ source: { confidence: 'derived', extra: 1, key: 'k', mode: 'poll' } })] }),
    ],
    ['points with a hole', result({ points: holed([point()], 1) })],
    ['points of one hole', result({ points: new Array(1) })],
    ['coverage with a hole', result({ coverage: withLeadingHole([coverage()]) })],
    ['latest with a hole', result({ latest: withLeadingHole([deepCopy(latestProvider)]) })],
    ['coverage with largestGapMs fractional', result({ coverage: [coverage({ largestGapMs: 1.5 })] })],
    ['coverage with pointCount fractional', result({ coverage: [coverage({ pointCount: 1.5 })] })],
    ['coverage with pointCount unsafe', result({ coverage: [coverage({ pointCount: 2 ** 53 })] })],
    ['coverage with an unknown sourceConfidence', result({ coverage: [coverage({ sourceConfidence: 'guessed' })] })],
    ['coverage with sourceConfidence as a list', result({ coverage: [coverage({ sourceConfidence: ['derived'] })] })],
    // A vocabulary field whose text cannot be read (see the observation cases above).
    [
      'coverage with sourceConfidence as an object whose toString is a string',
      result({ coverage: [coverage({ sourceConfidence: { toString: 'x' } })] }),
    ],
    [
      'a point source confidence as an object whose toString is null',
      result({ points: [point({ source: { confidence: { toString: null }, key: 'k', mode: 'poll' } })] }),
    ],
    [
      'coverage with sourceConfidence unreadable and skipped -1',
      result({ coverage: [coverage({ sourceConfidence: { toString: 'x' } })], skipped: -1 }),
    ],
    ['a point with limitSeconds 0', result({ points: [point({ limitSeconds: 0 })] })],
    [
      'latest provider without optional fields',
      result({ latest: [{ ...latestProvider, machineId: undefined, machineLabel: undefined }] }),
    ],
    ['latest not a list', result({ latest: {} })],
    ['points not a list', result({ points: {} })],
    ['generatedAt non-canonical', result({ generatedAt: '2026-07-01T12:00:00Z' })],
    ['truncated as 0', result({ truncated: 0 })],
    ['a class instance', Object.assign(Object.create({ inherited: 1 }), deepCopy(historyResult))],
    ...singleFaults('result', historyResult, {
      maxDepth: 3,
      values: [
        ['null', null],
        ['undefined', undefined],
        ['-1', -1],
        ['1.5', 1.5],
        ['"x"', 'x'],
        ['an empty object', {}],
      ],
    }),
  ];
};

// --- Executor observations -------------------------------------------------------------------------------

const executorObservation: Json = {
  accountFingerprint: FINGERPRINT,
  authEvidence: 'codex login status exit 0',
  authMethod: 'chatgpt',
  authState: 'logged-in',
  binaryPath: '/usr/local/bin/codex',
  harness: 'codex',
  machineId: 'machine-a',
  observedAt: AT,
  outcome: 'observed',
  version: 'codex-cli 1.0.0',
};

const legacyExecutorObservation: Json = {
  authEvidence: 'claude auth status exit 1',
  authState: 'logged-out',
  binaryPath: null,
  harness: 'claude-code',
  machineId: 'machine-b',
  observedAt: AT,
  outcome: 'unavailable',
  version: null,
};

const executorInputs = (): Input[] => {
  const observation = (overrides: Json): Json => ({ ...deepCopy(executorObservation), ...overrides });
  const states: Input[] = (['claude-code', 'codex'] as const).flatMap((harness) =>
    (['logged-in', 'logged-out', 'unknown'] as const).flatMap((authState) =>
      (['observed', 'unavailable', 'timeout', 'invalid'] as const).map(
        (outcome): Input => [`${harness} ${authState} ${outcome}`, observation({ authState, harness, outcome })],
      ),
    ),
  );
  const bounded = (key: string, maximum: number): Input[] => [
    [`${key} at its bound`, observation({ [key]: 'x'.repeat(maximum) })],
    [`${key} over its bound`, observation({ [key]: 'x'.repeat(maximum + 1) })],
    [`${key} padded`, observation({ [key]: ' value ' })],
    [`${key} blank`, observation({ [key]: '   ' })],
    [`${key} with a C0 control character`, observation({ [key]: 'value\u0007' })],
    [`${key} with a C1 control character`, observation({ [key]: 'value\u0085' })],
    [`${key} with a tab`, observation({ [key]: 'a\tb' })],
    [`${key} of astral characters at the UTF-16 bound`, observation({ [key]: '😀'.repeat(maximum / 2) })],
  ];
  return [
    ['valid', deepCopy(executorObservation)],
    ['legacy without authMethod and fingerprint', deepCopy(legacyExecutorObservation)],
    ...states,
    ['authMethod undefined', observation({ authMethod: undefined })],
    ['authMethod null', observation({ authMethod: null })],
    ['accountFingerprint undefined', observation({ accountFingerprint: undefined })],
    ['accountFingerprint null', observation({ accountFingerprint: null })],
    [
      'accountFingerprint uppercase',
      observation({ accountFingerprint: 'A'.repeat(EXECUTOR_BOUNDS.accountFingerprintLength) }),
    ],
    [
      'accountFingerprint one short',
      observation({ accountFingerprint: 'a'.repeat(EXECUTOR_BOUNDS.accountFingerprintLength - 1) }),
    ],
    [
      'accountFingerprint one long',
      observation({ accountFingerprint: 'a'.repeat(EXECUTOR_BOUNDS.accountFingerprintLength + 1) }),
    ],
    ['binaryPath undefined', observation({ binaryPath: undefined })],
    ['version undefined', observation({ version: undefined })],
    ...bounded('authEvidence', EXECUTOR_BOUNDS.maxText),
    ...bounded('authMethod', EXECUTOR_BOUNDS.maxAuthMethod),
    ...bounded('binaryPath', EXECUTOR_BOUNDS.maxPath),
    ...bounded('version', EXECUTOR_BOUNDS.maxText),
    ...bounded('machineId', EXECUTOR_BOUNDS.maxScope),
    ['observedAt with an offset', observation({ observedAt: '2026-07-01T12:00:00+02:00' })],
    ['observedAt without milliseconds', observation({ observedAt: '2026-07-01T10:00:00Z' })],
    ['observedAt a date only', observation({ observedAt: '2026-07-01' })],
    ['observedAt free text', observation({ observedAt: 'July 1, 2026 10:00 UTC' })],
    ['observedAt as a Date', observation({ observedAt: new Date(AT) })],
    ['observedAt as epoch milliseconds', observation({ observedAt: Date.parse(AT) })],
    ['observedAt unreadable', observation({ observedAt: '2026-13-45T99:00:00Z' })],
    ['harness as a one-element list', observation({ harness: ['codex'] })],
    ['an inherited harness name', observation({ harness: 'toString' })],
    ['a harness outside the vocabulary', observation({ harness: 'gemini-cli' })],
    ['the observation with a symbol key', { ...deepCopy(executorObservation), [Symbol('extra')]: 1 }],
    ['a class instance', Object.assign(Object.create({ inherited: 1 }), deepCopy(executorObservation))],
    ['a list', [deepCopy(executorObservation)]],
    ...singleFaults('observation', executorObservation),
    ...singleFaults('legacy', legacyExecutorObservation),
    ...pairedFaults('observation', executorObservation, { limit: 120 }),
  ];
};

// --- Project groups --------------------------------------------------------------------------------------

const projectGroups: Json[] = [
  {
    id: 'group-a',
    name: 'Group A',
    sources: [
      { machineId: 'machine-a', project: 'alpha' },
      { gitRemote: 'github.com/acme/beta', machineId: 'machine-a' },
    ],
  },
  {
    id: 'group-b',
    name: 'Group B',
    sources: [
      { machineId: 'machine-b', sourcePath: '/work/gamma' },
      { machineId: 'machine-b', project: 'delta' },
    ],
  },
];

const projectGroupInputs = (): Input[] => {
  const groupA = projectGroups[0] as Json;
  const groupB = projectGroups[1] as Json;
  const withGroups = (...groups: unknown[]): unknown[] => groups.map((group) => deepCopy(group));
  const selectorCases: Input[] = (['gitRemote', 'machineId', 'project', 'sourcePath'] as const).flatMap((key) => [
    [`a selector of ${key} only`, [{ id: 'g', name: 'G', sources: [{ [key]: 'value' }] }]] as Input,
    [`a selector with an empty ${key}`, [{ id: 'g', name: 'G', sources: [{ [key]: '', project: 'p' }] }]] as Input,
    [`a selector with a blank ${key}`, [{ id: 'g', name: 'G', sources: [{ [key]: ' ' }] }]] as Input,
    [
      `a selector with ${key} undefined`,
      [{ id: 'g', name: 'G', sources: [{ [key]: undefined, project: 'p' }] }],
    ] as Input,
    [`a selector with ${key} null`, [{ id: 'g', name: 'G', sources: [{ [key]: null, project: 'p' }] }]] as Input,
  ]);
  return [
    ['two groups', withGroups(groupA, groupB)],
    ['no group', []],
    ...selectorCases,
    ['a selector with only an unknown key', [{ id: 'g', name: 'G', sources: [{ owner: 'x' }] }]],
    [
      'a selector with an unknown key beside a known one',
      [{ id: 'g', name: 'G', sources: [{ owner: 'x', project: 'p' }] }],
    ],
    ['an empty selector', [{ id: 'g', name: 'G', sources: [{}] }]],
    ['a selector as a list', [{ id: 'g', name: 'G', sources: [['project', 'p']] }]],
    ['a group with an unknown key', [{ ...deepCopy(groupA), color: 'red' }]],
    ['a group with an own __proto__ key', [JSON.parse(`{"__proto__":{},${JSON.stringify(groupA).slice(1)}`)]],
    ['a group with empty sources', [{ id: 'g', name: 'G', sources: [] }]],
    ['a group whose sources are one hole', [{ id: 'g', name: 'G', sources: new Array(1) }]],
    ['a group whose sources hold a hole', [{ ...deepCopy(groupA), sources: holed(groupA.sources as unknown[], 1) }]],
    [
      'two groups, the first with a holed source list',
      [{ ...deepCopy(groupA), sources: holed(groupA.sources as unknown[], 0) }, deepCopy(groupB)],
    ],
    ['a hole between two groups', holed(withGroups(groupA, groupB), 1)],
    ['a single hole', new Array(1)],
    ['an undefined group', [deepCopy(groupA), undefined]],
    ['a blank id and name', [{ ...deepCopy(groupA), id: ' ', name: ' ' }]],
    ['an empty id', [{ ...deepCopy(groupA), id: '' }]],
    ['duplicate ids', [deepCopy(groupA), { ...deepCopy(groupB), id: 'group-a' }]],
    ['ids differing by case', [deepCopy(groupA), { ...deepCopy(groupB), id: 'GROUP-A' }]],
    ['overlapping selectors', [deepCopy(groupA), { ...deepCopy(groupB), sources: [{ project: 'alpha' }] }]],
    [
      'overlapping projects by case',
      [deepCopy(groupA), { ...deepCopy(groupB), sources: [{ machineId: 'machine-a', project: 'ALPHA' }] }],
    ],
    [
      'disjoint machines, same project',
      [deepCopy(groupA), { ...deepCopy(groupB), sources: [{ machineId: 'machine-z', project: 'alpha' }] }],
    ],
    ['duplicate ids and overlapping selectors', [deepCopy(groupA), { ...deepCopy(groupA), name: 'Copy' }]],
    ['a repeated selector inside one group', [{ ...deepCopy(groupA), sources: [{ project: 'p' }, { project: 'p' }] }]],
    ['a group as a class instance', [Object.assign(Object.create({ inherited: 1 }), deepCopy(groupA))]],
    ['not a list', deepCopy(groupA)],
    ['null', null],
    ['undefined', undefined],
    ['a string', 'groups'],
    ...singleFaults('groups', projectGroups),
  ];
};

export const quotaObservationCharacterizationCases = (): CharacterizationCase[] =>
  casesFor('parseProviderQuotaObservation', parseProviderQuotaObservation, named('observation', observationInputs()));

export const quotaHistoryCharacterizationCases = (): CharacterizationCase[] => [
  ...casesFor('parseProviderQuotaHistoryRequest', parseProviderQuotaHistoryRequest, historyRequestInputs()),
  ...casesFor('parseProviderQuotaHistoryResult', parseProviderQuotaHistoryResult, historyResultInputs()),
];

export const executorObservationCharacterizationCases = (): CharacterizationCase[] =>
  casesFor('parseExecutorObservation', parseExecutorObservation, executorInputs());

export const projectGroupCharacterizationCases = (): CharacterizationCase[] => [
  ...casesFor('parseProjectGroupConfigs', parseProjectGroupConfigs, projectGroupInputs()),
  ...casesFor('isProjectGroupConfigArray', isProjectGroupConfigArray, projectGroupInputs()),
];
