import { type Observation, recordOf, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { engineCommand } from './engine-requests';
import { responsesOf, rowsOf } from './projections';
import { sharedCases } from './shared-cases';
import { engineRequest, MACHINE, machineFiles } from './synthetic';

const CARRIED_OUT = 'renamed-before-the-end';
const DROPPED = 'renamed-too-late';

const instant = (minute: number): string => new Date(Date.UTC(2026, 6, 15, 10, minute)).toISOString();

/** The name of the machine, in the store and in the report that readers get. */
const namesAfter = (observation: Observation, action: string) => {
  const names = (table: string, isRead: (revision: unknown) => boolean = () => true) =>
    rowsOf(observation, action, table)
      .filter(({ revision }) => isRead(revision))
      .map((row) => row.machine_label ?? null);
  const [current] = rowsOf(observation, action, 'served_report_current');
  return {
    machine: names('usage_local_machine'),
    report: names('served_report_local_context', (revision) => revision === current?.revision),
  };
};

/**
 * An engine that is told to end carries out the command it is at, its report included, and none of those that wait. The
 * harness keeps the file that the first command writes until the engine was told, so that both come at that moment in
 * every run.
 */
export const engineToldToEnd: Scenario = {
  cases: [
    ...sharedCases('engine.told-to-end', {
      files: [
        {
          action: 'told-to-end',
          change: 'modified',
          content: { id: MACHINE.id, label: CARRIED_OUT },
          kind: 'file',
          mode: '600',
          path: '<home>/.config/ai-usage/machine.json',
        },
      ],
    }),
    {
      // It took both, and was at the first one when it was told.
      expected: {
        answers: [
          { admission: 'accepted', status: 200 },
          { admission: 'accepted', status: 200 },
        ],
        isWaitingForFile: true,
      },
      id: 'engine.told-to-end/taken',
      project: (observation) => ({
        answers: responsesOf(observation, 'told-to-end').map(({ body, status }) => ({
          admission: valueAt(body, ['admission']) ?? null,
          status,
        })),
        isWaitingForFile: valueAt(recordOf(observation, 'told-to-end').result, ['isWaitingForFile']) ?? null,
      }),
    },
    {
      expected: {
        published: { machine: [MACHINE.label], report: [MACHINE.label] },
        'told-to-end': { machine: [CARRIED_OUT], report: [CARRIED_OUT] },
      },
      id: 'engine.told-to-end/carried-out',
      project: (observation) =>
        Object.fromEntries(
          [
            ['published', 'publish'],
            ['told-to-end', 'store'],
          ].map(([name = '', action = '']) => [name, namesAfter(observation, action)]),
        ),
    },
    {
      // Nothing of either command is left to do for the next engine, and nothing of the one before keeps it from starting.
      expected: { machine: [CARRIED_OUT], report: [CARRIED_OUT] },
      id: 'engine.told-to-end/after-the-next-start',
      project: (observation) => namesAfter(observation, 'store-started-again'),
    },
  ],
  fixture: { files: machineFiles, id: 'engine.told-to-end', tools: {}, version: 1 },
  id: 'engine.told-to-end',
  perform: async ({ play }) => {
    await play('publish', { kind: 'engine-once', request: engineRequest(1, { command: 'publish' }) }, instant(0));
    const renamings = [CARRIED_OUT, DROPPED].map((label, index) =>
      engineCommand(index + 2, { command: 'set-machine-label', label }),
    );
    await play('told-to-end', { isToldToEndMeanwhile: true, kind: 'engine-http', requests: renamings }, instant(1));
    await play('store', { kind: 'store' }, instant(1));
    await play('started-again', { kind: 'engine-http', requests: [] }, instant(2));
    await play('store-started-again', { kind: 'store' }, instant(2));
  },
};
