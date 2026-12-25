/**
 * Writes `codex-limits.json` from the TypeScript application: the limits that it finds in synthetic rollouts of Codex, pass
 * after pass, and how far it says that it came. `docs/development.md` has the commands.
 *
 * - `bun make-codex-limits.js` writes the ones that are kept.
 * - `bun make-codex-limits.js <seed> <runs>` prints other ones.
 *
 * Synthetic data only, in a directory made for the run and removed after it.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { zstdCompressSync } from 'node:zlib';

// A date without an offset is one of the zone of the process.
const TIME_ZONE = 'Europe/Paris';
process.env.TZ = TIME_ZONE;
const [seed = '1', count = '12'] = process.argv.slice(2);
const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const [{ collectCodexRolloutQuotaBatch }, { createLocalHistoryStorage, LocalHistoryStorage }, Effect] =
  await Promise.all([
    load('packages/local-collectors/src/codex-quota-history.ts'),
    load('packages/local-machine/src/local-history.ts'),
    load('node_modules/effect/dist/Effect.js'),
  ]);

let state = seed;
const random = () => {
  state = createHash('sha256').update(state).digest('hex');
  return Number.parseInt(state.slice(0, 12), 16) / 2 ** 48;
};
const below = (limit) => Math.floor(random() * limit);
const pick = (values) => values[below(values.length)];
const chance = (share) => random() < share;

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 6, 15, 10);
const at = (minutes) => new Date(NOW - DAY + minutes * 60_000).toISOString();
const RESET = Date.UTC(2026, 6, 20, 8) / 1000;

const short = (change) => ({ resets_at: RESET, used_percent: 10, window_minutes: 300, ...change });
const limits = (change) => ({
  plan_type: 'pro',
  primary: short(),
  secondary: short({ used_percent: 30, window_minutes: 10_080 }),
  ...change,
});
const line = (timestamp, rate_limits, payload) =>
  JSON.stringify({
    timestamp,
    type: 'event_msg',
    payload: { type: 'token_count', info: null, rate_limits, ...payload },
  });

const SHARES = [null, '', ' 42 ', '0x10', '1e999', true, {}, -5, 0, 100, 150, 33.333, 1e-9];
const LENGTHS = [null, '120', 'long', 0, -60, 0.5, 60, 90, 300, 1440, 10_080, 14_400, 40_320, 44_640, 44_641, 1e308];
const INSTANTS = [
  null,
  '',
  String(RESET),
  RESET + 0.0006,
  RESET + 0.25,
  1e12,
  1e300,
  0,
  -1,
  'soon',
  '2026-07-20',
  '2026-07-20T08:00:00',
  '2026-07-20T08:00:00+02:00',
  '2026-07-14T08:00:00Z',
  '+010000-01-01T00:00:00.000Z',
  true,
];
const NAMES = [null, '', ' ', '\ufeff', ' Short ', 'Spark\ud800', 5];
const MARKS = [null, true, false, 1];
/** What a member of a window may say, seldom or never as Codex writes it. */
const IN_WINDOW = {
  used_percent: SHARES,
  resets_at: INSTANTS,
  reset_at: INSTANTS,
  window_minutes: LENGTHS,
  window_seconds: [null, 18_000, 604_800, 5400],
  limit_window_seconds: [null, 18_000, 0.5, 2_592_000],
  label: NAMES,
  title: NAMES,
  blocked: MARKS,
  allowed: MARKS,
  limit_reached: MARKS,
};
const models = (...additional_rate_limits) => ({ additional_rate_limits });
/** What the limits as a whole may be. */
const WHOLE = [
  limits(),
  limits({ primary: null }),
  limits({ primary: null, secondary: null }),
  limits({ primary: 'none', secondary: [] }),
  limits({ primary_window: null, secondary_window: short({ used_percent: 40 }) }),
  limits({ primary_window: 'none' }),
  ...NAMES.map((plan_type) => limits({ plan_type })),
  ...['blocked', 'allowed', 'limit_reached'].flatMap((name) => MARKS.map((mark) => limits({ [name]: mark }))),
  { plan_type: 'outer', rate_limit: limits() },
  { plan_type: 'outer', rate_limit: limits({ plan_type: ' ' }), primary: short({ used_percent: 50 }) },
  { rate_limit: 'none', ...limits() },
  { rate_limit: limits(models({ name: 'inner', primary: short() })), ...models({ name: 'inner', primary: null }) },
  { rate_limit: limits(), ...models({ name: 'outer', primary: short() }) },
  limits({ additional_rate_limits: { name: 'no list' } }),
  limits(
    models(
      { limit_name: 'by limit', model: 'by model', primary: short() },
      { limit_name: ' ', model: 'by model', group: 'by group', rate_limit: { primary_window: short() } },
      { model: 5, group: 'by group', name: 'by name', rate_limit: { secondary: short(), limit_reached: true } },
      { name: ' by name ', limit_reached: true, rate_limit: { primary: short(), secondary: short() } },
      null,
      { rate_limit: 'none', secondary: short({ window_minutes: null }) },
      { limit_name: 'by limit', primary: short({ used_percent: 11 }) },
      { limit_name: 'half\ud800', primary: short() },
      { limit_name: 'half\ufffd', primary: short({ used_percent: 11 }) },
    ),
  ),
  // As many windows as are kept, and one more.
  ...[254, 255].map((length) =>
    limits(
      models(...Array.from({ length }, (_, index) => ({ name: `m${index}`, primary: { used_percent: index % 7 } }))),
    ),
  ),
];
const said = (text) =>
  JSON.stringify({ timestamp: at(0), type: 'event_msg', payload: { type: 'agent_message', text } });
const nested = (levels) => `${'['.repeat(levels)}${']'.repeat(levels)}`;
/** What a line may be. */
const LINES = [
  '',
  '{',
  'null',
  '[]',
  said('no limits at all, café 😀'),
  said('it speaks of rate_limits'),
  line(at(0), null),
  line(at(0), []),
  line(at(0), 'rate_limits'),
  line(at(0), null, { info: { rate_limits: limits() } }),
  line(at(0), limits(), { info: { rate_limits: limits({ plan_type: 'of the info' }) } }),
  line(at(0), 'none', { info: { rate_limits: limits({ plan_type: 'of the info' }) } }),
  line(at(0), undefined, { info: 'none' }),
  line(at(0), limits()).replace('rate_limits', 'rate\\u005flimits'),
  line(at(0), limits()).replace('rate_limits', '\\u0072ate_\\u006Cimits'),
  line(at(0), limits()).replace('rate_limits', 'rate\\u002dlimits'),
  `${line(at(0), limits())}\r`,
  `  ${line(at(0), limits())}\t`,
  JSON.stringify({ timestamp: at(0), payload: 'rate_limits' }),
  JSON.stringify({ timestamp: at(0), rate_limits: limits() }),
  `[${line(at(0), limits())}]`,
  line(at(0), limits()).replace('"pro"', '1e999'),
  // What nobody reads may be nested as deeply as it likes, and may be any JSON.
  line(at(0), limits(), { more: 'here' }).replace('"here"', nested(5000)),
  line(at(0), limits()).replace('{', `{"more":${nested(200)},"other":[1e999,"half\\ud800"],`),
  line(at(0), limits()).replace('{', '{"other":[01],'),
  line(at(0), limits()).replace('{', '{"other":"a\u0007b",'),
  line(at(0), null, { info: { more: 'here', rate_limits: limits() } }).replace('"here"', nested(200)),
  line(at(0), limits(), { info: 'here' }).replace('"here"', nested(200)),
  // Of what is repeated, the last one counts.
  line(at(0), limits()).replace('{', '{"payload":{"rate_limits":{}},"timestamp":5,'),
  `${line(at(0), limits()).slice(0, -1)},"payload":{"more":1}}`,
  `${line(at(0), limits()).slice(0, -1)},"payload":[{}]}`,
  `${line(at(0), limits()).slice(0, -1)},"payload":null}`,
  `${line(at(0), limits()).slice(0, -2)},"rate_limits":true}}`,
  `${line(at(0), null, { info: { rate_limits: limits() } }).slice(0, -2)},"info":7}}`,
  `${line(at(0), null, { info: { rate_limits: limits() } }).slice(0, -2)},"info":{}}}`,
  `${line(at(0), null, { info: { rate_limits: limits() } }).slice(0, -2)},"info":-1.5}}`,
  line(at(0), limits()).replace('"used_percent":10', '"used_percent":1e999'),
];
/** The first ones are too old, or too far away to be written in four digits. */
const DATES = [
  null,
  '',
  'soon',
  '2026-06-10T09:59:59.999Z',
  '1969-12-31T23:59:59Z',
  '+010000-01-01T00:00:00.000Z',
  1e300,
  {},
  '2026-06-10T10:00:00.000Z',
  '2026-07-15T08:00:00',
  '2026-07-15T08:00:00.1239+02:00',
  '2026-07-15',
  '9999-12-31T23:59:59.999Z',
  NOW + 0.7,
  // All windows, or one of them, begin again then.
  '2026-07-20T07:59:59.999Z',
  '2026-07-20T08:00:00.000Z',
  '2026-07-20T08:00:00.001Z',
];
const later = short({ resets_at: RESET + 60 });
const EVERYTHING = [
  ...LINES,
  ...DATES.map((date) => line(date, limits())),
  line('2026-07-20T08:00:00.001Z', limits({ secondary: later })),
  line('2026-07-20T08:00:00.001Z', limits({ secondary: short({ resets_at: null }) })),
  line('2026-07-20T08:00:00.001Z', { primary: { used_percent: 5 } }),
  ...WHOLE.map((whole) => line(at(1), whole)),
  ...Object.entries(IN_WINDOW).flatMap(([name, values]) =>
    values.map((value) => line(at(2), limits({ primary: short({ [name]: value }), secondary: null }))),
  ),
  line(at(3), limits({ primary: { used_percent: 10, resets_at: RESET } })),
  line(at(3), limits({ primary: short({ window_seconds: null, limit_window_seconds: 7200 }) })),
  line(at(3), limits({ primary: short({ label: ' ', title: 'Title' }) })),
  line(at(3), limits({ primary: short({ reset_at: 'soon' }) })),
];

const usually = (good, odd) => (chance(0.9) ? good() : odd());
const anyWindow = () => {
  const window = short({
    used_percent: below(101),
    resets_at: RESET + below(3) * 3600 - (4 * DAY * Number(chance(0.1))) / 1000,
  });
  return usually(
    () => window,
    () => {
      const name = pick(Object.keys(IN_WINDOW));
      return { ...window, [name]: pick(IN_WINDOW[name]) };
    },
  );
};
const anyLine = () =>
  usually(
    () =>
      chance(0.4)
        ? said(pick(['one', 'été 😀', 'rate_limits', 'a\u0007b', 'x'.repeat(below(300))]))
        : line(
            at(below(1440)),
            usually(
              () => limits({ primary: anyWindow() }),
              () => pick(WHOLE),
            ),
          ),
    () => pick([...LINES, line(pick(DATES), limits())]),
  );
const anyText = (most) => Array.from({ length: 1 + below(most) }, () => `${anyLine()}\n`).join('');

/** A file is what stands in it, as a text or in parts that are repeated, or its bytes in base 16; or it is gone. */
const plain = (name, text, modified = NOW) => ({ name, parts: [[text, 1]], modified });
const partsOf = (name, parts, modified = NOW) => ({ name, parts, modified });
const packed = (name, text, modified = NOW) => ({
  name: `${name}.zst`,
  bytes: zstdCompressSync(text).toString('hex'),
  modified,
});
const gone = (name) => ({ name, gone: true });
const ONE = '2026/07/14/rollout-1.jsonl';
const TWO = '2026/07/14/rollout-2.jsonl';
const reading = (used, minutes = used) => `${line(at(minutes), limits({ primary: short({ used_percent: used }) }))}\n`;
/** So short that a pass finds more of them than an import takes before it has read enough. */
const brief = (minutes) => `{"timestamp":${NOW - minutes * 60_000},"payload":{"rate_limits":{}}}\n`;
const filler = (bytes) => [[`${'x'.repeat(1023)}\n`, Math.ceil(bytes / 1024)]];
const MIB = 1024 * 1024;
/** A file whose last reading ends with its last byte. */
const endingAt = (bytes) => {
  const rest = bytes - reading(1).length - reading(2).length;
  return [
    [reading(1), 1],
    [`${'x'.repeat(1023)}\n`, Math.floor(rest / 1024)],
    [`${'x'.repeat((rest % 1024) - 1)}\n`, 1],
    [reading(2), 1],
  ];
};
const many = (length, make) => Array.from({ length }, (_, index) => make(index));

/** The passes that always are the same: what changes before each of them. */
const FIXED = [
  { name: 'all that a line can be', passes: [{ files: [plain(ONE, `${EVERYTHING.join('\n')}\n`)] }, { files: [] }] },
  {
    name: 'a file that grows, changes and goes',
    passes: [
      { files: [plain(ONE, reading(1) + reading(2).slice(0, 40))] },
      { files: [] },
      { files: [plain(ONE, reading(1) + reading(2).slice(0, 80), NOW + 1)] },
      { files: [plain(ONE, reading(1) + reading(2) + reading(3), NOW + 2)] },
      { files: [plain(ONE, reading(1) + reading(2) + reading(3), NOW + 3)] },
      { files: [plain(ONE, reading(4), NOW + 4)] },
      { files: [plain(ONE, '', NOW + 5)] },
      { files: [gone(ONE)] },
      { files: [plain(ONE, reading(4) + reading(5), NOW + 5)] },
    ],
  },
  {
    name: 'a file that is packed, unpacked and moved',
    passes: [
      { files: [plain(ONE, reading(1) + reading(2))] },
      { files: [packed(ONE, reading(1) + reading(2) + reading(3))] },
      { files: [gone(ONE)] },
      { files: [] },
      { files: [packed(ONE, reading(1) + reading(2) + reading(3), NOW + 1)] },
      { files: [plain(TWO.replace('14', '15'), reading(4)), packed(TWO, reading(5))] },
      { files: [plain(ONE, reading(1) + reading(2) + reading(3) + reading(6).trimEnd())] },
      { files: [gone(ONE), gone(`${ONE}.zst`), packed(ONE.replace('14', '13'), reading(1) + reading(6).trimEnd())] },
    ],
  },
  {
    name: 'files that are too old, or have no date',
    passes: [
      {
        files: [
          plain(ONE, reading(1), NOW - 35 * DAY - 1),
          plain(TWO, reading(2), NOW - 35 * DAY),
          plain('rollout-3.jsonl', reading(3), 0),
          plain('rollout-4.jsonl', reading(4), -5000),
          plain('notes.txt', reading(5)),
        ],
      },
    ],
  },
  {
    name: 'more files than a pass reads',
    passes: [
      { files: many(45, (index) => plain(`2026/07/01/rollout-${index}.jsonl`, reading(index))) },
      { files: [plain('2026/07/01/rollout-0.jsonl', reading(0) + reading(50), NOW + 1)] },
      { files: [] },
      { files: [] },
    ],
  },
  {
    name: 'files that only have another date',
    passes: [
      { files: many(20, (index) => plain(`2026/07/01/rollout-${index}.jsonl`, reading(index))) },
      {
        files: [
          ...many(20, (index) => plain(`2026/07/01/rollout-${index}.jsonl`, reading(index), NOW + 1)),
          plain('2026/07/14/rollout-20.jsonl', reading(30)),
        ],
      },
      { files: [] },
    ],
  },
  ...[0, 1].map((more) => ({
    name: `as many bytes as a pass reads, and ${more} more`,
    passes: [{ files: [partsOf(ONE, endingAt(2 * MIB + more)), plain(TWO, reading(3))] }, { files: [] }, { files: [] }],
  })),
  {
    name: 'more archives than a pass reads',
    passes: [
      { files: many(22, (index) => packed(`2026/07/01/rollout-${index}.jsonl`, reading(index))) },
      { files: [] },
      { files: [] },
    ],
  },
  {
    name: 'more bytes than a pass reads',
    passes: [
      {
        files: [
          partsOf(ONE, [[reading(1), 1], ...filler(2 * MIB), [reading(2), 1]]),
          partsOf(TWO, [
            [reading(3), 1],
            ['y'.repeat(1024), 3 * 1024],
            [`\n${reading(4)}`, 1],
          ]),
          packed('rollout-3.jsonl', reading(5) + 'z'.repeat(3 * MIB)),
          plain('rollout-4.jsonl', reading(6)),
        ],
      },
      { files: [] },
      { files: [] },
      { files: [] },
      { files: [] },
    ],
  },
  {
    name: 'more readings than an import takes',
    passes: [
      {
        files: [partsOf(ONE, [[brief(1), 9999]]), partsOf(TWO, [[brief(2), 3]]), packed('rollout-3.jsonl', reading(3))],
      },
      { files: [] },
      { files: [packed(ONE.replace('-1', '-0'), `${said('first')}\n${brief(4).repeat(10_002)}`)] },
      { files: [] },
      { files: [] },
    ],
  },
  ...[
    ['a line that is too long', partsOf(ONE, [['x', 32 * MIB + 1]])],
    [
      'a line that is as long as may be',
      partsOf(ONE, [
        ['x', 32 * MIB],
        [`\n${reading(2)}`, 1],
      ]),
    ],
    ['a long line that has not ended', partsOf(ONE, [['x', 32 * MIB]])],
    ['a text that is none', { name: ONE, bytes: `${Buffer.from(reading(1)).toString('hex')}ff0a`, modified: NOW }],
    ['the start of a letter', { name: ONE, bytes: `${Buffer.from(reading(1)).toString('hex')}61c3`, modified: NOW }],
    ['a line in an archive that is too long', packed(ONE, `${reading(1)}${'x'.repeat(32 * MIB + 1)}\n`)],
    ['an archive with a carriage return', packed(ONE, reading(1).replace('\n', '\r\n'))],
    ['an archive with one between its lines', packed(ONE, reading(1).replace('\n', '\r\n') + reading(2).trimEnd())],
    ['an archive with a mark of the order of bytes', packed(ONE, `\ufeff${reading(1)}`)],
    ['an archive that is damaged', { ...packed(ONE, reading(1)), bytes: packed(ONE, reading(1)).bytes.slice(0, -8) }],
    ['an archive of nothing', packed(ONE, '')],
  ].map(([name, file]) => ({
    name,
    passes: [{ files: [file, plain(TWO, reading(7))] }, { files: [] }],
  })),
  {
    name: 'more files than are listed',
    listed: 3,
    passes: [
      {
        files: [
          plain(ONE, reading(1), NOW - 5),
          packed(ONE, reading(1), NOW - 1),
          packed(TWO, reading(2), NOW - 2),
          packed(TWO.replace('14', '13'), reading(3), NOW - 6),
          plain('rollout-3.jsonl', reading(4), NOW - 3),
          packed('rollout-3.jsonl', reading(4), NOW - 7),
          plain('rollout-4.jsonl', reading(5), NOW - 8),
        ],
      },
    ],
  },
  {
    name: 'places that somebody else wrote',
    passes: [
      { files: [plain(ONE, reading(1) + reading(2)), packed(TWO, reading(3) + reading(4))] },
      ...[
        null,
        5,
        [],
        {},
        { offset: '0' },
        { offset: -1 },
        { offset: 0.5 },
        // From its second line on, unless the place is none.
        ...[
          { size: null },
          { mtimeMs: 'x' },
          { mtimeMs: 0 },
          { awaitingAppend: false, decodedBytes: null },
          { awaitingAppend: null },
          { awaitingAppend: true },
          { decodedBytes: 1.5 },
          { more: 'of a later version' },
        ].map((damage) => ({ offset: reading(1).length, ...damage })),
        { offset: 1e6 },
        { offset: reading(1).length, size: 1 },
        { offset: reading(1).length, decodedBytes: undefined },
        { offset: 1, decodedBytes: undefined },
      ].map((place) => ({ files: [], place })),
    ],
  },
];

const FILE_NAMES = [
  '2026/07/14/rollout-a.jsonl',
  '2026/07/14/rollout-b.jsonl',
  '2026/07/15/rollout-a.jsonl',
  'rollout-c.jsonl',
];
const anyRun = (_, index) => {
  const known = new Map();
  let clock = NOW - 10;
  const change = () => {
    const name = pick(FILE_NAMES);
    const before = known.get(name) ?? '';
    clock += below(2);
    const modified = chance(0.05) ? NOW - 36 * DAY : clock;
    const text = pick([
      () => before + anyText(6),
      () => before + anyText(3),
      () => (before + anyText(2)).slice(0, -1 - below(60)),
      () => before,
      () => anyText(4),
      () => before.slice(0, below(before.length + 1)),
    ])();
    known.set(name, text);
    return pick([
      () => [plain(name, text, modified)],
      () => [plain(name, text, modified)],
      () => [plain(name, text, modified), gone(`${name}.zst`)],
      () => [packed(name, text, modified)],
      () => [gone(name), packed(name, text, modified)],
      () => [gone(name)],
    ])();
  };
  return {
    name: `random ${index}`,
    ...(chance(0.2) ? { listed: 1 + below(3) } : {}),
    passes: many(6, () => ({ files: many(below(4), change).flat() })),
  };
};

const ordered = (_, value) =>
  isObject(value)
    ? Object.fromEntries(Object.entries(value).toSorted(([left], [right]) => (left < right ? -1 : 1)))
    : value;
const digestOf = (readings) =>
  createHash('sha256')
    .update(readings.map((made) => `${JSON.stringify(made)}\n`).join(''))
    .digest('hex');
/** Without what the file system of this machine gave to the file. Nobody reads it. */
const anywhere = (place) => (isFilled(place) ? { ...place, dev: 0, ino: 0 } : place);
/** What somebody else makes of the places that the passes before it reached. */
const changedBy = (place, places) =>
  place === undefined
    ? []
    : [...places].map(([name, value]) => [name, isFilled(place) ? { ...value, ...place } : place]);
const writeBelow = (sessions, file) => {
  const target = path.join(sessions, file.name);
  rmSync(target, { force: true });
  if (file.gone) {
    return file;
  }
  mkdirSync(path.dirname(target), { recursive: true });
  const text = file.parts?.map(([part, times]) => part.repeat(times)).join('');
  writeFileSync(target, text ?? Buffer.from(file.bytes, 'hex'));
  // As a date, for a number before 1970 is taken for none.
  utimesSync(target, new Date(file.modified), new Date(file.modified));
  // What the date became, for not every one can be set.
  return { ...file, modified: String(statSync(target, { bigint: true }).mtimeNs) };
};
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isFilled = (value) => isObject(value) && Object.keys(value).length > 0;
const named = (observation, { key, observationIndex }, index, outside) => {
  if (observationIndex !== index) {
    throw new Error('a reading has another name');
  }
  return [outside(key), JSON.stringify(JSON.parse(JSON.stringify(observation), ordered))];
};
const MACHINE = { machineId: 'machine-one', machineLabel: 'Machine one' };
const told = async (run) => {
  const home = mkdtempSync(path.join(tmpdir(), 'codex-limits-'));
  const sessions = path.join(home, '.codex/sessions');
  mkdirSync(sessions, { recursive: true });
  const outside = (text) => text.replaceAll(sessions, '~');
  const places = new Map();
  const passes = [];
  try {
    for (const { files, place } of run.passes) {
      const written = files.map((file) => writeBelow(sessions, file));
      const changes = changedBy(place, places);
      for (const [name, value] of changes) {
        places.set(name, value);
      }
      const changed = Object.fromEntries(changes.map(([name, value]) => [outside(name), anywhere(value)]));
      const asked = [];
      const request = {
        ...MACHINE,
        from: new Date(NOW - 35 * DAY),
        loadCursors: (names) => {
          asked.push(names.map(outside));
          const found = names.filter((name) => places.has(name));
          return Effect.succeed(Object.fromEntries(found.map((name) => [name, places.get(name)])));
        },
        observedAt: new Date(NOW),
      };
      const collected = await Effect.runPromise(
        collectCodexRolloutQuotaBatch(request, run.listed ? { maximumListedFiles: run.listed } : {}).pipe(
          Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home)),
          Effect.result,
        ),
      );
      const pass = { files: written, ...(place === undefined ? {} : { changed }), asked };
      if (collected._tag === 'Failure') {
        passes.push({ ...pass, failed: true });
        continue;
      }
      const { checkpoints, observations, sourceEvents, unlistedFiles } = collected.success;
      for (const { key, value } of checkpoints) {
        places.set(key, JSON.parse(JSON.stringify(value)));
      }
      const readings = observations.map((observation, index) =>
        named(observation, sourceEvents[index], index, outside),
      );
      passes.push({
        ...pass,
        ...(readings.length > 1000 ? { many: [readings.length, digestOf(readings)] } : { readings }),
        places: checkpoints.map(({ key, value }) => [outside(key), JSON.stringify(anywhere(value))]),
        unlisted: unlistedFiles,
      });
    }
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
  return { name: run.name, ...(run.listed ? { listed: run.listed } : {}), passes };
};

const isOther = process.argv.length > 2;
const runs = [];
for (const run of [...(isOther ? [] : FIXED), ...many(Number(count), anyRun.bind(null, null))]) {
  runs.push(await told(run));
}
const heading = JSON.stringify({ time_zone: TIME_ZONE, from: new Date(NOW - 35 * DAY).toISOString(), ...MACHINE });
const golden = `{"heading":${heading},"runs":[\n${runs.map((run) => JSON.stringify(run)).join(',\n')}\n]}\n`;
await (isOther ? Bun.write(Bun.stdout, golden) : Bun.write(path.join(import.meta.dir, 'codex-limits.json'), golden));
