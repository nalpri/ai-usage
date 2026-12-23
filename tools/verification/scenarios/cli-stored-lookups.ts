import type { JsonValue } from '../digest';
import { NO_EFFECTS, recordOf, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { effectsOfActions } from './projections';
import { sharedCases } from './shared-cases';
import { atOnce, cli, stepsOf, textOf } from './step-results';
import { codexTool } from './synthetic';

const instant = (hour: number, minute = 0): string => new Date(Date.UTC(2026, 6, 15, hour, minute)).toISOString();

const JOB = '50000000-0000-4000-8000-000000000001';
const RESETS_AT = instant(13);
const USED = 20;
const MACHINE_FILE = '<home>/.config/ai-usage/machine.json';
/** The identity a machine gives itself is drawn once, and is then the same in every answer. */
const IDENTITY = '<id 1>';
/** The name of the host the scenarios run on. */
const HOST = 'fixture-host';

const STALE = /observed .* stale$/m;
const RANGE = /— (.*?) ═/;
const HEADINGS = /^\S.*\(\d+\)$/gm;

/** Questions that the store alone answers, and one that only a running engine can. */
const QUESTIONS = {
  'cancel a job': cli('delegation', 'cancel', JOB),
  history: cli('quota', '--history'),
  'history of a day': cli('quota', '--history', '24h'),
  job: cli('delegation', 'status', JOB),
  jobs: cli('delegation', 'list'),
  'jobs as data': cli('delegation', 'list', '--live', '--json'),
  machine: cli('machine'),
  quota: cli('quota', '--stored'),
  'quota as data': cli('quota', '--stored', '--json'),
  'work of a checkout': cli('work', 'context', '--checkout', '/work/repository', '--branch', 'main', '--json'),
  'work of a project': cli('work', 'context', '--project-label', 'repository', '--since-days', '7', '--json'),
  'work to read': cli('work', 'context', '--checkout', '/work/repository'),
};

const said = (result: JsonValue | undefined): JsonValue => ({
  stderr: textOf(result, 'stderr'),
  stdout: textOf(result),
});
const card = (label: string): JsonValue => ({ stderr: '', stdout: `Machine: ${label}\nID: ${IDENTITY}\n` });

/** The gauge and the figures of one window, wherever a line shows them, without the spaces that align them. */
const windowIn = (text: string): string =>
  (text.split('\n').find((line) => line.startsWith('  5h ')) ?? '').trim().replaceAll(/\s+/g, ' ');

const readingOf = (result: JsonValue | undefined): JsonValue => {
  const feed = valueAt(result ?? null, ['stdout']) ?? null;
  const provider = valueAt(feed, ['providers', 0]) ?? null;
  return {
    machine: valueAt(provider, ['machineId']) ?? null,
    observedAt: valueAt(provider, ['generatedAt']) ?? null,
    plan: valueAt(provider, ['plan']) ?? null,
    used: valueAt(provider, ['windows', 0, 'usedPercent']) ?? null,
  };
};

const workOf = (result: JsonValue | undefined): JsonValue => {
  const context = valueAt(result ?? null, ['stdout']) ?? null;
  const sizeOf = (...at: readonly string[]): JsonValue => {
    const items = valueAt(context, at);
    return Array.isArray(items) ? items.length : null;
  };
  return {
    pullRequests: sizeOf('linked', 'pullRequests'),
    scope: valueAt(context, ['scope']) ?? null,
    sessions: sizeOf('sessions'),
    sinceDays: valueAt(context, ['coverage', 'attention', 'window', 'sinceDays']) ?? null,
    threads: sizeOf('threads', 'items'),
    waiting: sizeOf('waiting'),
  };
};

const NO_WORK = { pullRequests: 0, sessions: 0, threads: 0, waiting: 0 };

const machineFile = (label: string, change: 'added' | 'modified'): Readonly<Record<string, JsonValue>> => ({
  change,
  content: { id: IDENTITY, label },
  kind: 'file',
  mode: '600',
  path: MACHINE_FILE,
});

/** What a machine says of itself, and what is known without reading any source again. */
export const cliStoredLookups: Scenario = {
  cases: [
    ...sharedCases('cli.stored-lookups', {
      endings: ['cancel a job', 'job'].map((step) => ({
        action: 'questions',
        ending: 'exited 1',
        process: `${step}: command`,
      })),
      files: [
        { action: 'machine', change: 'added', kind: 'directory', mode: '700', path: '<home>/.config' },
        { action: 'machine', change: 'added', kind: 'directory', mode: '700', path: '<home>/.config/ai-usage' },
        { action: 'machine', ...machineFile(HOST, 'added') },
        { action: 'rename', ...machineFile('Study desk', 'modified') },
        { action: 'beside-engine', ...machineFile('Garden desk', 'modified') },
      ],
    }),
    {
      // The name changes and the identity does not, whether the command or a running engine writes it.
      expected: [card(HOST), card('Study desk'), card('Study desk'), card('Garden desk'), card('Garden desk')],
      id: 'cli.stored-lookups/machine',
      project: (observation) => {
        const beside = stepsOf(observation, 'beside-engine');
        return [
          said(recordOf(observation, 'machine').result),
          said(recordOf(observation, 'rename').result),
          said(stepsOf(observation, 'questions').machine),
          said(beside.rename),
          said(beside.machine),
        ];
      },
    },
    {
      expected: {
        feed: { machine: IDENTITY, observedAt: instant(10, 2), plan: 'pro', used: USED },
        fromEngine: { machine: IDENTITY, observedAt: instant(10, 21), plan: 'pro', used: USED },
        read: `5h ████░░░░░░░░░░░░░░░░ ${USED}% resets 2026-07-15 13:00`,
        stored: `5h ████░░░░░░░░░░░░░░░░ ${USED}% resets 2026-07-15 13:00`,
        // A person who asked for no reading sees that the one shown has aged.
        storedIsStale: [false, true],
      },
      id: 'cli.stored-lookups/quota',
      project: (observation) => {
        const read = textOf(recordOf(observation, 'quota').result);
        const stored = textOf(stepsOf(observation, 'questions').quota);
        return {
          feed: readingOf(stepsOf(observation, 'questions')['quota as data']),
          fromEngine: readingOf(stepsOf(observation, 'beside-engine').quota),
          read: windowIn(read),
          stored: windowIn(stored),
          storedIsStale: [read, stored].map((text) => STALE.test(text)),
        };
      },
    },
    {
      expected: ['last 7d', 'last 24h'].map((range) => ({
        range,
        window: `5h ▂ ${USED}% → ${USED}% resets 2026-07-15 13:00`,
      })),
      id: 'cli.stored-lookups/quota-history',
      project: (observation) =>
        ['history', 'history of a day'].map((step) => {
          const text = textOf(stepsOf(observation, 'questions')[step]);
          return { range: RANGE.exec(text)?.[1] ?? null, window: windowIn(text) };
        }),
    },
    {
      expected: {
        'work of a checkout': {
          ...NO_WORK,
          scope: {
            branch: 'main',
            checkoutPath: '/work/repository',
            kind: 'checkout',
            match: 'same-or-inside',
          },
          sinceDays: 30,
        },
        'work of a project': {
          ...NO_WORK,
          scope: { kind: 'project-label', match: 'exact', projectLabel: 'repository' },
          sinceDays: 7,
        },
      },
      id: 'cli.stored-lookups/work-context',
      project: (observation) =>
        Object.fromEntries(
          ['work of a checkout', 'work of a project'].map((step) => [
            step,
            workOf(stepsOf(observation, 'questions')[step]),
          ]),
        ),
    },
    {
      // Each part of the work is named, and an empty one says that it is.
      expected: [
        'Waiting',
        'Work threads (candidates by branch evidence)',
        'Sessions',
        'Decided',
        'Pull requests',
        'Checkouts',
        'Jira issues',
      ].map((heading) => `${heading} (0)`),
      id: 'cli.stored-lookups/work-context-table',
      project: (observation) => textOf(stepsOf(observation, 'questions')['work to read']).match(HEADINGS) ?? [],
    },
    {
      expected: {
        'cancel a job': {
          stderr:
            'Error: No usage engine is running for this store. Delegation commands never start one: start the engine (bun run start) and retry.',
          stdout: '',
        },
        cancel: { stderr: '', stdout: `Cancel ${JOB}: not-found\n` },
        job: { stderr: 'Error: No delegation job has this id.', stdout: '' },
        jobs: { stderr: '', stdout: 'Delegation jobs (0)\n  none\n' },
        'jobs as data': { jobs: [], skipped: 0, truncated: false },
      },
      id: 'cli.stored-lookups/delegation',
      project: (observation) => {
        const { job, jobs, ...questions } = stepsOf(observation, 'questions');
        return {
          'cancel a job': said(questions['cancel a job']),
          cancel: said(stepsOf(observation, 'beside-engine').cancel),
          job: said(job),
          jobs: said(jobs),
          'jobs as data': valueAt(questions['jobs as data'] ?? null, ['stdout']) ?? null,
        };
      },
    },
    {
      expected: [NO_EFFECTS],
      id: 'cli.stored-lookups/questions-change-nothing',
      project: (observation) => effectsOfActions(observation, ['questions']),
    },
  ],
  fixture: { files: {}, id: 'cli.stored-lookups', tools: { codex: codexTool(USED, RESETS_AT) }, version: 1 },
  id: 'cli.stored-lookups',
  perform: async ({ play }) => {
    await play('machine', cli('machine'), instant(10));
    await play('rename', cli('machine', 'set-label', 'Study desk'), instant(10, 1));
    await play('quota', cli('quota'), instant(10, 2));
    await play('questions', atOnce(QUESTIONS), instant(10, 20));
    await play(
      'beside-engine',
      {
        besideEngine: true,
        kind: 'steps',
        steps: {
          cancel: cli('delegation', 'cancel', JOB),
          rename: cli('machine', 'set-label', 'Garden desk'),
          machine: cli('machine'),
          quota: cli('quota', '--json'),
        },
      },
      instant(10, 21),
    );
  },
  // Each fingerprint is computed from the identity, which is drawn at random here and nowhere else.
  undecided: Object.fromEntries(
    ['machine', 'rename', 'quota', 'beside-engine'].map((name) => [name, ['served_report_revisions']]),
  ),
};
