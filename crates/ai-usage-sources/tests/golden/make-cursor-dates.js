/**
 * Writes `cursor-dates.json`: what `new Date(text)` makes of the texts that may stand for a date in an export of the usage
 * of Cursor. `bun crates/ai-usage-sources/tests/golden/make-cursor-dates.js [seed] [texts] [file]`, where all three are for
 * other texts than the ones that are kept.
 */
import path from 'node:path';
import { below, chance, pick, seedWith } from './claude-records';

const [seed = '163', count = '900', file = path.join(import.meta.dir, 'cursor-dates.json')] = process.argv.slice(2);
/** One with a summer time of an hour, and one south of the equator with one of half an hour. */
const ZONES = ['Europe/Paris', 'Australia/Lord_Howe'];
if (!(Number.isSafeInteger(Number(count)) && Number(count) >= 0)) {
  throw new Error(`${count} is no number of texts`);
}
seedWith(seed);

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
].concat(['November', 'December']);
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const integer = (least, most) => least + below(most - least + 1);
const two = (number) => String(number).padStart(2, '0');

/** What a clock on the wall shows: year, month, day, hour, minute, second. */
const KEPT_TIMES = [
  [2026, 7, 15, 13, 0, 0],
  [2026, 1, 5, 0, 4, 9],
  [1999, 12, 31, 12, 59, 59],
  // The clocks of one of the zones skip it, or show it twice.
  [2026, 3, 29, 2, 30, 0],
  [2026, 10, 25, 2, 30, 0],
  [2026, 10, 4, 2, 15, 0],
  [2026, 4, 5, 1, 45, 0],
];
const anyTime = () => [
  chance(0.9) ? integer(1990, 2035) : integer(0, 12_000),
  integer(1, 12),
  integer(1, 31),
  integer(0, 23),
  integer(0, 59),
  integer(0, 59),
];

/** What spreadsheets, programs and persons of several countries make of a date. */
const daysOf = ([year, month, day]) => {
  const name = MONTHS[month - 1];
  const short = name.slice(0, 3);
  const weekday = DAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
  const late = two(year % 100);
  return [
    `${month}/${day}/${year}`,
    `${two(month)}/${two(day)}/${year}`,
    `${month}/${day}/${late}`,
    `${day}/${month}/${year}`,
    `${two(day)}/${two(month)}/${late}`,
    `${month}-${day}-${year}`,
    `${day}-${short}-${late}`,
    `${two(day)}-${short}-${year}`,
    `${day}-${short}`,
    `${short}-${late}`,
    `${day}.${month}.${year}`,
    `${two(day)}.${two(month)}.${late}`,
    `${month}.${day}.${year}`,
    `${year}/${month}/${day}`,
    `${year}/${two(month)}/${two(day)}`,
    `${year}-${two(month)}-${two(day)}`,
    `${year}-${month}-${day}`,
    `${year}.${two(month)}.${two(day)}`,
    `${year}${two(month)}${two(day)}`,
    `${year}年${month}月${day}日`,
    `${day} ${name} ${year}`,
    `${day} ${short} ${year}`,
    `${day} ${short}. ${year}`,
    `${name} ${day}, ${year}`,
    `${short} ${day}, ${year}`,
    `${short}. ${day}, ${late}`,
    `${name} ${day}th, ${year}`,
    `${name} ${year}`,
    `${name} ${day}`,
    `${month}/${year}`,
    `${weekday}, ${name} ${day}, ${year}`,
    `${weekday.slice(0, 3)}, ${two(day)} ${short} ${year}`,
    `${weekday.slice(0, 3)} ${short} ${two(day)} ${year}`,
    `${weekday} ${day} ${name} ${year}`,
    `le ${day} ${short.toLowerCase()} ${year}`,
    `${name.toUpperCase()} ${day} ${year}`,
  ];
};
const timesOf = ([, , , hour, minute, second]) => {
  const half = hour < 12 ? 'AM' : 'PM';
  const ofHalf = hour % 12 || 12;
  return [
    `${hour}:${two(minute)}`,
    `${two(hour)}:${two(minute)}:${two(second)}`,
    `${hour}:${two(minute)}:${two(second)}.${integer(0, 9)}`,
    `${two(hour)}:${two(minute)}:${two(second)}.123456`,
    `${two(hour)}:${two(minute)}:${two(second)},${two(minute)}`,
    `${ofHalf}:${two(minute)} ${half}`,
    `${ofHalf}:${two(minute)}:${two(second)} ${half}`,
    `${ofHalf}:${two(minute)}:${two(second)}\u202F${half}`,
    `${ofHalf}:${two(minute)}\u00A0${half.toLowerCase()}`,
    `${ofHalf}:${two(minute)}${half}`,
    `${ofHalf}:${two(minute)} ${half[0]}.M.`,
    `${ofHalf} ${half}`,
    `${hour}:${two(minute)} ${half}`,
    `${two(hour)}h${two(minute)}`,
    `${two(hour)}.${two(minute)}.${two(second)}`,
    `${two(hour)}`,
  ];
};
const ZONES_OF_TEXTS = [
  ...['Z', ' Z', ' UTC', ' GMT', ' UT', ' utc', ' (UTC)', ' CET', ' EST', ' PDT', ' pst', ' EDT (Eastern)', 'GMT'],
  ...['+02:00', '+0200', '+02', '-5', ' +02:00', ' +0200', ' -0330', ' -03:30', ' +530', ' +12345', ' +', ' + 2'],
  ...[' GMT+0200', ' GMT+2', ' GMT-05:00', ' UTC+5:30', ' GMT +2', ' UTC-', ' GMT+0200 (Central European Summer Time)'],
  ...[' (Central European Time) +0100', ' Europe/Paris', ' +99:99', ' +999999999:', ' +1193047:', ' [UTC]'],
];
const BETWEEN = [' ', ' ', ', ', 'T', '  ', ' at ', ' - ', '\u00A0', ',', '\t', '_', '/', ': ', ''];

const written = (time) => {
  const day = pick(daysOf(time));
  if (chance(0.15)) {
    return day + (chance(0.3) ? pick(ZONES_OF_TEXTS) : '');
  }
  const [clock, zone] = [pick(timesOf(time)), chance(0.45) ? pick(ZONES_OF_TEXTS) : ''];
  return chance(0.9) ? `${day}${pick(BETWEEN)}${clock}${zone}` : `${clock}${zone} ${day}`;
};

const TOKENS = [
  ...['0', '00', '1', '5', '05', '7', '12', '13', '24', '29', '30', '31', '32', '49', '50', '59', '60', '99', '100'],
  ...['999', '1000', '1999', '2026', '002026', '9999', '10000', '045853', '275760', '275761', '000000', '0000000005'],
  ...['123456789', '1234567890', '2147483648', '4294967296'],
  ...[':', ':', ':', '::', '.', '.', '-', '-', '-', '+', '+', '/', '/', ',', ';', "'", '"', '$', '@', '%', '*', '\\'],
  ...[' ', ' ', ' ', ' ', '\t', '\n', '\v', '\f', '\r', '\u0000', '\u001C', '\u007F', '\u0085', '\u00A0', '\u180E'],
  ...['\u200A', '\u200B', '\u2028', '\u202F', '\u3000', '\uFEFF', '\uFFFD', '😀', 'é', '٣', '年', 'ſ', 'K'],
  ...['(', ')', '()', '(5)', '(a (b) 1)', '[', ']', '_', '{', '~', '`', '^'],
  ...['T', 't', 'Z', 'z', 'AM', 'PM', 'am', 'pm', 'A', 'UT', 'UTC', 'GMT', 'gmt', 'EST', 'CDT', 'PST', 'CET', 'GMT+2'],
  ...[
    'Jan',
    'feb',
    'MAR',
    'Sept',
    'Juli',
    'marzo',
    'Decembre',
    'mai',
    'ma',
    'Sun',
    'Thursday',
    'th',
    'of',
    'x',
    'Zulu',
  ],
  ...['1/2/2026', '2026-07-15', '2026-07', '13:00', '1:02:03', '12:00:00.5', '24:00', '+02:00', '-0800'],
];
const mixed = () => Array.from({ length: integer(1, 9) }, () => pick(TOKENS)).join('');
/** One character too many or too few, or another one in its place. */
const damaged = (text) => {
  const characters = Array.from(text);
  for (let times = integer(1, 3); times > 0; times -= 1) {
    const less = integer(0, 1);
    const more = less === 1 && chance(0.5) ? [] : [pick(TOKENS)];
    characters.splice(integer(0, characters.length), less, ...more);
  }
  return characters.join('');
};

/** Each of them is a rule of its own. */
const FIXED = [
  ...['', ' ', 'yesterday', 'Mar', 'Mar 5', '5Z', 'nova-2', '-038564,1/7', '1(2', '(1)2', '(()5', '(()5)6', '5 )'],
  ...['2026', '2026-', '2026-07', '2026-07-', '2026-13', '2026-07-1', '+002026-07', '-000001', '-000000', '-000000 5'],
  ...[
    '-000000-05 6',
    '+000000',
    '+2026',
    '0049',
    '0049-05',
    '0049 5',
    '2026T13:00',
    '2026-07T13:00Z',
    '2026T',
    '2026 T5',
  ],
  ...['2026-07-15T13', '2026-07-15T1:00', '2026-07-15T13:60', '2026-07-15T13:00 ', '2026-07-15T13:00:00GMT'],
  ...['2026-07-15T24:00', '2026-07-15T24:00:00.000', '2026-07-15T24:00:00.1', '2026-07-15T24:01', '2026-07-15T25:00'],
  ...['2026-07-15T13:00+0200', '2026-07-15T13:00+2400', '2026-07-15T13:00+2', '2026-07-15T13:00+02:0', '2026-02-31'],
  ...['2026.-07.14', '12.5-', '1.2.-3', '45853', '45853.5416666667', '1/2', '1/2/3/4', '13/1/2026', '2026/13/1'],
  ...[
    '1/2/0',
    '1/2/49',
    '1/2/50',
    '1/2/99',
    '1/2/100',
    '1/2/1883',
    '12/31/9999 24:00',
    '7/1/9600 13:00',
    '7/1/45853 13:00',
  ],
  ...[
    '-000001 Jul 7',
    '-271821-04-20',
    '-271821-04-19',
    '4/20/-271821',
    '-271821 Apr 20 UTC',
    '-271821 Apr 20 1:00 +0100',
  ],
  ...['-271821 Apr 19 23:00 -0100', '9/13/275760 UTC', '9/13/275760 1:00 +0100', '9/13/275760 0:00:00.001 UTC'],
  ...['9/13/275760 10:30', '9/13/275760 2:00', '1/2/999999999'],
  ...['1/2/2026 13::', '1/2/2026 13::5', '1/2/2026 13:5::6', '1/2/2026 13:', '1/2/2026 13:5', '1/2/2026 1:2:3:4'],
  ...['1/2/2026 1:2:3:4:5', '1:2:3:4:5 6/7', '1/2/2026 1:2:3:4.5', '13:30.5 1/2/3', '13:30.05 1/2/3', '1:.5 1/2/3'],
  ...['1/2/2026 1:2:3.', '1/2/2026 1:2:3.x', '1/2/2026 1:2:3.0005', '1/2/2026 1:2:3.1234567891', '1/2/2026 1:2:3.50Z'],
  ...[
    '1/2/2026 12: PM',
    '1/2/2026 12: AM',
    '1/2/2026 0:30 PM',
    '1/2/2026 13:30 PM',
    '1/2/2026 5 PM',
    'PM 1/2 5:',
    '5: PM AM 1/2',
  ],
  ...['1/2/2026 24:00', '1/2/2026 24:00:00.001', '1/2/2026 24:00 AM', '1/2/2026 13:60', '1/2/2026 13:00:60', '60: 1/2'],
  ...['1/2/2026 13:00:00\v', '1/2/2026 13:00:00\v\u3000', '1/2/2026 13:00:00\u00A0', '1/2/2026 13:00:00\u001C'],
  ...['1/2/2026 13:00:00\v\u00A0', '1/2/2026 13:00:00;', '1/2/2026 13:00:00\u2028', '1/2/2026 13:00:00\u0000;'],
  ...[
    '1/2/2026 GMT+1:30',
    '1/2/2026 GMT+1:60',
    '1/2/2026 GMT+1:',
    '1/2/2026 GMT+',
    '1/2/2026 EST+1',
    '1/2/2026 GMT GMT+1',
  ],
  ...['1/2/2026 +1', '1/2/2026 1:00 +1 +2', '1/2/2026 1:00 EST +2', '1/2/2026 1:00 +99', '1/2/2026 1:00 +2147483647:'],
  ...['1/2/2026 1:00 +1193046:28:', '1/2/2026 1:00 +596523:14', '1/2/2026 1:00 +596524:14', '1/2/2026 1:00 +1193046:'],
];

const texts = new Set([
  ...FIXED,
  ...KEPT_TIMES.slice(0, 2).flatMap(daysOf),
  ...KEPT_TIMES.slice(0, 2).flatMap((time) =>
    timesOf(time).map((clock) => `${time[1]}/${time[2]}/${time[0]} ${clock}`),
  ),
  ...KEPT_TIMES.map((time) => `${time[1]}/${time[2]}/${time[0]} ${time[3]}:${two(time[4])}`),
  ...ZONES_OF_TEXTS.flatMap((zone) => [`15 Jul 2026 13:00:00${zone}`, `7/15/2026${zone}`]),
  ...BETWEEN.map((between) => `7/15/2026${between}1:00 PM`),
]);
for (const more = texts.size + Number(count); texts.size < more; ) {
  const time = anyTime();
  texts.add(pick([written, written, () => damaged(written(time)), mixed])(time));
}

const all = [...texts];
const inZones = ZONES.map((zone) => {
  process.env.TZ = zone;
  return all.map((text) => {
    const at = new Date(text).getTime();
    return Number.isNaN(at) ? null : at;
  });
});
const dates = all.map((text, index) => JSON.stringify([text, inZones.map((read) => read[index])]));
await Bun.write(file, `{"zones":${JSON.stringify(ZONES)},"dates":[\n${dates.join(',\n')}\n]}\n`);
