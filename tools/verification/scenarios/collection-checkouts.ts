import type { JsonValue } from '../digest';
import { type Action, type Conversation, type Observation, recordOf } from '../replay/action';
import type { Scenario } from '../replay/replay';
import {
  ALL_SOURCES,
  allowing,
  asking,
  collecting,
  reasonIn,
  reportBetween,
  sourceStateIn,
  warningsIn,
} from './collections';
import { pick, type Row, rowsOf } from './projections';
import { sharedCases } from './shared-cases';
import { MACHINE, machineFiles } from './synthetic';
import {
  AGAIN,
  BACK,
  CLAUDE_SESSIONS,
  EARLIER,
  FIRST,
  GONE,
  HEAD,
  LATER,
  LATER_SESSIONS,
  LONG_HEAD,
  LONGEST,
  MANY,
  MOST_NEW_FILES,
  NO_LONGER_THERE,
  RESPELLED,
  readingGit,
  SECOND_CHECKOUT,
} from './synthetic-checkouts';

const SOURCE = 'checkouts.status';
const DESKTOP = 'claude.desktop-sessions';
const POLICY = '<home>/.config/ai-usage/config.json';

/** Five minutes after the action before it. */
const pass = (number: number): string => new Date(Date.UTC(2026, 6, 15, 10, number * 5)).toISOString();
/** When the clock of the machine was set back: between two later looks, and then after the first and before the second. */
const BETWEEN = '2026-07-15T10:55:00.000Z';
const SET_BACK = '2026-07-15T10:17:00.123Z';

const caseId = (name: string): string => `collection.checkouts/${name}`;
const nameOf = (directory: JsonValue | undefined): string => String(directory).replace('/work/', '');

/** What an action found of each directory, by its name. */
const foundIn = (observation: Observation, action: string): Readonly<Record<string, Row>> => {
  const { at } = recordOf(observation, action).clock;
  const rows = rowsOf(observation, action, 'checkout_status_observations');
  const found = rows.filter(({ observed_at }) => observed_at === at);
  return Object.fromEntries(found.map((row) => [nameOf(row.checkout_path), row]));
};

/** Every look at a directory that is still kept, the oldest one first. */
const keptOf = (observation: Observation, action: string, name: string): Row[] =>
  rowsOf(observation, action, 'checkout_status_observations')
    .filter(({ checkout_path }) => nameOf(checkout_path) === name)
    .sort((left, right) => String(left.observed_at).localeCompare(String(right.observed_at)));

const WHAT_GIT_SAYS = [
  'ahead',
  'behind',
  'branch',
  'dirty',
  'head_sha',
  'last_commit_at',
  'modified_count',
  'staged_count',
  'untracked_count',
  'upstream',
];
const told = (more: Row = {}): Row => ({
  ahead: null,
  behind: null,
  branch: 'main',
  dirty: 0,
  head_sha: HEAD,
  last_commit_at: '2026-07-13T16:00:00.000Z',
  modified_count: 0,
  staged_count: 0,
  untracked_count: 0,
  upstream: null,
  ...more,
});
const NOTHING_TOLD = Object.fromEntries(WHAT_GIT_SAYS.map((column) => [column, null]));

const directoryOf = ({ arguments: given }: Conversation): string => given[given.indexOf('-C') + 1] ?? '';
const questionOf = ({ arguments: given }: Conversation): string => given[given.indexOf('-C') + 2] ?? '';
/** The directories in which Git was asked for something, once for each time. */
const askedFor = (observation: Observation, action: string, question: string): string[] =>
  recordOf(observation, action)
    .calls.filter((call) => questionOf(call) === question)
    .map((call) => nameOf(directoryOf(call)))
    .sort();
const eachOnce = (values: readonly JsonValue[]): JsonValue =>
  [...new Set(values.map((value) => JSON.stringify(value)))].sort().map((text) => JSON.parse(text) as JsonValue);

const state = (sessions: number | string, more: Row = {}): Row => ({
  availability: 'detected',
  outcome: 'success',
  reason: 'none',
  sessions,
  ...more,
});
const ran = (action: string, observed: number, failed: number, message: string | null): Row => ({
  disabled: 0,
  failed,
  machine_id: MACHINE.id,
  message,
  observed,
  outcome_code: null,
  ran_at: action,
  source_id: SOURCE,
});

/** Looks after which it is seen when the counts had changed. */
const SOME_LOOKS = ['first', 'later', 'fourth', 'many', 'between', 'set back'];
/** Nothing up to one of them, and this date from then on. */
const since = (action: string, date: string | null): Row => {
  const start = SOME_LOOKS.indexOf(action);
  return Object.fromEntries(SOME_LOOKS.map((name, index) => [name, start !== -1 && index >= start ? date : null]));
};

/** The directories that Desktop worked in, by their numbers. */
const many = (first: number, last: number): string[] =>
  Array.from({ length: last - first + 1 }, (_, index) => `many-${first + index}`);

/** The checkouts that are there in every look. */
const EVERY_TIME = [
  'away',
  'beds',
  'changed',
  'detached',
  'fields',
  SECOND_CHECKOUT,
  'gardens',
  'gardens/packages/web',
];

export const collectionCheckouts: Scenario = {
  cases: [
    ...sharedCases('collection.checkouts', {
      endings: [{ action: 'disabled', ending: 'exited 1', process: 'command' }],
      files: [
        {
          action: 'disable',
          change: 'added',
          content: { sourcePolicies: { [SOURCE]: { enabled: false } } },
          kind: 'file',
          mode: '600',
          path: POLICY,
        },
        { action: 'enable', change: 'modified', content: {}, kind: 'file', mode: '600', path: POLICY },
      ],
    }),
    {
      // A file with a conflict counts as changed, and one that is staged and changed again counts twice.
      expected: {
        changed: told({
          ahead: 2,
          behind: 1,
          dirty: 1,
          modified_count: 4,
          staged_count: 5,
          untracked_count: 1,
          upstream: 'origin/main',
        }),
        clean: told(),
        [RESPELLED]: told(),
        detached: told({ branch: null, head_sha: LONG_HEAD, last_commit_at: '2026-01-01T02:00:00.000Z' }),
        most: told({ dirty: 1, last_commit_at: null, untracked_count: MOST_NEW_FILES }),
        unborn: told({ branch: LONGEST, dirty: 1, head_sha: null, last_commit_at: null, untracked_count: 1 }),
        undated: told({ last_commit_at: null, upstream: 'origin/main' }),
      },
      id: caseId('what-git-says'),
      project: (observation) => {
        const found = foundIn(observation, 'first');
        const names = ['changed', 'clean', RESPELLED, 'detached', 'most', 'unborn', 'undated'];
        return Object.fromEntries(names.map((name) => [name, pick(found[name] ?? {}, WHAT_GIT_SAYS)]));
      },
    },
    {
      // Nothing is said of what could not be told, not even what Git said of it before it was cut. A look that found a
      // branch with too long a name is not stored at all.
      expected: {
        '/': 'not-a-repository',
        apart: 'invalid',
        endless: 'invalid',
        failed: 'invalid',
        file: 'missing',
        followed: 'not stored',
        [GONE]: 'missing',
        hangs: 'timeout',
        killed: 'invalid',
        latin: 'invalid',
        long: 'not stored',
        missing: 'missing',
        headless: 'invalid',
        nameless: 'invalid',
        odd: 'invalid',
        plain: 'not-a-repository',
        refused: 'invalid',
        short: 'invalid',
        shortened: 'invalid',
        unsigned: 'invalid',
      },
      id: caseId('what-cannot-be-told'),
      project: (observation) => {
        const found = foundIn(observation, 'first');
        const untold = Object.entries(found)
          .filter(([, { outcome }]) => outcome !== 'observed')
          .map(([name, row]): [string, JsonValue] => {
            const said = pick(row, WHAT_GIT_SAYS);
            const outcome = row.outcome ?? null;
            return [name, Bun.deepEquals(said, NOTHING_TOLD) ? outcome : { ...said, outcome }];
          });
        const notStored = askedFor(observation, 'first', 'status').filter((name) => found[name] === undefined);
        return Object.fromEntries([...untold, ...notStored.map((name): [string, JsonValue] => [name, 'not stored'])]);
      },
    },
    {
      // What Desktop knows of the last two weeks, and what is in the report. A directory that is not there needs no Git.
      expected: {
        first: [
          ...EVERY_TIME,
          ...['/', RESPELLED, 'clean', 'undated'],
          ...[
            'apart',
            'endless',
            'failed',
            'followed',
            'hangs',
            'headless',
            'killed',
            'latin',
            'long',
            'most',
            'nameless',
            'odd',
            'plain',
            'refused',
            'short',
            'shortened',
            'unborn',
            'unsigned',
          ],
        ].sort(),
        later: [...EVERY_TIME, 'clean', 'missing', 'undated'].sort(),
        nothing: [],
      },
      id: caseId('which-checkouts-git-is-asked-about'),
      project: (observation) =>
        Object.fromEntries(
          ['nothing', 'first', 'later'].map((action) => [action, askedFor(observation, action, 'status')]),
        ),
    },
    {
      // Nothing it is asked changes a checkout, goes to a server, or waits for a person. Without a commit there is no date.
      expected: {
        dated: [...EVERY_TIME, RESPELLED, 'clean', 'followed', 'long', 'most', 'undated'].sort(),
        directories: ['/work'],
        questions: ['log -1 --format=%cI', 'status --porcelain=v2 --branch --untracked-files=normal'],
        settings: ['--no-optional-locks -c core.fsmonitor=false -c maintenance.auto=false -c gc.auto=0'],
        variables: [
          {
            GIT_CONFIG_GLOBAL: null,
            GIT_CONFIG_NOSYSTEM: null,
            GIT_NO_LAZY_FETCH: '1',
            GIT_OPTIONAL_LOCKS: '0',
            GIT_TERMINAL_PROMPT: '0',
            HOME: '<home>',
            LANG: 'C.UTF-8',
            LC_ALL: 'C',
            TMPDIR: null,
            XDG_CONFIG_HOME: '<home>/.config',
            XDG_DATA_HOME: '<home>/.local/share',
          },
        ],
      },
      id: caseId('how-git-is-asked'),
      project: (observation) => {
        const { calls } = recordOf(observation, 'first');
        const started = calls.flatMap(({ requests }) => requests.filter(({ method }) => method === 'started'));
        const surroundings = started.map(({ parameters }) => parameters as Row);
        return {
          dated: askedFor(observation, 'first', 'log'),
          directories: eachOnce(surroundings.map(({ directory }) => directory ?? null)),
          questions: eachOnce(calls.map(({ arguments: given }) => given.slice(given.indexOf('-C') + 2).join(' '))),
          settings: eachOnce(calls.map(({ arguments: given }) => given.slice(0, given.indexOf('-C')).join(' '))),
          variables: eachOnce(surroundings.map(({ directory: _, TZ: __, ...variables }) => variables)),
        };
      },
    },
    {
      // Neither another commit nor a count that is unknown, now or before, is a change of the counts. The date outlives the
      // look that found it. One with an earlier clock leaves it when it comes before the change and before all that are
      // kept. It takes the date over when it already counts what the next one counts, and makes the next one the change
      // when it counts otherwise. The one that was away in between is compared with what it was before, and changed twice.
      expected: {
        away: {
          first: null,
          later: null,
          fourth: pass(8),
          many: pass(13),
          between: BETWEEN,
          'set back': BETWEEN,
        },
        changed: since('later', pass(4)),
        clean: since('set back', pass(4)),
        gardens: since('later', pass(4)),
        'gardens/packages/web': { ...since('fourth', pass(8)), later: pass(4) },
        undated: since('never', null),
      },
      id: caseId('when-counts-changed'),
      project: (observation) =>
        Object.fromEntries(
          ['away', 'changed', 'clean', 'gardens', 'gardens/packages/web', 'undated'].map((name) => [
            name,
            Object.fromEntries(
              SOME_LOOKS.map((action) => [action, keptOf(observation, action, name).at(-1)?.counts_changed_at ?? null]),
            ),
          ]),
        ),
    },
    {
      // Both told the counts. The first one is kept, although the second one found a new file: nothing in the store is
      // another one.
      expected: { asked: ['between', 'between again'], stored: ['between'] },
      id: caseId('two-looks-at-one-moment'),
      project: (observation) => {
        const looks = ['between', 'between again'];
        return {
          asked: looks.filter((action) => askedFor(observation, action, 'status').includes('away')),
          stored: looks.filter((action) => recordOf(observation, action).written !== undefined),
        };
      },
    },
    {
      // One of them is enough to be a change, whichever it is, and a file is enough to be dirty.
      expected: {
        beds: told({ counts_changed_at: pass(4), dirty: 1, staged_count: 1 }),
        fields: told({ counts_changed_at: pass(4), dirty: 1, modified_count: 1 }),
        [SECOND_CHECKOUT]: told({ counts_changed_at: pass(4), dirty: 1, untracked_count: 1 }),
        gardens: told({ ahead: 3, behind: 1, counts_changed_at: pass(4), upstream: 'origin/main' }),
        'gardens/packages/web': told({ ahead: 2, behind: 2, counts_changed_at: pass(4), upstream: 'origin/main' }),
        missing: told({ counts_changed_at: null, dirty: 1, modified_count: 1 }),
      },
      id: caseId('each-count-on-its-own'),
      project: (observation) => {
        const found = foundIn(observation, 'later');
        const names = ['beds', 'fields', SECOND_CHECKOUT, 'gardens', 'gardens/packages/web', 'missing'];
        return Object.fromEntries(
          names.map((name) => [name, pick(found[name] ?? {}, [...WHAT_GIT_SAYS, 'counts_changed_at'])]),
        );
      },
    },
    {
      // Five, and the last one that told something.
      expected: {
        changed: [7, 8, 9, 10, 13].map((look) => [pass(look), 'observed']),
        detached: [[pass(3), 'observed'], ...[7, 8, 9, 10, 13].map((look) => [pass(look), 'not-a-repository'])],
      },
      id: caseId('how-many-looks-are-kept'),
      project: (observation) =>
        Object.fromEntries(
          ['changed', 'detached'].map((name) => [
            name,
            keptOf(observation, 'many', name).map(({ observed_at, outcome }) => [observed_at ?? null, outcome ?? null]),
          ]),
        ),
    },
    {
      // A branch whose name is too long to be stored counts as observed all the same. The date of a run has whole seconds,
      // although those of its looks have more.
      expected: {
        first: ran(pass(3), 15, 13, '3 known paths no longer exist. 2 known paths are not repositories.'),
        later: ran(pass(4), 9, 0, '1 known path no longer exists. 2 known paths are not repositories.'),
        many: ran(pass(13), 8, 0, '91 known paths no longer exist. 1 known path is not a repository.'),
        between: ran(
          BETWEEN,
          8,
          0,
          'Observed the first 100 of 103 candidate checkouts. 91 known paths no longer exist. 1 known path is not a repository.',
        ),
        nothing: ran(pass(0), 0, 0, null),
        'set back': ran(
          '2026-07-15T10:17:00.000Z',
          11,
          0,
          'Observed the first 100 of 106 candidate checkouts. 88 known paths no longer exist. 1 known path is not a repository.',
        ),
      },
      id: caseId('what-a-run-says'),
      project: (observation) =>
        Object.fromEntries(
          ['nothing', 'first', 'later', 'many', 'between', 'set back'].map((action) => [
            action,
            rowsOf(observation, action, 'work_fact_run_state').find(({ source_id }) => source_id === SOURCE) ?? null,
          ]),
        ),
    },
    {
      expected: {
        disabled: state('<absent>', { outcome: 'not-run', reason: 'policy-disabled' }),
        between: state(100, { outcome: 'warning', warnings: ['checkouts-truncated: 100'] }),
        first: state(33),
        many: state(100),
        nothing: state(0),
      },
      id: caseId('source-states'),
      project: (observation) =>
        Object.fromEntries(
          ['nothing', 'first', 'disabled', 'many', 'between'].map((action) => {
            const warnings = warningsIn(observation, action, SOURCE, ALL_SOURCES);
            const found = sourceStateIn(observation, action, SOURCE, ALL_SOURCES);
            return [action, warnings.length === 0 ? found : { ...found, warnings }];
          }),
        ),
    },
    {
      // First those that are there, then the ones that Desktop worked in last, then the ones of the report: the one with
      // the most Sessions first. With the earliest clock three more are there, and one of Desktop is left out.
      expected: {
        between: {
          missing: ['file', 'file/below', ...many(100, 186), 'yard/äpfel', 'zucchini'],
          there: [...EVERY_TIME, 'last'].sort(),
        },
        many: {
          missing: ['Beans', 'file', 'file/below', GONE, ...many(103, 186), 'yard/äpfel', 'yellow/äpfel', 'zucchini'],
          there: [...EVERY_TIME, 'last'].sort(),
        },
        'set back': {
          missing: ['file', 'file/below', ...many(101, 186)],
          there: [...EVERY_TIME, 'clean', 'last', 'missing', 'undated'].sort(),
        },
      },
      id: caseId('too-many-directories'),
      project: (observation) =>
        Object.fromEntries(
          ['many', 'between', 'set back'].map((action) => {
            const found = Object.entries(foundIn(observation, action));
            const missing = found.filter(([, { outcome }]) => outcome === 'missing').map(([name]) => name);
            return [action, { missing: missing.sort(), there: askedFor(observation, action, 'status') }];
          }),
        ),
    },
    {
      // Work reads these facts by themselves, so no report is made for them.
      expected: { revision: 'the same', store: 'the same' },
      id: caseId('no-look-makes-another-report'),
      project: (observation) => reportBetween(observation, 'registry', 'sixth'),
    },
  ],
  collects: [`collection.source/${SOURCE}`],
  fixture: {
    files: { ...machineFiles, ...CLAUDE_SESSIONS },
    id: 'collection.checkouts',
    tools: { git: readingGit },
    version: 1,
  },
  id: 'collection.checkouts',
  perform: async ({ play, remove, write }) => {
    let done = 0;
    const next = async (name: string, action: (sequence: number) => Action, time?: string): Promise<void> => {
      const planned = pass(done);
      done += 1;
      await play(name, action(done), time ?? planned);
    };
    const run = (name: string, sourceId = SOURCE, time?: string) =>
      next(name, (sequence) => asking(sequence, { command: 'run-source', sourceId }), time);
    await run('nothing');
    await next('histories', (sequence) => collecting(sequence, 'claude'));
    await write(FIRST);
    await run('registry', DESKTOP);
    await run('first');
    await write(LATER);
    await remove(NO_LONGER_THERE);
    await run('later');
    await next('disable', (sequence) => allowing(sequence, SOURCE, false));
    await run('disabled');
    await next('enable', (sequence) => allowing(sequence, SOURCE, true));
    await write(BACK);
    await run('fourth');
    await run('fifth');
    await run('sixth');
    await write(LATER_SESSIONS);
    await next('histories again', (sequence) => collecting(sequence, 'claude'));
    await write(MANY);
    await run('registry again', DESKTOP);
    await run('many');
    await run('between', SOURCE, BETWEEN);
    await write(AGAIN);
    await run('between again', SOURCE, BETWEEN);
    await write(EARLIER);
    await run('set back', SOURCE, SET_BACK);
  },
};

/** A machine on which Git is not installed. */
export const collectionCheckoutsWithoutGit: Scenario = {
  cases: [
    ...sharedCases('collection.checkouts-without-git', {
      endings: [{ action: 'asked', ending: 'exited 1', process: 'command' }],
    }),
    {
      expected: {
        availability: 'not-detected',
        message: 'git was not found on PATH, so checkouts cannot be observed.',
        outcome: 'not-run',
        rows: 0,
        runs: 0,
      },
      id: 'collection.checkouts-without-git/nothing-is-looked-at',
      project: (observation) => {
        const { availability, outcome } = sourceStateIn(observation, 'asked', SOURCE, ALL_SOURCES);
        return {
          availability: availability ?? null,
          message: reasonIn(observation, 'asked', SOURCE),
          outcome: outcome ?? null,
          rows: rowsOf(observation, 'asked', 'checkout_status_observations').length,
          runs: rowsOf(observation, 'asked', 'work_fact_run_state').length,
        };
      },
    },
  ],
  collects: [`collection.source/${SOURCE}`],
  fixture: { files: machineFiles, id: 'collection.checkouts-without-git', tools: {}, version: 1 },
  id: 'collection.checkouts-without-git',
  perform: async ({ play }) => {
    await play('asked', asking(1, { command: 'run-source', sourceId: SOURCE }), pass(0));
  },
};
