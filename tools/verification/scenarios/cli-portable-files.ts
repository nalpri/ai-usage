import type { JsonValue } from '../digest';
import { NO_EFFECTS, recordOf, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { snapshotOf, snapshotRow } from './histories';
import { effectsOfActions, rowsOf } from './projections';
import { sharedCases } from './shared-cases';
import { atOnce, cli, stepsOf, textOf } from './step-results';
import { claudeTranscript, MACHINE, machineFiles, PRICED_MODEL } from './synthetic';

const instant = (minute: number): string => new Date(Date.UTC(2026, 6, 15, 10, minute)).toISOString();

const OWN = {
  at: '2026-07-15T09:00:00.000Z',
  id: '30000000-0000-4000-8000-000000000001',
  inputTokens: 1000,
  outputTokens: 200,
};
const OTHER_MACHINE = { id: '10000000-0000-4000-8000-000000000002', label: 'other-machine' };
/** A Session that went on between the two exports of the other machine, and one that only the later one has. */
const CONTINUED = {
  at: '2026-07-14T09:00:00.000Z',
  id: '30000000-0000-4000-8000-000000000011',
  inputTokens: 2000,
  outputTokens: 200,
};
const LATER = { ...CONTINUED, inputTokens: 5000 };
const ADDED = { ...CONTINUED, at: '2026-07-13T09:00:00.000Z', id: '30000000-0000-4000-8000-000000000012' };

const earlierExport = {
  generatedAt: '2026-07-15T08:00:00.000Z',
  machine: OTHER_MACHINE,
  sessions: [CONTINUED],
  snapshotId: '60000000-0000-4000-8000-000000000001',
};
const laterExport = {
  ...earlierExport,
  generatedAt: '2026-07-15T09:00:00.000Z',
  sessions: [LATER, ADDED],
  snapshotId: '60000000-0000-4000-8000-000000000002',
};

const file = (name: string): string => `<home>/exports/${name}.json`;
const EXPORTED = file('new/mine');
const UNREADABLE = ['directory', 'missing', 'of-a-later-version', 'text'];

/** The two answers that need the history of this machine too. */
const WITH_THIS_MACHINE = ['merge-with-this-machine', 'projects-with-this-machine'];

const WARNING = /^ {2}! (.*)$/;
const COLUMN_GAP = /\s{2,}/;

/** The Sessions of a report: which one, on which machine, and how much it read. */
const sessionsIn = (result: JsonValue | undefined): JsonValue => {
  const rows = valueAt(result ?? null, ['stdout']);
  return Array.isArray(rows)
    ? rows.map((row) => [
        valueAt(row, ['source', 'sourceSessionId']) ?? null,
        valueAt(row, ['source', 'machineLabel']) ?? null,
        valueAt(row, ['tokIn']) ?? null,
      ])
    : null;
};
const session = ({ id, inputTokens }: typeof OWN, { label }: typeof OTHER_MACHINE): JsonValue => [
  id,
  label,
  inputTokens,
];

const DIFFERS = `Duplicate source row differs; kept newest snapshot row: ${OTHER_MACHINE.id}|claude|${CONTINUED.id}`;
const warningsOf = (result: JsonValue | undefined): string[] =>
  textOf(result, 'stderr')
    .split('\n')
    .flatMap((line) => WARNING.exec(line)?.[1] ?? []);

const RETENTION =
  "Claude sessions history may be deleted by Claude Code's transcript retention; check cleanupPeriodDays in its settings.";
const NOTHING_FOUND = 'No supported local input was found.';

/** The cells of a listing, below its header. */
const cellsOf = (result: JsonValue | undefined): string[][] =>
  textOf(result, 'stdout')
    .trimEnd()
    .split('\n')
    .slice(1)
    .map((line) => line.trim().split(COLUMN_GAP));

const LISTED_OTHER = ['repository', OTHER_MACHINE.label, 'Claude Code', '2', '7.4K', '/work/repository'];
const LISTED_OWN = ['repository', MACHINE.label, 'Claude Code', '1', '1.2K', '/work/repository'];

/** What one machine writes down for another, and what is made of the files of several. */
export const cliPortableFiles: Scenario = {
  cases: [
    ...sharedCases('cli.portable-files', {
      endings: UNREADABLE.map((step) => ({
        action: 'unreadable',
        ending: 'exited 1',
        process: `${step}: command`,
      })),
      files: [
        { action: 'export', change: 'added', kind: 'directory', mode: '755', path: file('new').replace('.json', '') },
        {
          action: 'export',
          change: 'added',
          content: {
            generatedAt: instant(0),
            machine: { ...MACHINE },
            rows: [
              {
                ...snapshotRow(OWN, MACHINE),
                modelSegments: [
                  {
                    costApprox: 0.006,
                    costKnown: true,
                    model: PRICED_MODEL,
                    tokCr: 0,
                    tokCw: 0,
                    tokIn: OWN.inputTokens,
                    tokOut: OWN.outputTokens,
                  },
                ],
                models: [PRICED_MODEL],
                origin: 'human',
                source: {
                  ...(snapshotRow(OWN, MACHINE).source as Readonly<Record<string, JsonValue>>),
                  vcs: {
                    branches: [
                      {
                        firstObservedAt: OWN.at,
                        lastObservedAt: OWN.at,
                        name: 'main',
                        provenance: 'harness-recorded',
                        webUrl: null,
                      },
                    ],
                    headCommit: null,
                    partial: false,
                    pullRequests: [],
                    repository: null,
                  },
                },
              },
            ],
            schemaVersion: 3,
            snapshotId: '<id 1>',
            source: { appVersion: null, hostname: 'fixture-host', platform: 'linux' },
            warnings: [
              { harness: 'claude', message: RETENTION, operation: 'claude.sessions' },
              { harness: 'rtk', message: NOTHING_FOUND, operation: 'rtk.savings' },
            ],
          },
          kind: 'file',
          // A history is its owner's, wherever it is written.
          mode: '600',
          path: EXPORTED,
        },
      ],
    }),
    {
      expected: {
        // The later export wins, wherever it stands.
        both: [session(LATER, OTHER_MACHINE), session(ADDED, OTHER_MACHINE)],
        one: [session(CONTINUED, OTHER_MACHINE)],
        reversed: [session(LATER, OTHER_MACHINE), session(ADDED, OTHER_MACHINE)],
        twice: [session(LATER, OTHER_MACHINE), session(ADDED, OTHER_MACHINE)],
      },
      id: 'cli.portable-files/merged',
      project: (observation) =>
        Object.fromEntries(
          ['both', 'one', 'reversed', 'twice'].map((step) => [step, sessionsIn(stepsOf(observation, 'merge')[step])]),
        ),
    },
    {
      // What is dropped is said, and a file read twice says nothing.
      expected: { both: [DIFFERS], one: [], reversed: [DIFFERS], twice: [] },
      id: 'cli.portable-files/conflicts-are-said',
      project: (observation) =>
        Object.fromEntries(
          ['both', 'one', 'reversed', 'twice'].map((step) => [step, warningsOf(stepsOf(observation, 'merge')[step])]),
        ),
    },
    {
      // This machine is in the report once, though its own export is among the files.
      expected: {
        refreshed: [session(OWN, MACHINE), session(LATER, OTHER_MACHINE), session(ADDED, OTHER_MACHINE)],
        said: 'Wrote <home>/exports/new/mine.json\n',
      },
      id: 'cli.portable-files/with-this-machine',
      project: (observation) => ({
        refreshed: sessionsIn(recordOf(observation, 'merge-with-this-machine').result),
        said: textOf(recordOf(observation, 'export').result, 'stdout'),
      }),
    },
    {
      // What this machine did is stored. The files of another one are read for this answer and no longer.
      expected: WITH_THIS_MACHINE.map(() => [[OWN.id, MACHINE.id]]),
      id: 'cli.portable-files/stores-its-own-alone',
      project: (observation) =>
        WITH_THIS_MACHINE.map((action) =>
          rowsOf(observation, action, 'usage_rows').map(({ origin_machine_id: machine, source_session_id: id }) => [
            id ?? null,
            machine ?? null,
          ]),
        ),
    },
    {
      expected: { 'of-files': [LISTED_OTHER], 'with-this-machine': [LISTED_OWN, LISTED_OTHER] },
      id: 'cli.portable-files/projects',
      project: (observation) => ({
        'of-files': cellsOf(stepsOf(observation, 'merge').projects),
        'with-this-machine': cellsOf(recordOf(observation, 'projects-with-this-machine').result),
      }),
    },
    {
      expected: Object.fromEntries(
        UNREADABLE.map((name) => [
          name,
          {
            stderr: `Error: Cannot read usage snapshot file: ${name === 'directory' ? '<home>/exports' : file(name)}`,
            stdout: '',
          },
        ]),
      ),
      id: 'cli.portable-files/refused-files',
      project: (observation) =>
        Object.fromEntries(
          Object.entries(stepsOf(observation, 'unreadable')).map(([name, result]) => [
            name,
            { stderr: textOf(result, 'stderr'), stdout: textOf(result, 'stdout') },
          ]),
        ),
    },
    {
      expected: [NO_EFFECTS, NO_EFFECTS],
      id: 'cli.portable-files/files-alone-change-nothing',
      project: (observation) => effectsOfActions(observation, ['merge', 'unreadable']),
    },
  ],
  collects: ['collection.source/claude.sessions'],
  fixture: {
    files: {
      ...machineFiles,
      ...claudeTranscript(OWN),
      'exports/earlier.json': { content: JSON.stringify(snapshotOf(earlierExport)) },
      'exports/later.json': { content: JSON.stringify(snapshotOf(laterExport)) },
      'exports/of-a-later-version.json': {
        content: JSON.stringify(snapshotOf({ ...earlierExport, schemaVersion: 4 })),
      },
      'exports/text.json': { content: 'Not a snapshot.\n' },
    },
    id: 'cli.portable-files',
    tools: {},
    version: 1,
  },
  id: 'cli.portable-files',
  perform: async ({ play }) => {
    const [earlier, later] = [file('earlier'), file('later')];
    await play(
      'merge',
      atOnce({
        both: cli('merge', earlier, later, '--json'),
        one: cli('merge', earlier, '--json'),
        projects: cli('projects', 'list', '--paths', later),
        reversed: cli('merge', later, earlier, '--json'),
        twice: cli('merge', later, later, '--json'),
      }),
      instant(0),
    );
    const unreadable = UNREADABLE.map((name) => [
      name,
      cli('merge', name === 'directory' ? '<home>/exports' : file(name)),
    ]);
    await play('unreadable', atOnce(Object.fromEntries(unreadable)), instant(0));
    await play('export', cli('snapshot', '--harness', 'claude', '--no-cursor', '--out', EXPORTED), instant(0));
    await play('merge-with-this-machine', cli('merge', '--local', later, EXPORTED, '--json'), instant(1));
    await play('projects-with-this-machine', cli('projects', 'list', '--paths', '--local', later), instant(2));
  },
};
