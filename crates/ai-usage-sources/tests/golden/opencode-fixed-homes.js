/**
 * Homes with databases of OpenCode, one for each rule of a collection. A home is a list of passes, each with what changed
 * before it. `{home}` in a statement, in a text or in a link is the home itself.
 */
import { insert, LIVE, OF_MACOS, STABLE, START, tables } from './opencode-records';

const home = (name, ...passes) => ({ name, passes });
const made = (path, layouts, ...rows) => ({
  path,
  sql: ['BEGIN;', ...layouts.map((layout) => tables(layout)), ...rows.flat(9), 'COMMIT;'].join('\n'),
});
const first = (...rows) => made(LIVE, ['first'], rows);
const current = (...rows) => made(LIVE, ['current'], rows);
const written = (path, ...rows) => ({ path, sql: rows.flat(9).join('\n') });

const session = (id, { parent = null, title = `About ${id}`, folder = '/work/alpha', added = 0, deleted = 0 } = {}) =>
  insert('session', id, parent, title, folder, added, deleted);
const currentSession = (...values) => session(...values).replace('INTO session ', 'INTO session_v2 ');

let count = 0;
const nextId = () => {
  count += 1;
  return `msg_${String(count).padStart(4, '0')}`;
};
const TOKENS = { input: 1000, output: 100, reasoning: 10, cache: { read: 5000, write: 0 } };
/** What a call says of itself. Its tokens and its cost are said unless `more` says otherwise. */
const usage = ({ seconds = 0, lasts = 10, provider = 'openai', model = 'gpt-5.5', ...more } = {}) => ({
  time: { created: START + seconds * 1000, completed: START + (seconds + lasts) * 1000 },
  tokens: TOKENS,
  cost: 0.25,
  providerID: provider,
  modelID: model,
  ...more,
});
const json = (value) => (typeof value === 'string' ? value : JSON.stringify(value));
const message = (of, data, id = nextId()) => insert('message', id, of, START, json(data));
const call = (of, said, id) => message(of, { role: 'assistant', ...usage(said) }, id);
const part = (of, id, data) => insert('part', nextId(), id, of, START, json(data));
const TOOL = { type: 'tool', tool: 'read' };
const SAID = { type: 'text', text: 'Go' };
/** A message of the current layout. The model has an object of its own there. */
const event = (of, type, data, id = nextId()) => insert('session_message', id, of, type, START, json(data));
const nested = ({ providerID, modelID, ...said }) => ({ ...said, model: { id: modelID, providerID } });
const currentCall = (of, said, id) => event(of, 'assistant', nested(usage(said)), id);
const compaction = (of, said) => event(of, 'compaction', nested(usage(said)));

/** One Session for each of the values, named after it. */
const each = (values, rows) => Object.entries(values).map(([name, value]) => [session(name), rows(name, value)].flat());

const counters = () =>
  home('counters', [
    first(
      each(
        {
          all: { ...TOKENS, cache: { read: 7, write: 11 } },
          'reasoning-only': { reasoning: 5 },
          'left-out': { input: null, cache: null },
          nothing: {},
          zero: { input: 0, output: 0 },
          'whole-real': '{"role":"assistant","tokens":{"input":7.0,"output":1e3}}',
          largest: { input: Number.MAX_SAFE_INTEGER },
          // A counter without the object is one all the same.
          'in-an-array': '{"role":"assistant","tokens":[1,2]}',
        },
        (id, tokens) => (typeof tokens === 'string' ? message(id, tokens) : call(id, { tokens })),
      ),
    ),
  ]);

const refusedCounters = () =>
  home('refused counters', [
    first(
      each(
        {
          negative: { input: -1 },
          half: { output: 1.5 },
          text: { reasoning: '7' },
          truth: { input: true },
          object: { cache: { read: {} } },
          'past-exact': { cache: { write: Number.MAX_SAFE_INTEGER + 1 } },
          'sum-of-output': { output: Number.MAX_SAFE_INTEGER, reasoning: 1 },
          'sum-of-all': { input: Number.MAX_SAFE_INTEGER, output: 1 },
        },
        // The other call of the Session counts.
        (id, tokens) => [call(id, { tokens }), call(id, { seconds: 60 })],
      ),
      session('alone'),
      call('alone', { tokens: { input: -1 } }),
      // Each is a counter, and their sum is none.
      session('sum-of-calls'),
      call('sum-of-calls', { tokens: { input: Number.MAX_SAFE_INTEGER } }),
      call('sum-of-calls', { tokens: { input: 1 } }),
    ),
  ]);

const idleMessages = () =>
  home('messages without tokens', [
    first(
      session('idle'),
      message('idle', { role: 'assistant', cost: 5 }),
      message('idle', { role: 'assistant', tokens: null, cost: -5 }),
      message('idle', { role: 'assistant', tokens: 7 }),
      session('both'),
      message('both', { role: 'assistant', cost: 5 }),
      call('both'),
      session('no-message'),
    ),
  ]);

const costs = () =>
  home('costs', [
    first(
      each(
        {
          sum: [0.1, 0.2],
          zero: [0, 0],
          'said-of-one': [0.5, undefined],
          'said-of-none': [null, undefined],
          whole: [3],
        },
        (id, all) => all.map((cost) => call(id, { cost })),
      ),
      each({ negative: -1, text: '1', truth: true }, (id, cost) => [call(id, { cost }), call(id)]),
      session('past-all-numbers'),
      message('past-all-numbers', '{"role":"assistant","tokens":{"input":1},"cost":1e400}'),
      session('sum-past-all-numbers'),
      call('sum-past-all-numbers', { cost: 1.7e308 }),
      call('sum-past-all-numbers', { cost: 1.7e308 }),
    ),
  ]);

const payees = () =>
  home('who was paid', [
    first(
      ['openai', 'anthropic', 'opencode', 'opencode-go', 'cursor', 'github-copilot'].flatMap((provider) =>
        each({ [`${provider}-paid`]: 1, [`${provider}-free`]: 0, [`${provider}-unsaid`]: null }, (id, cost) =>
          call(id, { cost, provider, model: 'minimax-m3' }),
        ),
      ),
      // The name is cut at its slash, and what its calls cost is not found any more.
      each({ 'cut-paid': 1, 'cut-free': 0 }, (id, cost) => call(id, { cost, provider: 'openai/other' })),
      // The cost of the other provider says nothing of this one.
      session('two-providers'),
      call('two-providers', { cost: 0 }),
      call('two-providers', { cost: 9, provider: 'anthropic', model: 'claude-opus-4-6', tokens: { input: 1 } }),
    ),
  ]);

const names = () =>
  home('names of providers and models', [
    first(
      each(
        {
          spaces: { provider: ' openai\n', model: '\u{feff}gpt-5.5 ' },
          empty: { provider: ' ', model: '' },
          'left-out': { provider: null, model: 7 },
          longest: { provider: 'openai', model: 'é'.repeat(512) },
          'too-long': { provider: 'openai', model: 'é'.repeat(513) },
          'two-units': { provider: 'openai', model: '😀'.repeat(257) },
          slashes: { provider: 'openrouter', model: 'openai/gpt-5.5' },
        },
        (id, said) => call(id, said),
      ),
      // Two pairs that are written alike are one model.
      session('alike'),
      call('alike', { provider: 'a', model: 'b/c' }),
      call('alike', { provider: 'a/b', model: 'c' }),
    ),
  ]);

const models = () => {
  const [small, large] = [{ input: 10 }, { input: 1000 }];
  return home('several models in a Session', [
    first(
      session('most-tokens'),
      call('most-tokens', { model: 'gpt-5.3-codex', tokens: small }),
      call('most-tokens', { seconds: 1, provider: 'anthropic', model: 'claude-opus-4-6', tokens: large }),
      call('most-tokens', { seconds: 2, model: 'gpt-5.3-codex', tokens: small }),
      session('as-many'),
      call('as-many', { seconds: 5, model: 'gpt-5.3-codex' }),
      call('as-many', { seconds: 1, model: 'gpt-5.5' }),
      // A row does not name them all.
      session('many'),
      Array.from({ length: 70 }, (_, index) =>
        call('many', { model: `model-${index % 67}`, tokens: { input: index } }),
      ),
      // One without a date is the last one.
      session('without-a-date'),
      call('without-a-date', { model: 'gpt-5.3-codex', time: null }),
      call('without-a-date', { model: 'gpt-5.5' }),
    ),
  ]);
};

const prices = () => {
  const on = (date) => ({ time: { created: Date.parse(date), completed: Date.parse(date) } });
  return home('prices', [
    first(
      each(
        {
          unknown: { model: 'unheard-of' },
          'unknown-without-tokens': { model: 'unheard-of', tokens: { input: 0 } },
          'known-and-unknown': { model: 'gpt-5.5' },
          'with-cache': { model: 'claude-sonnet-4-5', tokens: { input: 1, cache: { read: 1e6, write: 1e6 } } },
          'without-a-date': { time: {} },
          // The price of the day on which it ended.
          'over-a-change': {
            model: 'deepseek-chat',
            time: { created: Date.parse('2026-04-24T15:59:00Z'), completed: START },
          },
          early: { model: 'deepseek-chat', ...on('2026-01-01T00:00:00Z') },
          late: { model: 'deepseek-chat', ...on('2026-08-01T00:00:00Z') },
        },
        (id, said) => call(id, said),
      ),
      call('known-and-unknown', { model: 'unheard-of' }),
    ),
  ]);
};

const dates = () => {
  const from = (created, completed) => ({ time: { created, completed } });
  return home('dates', [
    first(
      each(
        {
          'apart-and-together': [from(START, START + 10), from(START + 5, START + 20), from(START + 100, START + 101)],
          inside: [from(START, START + 100), from(START + 10, START + 20), from(START + 30, START + 40)],
          'never-ended': [from(START, null), from(START + 5, START + 20)],
          'ended-before': [from(START, START - 1), from(START + 5, START + 5)],
          'end-alone': [from(null, START)],
          'no-date': [{ time: null }],
          texts: [from('2026-08-20T10:00:05.250Z', '2026-08-20T12:00:06+02:00')],
          'no-dates': [from('soon', '')],
          halves: [from(START + 0.9, START + 9.9)],
          'past-the-end-of-time': [from(8_640_000_000_000_001, 8.7e15)],
          'before-1970': [from(-5, -1.5)],
          'other-types': [from({}, true)],
        },
        (id, calls) => calls.map((said) => call(id, said)),
      ),
    ),
  ]);
};

const titles = () =>
  home('titles', [
    first(
      [
        ...[
          'Fix the parser',
          ' Two\n\twords ',
          'New session',
          'NEW SESSION...',
          'new session …',
          'New session of work',
        ],
        ...['acp', 'ACP Session', 'acp session 2', '', '   ', null, 'New \u{17f}ession', 'x'.repeat(300)],
      ].map((title, index) => {
        const id = `ses_é😀${String(index).padStart(10, '0')}`;
        return [session(id, { title }), call(id)];
      }),
      session('S', { title: '' }),
      call('S'),
    ),
  ]);

const sessions = () =>
  home('what is said of a Session', [
    first(
      session('parent'),
      session('child', { parent: 'parent' }),
      session('orphan', { parent: 'gone' }),
      session('no-parent', { parent: '' }),
      session('lines', { added: 12, deleted: 3 }),
      session('no-lines', { added: null, deleted: null }),
      session('odd-lines', { added: -1, deleted: 3 }),
      session('half-lines', { added: 1, deleted: 0.5 }),
      session('root', { folder: '/' }),
      session('no-folder', { folder: null }),
      session('empty-folder', { folder: '' }),
      session('ends-with-slashes', { folder: '/work/é//' }),
      session('unused'),
      [
        ...['parent', 'child', 'orphan', 'no-parent', 'lines', 'no-lines', 'odd-lines', 'half-lines', 'root'],
        ...['no-folder', 'empty-folder', 'ends-with-slashes', 'not-described', ''],
      ].map((id) => call(id)),
    ),
  ]);

const requestsAndTools = () => {
  const asked = (of, ...parts) => {
    const id = nextId();
    return [message(of, { role: 'user' }, id), parts.map((data) => part(of, id, data))];
  };
  const answered = nextId();
  return home('requests and tools', [
    first(
      session('one'),
      call('one', {}, answered),
      asked('one', SAID, SAID),
      asked('one', { type: 'file' }),
      asked('one', { ...SAID, synthetic: false }),
      asked('one', { ...SAID, synthetic: true }),
      asked('one', { type: 'agent' }),
      asked('one'),
      part('one', answered, TOOL),
      part('one', answered, { type: 'tool', tool: 'skill', state: { status: 'completed' } }),
      part('one', answered, SAID),
      part('one', answered, '{"type":"tool"'),
      // A tool needs no message.
      part('one', 'gone', TOOL),
      session('never-answered'),
      asked('never-answered', SAID),
    ),
  ]);
};

const otherHarness = () => {
  const claude = { provider: 'claude-agent', model: 'claude-opus-4-6' };
  const [ofClaude, own] = [nextId(), nextId()];
  return home('work that Claude Code counts', [
    first(
      session('all'),
      call('all', claude),
      call('all', { ...claude, provider: ' claude-agent ' }),
      session('a-part'),
      call('a-part', { ...claude, seconds: 900 }, ofClaude),
      call('a-part', {}, own),
      part('a-part', ofClaude, TOOL),
      part('a-part', ofClaude, TOOL),
      part('a-part', own, TOOL),
      // What cannot be read may be work of OpenCode, so nothing says that all is counted elsewhere.
      session('damaged'),
      call('damaged', claude),
      message('damaged', '{'),
      session('refused'),
      call('refused', claude),
      call('refused', { tokens: { input: -1 } }),
      session('odd-lines', { added: -1 }),
      call('odd-lines', claude),
      session('without-work'),
      call('without-work', { ...claude, tokens: null }),
      ['\uff5e', '😀', 'Z', 'a'].map((id) => call(id, claude)),
    ),
  ]);
};

const compactions = () =>
  home('compactions', [
    current(
      currentSession('counted'),
      currentCall('counted'),
      compaction('counted', { seconds: 60, cost: 1 }),
      currentSession('only-one'),
      compaction('only-one'),
      currentSession('one-counter'),
      compaction('one-counter', { tokens: { cache: { write: 0 } } }),
      currentSession('marks'),
      currentCall('marks'),
      compaction('marks', { tokens: undefined }),
      compaction('marks', { tokens: null }),
      event('marks', 'compaction', { reason: 'auto', summary: '' }),
      ...[{}, { input: null }, { input: true }, { cache: 7, input: 1 }, { cache: { read: '1' }, input: 1 }, 7].map(
        (tokens, index) => [
          currentSession(`refused-${index}`),
          currentCall(`refused-${index}`),
          compaction(`refused-${index}`, { tokens }),
        ],
      ),
      currentSession('refused-cost'),
      compaction('refused-cost', { cost: '1' }),
      currentSession('refused-counter'),
      compaction('refused-counter', { tokens: { input: -1 } }),
    ),
  ]);

const currentLayout = () =>
  home('the current layout', [
    current(
      currentSession('one', { title: 'With tools', added: 4 }),
      event('one', 'user', { text: 'Go' }),
      event('one', 'user', '{'),
      event('one', 'synthetic', {}),
      event('one', 'assistant', {
        ...nested(usage()),
        content: [TOOL, SAID, 'tool', null, 7, [TOOL], { ...TOOL, name: 'skill' }],
      }),
      event('one', 'assistant', { ...nested(usage({ seconds: 20 })), content: { type: 'tool' } }),
      event('one', 'assistant', { ...nested(usage({ seconds: 40 })), content: null }),
      event('one', 'assistant', '{'),
      // Here the names have a place of their own.
      currentSession('names-of-the-first-layout'),
      event('names-of-the-first-layout', 'assistant', usage()),
      currentSession('other-harness'),
      event('other-harness', 'assistant', {
        ...nested(usage({ provider: 'claude-agent' })),
        content: [TOOL],
      }),
    ),
  ]);

const bothLayouts = () => {
  const [answered, asked, ofClaude, refused, idle] = Array.from({ length: 5 }, nextId);
  const claude = usage({ provider: 'claude-agent' });
  return home('a database with both layouts', [
    made(
      LIVE,
      ['first', 'current'],
      session('both', { title: 'As it was', added: 1 }),
      currentSession('both', { title: 'As it is', added: 2 }),
      session('first-only'),
      currentSession('current-only'),
      call('both', {}, answered),
      message('both', { role: 'user' }, asked),
      part('both', asked, SAID),
      part('both', answered, TOOL),
      message('both', { role: 'assistant', ...claude }, ofClaude),
      // Copies of what is above, and what came after them.
      event('both', 'assistant', { ...nested(usage({ tokens: { input: 77 } })), content: [TOOL, TOOL] }, answered),
      event('both', 'user', {}, asked),
      event('both', 'assistant', { ...nested(claude), content: [TOOL] }, ofClaude),
      event('both', 'assistant', { ...nested(usage({ seconds: 100 })), content: [TOOL, TOOL] }),
      // It comes before all others by its date only.
      currentCall('both', { seconds: -100, model: 'gpt-5.3-codex' }),
      event('both', 'user', {}),
      // A copy counts for nothing, also of a message that counted for nothing.
      message('both', { role: 'assistant', tokens: { input: -1 } }, refused),
      currentCall('both', {}, refused),
      message('both', { role: 'assistant' }, idle),
      currentCall('both', {}, idle),
      call('first-only'),
      currentCall('current-only'),
    ),
  ]);
};

const severalDatabases = () => {
  const claude = { provider: 'claude-agent' };
  return home(
    'several databases',
    [
      made(LIVE, ['first'], session('both', { title: 'Live' }), call('both'), session('live'), call('live')),
      made(
        STABLE,
        ['current'],
        currentSession('both', { title: 'Stable' }),
        currentCall('both', { seconds: 500 }),
        currentSession('stable'),
        currentCall('stable'),
        // All of another harness in one of them, and not in the other.
        currentCall('live', claude),
        currentCall('stable-only', claude),
        currentCall('', {}),
      ),
      made(OF_MACOS, ['first'], call('of-macos'), call('stable'), call(''), call('stable-only', claude)),
    ],
    [{ path: LIVE, isGone: true }],
    [{ path: STABLE, text: 'no database' }],
  );
};

const unknownTypes = () => {
  const roles = ['new', 'new', 'with space/é', '😀', '', 'x'.repeat(70), `${'x'.repeat(63)}😀`, null, 7];
  return home('types that are not known', [
    first(
      session('one'),
      call('one'),
      roles.map((role) => message('one', { role })),
      message('one', '[]'),
      message('one', 'null'),
    ),
    made(
      STABLE,
      ['current'],
      ['new', 'with space/é', ...'abcdefgh', null, 'idle', 'model-switched'].map((type) => event('one', type, {})),
    ),
  ]);
};

const damage = () =>
  home('damaged records', [
    first(
      session('damaged'),
      call('damaged'),
      ['{', '', "{role:'assistant'}", '{"role":"assistant"} x'].map((data) => message('damaged', data)),
      insert('message', nextId(), 'damaged', START, null),
      insert('message', nextId(), 'damaged', START, { sql: "x'ff'" }),
      // JSON is JSON as bytes too.
      insert('message', nextId(), 'damaged', START, {
        sql: `CAST('${JSON.stringify({ role: 'assistant', ...usage({ seconds: 30 }) })}' AS BLOB)`,
      }),
      message('nobody', '{'),
      // The first one of two members counts.
      message('damaged', '{"role":"assistant","role":"user","tokens":{"input":3,"input":4}}'),
    ),
  ]);

const changes = () =>
  home(
    'what OpenCode writes between two collections',
    [first(session('one'), call('one'))].map(({ path, sql }) => ({
      path,
      sql: `PRAGMA journal_mode = WAL;\n${sql}`,
    })),
    // It is only in the log.
    [{ ...written(LIVE, call('one', { seconds: 60 })), isOpen: true }],
    [{ ...written(LIVE, session('two'), call('two')), isOpen: true }],
    [written(LIVE, "UPDATE session SET title = 'Another title' WHERE id = 'one';")],
    [written(LIVE, "DELETE FROM message WHERE session_id = 'one';")],
    [written(LIVE, tables('current'), currentSession('one'), currentCall('one'))],
  );

const configured = (path, url) => ({ path: `${path}/.git/config`, text: `[remote "origin"]\n\turl = ${url}\n` });
const repositories = () =>
  home(
    'repositories',
    [
      configured('work/alpha', 'https://github.com/example/alpha.git'),
      configured('work/beta', 'git@gitlab.com:Example/Beta.git'),
      configured('work/beta/inner', 'nothing that is an address'),
      { path: 'work/gamma/.git/config', text: '[remote "upstream"]\n\turl = https://github.com/example/gamma\n' },
      {
        path: 'work/delta/.git/config',
        text: '[remote "origin"]\n[branch "main"]\n\turl = https://github.com/example/delta\n',
      },
      { path: 'work/linked/.git', text: 'gitdir: {home}/work/alpha/.git/worktrees/linked\n' },
      first(
        ...['alpha', 'alpha/web/src', 'alpha/web/..', 'beta', 'beta/inner', 'gamma', 'delta', 'linked', 'gone'].map(
          (folder) => [session(folder, { folder: `{home}/work/${folder}` }), call(folder)],
        ),
        session('here', { folder: 'work/alpha' }),
        call('here'),
        session('not-from-the-root', { folder: '.{home}/work/alpha' }),
        call('not-from-the-root'),
      ),
    ],
    [configured('work/alpha', 'https://github.com/example/renamed'), { path: 'work/beta/.git/config', isGone: true }],
  );

const NO_DATABASES = {
  'an empty file': [{ path: LIVE, text: '' }],
  'an empty file with a log': [
    { path: LIVE, text: '' },
    { path: `${LIVE}-wal`, text: 'what is left' },
  ],
  'a file of one byte with a log': [
    { path: LIVE, text: '\0' },
    { path: `${LIVE}-wal`, text: 'what is left' },
  ],
  'an empty file with an empty log': [
    { path: LIVE, text: '' },
    { path: `${LIVE}-wal`, text: '' },
  ],
  'a file that is no database': [{ path: LIVE, text: 'x'.repeat(5000) }],
  'the start of a database': [{ path: LIVE, text: 'SQLite format 3\0' }],
  'a directory': [{ path: `${LIVE}/file`, text: '' }],
  'a link to a database': [
    { ...first(session('one'), call('one')), path: 'elsewhere.db' },
    { path: LIVE, link: '{home}/elsewhere.db' },
  ],
  'a link to nothing': [{ path: LIVE, link: '{home}/nowhere.db' }],
  'no known table': [written(LIVE, 'CREATE TABLE kv (key, value);')],
  'a table that is missing': [
    written(LIVE, tables('first'), session('one'), call('one'), 'DROP TABLE part;', tables('current').split('\n')[0]),
  ],
  'a column that is missing': [
    written(LIVE, tables('first'), session('one'), call('one'), 'ALTER TABLE session DROP COLUMN directory;'),
  ],
  'no message': [first(session('one')), made(STABLE, ['current'], currentSession('one'))],
};
const noDatabases = () => [
  home('nothing', []),
  ...Object.entries(NO_DATABASES).map(([name, changed]) => home(name, changed)),
  // The other database is read all the same.
  home('one of two that cannot be read', [
    { path: LIVE, text: 'x'.repeat(5000) },
    made(STABLE, ['first'], session('one'), call('one')),
  ]),
];

/** The stable database has an older state of one Session, and says that the other is work of Claude Code. */
const locked = () =>
  home(
    'a database that is locked, beside another one',
    [
      first(session('one'), call('one', { tokens: { input: 5000 } }), session('two'), call('two')),
      made(STABLE, ['first'], session('one'), call('one'), session('two'), call('two', { provider: 'claude-agent' })),
    ],
    [{ path: LIVE, isLocked: true }],
    // What was read of it is not what it holds any more.
    [written(LIVE, call('one', { seconds: 60 })), { path: LIVE, isLocked: true }],
    [written(LIVE, call('two', { seconds: 60 }))],
  );

export const fixedHomes = () => [
  counters(),
  refusedCounters(),
  idleMessages(),
  costs(),
  payees(),
  names(),
  models(),
  prices(),
  dates(),
  titles(),
  sessions(),
  requestsAndTools(),
  otherHarness(),
  compactions(),
  currentLayout(),
  bothLayouts(),
  severalDatabases(),
  unknownTypes(),
  damage(),
  changes(),
  repositories(),
  ...noDatabases(),
  locked(),
];
