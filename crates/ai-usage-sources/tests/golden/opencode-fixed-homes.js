/**
 * Homes with databases of OpenCode, one for each rule of a collection. A home is a list of passes, each with what changed
 * before it. `{home}` in a statement, in a text or in a link is the home itself.
 */
import { sql as inSql, insert, LIVE, OF_MACOS, STABLE, START, tables } from './opencode-records';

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

/** A call of the tool that loads a Skill, in the state that OpenCode leaves it in. */
const stateOf = ({ skill = 'deploy', status = 'completed', seconds = 0, dir = `/skills/${skill}`, ...more } = {}) => ({
  status,
  input: { name: skill },
  metadata: { name: skill, dir },
  time: { start: START + seconds * 1000, end: START + seconds * 1000 + 5 },
  output: '# What to do',
  ...more,
});
const used = (callID, said, more) => ({ type: 'tool', tool: 'skill', callID, state: stateOf(said), ...more });
/** The current layout has what the Skill says in a list, and no `output`. */
const currentUsed = (id, said, more) => {
  const { output: text, ...state } = stateOf(said);
  return { type: 'tool', name: 'skill', id, state: { ...state, content: [{ type: 'text', text }] }, ...more };
};
/** A part with an id and a date of its own, which count when it says neither. */
const datedPart = (of, id, date, data) => insert('part', id, nextId(), of, date, data.sql ? data : json(data));

/** JSON that was written as bytes. */
const sqlBytes = (data) => ({ sql: `CAST('${JSON.stringify(data)}' AS BLOB)` });
const LONG_NAMES = ['é'.repeat(512), 'é'.repeat(513), '😀'.repeat(257)];
const LONG_PATHS = ['/é'.repeat(2048), `${'/é'.repeat(2048)}x`];

const skillsUsed = () =>
  home('Skills that were used', [
    first(
      session('one'),
      call('one'),
      // In the order of their dates, whatever the order of the rows.
      datedPart('one', 'p-2', START + 2, used('second', { skill: 'review' })),
      datedPart('one', 'p-1', START + 1, used('first', { seconds: 60 })),
      Object.entries({ completed: 'completed', failed: 'error', running: 'running', unsaid: null, odd: true }).map(
        ([name, status]) => part('one', nextId(), used(name, { status })),
      ),
      // The first one counts of two with one id, in one Session.
      part('one', nextId(), used('twice', { skill: 'review' })),
      part('one', nextId(), used('twice', { skill: 'other' })),
      session('two', { folder: '/work/beta ' }),
      part('two', nextId(), used('twice', { skill: 'other' })),
      // Neither a call nor a row is needed.
      part('not-described', nextId(), used('call')),
      call('all-of-claude', { provider: 'claude-agent' }, 'msg_claude'),
      part('all-of-claude', 'msg_claude', used('call')),
      part(' one ', nextId(), used('blanks around its Session')),
      // No uses, though the first one has the name of one.
      part('one', nextId(), { ...TOOL, name: 'skill' }),
      part('one', nextId(), { type: 'text', tool: 'skill' }),
      part('one', nextId(), '{"type":"tool","tool":"skill"'),
      part('one', nextId(), [used('in a list')]),
    ),
  ]);

const skillNames = () => {
  const said = (input, metadata) => stateOf({ input, metadata });
  const states = {
    'from the metadata': said({}, { name: 'deploy' }),
    'blank in the input': said({ name: ' ' }, { name: 'deploy' }),
    'too long in the input': said({ name: LONG_NAMES[1] }, { name: 'deploy' }),
    'another type in the input': said({ name: 7 }, { name: 'deploy' }),
    'both, and the input counts': said({ name: 'deploy' }, { name: 'review' }),
    trimmed: said({ name: '\u{feff} deploy\n' }, { dir: '\t/skills/deploy ' }),
    longest: said({ name: LONG_NAMES[0] }, null),
    'two units each': said({ name: LONG_NAMES[2] }, null),
    none: said({}, {}),
    'no input and no metadata': said(null, null),
    'lists in their place': said([], []),
    'no directory': said({ name: 'deploy' }, {}),
    'a blank directory': said({ name: 'deploy' }, { dir: ' ' }),
    'a directory of another type': said({ name: 'deploy' }, { dir: 7 }),
    'the longest directory': said({ name: 'deploy' }, { dir: LONG_PATHS[0] }),
    'a directory that is too long': said({ name: 'deploy' }, { dir: LONG_PATHS[1] }),
    'no state': null,
    'a state of another type': 'completed',
  };
  return home('names and directories of Skills', [
    first(
      session('one'),
      Object.entries(states).map(([name, state]) => datedPart('one', nextId(), START, used(name, {}, { state }))),
    ),
  ]);
};

const skillKeysAndDates = () => {
  const keys = { 'an id': undefined, blank: ' ', 'too long': 'x'.repeat(513), trimmed: ' call ', 'another type': 7 };
  const at = (start, more) => [stateOf({ time: { start } }), more];
  const times = {
    text: at('2026-08-20T12:00:05.250+02:00'),
    // With their zone: the collector takes that of the machine for the others.
    'as a spreadsheet writes it': at('7/15/2026 13:00 GMT+0200'),
    'a month': at('2026-07'),
    'a number in a text': at('5 GMT'),
    half: at(START + 0.9),
    'before 1970': at(-1.5),
    'far from now': at(8_640_000_000_000_000),
    'before the year 0': at(-62_200_000_000_000),
    'past the end of time': at(8_640_000_000_000_001),
    'of the item': at(null, { time: { created: START + 7 } }),
    'of both': at(START + 9, { time: { created: START + 7 } }),
    'of the row': at('soon', { time: { created: 'later' } }),
    'of the row, without a state for it': [stateOf({ time: 7 }), { time: [] }],
  };
  return home('what tells a use from the others, and when it was', [
    first(
      session('keys'),
      Object.entries(keys).map(([name, callID]) => [
        datedPart('keys', `row, ${name}`, START, used(callID)),
        datedPart('keys', `row with an item id, ${name}`, START, used(callID, {}, { id: `item, ${name}` })),
      ]),
      datedPart('keys', ' ', START, used(null)),
      datedPart('keys', 'x'.repeat(513), START, used(null)),
      datedPart('keys', null, START, used(null)),
      session('dates'),
      Object.entries(times).map(([name, [state, more]]) =>
        datedPart('dates', nextId(), START + 1, used(name, {}, { state, ...more })),
      ),
      [null, 'soon', '2026-08-20T10:00:05Z', START + 0.5].map((date, index) =>
        datedPart('dates', nextId(), date, used(`row ${index}`, { time: null })),
      ),
    ),
  ]);
};

const skillPlaces = () =>
  home('where Skills were used', [
    first(
      Object.entries({
        'in the home': '{home}/work/alpha',
        'with blanks around it': ' /work/alpha\n',
        root: '/',
        longest: LONG_PATHS[0],
        // A Session that is described without a folder has no use of a Skill.
        none: null,
        empty: '',
        blank: ' ',
        'too long': LONG_PATHS[1],
      }).map(([name, folder]) => [session(name, { folder }), part(name, nextId(), used('call'))]),
      // It is not described, since its lines make no sense.
      session('odd-lines', { added: -1 }),
      part('odd-lines', nextId(), used('call')),
      ['', ' ', LONG_NAMES[0], LONG_NAMES[1], null].map((id) => part(id, nextId(), used('call'))),
    ),
  ]);

const damagedUses = () =>
  home('uses of Skills that are damaged', [
    first(
      session('one'),
      call('one'),
      [
        // SQLite finds the first of two members, and JavaScript the last one.
        '{"type":"tool","tool":"skill","tool":"read","callID":"a","state":{"input":{"name":"deploy"}}}',
        '{"type":"tool","tool":"read","tool":"skill","callID":"b","state":{"input":{"name":"deploy"}}}',
        '{"type":"tool","tool":"skill","tool":null,"name":"skill","callID":"c","state":{"input":{"name":"deploy"}}}',
        '{"type":"tool","tool":"skill","callID":"d","callID":"e","state":{"input":{"name":"a","name":"b"}}}',
        '{"type":"tool","tool":"skill","callID":"f","state":{"input":{"name":"deploy"},"time":{"start":1e400}}}',
        '{"type":"tool","tool":"skill","callID":1e400,"id":"g","state":{"input":{"name":"deploy"},"metadata":1e400}}',
        `{"type":"tool","tool":"skill","callID":"h","state":{"input":{"name":"deploy"},"more":${'['.repeat(500)}${']'.repeat(500)}}}`,
        '{"type":"tool","tool":"skill","callID":"\\u0041\\ud83d\\ude00","state":{"input":{"name":"deploy"}}}',
        '{"type":"tool","tool":"skill","callID":"i","state":{"output":"a","input":{"name":"a"}},"state":{"output":"b","input":{"name":"b"}}}',
      ].map((data) => part('one', nextId(), data)),
      // It is JSON to SQLite, and no text to JavaScript.
      datedPart('one', nextId(), START, sqlBytes(used('bytes'))),
      // JSON to SQLite, which stops at the zero byte.
      datedPart('one', nextId(), START, { sql: `${inSql(json(used('more behind it')))} || char(0) || 'x'` }),
      // A byte that is no character.
      datedPart('one', nextId(), START, {
        sql: `replace(${inSql(json(used('odd byte', { skill: 'a?b' })))}, '?', CAST(x'ff' AS TEXT))`,
      }),
      part('one', nextId(), used('whole')),
    ),
  ]);

const currentUses = () =>
  home('Skills that were used, in the current layout', [
    current(
      currentSession('one'),
      event('one', 'assistant', {
        ...nested(usage()),
        content: [
          currentUsed('first'),
          SAID,
          currentUsed('second', { skill: 'review', status: 'error', seconds: 5 }),
          currentUsed('first', { skill: 'other' }),
          // Here the name of the tool is somewhere else.
          used('of the first layout'),
          { ...currentUsed('two names'), tool: 'read' },
          { ...currentUsed('two names, one of them none'), tool: null },
          { ...currentUsed('with an id of a call'), callID: 'the id of the call' },
          // Nothing else tells it from the others.
          currentUsed(undefined),
          currentUsed('without a name', { input: {}, metadata: {} }),
          currentUsed('date of the item', { time: null }, { time: { created: START + 3000 } }),
          currentUsed('date of the message', { time: null }),
        ],
      }),
      // Only the answers of a model call a tool.
      event('one', 'user', { content: [currentUsed('of a person')] }),
      event('one', 'synthetic', { content: [currentUsed('of nobody')] }),
      event('one', 'assistant', { content: currentUsed('no list') }),
      event('one', 'assistant', { content: [currentUsed('of a message without tokens')] }),
      event('not-described', 'assistant', { content: [currentUsed('call')] }),
      event('all-of-claude', 'assistant', {
        ...nested(usage({ provider: 'claude-agent' })),
        content: [currentUsed('call')],
      }),
    ),
  ]);

const usesInBothLayouts = () => {
  const [answered, asked] = [nextId(), nextId()];
  return home('Skills that were used, in a database with both layouts', [
    made(
      LIVE,
      ['first', 'current'],
      session('both', { folder: '/work/before' }),
      currentSession('both', { folder: '/work/now' }),
      call('both', {}, answered),
      part('both', answered, used('first')),
      part('both', answered, used('in both', { skill: 'as it was' })),
      // The message is a copy, so nothing of it counts.
      event('both', 'assistant', { ...nested(usage()), content: [currentUsed('in the copy')] }, answered),
      // Only the part says that there was a message.
      part('both', asked, used('without its message')),
      event('both', 'assistant', { content: [currentUsed('in the copy of what is gone')] }, asked),
      event('both', 'assistant', {
        ...nested(usage({ seconds: 60 })),
        content: [currentUsed('later'), currentUsed('in both', { skill: 'as it is' })],
      }),
    ),
  ]);
};

const usesInSeveralDatabases = () =>
  home(
    'Skills that were used, in several databases',
    [
      made(
        LIVE,
        ['first'],
        session('both', { folder: '/work/live' }),
        call('both'),
        part('both', nextId(), used('same', { skill: 'of the live one' })),
        part('both', nextId(), used('live')),
        part('both', nextId(), used(null, { input: null, metadata: null })),
      ),
      made(
        STABLE,
        ['current'],
        currentSession('both', { folder: '/work/stable' }),
        event('both', 'assistant', {
          ...nested(usage()),
          content: [
            currentUsed('same', { skill: 'of the stable one' }),
            // The row of the Session is the one of the other database, and this is told all the same.
            currentUsed('stable'),
            currentUsed(undefined),
          ],
        }),
      ),
    ],
    // What it told is gone with it, and nobody knows what the next one holds.
    [{ path: LIVE, isGone: true }],
    [{ path: LIVE, text: 'no database' }],
    [{ path: STABLE, isGone: true }],
  );

const fewerUses = () =>
  home(
    'a history of Skills that shrinks',
    [first(session('one'), call('one'), part('one', nextId(), used('a')), part('one', nextId(), used('b')))],
    [written(LIVE, "DELETE FROM part WHERE json_extract(data, '$.callID') = 'a';")],
    [written(LIVE, "UPDATE session SET directory = '' WHERE id = 'one';")],
    [written(LIVE, 'DELETE FROM part;')],
    [written(LIVE, tables('current'), event('one', 'assistant', { content: [currentUsed('c')] }))],
  );

/** More than this is not read of a database. Most of them make no sense here, and count all the same. */
const MOST_PARTS = 100_000;
const numbers = (most) => `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${most})`;
const senselessParts = (most) => `${numbers(most)} INSERT INTO part
  SELECT printf('prt_%06d', i), NULL, 'many', ${START}, '{"type":"tool","tool":"skill"}' FROM n;`;
/** One message with so many of them, and with two that make sense: one before them, and one after. */
const senselessItems = (most) => `${numbers(most)} INSERT INTO session_message
  SELECT 'msg_many', 'many', 'assistant', ${START}, json_object('content', json(
    '[' || ${inSql(json(currentUsed('the first')))} || ',' || group_concat('{"type":"tool","name":"skill"}') || ','
    || ${inSql(json(currentUsed('the last')))} || ']')) FROM n;`;
const boundOfUses = () => [
  home(
    'as many calls for Skills as are read, and then one more',
    [made(LIVE, ['first'], senselessParts(MOST_PARTS - 1), datedPart('many', 'the last', START + 1, used(null)))],
    // It is the first one by its date, so now the last one is not read.
    [written(LIVE, datedPart('many', 'the first', START - 1, used(null)))],
  ),
  home('more calls for Skills in the current layout than are read', [
    made(LIVE, ['current'], senselessItems(MOST_PARTS - 1)),
  ]),
  home('more calls for Skills in both layouts than are read, and not in one of them', [
    made(LIVE, ['first', 'current'], part('a', nextId(), used('of the first layout')), senselessItems(MOST_PARTS - 2)),
  ]),
];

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
  skillsUsed(),
  skillNames(),
  skillKeysAndDates(),
  skillPlaces(),
  damagedUses(),
  currentUses(),
  usesInBothLayouts(),
  usesInSeveralDatabases(),
  fewerUses(),
  ...boundOfUses(),
];
