import type { JsonValue } from '../digest';
import { type Observation, recordOf, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { EARLIER_REVISIONS } from '../replay/store-content';
import { engineCommand } from './engine-requests';
import { codexThread } from './histories';
import { sharedCases } from './shared-cases';
import { cli, textOf } from './step-results';
import { claudeTranscript, MACHINE, machineFiles } from './synthetic';

const instant = (minute: number): string => new Date(Date.UTC(2026, 6, 15, 10, minute)).toISOString();

const HOME_FILE = '.config/ai-usage/config.json';
const MACHINE_FILE = '.config/ai-usage/machine.json';
/** Only the usage of the one who is named counts, and the installation has the last word on who that is. */
const OWNER = 'owner@example.invalid';
const COLLEAGUE = 'colleague@example.invalid';

const IN_REPOSITORY = {
  at: '2026-07-15T09:00:00.000Z',
  id: '30000000-0000-4000-8000-000000000001',
  inputTokens: 1000,
  outputTokens: 200,
};
const IN_GARDENS = {
  ...IN_REPOSITORY,
  at: '2026-07-14T09:00:00.000Z',
  id: '30000000-0000-4000-8000-000000000002',
  project: 'gardens',
};

/** A history whose source is paused in the home directory at first, and one that comes once the other is. */
const THREAD = {
  at: '2026-07-12T08:00:00.000Z',
  cachedTokens: 0,
  id: '40000000-0000-4000-8000-000000000001',
  inputTokens: 700,
  outputTokens: 300,
};
const WHILE_PAUSED = { ...IN_REPOSITORY, at: '2026-07-15T10:04:30.000Z', id: '30000000-0000-4000-8000-000000000003' };

const EXPORT_COLUMNS =
  'Date,User,Cloud Agent ID,Automation ID,Kind,Model,Max Mode,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Total Tokens,Cost';
const cursorExport = (usage: readonly { readonly at: string; readonly tokens: number; readonly user: string }[]) => {
  const lines = usage.map(({ at, tokens, user }) =>
    [at, user, '', '', 'Included', 'gpt-5.3', 'No', '0', String(tokens), '0', '0', String(tokens), '0.20']
      .map((cell) => `"${cell}"`)
      .join(','),
  );
  return { content: `${[EXPORT_COLUMNS, ...lines].join('\n')}\n` };
};
const FOUND = { at: '2026-07-13T11:00:30.000Z', tokens: 25, user: OWNER };
/** Two minutes later: more than the home directory lets pass within one Session, and less than is usual. */
const FOUND_LATER = { ...FOUND, at: '2026-07-13T11:02:30.000Z', tokens: 27 };
const IMPORTED = { at: '2026-07-11T11:00:30.000Z', tokens: 31, user: OWNER };
const importedExport = cursorExport([IMPORTED]);

/** What the home directory says. The installation answers for itself where it says something else. */
const HOME = {
  campaignLabelOverrides: [{ campaignKey: 'kept', label: 'A name that stays' }],
  cursor: { clusterGapMs: 60_000, user: COLLEAGUE },
  projectAliases: [{ match: ['gardens'], name: 'Allotment' }],
  projectGroups: [{ id: 'home', name: 'Of the home directory', sources: [{ project: 'repository' }] }],
  sourcePolicies: { 'codex.sessions': { enabled: false } },
  // Written by a later version, or by hand.
  unheardOf: { stays: true },
};
const INSTALLATION = {
  // Below the installation, wherever a command is started.
  cursor: { usageExportDir: './exports', user: OWNER },
  projectGroups: [{ id: 'installation', name: 'Of the installation', sources: [{ project: 'repository' }] }],
};

const NAME = { campaignKey: 'named', label: 'A name given at once' };
const ALIASES = [{ match: ['gardens'], name: 'Vegetable plot' }];

/** Where the answer stands: the Sessions with the project each belongs to, and the sources that are paused. */
const reportOf = (result: JsonValue | undefined): JsonValue => {
  const rows = valueAt(result ?? null, ['stdout']);
  return {
    paused: textOf(result, 'stderr')
      .split('\n')
      .flatMap((line) => PAUSED.exec(line)?.[1] ?? []),
    sessions: Array.isArray(rows)
      ? rows.map((row) => [
          valueAt(row, ['date']) ?? null,
          valueAt(row, ['project']) ?? null,
          valueAt(row, ['source', 'machineLabel']) ?? null,
          valueAt(row, ['tokIn']) ?? null,
        ])
      : null,
  };
};
const PAUSED = /! (\w+): The source is paused by user policy\./;

interface Expected {
  readonly gardens: string;
  readonly imported?: readonly (typeof FOUND)[];
  readonly machine: string;
  readonly paused: readonly string[];
  readonly resumed?: readonly (typeof THREAD)[];
}
const expectedReport = ({ gardens, imported = [], machine, paused, resumed = [] }: Expected): JsonValue => ({
  paused,
  sessions: [
    [IN_REPOSITORY.at, 'Of the installation', machine, IN_REPOSITORY.inputTokens],
    [IN_GARDENS.at, gardens, machine, IN_GARDENS.inputTokens],
    ...[FOUND_LATER, FOUND].map(({ at, tokens }) => [at, `(unknown) — ${machine}`, machine, tokens]),
    ...resumed.map(({ at, inputTokens }) => [at, 'Of the installation', machine, inputTokens]),
    ...imported.map(({ at, tokens }) => [at, `(unknown) — ${machine}`, machine, tokens]),
  ],
});

const messagesOf = (observation: Observation, action: string): JsonValue =>
  textOf(recordOf(observation, action).result);

const STORED_EXPORT = '<installation>/.ai-usage/cursor-exports/0c13741a9d9e-more.csv';

/** What the two configuration files change, and what becomes of them when several settings change at once. */
export const configEffectiveValues: Scenario = {
  cases: [
    ...sharedCases('config.effective-values', {
      files: [
        ...['.ai-usage', '.ai-usage/cursor-exports'].map((directory) => ({
          action: 'import',
          change: 'added',
          kind: 'directory',
          mode: '700',
          path: `<installation>/${directory}`,
        })),
        {
          action: 'import',
          change: 'added',
          content: importedExport.content,
          kind: 'file',
          mode: '600',
          path: STORED_EXPORT,
        },
        {
          action: 'at-once',
          change: 'modified',
          // Each change is there, and with them what none of them was about.
          content: {
            ...HOME,
            campaignLabelOverrides: [...HOME.campaignLabelOverrides, NAME],
            projectAliases: ALIASES,
            sourcePolicies: { 'claude.sessions': { enabled: false } },
          },
          kind: 'file',
          mode: '600',
          path: `<home>/${HOME_FILE}`,
        },
        {
          action: 'at-once',
          change: 'modified',
          content: { id: MACHINE.id, label: 'Study desk' },
          kind: 'file',
          mode: '600',
          path: `<home>/${MACHINE_FILE}`,
        },
      ],
    }),
    {
      // What a paused source has is not in it.
      expected: expectedReport({ gardens: 'Allotment', machine: MACHINE.label, paused: ['codex'] }),
      id: 'config.effective-values/both-files',
      project: (observation) => reportOf(recordOf(observation, 'fresh').result),
    },
    {
      // Imported below the installation and not where the command was started, once.
      expected: [`Imported Cursor usage export: ${STORED_EXPORT}\n`, `Already imported: ${STORED_EXPORT}\n`],
      id: 'config.effective-values/import',
      project: (observation) => ['import', 'import-again'].map((action) => messagesOf(observation, action)),
    },
    {
      expected: expectedReport({
        gardens: 'Allotment',
        imported: [IMPORTED],
        machine: MACHINE.label,
        paused: ['codex'],
      }),
      id: 'config.effective-values/after-the-import',
      project: (observation) => reportOf(recordOf(observation, 'after-import').result),
    },
    {
      // The source that is paused now keeps what it had and adds nothing. The other one is read.
      expected: expectedReport({
        gardens: 'Vegetable plot',
        imported: [IMPORTED],
        machine: 'Study desk',
        paused: ['claude'],
        resumed: [THREAD],
      }),
      id: 'config.effective-values/after-changes-at-once',
      project: (observation) => reportOf(recordOf(observation, 'after').result),
    },
  ],
  collects: ['claude.sessions', 'codex.sessions', 'cursor.sessions'].map(
    (source) => `collection.source/${source}` as const,
  ),
  configuration: INSTALLATION,
  fixture: {
    files: {
      ...machineFiles,
      ...claudeTranscript(IN_REPOSITORY),
      ...claudeTranscript(IN_GARDENS),
      ...codexThread(THREAD),
      [HOME_FILE]: { content: JSON.stringify(HOME) },
      '<installation>/exports/usage.csv': cursorExport([FOUND, FOUND_LATER, { ...FOUND, tokens: 1, user: COLLEAGUE }]),
      'downloads/more.csv': importedExport,
    },
    id: 'config.effective-values',
    tools: {},
    version: 1,
  },
  id: 'config.effective-values',
  perform: async ({ play, write }) => {
    const more = '<home>/downloads/more.csv';
    await play('fresh', cli('--json'), instant(0));
    await play('import', cli('cursor', 'import', more), instant(1));
    await play('import-again', cli('cursor', 'import', more), instant(2));
    await play('after-import', cli('--json'), instant(3));
    await play(
      'at-once',
      {
        atOnce: true,
        besideEngine: true,
        kind: 'steps',
        steps: {
          // The name of a Campaign starts no publication, since no report has it. Alone, it would come before or after the
          // last one by chance, and the digest of the settings in that one would be chance too.
          aliases: {
            kind: 'engine-http',
            requests: [
              engineCommand(2, { command: 'set-campaign-label-override', ...NAME }),
              engineCommand(1, { command: 'replace-project-aliases', projectAliases: ALIASES }),
            ],
          },
          label: cli('machine', 'set-label', 'Study desk'),
          policy: {
            kind: 'engine-http',
            requests: [
              engineCommand(3, { command: 'set-source-enabled', enabled: false, sourceId: 'claude.sessions' }),
              engineCommand(4, { command: 'set-source-enabled', enabled: true, sourceId: 'codex.sessions' }),
            ],
          },
        },
      },
      instant(4),
    );
    await write(claudeTranscript(WHILE_PAUSED));
    await play('after', cli('--json'), instant(5));
  },
  // An import publishes twice in one instant, and so do changes at once: which earlier revisions are kept is chance.
  undecided: Object.fromEntries(
    ['import', 'after-import', 'at-once', 'after'].map((action) => [action, [EARLIER_REVISIONS]]),
  ),
};
