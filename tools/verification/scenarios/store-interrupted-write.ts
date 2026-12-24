import type { JsonValue } from '../digest';
import { type Observation, recordOf, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { pick, rowsOf } from './projections';
import { sharedCases } from './shared-cases';
import { claudeTranscript, codexRollout, codexTool, engineRequest, machineFiles } from './synthetic';

const ROLLOUT_ID = '40000000-0000-4000-8000-000000000001';
const RESETS_AT = '2026-07-15T13:00:00.000Z';
const READINGS = [
  { at: '2026-07-15T08:10:00.000Z', resetsAt: RESETS_AT, usedPercent: 10 },
  { at: '2026-07-15T08:20:00.000Z', resetsAt: RESETS_AT, usedPercent: 20 },
  { at: '2026-07-15T08:30:00.000Z', resetsAt: RESETS_AT, usedPercent: 30 },
];
const ROLLOUT = codexRollout(ROLLOUT_ID, '2026-07-15T08:00:00.000Z', READINGS);
const FIRST = {
  at: '2026-07-15T09:00:00.000Z',
  id: '30000000-0000-4000-8000-000000000001',
  inputTokens: 100,
  outputTokens: 10,
};
const SECOND = { ...FIRST, at: '2026-07-15T09:30:00.000Z', id: '30000000-0000-4000-8000-000000000002' };

const once = (sequence: number, command: Parameters<typeof engineRequest>[1]) =>
  ({ kind: 'engine-once', request: engineRequest(sequence, command) }) as const;
const importing = (sequence: number) => once(sequence, { command: 'collect-fresh-quota' });
const collecting = (sequence: number) =>
  once(sequence, { command: 'collect-fresh-report', harness: 'claude', includeCursor: false });
const instant = (minute: number): string => new Date(Date.UTC(2026, 6, 15, 10, minute)).toISOString();

const ofRollout = (rows: readonly Readonly<Record<string, JsonValue>>[]) =>
  rows.filter((row) => row.source_key === 'codex-rollout');

/** What the store knows of the transcript: every quota read in it, and how much of it need not be read again. */
const importedFromRollout = (observation: Observation, action: string): JsonValue => ({
  events: ofRollout(rowsOf(observation, action, 'provider_quota_source_events')).length,
  observedAt: ofRollout(rowsOf(observation, action, 'provider_quota_observations'))
    .map((row) => pick(row, ['last_observed_at']).last_observed_at ?? null)
    .sort(),
  read: ofRollout(rowsOf(observation, action, 'provider_quota_source_state')).map(
    (row) => valueAt(row, ['cursor_json', 'json', 'offset']) ?? null,
  ),
});
const NOTHING = { events: 0, observedAt: [], read: [] };
const EVERYTHING = {
  events: READINGS.length,
  observedAt: READINGS.map(({ at }) => at),
  read: Object.values(ROLLOUT).map((file) => (typeof file === 'string' ? file : file.content).length),
};

/** The Sessions of the revision a reader is given, and those collected so far. */
const servedAndCollected = (observation: Observation, action: string): JsonValue => {
  const [current] = rowsOf(observation, action, 'served_report_current');
  const served = rowsOf(observation, action, 'served_report_rows').filter((row) => row.revision === current?.revision);
  return {
    collected: rowsOf(observation, action, 'usage_rows').length,
    served: served.length,
    // A revision that is named but not there would have no Session either.
    stored: rowsOf(observation, action, 'served_report_revisions').some((row) => row.revision === current?.revision),
  };
};

const LOCK = {
  kind: 'file',
  mode: '600',
  path: '<home>/.config/ai-usage/usage-store.sqlite.engine.lock',
};

const interruptionOf = (observation: Observation, action: string): JsonValue =>
  valueAt(recordOf(observation, action).result, ['interruption']) ?? null;

/** The application is killed while it writes. Nothing is then half written, and doing it again makes up for all of it. */
export const storeInterruptedWrite: Scenario = {
  cases: [
    ...sharedCases('store.interrupted-write', {
      endings: ['import-interrupted', 'publish-interrupted'].map((action) => ({
        action,
        ending: 'signalled null',
        process: 'command',
      })),
      files: [
        { action: 'import-interrupted', change: 'added', ...LOCK },
        { action: 'restart', change: 'removed', path: LOCK.path },
        { action: 'publish-interrupted', change: 'added', ...LOCK },
        { action: 'publish-again', change: 'removed', path: LOCK.path },
      ],
    }),
    {
      // Killed anywhere else, the application would have nothing to undo.
      expected: ['quota-import', 'publication'].map((at) => ({ at, isTransactionOpen: true })),
      id: 'store.interrupted-write/killed-while-writing',
      project: (observation) =>
        ['import-interrupted', 'publish-interrupted'].map((action) => interruptionOf(observation, action)),
    },
    {
      expected: NOTHING,
      id: 'store.interrupted-write/nothing-half-imported',
      project: (observation) => importedFromRollout(observation, 'import-interrupted'),
    },
    {
      expected: NOTHING,
      id: 'store.interrupted-write/nothing-pretended-after-restart',
      project: (observation) => importedFromRollout(observation, 'restart'),
    },
    {
      expected: EVERYTHING,
      id: 'store.interrupted-write/imported-after-restart',
      project: (observation) => importedFromRollout(observation, 'import'),
    },
    {
      expected: EVERYTHING,
      id: 'store.interrupted-write/imported-once',
      project: (observation) => importedFromRollout(observation, 'import-again'),
    },
    {
      // One Session was served before. None would be an unfinished revision, and two the new one.
      expected: { collected: 2, served: 1, stored: true },
      id: 'store.interrupted-write/previous-revision-stays',
      project: (observation) => servedAndCollected(observation, 'publish-interrupted'),
    },
    {
      expected: { collected: 2, served: 2, stored: true },
      id: 'store.interrupted-write/published-after-restart',
      project: (observation) => servedAndCollected(observation, 'publish-again'),
    },
  ],
  collects: ['collection.source/claude.sessions', 'collection.source/codex.usage-limits'],
  fixture: {
    files: { ...machineFiles, ...claudeTranscript(FIRST), ...ROLLOUT },
    id: 'store.interrupted-write',
    tools: { codex: codexTool(40, RESETS_AT) },
    version: 1,
  },
  id: 'store.interrupted-write',
  interruptions: ['publication', 'quota-import'],
  perform: async ({ play, write }) => {
    await play('publish', once(1, { command: 'publish' }), instant(0));
    await play('collect', collecting(2), instant(1));
    await play('import-interrupted', { ...importing(3), interruptedAt: 'quota-import' }, instant(2));
    // What the killed import had stored before is published now. The next one then publishes once, and no two revisions
    // of one instant compete for a place.
    await play('restart', once(4, { command: 'publish' }), instant(3));
    await play('import', importing(5), instant(4));
    await play('import-again', importing(6), instant(5));
    // An engine that starts publishes what a quota reading left unpublished. With nothing left, the next publication is
    // that of the collection, and it is the one that is killed.
    await play('settle', once(7, { command: 'publish' }), instant(6));
    await write(claudeTranscript(SECOND));
    await play('publish-interrupted', { ...collecting(8), interruptedAt: 'publication' }, instant(7));
    await play('publish-again', once(9, { command: 'publish' }), instant(8));
  },
};
