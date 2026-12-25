import { zstdCompressSync } from 'node:zlib';
import type { JsonValue } from '../digest';
import { type Observation, recordOf, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { EARLIER_REVISIONS } from '../replay/store-content';
import type { Fixture } from '../sandbox/fixture';
import {
  agedReading,
  asking,
  BEFORE,
  filled,
  INSTANT_LINES,
  INSTANTS,
  instant,
  minute,
  noted,
  ODD_LINES,
  PRIVATE_TEXTS,
  packedNoted,
  reading,
  SILENT_LINES,
  VARIANTS,
  VARIED_LINES,
} from './codex-quota-readings';
import { ALL_SOURCES, asking as askingEngine, sourceStateIn, warningsIn } from './collections';
import { answersOf, listIn, pick, type Row, rowsOf } from './projections';
import { sharedCases } from './shared-cases';
import { codexTool, MACHINE, machineFiles } from './synthetic';
import { linesOf, rolloutFile, rolloutPath } from './synthetic-codex';
import { insert } from './synthetic-database';

type Files = Fixture['files'];

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** How far back a reading is worth something, and from when on one of each hour is enough. */
const WINDOW_MS = 35 * DAY_MS;
const WHOLE_MS = 30 * DAY_MS;
/** What one collection reads, at the most, and then the rest of the archive or of the line it is at. */
const BYTES_OF_A_POLL = 2 * 1024 * 1024;
const ROLLOUTS_OF_A_POLL = 20;

const FIRST_MS = Date.UTC(2026, 6, 15, 10, 0, 0, 250);
const GROWN_MS = FIRST_MS + 3 * MINUTE_MS;
const DAMAGED_MS = GROWN_MS + 3 * MINUTE_MS;
const LONG_MS = DAMAGED_MS + 3 * MINUTE_MS;
/** Somebody set the clock back, and Codex has answered since. */
const REST_MS = LONG_MS - MINUTE_MS;
const MIXED_MS = LONG_MS + 3 * MINUTE_MS;
/** And once more. */
const LATER_MS = MIXED_MS - MINUTE_MS;
const HALF_MS = LATER_MS + 10_000;
const NOTHING_MS = HALF_MS + 10_000;
const CUT_MS = MIXED_MS + 3 * MINUTE_MS;
const OFF_MS = CUT_MS + MINUTE_MS;

const SOURCE = 'codex.usage-limits';
const FEED = { arguments: ['quota', '--stored', '--json'], kind: 'cli' } as const;
const polling = (sequence: number) => askingEngine(sequence, { command: 'collect-fresh-quota' });

const bytesFile = (place: string, bytes: Uint8Array, how: Omit<Files[string], 'content' | 'encoding'>): Files => ({
  [place]: { ...how, content: Buffer.from(bytes).toString('base64'), encoding: 'base64' },
});
const packed = (content: string): Uint8Array => zstdCompressSync(Buffer.from(content));
const packedFile = (place: string, content: string, modifiedAt: string): Files =>
  bytesFile(`${place}.zst`, packed(content), { modifiedAt });

const placeOf = (day: number, index: number): string =>
  rolloutPath(
    `2026-07-${String(day).padStart(2, '0')}T08:00:00.000Z`,
    `50000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  );
const together = (files: readonly Files[]): Files => Object.assign({}, ...files);
const bytesOf = (lines: readonly string[]): number => Buffer.byteLength(linesOf(lines));

const AT = minute(0);
const VARIED = placeOf(1, 1);

/** The odd ones, then the silent ones, each before one that is a reading. */
const SILENT = placeOf(1, 2);
const SILENT_ALL = [
  ...ODD_LINES,
  ...SILENT_LINES.flatMap((line, index) => {
    const used = ODD_LINES.length + index + 1;
    return [line, reading(minute(used), used)];
  }),
];
const SILENT_USED = [
  ...ODD_LINES.map((_, index) => index + 1),
  ...SILENT_LINES.flatMap((_, index) => [null, ODD_LINES.length + index + 1]),
];

const OLDEST = placeOf(2, 3);
const UNTOUCHED = placeOf(2, 4);
const JUST_TOUCHED = placeOf(2, 5);
/** So many minutes before the start of the engine that collects next, or after, one of each hour becomes enough. */
const agedBy = (minutes: number): string => instant(GROWN_MS - WHOLE_MS + minutes * MINUTE_MS);
const OLDEST_LINES = [
  agedReading(instant(FIRST_MS - WINDOW_MS - 1), 1),
  agedReading(instant(FIRST_MS - WINDOW_MS), 2),
  ...[0, 10, 70, 80].map((minutes, index) =>
    agedReading(instant(FIRST_MS - 34 * DAY_MS + minutes * MINUTE_MS), index + 3),
  ),
  agedReading(agedBy(-2), 7),
  agedReading(instant(GROWN_MS - WHOLE_MS - 1), 8),
  agedReading(agedBy(0), 9),
];
const AGED: Files = {
  ...rolloutFile(OLDEST, linesOf(OLDEST_LINES), AT),
  // What it holds is young enough, but nobody wrote to it for longer.
  ...rolloutFile(UNTOUCHED, linesOf([agedReading(minute(-60), 3)]), instant(FIRST_MS - WINDOW_MS - 1)),
  ...rolloutFile(JUST_TOUCHED, linesOf([agedReading(minute(-59), 4)]), instant(FIRST_MS - WINDOW_MS)),
};

/**
 * Readings that say the same, in one rollout and in the next one. Such a one is stored with the latest one, unless that
 * one is half an hour old: the latest by its instant, not the last that was written.
 */
const MERGED = [placeOf(2, 6), placeOf(2, 7)] as const;
const MERGED_LINES = [
  [
    reading(minute(40), 40),
    reading(instant(Date.parse(minute(70)) - 1), 40),
    reading(minute(70), 40),
    reading(minute(70), 41),
    reading(minute(70), 41),
  ],
  [
    reading(minute(70), 41),
    reading(minute(69), 9),
    reading(minute(10), 41),
    reading(minute(71), 0),
    reading(minute(72), 0).replace('"used_percent":0', '"used_percent":-0'),
  ],
] as const;

/** Rollouts that Codex still writes: one ends with a line, others within a line, within a letter, before the end. */
const ENDED = placeOf(3, 11);
const WITHIN_A_LINE = placeOf(3, 12);
const WITHIN_A_LETTER = placeOf(3, 13);
const WITHOUT_ITS_END = placeOf(3, 14);
const GROWING = [reading(minute(-20), 21), noted(minute(-19), 22), noted(minute(-18), 23), reading(minute(-17), 24)];
const GROWING_BYTES = Buffer.from(linesOf(GROWING));
const TWO = bytesOf(GROWING.slice(0, 2));
const ENDS = [
  [ENDED, TWO],
  [WITHIN_A_LINE, TWO + 100],
  [WITHIN_A_LETTER, GROWING_BYTES.indexOf('é', TWO) + 1],
  [WITHOUT_ITS_END, bytesOf(GROWING.slice(0, 3)) - 1],
] as const;

/** Three that something wrote anew. */
const SHORTER = placeOf(4, 15);
const AS_LONG = placeOf(4, 16);
const LONGER = placeOf(4, 17);
const OLD_CONTENT = [reading(minute(-40), 31), reading(minute(-39), 32), reading(minute(-38), 33)];
const NEW_SHORT = [noted(minute(-37), 41), reading(minute(-36), 42)];
const NEW_LONG = [noted(minute(-35), 43), noted(minute(-34), 44), noted(minute(-33), 45), reading(minute(-32), 46)];

/** Compressed ones: known before, beside its plain form, never known, and one whose last line has no end. */
const PACKED = placeOf(5, 18);
const BESIDE = placeOf(5, 19);
const ARCHIVED = placeOf(5, 20);
const ARCHIVED_LINES = [packedNoted(minute(-45), 56), packedNoted(minute(-44), 57)];
const PACKED_LINES = [packedNoted(minute(-50), 51), packedNoted(minute(-49), 52), packedNoted(minute(-48), 53)];

/** Two of the same instant. */
const EQUAL = [placeOf(6, 21), placeOf(6, 22)] as const;
const EQUAL_AT = instant(FIRST_MS - MINUTE_MS);
/** Newer than what Codex says itself, which has no fraction of a second. */
const NEWER = placeOf(6, 23);

/** Enough others that one collection does not read them all. `UNTOUCHED` is not read and does not count. */
const READ_BEFORE_OTHERS = 18;
const OTHERS = Array.from({ length: ROLLOUTS_OF_A_POLL - READ_BEFORE_OTHERS + 2 }, (_, index) =>
  placeOf(7, 30 + index),
);
const OTHER_LINES = OTHERS.map((_, index) => [reading(minute(25 + index), 70 + index)]);

const DAMAGED = placeOf(8, 40);
const BEFORE_DAMAGED = placeOf(8, 39);
/** Longer than what a collection reads. */
const LONG = placeOf(9, 41);
const LONG_LINE = placeOf(9, 42);
const LAST = placeOf(9, 43);
const LONG_LINES = [
  reading(minute(41), 61),
  filled(BYTES_OF_A_POLL - 2000),
  reading(minute(42), 62),
  filled(1200),
  // Where all of the bytes were read already, and `BEFORE_DAMAGED` had some of them.
  reading(minute(43), 63),
];
const LONG_LINE_LINES = [filled(BYTES_OF_A_POLL + 1000), reading(minute(44), 65)];

const FIRST: Files = {
  ...rolloutFile(VARIED, linesOf(VARIED_LINES), AT),
  ...rolloutFile(SILENT, linesOf(SILENT_ALL), AT),
  ...AGED,
  ...together(MERGED.map((place, index) => rolloutFile(place, linesOf(MERGED_LINES[index] ?? []), AT))),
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
  ...together(OTHERS.map((place, index) => rolloutFile(place, linesOf(OTHER_LINES[index] ?? []), AT))),
};

const GROWN_AT = instant(FIRST_MS + MINUTE_MS);
const GROWN: Files = {
  // Codex goes on in the same files. Nothing but its length tells that the last one did.
  ...together(
    ENDS.map(([place, end]) =>
      bytesFile(place, GROWING_BYTES.subarray(end), {
        appended: true,
        modifiedAt: place === WITHOUT_ITS_END ? AT : GROWN_AT,
      }),
    ),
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

/** One of another name below no day, one whose date is not known, and one that has nothing in it yet. */
const NAMED = '.codex/sessions/1.jsonl';
const UNDATED = placeOf(10, 50);
const EMPTY = placeOf(10, 51);
const DATED = placeOf(10, 52);
const NAMED_LINES = [reading(minute(46), 25)];
const UNDATED_LINES = [reading(minute(47), 26)];

/** One in two directories: the first one is read, and the other one only once that is gone. */
const COPY = placeOf(10, 53);
const OTHER_COPY = COPY.replace('/07/10/', '/07/11/');
const COPY_LINES = [reading(minute(48), 27)];
/** What Codex put away is not read, whether it was known before or not. */
const PUT_AWAY = ENDED.replace(/^\.codex\/sessions\/.*\//, '.codex/archived_sessions/');

/** One that shrinks to between where it was read to and where it ended, and two archives that are written again. */
const SHRUNK = placeOf(10, 54);
const REPACKED = placeOf(10, 55);
const TOUCHED = placeOf(10, 56);
const LONG_TAIL = filled(4000).slice(0, 2000);
const SHRUNK_LINES = [reading(minute(49), 28)];
/** Its first line is empty here too, and nobody reads again what lies before the place where it goes on. */
const SHRUNK_ANEW = ['', reading(minute(50), 29), reading(minute(51), 30)];
const REPACKED_LINES = [reading(minute(52), 34)];
/** Its first line is empty, so its reading begins at another byte. */
const REPACKED_ANEW = ['', reading(minute(53), 35)];
const TOUCHED_LINES = [reading(minute(54), 36)];

/** Where another version, or somebody, left it: with a word more and two less, half read, no JSON, and no place. */
const LEFT = { half: placeOf(12, 57), packed: placeOf(12, 58), torn: placeOf(12, 59), unknown: placeOf(12, 60) };
const LEFT_LINES = {
  half: [reading(minute(55), 37), reading(minute(56), 38)],
  packed: [reading(minute(57), 39), reading(minute(58), 47)],
  torn: [reading(minute(59), 49)],
  unknown: [reading(minute(60), 67)],
};
const LEFT_AT = instant(LONG_MS);
const halfRead = (lines: readonly string[], size: number): JsonValue => ({
  mtimeMs: Date.parse(LEFT_AT),
  offset: bytesOf(lines.slice(0, 1)),
  size,
});
const LEFT_PLACES = {
  half: JSON.stringify({ ...(halfRead(LEFT_LINES.half, bytesOf(LEFT_LINES.half)) as Row), version: 2 }),
  packed: JSON.stringify(halfRead(LEFT_LINES.packed, packed(linesOf(LEFT_LINES.packed)).length)),
  torn: '{"offset":',
  unknown: '{"read":1}',
};
const LEFT_NAMES = ['half', 'packed', 'torn', 'unknown'] as const;
const LEFT_BEHIND = {
  file: '<home>/.config/ai-usage/usage-store.sqlite',
  modifiedAt: LEFT_AT,
  statements: LEFT_NAMES.map((name) =>
    insert('provider_quota_source_state', {
      cursor_json: LEFT_PLACES[name],
      cursor_key: `<home>/${LEFT[name]}${name === 'packed' ? '.zst' : ''}`,
      machine_id: MACHINE.id,
      provider_key: 'codex',
      source_key: 'codex-rollout',
      updated_at: LEFT_AT,
    }),
  ).join('\n'),
};

/** Of the very second that Codex gives its answer, and confirmed a quarter of a second later. */
const CONFIRMED = placeOf(12, 61);
const ANSWERED_AT = '2026-07-15T10:12:00.000Z';
/** Small, but longer than what a collection reads once it is read. */
const LARGE_ARCHIVE = placeOf(13, 62);
const AFTER_LARGE = placeOf(13, 63);
const LARGE_LINES = [filled(BYTES_OF_A_POLL), reading(minute(61), 68)];
const AFTER_LARGE_LINES = [reading(minute(62), 69)];

const MIXED: Files = {
  ...rolloutFile(NAMED, linesOf(NAMED_LINES), LEFT_AT),
  ...rolloutFile(UNDATED, linesOf(UNDATED_LINES), instant(0)),
  ...rolloutFile(EMPTY, '', LEFT_AT),
  ...rolloutFile(DATED, linesOf(INSTANT_LINES), LEFT_AT),
  ...rolloutFile(COPY, linesOf(COPY_LINES), LEFT_AT),
  ...rolloutFile(OTHER_COPY, linesOf(COPY_LINES), LEFT_AT),
  ...rolloutFile(SHRUNK, `${linesOf(SHRUNK_LINES)}${LONG_TAIL}`, LEFT_AT),
  ...packedFile(REPACKED, linesOf(REPACKED_LINES), LEFT_AT),
  ...packedFile(TOUCHED, linesOf(TOUCHED_LINES), LEFT_AT),
  ...rolloutFile(LEFT.half, linesOf(LEFT_LINES.half), LEFT_AT),
  ...packedFile(LEFT.packed, linesOf(LEFT_LINES.packed), LEFT_AT),
  ...rolloutFile(LEFT.torn, linesOf(LEFT_LINES.torn), LEFT_AT),
  ...rolloutFile(LEFT.unknown, linesOf(LEFT_LINES.unknown), LEFT_AT),
  ...rolloutFile(CONFIRMED, linesOf([reading(ANSWERED_AT, 50)]), LEFT_AT),
  ...packedFile(LARGE_ARCHIVE, linesOf(LARGE_LINES), LEFT_AT),
  ...rolloutFile(AFTER_LARGE, linesOf(AFTER_LARGE_LINES), LEFT_AT),
};
const LATER_AT = instant(MIXED_MS);
const LATER: Files = {
  ...bytesFile(CONFIRMED, Buffer.from(linesOf([reading(instant(MIXED_MS), 50)])), {
    appended: true,
    modifiedAt: LATER_AT,
  }),
  ...rolloutFile(PUT_AWAY, linesOf(GROWING), GROWN_AT),
  ...rolloutFile(SHRUNK, linesOf(SHRUNK_ANEW), LATER_AT),
  ...packedFile(REPACKED, linesOf(REPACKED_ANEW), LATER_AT),
  ...packedFile(TOUCHED, linesOf(TOUCHED_LINES), LATER_AT),
};

/** Codex has written all of a reading but its end. */
const HALF_LINES = [reading(minute(63), 74)];
const HALF: Files = rolloutFile(EMPTY, linesOf(HALF_LINES).slice(0, -1), LATER_AT);

/** An archive that was not written to its end. */
const CUT = placeOf(13, 64);
const AFTER_CUT = placeOf(13, 65);
const CUT_SHORT: Files = {
  ...bytesFile(`${CUT}.zst`, packed(linesOf([reading(minute(64), 75), reading(minute(65), 76)])).subarray(0, -3), {
    modifiedAt: LATER_AT,
  }),
  ...rolloutFile(AFTER_CUT, linesOf([reading(minute(66), 77)]), LATER_AT),
};

/** Exactly what a collection reads, before all others, and it ends with a reading. */
const EXACT = placeOf(1, 0);
const EXACT_READING = reading(minute(67), 78);
const EXACT_LINES = [filled(BYTES_OF_A_POLL - bytesOf([EXACT_READING]) - 1), EXACT_READING];
const POLICY = '.config/ai-usage/config.json';
const policy = (content: JsonValue): Files => ({ [POLICY]: { content: `${JSON.stringify(content)}\n` } });

const ROLLOUT_KEY = 'codex-rollout';
const fromRollouts = (observation: Observation, action: string, table: string): Row[] =>
  rowsOf(observation, action, table).filter((row) => row.source_key === ROLLOUT_KEY);

/** The observation that each reading of a rollout is stored with, by where its line starts. */
const eventsOf = (observation: Observation, action: string, place: string): ReadonlyMap<number, Row> => {
  const observations = new Map(rowsOf(observation, action, 'provider_quota_observations').map((row) => [row.id, row]));
  const found = fromRollouts(observation, action, 'provider_quota_source_events').flatMap((row) => {
    const [, offset] = String(row.source_event_key).split(`${place}:`);
    const stored = observations.get(row.observation_id ?? null);
    return offset === undefined || stored === undefined ? [] : [[Number(offset), stored] as const];
  });
  return new Map(found.sort(([one], [other]) => one - other));
};

const windowsOf = (observation: Observation, action: string, stored: Row): Row[] =>
  rowsOf(observation, action, 'provider_quota_windows').filter((row) => row.observation_id === stored.id);
const usedIn = (observation: Observation, action: string, stored: Row): JsonValue =>
  windowsOf(observation, action, stored).find((row) => row.provider_window_id === 'primary')?.used_percent ?? null;

/** How far a rollout was read, in each form of it that is known. */
const readTo = (observation: Observation, action: string, place: string): JsonValue[] =>
  fromRollouts(observation, action, 'provider_quota_source_state')
    .filter((row) => String(row.cursor_key).includes(place))
    .map((row) => valueAt(row, ['cursor_json', 'json', 'offset']) ?? null);

/** What is stored of a rollout: its readings by where their lines start, and how far it was read. */
const storedOf = (observation: Observation, action: string, place: string): JsonValue => ({
  readings: Object.fromEntries(
    [...eventsOf(observation, action, place)].map(([at, stored]) => [at, usedIn(observation, action, stored)]),
  ),
  readTo: readTo(observation, action, place),
});
const storedOfAll = (observation: Observation, action: string, places: readonly string[]): JsonValue[] =>
  places.map((place) => storedOf(observation, action, place));

const startOf = (lines: readonly string[], index: number): number => bytesOf(lines.slice(0, index));
/** The readings that a rollout of these lines should have, by where the lines start. */
const readingsAt = (lines: readonly string[], used: readonly (number | null)[]): Row =>
  Object.fromEntries(used.flatMap((share, index) => (share === null ? [] : [[startOf(lines, index), share]])));
const NOT_READ = { readTo: [], readings: {} };
const readWhole = (lines: readonly string[], used: readonly (number | null)[]): JsonValue => ({
  readTo: [bytesOf(lines)],
  readings: readingsAt(lines, used),
});

const flat = (observation: Observation, action: string, stored: Row): Row => ({
  plan: stored.plan ?? null,
  state: stored.state ?? null,
  ...Object.fromEntries(
    windowsOf(observation, action, stored).flatMap(({ observation_id: _, provider_window_id: id, ...window }) =>
      Object.entries(window).map(([column, value]) => [`${id}.${column}`, value ?? null]),
    ),
  ),
});

const variantsIn = (observation: Observation): JsonValue => {
  const events = eventsOf(observation, 'first', VARIED);
  const storedAt = (line: number): Row | undefined => events.get(startOf(VARIED_LINES, line));
  return Object.fromEntries(
    VARIANTS.map(([name], index) => {
      const [before, stored] = [storedAt(index * 2), storedAt(index * 2 + 1)];
      if (before === undefined || stored === undefined) {
        return [name, 'no reading'];
      }
      if (before.id === stored.id) {
        return [name, BEFORE];
      }
      const [plain, variant] = [flat(observation, 'first', before), flat(observation, 'first', stored)];
      const columns = [...new Set([...Object.keys(plain), ...Object.keys(variant)])];
      return [
        name,
        pick(
          variant,
          columns.filter((column) => variant[column] !== plain[column]),
        ),
      ];
    }),
  );
};

/** The readings of these rollouts in the order in which they are stored: with which observation, and from when to when. */
const mergedIn = (observation: Observation, places: readonly string[]): JsonValue => {
  const events = places.flatMap((place) => [...eventsOf(observation, 'first', place).values()]);
  const ids = [...new Set(events.map(({ id }) => id))];
  return events.map((stored) => ({
    from: stored.first_observed_at ?? null,
    observation: ids.indexOf(stored.id) + 1,
    to: stored.last_observed_at ?? null,
    used: usedIn(observation, 'first', stored),
  }));
};

const LIVE = codexTool(80, '2026-07-15T13:00:00.000Z');
const LIMITS_METHOD = 'account/rateLimits/read';
const ANSWER = LIVE.results[LIMITS_METHOD] ?? null;
/** Codex says nothing of use at first and the sixth time, and answers otherwise. */
const CODEX = { ...LIVE, turns: { [LIMITS_METHOD]: [null, ANSWER, ANSWER, ANSWER, ANSWER, null, ANSWER] } };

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
const shownIn = (observation: Observation, action: string): JsonValue =>
  listIn(recordOf(observation, action).result, ['stdout', 'providers']).map((provider) => ({
    at: provider.generatedAt ?? null,
    source: provider.source ?? null,
    used: valueAt(provider, ['windows', 0, 'usedPercent']) ?? null,
  }));
const generationIn = (observation: Observation, action: string): number =>
  Number(rowsOf(observation, action, 'usage_store_metadata').find(({ key }) => key === 'generation')?.value);

/** What a case finds after each of these actions. */
const after = (actions: readonly string[], tell: (action: string) => JsonValue): JsonValue =>
  Object.fromEntries(actions.map((action) => [action, tell(action)]));

const PLACES = {
  anew: [SHORTER, AS_LONG, LONGER],
  compressed: [PACKED, BESIDE, ARCHIVED],
  copies: [COPY, OTHER_COPY],
  growing: [ENDED, WITHIN_A_LINE, WITHIN_A_LETTER, WITHOUT_ITS_END],
  long: [LONG, LONG_LINE, LAST],
  old: [OLDEST, UNTOUCHED, JUST_TOUCHED],
  rewritten: [SHRUNK, REPACKED, TOUCHED],
} as const;

const OLD_READINGS = readingsAt(OLD_CONTENT, [31, 32, 33]);
const TWO_OF_GROWING = readWhole(GROWING.slice(0, 2), [21, 22]);
const OLDEST_READ = [null, 2, 3, 4, 5, 6, 7, 8, 9];
const NO_NUMBER = 'provider-warning: no number';
/** From the instant of one reading to the last answer. The latest one from before is told as well. */
const HISTORY = { from: minute(69), to: instant(MIXED_MS) };
const historyIn = (observation: Observation): JsonValue => {
  const answer = answersOf(observation, 'history')[0]?.value ?? null;
  return {
    latest: listIn(answer, ['latest']).map(({ source }) => source ?? null),
    points: listIn(answer, ['points'])
      .filter(({ group }) => group === '5h')
      .map((point) => [point.firstObservedAt, point.lastObservedAt, point.usedPercent] as JsonValue),
  };
};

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
      expected: Object.fromEntries(INSTANTS.map(([name, , stored]) => [name, stored])),
      id: 'collection.codex-quotas/when-a-reading-was',
      project: (observation) => {
        const events = eventsOf(observation, 'mixed', DATED);
        return Object.fromEntries(
          INSTANTS.map(([name], index) => [
            name,
            events.get(startOf(INSTANT_LINES, index))?.first_observed_at ?? 'no reading',
          ]),
        );
      },
    },
    {
      expected: [],
      id: 'collection.codex-quotas/what-was-asked-is-not-repeated',
      project: ({ actions }) =>
        actions.flatMap(({ betrays = [], name }) => betrays.map((where) => ({ action: name, where }))),
    },
    {
      expected: readWhole(SILENT_ALL, SILENT_USED),
      id: 'collection.codex-quotas/lines-without-a-reading',
      project: (observation) => storedOf(observation, 'first', SILENT),
    },
    {
      expected: [
        { from: minute(40), observation: 1, to: instant(Date.parse(minute(70)) - 1), used: 40 },
        { from: minute(40), observation: 1, to: instant(Date.parse(minute(70)) - 1), used: 40 },
        { from: minute(70), observation: 2, to: minute(70), used: 40 },
        { from: minute(70), observation: 3, to: minute(70), used: 41 },
        { from: minute(70), observation: 3, to: minute(70), used: 41 },
        { from: minute(70), observation: 3, to: minute(70), used: 41 },
        { from: minute(69), observation: 4, to: minute(69), used: 9 },
        // An hour older than the one it confirms, and later than the last one that was stored.
        { from: minute(70), observation: 3, to: minute(70), used: 41 },
        { from: minute(71), observation: 5, to: minute(72), used: 0 },
        { from: minute(71), observation: 5, to: minute(72), used: 0 },
      ],
      id: 'collection.codex-quotas/readings-that-say-the-same',
      project: (observation) => mergedIn(observation, MERGED),
    },
    {
      expected: [readWhole(OLDEST_LINES, OLDEST_READ), NOT_READ, readWhole([agedReading(minute(-59), 4)], [4])],
      id: 'collection.codex-quotas/as-old-as-is-read',
      project: (observation) => storedOfAll(observation, 'first', PLACES.old),
    },
    {
      // One after 30 days counts as before, and is one of its hour as soon as it is a millisecond older.
      expected: {
        damaged: readWhole(OLDEST_LINES, [null, 2, 3, null, 5, null, 7, null, null]),
        grown: readWhole(OLDEST_LINES, [null, 2, 3, null, 5, null, 7, null, 9]),
      },
      id: 'collection.codex-quotas/one-old-reading-of-each-hour-is-kept',
      project: (observation) => after(['damaged', 'grown'], (action) => storedOf(observation, action, OLDEST)),
    },
    {
      expected: {
        first: PLACES.growing.map(() => TWO_OF_GROWING),
        grown: PLACES.growing.map(() => readWhole(GROWING, [21, 22, 23, 24])),
      },
      id: 'collection.codex-quotas/growing-rollout',
      project: (observation) => after(['first', 'grown'], (action) => storedOfAll(observation, action, PLACES.growing)),
    },
    {
      // A reading that is where another one was counts as that one, and what was read is not looked at again.
      expected: {
        grown: [
          { readTo: [bytesOf(NEW_SHORT)], readings: { ...OLD_READINGS, [startOf(NEW_SHORT, 1)]: 42 } },
          { readTo: [bytesOf(OLD_CONTENT)], readings: OLD_READINGS },
          { readTo: [bytesOf(NEW_LONG)], readings: { ...OLD_READINGS, [startOf(NEW_LONG, 3)]: 46 } },
        ],
        later: [
          { readTo: [bytesOf(SHRUNK_ANEW)], readings: { 0: 28, [startOf(SHRUNK_ANEW, 2)]: 30 } },
          { readTo: [bytesOf(REPACKED_ANEW)], readings: { 0: 34, 1: 35 } },
          readWhole(TOUCHED_LINES, [36]),
        ],
        mixed: [readWhole(SHRUNK_LINES, [28]), readWhole(REPACKED_LINES, [34]), readWhole(TOUCHED_LINES, [36])],
      },
      id: 'collection.codex-quotas/rollout-written-anew',
      project: (observation) => ({
        grown: storedOfAll(observation, 'grown', PLACES.anew),
        later: storedOfAll(observation, 'later', PLACES.rewritten),
        mixed: storedOfAll(observation, 'mixed', PLACES.rewritten),
      }),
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
        // It ends its line with nothing but the end of a line, and has another reading where one was.
        copies: {
          later: [readWhole(COPY_LINES, [27]), readWhole(COPY_LINES, [27])],
          mixed: [readWhole(COPY_LINES, [27]), NOT_READ],
        },
        empty: { readTo: [0], readings: {} },
        named: readWhole(NAMED_LINES, [25]),
        putAway: NOT_READ,
        undated: readWhole(UNDATED_LINES, [26]),
      },
      id: 'collection.codex-quotas/which-rollouts-are-read',
      project: (observation) => ({
        copies: after(['later', 'mixed'], (action) => storedOfAll(observation, action, PLACES.copies)),
        empty: storedOf(observation, 'mixed', EMPTY),
        named: storedOf(observation, 'mixed', NAMED),
        putAway: storedOf(observation, 'later', PUT_AWAY),
        undated: storedOf(observation, 'mixed', UNDATED),
      }),
    },
    {
      // The first two say where to go on, and the other two nothing.
      expected: {
        read: {
          half: { readTo: [bytesOf(LEFT_LINES.half)], readings: { [startOf(LEFT_LINES.half, 1)]: 38 } },
          packed: { readTo: [bytesOf(LEFT_LINES.packed)], readings: { [startOf(LEFT_LINES.packed, 1)]: 47 } },
          torn: readWhole(LEFT_LINES.torn, [49]),
          unknown: readWhole(LEFT_LINES.unknown, [67]),
        },
        warnings: [NO_NUMBER],
      },
      id: 'collection.codex-quotas/place-that-another-version-left',
      project: (observation) => ({
        read: Object.fromEntries(LEFT_NAMES.map((name) => [name, storedOf(observation, 'mixed', LEFT[name])])),
        warnings: warningsIn(observation, 'mixed', SOURCE, ALL_SOURCES),
      }),
    },
    {
      expected: {
        cut: { readings: [NOT_READ, NOT_READ], warnings: [NO_NUMBER, NO_NUMBER] },
        damaged: { readings: [NOT_READ, NOT_READ], warnings: [NO_NUMBER] },
        long: { readings: [readWhole([reading(minute(40), 60)], [60]), NOT_READ], warnings: [] },
      },
      id: 'collection.codex-quotas/archive-that-cannot-be-read',
      project: (observation) =>
        after(['cut', 'damaged', 'long'], (action) => ({
          readings: storedOfAll(observation, action, action === 'cut' ? [CUT, AFTER_CUT] : [BEFORE_DAMAGED, DAMAGED]),
          warnings: warningsIn(observation, action, SOURCE, ALL_SOURCES),
        })),
    },
    {
      expected: {
        first: OTHER_LINES.map((lines, index) =>
          index < OTHERS.length - 2 ? readWhole(lines, [70 + index]) : NOT_READ,
        ),
        grown: OTHER_LINES.map((lines, index) => readWhole(lines, [70 + index])),
      },
      id: 'collection.codex-quotas/twenty-rollouts-at-a-time',
      project: (observation) => after(['first', 'grown'], (action) => storedOfAll(observation, action, OTHERS)),
    },
    {
      expected: {
        archive: {
          later: [readWhole(LARGE_LINES, [null, 68]), readWhole(AFTER_LARGE_LINES, [69])],
          mixed: [readWhole(LARGE_LINES, [null, 68]), NOT_READ],
        },
        long: [
          { readTo: [startOf(LONG_LINES, 3)], readings: readingsAt(LONG_LINES, [61, null, 62]) },
          NOT_READ,
          NOT_READ,
        ],
        mixed: [
          readWhole(LONG_LINES, [61, null, 62, null, 63]),
          readWhole(LONG_LINE_LINES, [null, 65]),
          readWhole([reading(minute(45), 66)], [66]),
        ],
        // All of the bytes to the last one: the end of the other rollout is there, and is not read any more.
        on: [readWhole(EXACT_LINES, [null, 78]), { readTo: [0], readings: {} }],
        rest: [
          readWhole(LONG_LINES, [61, null, 62, null, 63]),
          { readTo: [startOf(LONG_LINE_LINES, 1)], readings: {} },
          NOT_READ,
        ],
      },
      id: 'collection.codex-quotas/two-mebibytes-at-a-time',
      project: (observation) => ({
        ...(after(['long', 'mixed', 'rest'], (action) => storedOfAll(observation, action, PLACES.long)) as Row),
        archive: after(['later', 'mixed'], (action) => storedOfAll(observation, action, [LARGE_ARCHIVE, AFTER_LARGE])),
        on: storedOfAll(observation, 'on', [EXACT, EMPTY]),
      }),
    },
    {
      // The store has news of a place that moved, and none of a line that still waits for its end.
      expected: { half: { news: 1, stored: { readTo: [0], readings: {} } }, nothing: 'unchanged' },
      id: 'collection.codex-quotas/nothing-new-changes-nothing',
      project: (observation) => ({
        half: {
          news: generationIn(observation, 'half') - generationIn(observation, 'later'),
          stored: storedOf(observation, 'half', EMPTY),
        },
        nothing: recordOf(observation, 'nothing').stored,
      }),
    },
    {
      // Its last answer decides when it is asked again, also when it gave none since. The histories are read each time.
      expected: {
        cut: { answeredAt: instant(MIXED_MS), asked: 1, askedAt: instant(CUT_MS), warnings: [NO_NUMBER, NO_NUMBER] },
        first: { answeredAt: null, asked: 1, askedAt: instant(FIRST_MS), warnings: [NO_NUMBER] },
        grown: { answeredAt: instant(GROWN_MS), asked: 1, askedAt: instant(GROWN_MS), warnings: [] },
        on: { answeredAt: instant(MIXED_MS), asked: 1, askedAt: instant(MIXED_MS), warnings: [] },
        rest: { answeredAt: instant(LONG_MS), asked: 0, askedAt: instant(LONG_MS), warnings: [] },
      },
      id: 'collection.codex-quotas/when-codex-is-asked',
      project: (observation) =>
        after(['cut', 'first', 'grown', 'on', 'rest'], (action) => askedIn(observation, action)),
    },
    {
      // The last reading is shown until Codex answers, and then only one that is newer than its answer, beside it.
      expected: {
        'shown-at-one-instant': [{ at: ANSWERED_AT, source: 'live-api', used: 80 }],
        'shown-confirmed': [
          { at: ANSWERED_AT, source: 'live-api', used: 80 },
          { at: instant(MIXED_MS), source: 'local-history', used: 50 },
        ],
        'shown-with-answer': [
          { at: '2026-07-15T10:03:00.000Z', source: 'live-api', used: 80 },
          { at: instant(GROWN_MS), source: 'local-history', used: 48 },
        ],
        'shown-without-answer': [{ at: EQUAL_AT, source: 'local-history', used: 59 }],
      },
      id: 'collection.codex-quotas/codex-itself-comes-first',
      project: (observation) =>
        after(['shown-at-one-instant', 'shown-confirmed', 'shown-with-answer', 'shown-without-answer'], (action) =>
          shownIn(observation, action),
        ),
    },
    {
      // While it is switched off, nobody asks Codex and nothing is read. The next one after it reads what was missed.
      expected: {
        off: { asked: 0, news: 0, outcome: 'not-run', reason: 'policy-disabled', stored: NOT_READ },
        on: { asked: 1, outcome: 'success', stored: readWhole(EXACT_LINES, [null, 78]) },
      },
      id: 'collection.codex-quotas/switched-off-and-on-again',
      project: (observation) => ({
        off: {
          asked: recordOf(observation, 'off').calls.length,
          news: generationIn(observation, 'off') - generationIn(observation, 'cut'),
          ...pick(sourceStateIn(observation, 'off', SOURCE, ALL_SOURCES), ['outcome', 'reason']),
          stored: storedOf(observation, 'off', EXACT),
        },
        on: {
          asked: recordOf(observation, 'on').calls.length,
          ...pick(sourceStateIn(observation, 'on', SOURCE, ALL_SOURCES), ['outcome']),
          stored: storedOf(observation, 'on', EXACT),
        },
      }),
    },
    {
      expected: {
        latest: ['live-api', 'local-history'],
        points: [
          [minute(67), minute(67), 78],
          [minute(69), minute(69), 9],
          [minute(70), minute(70), 40],
          [minute(70), minute(70), 41],
          [minute(71), minute(72), 0],
          [EQUAL_AT, EQUAL_AT, 58],
          [EQUAL_AT, EQUAL_AT, 59],
          ['2026-07-15T10:03:00.000Z', ANSWERED_AT, 80],
          [instant(GROWN_MS), instant(GROWN_MS), 48],
          [ANSWERED_AT, instant(MIXED_MS), 50],
        ],
      },
      id: 'collection.codex-quotas/history-of-the-readings',
      project: historyIn,
    },
  ],
  collects: ['collection.source/codex.usage-limits'],
  confidential: PRIVATE_TEXTS,
  fixture: { files: machineFiles, id: 'collection.codex-quotas', tools: { codex: CODEX }, version: 1 },
  id: 'collection.codex-quotas',
  perform: async ({ play, remove, start, write }) => {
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
    await write(MIXED);
    await (await start('database-writer.ts', LEFT_BEHIND)).close();
    await play('mixed', polling(6), instant(MIXED_MS));
    await play('shown-at-one-instant', FEED, instant(MIXED_MS));
    await remove([COPY, ENDED]);
    await write(LATER);
    await play('later', polling(7), instant(LATER_MS));
    await play('shown-confirmed', FEED, instant(MIXED_MS));
    await write(HALF);
    await play('half', polling(8), instant(HALF_MS));
    await play('nothing', polling(9), instant(NOTHING_MS));
    await write(CUT_SHORT);
    await play('cut', polling(10), instant(CUT_MS));
    await remove([`${CUT}.zst`]);
    await write({
      ...policy({ sourcePolicies: { [SOURCE]: { enabled: false } } }),
      ...rolloutFile(EXACT, linesOf(EXACT_LINES), LATER_AT),
      ...rolloutFile(EMPTY, linesOf(HALF_LINES), LATER_AT),
    });
    await play('off', polling(11), instant(OFF_MS));
    await write(policy({}));
    // At the very instant of its last answer.
    await play('on', polling(12), instant(MIXED_MS));
    await play(
      'history',
      { calls: [{ input: HISTORY, procedure: 'quota.history' }], kind: 'procedures' },
      instant(OFF_MS),
    );
  },
  portCases: [
    {
      // An engine publishes once when it starts. The first of these collections has readings out of rollouts alone.
      expected: { first: 0, grown: 0, rest: 0 },
      id: 'collection.codex-quotas/reading-of-a-rollout-publishes-no-report',
      project: (observation) =>
        after(['first', 'grown', 'rest'], (action) => {
          const publication = ['stdout', 'status', 'sourceControl', 'publication', 'requestedGeneration'];
          return valueAt(recordOf(observation, action).result, publication) ?? null;
        }),
    },
  ],
  // It publishes at the instant at which another collection did.
  undecided: { on: [EARLIER_REVISIONS] },
};
