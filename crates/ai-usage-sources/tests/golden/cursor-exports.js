/** Exports of the usage of Cursor, and homes with them beside a few conversations. The people and the work are made up. */
import { below, chance, pick, several } from './claude-records';
import { conversation, database, entry, message, STATE } from './cursor-records';

const MINUTE = 60_000;
export const START = Date.parse('2026-07-14T08:00:00.000Z');
export const COLUMNS = [
  'Date',
  'User',
  'Kind',
  'Model',
  'Max Mode',
  'Input (w/ Cache Write)',
  'Input (w/o Cache Write)',
  'Cache Read',
  'Output Tokens',
  'Total Tokens',
  'Cost',
];
const TO_QUOTE = /[",]/;
const REST_OF_A_DATE = /^[:.\d]+Z/;
const cell = (text) => (TO_QUOTE.test(text) ? `"${text.replaceAll('"', '""')}"` : text);
export const at = (minutes, more = 0) => new Date(START + minutes * MINUTE + more).toISOString();

/** A line, of which only what is not usual is said. */
export const line = (said = {}, columns = COLUMNS) => {
  const usual = {
    'Cache Read': '0',
    Cost: '0.25',
    Date: at(0),
    'Input (w/ Cache Write)': '0',
    'Input (w/o Cache Write)': '10',
    Kind: 'Included',
    'Max Mode': 'No',
    Model: 'gpt-5',
    'Output Tokens': '2',
    'Total Tokens': '12',
    User: 'one@example.com',
  };
  return columns.map((column) => cell({ ...usual, ...said }[column])).join(',');
};
export const csv = (...lines) =>
  [line(Object.fromEntries(COLUMNS.map((name) => [name, name]))), ...lines, ''].join('\n');
const file = (name, text, modified = 1) => ({ modified: START + modified * MINUTE, path: `exports/${name}.csv`, text });
const named = (...names) => names.map((name) => `{home}/exports/${name}.csv`);

const asked = (id, minutes, record = {}, tokenCount = null) => [
  conversation(id, { createdAt: START + minutes * MINUTE, name: id, ...record }),
  message(id, 'q', { text: 'Fix the login form', type: 1 }),
  ...(tokenCount === null ? [] : [message(id, 'a', { tokenCount, type: 2 })]),
];
const home = (name, ...passes) => ({ name, passes });
const hexOf = (text) => Buffer.from(text).toString('hex');
const pass = (changes, wanted) => ({ asked: wanted, changes });
/** One export, and the conversations beside it. */
const one = (name, lines, conversations = [], more = {}) =>
  home(name, pass([database(...conversations.flat()), file('a', csv(...lines))], { files: named('a'), ...more }));
const costs = (...values) =>
  values.map((Cost, index) => line({ Cost, Date: at(index), Kind: pick(['On-Demand', 'Included']) }));
const counts = (column, ...values) =>
  values.map((value, index) =>
    line({
      [column]: value,
      Date: at(index * 10),
      'Output Tokens': '3',
      ...(column === 'Output Tokens' ? { [column]: value } : {}),
    }),
  );

/** The date is the last one of the columns, so that the counts of each line are whole. No two lines are one request. */
const datedLast = (dates) => {
  const columns = [...COLUMNS.slice(1), 'Date'];
  const lines = dates.map((date, index) => line({ Date: date, 'Output Tokens': `${index}` }, columns));
  return [columns.join(','), ...lines].join('\n');
};
const cutDates = (dates, after = () => '') => {
  const starts = dates.flatMap((date) =>
    Array.from(date, (_none, index) => date.slice(0, index + 1) + after(date.slice(index + 1))),
  );
  return datedLast([...new Set(starts)]);
};
/** What a line that was cut, or a quote too many, may bring to the place of the date. */
const NO_DATES = [
  ...['0', '12', '13', '31', '32', '49', '50', '99', '9999', '10000', '33333', '275760', '275761', '9'.repeat(30)],
  ...['0.1', '.1', '12.5', '0.3333333333333333', '$1', ' 5', '5 ', '-1'],
  ...[
    '1-2-3',
    '1--2',
    '1 -2',
    '1.-2',
    '1+2',
    '1/2/49',
    '+002026',
    '+002026-07',
    '+002026-07-1',
    '-271821-04-19',
    '-271821-05',
  ],
  ...[',3,12,4', '234,3,12,', '34,3,12,', '4,13,12,', '1,2,3,4', '2026,7,14', '2,30,26', '1:2', '1)2'],
  ...['gpt-5', 'gpt-5.1', 'gpt 5', 'gpt5', 'claude-4.5-sonnet', 'composer-1', 'é-5', '٣', 'No', '$'],
];
const LARGEST = String(Number.MAX_SAFE_INTEGER);
/** Later exports in which the Sessions of nobody grow together. */
const GROWING = [
  [line({ Date: at(0) }), line({ Date: at(20) })],
  [line({ Date: at(4) }), line({ Date: at(24), 'Output Tokens': '9' })],
  [line({ Date: at(8) }), line({ Date: at(12) }), line({ Date: at(16) })],
];
const growing = (order, ages) => [
  database(),
  ...order.map((index, place) => file(`${place}`, csv(...GROWING[index]), ages[place])),
];

export const fixedHomes = () => [
  one('no line', []),
  one('one request of nobody', [line()]),
  home('an export without a database', pass([file('a', csv(line()))], { files: named('a') })),
  home(
    'a database without an export',
    pass([database(...asked('a', 0))], { directory: '{home}/exports', files: named('a') }),
  ),
  home(
    'nothing was asked for',
    pass([database(...asked('a', 0)), file('a', csv(line()))], { user: 'one@example.com' }),
  ),
  home(
    'one request in two exports',
    pass(
      [
        database(),
        file('a', csv(line(), line({ Date: at(1) }))),
        file('b', csv(line({ User: 'another', 'Total Tokens': '7' }), line({ Date: at(2) }), line({ Date: at(2) }))),
      ],
      { files: named('b', 'a') },
    ),
    pass([], { files: named('a', 'b') }),
    pass([], { directory: '{home}/exports', files: [], user: 'another' }),
  ),
  one('two requests that differ in one thing', [
    line(),
    line({ Date: at(0, 1) }),
    line({ Model: 'gpt-5.1' }),
    line({ 'Output Tokens': '3' }),
    line({ Cost: '0.26' }),
    line({ Kind: 'On-Demand' }),
    line({ Kind: 'Free' }),
    line({ 'Input (w/o Cache Write)': '8', 'Cache Read': '2' }),
  ]),
  home(
    'columns that are elsewhere',
    pass(
      [
        database(),
        file(
          'a',
          `"Cost",Model,Kind,Note,User,Date,Output Tokens,Cache Read,Input (w/o Cache Write),"Input (w/ Cache Write)",Output Tokens\n1.5,gpt-5,On-Demand,"a, ""b""",u,${at(0)},1,2,3,4,5\n1.5,gpt-5,On-Demand,,u,${at(1)}\n1.5,gpt-5,On-Demand,,u,${at(2)},1,2,3,4\n1.5,gpt-5,On-Demand,,u,${at(3)},1,2,3,4,5,6,7`,
        ),
      ],
      { files: named('a') },
    ),
  ),
  ...[
    ['a column that is missing', csv(line()).replace('Cost', 'Costs')],
    ['a column in other letters', csv(line()).replace('Model', 'model')],
    ['a column with a blank', csv(line()).replace('Kind', ' Kind')],
    ['no first line', line()],
    ['a line of blanks first', ` \n${csv(line())}`],
  ].map(([name, text]) =>
    home(
      `${name} silences all`,
      pass([database(...asked('a', 0)), file('a', csv(line(), line({ Cost: 'free' }))), file('b', text)], {
        files: named('a', 'b'),
      }),
      pass([], { files: named('b', 'a') }),
    ),
  ),
  home(
    'a file of no bytes',
    pass([database(...asked('a', 0)), file('a', ''), file('b', csv(line()))], { files: named('a', 'b') }),
    pass([file('b', '\n\n')], { files: named('a', 'b') }),
  ),
  home(
    'the ends of the lines',
    pass(
      [
        database(),
        file(
          'a',
          `\uFEFF\n\r\n${csv(line(), '', line({ Date: at(1) })).replaceAll('\n', '\r\n')}\r\n${line({ Date: at(2) })}`,
        ),
      ],
      { files: named('a') },
    ),
  ),
  home(
    'a file that is no text silences all',
    pass(
      [database(...asked('a', 0)), file('a', csv(line())), { hex: `${hexOf(csv(line()))}ff`, path: 'exports/b.csv' }],
      {
        files: named('a', 'b'),
      },
    ),
    // Half of a letter at the end.
    pass([{ hex: `${hexOf(csv(line()))}c3`, path: 'exports/b.csv' }], { files: named('a', 'b') }),
  ),
  one('quotes anywhere', [
    line({ Model: '"' }),
    `${at(1)},u,Included,gp"t-"5,No,0,10,0,2,12,0.1`,
    `${at(2)},u,Included,"gpt""-5",No,0,10,0,2,12,0.1`,
    `${at(3)},u,Included,gpt-5,No,0,"1,000",0,2,12,"0.1`,
    `${at(4)},u,Included,"gpt-5,No,0,10,0,2,12,0.1`,
  ]),
  one('counts of any spelling', [
    ...counts(
      'Input (w/o Cache Write)',
      '1',
      ' 1 ',
      '',
      ' ',
      '007',
      '1,000',
      '1,00',
      '1000,000',
      ',100',
      '1,000,000',
      '1.0',
      '1e3',
      '-1',
      '+1',
      'one',
      '٣',
    ),
    ...counts(
      'Output Tokens',
      '\u00a04\u00a0',
      '4\u200b',
      LARGEST,
      '9007199254740992',
      '18446744073709551615',
      '18446744073709551616',
    ).map((said) => said.replace(at(0).slice(0, 13), '2026-07-15T08')),
  ]),
  one('counts that add up to too much', [
    line({ 'Input (w/o Cache Write)': LARGEST, 'Output Tokens': '0' }),
    line({ 'Input (w/o Cache Write)': LARGEST, 'Output Tokens': '1' }),
    line({ Date: at(1), 'Input (w/o Cache Write)': LARGEST, 'Output Tokens': '0' }),
    line({ Date: at(2), 'Input (w/o Cache Write)': '3', 'Output Tokens': '0' }),
    line({ Date: at(3), 'Input (w/o Cache Write)': '3', 'Output Tokens': '0' }),
  ]),
  one('no tokens', [
    line({ 'Input (w/o Cache Write)': '0', 'Output Tokens': '0' }),
    line({ Cost: 'free', 'Input (w/o Cache Write)': '0', 'Output Tokens': '' }),
    line({ Cost: 'free', 'Input (w/o Cache Write)': 'none', 'Output Tokens': '' }),
  ]),
  one(
    'costs of any spelling',
    costs(
      '$1',
      '1',
      '01.50',
      ' $2.25 ',
      '',
      ' ',
      '$ 1',
      '1.',
      '.5',
      '-1',
      '1e2',
      '1,000',
      '$$1',
      '0.1',
      '0.2',
      '9'.repeat(400),
      '9'.repeat(30),
      '0.0000001',
    ),
  ),
  one('a whole cost in dollars', [line({ Cost: '2.00', Kind: 'On-Demand' }), line({ Cost: '2', Date: at(1) })]),
  one('dates of any spelling', [
    ...[
      '2026-07-14T08:00:00Z',
      '2026-07-14T08:00:01.5Z',
      '2026-07-14T08:00:02.123456Z',
      '2026-07-14T10:00:03+02:00',
      '2026-07-14T10:00:04',
      '2026-07-14 10:00:05',
      '2026-07-14 10:01',
      '2026-07-14',
      ' 2026-07-14T08:00:06Z ',
      '',
      'yesterday',
      '2026-13-01T00:00:00Z',
      '2026-02-30T00:00:00Z',
      '2026-07-14T24:00:00Z',
      '2026-07-14T25:00:00Z',
    ].map((date) => line({ Date: date })),
  ]),
  one(
    'dates as a spreadsheet writes them',
    [
      '7/15/2026 13:00',
      '7/15/2026, 1:30:00\u202FPM',
      '15-Jul-26 14:00',
      'Wednesday, July 15, 2026 2:30 PM',
      '15 Jul 2026 15:00 GMT+0300 (Moscow Standard Time)',
      '2026/07/15 15:30:10.5 UTC',
      '15/07/2026 16:00',
      '15.07.2026',
    ].map((date, index) => line({ Date: date, 'Output Tokens': `${index + 1}` })),
  ),
  home(
    'dates that were cut',
    pass([database(), file('a', cutDates(['2026-10-14T08:31:45.678Z', '1999-12-31T08:31:45+02:00']))], {
      files: named('a'),
    }),
  ),
  home(
    'dates with a zero byte',
    pass(
      [
        database(),
        file(
          'a',
          cutDates(['2026-10-14T08:31:45.678Z'], (rest) => `\u0000${rest}`),
        ),
      ],
      {
        files: named('a'),
      },
    ),
  ),
  home('no date in its place', pass([database(), file('a', datedLast(NO_DATES))], { files: named('a') })),
  one('the rest of a line that was cut', [
    line(),
    '12,0.3333333333333333',
    '0,1,12,0.1',
    '0.1',
    'gpt-5,No,0,3,0,1,12,',
  ]),
  one('models', [
    line({ Model: '' }),
    line({ Date: at(1), Model: ' \u00a0' }),
    line({ Date: at(2), Model: ' auto ' }),
    line({ Date: at(3), Model: 'claude-4.5-sonnet-thinking', 'Output Tokens': '1' }),
    line({ Date: at(4), Model: 'no such model' }),
    line({ Date: at(5), Model: 'éclair' }),
    line({ Date: at(6), Model: 'constructor' }),
  ]),
  one('the models of a Session, by their tokens', [
    line({ Model: 'gpt-5' }),
    line({ Date: at(1), Model: 'gpt-5.1' }),
    line({ Date: at(2), Model: 'gpt-5.1' }),
    line({ Date: at(3), Model: 'gpt-5' }),
  ]),
  home(
    'only the requests of one person',
    pass([database(), file('a', csv(line(), line({ Cost: 'free', User: 'x' }), line({ Date: at(1), User: 'x' })))], {
      files: named('a'),
      user: 'x',
    }),
    pass([], { files: named('a'), user: '' }),
    pass([], { files: named('a'), user: 'X' }),
  ),
  one(
    'the ends of a window',
    [
      line({ Date: at(-3, -1) }),
      line({ Date: at(-3) }),
      line({ Date: at(60) }),
      line({ Date: at(60, 1) }),
      line({ Date: at(116, 59_999) }),
      line({ Date: at(117) }),
      line({ Date: at(119, 59_999) }),
      line({ Date: at(120) }),
      line({ Date: at(179) }),
      line({ Date: at(180) }),
      line({ Date: at(180, 1) }),
    ],
    [asked('a', 0), asked('b', 120)],
  ),
  one(
    'the nearest beginning, and then the fewest tokens',
    [
      line({ Date: at(-1) }),
      line({ Date: at(1) }),
      line({ Date: at(1, 1) }),
      line({ Date: at(40) }),
      line({ Date: at(41, 500) }),
      line({ Date: at(80) }),
    ],
    [
      asked('a', 0, {}, { inputTokens: 5, outputTokens: 1 }),
      asked('b', 2, {}, { inputTokens: 4, outputTokens: 1 }),
      asked('c', 40, {}, { inputTokens: 4 }),
      asked('d', 40),
      asked('e', 43),
      asked('f', 80),
      asked('g', 80),
      asked('without a date', 0, { createdAt: undefined }),
    ],
  ),
  one(
    'what a conversation keeps',
    [
      line({ Cost: '$1.10', Kind: 'On-Demand' }),
      line({ Date: at(1), Model: 'gpt-5.1' }),
      line({ Date: at(2), Model: 'gpt-5.1' }),
    ],
    [
      asked(
        'a',
        0,
        { totalLinesAdded: 5, totalLinesRemoved: 2, usageData: { 'gpt-5': { amount: 1, costInCents: 4 } } },
        { inputTokens: 5 },
      ),
      asked('untouched', 300, { usageData: { 'gpt-5': { amount: 1, costInCents: 4 } } }),
      [message('no date', 'a', { tokenCount: { inputTokens: 3 }, type: 2 })],
    ],
  ),
  one(
    'a conversation without a question',
    [line()],
    [[conversation('a', { createdAt: START }), message('a', 'a', { tokenCount: { inputTokens: 3 }, type: 2 })]],
  ),
  one('the gap between two Sessions of nobody', [
    line(),
    line({ Date: at(5) }),
    line({ Date: at(10, 1) }),
    line({ Date: at(10, 1), 'Output Tokens': '7' }),
  ]),
  one(
    'other rules',
    [
      line({ Date: at(-1, -1) }),
      line({ Date: at(-1) }),
      line({ Date: at(2) }),
      line({ Date: at(2, 1) }),
      line({ Date: at(3) }),
      line({ Date: at(3, 1002) }),
    ],
    [asked('a', 0)],
    { rules: { clusterGapMs: 1000, maxSessionSpanMs: 2 * MINUTE, reconcileWindowMs: MINUTE } },
  ),
  home(
    'a database that cannot be read',
    pass([{ path: STATE, text: 'no database' }, file('a', csv(line(), line({ Cost: 'free' })))], {
      files: named('gone', 'a'),
    }),
    pass([file('b', 'no export')], { files: named('gone', 'b') }),
  ),
  home(
    'exports that are missing',
    pass([database(...asked('a', 0), damagedCounter()), file('a', csv(line({ Cost: 'free' })))], {
      directory: '{home}/nowhere',
      files: named('b', 'a', 'c'),
    }),
    pass([], { directory: '{home}/nowhere', files: [] }),
  ),
  home(
    'the files of a directory',
    pass(
      [
        database(),
        { ...file('a', csv(line({ Date: at(2) }))), path: 'given/USAGE.CSV' },
        { ...file('a', 'no export'), path: 'given/usage.csv.txt' },
        { ...file('a', 'no export'), path: 'given/within.csv/usage.csv' },
        file('b', csv(line({ User: 'first' }), line({ Date: at(1) }))),
      ],
      { directory: '{home}/given', files: named('b') },
    ),
    pass([{ link: '{home}/exports/b.csv', path: 'links/link.csv' }], { directory: '{home}/links', files: [] }),
    pass([{ link: '{home}/given', path: 'linked' }], { directory: '{home}/linked', files: [] }),
    pass([], { directory: '{home}/exports/b.csv', files: [] }),
  ),
  home(
    'exports behind a directory that is a link',
    pass(
      [
        database(),
        file('a', csv(line())),
        file('b', csv(line({ Date: at(4) })), 2),
        { link: '{home}/exports', path: 'linked' },
      ],
      { files: ['{home}/linked/a.csv'] },
    ),
    pass([], { files: ['{home}/linked/a.csv', '{home}/linked/b.csv'] }),
    pass([{ ...file('c', csv(line({ Date: at(8) }))), path: 'exports/within/c.csv' }], {
      directory: '{home}/linked/within',
      files: [],
    }),
    pass([{ link: '{home}/exports/a.csv', path: 'exports/link.csv' }], { files: ['{home}/linked/link.csv'] }),
  ),
  home(
    'a directory instead of an export',
    pass([database(...asked('a', 0)), file('a', csv(line()))], { files: ['{home}/exports'] }),
  ),
  ...[
    [
      [0, 1, 2],
      [1, 2, 3],
    ],
    [
      [0, 1, 2],
      [3, 2, 1],
    ],
    [
      [2, 0, 1],
      [2, 1, 3],
    ],
    [
      [1, 2, 0],
      [1, 1, 1],
    ],
  ].map(([order, ages]) =>
    home(
      `Sessions that grow together, ${order} of the ages ${ages}`,
      pass(growing(order, ages), { files: named(...order.map((_index, place) => `${place}`)) }),
    ),
  ),
  home(
    'a request that went to a conversation',
    pass(
      [
        database(...asked('a', 0)),
        file('a', csv(line({ Date: at(1) }), line({ Date: at(61) }))),
        file('b', csv(line({ Date: at(2) }), line({ Date: at(65) })), 2),
      ],
      { files: named('a', 'b') },
    ),
  ),
  home(
    'a request of a conversation within a Session of nobody',
    pass(
      [
        database(...asked('a', 10)),
        file('a', csv(line({ Date: at(10) }))),
        file('b', csv(line({ Date: at(0) }), line({ Date: at(20) })), 2),
      ],
      {
        files: named('a', 'b'),
        rules: { clusterGapMs: 30 * MINUTE, maxSessionSpanMs: 60 * MINUTE, reconcileWindowMs: MINUTE },
      },
    ),
  ),
  home(
    'one file under two names',
    pass(
      [
        database(),
        file('a', csv(line(), line({ Cost: 'free' }))),
        { ...file('b', csv(line({ Date: at(4) }))), path: 'given/b.csv' },
      ],
      {
        directory: '{home}/given',
        files: ['{home}/given/b.csv', '{home}/given/b.csv', ...named('a')],
      },
    ),
  ),
  home(
    'exports beyond the most',
    pass(
      [
        database(),
        ...Array.from({ length: 65 }, (_none, index) => file(`${index}`, csv(line({ Date: at(index) })), index)),
      ],
      { files: named(...Array.from({ length: 64 }, (_none, index) => `${index}`)) },
    ),
    pass([], { files: named(...Array.from({ length: 65 }, (_none, index) => `${index}`)) }),
  ),
  one(
    'a line of somebody else that says nonsense',
    [line({ User: 'one' }), line({ Cost: 'free', User: 'two' }), line({ Date: 'then', User: 'two' })],
    [],
    { user: 'one' },
  ),
  one('a kind in other letters', [
    line({ Cost: '1', Kind: 'included' }),
    line({ Cost: '2', Date: at(1), Kind: 'ON-DEMAND' }),
    line({ Cost: '3', Date: at(2), Kind: ' Included' }),
  ]),
  home(
    'an export with its extension in other letters',
    pass([database(), { ...file('a', csv(line())), path: 'exports/A.CSV' }], { directory: '{home}/exports' }),
  ),
  one(
    'another conversation that began as long before as is still nearby',
    [line({ Date: at(5) })],
    [asked('a', 0), asked('b', 5)],
    { rules: { clusterGapMs: MINUTE, maxSessionSpanMs: 60 * MINUTE, reconcileWindowMs: 5 * MINUTE } },
  ),
  home(
    'an earlier Session of nobody that ended shortly before a conversation',
    pass(
      [
        database(...asked('a', 10)),
        file('a', csv(line({ Date: at(5) }), line({ Date: at(8) })), 1),
        file('b', csv(line({ Date: at(1) })), 2),
      ],
      { files: named('a', 'b') },
    ),
  ),
];
function damagedCounter() {
  return entry('bubbleId:damaged:a', JSON.stringify({ tokenCount: { inputTokens: -1 }, type: 2 }));
}

const requestOf = () => {
  const [Kind, Cost] = pick([
    ['Included', '0.1'],
    ['Included', '$0.20'],
    ['On-Demand', '0.3333333333333333'],
    ['On-Demand', '1'],
    ['Free', '4'],
    ['Included', ''],
  ]);
  return {
    'Cache Read': pick(['0', '', '1,234']),
    Cost,
    Date: at(below(130), pick([0, 0, 1, 30_000])),
    'Input (w/ Cache Write)': pick(['0', '3']),
    'Input (w/o Cache Write)': `${below(6)}`,
    Kind,
    Model: pick(['gpt-5', 'gpt-5', 'gpt-5', 'claude-4.5-sonnet', 'composer-1', 'auto', '']),
    'Output Tokens': `${below(4)}`,
    User: pick(['one@example.com', 'one@example.com', 'x']),
  };
};
/**
 * What a person, a spreadsheet or a disk may do to an export. No line breaks within the seconds of a date: for JavaScript
 * the rest, as `5.678Z`, is a date of another century, and the Rust collector takes it for none.
 */
const spoiled = (text) => {
  const somewhere = below(text.length + 1);
  const inDate = text.slice(somewhere).match(REST_OF_A_DATE)?.[0] ?? '';
  const place = somewhere + inDate.length;
  return pick([
    text.slice(0, place),
    `${text.slice(0, place)}${pick(['"', ',', '\n', '\r', '$', ' ', 'é', '\u0000', '-'])}${text.slice(place)}`,
    text.replaceAll('\n', '\r\n'),
    `\uFEFF${text}`,
    text.replaceAll(',', ';'),
  ]);
};
const shuffled = (columns) => {
  const left = [...columns];
  return Array.from(columns, () => left.splice(below(left.length), 1)[0]);
};
const textOf = (requests) => {
  const columns = chance(0.2) ? shuffled(COLUMNS) : COLUMNS;
  const text = [columns.map(cell).join(','), ...requests.map((request) => line(request, columns)), ''].join('\n');
  return chance(0.12) ? spoiled(text) : text;
};

export const homeOf = () => {
  const requests = Array.from({ length: 3 + below(30) }, requestOf);
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'].slice(0, below(7));
  const begun = ids.flatMap((id) =>
    asked(
      id,
      below(120),
      chance(0.1) ? { createdAt: undefined } : { totalLinesAdded: below(9) },
      chance(0.4) ? { inputTokens: below(5), outputTokens: below(3) } : null,
    ),
  );
  const names = ['0', '1', '2', '3', '4'].slice(0, below(6));
  const exported = (name) => file(name, textOf(requests.filter(() => chance(0.6))), below(6));
  const wanted = () => ({
    files: named(...names.filter(() => chance(0.9)), ...several(1, () => 'gone')),
    ...(chance(0.3) ? { directory: pick(['{home}/given', '{home}/nowhere']) } : {}),
    ...(chance(0.2) ? { user: pick(['x', 'one@example.com', '']) } : {}),
    ...(chance(0.2)
      ? {
          rules: {
            clusterGapMs: pick([1, MINUTE, 20 * MINUTE]),
            maxSessionSpanMs: pick([1, 10 * MINUTE, 600 * MINUTE]),
            reconcileWindowMs: pick([1, 10 * MINUTE, 90 * MINUTE]),
          },
        }
      : {}),
  });
  let isDatabase = chance(0.9);
  const first = [
    isDatabase ? database(...begun) : { path: STATE, text: 'no database' },
    ...names.map(exported),
    { ...exported('given'), path: 'given/usage.csv' },
  ];
  /** Another conversation, or one that began at another time. */
  const conversed = () => {
    const entries = asked(pick(['a', 'g', 'h']), below(120));
    const changes = isDatabase
      ? [{ path: STATE, sql: entries.join('\n') }]
      : [{ isGone: true, path: STATE }, database(...entries)];
    isDatabase = true;
    return changes;
  };
  const later = several(2, () =>
    pass(several(2, () => (names.length > 0 && chance(0.6) ? [exported(pick(names))] : conversed())).flat(), wanted()),
  );
  return { passes: [pass(first, wanted()), ...later] };
};
