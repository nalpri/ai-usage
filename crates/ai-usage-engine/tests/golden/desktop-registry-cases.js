/** Synthetic registries of Claude Desktop, over several looks at each: a case for each rule. */

export const MINUTE = 60_000;
export const DAY = 86_400_000;
export const START = Date.parse('2026-06-20T10:00:00.000Z');
export const REGISTRY = '.config/Claude/claude-code-sessions';
const OF_MACOS = 'Library/Application Support/Claude/claude-code-sessions';
const MOST_BYTES = 256 * 1024;

/** The least that a file has to say. */
export const session = (id, members = {}) => ({
  cliSessionId: `cli-${id}`,
  createdAt: START - DAY,
  cwd: '/work/allotment',
  isArchived: false,
  lastActivityAt: START - MINUTE,
  sessionId: `local_${id}`,
  title: `Water the ${id}`,
  ...members,
});

export const turn = (status_category, status_detail, members = {}) => ({
  postTurnSummary: { needs_action: '', status_category, status_detail, ...members },
});

/** Everything that a file can say. */
export const full = (id, members = {}) =>
  session(id, {
    backgroundTaskSuggestions: [
      {
        createdAt: START - DAY,
        expiresAt: START + DAY,
        id: 'task-1',
        prompt: 'Never read',
        title: 'Sow',
        tldr: 'Beans',
      },
      { id: 'task-2', title: 'Rake' },
    ],
    branch: 'feature/beans',
    completedTurns: 7,
    effort: 'high',
    interruptedAwaitingPerson: null,
    lastTurnReport: 'The bed is dug.\n',
    latestUserFrameAt: START - 2 * MINUTE,
    model: 'claude-opus-4-6',
    originCwd: '/work',
    postTurnSummary: {
      needs_action: 'Which beans?',
      status_category: 'blocked',
      status_detail: 'Waits for a choice.',
      summarizes_uuid: 'turn-1',
    },
    priorCliSessionIds: ['cli-before', 'cli-first'],
    prs: [
      {
        baseRef: 'main',
        branch: 'feature/beans',
        host: 'github.com',
        own: true,
        prNumber: 42,
        repo: 'example/allotment',
        state: 'OPEN',
        url: 'https://github.com/example/allotment/pull/42',
      },
      { host: 'github.com', prNumber: 43, repo: 'example/shed', state: 'MERGED' },
    ],
    resolvedBackgroundTaskSuggestions: { 10: 'dismissed', 9: 'dismissed', a: 'started_notified', b: 'dismissed' },
    sideSessionNotes: [{ at: START - DAY, batch: 1, report: 'Weeds.', sessionId: 'local_weeds', title: 'Weed' }],
    sourceBranch: 'main',
    spawnedFrom: { sessionId: 'local_root', sideSession: true, taskId: 'task-0', title: 'Garden' },
    titleSource: 'auto',
    turnWrapUp: { description: 'Dug.' },
    worktreePath: '/work/.trees/beans',
    writtenBranches: ['feature/beans', 'feature/peas'],
    ...members,
  });

export const placed = (path, value, more = {}) => ({
  modifiedMs: START - MINUTE,
  path: `${REGISTRY}/${path}`,
  text: typeof value === 'string' ? value : JSON.stringify(value),
  ...more,
});
/** The file of a Session. */
export const file = (value, more) => placed(`account/home/${value.sessionId}.json`, value, more);

const many = (length, make) => Array.from({ length }, (_, at) => make(at));
const once = (...changes) => [{ changes }];
/** Every file has something else to say by one of these. */
const each = (members) => once(...members.map((member, at) => file(session(`${at}`.padStart(3, '0'), member))));
const turnsOf = (count, turnAt) => many(count, (at) => ({ changes: [file(session('beans', turnAt(at)))] }));
const note = (at, more = {}) => ({ at: START + at, report: `Report ${at}`, sessionId: 'local_a', title: 'A', ...more });
const pullRequest = (more = {}) => ({
  host: 'github.com',
  prNumber: 1,
  repo: 'example/shed',
  state: 'OPEN',
  ...more,
});
const valuesOf = (names, values) => names.flatMap((name) => values.map((value) => ({ [name]: value })));

const NEEDED = ['sessionId', 'cliSessionId', 'cwd', 'createdAt', 'lastActivityAt', 'title', 'isArchived'];
const ANYTHING = [undefined, null, '', ' ', '\u{85}', 7, true, [], {}, 'x'.repeat(512), 'x'.repeat(513)];
const DATES = [
  ...[0, 0.9, -1, 1.5, 1_700_000_000, 8.64e15, 8.64e15 + 1, 1e21, null],
  ...['2026-06-20T10:00:00+02:00', '2026-02-30T10:00:00.000Z', '', 'soon'],
];
const COUNTS = [0, 1, 1.5, -1, 2 ** 53 - 1, 2 ** 53, '1', null];
/** The first turn that can be told of the store, by its key. */
const FIRST_TURN =
  "(SELECT MIN(declaration_key) FROM claude_desktop_turn_declarations WHERE declaration_key LIKE 't%')";

export const RULES = {
  'no registry': [{ changes: [] }],
  'an empty registry': once({ isDirectory: true, path: REGISTRY }),
  'all that a file can say': once(file(full('beans'))),
  'the least that a file has to say': once(file(session('beans'))),
  'each thing that is needed is something else': once(
    ...NEEDED.flatMap((name, at) =>
      ANYTHING.map((value, index) =>
        placed(`account/home/local_${at}-${index}.json`, session(`${at}-${index}`, { [name]: value })),
      ),
    ),
  ),
  'the longest path of a Session': each([{ cwd: `/${'x'.repeat(4095)}` }, { cwd: `/${'x'.repeat(4096)}` }]),
  'dates of a Session': each(valuesOf(['createdAt', 'lastActivityAt', 'latestUserFrameAt'], DATES)),
  'no object': once(
    ...['[]', 'null', '7', '"text"', '{', '', '{}', '{"a":1}}', '\u{feff}{}', '[{}]'].map((text, at) =>
      placed(`account/home/local_${at}.json`, text),
    ),
  ),
  'a mark before the text': once(placed('account/home/local_a.json', `\u{feff}${JSON.stringify(full('a'))}`)),
  'no text at all': once({ hex: '7b22ff227d', path: `${REGISTRY}/account/home/local_a.json` }),
  // The blanks of JavaScript, a character that ends the text of other languages, and letters of several bytes.
  'texts of every kind': each([
    ...['\u{feff}', '\u{85}', '\u{3000}'].map((blank) => turn('blocked', 'Prêt 👋', { needs_action: blank })),
    { title: 'Before\0after' },
    { cwd: '\0' },
    { title: `${'é'.repeat(255)}xY` },
    { branch: `${'é'.repeat(256)}` },
  ]),
  // Numbers, names in their order and half of a letter in a member that nobody reads, as no program of JavaScript writes them.
  'a text by hand': once(
    placed(
      'account/home/local_a.json',
      JSON.stringify(session('a')).replace(
        '{',
        '{"windowTitle":"\\ud83d","completedTurns":3.0,"resolvedBackgroundTaskSuggestions":{"done":"dismissed","9":"dismissed"},',
      ),
    ),
  ),
  'a member twice': once(
    placed('account/home/local_a.json', JSON.stringify(session('a')).replace('{', '{"title":"First","cwd":7,')),
  ),
  'texts of another shape': each(
    valuesOf(['effort', 'lastTurnReport', 'model', 'titleSource'], ['', 7, false, [], {}]),
  ),
  'names of another shape': each(
    valuesOf(
      ['branch', 'originCwd', 'sourceBranch', 'worktreePath'],
      ['', ' ', 7, [], 'x'.repeat(256), 'x'.repeat(257)],
    ),
  ),
  'a path that is too long': each(
    valuesOf(['originCwd', 'worktreePath'], [`/${'x'.repeat(4095)}`, `/${'x'.repeat(4096)}`]),
  ),
  'lists of names of another shape': each(
    valuesOf(
      ['priorCliSessionIds', 'writtenBranches'],
      [[], ['a', ''], ['a', 7], [' '], 'a', {}, ['x'.repeat(256)], ['x'.repeat(257)], ['x'.repeat(513)]],
    ),
  ),
  'long lists of names': each([
    { writtenBranches: many(64, (at) => `b${at}`) },
    { writtenBranches: many(65, (at) => `b${at}`) },
    { priorCliSessionIds: [...many(64, (at) => `c${at}`), ''] },
  ]),
  'texts that are cut': each([
    { title: 'x'.repeat(256) },
    { title: 'x'.repeat(257) },
    { title: `${'x'.repeat(255)}😀` },
    { title: `${'x'.repeat(254)}😀!` },
    { lastTurnReport: 'é'.repeat(1001) },
    { model: 'm'.repeat(300) },
    { turnWrapUp: { description: 'x'.repeat(1001) } },
    { spawnedFrom: { sessionId: 'local_root', title: 'x'.repeat(257) } },
    turn('completed', 'x'.repeat(513), { needs_action: 'y'.repeat(513) }),
    { backgroundTaskSuggestions: [{ id: 'a', title: 'x'.repeat(257), tldr: 'y'.repeat(513) }] },
  ]),
  'the number of turns': each(valuesOf(['completedTurns'], COUNTS)),
  'where the title is from': each(valuesOf(['titleSource'], ['auto', 'tool', 'unknown', 'person', '', null])),
  'a person is waited for': each(valuesOf(['interruptedAwaitingPerson'], [true, false, 0, {}])),
  'pull requests': each(
    valuesOf(
      ['prs'],
      [
        {},
        [7],
        [pullRequest(), null],
        ...COUNTS.map((prNumber) => [pullRequest({ prNumber })]),
        [pullRequest({ host: '', repo: 7, state: undefined })],
        [pullRequest({ host: ' ' })],
        [pullRequest({ repo: undefined })],
        [pullRequest({ state: undefined })],
        [pullRequest({ own: 'yes' })],
        [pullRequest({ own: null, url: null })],
        [pullRequest({ baseRef: '', branch: 7, url: '' })],
        many(65, (at) => pullRequest({ prNumber: at + 1 })),
      ],
    ),
  ),
  suggestions: each(
    valuesOf(
      ['backgroundTaskSuggestions'],
      [
        'none',
        [{ title: 'No id' }],
        [{ id: 'a' }],
        [{ id: ' ', title: 7 }],
        [{ createdAt: 'soon', expiresAt: -1, id: 'a', title: 'A', tldr: 7 }],
        [{ createdAt: null, expiresAt: null, id: 'a', title: 'A', tldr: null }],
        [{ id: 'a', title: ' ' }],
        many(65, (at) => ({ id: `${at}`, title: 'A' })),
      ],
    ),
  ),
  'how suggestions ended': each(
    valuesOf(
      ['resolvedBackgroundTaskSuggestions'],
      [
        [],
        { a: 'finished' },
        { a: 7 },
        { '': 'dismissed' },
        { ['x'.repeat(513)]: 'dismissed' },
        { '01': 'dismissed', 1: 'dismissed', 2: 'dismissed', z: 'dismissed', é: 'dismissed' },
        Object.fromEntries(many(65, (at) => [`${64 - at}`, 'dismissed'])),
        { ...Object.fromEntries(many(65, (at) => [`t${at}`, 'dismissed'])), u: 'finished' },
        { ...Object.fromEntries(many(64, (at) => [`t${at}`, 'dismissed'])), u: 'finished' },
      ],
    ),
  ),
  // An object of JavaScript has a number before its other names, wherever the text has it.
  'more suggestions than are kept, with a number last': once(
    placed(
      'account/home/local_a.json',
      JSON.stringify(
        session('a', {
          resolvedBackgroundTaskSuggestions: {
            ...Object.fromEntries(many(64, (at) => [`t${at}`, 'dismissed'])),
            number: 'started_notified',
          },
        }),
      ).replace('"number"', '"5"'),
    ),
  ),
  'a suggestion with a name of JavaScript': once(
    placed(
      'account/home/local_a.json',
      JSON.stringify(
        session('a', { resolvedBackgroundTaskSuggestions: { proto: 'dismissed', z: 'dismissed' } }),
      ).replace('proto', '__proto__'),
    ),
  ),
  'what other Sessions told': each(
    valuesOf(
      ['sideSessionNotes'],
      [
        {},
        [note(1), 7],
        [note(1, { sessionId: '' })],
        [note(1, { at: 'soon' })],
        [note(1, { report: 7 })],
        [note(1, { title: null })],
        [note(1, { report: 'r'.repeat(1001), title: 't'.repeat(257) })],
        many(20, (at) => note(at)),
        many(21, (at) => note(-at)),
        many(24, (at) => note(at % 3)),
      ],
    ),
  ),
  'where a Session came from': each(
    valuesOf(
      ['spawnedFrom'],
      [
        [],
        'local_root',
        {},
        { sessionId: 'local_root' },
        { sessionId: 'local_root', sideSession: 1, taskId: '', title: 7 },
        { sessionId: 'local_root', sideSession: false, taskId: null, title: '' },
      ],
    ),
  ),
  'what was said of a turn': each([
    { postTurnSummary: [] },
    { postTurnSummary: {} },
    turn('waiting', 'x'),
    turn('blocked', 7),
    turn('blocked', ''),
    turn('blocked', 'x', { needs_action: 7, summarizes_uuid: '' }),
    turn('review_ready', 'x', { needs_action: ' \u{a0}\n' }),
    turn('completed', 'x', { needs_action: null, summarizes_uuid: null }),
    { turnWrapUp: 'Done' },
    { turnWrapUp: {} },
    { turnWrapUp: { description: 7 } },
  ]),
  'more than three members of another shape': each([
    { branch: 7, completedTurns: -1, effort: 7, model: 7, prs: 7, titleSource: 7 },
    { prs: [pullRequest({ baseRef: 7, branch: 7, url: 7 })] },
  ]),
  'names of files': once(
    ...['local_.json', 'local_a.JSON', 'local_a.json.tmp', 'Local_a.json', 'local_a', 'local_a\\b.json', 'a.json'].map(
      (name, at) => placed(`account/home/${name}`, session(`${at}`)),
    ),
    placed('account/home/deleted_local_a.json', session('deleted')),
    placed('account/local_a.json', session('higher')),
    placed('local_a.json', session('highest')),
    placed('account/home/deeper/local_a.json', session('deeper')),
    placed('account/home/local_é ü.json', session('accents')),
  ),
  'directories in their order': once(
    ...['b/x', 'a/y', 'B/x', 'é/x', 'a/Z', '\u{ffee}/x', '😀/x'].map((directory, at) =>
      placed(`${directory}/local_a.json`, session('same', { title: `From ${at}` })),
    ),
  ),
  'files in their order': once(
    ...['b', 'a', 'B', 'é', 'e', 'f', '10', '9', '_', '-', 'A'].map((name, at) =>
      placed(`account/home/local_${name}.json`, session('same', { title: `From ${at}` })),
    ),
  ),
  'a directory with no name': once(placed(' /home/local_a.json', session('a')), file(session('b'))),
  'no regular file': once(
    { isDirectory: true, path: `${REGISTRY}/account/home/local_a.json` },
    file(session('b')),
    { link: 'local_b.json', path: `${REGISTRY}/account/home/local_c.json` },
    { link: 'nowhere', path: `${REGISTRY}/account/home/local_d.json` },
  ),
  'links to directories': once(
    file(session('b')),
    { link: 'account', path: `${REGISTRY}/other` },
    { link: 'home', path: `${REGISTRY}/account/work` },
  ),
  'the largest file': once(
    file(session('a'), { paddedTo: MOST_BYTES }),
    file(session('b'), { paddedTo: MOST_BYTES + 1 }),
    // It has no more letters than a file may have bytes.
    file(session('c', { title: 'é' }), { paddedTo: MOST_BYTES + 1 }),
  ),
  'the largest number of files': once({ ...placed('account/home/local_#.json', '7'), copies: 2000 }),
  'too many files': once(
    { ...placed('account/home/local_#.json', '7'), copies: 1999 },
    file(session('x')),
    placed('account/work/local_y.json', session('y')),
  ),
  'nobody may read a file': once(file(session('a'), { mode: 0 }), file(session('b'))),
  'nobody may list an organization': once(
    placed('account/closed/local_a.json', session('a')),
    { mode: 0, path: `${REGISTRY}/account/closed` },
    file(session('b')),
  ),
  'nobody may list an account': once(
    placed('a-closed/work/local_a.json', session('a')),
    { mode: 0, path: `${REGISTRY}/a-closed` },
    file(session('b')),
  ),
  'nobody may list the registry': [
    { changes: [file(session('a'))] },
    { changes: [{ mode: 0, path: REGISTRY }] },
    { changes: [{ mode: 0o700, path: REGISTRY }] },
  ],
  'the registry of another platform': once({
    ...file(session('a')),
    path: `${OF_MACOS}/account/home/local_a.json`,
  }),
  'registries of two platforms': once(file(session('a')), {
    ...file(session('b')),
    path: `${OF_MACOS}/account/home/local_b.json`,
  }),
  'when a file was changed': once(
    file(session('a'), { modifiedMs: START + 0.5 }),
    file(session('b'), { modifiedMs: -1500 }),
    file(session('c'), { modifiedMs: 0 }),
  ),

  'a file that is as it was': [{ changes: [file(full('beans'))] }, { changes: [] }],
  'a file that was written again': [
    { changes: [file(full('beans'))] },
    { changes: [file(full('beans'), { modifiedMs: START })] },
  ],
  'another text at the same moment': [
    { changes: [file(full('beans'))] },
    { changes: [file(full('beans', { completedTurns: 8 }))] },
  ],
  'a file that is gone': [
    { changes: [file(full('beans')), file(session('peas'))] },
    { changes: [{ isGone: true, path: `${REGISTRY}/account/home/local_beans.json` }] },
  ],
  'a Session in two files': [
    {
      changes: [file(session('beans', { title: 'First' })), placed('account/work/local_beans.json', session('beans'))],
    },
    { changes: [] },
  ],
  'a member that nobody knows any more': [
    { changes: [file(full('beans'))] },
    { changes: [file(full('beans', { postTurnSummary: 7 }))] },
    { changes: [file(full('beans'))] },
  ],
  'a Session with another title': [
    { changes: [file(session('beans')), file(session('peas'))] },
    { changes: [file(session('beans', { title: 'Beans' }))] },
    // Of the same size, at the same place and of the same moment.
    { changes: [file(session('beans', { title: 'Peans' }))] },
    { changes: [file(session('beans', { title: '\n Beans\u{a0}' }))] },
    { changes: [file(session('beans', { title: ' ' }))] },
    { changes: [file(session('beans', { cliSessionId: 'cli-other', title: 'Beans' }))] },
  ],
  'the title of the last active one': [
    { changes: [file(session('a')), file(session('b', { cliSessionId: 'cli-a', lastActivityAt: START }))] },
    { changes: [file(session('a', { lastActivityAt: START + 1 }))] },
    { changes: [file(session('c', { lastActivityAt: START + 2, priorCliSessionIds: ['cli-before', 'cli-a'] }))] },
  ],
  'a title from a row that nobody can read': [
    { changes: [file(session('beans')), file(session('peas'))] },
    { changes: [], sql: ["UPDATE claude_desktop_sessions SET created_at = 'soon' WHERE cli_session_id = 'cli-beans'"] },
    { changes: [file(session('beans', { completedTurns: 1 }))] },
  ],

  'one turn after the other': turnsOf(4, (at) => ({
    lastActivityAt: START + at * MINUTE,
    ...turn(['blocked', 'completed', 'review_ready'][at % 3], `Turn ${at}`, {
      needs_action: at === 0 ? 'Which?' : '',
      ...(at % 2 === 0 ? { summarizes_uuid: `turn-${at}` } : {}),
    }),
  })),
  'more turns than are kept': turnsOf(11, (at) => ({
    lastActivityAt: START + at * MINUTE,
    ...turn('completed', 'Done.', { summarizes_uuid: `turn-${at}` }),
  })),
  'turns of one moment': turnsOf(12, (at) => turn('completed', 'Done.', { summarizes_uuid: `turn-${(at * 7) % 12}` })),
  'a turn that comes again': turnsOf(5, (at) => ({
    lastActivityAt: START + at * MINUTE,
    ...turn('blocked', `Turn ${at % 2}`, { needs_action: `Which ${at}?`, summarizes_uuid: `turn-${at % 2}` }),
  })),
  'other words for the same turn': turnsOf(3, (at) => ({
    lastActivityAt: START + at * MINUTE,
    ...turn('blocked', `Words ${at}`, { summarizes_uuid: 'turn-1' }),
  })),
  // Before the first turn, after it, in the next one, never, in the future, and at the very moment.
  'answers of the person': turnsOf(7, (at) => ({
    lastActivityAt: START + at * MINUTE,
    latestUserFrameAt: [-MINUTE, 90_000, 90_000, null, 100 * MINUTE, 5 * MINUTE, 5 * MINUTE + 1].map((after) =>
      after === null ? null : START + after,
    )[at],
    ...turn('blocked', 'Waits.', { needs_action: 'Which?', summarizes_uuid: `turn-${[0, 0, 1, 1, 2, 3, 4][at]}` }),
  })),
  'an answer from before the turn': turnsOf(2, (at) => ({
    lastActivityAt: START + at * MINUTE,
    latestUserFrameAt: START - MINUTE,
    ...turn('blocked', 'Waits.', { summarizes_uuid: `turn-${at}` }),
  })),
  'an answer in the moment of the turn': turnsOf(2, (at) => ({
    lastActivityAt: START + at * MINUTE,
    latestUserFrameAt: START + at * MINUTE,
    ...turn('blocked', 'Waits.', { summarizes_uuid: `turn-${at}` }),
  })),
  'a message after an answer': turnsOf(4, (at) => ({
    lastActivityAt: START,
    latestUserFrameAt: START + at * MINUTE,
    ...turn('blocked', 'Waits.', { summarizes_uuid: at < 3 ? 'turn-1' : 'turn-2' }),
  })),
  'nothing is said of a turn any more': [
    { changes: [file(session('beans', turn('blocked', 'Waits.')))] },
    { changes: [file(session('beans'))] },
    { changes: [file(session('beans', turn('completed', 'Done.')))] },
  ],
  'a store without the turns': [
    { changes: [file(session('beans', turn('blocked', 'Waits.'))), file(session('peas'))] },
    { changes: [], sql: ['DELETE FROM claude_desktop_turn_declarations'] },
  ],
  'a turn that was taken for the past': [
    { changes: [file(session('beans', turn('blocked', 'Waits.', { summarizes_uuid: 'turn-1' })))] },
    {
      changes: [],
      sql: ["UPDATE claude_desktop_turn_declarations SET superseded_at = declared_at, superseded_by_key = 'turn-2'"],
    },
  ],
  'turns that nobody can read': [
    ...turnsOf(8, (at) => ({
      lastActivityAt: START + at,
      ...turn('blocked', 'Waits.', { summarizes_uuid: `turn-${at}` }),
    })),
    ...[
      "declared_at = 'soon'",
      'superseded_by_key = NULL',
      "status_category = 'waiting'",
      "needs_action = printf('%0513d', 0)",
      "replied_at = ''",
      "status_detail = x'00'",
      "status_detail = printf('%0513d', 0)",
      "declaration_key = ' '",
    ].map((broken, at) => ({
      changes: [
        file(
          session('beans', {
            lastActivityAt: START + 10 + at,
            ...turn('completed', 'Done.', { summarizes_uuid: `u-${at}` }),
          }),
        ),
      ],
      sql: [
        `UPDATE claude_desktop_turn_declarations SET ${broken} WHERE declaration_key = ${FIRST_TURN}`,
        // The next one breaks another row.
        "UPDATE claude_desktop_turn_declarations SET declaration_key = 'broken ' || declaration_key" +
          ` WHERE declaration_key = ${FIRST_TURN}`,
      ],
    })),
  ],
  'a turn with the key of one that nobody can read': [
    { changes: [file(session('beans', turn('blocked', 'Waits.', { summarizes_uuid: 'turn-1' })))] },
    {
      changes: [
        file(session('beans', { lastActivityAt: START, ...turn('blocked', 'Waits.', { summarizes_uuid: 'turn-1' }) })),
      ],
      sql: ["UPDATE claude_desktop_turn_declarations SET declared_at = 'soon'"],
    },
  ],
  'another machine': [
    { changes: [file(session('beans', turn('blocked', 'Waits.')))] },
    {
      changes: [],
      sql: [
        "UPDATE claude_desktop_sessions SET machine_id = 'other'",
        "UPDATE claude_desktop_turn_declarations SET machine_id = 'other'",
        "UPDATE claude_desktop_collection_state SET machine_id = 'other'",
      ],
    },
  ],
};
