import type { JsonValue } from '../digest';
import type { ScriptedAnswer, ToolBehaviour } from '../sandbox/fake-tools';
import type { Fixture } from '../sandbox/fixture';
import { at, file, NO_BLANK, session } from './synthetic-desktop';
import { configuration } from './synthetic-github';

/** So much is read of an answer, and not a byte more. */
const READ = 512 * 1024;
/** Nobody has these addresses. Of one that Jira gives for a person, no more is kept than what stands before the sign. */
export const ADDRESSES = ['gardener@example.com', 'helper@example.com'];
const [GARDENER = '', HELPER = ''] = ADDRESSES;

type Files = Fixture['files'];
type Members = Readonly<Record<string, JsonValue>>;

const said = (name: string, content: JsonValue): Files => ({
  [`<work>/jira/${name}`]: { content: typeof content === 'string' ? content : `${JSON.stringify(content)}\n` },
});
export const placeOf = (name: string): string => `<work>/jira/${name}`;

/** What Jira shows of a ticket in the words of `acli jira workitem view`. Nobody works on it, and nothing was said of it. */
export const ticket = (key: string, fields: Members = {}, beside: Members = {}): Files =>
  said(`${key}.json`, {
    fields: {
      assignee: null,
      comment: { comments: [], total: 0 },
      status: { name: 'To Do', statusCategory: { key: 'new', name: 'To Do' } },
      summary: `About ${key}`,
      updated: '2026-07-14T18:30:00.000+0000',
      ...fields,
    },
    id: '10001',
    key,
    ...beside,
  });
const shownAt = (address: string): Members => ({ self: address });

const paragraph = (...content: readonly Members[]): Members => ({ content: [...content], type: 'paragraph' });
const text = (words: string): Members => ({ text: words, type: 'text' });
const written = (...content: readonly (Members | null)[]): Members => ({
  content: [...content],
  type: 'doc',
  version: 1,
});
const comment = (id: JsonValue, created: string, body: JsonValue, author: JsonValue = { displayName: 'Gardener' }) => ({
  author,
  body,
  created,
  id,
});
/** The same words in a list within a list, and so on. Jira shows them all, and not all of them are read. */
const nested = (depth: number): Members =>
  depth === 0
    ? text('0')
    : { attrs: { text: `${depth}` }, content: depth === 1 ? [text('0')] : [nested(depth - 1)], type: 'bulletList' };

/** A search as Jira gives it, and as a list alone. */
export const listed = (keys: readonly string[]): Members[] =>
  keys.map((key) => ({ fields: { summary: `About ${key}` }, id: '10001', key }));
export const envelope = (keys: readonly string[], total = keys.length): Members => ({ issues: listed(keys), total });
export const mine = (found: JsonValue): Files => said('mine.json', found);
export const changed = (found: JsonValue): Files => said('changed.json', found);

export const MINE = 'assignee = currentUser() AND statusCategory != Done';
/** The question for those of these tickets that changed within so many minutes. */
export const changesOf = (keys: readonly string[], minutes: number): string =>
  `key IN (${keys.join(',')}) AND updated >= "-${minutes}m" ORDER BY updated ASC`;

/** What the engine adds to the environment of `acli`, what it hands on, and what it keeps for itself. */
const VARIABLES = [
  ...['CI', 'NO_COLOR', 'PAGER'],
  ...['HOME', 'LANG', 'XDG_CONFIG_HOME'],
  ...['AI_USAGE_HOME', 'GH_TOKEN', 'TMPDIR', 'TZ'],
];
export const told = (answer: ScriptedAnswer): ScriptedAnswer => ({ ...answer, variables: VARIABLES });
const refused = (key: string, body: JsonValue, code = 1): ScriptedAnswer =>
  told({
    asked: ['view', key],
    code,
    stderr: 'Error: refused\n',
    stdout: typeof body === 'string' ? body : JSON.stringify(body),
  });
const NOT_THERE = { errorMessages: ['Issue does not exist or you do not have permission to see it.'], status: 404 };

/** It tells what the files say. There is a file for each way in which it fails. */
export const readingJira = (more: readonly ScriptedAnswer[] = []): ToolBehaviour => ({
  answers: [
    // Nobody can be reached.
    told({ asked: ['jira'], code: 1, stderr: 'Error: network\n', stdoutOf: '/work/jira/offline' }),
    told({ asked: ['--jql', MINE], code: 1, stdoutOf: '/work/jira/mine-refused.json' }),
    told({ asked: ['--jql', MINE], endsBy: 'SIGTERM', stdoutOf: '/work/jira/mine-ended' }),
    told({ asked: ['--jql', MINE], stdoutOf: '/work/jira/mine.json' }),
    told({ asked: ['--jql', MINE], stdout: '[]\n' }),
    ...more,
    told({ asked: ['workitem', 'search'], code: 1, stdoutOf: '/work/jira/changed-refused.json' }),
    told({ asked: ['workitem', 'search'], stdoutOf: '/work/jira/changed.json' }),
    told({ asked: ['workitem', 'search'], stdout: '[]\n' }),
    told({ asked: ['workitem', 'view'], endsCaller: true, stdoutOf: '/work/jira/ending' }),
    told({ asked: ['workitem', 'view'], code: 1, stdoutOf: '/work/jira/refused.json' }),
    refused('TEND-12', { errorMessages: [], response: { httpStatus: '500' } }),
    refused('TEND-13', { errorMessages: ['Refused'] }),
    refused('TEND-14', '<html>', 2),
    refused('TEND-15', { code: 1, error: { statusCode: '429' }, status: 'late' }),
    // Something ends it before it is done.
    told({ asked: ['view', 'TEND-16'], endsBy: 'SIGTERM', stdout: '{' }),
    // They need the site as well, for which another one asks before they answer.
    ...['TEND-10', 'TEND-23'].map((key) =>
      told({ afterMs: 3000, asked: ['view', key], onceDone: ['auth', 'status'], stdoutOf: `/work/jira/${key}.json` }),
    ),
    told({ asked: ['workitem', 'view'], stdoutOf: '/work/jira/<argument after view>.json' }),
    told({ asked: ['workitem', 'view'], code: 1, stderr: 'Error: not found\n', stdout: JSON.stringify(NOT_THERE) }),
    told({ asked: ['auth', 'status'], stdoutOf: '/work/jira/site' }),
    told({
      asked: ['auth', 'status'],
      code: 1,
      stderr: 'Error: unauthorized\n',
      stdout: '✗ Not authenticated\n  Site: synthetic-gardens.atlassian.net\n',
    }),
  ],
  kind: 'script',
});

export const configured = (jira: Members): Files => configuration({ jira });
export const upTo = (first: number, count: number): number[] =>
  Array.from({ length: count }, (_, index) => first + index);
export const tend = (number: number): string => `TEND-${number}`;

/** Tickets that nobody can look at, each for another reason. */
export const FAILING = [...upTo(11, 12), 24, 25, 26].map(tend);
/** The branches of the Sessions of Claude Desktop, of which some name tickets. */
export const BRANCHES: Files = {
  ...file(
    session('digging', {
      branch: 'fix/BEDS-2',
      cwd: '/work/TEND-98',
      prs: [
        { branch: 'TEND-5/water', host: 'github.com', own: false, prNumber: 9, repo: 'example/shop', state: 'OPEN' },
      ],
      sourceBranch: 'release/TEND-3/beside/TEND-4',
      title: 'TEND-99 is in the title alone',
      writtenBranches: ['feat/TEND-1/dig', 'TEND-2'],
    }),
    10,
  ),
  ...file(
    session('sowing', {
      branch: 'again/TEND-2',
      lastActivityAt: at(5),
      // None of the last ones is a ticket.
      writtenBranches: [
        ...upTo(11, 16).map(tend),
        'R2D-5',
        'tend-90',
        'TEND-0',
        'TEND-00',
        'TEND-91-dig',
        'T-92',
        'dig/TEND-93x',
        'dig/TEND-93_beds',
        // Digits and letters that no key has.
        'TEND-\u0663',
        'MY_BEDS-9',
      ],
    }),
    5,
  ),
  ...file(session('idle', { branch: 'TEND-94', lastActivityAt: Date.UTC(2026, 6, 1, 9) }), 1),
};

/** As many units of JavaScript as are kept, of which the last letter has two. The first one has two bytes. */
const LONG_SUMMARY = `é${'s'.repeat(254)}\u{1f331} and more`;
/** The same of a name, of which nearly every letter has two bytes. */
const LONG_NAME = `${'\u0436'.repeat(63)}\u{1f331} and more`;
const SITE = '✓ Authenticated\n  Site: Synthetic-Gardens.atlassian.net\n  Email: gardener@example.com\n  Token: ****\n';
const padded = (files: Files, bytes: number): Files =>
  Object.fromEntries(
    Object.entries(files).map(([place, { content }]) => [
      place,
      { content: content + ' '.repeat(bytes - Buffer.byteLength(content)) },
    ]),
  );
const spoilt = (files: Files): Files =>
  Object.fromEntries(
    Object.entries(files).map(([place, { content }]) => [
      place,
      {
        content: Buffer.from(content.replace('About', '\u00ff'), 'latin1').toString('base64'),
        encoding: 'base64' as const,
      },
    ]),
  );
const second = (index: number): string => `2026-07-13T08:00:${10 + index}.000+0000`;

export const FIRST: Files = {
  // One is found twice, one is of Desktop as well, and one has the number of another project.
  ...mine(envelope(['BEDS-6', 'TEND-1', 'TEND-7', 'BEDS-8', 'BEDS-8', 'BEDS-7', 'TEND-6', 'TEND-9'])),
  // What changed is looked at before what nobody has looked at yet.
  ...changed(envelope(['TEND-9', 'TEND-3'])),
  ...said('site', SITE),
  ...ticket(
    'TEND-1',
    {
      assignee: { displayName: 'Synthetic Gardener', emailAddress: GARDENER },
      comment: {
        comments: [
          comment(
            '501',
            '2026-07-13T10:00:00.250+0200',
            written(
              paragraph(text('The  first'), text('\nbed\t'), {
                attrs: { text: 'is not' },
                text: 'is',
                type: 'mention',
              }),
            ),
          ),
          comment(
            502,
            '2026-07-13T08:00:01.000+0000',
            written(paragraph({ attrs: { text: '@Helper' }, type: 'mention' }, text('is it done?'))),
            { emailAddress: HELPER },
          ),
          comment('', '2026-07-13T07:00:00Z', 'As  a text alone', HELPER),
        ],
        total: 3,
      },
      parent: { key: 'TEND-100' },
      sprint: [{ name: 'Spring' }, { name: 'Summer' }],
      status: { name: 'In Bearbeitung', statusCategory: { key: 'indeterminate', name: 'Done' } },
      // Behind the time of the store, and not by whole hours.
      updated: '2026-07-14T13:00:00.250-0530',
    },
    // The address of the answer comes before another one that is given beside it.
    {
      ...shownAt('http://jira.example.com:8080/garden/rest/api/3/issue/10001?expand=names#top'),
      url: 'https://other.example.com/browse/TEND-1',
    },
  ),
  // Everything beside the key, as an older `acli` prints it.
  ...said('TEND-2.json', {
    assignee: HELPER,
    comments: [
      { author: { name: LONG_NAME }, body: null, createdAt: '2026-07-13T08:00:00Z' },
      { author: null, body: `${'b'.repeat(278)} \u{1f331}`, createdAt: '2026-07-13T08:00:00Z', id: 'last' },
    ],
    key: ' tend-2 ',
    parent: 'tend-1',
    sprint: 'Spring',
    status: 'Waiting',
    summary: LONG_SUMMARY,
    updatedAt: '2026-07-14T18:30:00Z',
    url: 'https://jira.example.com/browse/ANY',
  }),
  // The same number as the one above, in another project.
  ...ticket(
    'BEDS-2',
    { status: { name: 'Erledigt', statusCategory: { key: 'DONE' } } },
    shownAt('https://a@jira.example.com/browse/BEDS-2'),
  ),
  // Jira says nothing at all.
  ...said('TEND-3.json', {}),
  ...ticket(
    'TEND-4',
    {
      assignee: { displayName: ' @nobody', name: 'Not asked' },
      // Of more than are kept the newest ones stay. Those of one moment keep their order.
      comment: {
        comments: [
          ...upTo(0, 9).map((index) => comment(`${index}`, second(index), `Note ${index}`)),
          // Nor does the name of another one make it that one.
          ...[
            ['one', 'one'],
            ['another', 'another'],
            ['one', 'once more'],
          ].map(([id = '', words = '']) => comment(id, second(9), words)),
        ],
        total: 40,
      },
      parent: { key: null },
      sprint: { goal: 'None', name: null },
      status: { name: 'Later', statusCategory: { key: 'constructor', name: 'IN PROGRESS' } },
      updated: '',
      updatedAt: '2026-07-14T18:30:00Z',
    },
    // The other address is not asked for.
    {
      ...shownAt('https://api.atlassian.com/ex/jira/rest/api/3/issue/10001'),
      url: 'https://jira.example.com/browse/TEND-4',
    },
  ),
  // The address of a server that no person can open. The site is asked for once, whoever needs it.
  ...ticket(
    'TEND-5',
    { assignee: { emailAddress: HELPER, name: 'Alias' }, summary: 's'.repeat(256) },
    shownAt('https://jira-prod.atl-paas.net/rest/api/3/issue/10001'),
  ),
  ...ticket(
    'TEND-6',
    { status: { name: `${'N'.repeat(255)}\u{1f331}`, statusCategory: { key: 'undefined', name: 'Done' } } },
    shownAt('https://jira-other.atl-paas.net/rest/api/3/issue/10001'),
  ),
  // More than is read of one: twenty parts within each other, two thousand of them, also when the last one is a word, and
  // 280 units, which are counted before the blanks among them become one, and cut after that.
  ...ticket('TEND-7', {
    comment: {
      comments: [
        comment('deep', second(2), nested(25)),
        comment(
          'wide',
          second(1),
          written(...upTo(0, 990).map(() => ({ type: 'rule' })), ...upTo(0, 20).map((index) => text(`${index}`))),
        ),
        comment(
          'odd',
          second(4),
          written(null, ...upTo(0, 990).map(() => ({ type: 'rule' })), ...upTo(0, 20).map((index) => text(`${index}`))),
        ),
        comment('blank', second(5), written(text(' '.repeat(290)), text('too late'))),
        // A sign of two units counts as two.
        comment('sign', second(8), written(text(`${' '.repeat(277)}\u{1f331}`), text('too late'))),
        // A list of lists has its words at odd levels.
        comment('list', second(9), [nested(25)]),
        comment('cut', second(3), written(text(`${'c'.repeat(279)} more`))),
        comment('long', second(0), written(...upTo(0, 100).map((index) => text(`word ${index}`)))),
        // More bytes than units are kept, and then another paragraph.
        comment('letters', second(6), written(paragraph(text('\u0434'.repeat(200))), paragraph(text('and more'))), {
          displayName: `Helper @ the garden, ${HELPER}`,
        }),
        // Two of these are blanks and one is none, of which other languages say the opposite.
        comment('blanks', second(7), `One\u00a0 bed${NO_BLANK}and\ufeffanother`, {
          displayName: `${'n'.repeat(63)} and more`,
        }),
      ],
      total: -1,
    },
    status: { name: 'Soon', statusCategory: { key: 'later', name: 'Soon' } },
  }),
  ...ticket(
    'BEDS-6',
    { assignee: { displayName: '  ', name: 'Not asked' }, status: null, summary: null },
    shownAt('ftp://jira.example.com/browse/BEDS-6'),
  ),
  ...ticket(
    'BEDS-8',
    { parent: { key: 'TEND-0' }, status: { name: 'Waiting', statusCategory: null } },
    { url: 'https://jira.example.com/issues/BEDS-8' },
  ),
  // It cannot be read either, and later nobody names it any more.
  ...ticket('BEDS-7', {}, { key: 'TEND-7' }),
  ...padded(ticket('TEND-9', { summary: 'Über TEND-9' }), READ),
  ...ticket('R2D-5', { status: { name: 'Fertig', statusCategory: { name: 'Done' } } }),
  // Longer by one byte, and not by one letter.
  ...padded(ticket('TEND-17', { summary: 'Über TEND-17' }), READ + 1),
  ...spoilt(ticket('TEND-18')),
  ...ticket('TEND-19', {}, { key: 'BEDS-19' }),
  ...ticket('TEND-20', { comment: { comments: [comment('1', 'yesterday', 'No date')], total: 1 } }),
  ...ticket('TEND-21', { updated: 1_784_000_000 }),
  ...ticket('TEND-22', { status: 3 }),
  // The last one of the first run has no address of its own either.
  ...ticket('TEND-23', {}, shownAt('https://jira-other.atl-paas.net/rest/api/3/issue/10001')),
  ...ticket('TEND-24', { summary: ['About', 'TEND-24'] }),
  ...said('TEND-25.json', [{ key: 'TEND-25' }]),
  ...ticket('TEND-26', { assignee: 7 }),
};

/**
 * Somebody worked on tickets, handed one over and gave two away. A third one is there no more, and a name that the
 * configuration has for what was handed over is spelled in another way.
 */
export const LATER: Files = {
  ...configured({ handedOffStatuses: ['In Review', ' waiting ', 'Übergeben'] }),
  ...mine(listed(['TEND-1', 'TEND-10', 'BEDS-6', 'TEND-6'])),
  ...changed({ issues: listed(['TEND-6', 'TEND-1']) }),
  ...ticket('TEND-1', { status: { name: 'IN REVIEW', statusCategory: { key: 'indeterminate' } } }),
  // Its address needs the site as well, which was not told, and nobody asks again.
  ...ticket('TEND-10', { status: 'Waiting ' }, shownAt('https://jira-other.atl-paas.net/rest/api/3/issue/10001')),
  ...ticket(
    'TEND-6',
    { status: { name: 'ÜBERGEBEN', statusCategory: { name: 'To do' } } },
    shownAt('https://jira-other.atl-paas.net/rest/api/3/issue/10001'),
  ),
  // It can be read by now.
  ...ticket('TEND-20', { status: 'Waiting for others' }),
};
/** So can this one, within the same moment. */
export const AGAIN = ticket('TEND-21');
export const NO_LONGER_THERE = [placeOf('BEDS-6.json'), placeOf('site')];

const FOUND_BY_DESKTOP = ['TEND-1', 'TEND-2', 'BEDS-1'];
const naming = (keys: readonly string[]): Files => file(session('digging', { writtenBranches: [...keys] }), 10);
/** The tickets of the runs that go wrong, all of which can be read. */
export const KNOWN: Files = {
  ...naming(FOUND_BY_DESKTOP),
  ...mine(listed(['TEND-1', 'TEND-3', 'TEND-4', 'BEDS-5'])),
  ...Object.assign({}, ...[...FOUND_BY_DESKTOP, 'TEND-3', 'TEND-4', 'BEDS-5'].map((key) => ticket(key))),
};
const refusal = (status: JsonValue): Members => ({ errorMessages: ['Refused'], status });
/** The search is refused, and what it found before still counts. From now on one of the tickets cannot be read. */
export const SEARCH_REFUSED: Files = {
  ...said('mine-refused.json', refusal(401)),
  ...changed(listed(['TEND-2', 'TEND-3'])),
  ...ticket('TEND-2', {}, { key: 'BEDS-2' }),
};
/** Jira tells of one that nobody asked about, and beside it finds more than it gives. */
export const FOREIGN: Files = { ...mine(envelope(['TEND-1', 'TEND-3'], 3)), ...changed(listed(['TEND-1', 'BEDS-9'])) };
export const CHANGES_REFUSED: Files = {
  ...mine(listed(['TEND-1', 'TEND-3', 'BEDS-5'])),
  ...said('changed-refused.json', { response: { code: 403 } }),
};
/** A key as nobody writes it, and one change fewer than there are. */
export const IN_PART: Files = { ...mine(listed(['TEND-1', 'tend-3'])), ...changed(envelope(['BEDS-1'], 2)) };
/** Nobody is signed in any more, and a search counts fewer than it gives. */
export const SIGNED_OUT: Files = {
  ...mine(envelope(['TEND-1', 'TEND-3'], 1)),
  ...changed(listed(['BEDS-1', 'TEND-1', 'TEND-2', 'TEND-3', 'BEDS-5'])),
  ...said('refused.json', refusal(401)),
};
/** One changed, and the engine is ended while it asks for it. */
export const ENDING: Files = { ...changed(listed(['TEND-1'])), ...said('ending', '') };
export const OFFLINE: Files = said('offline', '\n');
/** A search that says more than is read, by one byte. A second ticket cannot be read from now on. */
export const TOO_MUCH: Files = {
  ...padded(mine(listed(['TEND-7'])), READ + 1),
  ...ticket('BEDS-1', {}, { key: 'BEDS-2' }),
};
/** One of them was ours before, and is again. */
export const FEW = ['TEND-4', ...upTo(100, 48).map(tend)];
/** The first part of them has one that changed. */
export const CHANGED_IN_PART = told({
  asked: ['--jql', changesOf(['BEDS-1', 'TEND-2', 'TEND-1', ...FEW].slice(0, 40), 326)],
  stdout: JSON.stringify(listed(['TEND-1'])),
});
/** One fewer than a search can give, and changes of what nobody asked about, and of what can be no ticket. */
export const ALMOST_FULL: Files = { ...mine(listed(FEW)), ...changed(listed(['BEDS-1', 'TEND-0'])) };
/** As many as it can give, and one more. One of them is given twice, and counts for two all the same. */
export const FULL: Files = mine(listed([250, ...upTo(250, 49)].map(tend)));
export const MORE_THAN_FULL: Files = mine(listed([200, ...upTo(200, 50)].map(tend)));
export const NOTHING_OF_OURS: Files = { ...mine([]), ...changed([]) };

/** So many branches of a Session are kept, and so many tickets are followed. */
const BRANCHES_OF_ONE = 64;
const SESSIONS = 9;
export const MANY_KEYS = upTo(1000, BRANCHES_OF_ONE * SESSIONS).map(tend);
/** More tickets than are followed, and a server without a search. */
export const MANY: Files = {
  ...Object.assign(
    {},
    ...upTo(0, SESSIONS).map((index) => {
      const keys = MANY_KEYS.slice(index * BRANCHES_OF_ONE, (index + 1) * BRANCHES_OF_ONE);
      return file(session(`many-${index}`, { lastActivityAt: at(50 - index), writtenBranches: keys }), 50);
    }),
  ),
  ...said('mine-refused.json', { errorMessages: ['Refused'], httpStatus: '404' }),
  ...ticket('TEND-1003'),
};
/** The third question for changes is refused, after which there is no other one. The search is ended before it is done. */
export const REFUSED_AMONG_MANY: readonly ScriptedAnswer[] = [
  told({
    asked: ['--jql', changesOf(MANY_KEYS.slice(100, 140), 7)],
    code: 1,
    stdout: JSON.stringify(refusal(500)),
  }),
];
export const ENDED: Files = said('mine-ended', '[');

/** What a slow `acli` is asked about. */
export const SLOW: Files = {
  ...naming(upTo(1, 5).map(tend)),
  ...ticket('TEND-1', {}, shownAt('https://jira-prod.atl-paas.net/rest/api/3/issue/10001')),
  ...ticket('TEND-3'),
};
/** Later it answers, but for its searches. */
export const SLOW_SEARCHES: Files = {
  ...said('slow', ''),
  ...ticket('TEND-2'),
  ...ticket('TEND-4'),
  ...ticket('TEND-5'),
};
/** Then nobody is signed in any more while it is asked about the seventh one, as two others are on their way. */
export const REFUSED_MEANWHILE: Files = {
  ...naming(upTo(11, 12).map(tend)),
  ...said('refusing', ''),
  ...Object.assign({}, ...upTo(11, 12).map((number) => ticket(tend(number)))),
};
/**
 * It gives one ticket after a while, and not the site that its address needs. It says nothing of the next one, and shows
 * the third one too late. Later it leaves both searches without an answer.
 */
export const slowJira: ToolBehaviour = {
  answers: [
    told({ asked: ['workitem', 'search'], stays: true, stdoutOf: '/work/jira/slow' }),
    told({ asked: ['workitem', 'search'], stdout: '[]\n' }),
    told({ asked: ['auth', 'status'], stays: true, stdout: 'Site: ' }),
    told({ asked: ['view', 'TEND-2'], stdoutOf: '/work/jira/TEND-2.json' }),
    told({ asked: ['view', 'TEND-2'], stays: true, stdout: '{' }),
    // Far from the ten seconds on both sides, as a busy machine starts a program late and looks late at the clock.
    told({ afterMs: 3500, asked: ['view', 'TEND-1'], stdoutOf: '/work/jira/TEND-1.json' }),
    told({ asked: ['view', 'TEND-3'], stdoutOf: '/work/jira/TEND-3-later.json' }),
    told({ afterMs: 15_000, asked: ['view', 'TEND-3'], stdoutOf: '/work/jira/TEND-3.json' }),
    // It is refused once two others are on their way, and these are told once it is over. All three start at once, so
    // three seconds are enough for it to be there before they answer, and too few for them to be ended.
    told({
      asked: ['view', 'TEND-17'],
      code: 1,
      onceAsked: [
        ['view', 'TEND-18'],
        ['view', 'TEND-19'],
      ],
      stdout: JSON.stringify(refusal(403)),
    }),
    ...['TEND-18', 'TEND-19'].map((key) =>
      told({
        afterMs: 3000,
        asked: ['view', key],
        onceDone: ['view', 'TEND-17'],
        stdoutOf: `/work/jira/${key}.json`,
      }),
    ),
    told({ asked: ['workitem', 'view'], stdoutOf: '/work/jira/<argument after view>.json' }),
  ],
  kind: 'script',
};
