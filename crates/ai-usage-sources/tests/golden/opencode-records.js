/** Statements that make synthetic databases of OpenCode, the same ones for the same seed. */
import { below, chance, maybe, pick, several } from './claude-records';

export const LIVE = '.local/share/opencode/opencode.db';
export const STABLE = '.local/share/opencode/opencode-stable.db';
/** Where OpenCode keeps it on macOS. A home may be shared. */
export const OF_MACOS = 'Library/Application Support/opencode/opencode.db';
export const START = Date.parse('2026-08-20T10:00:00Z');

/** The tables as OpenCode makes them, and as nobody makes them: there any column holds any value. */
const TABLES = {
  first: {
    session:
      'id TEXT PRIMARY KEY, parent_id TEXT, title TEXT, directory TEXT, summary_additions INTEGER, summary_deletions INTEGER',
    message: 'id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT',
    part: 'id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT',
  },
  current: {
    session_v2:
      'id TEXT PRIMARY KEY, parent_id TEXT, title TEXT, directory TEXT, summary_additions INTEGER, summary_deletions INTEGER',
    session_message: 'id TEXT PRIMARY KEY, session_id TEXT, type TEXT, time_created INTEGER, data TEXT',
  },
};
const COMPLETED = /"completed":\d+/;
const withoutTypes = (columns) => columns.replaceAll(/ (TEXT|INTEGER|PRIMARY KEY)/g, '');

/** A value as SQL writes it. JSON and other texts are texts, and `{ sql }` is written as it is. */
export const sql = (value) => {
  if (value === null || value === undefined) {
    return 'NULL';
  }
  if (typeof value === 'object') {
    return value.sql;
  }
  return typeof value === 'number' ? String(value) : `'${value.replaceAll("'", "''")}'`;
};
export const insert = (table, ...values) => `INSERT INTO ${table} VALUES (${values.map(sql).join(', ')});`;
export const tables = (layout, isStrict = true) =>
  Object.entries(TABLES[layout])
    .map(([name, columns]) => `CREATE TABLE ${name} (${isStrict ? columns : withoutTypes(columns)});`)
    .join('\n');

/** JSON with members written as they are given, so that a number can be `1e400` and a member can come twice. */
const written = (members) =>
  `{${members
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => `"${name}":${value}`)
    .join(',')}}`;
const text = (value) => (value === undefined ? undefined : JSON.stringify(value));

const ODD_COUNTS = [
  ...['-1', '1.5', '7.0', '-0.0', '"7"', 'true', '1e400', '1e3', '{}', '[3]'],
  ...['9007199254740991', '9007199254740992', '9007199254740993', '99999999999999999999'],
];
const count = (odds) => {
  if (chance(odds)) {
    return pick(ODD_COUNTS);
  }
  return pick([String(below(5000)), String(below(5000)), '0', 'null', undefined]);
};
const PROVIDERS = [
  ...['openai', 'openai', 'anthropic', 'opencode', 'opencode-go', 'cursor', 'claude-agent', 'claude-agent'],
  ...['github-copilot', ' openai ', '', 'a/b', 'openai/b', '\u{feff}claude-agent', 'é😀', 'x'.repeat(513)],
];
const MODELS = [
  ...['gpt-5.5', 'gpt-5.5', 'gpt-5.3-codex', 'claude-sonnet-4-5', 'claude-opus-4-6', 'minimax-m3', 'big-pickle'],
  ...['deepseek-chat', 'deepseek-v4-flash', 'openai/gpt-5.5', 'qwen-free', 'b/c', '', ' gpt-5.5', 'x'.repeat(512)],
];
const DATES = [
  ...['"2026-08-20T10:00:05.250Z"', '"7/15/2026 13:00 GMT+0200"', '"2026-07"', '"5 GMT"', '"x"'],
  ...['1.5', 'null', '8640000000000001', '-5', 'true', '{}', '1e400'],
];
const date = (at, odds) => (chance(odds) ? pick([...DATES, undefined]) : String(at));
const COSTS = ['0', '0', '0.5', '0.1', '0.0123', '2', '3.7e-5'];
const cost = (odds) =>
  chance(odds) ? pick(['null', undefined, '-1', '"1"', 'true', '1e400', '1e308', '1.7e308', '-0.0']) : pick(COSTS);

const tokensOf = (odds) => {
  if (chance(odds)) {
    return pick(['null', undefined, '[]', '7', '{}', '"many"', '{"cache":7}', '{"input":1,"input":2}']);
  }
  return written([
    ['input', count(odds)],
    ['output', count(odds)],
    ['reasoning', count(odds)],
    ['cache', maybe(0.8, () => written(['read', 'write'].map((name) => [name, count(odds)])))],
  ]);
};

const usage = ({ at, odds, isNested, others = [] }) => {
  const [provider, model] = [text(pick(PROVIDERS)), text(pick(MODELS))];
  const names = isNested
    ? [['model', written([...pick([[], [['variant', '"high"']]]), ['id', model], ['providerID', provider]])]]
    : [
        ['providerID', maybe(1 - odds, () => provider)],
        ['modelID', maybe(1 - odds, () => model)],
      ];
  const end = at + below(90_000) - (chance(odds) ? 60_000 : 0);
  return written([
    ...others,
    ...names,
    [
      'time',
      maybe(1 - odds, () =>
        written([
          ['created', date(at, odds)],
          ['completed', date(end, odds)],
        ]),
      ),
    ],
    ['tokens', tokensOf(odds)],
    ['cost', cost(odds)],
  ]);
};

const DAMAGED = ['{', '', 'null', '[]', '7', "{role:'assistant'}", null, { sql: "x'7b7d'" }, { sql: "x'ff'" }];
const TYPES = [
  'user',
  'idle',
  'synthetic',
  'system',
  'model-switched',
  'agent-switched',
  'new/type 😀',
  'x'.repeat(70),
];
const TOOL = { type: 'tool', tool: 'read', name: 'read', state: { status: 'completed' } };
const PARTS = [
  ...[TOOL, TOOL, { type: 'text', text: 'Go' }, { type: 'file' }],
  ...[
    { type: 'text', synthetic: true },
    { type: 'text', synthetic: false },
    { type: 'reasoning', text: 'So' },
  ],
];

const SKILLS = ['deploy', 'deploy', 'review', 'code-review'];
const ODD_NAMES = ['""', '" "', '" review\\n"', '7', 'null', undefined, text('é'.repeat(512)), text('é'.repeat(513))];
const ODD_STATES = ['null', '[]', '7', '{}', '"completed"', '1e400', undefined];
/** A member as it should be, or now and then as it should not. */
const mostly = (odds, value, others) => (chance(odds) ? pick(others) : value);
/**
 * A call of the tool that loads a Skill, as JSON. There are few ids, so that two calls have the same one now and then, in
 * one database or in two.
 */
const useOf = ({ at, odds, isCurrent }) => {
  const id = mostly(odds, text(`call_${below(40)}`), [...ODD_NAMES, text(` call_${below(40)} `)]);
  const skill = () => mostly(odds, text(pick(SKILLS)), ODD_NAMES);
  const directory = () => mostly(odds, text(`{home}/skills/${pick(SKILLS)}`), [...ODD_NAMES, text('/x'.repeat(2049))]);
  const state = [
    ['status', mostly(odds, text(pick(['completed', 'completed', 'error', 'running'])), ['true', undefined])],
    ['input', mostly(odds, written([['name', skill()]]), ODD_STATES)],
    [
      'metadata',
      maybe(0.8, () => {
        const said = written([
          ['name', skill()],
          ['dir', maybe(0.9, directory)],
        ]);
        return mostly(odds, said, ODD_STATES);
      }),
    ],
    ['time', maybe(0.7, () => mostly(odds, written([['start', date(at, odds)]]), ODD_STATES))],
    ['output', text('# What to do')],
  ];
  return written([
    ['type', '"tool"'],
    ...(isCurrent ? [['name', '"skill"']] : [['tool', '"skill"']]),
    [isCurrent ? 'id' : 'callID', id],
    ['state', mostly(odds / 4, written(state), ODD_STATES)],
    ['time', maybe(isCurrent ? 0.9 : 0.1, () => written([['created', date(at + 1, odds)]]))],
    // Another name, or one that is there twice.
    ...(chance(odds / 2)
      ? [
          pick([
            ...['tool', 'name', 'type'].map((name) => [name, pick(['"read"', '"skill"', 'null'])]),
            ['id', '"other"'],
          ]),
        ]
      : []),
  ]);
};
const partOf = (said) => (chance(0.4) ? useOf(said) : JSON.stringify(pick(PARTS)));
/** When a row was made, which counts where nothing else says it. */
const made = (at, odds) =>
  mostly(odds / 2, at, [null, 'soon', '2026-08-20T10:00:05Z', at + 0.5, -5, 8_640_000_000_000_001]);
const TITLES = [
  ...['Fix the parser', 'Fix the parser', ' Two\n words ', 'New session', 'new session ...…', 'ACP', 'acp session'],
  ...['New session of work', 'é😀', '', null],
];
export const FOLDERS = [
  '{home}/work/alpha',
  '{home}/work/alpha/web/../src',
  '{home}/work/beta',
  '/nowhere/é//',
  '/',
  'here',
  '',
  null,
];
const LINES = [0, 0, 12, 340, null, -1];

/** What all databases of a home take their ids from, so that they share Sessions and messages. */
export const idsOf = () => ({
  sessions: ['ses_b', 'ses_a', 'ses_0123456789é', 'S', '😀', '\uff5e', '7', ''].slice(0, 2 + below(7)),
  message: 0,
});

const sessionRow = (table, id, ids) =>
  insert(
    table,
    id,
    pick([null, null, null, '', pick(ids.sessions), 'ses_unknown']),
    pick(TITLES),
    pick(FOLDERS),
    pick(LINES),
    pick(LINES),
  );

const firstMessage = (ids, session, at, odds) => {
  ids.message += 1;
  const id = `msg_${String(ids.message).padStart(3, '0')}`;
  const isCall = chance(0.7);
  const role = isCall ? 'assistant' : pick(['user', 'user', 'user', 'system', 'odd role', '', null, 7]);
  const data = chance(odds / 2)
    ? pick(DAMAGED)
    : usage({ at, odds, isNested: chance(0.1), others: [['role', JSON.stringify(role)]] });
  const parts = several(3, () => {
    ids.message += 1;
    const part = chance(odds / 2) ? pick(DAMAGED) : partOf({ at, odds, isCurrent: false });
    return insert('part', `prt_${ids.message}`, id, session, made(at, odds), part);
  });
  return { id, session, at, data, role, statements: [insert('message', id, session, at, data), ...parts] };
};

const NO_PARTS = ['"tool"', '7', 'null', JSON.stringify([TOOL])];
const contentOf = (at, odds) =>
  chance(odds)
    ? pick(['null', '7', '{"a":{"type":"tool"}}', undefined, '"tool"'])
    : `[${several(4, () => (chance(0.2) ? pick(NO_PARTS) : partOf({ at, odds, isCurrent: true }))).join(',')}]`;

const currentMessage = (ids, session, at, odds) => {
  ids.message += 1;
  const id = `msg_${String(ids.message).padStart(3, '0')}`;
  const type = pick(['assistant', 'assistant', 'assistant', 'user', 'user', 'compaction', pick(TYPES)]);
  const others = [['content', contentOf(at, odds)]];
  const data = chance(odds / 2) ? pick(DAMAGED) : usage({ at, odds, isNested: true, others });
  return insert('session_message', id, session, type, made(at, odds), data);
};

/**
 * What OpenCode made of a message when it went over to the current layout. What the copy says of Skills has other ids than
 * the original here, so that it shows when it is taken.
 */
const copyOf = ({ id, session, at, data, role }) => {
  const type = role === 'assistant' || role === 'user' ? role : 'synthetic';
  const isObject = typeof data === 'string' && data.startsWith('{"');
  const copied = () => `{"content":[${several(2, () => useOf({ at, odds: 0, isCurrent: true })).join(',')}],`;
  const later = isObject ? data.replace(COMPLETED, `"completed":${START + 1e9}`).replace('{', copied) : data;
  return insert('session_message', id, session, type, at, later);
};

/** Rows that no table of OpenCode allows: an id twice or of another type, or none at all. */
const oddRows = (hasFirst) => {
  const rows = hasFirst
    ? [
        insert('session', 5, null, 'Number', '/work', 1, 1),
        insert('session', 'ses_a', null, 'Again', '/work', '3', 1.0),
        insert('session', 'ses_b', null, 'Halves', '/work', 1.5, 2),
        insert('part', 'p', 'm', null, 1, JSON.stringify(TOOL)),
        insert('part', 'p', null, 'ses_a', 1, JSON.stringify(TOOL)),
        insert('part', 'p', 'm', 5, 1, useOf({ at: START, odds: 0 })),
        insert('part', 'p', 9, 'ses_a', '2026-08-20T10:00:05Z', useOf({ at: START, odds: 0 })),
        insert('part', 'p', null, ' ses_a ', 1, useOf({ at: START, odds: 0 })),
        insert('message', 9, 'ses_a', 1, usage({ at: START, odds: 0, others: [['role', '"assistant"']] })),
        insert('message', null, 'ses_b', 'x', usage({ at: START, odds: 0, others: [['role', '"assistant"']] })),
      ]
    : [
        insert('session_v2', 5, null, 'Number', '/work', 1, 1),
        insert('session_v2', 'ses_a', null, 'Again', '/work', '3', 1.0),
        insert('session_v2', 'ses_a', null, 'And again', '/work', 3, 1),
        insert('session_message', 'u', null, 'user', 1, '{}'),
        insert('session_message', 'u', 'ses_a', null, 1, '{}'),
        insert('session_message', 'u', 'ses_a', 7, 1, '{}'),
        insert('session_message', 9, 'ses_a', 'assistant', '1', usage({ at: START, odds: 0, isNested: true })),
        insert('session_message', null, 'ses_b', 'assistant', 2.5, usage({ at: START, odds: 0, isNested: true })),
      ];
  return rows.filter(() => chance(0.4));
};

/** The statements that make a database, and what is needed to go on with it. */
export const databaseOf = (ids) => {
  const [hasFirst, hasCurrent] = pick([
    [true, false],
    [false, true],
    [true, true],
    [true, true],
    [chance(0.8), chance(0.8)],
  ]);
  const isStrict = chance(0.8);
  // Most databases have nothing wrong.
  const odds = pick([0, 0.02, 0.1, 0.4]);
  const at = () => START + below(5_000_000);
  const first = hasFirst ? several(12, () => firstMessage(ids, pick(ids.sessions), at(), odds)) : [];
  const copied = hasCurrent ? first.filter(() => chance(0.5)).map(copyOf) : [];
  const own = hasCurrent ? several(10, () => currentMessage(ids, pick(ids.sessions), at(), odds)) : [];
  const described = (table) => ids.sessions.filter(() => chance(0.9)).map((id) => sessionRow(table, id, ids));
  const statements = [
    ...(chance(0.3) ? ['PRAGMA journal_mode = WAL;'] : []),
    'BEGIN;',
    'CREATE TABLE kv (key, value);',
    ...(hasFirst ? [tables('first', isStrict), ...described('session')] : []),
    ...(hasCurrent ? [tables('current', isStrict), ...described('session_v2')] : []),
    ...first.flatMap((message) => message.statements),
    ...copied,
    ...own,
    ...(isStrict || !(hasFirst || hasCurrent) ? [] : oddRows(hasFirst)),
    'COMMIT;',
  ];
  return { hasFirst, hasCurrent, odds, statements };
};

/** What OpenCode writes to a database between two collections. */
export const changesOf = ({ hasFirst, hasCurrent, odds }, ids) => {
  const at = START + 6_000_000 + below(1_000_000);
  const session = pick(ids.sessions);
  if (hasCurrent) {
    return pick([
      [currentMessage(ids, session, at, odds)],
      [`UPDATE session_v2 SET title = 'Another title' WHERE id = ${sql(session)};`],
      [`DELETE FROM session_message WHERE session_id = ${sql(session)};`],
    ]);
  }
  if (hasFirst) {
    return pick([
      firstMessage(ids, session, at, odds).statements,
      [`DELETE FROM message WHERE session_id = ${sql(session)};`],
      [`DELETE FROM part WHERE session_id = ${sql(session)};`],
      ['DROP TABLE part;'],
      [tables('current'), sessionRow('session_v2', session, ids), currentMessage(ids, session, at, odds)],
    ]);
  }
  return ['DROP TABLE kv;'];
};
