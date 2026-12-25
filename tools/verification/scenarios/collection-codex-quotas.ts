import { zstdCompressSync } from 'node:zlib';
import type { JsonValue } from '../digest';
import { type Observation, recordOf, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import type { Fixture } from '../sandbox/fixture';
import { ALL_SOURCES, asking as askingEngine, warningsIn } from './collections';
import { type Row, rowsOf } from './projections';
import { sharedCases } from './shared-cases';
import { codexTool, machineFiles } from './synthetic';
import { linesOf, rolloutFile, rolloutLine, rolloutPath } from './synthetic-codex';

type Files = Fixture['files'];

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** How far back a reading is worth something. */
const WINDOW_MS = 35 * DAY_MS;
/** What one collection reads, at the most. */
const BYTES_OF_A_POLL = 2 * 1024 * 1024;
const ROLLOUTS_OF_A_POLL = 20;

const FIRST_MS = Date.UTC(2026, 6, 15, 10, 0, 0, 250);
const GROWN_MS = FIRST_MS + 3 * MINUTE_MS;
const DAMAGED_MS = GROWN_MS + 3 * MINUTE_MS;
const LONG_MS = DAMAGED_MS + 3 * MINUTE_MS;
/** Somebody set the clock back, and Codex has answered since. */
const REST_MS = LONG_MS - MINUTE_MS;
const instant = (milliseconds: number): string => new Date(milliseconds).toISOString();

const SOURCE = 'codex.usage-limits';
const FEED = { arguments: ['quota', '--stored', '--json'], kind: 'cli' } as const;
const polling = (sequence: number) => askingEngine(sequence, { command: 'collect-fresh-quota' });

const SHORT_RESET = '2026-07-15T12:00:00.000Z';
const LONG_RESET = '2026-07-20T08:00:00.000Z';
const seconds = (at: string): number => Date.parse(at) / 1000;
const PRIMARY = { resets_at: seconds(SHORT_RESET), used_percent: 10, window_minutes: 300 };
const SECONDARY = { resets_at: seconds(LONG_RESET), used_percent: 30, window_minutes: 10_080 };
const LIMITS = { limit_id: 'codex', plan_type: 'synthetic', primary: PRIMARY, secondary: SECONDARY };

const limitsLine = (at: number | string, limits: JsonValue): string =>
  rolloutLine(at, 'event_msg', { info: null, rate_limits: limits, type: 'token_count' });

/** A reading that its share of the short window tells from the others. */
const reading = (at: string, used: number): string =>
  limitsLine(at, { ...LIMITS, primary: { ...PRIMARY, used_percent: used } });

const bytesFile = (place: string, bytes: Uint8Array, how: Omit<Files[string], 'content' | 'encoding'>): Files => ({
  [place]: { ...how, content: Buffer.from(bytes).toString('base64'), encoding: 'base64' },
});

const placeOf = (day: number, index: number): string =>
  rolloutPath(
    `2026-07-${String(day).padStart(2, '0')}T08:00:00.000Z`,
    `50000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  );

const BEFORE = 'as before';
const COLUMNS = [
  'blocked',
  'label',
  'limit_seconds',
  'remaining_percent',
  'reset_at',
  'scope',
  'semantic_group',
  'used_percent',
];
const without = (window: string): Row =>
  Object.fromEntries(COLUMNS.map((column) => [`${window}.${column}`, '<absent>']));

/** How a reading may differ from the one before it, and what is stored of the difference. */
const VARIANTS: readonly (readonly [name: string, limits: JsonValue, stored: Row | typeof BEFORE])[] = [
  ['the same again', LIMITS, BEFORE],
  ['another limit', { ...LIMITS, limit_id: 'codex_other' }, BEFORE],
  ['in another order', { secondary: SECONDARY, primary: PRIMARY, plan_type: 'synthetic', limit_id: 'codex' }, BEFORE],
  ['under the older names', { plan_type: 'synthetic', primary_window: PRIMARY, secondary_window: SECONDARY }, BEFORE],
  ['one level deeper', { plan_type: 'synthetic', rate_limit: { primary: PRIMARY, secondary: SECONDARY } }, BEFORE],
  ['another plan', { ...LIMITS, plan_type: 'synthetic-other' }, { plan: 'synthetic-other' }],
  ['a blank plan', { ...LIMITS, plan_type: '  ' }, { plan: null }],
  ['a plan with half a letter', { ...LIMITS, plan_type: 'synthetic\ud800' }, { plan: 'synthetic\ufffd' }],
  ['a share as text', { ...LIMITS, primary: { ...PRIMARY, used_percent: ' 10 ' } }, BEFORE],
  [
    'a share with a fraction',
    { ...LIMITS, primary: { ...PRIMARY, used_percent: 10.25 } },
    { 'primary.remaining_percent': 89.75, 'primary.used_percent': 10.25 },
  ],
  [
    'more than everything',
    { ...LIMITS, primary: { ...PRIMARY, used_percent: 130 } },
    { 'primary.blocked': 1, 'primary.remaining_percent': 0, 'primary.used_percent': 100, state: 'partial' },
  ],
  [
    'less than nothing',
    { ...LIMITS, primary: { ...PRIMARY, used_percent: -5 } },
    { 'primary.remaining_percent': 100, 'primary.used_percent': 0 },
  ],
  [
    'no share',
    { ...LIMITS, primary: { ...PRIMARY, used_percent: null } },
    { 'primary.remaining_percent': null, 'primary.used_percent': null },
  ],
  [
    'an empty share',
    { ...LIMITS, primary: { ...PRIMARY, used_percent: ' ' } },
    { 'primary.remaining_percent': null, 'primary.used_percent': null },
  ],
  ['a reset as text', { ...LIMITS, primary: { ...PRIMARY, resets_at: String(PRIMARY.resets_at) } }, BEFORE],
  [
    'a reset as an instant, under the older name',
    { ...LIMITS, primary: { ...PRIMARY, reset_at: '2026-07-15T14:00:00+01:00' } },
    { 'primary.reset_at': '2026-07-15T13:00:00.000Z' },
  ],
  [
    'a reset one second later',
    { ...LIMITS, primary: { ...PRIMARY, resets_at: PRIMARY.resets_at + 1 } },
    { 'primary.reset_at': '2026-07-15T12:00:01.000Z' },
  ],
  ['no reset', { ...LIMITS, primary: { ...PRIMARY, resets_at: null } }, { 'primary.reset_at': null }],
  [
    'a window of another length',
    { ...LIMITS, primary: { ...PRIMARY, window_minutes: 60 } },
    { 'primary.label': '1h', 'primary.limit_seconds': 3600, 'primary.semantic_group': null },
  ],
  [
    'a length in seconds',
    { ...LIMITS, primary: { ...PRIMARY, limit_window_seconds: 18_000, window_minutes: 60 } },
    BEFORE,
  ],
  [
    'no length',
    { ...LIMITS, primary: { resets_at: PRIMARY.resets_at, used_percent: 10 } },
    { 'primary.limit_seconds': null, 'primary.semantic_group': null },
  ],
  ['a name of its own', { ...LIMITS, primary: { ...PRIMARY, label: 'Short' } }, { 'primary.label': 'Short' }],
  ['one window only', { ...LIMITS, secondary: null }, without('secondary')],
  [
    'no window at all',
    { plan_type: 'synthetic' },
    { ...without('primary'), ...without('secondary'), state: 'partial' },
  ],
  [
    'all of it is reached',
    { ...LIMITS, limit_reached: true },
    { 'primary.blocked': 1, 'secondary.blocked': 1, state: 'partial' },
  ],
  [
    'a window that is not allowed',
    { ...LIMITS, secondary: { ...SECONDARY, allowed: false } },
    { 'secondary.blocked': 1, state: 'partial' },
  ],
  [
    'the windows of a model, the first of a name',
    {
      ...LIMITS,
      additional_rate_limits: [
        { limit_name: 'other\ud800', rate_limit: { primary_window: PRIMARY } },
        { limit_name: 'other\ufffd', rate_limit: { primary_window: { ...PRIMARY, used_percent: 11 } } },
        { rate_limit: { secondary_window: SECONDARY } },
      ],
    },
    {
      'additional-3:secondary.blocked': 0,
      'additional-3:secondary.label': 'Weekly',
      'additional-3:secondary.limit_seconds': 604_800,
      'additional-3:secondary.remaining_percent': 70,
      'additional-3:secondary.reset_at': LONG_RESET,
      'additional-3:secondary.scope': 'model',
      'additional-3:secondary.semantic_group': 'additional-3',
      'additional-3:secondary.used_percent': 30,
      'other\ufffd:primary.blocked': 0,
      'other\ufffd:primary.label': '5h',
      'other\ufffd:primary.limit_seconds': 18_000,
      'other\ufffd:primary.remaining_percent': 90,
      'other\ufffd:primary.reset_at': SHORT_RESET,
      'other\ufffd:primary.scope': 'model',
      'other\ufffd:primary.semantic_group': 'other\ufffd',
      'other\ufffd:primary.used_percent': 10,
    },
  ],
];

/** Every variant comes between two plain readings, so that it differs from its neighbours in nothing else. */
const VARIANTS_MS = Date.UTC(2026, 6, 15, 8, 0, 0);
const plainAt = (index: number): string => instant(VARIANTS_MS + index * 2000);
const variantAt = (index: number): string => instant(VARIANTS_MS + index * 2000 + 1000);
const VARIED = placeOf(1, 1);
const VARIED_LINES = [
  limitsLine(plainAt(0), LIMITS),
  ...VARIANTS.flatMap(([, limits], index) => [
    limitsLine(variantAt(index), limits),
    limitsLine(plainAt(index + 1), LIMITS),
  ]),
];

const AT = '2026-07-15T08:30:00.000Z';
const minute = (count: number): string => instant(Date.parse(AT) + count * MINUTE_MS);
const over = { resets_at: seconds(AT), used_percent: 20, window_minutes: 300 };

/** What somebody asked in a rollout. No output, log, cache or store may have it. */
const ASKED = 'fjord-2208';
const asking = (at: string, text: string): string =>
  rolloutLine(at, 'event_msg', { message: `${ASKED} ${text}`, type: 'user_message' });

/** Lines that tell of a limit and are no reading, each between two that are one. */
const SILENT_LINES: readonly string[] = [
  '',
  limitsLine(AT, LIMITS).slice(0, -1),
  asking(AT, 'rate_limits').slice(0, -1),
  '["rate_limits"]',
  JSON.stringify({ payload: { rate_limits: LIMITS }, type: 'event_msg' }),
  limitsLine('one of these days', LIMITS),
  rolloutLine(AT, 'event_msg', { rate_limits: null, type: 'token_count' }),
  rolloutLine(AT, 'event_msg', { rate_limits: [LIMITS], type: 'token_count' }),
  asking(AT, JSON.stringify({ rate_limits: LIMITS })),
  // Everything in it was over when it was written.
  limitsLine(AT, { ...LIMITS, primary: over, secondary: over }),
  limitsLine(AT, {
    additional_rate_limits: Array.from({ length: 257 }, (_, index) => ({ limit_name: `${index}`, primary: PRIMARY })),
  }),
];
const SILENT = placeOf(1, 2);
/** Four that are readings although they look otherwise, then one after each silent line. */
const SAID_OTHERWISE = [
  limitsLine(Date.parse(minute(1)), { ...LIMITS, primary: { ...PRIMARY, used_percent: 1 } }),
  rolloutLine(minute(2), 'response_item', {
    info: { rate_limits: { ...LIMITS, primary: { ...PRIMARY, used_percent: 2 } } },
  }),
  `${reading(minute(3), 3).replace('rate_limits', String.raw`rate\u005flimits`)}\r`,
  limitsLine(minute(4), { ...LIMITS, primary: { ...PRIMARY, used_percent: 4 }, secondary: over }),
];
const SILENT_ALL = [
  ...SAID_OTHERWISE,
  ...SILENT_LINES.flatMap((line, index) => [line, reading(minute(index + 5), index + 5)]),
];

/** Reset long ago as they are, readings of this age were not over when they were written. */
const agedReading = (at: string, used: number): string =>
  limitsLine(at, {
    plan_type: 'synthetic',
    primary: { ...PRIMARY, resets_at: seconds(at) + 3600, used_percent: used },
  });
const OLDEST = placeOf(2, 3);
const UNTOUCHED = placeOf(2, 4);
const JUST_TOUCHED = placeOf(2, 5);
const OLDEST_LINES = [agedReading(instant(FIRST_MS - WINDOW_MS - 1), 1), agedReading(instant(FIRST_MS - WINDOW_MS), 2)];
const AGED: Files = {
  ...rolloutFile(OLDEST, linesOf(OLDEST_LINES), AT),
  // What it holds is young enough, but nobody wrote to it for longer.
  ...rolloutFile(UNTOUCHED, linesOf([agedReading(minute(-60), 3)]), instant(FIRST_MS - WINDOW_MS - 1)),
  ...rolloutFile(JUST_TOUCHED, linesOf([agedReading(minute(-59), 4)]), instant(FIRST_MS - WINDOW_MS)),
};

/** Three rollouts that Codex still writes: one ends with a line, one within a line, one within a letter. */
const ENDED = placeOf(3, 6);
const WITHIN_A_LINE = placeOf(3, 7);
const WITHIN_A_LETTER = placeOf(3, 8);
const noted = (at: string, used: number): string => reading(at, used).replace('"info":null', '"info":"café"');
const GROWING = [reading(minute(-20), 21), noted(minute(-19), 22), noted(minute(-18), 23), reading(minute(-17), 24)];
const GROWING_BYTES = Buffer.from(linesOf(GROWING));
const bytesOf = (lines: readonly string[]): number => Buffer.byteLength(linesOf(lines));
const LETTER = GROWING_BYTES.indexOf('é', bytesOf(GROWING.slice(0, 2)));
const ENDS = [
  [ENDED, bytesOf(GROWING.slice(0, 2))],
  [WITHIN_A_LINE, bytesOf(GROWING.slice(0, 2)) + 100],
  [WITHIN_A_LETTER, LETTER + 1],
] as const;
const together = (files: readonly Files[]): Files => Object.assign({}, ...files);

/** Three that something wrote anew. */
const SHORTER = placeOf(4, 9);
const AS_LONG = placeOf(4, 10);
const LONGER = placeOf(4, 11);
const OLD_CONTENT = [reading(minute(-40), 31), reading(minute(-39), 32), reading(minute(-38), 33)];
const NEW_SHORT = [noted(minute(-37), 41), reading(minute(-36), 42)];
const NEW_LONG = [noted(minute(-35), 43), noted(minute(-34), 44), noted(minute(-33), 45), reading(minute(-32), 46)];

/** Compressed ones: known before, beside its plain form, never known, and one whose last line has no end. */
const PACKED = placeOf(5, 12);
const BESIDE = placeOf(5, 13);
const ARCHIVED = placeOf(5, 14);
const packedFile = (place: string, content: string, modifiedAt: string): Files =>
  bytesFile(`${place}.zst`, zstdCompressSync(Buffer.from(content)), { modifiedAt });
const ARCHIVED_LINES = [noted(minute(-45), 56), noted(minute(-44), 57)];
const PACKED_LINES = [noted(minute(-50), 51), noted(minute(-49), 52), noted(minute(-48), 53)];

/** Two of the same instant. */
const EQUAL = [placeOf(6, 15), placeOf(6, 16)] as const;
const EQUAL_AT = instant(FIRST_MS - MINUTE_MS);
/** Newer than what Codex says itself, which has no fraction of a second. */
const NEWER = placeOf(6, 17);

/** Enough others that one collection does not read them all. `UNTOUCHED` is not read and does not count. */
const READ_BEFORE_OTHERS = 15;
const OTHERS = Array.from({ length: ROLLOUTS_OF_A_POLL - READ_BEFORE_OTHERS + 2 }, (_, index) =>
  placeOf(7, 20 + index),
);

const DAMAGED = placeOf(8, 40);
const BEFORE_DAMAGED = placeOf(8, 39);
/** Longer than what a collection reads. */
const LONG = placeOf(9, 41);
const LONG_LINE = placeOf(9, 42);
const LAST = placeOf(9, 43);
const filled = (bytes: number): string => {
  const line = (padding: string) => rolloutLine(AT, 'event_msg', { message: `é${padding}`, type: 'agent_message' });
  return line('x'.repeat(bytes - Buffer.byteLength(line(''))));
};
const LONG_LINES = [
  reading(minute(41), 61),
  filled(BYTES_OF_A_POLL - 2000),
  reading(minute(42), 62),
  // With all of the bytes it would be read, but `BEFORE_DAMAGED` has some of them.
  filled(1200),
  reading(minute(43), 63),
];

const LONG_LINE_LINES = [filled(BYTES_OF_A_POLL + 1000), reading(minute(44), 65)];

const FIRST: Files = {
  ...rolloutFile(VARIED, linesOf(VARIED_LINES), AT),
  ...rolloutFile(SILENT, linesOf(SILENT_ALL), AT),
  ...AGED,
  ...together(ENDS.map(([place, end]) => bytesFile(place, GROWING_BYTES.subarray(0, end), { modifiedAt: AT }))),
  ...rolloutFile(SHORTER, linesOf(OLD_CONTENT), AT),
  ...rolloutFile(AS_LONG, linesOf(OLD_CONTENT), AT),
  ...rolloutFile(LONGER, linesOf(OLD_CONTENT), AT),
  ...rolloutFile(PACKED, linesOf(PACKED_LINES.slice(0, 2)), AT),
  ...rolloutFile(BESIDE, linesOf([reading(minute(-47), 54)]), AT),
  ...packedFile(BESIDE, linesOf([reading(minute(-46), 55)]), AT),
  ...packedFile(ARCHIVED, ARCHIVED_LINES.join('\n'), AT),
  ...rolloutFile(EQUAL[0], linesOf([reading(EQUAL_AT, 58)]), AT),
  ...rolloutFile(EQUAL[1], linesOf([reading(EQUAL_AT, 59)]), AT),
  ...together(OTHERS.map((place, index) => rolloutFile(place, linesOf([reading(minute(20 + index), 70 + index)]), AT))),
};

const GROWN_AT = instant(FIRST_MS + MINUTE_MS);
const GROWN: Files = {
  // Codex goes on in the same files.
  ...together(
    ENDS.map(([place, end]) => bytesFile(place, GROWING_BYTES.subarray(end), { appended: true, modifiedAt: GROWN_AT })),
  ),
  ...rolloutFile(SHORTER, linesOf(NEW_SHORT), GROWN_AT),
  ...rolloutFile(
    AS_LONG,
    linesOf(OLD_CONTENT.map((line) => line.replace('"used_percent":3', '"used_percent":4'))),
    GROWN_AT,
  ),
  ...rolloutFile(LONGER, linesOf(NEW_LONG), GROWN_AT),
  ...packedFile(PACKED, linesOf(PACKED_LINES), GROWN_AT),
  ...rolloutFile(NEWER, linesOf([reading(instant(GROWN_MS), 48)]), GROWN_AT),
};

/** One record of it ends as on another system, so where the next ones were in the plain rollout cannot be told. */
const DAMAGE: Files = {
  ...rolloutFile(BEFORE_DAMAGED, linesOf([reading(minute(40), 60)]), GROWN_AT),
  ...packedFile(DAMAGED, linesOf([asking(AT, 'rate_limits'), `${reading(minute(39), 64)}\r`]), GROWN_AT),
};
const LENGTHY: Files = {
  ...rolloutFile(LONG, linesOf(LONG_LINES), GROWN_AT),
  ...rolloutFile(LONG_LINE, linesOf(LONG_LINE_LINES), GROWN_AT),
  ...rolloutFile(LAST, linesOf([reading(minute(45), 66)]), GROWN_AT),
};

const ROLLOUT_KEY = 'codex-rollout';
const fromRollouts = (observation: Observation, action: string, table: string): Row[] =>
  rowsOf(observation, action, table).filter((row) => row.source_key === ROLLOUT_KEY);

const windowsOf = (observation: Observation, action: string, id: JsonValue | undefined): Row[] =>
  rowsOf(observation, action, 'provider_quota_windows').filter((row) => row.observation_id === id);

/** What is stored of a rollout: its readings by where their lines start, and how far it was read. */
const storedOf = (observation: Observation, action: string, place: string): JsonValue => {
  const shares = new Map(
    rowsOf(observation, action, 'provider_quota_windows')
      .filter((row) => row.provider_window_id === 'primary')
      .map((row) => [row.observation_id, row.used_percent ?? null]),
  );
  const events = fromRollouts(observation, action, 'provider_quota_source_events').flatMap((row) => {
    const [, offset] = String(row.source_event_key).split(`${place}:`);
    return offset === undefined ? [] : [{ at: Number(offset), used: shares.get(row.observation_id) ?? null }];
  });
  const cursors = fromRollouts(observation, action, 'provider_quota_source_state').filter((row) =>
    String(row.cursor_key).includes(place),
  );
  return {
    readings: Object.fromEntries(events.sort((one, other) => one.at - other.at).map(({ at, used }) => [at, used])),
    readTo: cursors.map((row) => valueAt(row, ['cursor_json', 'json', 'offset']) ?? null),
  };
};

/** The readings that a rollout of these lines should have, by where the lines start. */
const readingsAt = (lines: readonly string[], used: readonly (number | null)[]): JsonValue =>
  Object.fromEntries(used.flatMap((share, index) => (share === null ? [] : [[bytesOf(lines.slice(0, index)), share]])));

const flat = (observation: Observation, action: string, row: Row): Row => ({
  plan: row.plan ?? null,
  state: row.state ?? null,
  ...Object.fromEntries(
    windowsOf(observation, action, row.id).flatMap(({ observation_id: _, provider_window_id: id, ...window }) =>
      Object.entries(window).map(([column, value]) => [`${id}.${column}`, value ?? null]),
    ),
  ),
});

const variantsIn = (observation: Observation): JsonValue => {
  const stored = new Map(
    fromRollouts(observation, 'first', 'provider_quota_observations').map((row) => [row.first_observed_at, row]),
  );
  const flatAt = (at: string): Row | null => {
    const row = stored.get(at);
    return row === undefined ? null : flat(observation, 'first', row);
  };
  const plain = flatAt(plainAt(0)) ?? {};
  return Object.fromEntries(
    VARIANTS.map(([name], index) => {
      const variant = flatAt(variantAt(index));
      const columns = [...new Set([...Object.keys(plain), ...Object.keys(variant ?? {})])].sort();
      return [
        name,
        variant === null
          ? BEFORE
          : Object.fromEntries(
              columns
                .filter((column) => variant[column] !== plain[column])
                .map((column) => [column, column in variant ? (variant[column] ?? null) : '<absent>']),
            ),
      ];
    }),
  );
};

const LIVE = codexTool(80, '2026-07-15T13:00:00.000Z');
const LIMITS_METHOD = 'account/rateLimits/read';
/** Codex says nothing of use at first, and then answers. */
const CODEX = {
  ...LIVE,
  turns: { [LIMITS_METHOD]: [null, ...Array.from({ length: 3 }, () => LIVE.results[LIMITS_METHOD] ?? null)] },
};

/** Whether Codex itself was asked, when it was asked last and last answered, and what is said of it. */
const askedIn = (observation: Observation, action: string): Row => ({
  asked: recordOf(observation, action).calls.length,
  ...Object.assign(
    {},
    ...rowsOf(observation, action, 'provider_quota_source_state')
      .filter((row) => row.source_key === 'codex-app-server')
      .map((row) => ({ answeredAt: row.last_success_at ?? null, askedAt: row.last_attempt_at ?? null })),
  ),
  warnings: warningsIn(observation, action, SOURCE, ALL_SOURCES),
});
const shownIn = (observation: Observation, action: string): JsonValue => {
  const providers = valueAt(recordOf(observation, action).result, ['stdout', 'providers']);
  return (Array.isArray(providers) ? providers : []).map((provider) => ({
    at: valueAt(provider, ['generatedAt']) ?? null,
    source: valueAt(provider, ['source']) ?? null,
    used: valueAt(provider, ['windows', 0, 'usedPercent']) ?? null,
  }));
};

const PLACES = {
  anew: [SHORTER, AS_LONG, LONGER],
  compressed: [PACKED, BESIDE, ARCHIVED],
  growing: [ENDED, WITHIN_A_LINE, WITHIN_A_LETTER],
  long: [LONG, LONG_LINE, LAST],
  old: [OLDEST, UNTOUCHED, JUST_TOUCHED],
} as const;
const storedOfAll = (observation: Observation, action: string, places: readonly string[]): JsonValue[] =>
  places.map((place) => storedOf(observation, action, place));

const OLD_READINGS = readingsAt(OLD_CONTENT, [31, 32, 33]) as Row;
const NOT_READ = { readTo: [], readings: {} };
const readWhole = (lines: readonly string[], used: readonly (number | null)[]): JsonValue => ({
  readTo: [bytesOf(lines)],
  readings: readingsAt(lines, used),
});
const TWO_OF_GROWING = readWhole(GROWING.slice(0, 2), [21, 22]);

/**
 * The readings of its limits that Codex left in its rollouts. A collection asks Codex itself, and reads what is new in
 * the rollouts, a part of it each time.
 */
export const collectionCodexQuotas: Scenario = {
  cases: [
    ...sharedCases('collection.codex-quotas'),
    {
      expected: Object.fromEntries(VARIANTS.map(([name, , stored]) => [name, stored])),
      id: 'collection.codex-quotas/what-a-reading-says',
      project: variantsIn,
    },
    {
      expected: [],
      id: 'collection.codex-quotas/what-was-asked-is-not-repeated',
      project: ({ actions }) =>
        actions.flatMap(({ betrays = [], name }) => betrays.map((where) => ({ action: name, where }))),
    },
    {
      expected: readWhole(SILENT_ALL, [1, 2, 3, 4, ...SILENT_LINES.flatMap((_, index) => [null, index + 5])]),
      id: 'collection.codex-quotas/lines-without-a-reading',
      project: (observation) => storedOf(observation, 'first', SILENT),
    },
    {
      expected: [readWhole(OLDEST_LINES, [null, 2]), NOT_READ, readWhole([agedReading(minute(-59), 4)], [4])],
      id: 'collection.codex-quotas/as-old-as-is-read',
      project: (observation) => storedOfAll(observation, 'first', PLACES.old),
    },
    {
      expected: {
        first: [TWO_OF_GROWING, TWO_OF_GROWING, TWO_OF_GROWING],
        grown: PLACES.growing.map(() => readWhole(GROWING, [21, 22, 23, 24])),
      },
      id: 'collection.codex-quotas/growing-rollout',
      project: (observation) => ({
        first: storedOfAll(observation, 'first', PLACES.growing),
        grown: storedOfAll(observation, 'grown', PLACES.growing),
      }),
    },
    {
      // A reading that is where another one was counts as that one, and what was read is not looked at again.
      expected: [
        { readTo: [bytesOf(NEW_SHORT)], readings: { ...OLD_READINGS, [bytesOf(NEW_SHORT.slice(0, 1))]: 42 } },
        { readTo: [bytesOf(OLD_CONTENT)], readings: OLD_READINGS },
        { readTo: [bytesOf(NEW_LONG)], readings: { ...OLD_READINGS, [bytesOf(NEW_LONG.slice(0, 3))]: 46 } },
      ],
      id: 'collection.codex-quotas/rollout-written-anew',
      project: (observation) => storedOfAll(observation, 'grown', PLACES.anew),
    },
    {
      expected: [
        {
          readTo: [bytesOf(PACKED_LINES), bytesOf(PACKED_LINES.slice(0, 2))],
          readings: readingsAt(PACKED_LINES, [51, 52, 53]),
        },
        readWhole([reading(minute(-47), 54)], [54]),
        { readTo: [bytesOf(ARCHIVED_LINES) - 1], readings: readingsAt(ARCHIVED_LINES, [56, 57]) },
      ],
      id: 'collection.codex-quotas/compressed-rollout',
      project: (observation) => storedOfAll(observation, 'grown', PLACES.compressed),
    },
    {
      expected: {
        damaged: { before: NOT_READ, warnings: ['provider-warning: no number'] },
        long: { before: readWhole([reading(minute(40), 60)], [60]), warnings: [] },
      },
      id: 'collection.codex-quotas/archive-that-cannot-be-read',
      project: (observation) =>
        Object.fromEntries(
          ['damaged', 'long'].map((action) => [
            action,
            {
              before: storedOf(observation, action, BEFORE_DAMAGED),
              warnings: warningsIn(observation, action, SOURCE, ALL_SOURCES),
            },
          ]),
        ),
    },
    {
      expected: { first: OTHERS.length - 2, grown: OTHERS.length },
      id: 'collection.codex-quotas/twenty-rollouts-at-a-time',
      project: (observation) =>
        Object.fromEntries(
          ['first', 'grown'].map((action) => [
            action,
            OTHERS.findLastIndex((place) => !Bun.deepEquals(storedOf(observation, action, place), NOT_READ)) + 1,
          ]),
        ),
    },
    {
      expected: {
        long: [
          { readTo: [bytesOf(LONG_LINES.slice(0, 3))], readings: readingsAt(LONG_LINES, [61, null, 62]) },
          NOT_READ,
          NOT_READ,
        ],
        rest: [
          readWhole(LONG_LINES, [61, null, 62, null, 63]),
          { readTo: [bytesOf(LONG_LINE_LINES.slice(0, 1))], readings: {} },
          NOT_READ,
        ],
      },
      id: 'collection.codex-quotas/two-mebibytes-at-a-time',
      project: (observation) => ({
        long: storedOfAll(observation, 'long', PLACES.long),
        rest: storedOfAll(observation, 'rest', PLACES.long),
      }),
    },
    {
      // The last reading is shown until Codex answers, and then only one that is newer than its answer, beside it.
      expected: {
        first: {
          answeredAt: null,
          asked: 1,
          askedAt: instant(FIRST_MS),
          shown: [{ at: EQUAL_AT, source: 'local-history', used: 59 }],
          warnings: ['provider-warning: no number'],
        },
        grown: {
          answeredAt: instant(GROWN_MS),
          asked: 1,
          askedAt: instant(GROWN_MS),
          shown: [
            { at: '2026-07-15T10:03:00.000Z', source: 'live-api', used: 80 },
            { at: instant(GROWN_MS), source: 'local-history', used: 48 },
          ],
          warnings: [],
        },
        // The histories are read all the same.
        rest: { answeredAt: instant(LONG_MS), asked: 0, askedAt: instant(LONG_MS), warnings: [] },
      },
      id: 'collection.codex-quotas/codex-itself-comes-first',
      project: (observation) => ({
        first: { ...askedIn(observation, 'first'), shown: shownIn(observation, 'shown-without-answer') },
        grown: { ...askedIn(observation, 'grown'), shown: shownIn(observation, 'shown-with-answer') },
        rest: askedIn(observation, 'rest'),
      }),
    },
  ],
  collects: ['collection.source/codex.usage-limits'],
  confidential: [ASKED],
  fixture: { files: machineFiles, id: 'collection.codex-quotas', tools: { codex: CODEX }, version: 1 },
  id: 'collection.codex-quotas',
  perform: async ({ play, remove, write }) => {
    await write(FIRST);
    await play('first', polling(1), instant(FIRST_MS));
    await play('shown-without-answer', FEED, instant(FIRST_MS));
    await remove([PACKED]);
    await write(GROWN);
    await play('grown', polling(2), instant(GROWN_MS));
    await play('shown-with-answer', FEED, instant(GROWN_MS));
    await write(DAMAGE);
    await play('damaged', polling(3), instant(DAMAGED_MS));
    await remove([`${DAMAGED}.zst`]);
    await write(LENGTHY);
    await play('long', polling(4), instant(LONG_MS));
    await play('rest', polling(5), instant(REST_MS));
  },
  portCases: [
    {
      // An engine publishes once when it starts. The first of these collections has readings out of rollouts alone.
      expected: { first: 0, grown: 0, rest: 0 },
      id: 'collection.codex-quotas/reading-of-a-rollout-publishes-no-report',
      project: (observation) =>
        Object.fromEntries(
          ['first', 'grown', 'rest'].map((name) => {
            const publication = ['stdout', 'status', 'sourceControl', 'publication', 'requestedGeneration'];
            return [name, valueAt(recordOf(observation, name).result, publication) ?? null];
          }),
        ),
    },
  ],
};
