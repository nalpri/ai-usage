/**
 * The cases of the Work wire characterization tables (plan 148 packet C4): the routing qualification and the
 * Work thread command, each probed at every place of valid base values. The outcomes were recorded on the hand
 * parsers before their conversion to Effect Schema; the converted parsers must give every recorded outcome.
 */
import {
  ABSENT,
  COMMON_PROBES,
  type Fault,
  faultPairCases,
  integerRangeProbes,
  type JsonPath,
  listOf,
  type Probe,
  probeAt,
  probeCases,
  textBoundProbes,
  valueDigest,
} from './delegation-characterization.test-fixture';
import { ROUTING_QUALIFICATION_BOUNDS as Q, serializedQualificationBytes } from './work-routing-vocabulary';
import { WORK_THREAD_BOUNDS as T } from './work-thread';

type Case = readonly [name: string, input: unknown];

/** A copy with every object's keys sorted, holes and `undefined` kept: decision 8 lets key order differ. */
const sortedKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    const copy: unknown[] = new Array(value.length);
    for (let index = 0; index < value.length; index += 1) {
      if (index in value) {
        copy[index] = sortedKeys(value[index]);
      }
    }
    return copy;
  }
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, sortedKeys(record[key])]),
    );
  }
  return value;
};

/** `null`, `throws`, or `ok` and the digest of the exact output (key order aside). */
export const nullableOutcome =
  (parse: (input: unknown) => unknown) =>
  (input: unknown): string => {
    try {
      const output = parse(input);
      return output === null ? 'null' : `ok ${valueDigest(sortedKeys(output))}`;
    } catch {
      return 'throws';
    }
  };

/** An array of `length` slots where only `entries` are assigned: the others stay holes. */
const sparse = (length: number, entries: Readonly<Record<number, unknown>>): unknown[] => {
  const array: unknown[] = new Array(length);
  for (const [index, entry] of Object.entries(entries)) {
    array[Number(index)] = entry;
  }
  return array;
};

const objectProbes: readonly Probe[] = [
  ['unknown key', (current) => ({ ...(current as object), extra: 1 })],
  ['unknown key set to undefined', (current) => ({ ...(current as object), extra: undefined })],
  ['wrapped in an array', (current) => [current]],
  ['as an array with its keys', (current) => Object.assign([], current)],
];

const instantProbes: readonly Probe[] = [
  ['canonical instant', () => '2026-10-21T12:00:00.000Z'],
  ['instant without milliseconds', () => '2026-10-21T12:00:00Z'],
  ['instant with an offset', () => '2026-10-21T14:00:00.000+02:00'],
  ['date only', () => '2026-10-21'],
  ['epoch milliseconds', () => 1_761_048_000_000],
  ['impossible date', () => '2026-02-30T00:00:00.000Z'],
];

const textListProbes = (maximum: number, entryMaximum: number): readonly Probe[] => [
  [`${maximum} entries`, () => listOf(maximum, 'entry')],
  [`${maximum + 1} entries`, () => listOf(maximum + 1, 'entry')],
  ['an entry at the text bound', () => ['x'.repeat(entryMaximum)]],
  ['an entry past the text bound', () => ['x'.repeat(entryMaximum + 1)]],
  ['an empty entry', () => ['']],
  ['a blank entry', () => [' ']],
  ['a padded entry', () => ['  entry  ']],
  ['a number entry', () => [1]],
  ['a null entry', () => [null]],
  ['an undefined entry', () => ['entry', undefined]],
  ['a hole first', () => sparse(2, { 1: 'entry' })],
  ['only holes', () => new Array(2)],
];

const idProbes = (maximum: number): readonly Probe[] => [
  [`id of ${maximum} characters`, () => 'i'.repeat(maximum)],
  [`id of ${maximum + 1} characters`, () => 'i'.repeat(maximum + 1)],
  ['padded id', () => '  id  '],
];

// ---------------------------------------------------------------------------------------------
// Routing qualification
// ---------------------------------------------------------------------------------------------

const FINGERPRINT = '0123456789abcdef';
const QUALIFIED_AT = '2026-10-21T12:00:00.000Z';

const identity = {
  declared: FINGERPRINT,
  observed: FINGERPRINT,
  observedAt: '2026-10-21T11:59:30.000Z',
  state: 'confirmed',
};
const candidate = {
  accountScope: 'claude-code:work',
  actions: ['Declare the account fingerprint.'],
  candidateId: 'declared:claude-code:opus',
  eligible: true,
  exclusionReasons: [],
  harness: 'claude-code',
  identity,
  missingData: ['Quota window Weekly'],
  model: 'Opus',
};
const unpinned = {
  accountScope: null,
  actions: [],
  candidateId: 'observed:codex',
  eligible: false,
  exclusionReasons: ['Quota window is exhausted.'],
  harness: 'codex',
  identity: null,
  missingData: [],
  model: null,
};
export const QUALIFICATION = {
  candidates: [candidate, unpinned],
  chosenCandidateId: 'declared:claude-code:opus',
  executors: { outcome: 'success', refreshed: true },
  omittedCandidates: 0,
  qualifiedAt: QUALIFIED_AT,
  reasons: ['Opus is eligible.'],
  recommendation: { candidateId: 'declared:claude-code:opus', kind: 'real', missing: null },
};

const fingerprintProbes: readonly Probe[] = [
  ['fingerprint', () => FINGERPRINT],
  ['uppercase fingerprint', () => FINGERPRINT.toUpperCase()],
  ['fingerprint one short', () => FINGERPRINT.slice(1)],
  ['fingerprint one long', () => `${FINGERPRINT}0`],
  ['an email', () => 'operator@example.test'],
];
const literalProbes = (values: readonly string[]): readonly Probe[] => [
  ...values.map((value): Probe => [`literal ${value}`, () => value]),
  ['unknown literal', () => 'maybe'],
  ['uppercase literal', () => (values[0] ?? '').toUpperCase()],
];

/** A qualification whose serialized UTF-8 size is exactly `bytes` (padding the first reason). */
export const qualificationOfBytes = (bytes: number, unit = 'x'): unknown => {
  const candidates = listOf(Q.maxCandidates, (index: number) => ({
    ...unpinned,
    actions: [] as string[],
    candidateId: `candidate-${index}`,
    exclusionReasons: [] as string[],
    missingData: [] as string[],
  })) as { actions: string[]; exclusionReasons: string[]; missingData: string[] }[];
  const value = { ...QUALIFICATION, candidates, reasons: [] as string[] };
  const slots = [
    value.reasons,
    ...candidates.flatMap((entry) => [entry.actions, entry.exclusionReasons, entry.missingData]),
  ];
  const unitBytes = new TextEncoder().encode(unit).byteLength;
  for (const slot of slots) {
    while (slot.length < Q.maxEntries) {
      // Two quotes, and a comma after the first entry.
      const remaining = bytes - serializedQualificationBytes(value) - (slot.length === 0 ? 2 : 3);
      if (remaining < 1) {
        break;
      }
      const units = Math.min(Q.maxText, Math.floor(remaining / unitBytes));
      const padding = units === Q.maxText ? 0 : remaining - units * unitBytes;
      slot.push(`${unit.repeat(units)}${'y'.repeat(padding)}`);
    }
  }
  if (serializedQualificationBytes(value) !== bytes) {
    throw new Error(`could not build a qualification of ${bytes} bytes`);
  }
  return value;
};

const candidatePlaces = (index: number): (readonly [JsonPath, (readonly Probe[])?])[] => [
  [['candidates', index], objectProbes],
  [['candidates', index, 'accountScope'], idProbes(Q.maxId)],
  [['candidates', index, 'actions'], textListProbes(Q.maxEntries, Q.maxText)],
  [['candidates', index, 'candidateId'], idProbes(Q.maxId)],
  [['candidates', index, 'eligible'], [['false', () => false]]],
  [['candidates', index, 'exclusionReasons'], textListProbes(Q.maxEntries, Q.maxText)],
  [['candidates', index, 'harness'], literalProbes(['claude-code', 'codex'])],
  [
    ['candidates', index, 'identity'],
    [...objectProbes, ['identity of the other candidate', () => identity]],
  ],
  [['candidates', index, 'missingData'], textListProbes(Q.maxEntries, Q.maxText)],
  [['candidates', index, 'model'], textBoundProbes(Q.maxText)],
];

const qualificationPlaces: readonly (readonly [JsonPath, (readonly Probe[])?])[] = [
  [[], objectProbes],
  [
    ['candidates'],
    [
      [`${Q.maxCandidates} candidates`, () => listOf(Q.maxCandidates, unpinned)],
      [`${Q.maxCandidates + 1} candidates`, () => listOf(Q.maxCandidates + 1, unpinned)],
      ['a hole first', () => sparse(2, { 1: unpinned })],
      ['an undefined candidate', () => [unpinned, undefined]],
    ],
  ],
  [['chosenCandidateId'], idProbes(Q.maxId)],
  [['executors'], objectProbes],
  [
    ['executors', 'outcome'],
    literalProbes(['disabled', 'failed', 'not-detected', 'not-run', 'skipped', 'success', 'timed-out', 'warning']),
  ],
  [['executors', 'refreshed'], [['false', () => false]]],
  [['omittedCandidates'], integerRangeProbes(0, 20)],
  [['qualifiedAt'], instantProbes],
  [['reasons'], textListProbes(Q.maxEntries, Q.maxText)],
  [['recommendation'], objectProbes],
  [['recommendation', 'candidateId'], idProbes(Q.maxId)],
  [['recommendation', 'kind'], literalProbes(['conditional', 'none', 'real'])],
  [['recommendation', 'missing'], textBoundProbes(Q.maxText)],
  ...candidatePlaces(0),
  ...candidatePlaces(1),
  [['candidates', 0, 'identity', 'declared'], fingerprintProbes],
  [['candidates', 0, 'identity', 'observed'], fingerprintProbes],
  [['candidates', 0, 'identity', 'observedAt'], instantProbes],
  [
    ['candidates', 0, 'identity', 'state'],
    literalProbes(['confirmed', 'contradicted', 'not-observable', 'unobserved', 'unpinned']),
  ],
];

const qualificationFaults: readonly Fault[] = [
  ['qualifiedAt not canonical', ['qualifiedAt'], () => '2026-10-21T12:00:00Z'],
  ['reasons too long', ['reasons'], () => listOf(Q.maxEntries + 1, 'r')],
  ['executors outcome unknown', ['executors', 'outcome'], () => 'maybe'],
  ['candidate 0 harness unknown', ['candidates', 0, 'harness'], () => 'cursor'],
  ['candidate 1 identity unknown key', ['candidates', 1, 'identity'], () => ({ ...identity, extra: 1 })],
  ['unknown root key', ['extra'], () => 1],
];

export const routingQualificationCases: readonly Case[] = [
  ['the base qualification', QUALIFICATION],
  ['a minimal qualification', { ...QUALIFICATION, candidates: [], chosenCandidateId: null, reasons: [] }],
  ['exactly at the byte bound', qualificationOfBytes(Q.maxBytes)],
  ['one byte past the byte bound', qualificationOfBytes(Q.maxBytes + 1)],
  ['at the byte bound with two-byte characters', qualificationOfBytes(Q.maxBytes, 'é')],
  ['one byte past the byte bound with two-byte characters', qualificationOfBytes(Q.maxBytes + 1, 'é')],
  ['not an object: text', 'qualification'],
  ['not an object: a bigint', 10n],
  ['an undefined input', undefined],
  ...probeCases(QUALIFICATION, qualificationPlaces),
  ...faultPairCases(QUALIFICATION, qualificationFaults),
];

// ---------------------------------------------------------------------------------------------
// Work thread command
// ---------------------------------------------------------------------------------------------

const COMMAND_ID = '10000000-0000-4000-8000-000000000001';
const THREAD_ID = '20000000-0000-4000-8000-000000000002';
const OTHER_ID = '30000000-0000-4000-8000-000000000003';
const LINK_ID = '40000000-0000-4000-8000-000000000004';

const LINK_KEYS = {
  branch: 'branch:github.com/acme/widgets@feature/x',
  'jira-issue': 'jira:default/SHOP-1',
  'pull-request': 'github.com/acme/widgets#12',
  session: 'session:machine-a/codex/session-1',
} as const;

const linkKeyProbes: readonly Probe[] = [
  ['pull request key', () => LINK_KEYS['pull-request']],
  ['pull request key with an uppercase host', () => 'GitHub.com/acme/widgets#12'],
  ['pull request key number 0', () => 'github.com/acme/widgets#0'],
  ['pull request key past MAX_SAFE_INTEGER', () => 'github.com/acme/widgets#9007199254740993'],
  ['jira key', () => LINK_KEYS['jira-issue']],
  ['jira key lowercase', () => 'jira:default/shop-1'],
  ['jira key with a blank site', () => 'jira: /SHOP-1'],
  ['session key', () => LINK_KEYS.session],
  ['session key with a space in the id', () => 'session:machine-a/codex/session 1'],
  ['branch key', () => LINK_KEYS.branch],
  ['branch key without a ref', () => 'branch:github.com/acme/widgets@'],
  ['bare jira issue key', () => 'SHOP-1'],
  ['key of 640 characters', () => `session:m/h/${'s'.repeat(640 - 12)}`],
  ['key of 641 characters', () => `session:m/h/${'s'.repeat(641 - 12)}`],
  ['padded key', () => ` ${LINK_KEYS.session}`],
];

const idValueProbes: readonly Probe[] = [
  ['uuid', () => OTHER_ID],
  ['uppercase uuid', () => OTHER_ID.toUpperCase()],
  ['uuid without dashes', () => OTHER_ID.replaceAll('-', '')],
];

const revisionProbes = integerRangeProbes(1, 2 ** 31);

const WAIT = { kind: 'pull-request-review', linkKey: LINK_KEYS['pull-request'], since: '2026-10-24T10:00:00.000Z' };

const COMMANDS = {
  combine: {
    commandId: COMMAND_ID,
    op: 'combine',
    participants: [
      { expectedRevision: 2, threadId: THREAD_ID },
      { expectedRevision: 1, threadId: OTHER_ID },
    ],
    threadId: THREAD_ID,
    ticketKey: LINK_KEYS['jira-issue'],
  },
  create: {
    commandId: COMMAND_ID,
    intent: 'change',
    links: [
      { key: LINK_KEYS['pull-request'], kind: 'pull-request' },
      { key: LINK_KEYS.session, kind: 'session' },
    ],
    objective: 'Ship the parser.',
    op: 'create',
    projectLabel: 'widgets',
    title: 'Synthetic change',
  },
  'detach-link': { commandId: COMMAND_ID, linkId: LINK_ID, op: 'detach-link', threadId: THREAD_ID },
  'detach-session': { commandId: COMMAND_ID, key: LINK_KEYS.session, op: 'detach-session', threadId: THREAD_ID },
  'dismiss-intake': { commandId: COMMAND_ID, dismissed: true, key: LINK_KEYS['jira-issue'], op: 'dismiss-intake' },
  link: { commandId: COMMAND_ID, key: LINK_KEYS.branch, kind: 'branch', op: 'link', threadId: THREAD_ID },
  rename: { commandId: COMMAND_ID, op: 'rename', threadId: THREAD_ID, title: 'Renamed' },
  separate: { commandId: COMMAND_ID, expectedRevision: 3, op: 'separate', threadId: THREAD_ID },
  'set-follow-state': {
    acknowledgedRemainders: ['An unread checkout'],
    commandId: COMMAND_ID,
    expectedRevision: 1,
    op: 'set-follow-state',
    reason: 'Waiting for review',
    threadId: THREAD_ID,
    to: 'waiting',
    waitingFor: 'review',
    waitingOn: WAIT,
  },
  'set-note': { commandId: COMMAND_ID, note: 'Remember the edge case.', op: 'set-note', threadId: THREAD_ID },
} as const;

const OPS = Object.keys(COMMANDS) as (keyof typeof COMMANDS)[];

const minimalCreate = { commandId: COMMAND_ID, op: 'create', title: 'Synthetic analysis' };
const minimalFollow = {
  commandId: COMMAND_ID,
  expectedRevision: 1,
  op: 'set-follow-state',
  threadId: THREAD_ID,
  to: 'done',
};

const commonCommandPlaces = (op: keyof typeof COMMANDS): (readonly [JsonPath, (readonly Probe[])?])[] => [
  [[], objectProbes],
  [['commandId'], idValueProbes],
  [['op'], OPS.map((other): Probe => [`op ${other}`, () => other])],
  ...Object.keys(COMMANDS[op])
    .filter(
      (key) =>
        key !== 'commandId' &&
        key !== 'op' &&
        !specificPlaces[op].some(([path]) => path.length === 1 && path[0] === key),
    )
    .map((key): readonly [JsonPath, (readonly Probe[])?] => [[key]]),
];

const textPlace = (path: JsonPath, maximum: number): readonly [JsonPath, readonly Probe[]] => [
  path,
  textBoundProbes(maximum),
];

const specificPlaces: Record<keyof typeof COMMANDS, readonly (readonly [JsonPath, (readonly Probe[])?])[]> = {
  combine: [
    [['threadId'], idValueProbes],
    [['ticketKey'], linkKeyProbes],
    [
      ['participants'],
      [
        ['one participant', () => [{ expectedRevision: 2, threadId: THREAD_ID }]],
        [
          `${T.maxCombinedThreads} participants`,
          () =>
            listOf(T.maxCombinedThreads, (index: number) => ({
              expectedRevision: 1,
              threadId: index === 0 ? THREAD_ID : `5000000${index}-0000-4000-8000-000000000005`,
            })),
        ],
        [
          `${T.maxCombinedThreads + 1} participants`,
          () =>
            listOf(T.maxCombinedThreads + 1, (index: number) => ({
              expectedRevision: 1,
              threadId: index === 0 ? THREAD_ID : `5000000${index}-0000-4000-8000-000000000005`,
            })),
        ],
        [
          'a duplicated participant',
          () => [
            { expectedRevision: 2, threadId: THREAD_ID },
            { expectedRevision: 2, threadId: THREAD_ID },
          ],
        ],
        [
          'participants without the kept task',
          () => [
            { expectedRevision: 1, threadId: OTHER_ID },
            { expectedRevision: 1, threadId: LINK_ID },
          ],
        ],
        ['a hole and the kept task', () => sparse(2, { 1: { expectedRevision: 2, threadId: THREAD_ID } })],
        ['two holes and the kept task', () => sparse(3, { 2: { expectedRevision: 2, threadId: THREAD_ID } })],
        [
          'a hole and two participants',
          () =>
            sparse(3, {
              1: { expectedRevision: 2, threadId: THREAD_ID },
              2: { expectedRevision: 1, threadId: OTHER_ID },
            }),
        ],
        ['an undefined participant', () => [{ expectedRevision: 2, threadId: THREAD_ID }, undefined]],
      ],
    ],
    [['participants', 0], objectProbes],
    [['participants', 0, 'expectedRevision'], revisionProbes],
    [['participants', 0, 'threadId'], idValueProbes],
    [['participants', 1, 'threadId'], idValueProbes],
  ],
  create: [
    textPlace(['title'], T.maxTitle),
    textPlace(['objective'], T.maxObjective),
    textPlace(['projectLabel'], T.maxTitle),
    [['intent'], literalProbes(['analysis', 'change', 'review'])],
    [
      ['links'],
      [
        [
          `${T.maxLinksPerThread} links`,
          () => listOf(T.maxLinksPerThread, { key: LINK_KEYS.session, kind: 'session' }),
        ],
        [
          `${T.maxLinksPerThread + 1} links`,
          () => listOf(T.maxLinksPerThread + 1, { key: LINK_KEYS.session, kind: 'session' }),
        ],
        ['a hole first', () => sparse(2, { 1: { key: LINK_KEYS.session, kind: 'session' } })],
        ['only holes', () => new Array(2)],
        ['an undefined link', () => [{ key: LINK_KEYS.session, kind: 'session' }, undefined]],
        ['a duplicated link', () => listOf(2, { key: LINK_KEYS.session, kind: 'session' })],
      ],
    ],
    [['links', 0], objectProbes],
    [['links', 0, 'key'], linkKeyProbes],
    [['links', 0, 'kind'], literalProbes(['pull-request', 'jira-issue', 'session', 'branch'])],
  ],
  'detach-link': [
    [['linkId'], idValueProbes],
    [['threadId'], idValueProbes],
  ],
  'detach-session': [
    [['key'], linkKeyProbes],
    [['threadId'], idValueProbes],
  ],
  'dismiss-intake': [
    [['key'], linkKeyProbes],
    [['dismissed'], [['false', () => false]]],
  ],
  link: [
    [['key'], linkKeyProbes],
    [['kind'], literalProbes(['pull-request', 'jira-issue', 'session', 'branch'])],
    [['threadId'], idValueProbes],
  ],
  rename: [textPlace(['title'], T.maxTitle), [['threadId'], idValueProbes]],
  separate: [
    [['expectedRevision'], revisionProbes],
    [['threadId'], idValueProbes],
  ],
  'set-follow-state': [
    [['to'], literalProbes(['following', 'waiting', 'done'])],
    [['expectedRevision'], revisionProbes],
    [['threadId'], idValueProbes],
    textPlace(['reason'], T.maxReason),
    textPlace(['waitingFor'], T.maxWaitingFor),
    [['acknowledgedRemainders'], textListProbes(T.maxAcknowledgedRemainders, T.maxReason)],
    [['waitingOn'], objectProbes],
    [['waitingOn', 'kind'], literalProbes(['pull-request-review', 'jira-update'])],
    [
      ['waitingOn', 'linkKey'],
      [...linkKeyProbes, ...textBoundProbes(T.maxKey)],
    ],
    [['waitingOn', 'since'], instantProbes],
  ],
  'set-note': [textPlace(['note'], T.maxNote), [['threadId'], idValueProbes]],
};

const opCases = (op: keyof typeof COMMANDS): Case[] =>
  probeCases(COMMANDS[op], [...commonCommandPlaces(op), ...specificPlaces[op]]).map(
    ([name, input]) => [`${op}: ${name}`, input] as const,
  );

/** The follow-state and waiting consistency rule, over every target state. */
const followConsistencyCases: Case[] = ['following', 'waiting', 'done'].flatMap((to) => [
  [`follow ${to} with neither waitingFor nor waitingOn`, { ...minimalFollow, to }],
  [`follow ${to} with waitingFor only`, { ...minimalFollow, to, waitingFor: 'review' }],
  [`follow ${to} with waitingOn only`, { ...minimalFollow, to, waitingOn: WAIT }],
  [`follow ${to} with both`, { ...minimalFollow, to, waitingFor: 'review', waitingOn: WAIT }],
  [`follow ${to} with both null`, { ...minimalFollow, to, waitingFor: null, waitingOn: null }],
  [`follow ${to} with both undefined`, { ...minimalFollow, to, waitingFor: undefined, waitingOn: undefined }],
  [`follow ${to} with a blank waitingFor`, { ...minimalFollow, to, waitingFor: ' ' }],
  [
    `follow ${to} waiting on a non-canonical since`,
    { ...minimalFollow, to, waitingOn: { ...WAIT, since: '2026-10-24T12:00:00+02:00' } },
  ],
]) as Case[];

/** Each link kind with the valid key of every kind: only a matching key is accepted. */
const linkKindCases: Case[] = (Object.keys(LINK_KEYS) as (keyof typeof LINK_KEYS)[]).flatMap((kind) =>
  (Object.keys(LINK_KEYS) as (keyof typeof LINK_KEYS)[]).flatMap((keyKind): Case[] => [
    [`link kind ${kind} with a ${keyKind} key`, { ...COMMANDS.link, key: LINK_KEYS[keyKind], kind }],
    [
      `create link kind ${kind} with a ${keyKind} key`,
      { ...minimalCreate, links: [{ key: LINK_KEYS[keyKind], kind }] },
    ],
  ]),
);

/** Each optional key of each op left out, set to `undefined` and to `null`. */
const optionalKeyCases: Case[] = [
  ...['intent', 'links', 'objective', 'projectLabel'].map((key) => [COMMANDS.create, key] as const),
  ...['acknowledgedRemainders', 'reason', 'waitingFor', 'waitingOn'].map(
    (key) => [COMMANDS['set-follow-state'], key] as const,
  ),
  [COMMANDS['set-note'], 'note'] as const,
].flatMap(([base, key]): Case[] => [
  [`${base.op} without ${key}`, probeAt(base, [key], () => ABSENT)],
  [`${base.op} with ${key} undefined`, probeAt(base, [key], () => undefined)],
  [`${base.op} with ${key} null`, probeAt(base, [key], () => null)],
]);

const commandFaults: readonly Fault[] = [
  ['commandId not a uuid', ['commandId'], () => 'reused-label'],
  ['threadId not a uuid', ['threadId'], () => 'thread'],
  ['expectedRevision 0', ['expectedRevision'], () => 0],
  ['to unknown', ['to'], () => 'merged'],
  ['reason blank', ['reason'], () => ' '],
  ['unknown key', ['force'], () => true],
];

export const workThreadCommandCases: readonly Case[] = [
  ...OPS.map((op): Case => [`${op}: the base command`, COMMANDS[op]]),
  ['a minimal create', minimalCreate],
  ['a minimal follow-state', minimalFollow],
  ['not an object: text', 'command'],
  ['not an object: null', null],
  ['an undefined input', undefined],
  ['an empty object', {}],
  ['a command without op', { commandId: COMMAND_ID, title: 'T' }],
  ['an unknown op', { commandId: COMMAND_ID, op: 'delete', threadId: THREAD_ID }],
  ...OPS.flatMap(opCases),
  ...followConsistencyCases,
  ...linkKindCases,
  ...optionalKeyCases,
  ...faultPairCases(COMMANDS['set-follow-state'], commandFaults).map(
    ([name, input]) => [`set-follow-state pair: ${name}`, input] as const,
  ),
  ...COMMON_PROBES.map(([name, change]): Case => [`the whole command replaced: ${name}`, change(undefined)]),
];
