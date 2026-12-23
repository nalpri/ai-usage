import { byCodeUnit, type JsonValue } from '../digest';
import { NO_EFFECTS, type Observation, recordOf, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { effectsOfActions } from './projections';
import { sharedCases } from './shared-cases';
import { stepsOf } from './step-results';

const AT = '2026-07-15T10:00:00.000Z';
const JOB = '50000000-0000-4000-8000-000000000001';
const REQUEST = ['--request', 'request.json'];
const START = [...REQUEST, '--qualification', JOB, '--key', 'synthetic-key'];
const START_ALL = 'delegation start expects --request <file|->, --qualification <id> and --key <idempotency-key>';
const START_ONE = 'delegation start expects exactly one of --route <id> or --abstain <reason>';
const WORK_SCOPE = 'work context expects exactly one of --checkout or --project-label';
const WORK_BRANCH = 'work context expects one --branch per --checkout, in the same order, or none';
const REASONS = 'keep-with-caller, no-suitable-route, insufficient-confidence, task-unsuitable';

/** What a person can write wrongly, and all that is said of it. One line for each rule that refuses one. */
const REFUSED: Readonly<Record<string, string>> = {
  // Commands of earlier versions are read as what they would be today: options of the report.
  'analyses prepare --project synthetic': 'Unknown option: analyses',
  'memory search checklist --json': 'Unknown option: memory',
  'replication status': 'Unknown option: replication',
  'report --verbose': 'Unknown option: --verbose',
  'report --since': '--since expects a value',
  'report --since --json': '--since expects a value',
  '--since yesterday': '--since expects e.g. 24h, 30d, 12w',
  'report --harness gemini': '--harness expects one of: claude|codex|opencode|cursor',
  'report --limit 0': '--limit expects a positive integer',
  'report --limit 1.5': '--limit expects a positive integer',
  'report --min-tokens 1e3': '--min-tokens expects a positive integer',
  'report --sort name': '--sort expects one of: date, tokens, cost',
  'report --json --csv': '--json, --csv, and --payload-json are mutually exclusive',
  'quota --live': 'Unknown option for quota: --live',
  'quota --history 1y': 'Unknown quota history range: 1y (expected 24h, 7d, or 30d)',
  'quota --history --json': 'quota --history cannot be combined with --json; the JSON feed is quota [--stored] --json',
  'quota --history --stored':
    'quota --history cannot be combined with --stored; --history already reads stored data only',
  snapshot: 'snapshot expects --out <file>',
  'snapshot --out file.json --csv': 'Unknown option for snapshot: --csv',
  merge: 'merge expects files or --local',
  'merge --stored file.json': 'Unknown option for merge: --stored',
  'machine rename': 'Unknown machine subcommand: rename',
  'machine set-label': 'machine set-label expects a value',
  'machine set-label one two': 'Unknown option for machine set-label: two',
  projects: 'Unknown projects subcommand:',
  'projects list': 'projects list expects --paths',
  'projects list --paths': 'projects list expects files or --local',
  'projects list --names': 'Unknown option for projects list: --names',
  'cursor export': 'Unknown cursor subcommand: export',
  'cursor import': 'cursor import expects a value',
  'cursor import one.csv two.csv': 'Unknown option for cursor import: two.csv',
  work: 'Unknown work subcommand:',
  'work context': WORK_SCOPE,
  'work context --checkout . --project-label synthetic': WORK_SCOPE,
  'work context --checkout . --branch one --branch two': WORK_BRANCH,
  'work context --project-label synthetic --branch one': WORK_BRANCH,
  'work context --checkout . --since-days 0': '--since-days must be an integer from 1 to 3650',
  'work context --checkout . --live': 'Unknown option for work context: --live',
  delegation: 'Unknown delegation subcommand:',
  'delegation evaluate': 'Unknown delegation subcommand: evaluate',
  'delegation qualify': 'delegation qualify expects --request <file|->',
  'delegation qualify --live': 'Unknown option for delegation qualify: --live',
  'delegation start': START_ALL,
  'delegation start --qualification one': '--qualification expects the lowercase UUID of a qualification',
  'delegation start --key short':
    '--key expects 8 to 128 characters of letters, digits, dots, underscores, colons or dashes',
  [`delegation start ${START.join(' ')}`]: START_ONE,
  [`delegation start ${START.join(' ')} --route one --abstain task-unsuitable`]: START_ONE,
  [`delegation start ${START.join(' ')} --abstain task-unsuitable --confidence 0.5`]:
    '--selector-version and --confidence describe a route choice; they cannot accompany --abstain',
  'delegation start --confidence 2': '--confidence expects a number from 0 to 1',
  'delegation start --abstain tired': `--abstain expects one of: ${REASONS}`,
  'delegation start --live': 'Unknown option for delegation start: --live',
  'delegation status': 'delegation status expects a job id',
  'delegation status one': 'delegation status expects the lowercase UUID of a job',
  [`delegation status ${JOB} --live`]: 'Unknown option for delegation status: --live',
  'delegation cancel --json': 'delegation cancel expects a job id',
  'delegation list --limit 51': '--limit expects an integer from 1 to 50',
  'delegation list --all': 'Unknown option for delegation list: --all',
};

/** Asked for beside what would be refused without it. */
const HELP_LINES = ['--help', 'delegation start -h', 'analyses --help'];

/** Every command there is, as the help of the reference names it. */
const COMMANDS = [
  'report',
  'snapshot',
  'merge',
  'machine',
  'work context',
  'delegation',
  'projects list',
  'cursor import',
  'quota',
];

const line = (text: string) => ({ arguments: text === '' ? [] : text.split(' '), kind: 'cli' }) as const;
const lines = (texts: readonly string[]) =>
  ({ atOnce: true, kind: 'steps', steps: Object.fromEntries(texts.map((text) => [text, line(text)])) }) as const;

const helpOf = (observation: Observation, step: string): string => {
  const said = valueAt(stepsOf(observation, 'help'), [step, 'stdout']);
  return typeof said === 'string' ? said : '';
};

/** The commands a help text lists: two spaces, the name, and what it does. */
const listedIn = (help: string): JsonValue =>
  (help.split('Subcommands:\n')[1]?.split('\n\n')[0] ?? '')
    .split('\n')
    .map((entry) => COMMANDS.find((name) => entry.startsWith(`  ${name} `)) ?? entry);

/** A line that cannot be carried out says why, in one sentence, and does nothing: no store is made, no engine started. */
export const cliRefusedLines: Scenario = {
  cases: [
    ...sharedCases('cli.refused-lines', {
      endings: Object.keys(REFUSED)
        .sort(byCodeUnit)
        .map((text) => ({ action: 'refused', ending: 'exited 1', process: `${text}: command` })),
    }),
    {
      expected: Object.fromEntries(
        Object.entries(REFUSED).map(([text, reason]) => [text, { stderr: `Error: ${reason}`, stdout: '' }]),
      ),
      id: 'cli.refused-lines/reasons',
      project: (observation) =>
        Object.fromEntries(
          Object.entries(stepsOf(observation, 'refused')).map(([text, said]) => [
            text,
            { stderr: valueAt(said, ['stderr']) ?? null, stdout: valueAt(said, ['stdout']) ?? null },
          ]),
        ),
    },
    {
      expected: HELP_LINES.map(() => COMMANDS),
      id: 'cli.refused-lines/help',
      project: (observation) => HELP_LINES.map((text) => listedIn(helpOf(observation, text))),
    },
    {
      expected: { effects: [NO_EFFECTS, NO_EFFECTS], stores: [false, false] },
      id: 'cli.refused-lines/effects',
      project: (observation) => ({
        effects: effectsOfActions(observation, ['refused', 'help']),
        stores: ['refused', 'help'].map((name) => recordOf(observation, name).store.exists),
      }),
    },
  ],
  fixture: { files: {}, id: 'cli.refused-lines', tools: {}, version: 1 },
  id: 'cli.refused-lines',
  perform: async ({ play }) => {
    await play('refused', lines(Object.keys(REFUSED)), AT);
    await play('help', lines(HELP_LINES), AT);
  },
};
