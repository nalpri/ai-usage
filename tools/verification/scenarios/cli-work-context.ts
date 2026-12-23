import type { JsonValue } from '../digest';
import { NO_EFFECTS, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { effectsOfActions } from './projections';
import { sharedCases } from './shared-cases';
import { atOnce, cli, stepsOf, textOf } from './step-results';
import { machineFiles } from './synthetic';
import { ALL_WORK, CHECKOUT_SCOPE, collectsWork, collectWork, WORK, workHistoryFiles, workIn } from './work-history';

const instant = (minute: number): string => new Date(Date.UTC(2026, 6, 15, 10, minute)).toISOString();

const context = (...words: readonly string[]) => cli('work', 'context', ...words);
const NOTHING = { read: 0, sessions: [], tasks: [], waiting: [] };

/** Each way to say which work is meant, and what is then found of it. */
const QUESTIONS: Readonly<
  Record<string, { readonly answer: { readonly [key: string]: JsonValue }; readonly words: readonly string[] }>
> = {
  'a branch': {
    answer: { ...ALL_WORK, scope: CHECKOUT_SCOPE },
    words: ['--checkout', WORK.checkout, '--branch', WORK.branch],
  },
  'a directory above': {
    answer: { ...ALL_WORK, scope: { checkoutPath: '/work', kind: 'checkout', match: 'same-or-inside' } },
    words: ['--checkout', '/work'],
  },
  'a project': {
    answer: {
      ...ALL_WORK,
      scope: { kind: 'project-label', match: 'exact', projectLabel: 'repository' },
      sinceDays: 7,
      // A name of a project says nothing of a branch.
      tasks: [],
    },
    words: ['--project-label', 'repository', '--since-days', '7'],
  },
  'another branch': {
    answer: { ...ALL_WORK, scope: { ...CHECKOUT_SCOPE, branch: 'main' }, tasks: [] },
    words: ['--checkout', WORK.checkout, '--branch', 'main'],
  },
  'a shorter name': {
    // What was recorded begins with it, and is not inside it.
    answer: {
      ...NOTHING,
      scope: { checkoutPath: '/work/repo', kind: 'checkout', match: 'same-or-inside' },
      sinceDays: 30,
    },
    words: ['--checkout', '/work/repo'],
  },
  'another checkout': {
    answer: {
      ...NOTHING,
      scope: { checkoutPath: `${WORK.checkout}-two`, kind: 'checkout', match: 'same-or-inside' },
      sinceDays: 30,
    },
    words: ['--checkout', `${WORK.checkout}-two`],
  },
};

const HEADINGS = /^\S.*\(\d+\)$/gm;

/** What is known of the work in a checkout: who worked there, on which task, and who waits for an answer. */
export const cliWorkContext: Scenario = {
  cases: [
    ...sharedCases('cli.work-context'),
    {
      expected: Object.fromEntries(Object.entries(QUESTIONS).map(([name, { answer }]) => [name, answer])),
      id: 'cli.work-context/found',
      project: (observation) => {
        const steps = stepsOf(observation, 'questions');
        return Object.fromEntries(
          Object.keys(QUESTIONS).map((name) => [name, workIn(valueAt(steps[name] ?? null, ['stdout']) ?? null)]),
        );
      },
    },
    {
      expected: {
        // Each part of the work is named, and an empty one says that it is.
        headings: [
          'Waiting (1)',
          'Work threads (candidates by branch evidence) (1)',
          'Sessions (2)',
          'Decided (0)',
          'Pull requests (0)',
          'Checkouts (0)',
          'Jira issues (0)',
        ],
        said: [WORK.question, WORK.branch, WORK.session, WORK.otherSession],
      },
      id: 'cli.work-context/table',
      project: (observation) => {
        const table = textOf(stepsOf(observation, 'questions')['to read']);
        return {
          headings: table.match(HEADINGS) ?? [],
          said: [WORK.question, WORK.branch, WORK.session, WORK.otherSession].filter((text) => table.includes(text)),
        };
      },
    },
    {
      expected: [NO_EFFECTS],
      id: 'cli.work-context/questions-change-nothing',
      project: (observation) => effectsOfActions(observation, ['questions']),
    },
  ],
  collects: collectsWork,
  fixture: { files: { ...machineFiles, ...workHistoryFiles }, id: 'cli.work-context', tools: {}, version: 1 },
  id: 'cli.work-context',
  perform: async ({ play }) => {
    await play('collected', collectWork, instant(0));
    const asked = Object.entries(QUESTIONS).map(([name, { words }]) => [name, context(...words, '--json')]);
    await play(
      'questions',
      atOnce({ ...Object.fromEntries(asked), 'to read': context('--checkout', WORK.checkout) }),
      instant(20),
    );
  },
};
