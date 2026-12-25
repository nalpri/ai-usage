import { type JsonValue, sha256 } from '../digest';
import type { Fixture } from '../sandbox/fixture';
import { UNPRICED_MODEL } from './synthetic';
import { answer, type CursorUse, conversation, question, STATE_TABLES } from './synthetic-cursor';
import { databaseOf } from './synthetic-database';

/** The conversations and the exports of Cursor that `collection.cursor-exports` plays with. */

/** An instant of the day of all conversations. */
const at = (hour: number, minute = 0, second = 0, millisecond = 0): string =>
  new Date(Date.UTC(2026, 6, 14, hour, minute, second, millisecond)).toISOString();

/** Who the exports are about, and somebody else who is in them. Neither is told anywhere. */
export const OWNER = 'owner@example.invalid';
const COLLEAGUE = 'colleague@example.invalid';
/** What stands in a line that is left out: a formula and a place on somebody's machine. */
const FORMULA = '=HYPERLINK("https://otter-3391.invalid")';
const PLACE = '/home/somebody/heron-5521';
/** What stands in a column that nothing is read from, and in one that Cursor's exports do not have. */
const AGENT = 'lynx-4410';
const NOTE = 'badger-8830';
/** What stands in a file that is no export. */
const DIARY = 'stoat-7702';
export const CONFIDENTIAL = [OWNER, COLLEAGUE, 'otter-3391', PLACE, AGENT, NOTE, DIARY];

const COLUMNS = [
  'Date',
  'User',
  'Cloud Agent ID',
  'Automation ID',
  'Kind',
  'Model',
  'Max Mode',
  'Input (w/ Cache Write)',
  'Input (w/o Cache Write)',
  'Cache Read',
  'Output Tokens',
  'Total Tokens',
  'Cost',
] as const;
type Column = (typeof COLUMNS)[number];
type Line = Partial<Record<Column, string>>;

interface Turn {
  readonly agent?: string;
  readonly at: string;
  readonly cached?: string;
  readonly cost?: string;
  readonly input?: string;
  readonly kept?: string;
  readonly kind?: string;
  readonly model?: string;
  readonly output?: string;
  readonly user?: string;
}
const turn = ({
  agent = '',
  at: date,
  cached = '0',
  cost = '0.20',
  input = '0',
  kept = '0',
  kind = 'Included',
  model = 'gpt-5.5',
  output = '0',
  user = OWNER,
}: Turn): Line => ({
  'Cache Read': cached,
  'Cloud Agent ID': agent,
  Cost: cost,
  Date: date,
  'Input (w/ Cache Write)': kept,
  'Input (w/o Cache Write)': input,
  Kind: kind,
  Model: model,
  'Output Tokens': output,
  User: user,
});
const cell = (text: string): string => `"${text.replaceAll('"', '""')}"`;
const bare = (text: string): string => text;
interface Style {
  readonly columns?: readonly Column[];
  readonly name?: (column: string) => string;
  readonly value?: (text: string) => string;
}
/** The usage events of Cursor as its page exports them, unless something of it is changed. */
const exported = (lines: readonly Line[], { columns = COLUMNS, name = bare, value = cell }: Style = {}): string =>
  [columns.map(name).join(','), ...lines.map((line) => columns.map((column) => value(line[column] ?? '')).join(','))]
    .map((line) => `${line}\n`)
    .join('');
/** With one more column, whose name makes the first line as long as this. It has more bytes than letters. */
const withFirstLineOf = (length: number, content: string): string => {
  const [first = ''] = content.split('\n', 1);
  return `${first},\u00e9${'x'.repeat(length - first.length - 2)}${content.slice(first.length)}`;
};

const NAMES = [
  'worked',
  'edges',
  'first of two',
  'second of two',
  'soon followed',
  'soon after',
  'untouched',
  'without counts',
  'unplaced',
  'come later',
  'come nearer',
  'one of a pair',
  'other of a pair',
] as const;
type Name = (typeof NAMES)[number];
export const idOf = (name: Name): string =>
  `${String(NAMES.indexOf(name)).padStart(2, '0')}-${name.replaceAll(' ', '-')}`;
const NAME_OF: ReadonlyMap<JsonValue, Name> = new Map(NAMES.map((name) => [idOf(name), name]));
/** A Session that no conversation of Cursor claims has no identifier, and begins with its first line. */
export const nameOf = (id: JsonValue): JsonValue => NAME_OF.get(id) ?? id;

const begun = (
  name: Name,
  beginning: string | null,
  answers: readonly CursorUse[],
  { asked = true, model = 'gpt-5.3' } = {},
): string[] => [
  ...(beginning === null
    ? []
    : [
        conversation(idOf(name), {
          createdAt: Date.parse(beginning),
          modelConfig: { modelName: model },
          name,
          totalLinesAdded: 4,
          usageData: { [model]: { amount: 1, costInCents: 7 } },
        }),
      ]),
  ...(asked ? [question(idOf(name), 'q0', `On ${name}`)] : []),
  ...answers.map((use, index) => answer(idOf(name), `a${index}`, use)),
];
const CONVERSATIONS = [
  ...begun('worked', at(8), [{ input: 1, output: 1 }]),
  ...begun('edges', at(10), [{ input: 2 }]),
  // Four minutes lie between the two. The first one has more tokens, but only when all kinds of them are added.
  ...begun('first of two', at(13), [{ cached: 1, input: 1, kept: 1, output: 1 }]),
  ...begun('second of two', at(13, 4), [{ input: 3 }], { model: 'gpt-5.5' }),
  ...begun('soon followed', at(14), [{ input: 7 }]),
  ...begun('soon after', at(14, 2), [{ input: 8 }], { asked: false }),
  ...begun('one of a pair', at(15), []),
  ...begun('other of a pair', at(15, 4), []),
  ...begun('untouched', at(16), [{ input: 5 }]),
  ...begun('without counts', at(17), []),
  ...begun('unplaced', null, [{ input: 6 }]),
];
/** One covers lines that belonged to nobody. The other one is nearer to a line that is all that is known of the use of another. */
const COME_LATER = [...begun('come later', at(19, 58), [{ input: 9 }]), ...begun('come nearer', at(17, 1), [])];
const stateOf = (...conversations: readonly (readonly string[])[]): Uint8Array =>
  databaseOf([STATE_TABLES, ...conversations.flat()].join('\n'));
export const DATABASES = {
  atFirst: stateOf(CONVERSATIONS),
  later: stateOf(CONVERSATIONS, COME_LATER),
};

/** Five minutes may lie between two lines of a Session that no conversation claims, and not a millisecond more. */
const ALONE = [
  turn({ at: at(20), input: '100' }),
  turn({ at: at(20, 5), input: '101' }),
  turn({ at: at(20, 10, 0, 1), input: '102' }),
];
const ALONE_LATER = turn({ at: at(20, 12), input: '103', output: '1234' });

const JULY = exported([
  turn({ at: at(8, 10), cached: '7', cost: '0.20', input: '300', kept: '5', model: 'gpt-5.3', output: '30' }),
  turn({ agent: AGENT, at: at(8, 5), cost: '0.30', input: '200', kind: 'On-Demand', output: '20' }),
  // Neither included nor paid for.
  turn({ at: at(8, 12), cost: '0.40', input: '40', kind: 'Errored, No Charge', model: UNPRICED_MODEL }),
  // Three minutes before a conversation and an hour after it are a part of it.
  turn({ at: at(9, 57), input: '11' }),
  turn({ at: at(9, 56, 59, 999), input: '12' }),
  turn({ at: at(11), input: '13' }),
  turn({ at: at(11, 0, 0, 1), input: '14' }),
  // The nearer conversation has it, and one in the middle the one with fewer tokens, whatever model answered there.
  turn({ at: at(13, 1), input: '29' }),
  turn({ at: at(13, 2), input: '21', model: 'gpt-5.3' }),
  turn({ at: at(13, 3), input: '22' }),
  turn({ at: at(13, 0, 30), input: '23' }),
  // Three minutes after a conversation that is over, as the next one had begun.
  turn({ at: at(14, 3), input: '51' }),
  turn({ at: at(14, 4), input: '52' }),
  // Neither has tokens, so the one in the middle goes to the earlier one. That one is over when the other begins.
  turn({ at: at(15, 2), input: '42' }),
  turn({ at: at(15, 4), input: '43' }),
  // All of it was paid for.
  turn({ at: at(17, 1), input: '41', kind: 'On-Demand', output: '4' }),
  // At one instant, and each is another request: by who paid for it, its model, its tokens or its cost.
  turn({ at: at(19), cost: '0.1', input: '4', kind: 'On-Demand', model: 'gpt-5.3' }),
  turn({ at: at(19), cost: '0.1', input: '4', model: 'gpt-5.3' }),
  turn({ at: at(19), cost: '0.1', input: '4', kind: 'On-Demand' }),
  turn({ at: at(19), cached: '3', cost: '0.1', kind: 'On-Demand' }),
  turn({ at: at(19), cached: '3', cost: '0.3', kind: 'On-Demand' }),
  ...ALONE,
  // As people write numbers.
  turn({ at: at(21), cached: '', cost: '$1.50', input: '1,234,567', output: ' 56 ' }),
  turn({ at: at(21, 1), cost: '', input: '1', model: '' }),
  turn({ at: at(21, 1, 30), cost: ' $0.0000001 ', input: '0012', model: ' gpt-5.5 ' }),
  turn({ at: at(21, 2), input: '2', model: '=1+1', user: COLLEAGUE }),
  turn({ at: at(21, 30), input: '3', model: '=2+2' }),
  // Of no use, which is no mistake, whatever stands in its cost.
  turn({ at: at(21, 3), cost: '9' }),
  turn({ at: at(21, 3), cost: 'free' }),
  // Three models with a sum that depends on the order. Of two lines of one instant the first one stays the first one.
  turn({ at: at(22, 32), cost: '0.2', input: '5', model: 'gpt-5.3' }),
  turn({ at: at(22, 32), cost: '0.3', input: '1', model: 'composer-2' }),
  turn({ at: at(22, 30), cached: '3', cost: '0.1', input: '2' }),
  // The same line twice, one that differs in what no comparison looks at, and one that differs in its price.
  turn({ at: at(22, 45), input: '4' }),
  turn({ at: at(22, 45), cost: '$0.2', input: '4' }),
  turn({ at: at(22, 45), output: '4' }),
  turn({ at: at(22, 45), cost: '0.25', input: '4' }),
  // Only these two words say who paid, as they are written.
  turn({ at: at(22, 46), cost: '9', input: '1', kind: 'included' }),
  turn({ at: at(22, 46, 1), cost: '9', input: '1', kind: 'Included ' }),
  turn({ at: at(22, 46, 2), cost: '9', input: '1', kind: 'On-Demand, capped' }),
  // The same request to a comparison: nobody paid for either.
  turn({ at: at(22, 47), cost: '0.1', input: '1', kind: 'Errored, No Charge', model: 'Composer "2", fast' }),
  turn({
    at: at(22, 47),
    cost: '0.2',
    input: '1',
    kind: 'Aborted, Not Charged',
    model: 'Composer "2", fast',
    user: COLLEAGUE,
  }),
  // An hour of another zone, a day alone, one evening that ends the day after, and a day with another price.
  turn({ at: '2026-07-15T01:20:00+02:00', input: '6' }),
  turn({ at: '2026-07-14', input: '7' }),
  turn({ at: at(23, 59, 59, 999), input: '8' }),
  turn({ at: '2026-07-14T24:00:00Z', input: '9' }),
  turn({ at: '2026-07-29', input: '1000', model: 'gpt-5.6-terra' }),
  turn({ at: '2026-07-30', input: '1000', model: 'gpt-5.6-terra' }),
]);
const REFUSED_TWICE = { ...turn({ agent: PLACE, at: 'yesterday', input: '1', model: FORMULA }) };
/** Lines of which nothing is told but how many they are. */
const USELESS = [
  ...[
    { input: '-1' },
    { input: '+1' },
    { input: '1.5' },
    { input: '1e3' },
    { input: '1,23' },
    { input: '1234,567' },
    { input: '9007199254740991', output: '1' },
    { input: '9007199254740993' },
    { input: '1', output: 'some' },
    { cost: 'free', input: '1' },
    { cost: '-0.2', input: '1' },
    { cost: '1,000.00', input: '1' },
    { cost: '.5', input: '1' },
    { cost: '1.', input: '1' },
    { cost: '1e2', input: '1' },
    { cost: '$ 1.5', input: '1' },
    // More than a number can be.
    { cost: '9'.repeat(310), input: '1' },
  ].map((use) => turn({ at: at(22), ...use })),
  turn({ at: '2026-07-14T24:00:00.001Z', input: '1' }),
  REFUSED_TWICE,
];
/** A later export has some of the same lines, one more that goes on where the first one ended, and one after a pause. */
const LATER = exported(
  [
    ...ALONE,
    ALONE_LATER,
    turn({ at: at(20, 20), input: '104' }),
    turn({ at: at(8, 10), cached: '7', input: '300', kept: '5', model: 'gpt-5.3', output: '30' }),
  ],
  { name: cell },
);
/** The first line of an export may be this long. */
const LONGEST = 4096;
/** Somebody saved it while it was still coming in. Its last line ends within a number. */
const CUT = withFirstLineOf(LONGEST, exported([...ALONE, ALONE_LATER]).slice(0, -'34","","0.20"\n'.length));

/** A file is copied, and read, in pieces of 64 KiB. The first one ends within the first letter after these lines, if it has two bytes. */
const upToALetter = (before: string, after: string): string => {
  const room = 64 * 1024 - 1 - Buffer.byteLength(before) - Buffer.byteLength(after);
  return `${before}${'x'.repeat(room % 2)}${'\u00e9'.repeat(Math.floor(room / 2))}${after}`;
};
/** Its columns stand in another order, with one that nobody knows, and its lines end as on Windows. */
const REORDERED = [
  upToALetter(
    [
      ...exported(
        [turn({ at: at(23), input: '77' }), turn({ at: at(20, 21), input: '105', model: 'gpt-5.3' }), ...USELESS],
        { columns: [...COLUMNS].reverse() },
      )
        .trimEnd()
        .split('\n')
        .map((line, index) => (index === 0 ? `\uFEFF${line},Note` : `${line},"a ""note"", of ${NOTE}","and more"`)),
      '',
      '   ',
      // Nothing puts a line together again that ends within a cell.
      `"0.20","1","0","0","1","0","","of two\nlines","Included","","","${OWNER}","${at(22)}"`,
      // It took nothing.
      `"0.20","0","0","0","0","0","","gpt-5.5","Included","","","${OWNER}","${at(22)}","`,
    ].join('\r\n'),
    '"\r\n"0.20","6","0","0","6","0","","',
  ),
  `\u00e9clair","Included","","","${OWNER}","${at(3)}"\r\n`,
].join('');
/** The copies of what was imported are read in the order of their digests. */
const digestOf = (content: string): string => sha256(content).slice(0, 12);
/**
 * All the columns that an import looks at, and all but one that are read: a name that is written otherwise is another one.
 * It is read last, when the other exports have been read already.
 */
const SHORT = ((): string => {
  const last = [CUT, JULY, LATER, REORDERED].map(digestOf).sort().at(-1) ?? '';
  for (let tokens = 1; ; tokens += 1) {
    const short = exported([turn({ at: at(23, 30), input: String(tokens) })]).replace('Cache Read', 'Cache read');
    if (digestOf(short) > last) {
      return short;
    }
  }
})();
/** An import only looks for the names. */
const TOGETHER = 'DateUserKindModelCost\n';

/** What somebody gives to an import, by the name of the file. */
export const GIVEN = {
  again: JULY,
  cut: CUT,
  'July 14 (1).csv': JULY,
  'reordered.csv': REORDERED,
  'short.csv': SHORT,
  'sp\u00e4ter (2).CSV': LATER,
  'together.csv': TOGETHER,
} as const;
const inBytes = (bytes: Buffer): Fixture['files'][string] => ({
  content: bytes.toString('base64'),
  encoding: 'base64',
});
const LATIN = inBytes(Buffer.from(JULY.replace('gpt-5.5', 'gpt-\u00e9'), 'latin1'));
/** What is no export, or is none that can be read. */
export const REFUSED: Fixture['files'] = Object.fromEntries(
  Object.entries({
    'blank.csv': { content: `\r\n${JULY}` },
    'diary.txt': { content: `Of ${DIARY}` },
    'empty.csv': { content: '' },
    'exports.txt': { content: 'nothing of it is an export' },
    // It ends within a letter.
    'half.csv': inBytes(Buffer.concat([Buffer.from(`${JULY}"`), Buffer.from('\u00e9').subarray(0, 1)])),
    'latin.csv': LATIN,
    'long.csv': { content: withFirstLineOf(LONGEST + 1, JULY) },
    'without-cost.csv': { content: 'Date,User,Kind,Model\n' },
  }).map(([name, file]) => [`downloads/${name}`, file]),
);

/** Files that the settings of an installation name. One of them is replaced by one that is as long and as old. */
const KEPT = [turn({ at: at(23), output: '77' }), turn({ at: at(6), input: '7' }), turn({ at: at(6, 10), input: '4' })];
const KEPT_LATER = [
  turn({ at: at(23), output: '77' }),
  turn({ at: at(6), input: '8' }),
  turn({ at: at(6, 20), input: '4' }),
];
const SEVERAL = [
  turn({ at: at(5), input: '1' }),
  turn({ at: at(5, 1), input: '2' }),
  turn({ at: at(5, 2, 0, 1), input: '3' }),
  // Only who is written as the settings have it is the one they ask for.
  ...[COLLEAGUE, OWNER.toUpperCase(), `${OWNER} `].map((user) => turn({ at: at(5, 2), input: '4', user })),
  // Which of two lines is the first one is asked after the lines of others are left out.
  turn({ at: at(5, 10), output: '4', user: COLLEAGUE }),
  turn({ at: at(5, 10), input: '4' }),
  // The same request as one that was read before it, with its tokens in another place: in `kept.csv`, and in what was imported.
  turn({ at: at(6, 10), output: '4' }),
  turn({ at: at(20, 21), model: 'gpt-5.3', output: '105' }),
];
/** As no page writes them: a quote within a cell, a blank for a number, and two columns of one name, of which the last one counts. */
const ODD = [
  `${COLUMNS.join(',')},Model`,
  ...[
    { ...turn({ at: at(5, 15), input: '5' }), last: 'x"a,b"c' },
    { ...turn({ at: at(5, 17), cached: ' ', input: '6' }), last: 'gpt-5.3' },
    { ...turn({ at: at(5, 19), cost: ' ', input: '7' }), last: 'gpt-5.5' },
  ].map(({ last, ...line }) => [...COLUMNS.map((column) => line[column] ?? ''), last].join(',')),
  '',
].join('\n');
/** Each line can be counted, and the sum of two cannot. */
const TOO_MUCH = [0, 1].flatMap((second) => [
  turn({ at: at(4, 0, second), input: '4503599627370496' }),
  turn({ at: at(4, 30, second), cost: `1${'0'.repeat(308)}`, input: '1' }),
]);
const FOLDER = '<installation>/exports';
/** Exports up to this number are compared with what stood in fewer of them. */
const COMPARED = 64;
/** The copies of four imports are read too, and `kept.csv`, `several.csv`, `odd.csv` and twice `LOUD.CSV`. */
const OTHERS = 9;
const keptAs = (lines: readonly Line[], modifiedAt: string): Fixture['files'] => ({
  '<installation>/kept.csv': { content: exported(lines, { value: bare }), modifiedAt },
});
export const configuredAt = (modifiedAt: string): Fixture['files'] => ({
  ...keptAs(KEPT, modifiedAt),
  // Which file comes first in a directory is not said, so these have no lines, and one has not even the names of columns.
  ...Object.fromEntries(
    Array.from({ length: COMPARED - OTHERS }, (_, index) => [
      `${FOLDER}/without-lines-${index}.csv`,
      { content: index === 0 ? '' : exported([]) },
    ]),
  ),
  [`${FOLDER}/several.csv`]: { content: exported(SEVERAL) },
  [`${FOLDER}/LOUD.CSV`]: { content: `\r\n${exported([turn({ at: at(5, 30), input: '8' }), REFUSED_TWICE])}` },
  [`${FOLDER}/odd.csv`]: { content: ODD },
  [`${FOLDER}/within.csv/deeper.csv`]: { content: exported([turn({ at: at(5, 40), input: '9' })]) },
  [`${FOLDER}/text.txt`]: { content: exported([turn({ at: at(5, 50), input: '10' })]) },
});
/** Nothing else is another one. */
export const configuredAgain = (modifiedAt: string): Fixture['files'] => keptAs(KEPT_LATER, modifiedAt);
/** One more than are compared. */
export const CONFIGURED_LATER: Fixture['files'] = {
  [`${FOLDER}/one-more.csv`]: { content: exported([turn({ at: at(5, 45), input: '6' }), ...TOO_MUCH]) },
};
/** One that no import let through. */
export const UNREADABLE: Fixture['files'] = { '<installation>/latin.csv': LATIN };
