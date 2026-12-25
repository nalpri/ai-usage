import type { JsonValue } from '../digest';
import { NO_EFFECTS, type Observation, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { effectsOfActions } from './projections';
import { sharedCases } from './shared-cases';
import { atOnce, cli, stepsOf, textOf } from './step-results';
import { claudeTranscript, machineFiles } from './synthetic';

const instant = (minute: number): string => new Date(Date.UTC(2026, 6, 15, 10, minute)).toISOString();

const SESSION = {
  at: '2026-07-15T09:00:00.000Z',
  id: '30000000-0000-4000-8000-000000000001',
  inputTokens: 1000,
  outputTokens: 200,
};
const NAMED = { projectAliases: [{ match: ['repository'], name: 'A name that stays' }] };
/** What nobody may be told: an error shows where the file is wrong, not what is in it. */
const PRIVATE = 'synthetic-private-value';

/** A configuration that cannot be used, by what is wrong with it, in the home directory or in the installation. */
const INVALID: Readonly<Record<string, { readonly home?: string; readonly installation?: JsonValue }>> = {
  'home-value': { home: JSON.stringify({ projectGroups: PRIVATE }) },
  'not-json': { home: `{ "github": ${PRIVATE}` },
  'only-for-the-home': {
    installation: { ...NAMED, cursor: { user: PRIVATE }, sourcePolicies: { 'codex.sessions': { enabled: false } } },
  },
  value: { installation: { ...NAMED, cursor: { clusterGapMs: -1, user: PRIVATE } } },
};
const NAMES = Object.keys(INVALID);
const UNUSABLE =
  'Error: Usage engine foreground process failed (startupFailureKind=startup-failure startupPhase=config-validation).';

const projectsIn = (result: JsonValue | undefined): JsonValue => {
  const rows = valueAt(result ?? null, ['stdout']);
  return Array.isArray(rows) ? rows.map((row) => valueAt(row, ['project']) ?? null) : null;
};
const byName = (project: (steps: Readonly<Record<string, JsonValue>>) => JsonValue, observation: Observation) =>
  Object.fromEntries(NAMES.map((name) => [name, project(stepsOf(observation, name))]));

/** A configuration that cannot be used stops what would write with it, and leaves what was stored to its readers. */
export const configInvalidValues: Scenario = {
  cases: [
    ...sharedCases('config.invalid-values', {
      endings: NAMES.map((action) => ({ action, ending: 'exited 1', process: 'collect: command' })),
    }),
    {
      expected: Object.fromEntries(NAMES.map((name) => [name, { stderr: UNUSABLE, stdout: '' }])),
      id: 'config.invalid-values/refused',
      project: (observation) =>
        byName(({ collect }) => ({ stderr: textOf(collect, 'stderr'), stdout: textOf(collect) }), observation),
    },
    {
      expected: Object.fromEntries(NAMES.map((name) => [name, ['A name that stays']])),
      id: 'config.invalid-values/stored-report-stays',
      project: (observation) => byName(({ stored }) => projectsIn(stored), observation),
    },
    {
      expected: NAMES.map(() => NO_EFFECTS),
      id: 'config.invalid-values/effects',
      project: (observation) => effectsOfActions(observation, NAMES),
    },
    {
      // Neither to whoever runs it, nor in telemetry, a log or any other file.
      expected: [],
      id: 'config.invalid-values/nothing-is-repeated',
      project: ({ actions }) =>
        actions.flatMap(({ betrays = [], name }) => betrays.map((where) => ({ action: name, where }))),
    },
    {
      // Nothing was changed on its way to being repaired.
      expected: ['A name that stays'],
      id: 'config.invalid-values/repaired',
      project: (observation) => projectsIn(stepsOf(observation, 'repaired').collect),
    },
  ],
  confidential: [PRIVATE],
  configuration: NAMED,
  fixture: {
    files: { ...machineFiles, ...claudeTranscript(SESSION) },
    id: 'config.invalid-values',
    tools: {},
    version: 1,
  },
  id: 'config.invalid-values',
  perform: async ({ configure, play, write }) => {
    const homeFile = (content: string) => write({ '.config/ai-usage/config.json': { content } });
    await play('collect', cli('--json'), instant(0));
    for (const [index, [name, { home, installation }]] of Object.entries(INVALID).entries()) {
      await homeFile(home ?? '{}');
      await configure(installation ?? NAMED);
      // One after the other. An engine that ends while somebody else has the store open cannot close it, and then
      // leaves its lock to the next one. The reader comes last, so that it also reads after the last refusal.
      const steps = { collect: cli('--json'), stored: cli('--stored', '--json') };
      await play(name, { kind: 'steps', steps }, instant(index + 1));
    }
    await configure(NAMED);
    await play('repaired', atOnce({ collect: cli('--json') }), instant(NAMES.length + 1));
  },
};
