import type { JsonValue } from '../digest';
import type { Row } from './projections';
import { rolloutLine } from './synthetic-codex';

const MINUTE_MS = 60 * 1000;
export const instant = (milliseconds: number): string => new Date(milliseconds).toISOString();

const AT = '2026-07-15T08:30:00.000Z';
/** So many minutes after half past eight. */
export const minute = (count: number): string => instant(Date.parse(AT) + count * MINUTE_MS);

const SHORT_RESET = '2026-07-15T12:00:00.000Z';
export const LONG_RESET = '2026-07-20T08:00:00.000Z';
export const seconds = (at: string): number => Date.parse(at) / 1000;
const PRIMARY = { resets_at: seconds(SHORT_RESET), used_percent: 10, window_minutes: 300 };
const SECONDARY = { resets_at: seconds(LONG_RESET), used_percent: 30, window_minutes: 10_080 };
const LIMITS = { limit_id: 'codex', plan_type: 'synthetic', primary: PRIMARY, secondary: SECONDARY };

const limitsLine = (at: number | string, limits: JsonValue): string =>
  rolloutLine(at, 'event_msg', { info: null, rate_limits: limits, type: 'token_count' });

/** The limits, with another member or two in the short window. */
const withPrimary = (more: { readonly [key: string]: JsonValue }): JsonValue => ({
  ...LIMITS,
  primary: { ...PRIMARY, ...more },
});

/** A reading that its share of the short window tells from the others. */
export const reading = (at: number | string, used: number): string =>
  limitsLine(at, withPrimary({ used_percent: used }));

/** Its reset is an hour away, so it was not over when it was written, however long ago. */
export const agedReading = (at: string, used: number): string =>
  limitsLine(at, {
    plan_type: 'synthetic',
    primary: { ...PRIMARY, resets_at: seconds(at) + 3600, used_percent: used },
  });

/** What somebody asked in a rollout, and what stands beside a reading that is stored: of a plain one, and of another. */
export const ASKED = 'fjord-2208';
const BESIDE_PLAIN = 'hollow-4417';
const BESIDE_PACKED = 'willow-9035';
/** No output, log, cache or store may have any of it. */
export const PRIVATE_TEXTS = [ASKED, BESIDE_PLAIN, BESIDE_PACKED];
const noting = (line: string, note: string): string => line.replace('"info":null', `"info":"café ${note}"`);
/** Such a line has fewer letters than bytes. */
export const noted = (at: string, used: number): string => noting(reading(at, used), BESIDE_PLAIN);
export const packedNoted = (at: string, used: number): string => noting(reading(at, used), BESIDE_PACKED);

export const asking = (at: string, text: string): string =>
  rolloutLine(at, 'event_msg', { message: `${ASKED} ${text}`, type: 'user_message' });

/** A line of so many bytes that tells of no limit. */
export const filled = (bytes: number): string => {
  const line = (padding: string) => rolloutLine(AT, 'event_msg', { message: `é${padding}`, type: 'agent_message' });
  return line('x'.repeat(bytes - Buffer.byteLength(line(''))));
};

/** What is stored of a reading that says the same as the one before it. */
export const BEFORE = 'as before';
const COLUMNS = {
  blocked: 0,
  label: '5h',
  limit_seconds: 18_000,
  remaining_percent: 90,
  reset_at: SHORT_RESET,
  scope: 'model',
  semantic_group: null,
  used_percent: 10,
};
const inWindow = (window: string, columns: Row): Row =>
  Object.fromEntries(Object.entries(columns).map(([column, value]) => [`${window}.${column}`, value]));
const without = (window: string): Row =>
  inWindow(window, Object.fromEntries(Object.keys(COLUMNS).map((column) => [column, '<absent>'])));
/** A window of a model that says what the short one does, but for a column or two. */
const ofModel = (model: string, columns: Row = {}, window = 'primary'): Row =>
  inWindow(`${model}:${window}`, { ...COLUMNS, semantic_group: model, ...columns });
const share = (used: number | null, remaining: number | null): Row => ({
  'primary.remaining_percent': remaining,
  'primary.used_percent': used,
});
/** Of a length that has no name, the window keeps the one of five hours. */
const length = (limit: number | null, label?: string, group: string | null = null): Row => ({
  ...(label === undefined ? {} : { 'primary.label': label }),
  'primary.limit_seconds': limit,
  'primary.semantic_group': group,
});
const PRIMARY_BLOCKED = { 'primary.blocked': 1, state: 'partial' };

/** How a reading may differ from the one before it, and what is stored of the difference. */
export const VARIANTS: readonly (readonly [name: string, limits: JsonValue, stored: Row | typeof BEFORE])[] = [
  ['the same again', LIMITS, BEFORE],
  ['another limit', { ...LIMITS, limit_id: 'codex_other' }, BEFORE],
  ['in another order', { secondary: SECONDARY, primary: PRIMARY, plan_type: 'synthetic', limit_id: 'codex' }, BEFORE],
  ['under the older names', { plan_type: 'synthetic', primary_window: PRIMARY, secondary_window: SECONDARY }, BEFORE],
  ['beside an older name for nothing', { ...LIMITS, primary_window: null }, BEFORE],
  ['one level deeper', { plan_type: 'synthetic', rate_limit: { primary: PRIMARY, secondary: SECONDARY } }, BEFORE],
  ['another plan', { ...LIMITS, plan_type: ' other ' }, { plan: ' other ' }],
  ['a blank plan', { ...LIMITS, plan_type: '  ' }, { plan: null }],
  ['a plan that is a mark of the order of bytes', { ...LIMITS, plan_type: '\ufeff' }, { plan: null }],
  ['a plan with half a letter', { ...LIMITS, plan_type: 'synthetic\ud800' }, { plan: 'synthetic\ufffd' }],
  ['a share as text', withPrimary({ used_percent: ' 10 ' }), BEFORE],
  ['a share as text in base sixteen', withPrimary({ used_percent: '0x10' }), share(16, 84)],
  ['a share with a fraction', withPrimary({ used_percent: 10.123 }), share(10.123, 89.877)],
  ['nothing used', withPrimary({ used_percent: 0 }), share(0, 100)],
  ['almost all', withPrimary({ used_percent: 99.999 }), share(99.999, 100 - 99.999)],
  ['all', withPrimary({ used_percent: 100 }), { ...share(100, 0), ...PRIMARY_BLOCKED }],
  ['more than all', withPrimary({ used_percent: 130 }), { ...share(100, 0), ...PRIMARY_BLOCKED }],
  ['less than nothing', withPrimary({ used_percent: -5 }), share(0, 100)],
  ['no share', withPrimary({ used_percent: null }), share(null, null)],
  ['an empty share', withPrimary({ used_percent: ' ' }), share(null, null)],
  [
    'a share that is not there',
    { ...LIMITS, primary: { resets_at: PRIMARY.resets_at, window_minutes: 300 } },
    share(null, null),
  ],
  ['a reset as text', withPrimary({ resets_at: String(PRIMARY.resets_at) }), BEFORE],
  [
    'a reset as an instant, under the older name',
    withPrimary({ reset_at: '2026-07-15T14:00:00+01:00' }),
    { 'primary.reset_at': '2026-07-15T13:00:00.000Z' },
  ],
  ['a reset beside one that is none', withPrimary({ reset_at: 'soon' }), BEFORE],
  [
    'a reset one second later',
    withPrimary({ resets_at: PRIMARY.resets_at + 1 }),
    { 'primary.reset_at': '2026-07-15T12:00:01.000Z' },
  ],
  [
    'a reset in 2038, with a fraction',
    withPrimary({ resets_at: 2 ** 31 + 0.25 }),
    { 'primary.reset_at': '2038-01-19T03:14:08.250Z' },
  ],
  ['a reset after the year 9999', withPrimary({ resets_at: 1e12 }), { 'primary.reset_at': null }],
  ['no reset', withPrimary({ resets_at: null }), { 'primary.reset_at': null }],
  ['an hour', withPrimary({ window_minutes: 60 }), length(3600, '1h')],
  ['an hour and a half', withPrimary({ window_minutes: 90 }), length(5400)],
  ['two hours, as text', withPrimary({ window_minutes: '120' }), length(7200, '2h')],
  ['ten days', withPrimary({ window_minutes: 14_400 }), length(864_000, '10d')],
  ['a month', withPrimary({ window_minutes: 43_200 }), length(2_592_000, 'Monthly', 'monthly')],
  ['no minutes', withPrimary({ window_minutes: 0 }), length(null)],
  ['a length in seconds', withPrimary({ limit_window_seconds: 18_000, window_minutes: 60 }), BEFORE],
  ['a length in seconds that is none', withPrimary({ limit_window_seconds: null }), length(null)],
  ['half a second', withPrimary({ limit_window_seconds: 0.5 }), length(0.5)],
  ['sixty-eight years', withPrimary({ limit_window_seconds: 2 ** 31 }), length(2 ** 31)],
  ['a length under the third name', withPrimary({ window_seconds: 7200 }), length(7200, '2h')],
  ['no length', { ...LIMITS, primary: { resets_at: PRIMARY.resets_at, used_percent: 10 } }, length(null)],
  ['a name of its own', withPrimary({ label: ' Short ' }), { 'primary.label': ' Short ' }],
  ['a title beside a blank name', withPrimary({ label: ' ', title: 'Title' }), { 'primary.label': 'Title' }],
  ['one window only', { ...LIMITS, secondary: null }, without('secondary')],
  [
    'no window at all',
    { plan_type: 'synthetic' },
    { ...without('primary'), ...without('secondary'), state: 'partial' },
  ],
  ['all of it is reached', { ...LIMITS, limit_reached: true }, { ...PRIMARY_BLOCKED, 'secondary.blocked': 1 }],
  [
    'a window that is not allowed',
    { ...LIMITS, secondary: { ...SECONDARY, allowed: false } },
    { 'secondary.blocked': 1, state: 'partial' },
  ],
  ['a window that is blocked', withPrimary({ blocked: true }), PRIMARY_BLOCKED],
  ['blocked by nothing that is true', withPrimary({ allowed: null, blocked: 1, limit_reached: 'yes' }), BEFORE],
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
      ...ofModel('other\ufffd'),
      ...ofModel(
        'additional-3',
        { label: 'Weekly', limit_seconds: 604_800, remaining_percent: 70, reset_at: LONG_RESET, used_percent: 30 },
        'secondary',
      ),
    },
  ],
  [
    'other names of a model',
    {
      ...LIMITS,
      additional_rate_limits: [
        { model: 'by model', rate_limit: { primary: PRIMARY } },
        { group: 'by group', rate_limit: { primary: PRIMARY } },
        { name: 'by name', rate_limit: { limit_reached: true, primary: PRIMARY } },
      ],
    },
    { ...ofModel('by model'), ...ofModel('by group'), ...ofModel('by name', { blocked: 1 }), state: 'partial' },
  ],
  [
    // The digest of a reading takes its windows in the order of a dictionary, which has no capitals before `p`.
    'a model with a capital',
    { ...LIMITS, additional_rate_limits: [{ limit_name: 'Spark', rate_limit: { primary: PRIMARY } }] },
    ofModel('Spark'),
  ],
  [
    'a model beside a deeper limit, and no length',
    {
      additional_rate_limits: [{ limit_name: 'outer', primary: { used_percent: 10 } }],
      plan_type: 'synthetic',
      rate_limit: { primary: PRIMARY, secondary: SECONDARY },
    },
    ofModel('outer', { label: 'outer primary', limit_seconds: null, reset_at: null }),
  ],
  ['a plan that is a number', { ...LIMITS, plan_type: 5 }, { plan: null }],
  ['beside an older name that is no window', { ...LIMITS, primary_window: 'none' }, without('primary')],
  [
    'nothing is allowed, but the windows of a model say nothing of it',
    { ...LIMITS, additional_rate_limits: [{ limit_name: 'free', rate_limit: { primary: PRIMARY } }], allowed: false },
    { ...PRIMARY_BLOCKED, 'secondary.blocked': 1, ...ofModel('free') },
  ],
  [
    'a model that says beside its limits that they are reached',
    {
      ...LIMITS,
      additional_rate_limits: [{ limit_name: 'beside', limit_reached: true, rate_limit: { primary: PRIMARY } }],
    },
    ofModel('beside'),
  ],
  [
    'a model without a name after nothing',
    { ...LIMITS, additional_rate_limits: [null, { primary: PRIMARY }] },
    ofModel('additional-2'),
  ],
  ['a reset with more than milliseconds', withPrimary({ resets_at: PRIMARY.resets_at + 0.0006 }), BEFORE],
  ['a length under the third name that is none', withPrimary({ window_seconds: null }), length(null)],
  ['a millionth of a percent', withPrimary({ used_percent: 0.000_001 }), share(0.000_001, 100 - 0.000_001)],
  [
    'a model with an accent',
    { ...LIMITS, additional_rate_limits: [{ limit_name: 'écrit', rate_limit: { primary: PRIMARY } }] },
    ofModel('écrit'),
  ],
  [
    'no length of the long window',
    { ...LIMITS, secondary: { resets_at: SECONDARY.resets_at, used_percent: 30 } },
    { 'secondary.limit_seconds': null, 'secondary.semantic_group': null },
  ],
  ['a plan that is a next line', { ...LIMITS, plan_type: '\u0085' }, { plan: '\u0085' }],
  ['a share without an end', withPrimary({ used_percent: '1e999' }), share(null, null)],
];

/** Every variant comes between two plain readings, so that it differs from its neighbours in nothing else. */
const VARIANTS_MS = Date.UTC(2026, 6, 15, 8, 0, 0);
export const VARIED_LINES: readonly string[] = [
  limitsLine(instant(VARIANTS_MS), LIMITS),
  ...VARIANTS.flatMap(([, limits], index) => [
    limitsLine(instant(VARIANTS_MS + index * 2000 + 1000), limits),
    limitsLine(instant(VARIANTS_MS + index * 2000 + 2000), LIMITS),
  ]),
];

const over = { resets_at: seconds(AT), used_percent: 20, window_minutes: 300 };
const models = (count: number): { readonly limit_name: string; readonly primary: JsonValue }[] =>
  Array.from({ length: count }, (_, index) => ({ limit_name: `${index}`, primary: PRIMARY }));

/** Readings although they look otherwise. The first one uses one percent, the next one two, and so on. */
export const ODD_LINES: readonly string[] = [
  reading(Date.parse(minute(1)), 1),
  rolloutLine(minute(2), 'response_item', { info: { rate_limits: withPrimary({ used_percent: 2 }) } }),
  `${reading(minute(3), 3).replace('rate_limits', String.raw`rate\u005flimits`)}\r`,
  limitsLine(minute(4), { ...LIMITS, primary: { ...PRIMARY, used_percent: 4 }, secondary: over }),
  // Neither a number that no double holds nor what is nested deeply makes it another line.
  reading(minute(5), 5).replace('"info":null', `"info":{"a":1e999,"b":${'['.repeat(200)}${']'.repeat(200)}}`),
  rolloutLine(minute(6), 'event_msg', { info: { rate_limits: withPrimary({ used_percent: 6 }) }, rate_limits: null }),
  // As many windows as may be, and one more under a name that there was.
  limitsLine(minute(7), {
    additional_rate_limits: [...models(255), { model: '0', primary: SECONDARY }],
    primary: { ...PRIMARY, used_percent: 7 },
  }),
  // Both places hold one: the outer one counts.
  rolloutLine(minute(8), 'event_msg', {
    info: { rate_limits: withPrimary({ used_percent: 99 }) },
    rate_limits: withPrimary({ used_percent: 8 }),
  }),
  // Its two windows were over, and the one of a model was not.
  limitsLine(minute(9), {
    additional_rate_limits: [{ limit_name: 'open', primary: PRIMARY }],
    primary: { ...PRIMARY, resets_at: seconds(AT), used_percent: 9 },
    secondary: over,
  }),
];

/** Lines that tell of a limit and are no reading. */
export const SILENT_LINES: readonly string[] = [
  '',
  limitsLine(AT, LIMITS).slice(0, -1),
  asking(AT, 'rate_limits').slice(0, -1),
  '["rate_limits"]',
  JSON.stringify({ payload: { rate_limits: LIMITS }, type: 'event_msg' }),
  limitsLine('one of these days', LIMITS),
  // After the year 9999, where nothing can be over that does not say when.
  limitsLine('+010000-01-01T00:00:00.000Z', withPrimary({ resets_at: 1e13 })),
  limitsLine('+010000-01-01T00:00:00.000Z', { plan_type: 'late', primary: { used_percent: 10 } }),
  rolloutLine(AT, 'event_msg', { rate_limits: null, type: 'token_count' }),
  rolloutLine(AT, 'event_msg', { rate_limits: [LIMITS], type: 'token_count' }),
  asking(AT, JSON.stringify({ rate_limits: LIMITS })),
  // Everything in it was over when it was written, as far as it says when.
  limitsLine(AT, { ...LIMITS, primary: over, secondary: over }),
  limitsLine(AT, { ...LIMITS, primary: over, secondary: { ...SECONDARY, resets_at: null } }),
  limitsLine(AT, { additional_rate_limits: models(257) }),
];

/** How an instant may be written, and which one is stored. */
export const INSTANTS: readonly (readonly [name: string, written: string, stored: string])[] = [
  ['without a fraction', '2026-07-15T08:10:01Z', '2026-07-15T08:10:01.000Z'],
  ['with a finer fraction', '2026-07-15T08:10:02.999987Z', '2026-07-15T08:10:02.999Z'],
  ['two hours ahead', '2026-07-15T10:10:04.000+02:00', '2026-07-15T08:10:04.000Z'],
  ['on the day before', '2026-07-14T22:40:05.500-09:30', '2026-07-15T08:10:05.500Z'],
  // Of the zone of the machine, which is the one of the replay.
  ['without a zone', '2026-07-15T08:10:06.000', '2026-07-15T08:10:06.000Z'],
  ['without seconds', '2026-07-15T08:11Z', '2026-07-15T08:11:00.000Z'],
];
export const INSTANT_LINES = INSTANTS.map(([, written], index) => reading(written, 81 + index));
