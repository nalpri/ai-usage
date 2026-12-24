/**
 * Homes of Claude Code, one for each rule of a collection. A home is a list of passes, each with what changed before it.
 * `{home}` in a text or in a link is the home itself. A file with a `size` has blanks before its text.
 */
import { answer, ask, at, calls, uses } from './claude-fixed-transcripts';

const lines = (records) => records.map((record) => `${JSON.stringify(record)}\n`).join('');
const many = (count, make) => Array.from({ length: count }, (_, index) => make(index));
const SECOND = 1_790_000_000;
const PROJECT = '.claude/projects/-work';

/** A file. The later ones changed later, unless they say when. */
const file = (path, text, more = {}) => ({ path, text, modified: SECOND, ...more });
const transcript = (id, records, more = {}) => file(`${more.project ?? PROJECT}/${id}.jsonl`, lines(records), more);
/** A Session with one answer of so many tokens. One that names another Session than its file would be a repeat of it. */
const worked = (id, { tokens = 100, seconds = 10, folder = '/work/alpha', ...more } = {}) => [
  { ...ask(`${id}-q`, 0), cwd: folder, ...more },
  {
    ...answer(`${id}-a`, `${id}-q`, seconds, { usage: { input_tokens: tokens } }),
    cwd: folder,
    ...more,
  },
];
const invoking = (id) => calls(`${id}-s`, `${id}-a`, 11, uses('Skill', `${id}-t`, { skill: 'deploy' }));
const idle = () => [{ type: 'mode', timestamp: at(0) }];
const home = (...passes) => ({ budget: {}, passes: passes.map((changes) => ({ changes })) });
const agentOf = (agent, parent, more = {}) =>
  transcript(`agent-${agent}`, worked(parent, { isSidechain: true, sessionId: parent, ...more }), {
    project: `${PROJECT}/${more.below ?? parent}/subagents`,
  });
const launching = (id, ...agents) => [
  ask(`${id}-q`, 0),
  answer(`${id}-a`, `${id}-q`, 1, {
    content: agents.map((agent) => ({ type: 'tool_use', id: `t-${agent}`, name: 'Agent', input: {} })),
  }),
  ...agents.map((agent) => ({
    type: 'user',
    uuid: `${id}-r-${agent}`,
    parentUuid: `${id}-a`,
    timestamp: at(2),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t-${agent}`, content: 'done' }] },
    toolUseResult: { agentId: agent },
  })),
];
const sidecar = (parent, agent, said = {}) =>
  file(`${PROJECT}/${parent}/subagents/agent-${agent}.meta.json`, JSON.stringify(said));

/** Which of the copies of a Session counts. */
const copies = () => {
  const twice = (id, one, other) => [
    transcript(id, one, { project: '.claude/projects/a' }),
    transcript(id, other, { project: '.claude/projects/B' }),
  ];
  const named = (id, aiTitle) => [...worked(id), { type: 'ai-title', aiTitle, timestamp: at(1) }];
  return home([
    ...twice('more-tokens', worked('x', { tokens: 100, seconds: 99 }), worked('x', { tokens: 101 })),
    ...twice('later-end', worked('x'), worked('x', { seconds: 11 })),
    ...twice('first-path', named('x', 'In a'), named('x', 'In B')),
    // The files of a directory come before the directories in it, and the path of this one is later all the same.
    transcript('later-path', named('x', 'Above'), { project: '.claude/projects/a' }),
    transcript('later-path', named('x', 'Below'), { project: '.claude/projects/a/b' }),
    ...twice('no-usage', idle(), worked('x')),
    ...twice('nothing-in-both', idle(), idle()),
    ...twice('nothing-in-one', idle(), [{ type: 'user' }]),
    ...twice('launches', launching('x', 'one'), [...launching('x', 'two', 'one'), ...worked('x')]),
    // One copy ends before it says which agent it was.
    ...twice('launches-cut', [...launching('x', 'one').slice(0, 2), ...worked('x')], launching('x', 'one')),
    ...twice('launches-unknown', launching('x', 'one'), [{ type: 'user' }]),
    ...twice('launches-none', launching('x', 'one'), idle()),
    // What the copies lost is only counted for the one that counts.
    // The last answer makes more tokens than a counter holds. The row has them all the same, and the longer copy counts.
    ...twice('too-many-tokens', worked('x', { tokens: 1 }), [
      ...worked('x', { tokens: 1 }),
      answer('x-b', 'x-a', 10, { usage: { output_tokens: Number.MAX_SAFE_INTEGER } }),
    ]),
    transcript('lost', [...worked('x'), { type: 'one' }], { project: '.claude/projects/a' }),
    file('.claude/projects/b/lost.jsonl', `${lines([...worked('x', { tokens: 1 }), { type: 'two' }])}{\n`),
  ]);
};

const retired = () => {
  const ids = ['b', 'a', 'é', 'Z', '😀', '\u{ffff}'];
  const all = ids.map((id) => transcript(id, idle()));
  const damaged = [
    file(`${PROJECT}/empty.jsonl`, ''),
    file(`${PROJECT}/broken.jsonl`, `${lines(idle())}{\n`),
    file(`${PROJECT}/undated.jsonl`, '{"type":"mode"}\n'),
  ];
  return [
    home([...all, ...damaged], [transcript('a', worked('a'), { modified: SECOND + 9 })]),
    // One that is not read may hold the usage.
    { budget: { files: 6 }, passes: [{ changes: [...all, ...damaged] }] },
  ];
};

/** Fewer files are read than there are, the ones that changed last. A Session that is not told gives its Skills. */
const omitted = () => ({
  budget: { files: 4 },
  passes: [
    {
      changes: [
        transcript('left-out', worked('left-out'), { modified: SECOND - 9 }),
        transcript('held', worked('held'), { modified: SECOND - 8, project: '.claude/projects/old' }),
        transcript('held', [...launching('held', 'one'), invoking('held')]),
        transcript('empty', idle()),
        transcript('empty-elsewhere', idle(), { modified: SECOND - 7 }),
        transcript('read', worked('read')),
        // Of one date, the names decide.
        ...['é', 'f', 'E'].map((id) => transcript(id, worked(id), { modified: SECOND - 1 })),
        file('.claude/history.jsonl', lines([{ sessionId: 'old', timestamp: 1_790_000_000_000, display: 'Fix it' }])),
      ],
    },
    { changes: [{ path: `${PROJECT}/read.jsonl`, isGone: true }] },
  ],
});

/** A file that cannot be read costs its own Sessions and nothing else. */
const unread = () =>
  home(
    [
      transcript('closed', worked('closed'), { mode: 0 }),
      transcript('closed-copy', [...worked('x', { tokens: 7 }), invoking('x')]),
      transcript('closed-copy', worked('x'), { mode: 0, project: '.claude/projects/old' }),
      transcript('closed-empty', idle()),
      transcript('closed-empty', idle(), { mode: 0, project: '.claude/projects/old' }),
      transcript('read', worked('read')),
      file('.claude/history.jsonl', lines([{ sessionId: 'closed', timestamp: 1_790_000_000_000, display: 'Fix it' }])),
    ],
    [transcript('closed', worked('closed'), { modified: SECOND + 1 })],
  );

const oldSessions = () => {
  const said = (sessionId, more = {}) => ({ sessionId, timestamp: 1_790_000_000_000, display: 'Fix it', ...more });
  const timestamps = [
    0,
    -1,
    1.9,
    '1790000000000',
    ' 1e12 ',
    '',
    null,
    true,
    'x',
    '2026-08-20',
    8.64e15,
    8.64e15 + 1,
    {},
  ];
  const displays = [
    'ok',
    'yes',
    '',
    7,
    null,
    '/clear',
    ' /clear ',
    '/clear now',
    '/model',
    '/effort',
    '/usage',
    '/rate-limit-options',
    '/resume',
    '/help',
    '<command-name>/clear',
  ];
  return home([
    transcript('known', worked('known')),
    file(
      '.claude/history.jsonl',
      `${lines([
        said('known'),
        ...[3, 1, 2].map((day) => said('span', { timestamp: day * 86_400_000 })),
        ...timestamps.map((timestamp, index) => said(`time-${index}`, { timestamp })),
        { sessionId: 'time-none', display: 'Fix it' },
        ...displays.map((display, index) => said(`display-${index}`, { display })),
        // A request that starts no work still says when and where.
        said('housekeeping', { display: '/clear', timestamp: 5, project: '/work/first' }),
        said('housekeeping', { timestamp: 9, project: '/work/second' }),
        said('folder', { project: '' }),
        said('folder', { project: 7 }),
        said('folder', { project: '/work/alpha/' }),
        said('folder', { project: '/work/later' }),
        said('no-folder', { project: null }),
        said('root', { project: '/' }),
        said('empty-folder', { project: '' }),
        said('😀😀😀😀😀'),
        said('é1234567890'),
        said(''),
        said(7),
        said(null),
        ['no', 'object'],
      ])}{"sessionId":"cut\n\n${JSON.stringify(said('last'))}`,
    ),
  ]);
};

/** Only the requests are left, or not even these. */
const noProjects = () => [
  home([file('.claude/history.jsonl', lines([{ sessionId: 'a', timestamp: 1, display: 'Fix it' }]))]),
  home([]),
  home([{ path: '.claude/projects', isDirectory: true }]),
];

/** What makes a collection fail. */
const failing = () => [
  home([file('.claude/projects', 'no directory')]),
  home([
    transcript('a', worked('a'), { project: 'elsewhere' }),
    { path: '.claude/projects', link: '{home}/elsewhere' },
  ]),
  home([transcript('a', worked('a')), file('.claude/history.jsonl', '', { mode: 0 })]),
  home([transcript('a', worked('a')), { path: '.claude/history.jsonl', isDirectory: true }]),
];

/** Some keep all that is theirs in one place, and lead there from where it is looked for. */
const linked = () =>
  home([
    transcript('linked', launching('linked', 'one'), { project: 'dotfiles/claude/projects/-work' }),
    transcript('agent-one', worked('linked', { isSidechain: true, sessionId: 'linked' }), {
      project: 'dotfiles/claude/projects/-work/linked/subagents',
    }),
    file('dotfiles/claude/projects/-work/linked/subagents/agent-one.meta.json', '{"toolUseId":"t-one"}'),
    file('dotfiles/claude/history.jsonl', lines([{ sessionId: 'old', timestamp: 1, display: 'Fix it' }])),
    file('dotfiles/claude/settings.json', '{"cleanupPeriodDays":99}'),
    { path: '.claude', link: '{home}/dotfiles/claude' },
  ]);

const settings = () => {
  const days = [undefined, 30, 30.5, 31, 0, -1, '99', null, true, 1e300];
  const said = days.map((cleanupPeriodDays) => JSON.stringify({ cleanupPeriodDays }));
  const texts = [...said, '{"cleanupPeriodDays":1e400}', '', '[]', 'null', '{'];
  const padded = (size) => file('.claude/settings.json', '{"cleanupPeriodDays":99}', { size });
  const payer = (hasApiKey) => file('.claude.json', JSON.stringify({ hasApiKey }));
  const session = transcript('a', worked('a'));
  return [
    home(...texts.map((text) => [file('.claude/settings.json', text)])),
    home([padded(1_048_576)], [padded(1_048_577)]),
    // Many keep their settings elsewhere, behind a link.
    home([
      file('dotfiles/settings.json', '{"cleanupPeriodDays":99}'),
      file('dotfiles/claude.json', '{"hasApiKey":true}'),
      { path: '.claude/settings.json', link: '{home}/dotfiles/settings.json' },
      { path: '.claude.json', link: '{home}/dotfiles/claude.json' },
      session,
    ]),
    home(
      [{ path: '.claude/settings.json', link: '{home}/nowhere' }],
      [{ path: '.claude/settings.json', isGone: true }],
    ),
    home([{ path: '.claude/settings.json', isDirectory: true }]),
    home([session], ...[true, false, 1, 0, 'x', '', {}, null].map((value) => [payer(value)]), [
      file('.claude.json', '{'),
    ]),
  ];
};

/** The order of the rows is the one in which the files are gone over. */
const order = () => {
  const ids = ['b', 'a', 'B', 'é', 'e', 'f', '10', '9', '-', '_', 'a b', '.hidden', '.jsonl', 'x.jsonl'];
  const below = (directory) =>
    ids.map((id) =>
      transcript(id === '.jsonl' ? '' : `${directory}${id}`, worked(id), { project: `.claude/projects/${directory}` }),
    );
  return home([
    ...['b', 'A', 'a/c', 'é', 'a.jsonl/x'].flatMap(below),
    file('.claude/projects/b/notes.txt', 'x'),
    file('.claude/projects/b/A.JSONL', lines(worked('capital'))),
    { path: '.claude/projects/b/link.jsonl', link: '{home}/.claude/projects/A/Aa.jsonl' },
    { path: '.claude/projects/linked', link: '{home}/.claude/projects/A' },
  ]);
};

const unknownTypes = () =>
  home([
    ...many(3, (index) =>
      transcript(`s${index}`, [...worked(`s${index}`), ...many(4, (type) => ({ type: `new-${index + type}` }))]),
    ),
    transcript('idle', [...idle(), { type: 'idle-type' }]),
    file(`${PROJECT}/refused.jsonl`, lines([...worked('r'), answer('r2', 'r-a', 20, { usage: { input_tokens: -1 } })])),
  ]);

/** Who started whom, when the Sessions do not agree about it. */
const lineage = () => [
  home([
    // By its own words, by the ones of the other, by a file beside the other, and by nobody.
    transcript('parent', launching('parent', 'said', 'lost')),
    agentOf('own', 'parent'),
    transcript('agent-said', worked('agent-said', { isSidechain: true })),
    transcript('agent-beside', worked('agent-beside', { isSidechain: true })),
    sidecar('parent', 'beside'),
    sidecar('parent', 'gone'),
    transcript('alone', worked('alone')),
    agentOf('orphan', 'nobody', { below: 'parent' }),
  ]),
  // Two that say they started it. What it says itself is stronger than both, and a file beside is weaker than a call.
  home([
    transcript('one', launching('one', 'both', 'own', 'call')),
    transcript('two', launching('two', 'both', 'own')),
    transcript('three', worked('three')),
    transcript('agent-both', worked('agent-both')),
    agentOf('own', 'three'),
    transcript('agent-call', worked('agent-call')),
    sidecar('two', 'call'),
    sidecar('two', 'files'),
    sidecar('three', 'files'),
    sidecar('two', 'own'),
    transcript('agent-files', worked('agent-files')),
  ]),
  // Circles: of itself, of two, and what leads into one.
  home([
    transcript('agent-self', launching('agent-self', 'self')),
    transcript('agent-beside', worked('agent-beside')),
    agentOf('a', 'agent-b'),
    agentOf('b', 'agent-a'),
    // Several of each, for it must not matter which one is looked at first.
    ...many(8, (index) => [
      transcript(
        `agent-into${index}`,
        launching(`agent-into${index}`, `found${index}`, `next${index}`).map((record) => ({
          ...record,
          sessionId: 'agent-a',
        })),
      ),
      transcript(`agent-found${index}`, worked('found')),
      transcript(`agent-next${index}`, launching('next', `last${index}`)),
      transcript(`agent-last${index}`, worked('last')),
    ]).flat(),
    // It says that it started itself, and another one does too.
    transcript('agent-both', launching('agent-both', 'both')),
    transcript('starter', launching('starter', 'both')),
    transcript('agent-c', launching('agent-c', 'd')),
    transcript('agent-d', launching('agent-d', 'e')),
    transcript('agent-e', launching('agent-e', 'c')),
  ]),
  // One of which only the requests are left has a parent too, and one that is held back starts nothing.
  home([
    transcript('parent', launching('parent', 'old')),
    file('.claude/history.jsonl', lines([{ sessionId: 'agent-old', timestamp: 1, display: 'Fix it' }])),
    transcript('held', launching('held', 'child', 'unknown')),
    transcript('held', worked('held'), { mode: 0, project: '.claude/projects/old' }),
    transcript('agent-child', worked('agent-child')),
  ]),
  // More than can be followed.
  home([
    transcript('many', [
      ask('q', 0),
      answer('a', 'q', 1, { content: [{ type: 'tool_use', id: 't', name: 'Agent', input: {} }] }),
    ]),
    transcript('broken', worked('broken')),
    file(`${PROJECT}/broken/subagents/agent-x.meta.json`, '{'),
  ]),
  // A link to nothing, in the place of the directory beside a transcript, is there and cannot be listed.
  home(
    [transcript('parent', worked('parent'))],
    [{ path: `${PROJECT}/parent/subagents`, link: '{home}/nowhere' }],
    [{ path: `${PROJECT}/parent/subagents`, isGone: true }],
  ),
  // The directory beside these transcripts would be the one that they are in, or the one above it.
  home([
    transcript('..', worked('..')),
    transcript('.', worked('.')),
    file('.claude/projects/subagents/agent-one.meta.json', '{}'),
    file(`${PROJECT}/subagents/agent-two.meta.json`, '{}'),
  ]),
  // A file beside the transcript changes without it.
  home(
    [transcript('parent', worked('parent')), transcript('agent-late', worked('agent-late'))],
    [sidecar('parent', 'late')],
    [{ path: `${PROJECT}/parent/subagents/agent-late.meta.json`, isGone: true }],
  ),
];

const config = (url, before = '') =>
  `${before}[core]\n\tbare = false\n[remote "origin"]\n\turl = ${url}\n\tfetch = +refs\n`;
const ALPHA = 'https://github.com/Example/Alpha.git';

/** The project of a Session, and what is said of its repository. */
const checkouts = () => {
  const recorded = { gitBranch: 'main' };
  const of = (id, folder, more = recorded) => transcript(id, worked(id, { folder: `{home}${folder}`, ...more }));
  const moving = (id, ...folders) =>
    transcript(
      id,
      folders.map((folder, index) => ({
        ...answer(`${id}${index}`, null, index),
        cwd: `{home}${folder}`,
        ...recorded,
      })),
    );
  const cloned = (folder, url) => file(`${folder}/.git/config`, config(url));
  const addresses = [
    'git@github.com:example/alpha.git',
    'https://gitlab.com/Group/Sub/beta',
    'git@code.example.com:Team/Gamma.git',
    'ssh://git@github.com/example/alpha.git',
    '/srv/git/alpha.git',
    '',
    `https://github.com/example/${'x'.repeat(300)}`,
  ];
  const configs = [
    `[remote "upstream"]\n\turl = https://github.com/other/alpha\n${config(ALPHA)}`,
    config(ALPHA).replaceAll('\n', '\r\n'),
    config(ALPHA).replace('url', 'URL'),
    config(ALPHA).replace('[remote "origin"]', '  [remote   "origin"]  '),
    config(ALPHA).replace('[remote "origin"]', '[remote "origin"] # mine'),
    config(ALPHA).replace('\turl', '\tpushurl = x\n\t; url = y\n\turl'),
    `[remote "origin"]\n\tfetch = x\n[branch "main"]\n\turl = ${ALPHA}\n`,
    `[remote "origin"]\n[remote "origin"]\n\turl = ${ALPHA}\n\turl = https://github.com/second/one\n`,
    `[remote "origin"]\n\turl = "${ALPHA}"\n`,
    `[remote "origin"]\n\turl ${ALPHA}\n`,
    '[core]\n',
    `${config(ALPHA)}${' '.repeat(65_536 - config(ALPHA).length)}`,
    `${config(ALPHA)}${' '.repeat(65_537 - config(ALPHA).length)}`,
  ];
  const pointers = [
    'gitdir: {home}/clones/alpha/.git/worktrees/tree\n',
    'gitdir:{home}/clones/alpha/.git/worktrees/tree',
    'gitdir: ../../clones/alpha/.git/worktrees/tree\r\n',
    'x\ngitdir: {home}/clones/alpha/.git/worktrees/tree  \nmore',
    'gitdir: {home}/clones/alpha/.git/modules/part\n',
    'gitdir: {home}/clones/alpha/.git/worktrees/tree/deeper\n',
    'gitdir: /.git/worktrees/tree\n',
    'gitdir: \n',
    'nothing\n',
    '',
    `gitdir: {home}/clones/alpha/.git/worktrees/tree\n${' '.repeat(5000)}`,
  ];
  // The longest pointer that is read, and one that is longer.
  const relative = 'gitdir: ../../clones/alpha/.git/worktrees/tree\n';
  pointers.push(relative.padEnd(4096), relative.padEnd(4097));
  const deep = many(34, (index) => `/${index}`).join('');
  return [
    home(
      [
        cloned('clones/alpha', ALPHA),
        of('in-it', '/clones/alpha'),
        of('below-it', '/clones/alpha/packages/web/'),
        of('no-branch', '/clones/alpha', {}),
        of('dots', '/clones/alpha/../alpha/./src'),
        of('gone', '/clones/deleted'),
        of('gone-below', '/clones/alpha/deleted/folder'),
        transcript('relative', worked('relative', { folder: 'clones/alpha', ...recorded })),
        transcript('no-folder', worked('no-folder', { folder: undefined, ...recorded })),
        transcript('no-character', worked('no-character', { folder: '', ...recorded })),
        transcript('nul', worked('nul', { folder: '{home}/clones/alpha\0', ...recorded })),
        transcript('page', worked('page', { folder: '{home}/clones/alpha', gitBranch: 'a b/é?#' })),
        transcript('linked', [
          ...worked('linked', { folder: '{home}/clones/alpha' }),
          ...['linked', undefined, 'other'].map((sessionId, index) => ({
            type: 'pr-link',
            timestamp: at(index),
            sessionId,
            prNumber: index + 1,
            prRepository: 'example/alpha',
            prUrl: `https://github.com/example/alpha/pull/${index + 1}`,
          })),
        ]),
        transcript('head', worked('head', { folder: '{home}/clones/alpha', gitBranch: 'HEAD' })),
        { path: 'clones/link', link: '{home}/clones/alpha' },
        of('through-a-link', '/clones/link'),
      ],
      // The clone was moved, and another one took its place.
      [file('clones/alpha/.git/config', config('https://github.com/example/other'), { modified: SECOND + 1 })],
      [file('clones/alpha/.git/config', '', { mode: 0, modified: SECOND + 2 })],
    ),
    home([
      cloned('clones/alpha', ALPHA),
      ...pointers.flatMap((pointer, index) => [
        file(`trees/tree-${index}/.git`, pointer),
        of(`tree-${index}`, `/trees/tree-${index}/src`),
      ]),
      file('trees/.git/config', config('https://github.com/example/around')),
      { path: 'links/inside/.git', link: '{home}/clones/alpha/.git' },
      of('linked', '/links/inside'),
      file('closed/.git', 'gitdir: x', { mode: 0 }),
      of('closed', '/closed'),
    ]),
    home([
      ...addresses.flatMap((url, index) => [
        cloned(`address/${index}`, url),
        of(`address-${index}`, `/address/${index}`),
      ]),
      ...configs.flatMap((text, index) => [
        file(`config/${index}/.git/config`, text),
        of(`config-${index}`, `/config/${index}`),
      ]),
      { path: 'config/none/.git', isDirectory: true },
      of('config-none', '/config/none'),
      // Nothing is known of these two either, so the checkout around them is the one.
      cloned('around', ALPHA),
      { path: 'around/none/.git', isDirectory: true },
      of('around-none', '/around/none'),
      file('around/closed/.git/config', config('https://github.com/example/closed'), { mode: 0 }),
      of('around-closed', '/around/closed'),
    ]),
    home([
      cloned('one', ALPHA),
      cloned('same', 'git@github.com:example/ALPHA.git'),
      cloned('other', 'https://github.com/example/other'),
      cloned('team', 'git@code.example.com:Team/Gamma.git'),
      cloned('team-small', 'git@code.example.com:team/gamma.git'),
      cloned('elsewhere', 'https://gitlab.com/example/alpha'),
      moving('two-hosts', '/one', '/elsewhere'),
      moving('same-clone', '/one', '/one/src'),
      moving('two-clones', '/one', '/same'),
      moving('two-repositories', '/one', '/other'),
      moving('and-back', '/one', '/other', '/one'),
      moving('to-nowhere', '/one', '/nowhere'),
      moving('from-nowhere', '/nowhere', '/one'),
      moving('nowhere', '/nowhere', '/nowhere/else'),
      moving('capitals', '/team', '/team-small'),
      // Only the first 64 folders are looked at, so nobody knows that the next one is of another repository.
      moving('one-too-many', ...many(64, (index) => `/one/${index}`), '/other', '/one/0'),
      moving('many-nowhere', ...many(65, (index) => `/nowhere/${index}`)),
    ]),
    home([
      file('{home}/.git/config'.slice(7), config(ALPHA)),
      ...[30, 31, 32, 33].map((depth) =>
        of(
          `depth-${depth}`,
          `/${deep
            .split('/')
            .slice(1, depth + 1)
            .join('/')}`,
        ),
      ),
    ]),
  ];
};

/** What a file holds is only known when it is read to its end, and it is read again when it changed. */
const changing = () =>
  home(
    [
      transcript('grows', worked('grows')),
      transcript('goes', worked('goes')),
      transcript('comes-back', worked('comes-back')),
    ],
    [
      transcript('grows', [...worked('grows'), answer('b', 'grows-a', 20)], { modified: SECOND + 1 }),
      { path: `${PROJECT}/goes.jsonl`, isGone: true },
      { path: `${PROJECT}/comes-back.jsonl`, isGone: true },
      file('.claude/history.jsonl', lines([{ sessionId: 'goes', timestamp: 1, display: 'Fix it' }])),
    ],
    [transcript('comes-back', worked('comes-back', { tokens: 5 }), { modified: SECOND + 2 })],
    [transcript('grows', idle(), { modified: SECOND + 3 })],
  );

export const fixedHomes = () => [
  copies(),
  ...retired(),
  omitted(),
  unread(),
  oldSessions(),
  ...noProjects(),
  ...failing(),
  linked(),
  ...settings(),
  order(),
  unknownTypes(),
  ...lineage(),
  ...checkouts(),
  changing(),
];
