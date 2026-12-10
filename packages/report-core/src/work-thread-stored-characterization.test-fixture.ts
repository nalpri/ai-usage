/**
 * The cases of the stored Work thread characterization tables (plan 148 packet E2, Work threads): the thread
 * (with its wait), the link and the event, each probed at every place of valid base values, plus the cross-field
 * rules over every combination. The outcomes were recorded on the hand guards before their conversion to Effect
 * Schema; the converted guards must give every recorded outcome.
 */
import {
  integerRangeProbes,
  type JsonPath,
  listOf,
  type Probe,
  probeAt,
  probeCases,
  textBoundProbes,
  valueDigest,
} from './delegation-characterization.test-fixture';
import {
  WORK_THREAD_BOUNDS as T,
  WORK_THREAD_EVENT_KINDS,
  WORK_THREAD_FOLLOW_STATES,
  WORK_THREAD_INTENTS,
  WORK_THREAD_LINK_KINDS,
  WORK_THREAD_LINK_PROVENANCES,
  WORK_THREAD_ORIGINS,
  WORK_THREAD_WAIT_KINDS,
} from './work-thread';

type Case = readonly [name: string, input: unknown];

/** `null`, the thrown class and message, or `ok` and the digest of the exact output (key order included). */
export const storedOutcome =
  (parse: (input: unknown) => unknown) =>
  (input: unknown): string => {
    try {
      const output = parse(input);
      return output === null ? 'null' : `ok ${valueDigest(output)}`;
    } catch (error) {
      return error instanceof Error ? `throws ${error.name}: ${error.message}` : 'throws a non-error';
    }
  };

const THREAD_ID = '0b5f8e0e-3c1a-4c8e-9a51-6f1d2b3c4d5e';
const OTHER_ID = '7d2c9a10-5e4b-4f3a-8b21-0c9d8e7f6a5b';
const CREATED_AT = '2026-10-24T09:00:00.000Z';
const UPDATED_AT = '2026-10-24T10:00:00.000Z';
const PULL_REQUEST_KEY = 'github.com/fixture/repo#42';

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
  ['own __proto__ key', (current) => JSON.parse(`{"__proto__":{},${JSON.stringify(current).slice(1)}`) as unknown],
  ['wrapped in an array', (current) => [current]],
  ['as an array with its keys', (current) => Object.assign([], current)],
  ['frozen', (current) => Object.freeze({ ...(current as object) })],
];

const instantProbes: readonly Probe[] = [
  ['canonical instant', () => '2026-10-21T12:00:00.000Z'],
  ['instant without milliseconds', () => '2026-10-21T12:00:00Z'],
  ['instant with an offset', () => '2026-10-21T14:00:00.000+02:00'],
  ['instant with microseconds', () => '2026-10-21T12:00:00.000123Z'],
  ['lower-case instant', () => '2026-10-21t12:00:00.000z'],
  ['date only', () => '2026-10-21'],
  ['epoch milliseconds', () => 1_761_048_000_000],
  ['impossible date', () => '2026-02-30T00:00:00.000Z'],
  ['a Date', () => new Date('2026-10-21T12:00:00.000Z')],
];

const idProbes: readonly Probe[] = [
  ['uuid', () => OTHER_ID],
  ['uppercase uuid', () => OTHER_ID.toUpperCase()],
  ['uuid without dashes', () => OTHER_ID.replaceAll('-', '')],
  ['uuid in braces', () => `{${OTHER_ID}}`],
  ['uuid one short', () => OTHER_ID.slice(1)],
  ['padded uuid', () => ` ${OTHER_ID} `],
];

const literalProbes = (values: readonly string[]): readonly Probe[] => [
  ...values.map((value): Probe => [`literal ${value}`, () => value]),
  ['unknown literal', () => 'maybe'],
  ['upper-case literal', () => (values[0] ?? '').toUpperCase()],
  ['padded literal', () => ` ${values[0] ?? ''} `],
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
  [`${maximum} entries with a hole`, () => sparse(maximum, { 0: 'entry' })],
  [`${maximum + 1} slots, all holes`, () => new Array(maximum + 1)],
  ['the same entry twice', () => ['entry', 'entry']],
];

const keyProbes: readonly Probe[] = [
  ['pull request key', () => PULL_REQUEST_KEY],
  ['jira key', () => 'jira:default/ABC-12'],
  ['session key', () => 'session:machine-one/codex/session-one'],
  ['branch key', () => 'branch:github.com/fixture/repo@topic/one'],
  ['upper-case host pull request key', () => 'GitHub.com/fixture/repo#42'],
  ['pull request number 0', () => 'github.com/fixture/repo#0'],
  ['unsafe pull request number', () => 'github.com/fixture/repo#9007199254740993'],
  ['lower-case jira key', () => 'jira:default/abc-12'],
  ['session id with a space', () => 'session:machine-one/codex/ session'],
  ['branch without a ref', () => 'branch:github.com/fixture/repo@'],
];

const rootCases = (label: string): Case[] => [
  [`${label}: null`, null],
  [`${label}: undefined`, undefined],
  [`${label}: text`, 'text'],
  [`${label}: a number`, 1],
  [`${label}: an empty array`, []],
  [`${label}: an empty object`, {}],
  [`${label}: a Date`, new Date(CREATED_AT)],
];

const named = (prefix: string, cases: readonly Case[]): Case[] =>
  cases.map(([name, input]) => [`${prefix} ${name}`, input] as const);

// ---------------------------------------------------------------------------------------------
// Thread and wait
// ---------------------------------------------------------------------------------------------

const WAIT = { kind: 'pull-request-review', linkKey: PULL_REQUEST_KEY, since: '2026-10-24T09:30:00.000Z' };

export const WAITING_THREAD = {
  createdAt: CREATED_AT,
  doneAt: null,
  doneReason: null,
  followRevision: 3,
  followState: 'waiting',
  intent: 'change',
  machineId: 'machine-one',
  note: 'a note',
  objective: 'an objective',
  origin: 'pull-request',
  originKey: PULL_REQUEST_KEY,
  projectLabel: 'fixture/repo',
  threadId: THREAD_ID,
  title: 'A task',
  updatedAt: UPDATED_AT,
  waitingFor: 'a review',
  waitingOn: WAIT,
};

const DONE_THREAD = {
  ...WAITING_THREAD,
  doneAt: '2026-10-24T11:00:00.000Z',
  doneReason: 'merged',
  followState: 'done',
  waitingFor: null,
  waitingOn: null,
};

const USER_THREAD = {
  ...WAITING_THREAD,
  followState: 'following',
  intent: null,
  note: null,
  objective: null,
  origin: 'user',
  originKey: null,
  projectLabel: null,
  waitingFor: null,
  waitingOn: null,
};

const waitPlaces: (readonly [JsonPath, (readonly Probe[])?])[] = [
  [['waitingOn'], objectProbes],
  [['waitingOn', 'kind'], literalProbes(WORK_THREAD_WAIT_KINDS)],
  [
    ['waitingOn', 'linkKey'],
    [...textBoundProbes(T.maxKey), ...keyProbes],
  ],
  [['waitingOn', 'since'], instantProbes],
];

const threadPlaces: (readonly [JsonPath, (readonly Probe[])?])[] = [
  [[], objectProbes],
  [['createdAt'], instantProbes],
  [['doneAt'], instantProbes],
  [['doneReason'], textBoundProbes(T.maxReason)],
  [['followRevision'], integerRangeProbes(1, Number.MAX_SAFE_INTEGER)],
  [['followState'], literalProbes(WORK_THREAD_FOLLOW_STATES)],
  [['intent'], literalProbes(WORK_THREAD_INTENTS)],
  [['machineId'], textBoundProbes(T.maxKey)],
  [['note'], textBoundProbes(T.maxNote)],
  [['objective'], textBoundProbes(T.maxObjective)],
  [['origin'], literalProbes(WORK_THREAD_ORIGINS)],
  [['originKey'], [...textBoundProbes(T.maxKey), ...keyProbes]],
  [['projectLabel'], textBoundProbes(T.maxTitle)],
  [['threadId'], idProbes],
  [['title'], textBoundProbes(T.maxTitle)],
  [['updatedAt'], instantProbes],
  [['waitingFor'], textBoundProbes(T.maxWaitingFor)],
  ...waitPlaces,
];

const doneThreadPlaces: (readonly [JsonPath, (readonly Probe[])?])[] = [
  [['doneAt'], instantProbes],
  [['doneReason'], textBoundProbes(T.maxReason)],
  [['waitingFor'], textBoundProbes(T.maxWaitingFor)],
  [['waitingOn'], [['a wait', () => WAIT]]],
];

const userThreadPlaces: (readonly [JsonPath, (readonly Probe[])?])[] = [
  [['origin'], literalProbes(WORK_THREAD_ORIGINS)],
  [['originKey'], keyProbes],
  [['intent'], literalProbes(WORK_THREAD_INTENTS)],
];

const presence = (value: unknown): string => (value === null ? 'null' : 'set');

/** Every follow state with every presence of the done and waiting fields, and every origin with and without a key. */
const threadRuleCases = (): Case[] => {
  const combinations = WORK_THREAD_FOLLOW_STATES.flatMap((followState) =>
    [null, '2026-10-24T11:00:00.000Z'].flatMap((doneAt) =>
      [null, 'merged'].flatMap((doneReason) =>
        [null, 'a review'].flatMap((waitingFor) =>
          [null, WAIT].map((waitingOn) => ({ doneAt, doneReason, followState, waitingFor, waitingOn })),
        ),
      ),
    ),
  );
  const stateCases = combinations.map(
    (fields): Case => [
      `rule ${fields.followState}, doneAt ${presence(fields.doneAt)}, doneReason ${presence(fields.doneReason)}, waitingFor ${presence(fields.waitingFor)}, waitingOn ${presence(fields.waitingOn)}`,
      { ...WAITING_THREAD, ...fields },
    ],
  );
  const originCases = WORK_THREAD_ORIGINS.flatMap((origin) =>
    [null, PULL_REQUEST_KEY].map(
      (originKey): Case => [
        `rule origin ${origin}, originKey ${presence(originKey)}`,
        { ...WAITING_THREAD, origin, originKey },
      ],
    ),
  );
  return [...stateCases, ...originCases];
};

const allOptionalAbsent = (base: Readonly<Record<string, unknown>>, keys: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(Object.entries(base).filter(([key]) => !keys.includes(key)));

const THREAD_OPTIONAL_KEYS = [
  'doneAt',
  'doneReason',
  'intent',
  'note',
  'objective',
  'originKey',
  'projectLabel',
  'waitingFor',
  'waitingOn',
];

export const workThreadCases = (): Case[] => [
  ...rootCases('thread'),
  ['the waiting thread', WAITING_THREAD],
  ['the done thread', DONE_THREAD],
  ['the user thread', USER_THREAD],
  ['the user thread, every optional key absent', allOptionalAbsent(USER_THREAD, THREAD_OPTIONAL_KEYS)],
  [
    'the user thread, every optional key undefined',
    { ...USER_THREAD, ...Object.fromEntries(THREAD_OPTIONAL_KEYS.map((key) => [key, undefined])) },
  ],
  ...probeCases(WAITING_THREAD, threadPlaces),
  ...named('done thread', probeCases(DONE_THREAD, doneThreadPlaces)),
  ...named('user thread', probeCases(USER_THREAD, userThreadPlaces)),
  ...threadRuleCases(),
  [
    'waitingOn with an unknown key set to undefined',
    probeAt(WAITING_THREAD, ['waitingOn'], (current) => ({ ...(current as object), extra: undefined })),
  ],
];

// ---------------------------------------------------------------------------------------------
// Link
// ---------------------------------------------------------------------------------------------

export const PULL_REQUEST_LINK = {
  createdAt: CREATED_AT,
  detachedAt: null,
  key: PULL_REQUEST_KEY,
  kind: 'pull-request',
  linkId: OTHER_ID,
  provenance: 'declared',
  threadId: THREAD_ID,
};

const linkPlaces: (readonly [JsonPath, (readonly Probe[])?])[] = [
  [[], objectProbes],
  [['createdAt'], instantProbes],
  [['detachedAt'], instantProbes],
  [['key'], [...textBoundProbes(T.maxKey), ...keyProbes]],
  [['kind'], literalProbes(WORK_THREAD_LINK_KINDS)],
  [['linkId'], idProbes],
  [['provenance'], literalProbes(WORK_THREAD_LINK_PROVENANCES)],
  [['threadId'], idProbes],
];

/** A key of `kind` exactly `length` characters long, padding the free segment. */
const keyOfLength = (kind: string, length: number): string => {
  const prefixes: Readonly<Record<string, string>> = {
    branch: 'branch:github.com/fixture/repo@',
    'jira-issue': 'jira:',
    'pull-request': 'github.com/fixture/',
    session: 'session:machine-one/codex/',
  };
  const suffixes: Readonly<Record<string, string>> = {
    branch: '',
    'jira-issue': '/ABC-12',
    'pull-request': '#42',
    session: '',
  };
  const prefix = prefixes[kind] ?? '';
  const suffix = suffixes[kind] ?? '';
  return `${prefix}${'r'.repeat(length - prefix.length - suffix.length)}${suffix}`;
};

const linkRuleCases = (): Case[] => {
  const cases: Case[] = [];
  for (const kind of WORK_THREAD_LINK_KINDS) {
    for (const [keyName, change] of keyProbes) {
      cases.push([`rule kind ${kind} with ${keyName}`, { ...PULL_REQUEST_LINK, key: change(undefined), kind }]);
    }
    for (const length of [T.maxKey, T.maxKey + 1]) {
      cases.push([
        `rule kind ${kind} with a key of ${length} characters`,
        { ...PULL_REQUEST_LINK, key: keyOfLength(kind, length), kind },
      ]);
    }
  }
  return cases;
};

export const workThreadLinkCases = (): Case[] => [
  ...rootCases('link'),
  ['the pull request link', PULL_REQUEST_LINK],
  ['the link, detached', { ...PULL_REQUEST_LINK, detachedAt: UPDATED_AT }],
  ['the link, detachedAt absent', allOptionalAbsent(PULL_REQUEST_LINK, ['detachedAt'])],
  ['the link, detachedAt undefined', { ...PULL_REQUEST_LINK, detachedAt: undefined }],
  ...probeCases(PULL_REQUEST_LINK, linkPlaces),
  ...linkRuleCases(),
];

// ---------------------------------------------------------------------------------------------
// Event
// ---------------------------------------------------------------------------------------------

export const FOLLOW_STATE_EVENT = {
  acknowledgedRemainders: ['an open review'],
  at: UPDATED_AT,
  eventId: OTHER_ID,
  fromState: 'following',
  kind: 'follow-state',
  linkKey: PULL_REQUEST_KEY,
  reason: 'merged',
  threadId: THREAD_ID,
  toState: 'done',
};

const eventPlaces: (readonly [JsonPath, (readonly Probe[])?])[] = [
  [[], objectProbes],
  [['acknowledgedRemainders'], textListProbes(T.maxAcknowledgedRemainders, T.maxReason)],
  [['at'], instantProbes],
  [['eventId'], idProbes],
  [['fromState'], literalProbes(WORK_THREAD_FOLLOW_STATES)],
  [['kind'], literalProbes(WORK_THREAD_EVENT_KINDS)],
  [['linkKey'], [...textBoundProbes(T.maxKey), ...keyProbes]],
  [['reason'], textBoundProbes(T.maxNote)],
  [['threadId'], idProbes],
  [['toState'], literalProbes(WORK_THREAD_FOLLOW_STATES)],
];

const EVENT_OPTIONAL_KEYS = ['acknowledgedRemainders', 'fromState', 'linkKey', 'reason', 'toState'];

export const workThreadEventCases = (): Case[] => [
  ...rootCases('event'),
  ['the follow-state event', FOLLOW_STATE_EVENT],
  ['the event, every optional key absent', allOptionalAbsent(FOLLOW_STATE_EVENT, EVENT_OPTIONAL_KEYS)],
  [
    'the event, every optional key null',
    { ...FOLLOW_STATE_EVENT, ...Object.fromEntries(EVENT_OPTIONAL_KEYS.map((key) => [key, null])) },
  ],
  [
    'the event, every optional key undefined',
    { ...FOLLOW_STATE_EVENT, ...Object.fromEntries(EVENT_OPTIONAL_KEYS.map((key) => [key, undefined])) },
  ],
  ...WORK_THREAD_EVENT_KINDS.map(
    (kind): Case => [`each kind: ${kind}`, { ...allOptionalAbsent(FOLLOW_STATE_EVENT, EVENT_OPTIONAL_KEYS), kind }],
  ),
  ...probeCases(FOLLOW_STATE_EVENT, eventPlaces),
];
