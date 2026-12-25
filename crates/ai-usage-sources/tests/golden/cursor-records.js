/** Synthetic databases of Cursor, the same ones for the same seed. */
import { chance, maybe, pick, several, uuid } from './claude-records';

const USER = '.config/Cursor/User';
export const STATE = `${USER}/globalStorage/state.vscdb`;
export const FOLDERS = `${USER}/workspaceStorage`;
export const STATE_OF_MACOS = 'Library/Application Support/Cursor/User/globalStorage/state.vscdb';
export const STATE_OF_WINDOWS = 'AppData/Roaming/Cursor/User/globalStorage/state.vscdb';

const TABLE = 'CREATE TABLE cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);';
const ITEMS = 'CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);';

/** A value of SQL: a text, a number, a null, or the bytes of a buffer. */
export const sql = (value) => {
  if (value === null || typeof value === 'number') {
    return String(value);
  }
  return typeof value === 'string' ? `'${value.replaceAll("'", "''")}'` : `X'${value.toString('hex')}'`;
};
/** A text that is none, as its bytes. */
export const damaged = (text) => ({
  toString: () => `CAST(X'${Buffer.from(text, 'latin1').toString('hex')}' AS TEXT)`,
});
const spelled = (value) =>
  value !== null && typeof value === 'object' && !Buffer.isBuffer(value) ? `${value}` : sql(value);

export const entry = (key, value) => `INSERT INTO cursorDiskKV VALUES (${spelled(key)}, ${spelled(value)});`;
export const conversation = (id, value) => entry(`composerData:${id}`, typeof value === 'string' ? value : json(value));
export const message = (id, name, value) =>
  entry(`bubbleId:${id}:${name}`, typeof value === 'string' ? value : json(value));
const json = (value) => (value === null || Buffer.isBuffer(value) ? value : JSON.stringify(value));

export const database = (...entries) => ({ path: STATE, sql: [TABLE, ...entries].join('\n') });

/** The directory of a folder that was opened: its description, and the list of the conversations that were held there. */
export const folder = (name, address, conversations, { place = FOLDERS, key = 'composer.composerData' } = {}) => [
  { path: `${place}/${name}/workspace.json`, text: address === null ? '{}' : JSON.stringify({ folder: address }) },
  {
    path: `${place}/${name}/state.vscdb`,
    sql: `${ITEMS}\nINSERT INTO ItemTable VALUES (${sql(key)}, ${spelled(
      Array.isArray(conversations)
        ? JSON.stringify({ allComposers: conversations.map((composerId) => ({ composerId })) })
        : conversations,
    )});`,
  },
];

/** Deeper than some programs read. */
export const NESTED = `${'['.repeat(200)}${']'.repeat(200)}`;

/** Counters as they are written in JSON. */
const COUNTERS = ['0', '7', '12', '40', '900', '1200', '3', '5.0', '1e3', '-0', 'null'];
const NO_COUNTERS = ['-1', '1.5', '"7"', 'true', '9007199254740992', '1e999', '[1]', '{}', '""', '-0.5'];
const LARGE = ['9007199254740991', '9007199254740000', '4503599627370496'];
const counter = () => {
  if (chance(0.04)) {
    return pick(NO_COUNTERS);
  }
  return pick(chance(0.03) ? LARGE : COUNTERS);
};
const CENTS = ['0', '12', '3.25', '0.1', '0.2', '1e-7', '1234.5', 'null', '1e308', '-0'];
const NO_CENTS = ['-1', '"3"', '1e999', '[]', 'false'];
const MODELS = [
  'claude-4.6-opus-high',
  'gpt-5.5',
  'gpt-5.5-high',
  'default',
  'composer-1',
  'unheard-of-model',
  '12',
  '3',
  '007',
  'é😀',
  ' ',
];
const NAMES = [
  '""',
  '"Fix the login"',
  '"  spaced\\tname "',
  '"é😀"',
  '"a\\"b"',
  '" "',
  '7',
  'null',
  '["x"]',
  '"\\u00e9"',
];
const TEXTS = [
  '"Fix the login form"',
  '" Fix\\tit,\\n then run   the tests "',
  '"ok"',
  '" a\\u0085b "',
  '"é😀"',
  '""',
  '"\\ufeff Why? \\ufeff"',
  '"<system-reminder>Not typed by a person</system-reminder>"',
  '"[Request interrupted by user]"',
  '"# AGENTS.md instructions"',
  '7',
  'null',
  '{"text":"x"}',
];

/** The members in some order, of which one may come twice and others that nobody knows. */
const object = (members) => {
  const written = Object.entries(members)
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => [name, value]);
  if (chance(0.05) && written.length > 0) {
    const [name] = pick(written);
    written.push([name, pick(['1', 'null', '"other"', '{}'])]);
  }
  if (chance(0.2)) {
    written.push(['more', pick([NESTED, '"cut \\ud83d"', '1e999', '{"a":[1,{"b":null}]}'])]);
  }
  const sorted = written
    .map((member) => [Math.floor(chance(0.7) ? 0 : 1), member])
    .sort(([left], [right]) => left - right);
  return `{${sorted.map(([, [name, value]]) => `${JSON.stringify(name)}:${value}`).join(',')}}`;
};

const billOf = () => {
  if (chance(0.08)) {
    return pick(['7', '[]', '"none"', '1e999', '{"":{"amount":1}}', '{"gpt-5.5":7}', '{"gpt-5.5":null}']);
  }
  const lines = several(3, () => {
    const line = object({
      amount: maybe(0.9, counter),
      costInCents: maybe(0.9, () => pick(chance(0.04) ? NO_CENTS : CENTS)),
    });
    return `${JSON.stringify(pick(MODELS))}:${line}`;
  });
  return `{${lines.join(',')}}`;
};
const chosenOf = () =>
  pick([
    'null',
    '7',
    '{}',
    ...['modelName', 'model'].map((name) => JSON.stringify({ [name]: pick(MODELS) })),
    JSON.stringify({ modelName: 7, model: pick(MODELS) }),
    JSON.stringify({ model: pick(MODELS), modelName: pick(MODELS) }),
  ]);

const DAY = 86_400_000;
const START = 1_767_225_600_000;
/** The TypeScript application collects nothing the first time when one is past the last date that JavaScript has. */
const startOf = () => {
  const start = START + Math.floor(DAY * 400 * pick([0.1, 0.33, 0.7, 0.95]));
  return chance(0.85) ? String(start) : pick([...COUNTERS, ...NO_COUNTERS]);
};
const recordOf = () =>
  object({
    createdAt: maybe(0.9, startOf),
    name: maybe(0.6, () => pick(NAMES)),
    modelConfig: maybe(0.7, chosenOf),
    usageData: maybe(0.5, billOf),
    totalLinesAdded: maybe(0.6, counter),
    totalLinesRemoved: maybe(0.6, counter),
  });
const tokensOf = () => {
  if (chance(0.05)) {
    return pick(['7', '[]', '{}', '"inputTokens"', 'null', '1e999']);
  }
  return object({
    inputTokens: maybe(0.95, counter),
    outputTokens: maybe(0.9, counter),
    cacheReadTokens: maybe(0.3, counter),
    cacheWriteTokens: maybe(0.3, counter),
  });
};
const messageOf = () =>
  object({
    type: pick(['1', '1', '2', '2', '1.0', '10', '"1"', 'true']),
    tokenCount: maybe(0.6, tokensOf),
    text: maybe(0.8, () => pick(TEXTS)),
  });

const IDS = ['a', 'é😀-of-a-longer-name', 'with space', 'x', "it's"];
export const idsOf = () => [...several(5, uuid), pick(IDS)];

/** What stands in a column: mostly JSON, and sometimes none. */
const columnOf = (make) => {
  if (chance(0.94)) {
    return make();
  }
  return pick([
    null,
    17,
    '',
    '[]',
    `${make()} x`,
    make().replaceAll('":', '" : '),
    Buffer.from(make()),
    damaged(make().replace('{', '{"other":"\xe9\xff",')),
    damaged(make().replace('{', '{"other":"a\0b",')),
  ]);
};
const keyOf = (id) => {
  if (chance(0.03)) {
    return pick([`composerdata:${id}`, Buffer.from(`composerData:${id}`), 'composerData:', `composerData:${id}:x`]);
  }
  return `composerData:${id}`;
};
const nameOf = (id) => {
  if (chance(0.04)) {
    return pick([`BUBBLEID:${id}:x`, `bubbleId:${id}`, 'bubbleId::x', 'bubbleId:', Buffer.from(`bubbleId:${id}:x`)]);
  }
  return `bubbleId:${id}:${uuid().slice(0, 8)}`;
};

export const entriesOf = (ids) => {
  const entries = ids.flatMap((id) => [
    ...(chance(0.85) ? [entry(keyOf(id), columnOf(recordOf))] : []),
    ...several(5, () => entry(nameOf(id), columnOf(messageOf))),
    ...(chance(0.2) ? [entry(`messageRequestContext:${id}:x`, '{"type":1,"tokenCount":{"inputTokens":5}}')] : []),
  ]);
  // A message may come before the record of its conversation.
  return chance(0.3) ? entries.reverse() : entries;
};
export const databaseOf = (ids) => database(...entriesOf(ids));

const ADDRESSES = [
  'file:///work/alpha',
  'file:///work/alpha/',
  'file:///work/caf%C3%A9',
  'file:///work/100%',
  'file:///C%3A/Users/me/beta',
  'file:///work/a%2Fb',
  'file:///work/%FF',
  'file:///',
  'file://localhost/work/gamma',
  'file://elsewhere/work/gamma',
  'vscode-remote://ssh-remote%2Bhost/work/delta',
  '',
  null,
];
export const foldersOf = (ids) =>
  ['b1', 'a2', 'A2', 'c-3', 'é4']
    .filter(() => chance(0.45))
    .flatMap((name) => {
      const listed = ids.filter(() => chance(0.6));
      const [description, list] = folder(name, pick(ADDRESSES), listed);
      if (chance(0.08)) {
        return pick([
          [description],
          [list],
          [description, { path: list.path, text: 'no database' }],
          [description, { path: list.path, sql: 'CREATE TABLE other (key);' }],
          [
            {
              path: description.path,
              text: pick(['{', '[]', `{"folder":"file:///x","more":"${'x'.repeat(65_536)}"}`]),
            },
            list,
          ],
          folder(
            name,
            'file:///work/bytes',
            Buffer.from(
              `\u{feff}${JSON.stringify({ allComposers: [7, null, {}, { composerId: '' }, { composerId: listed[0] }] })}`,
            ),
          ),
          folder(name, 'file:///work/none', pick([null, 7, '[]', '{}', '{"allComposers":{}}', '{'])),
        ]);
      }
      return [description, list];
    });
