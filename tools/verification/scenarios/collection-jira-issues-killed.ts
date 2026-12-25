/** What a run that is killed while it looks at a ticket leaves to the next one, and what a clock that is set back does. */
import type { Scenario } from '../replay/replay';
import { asking } from './collections';
import { checkpointIn, eachAsked, foundIn, SOURCE } from './jira-looks';
import { sharedCases } from './shared-cases';
import { machineFiles } from './synthetic';
import { changed, changesOf, ENDING, KNOWN, placeOf, readingJira } from './synthetic-jira';

const KILLED = 'collection.jira-issues-killed';
const time = (clock: string): string => `2026-07-15T${clock}.000Z`;
const DESKTOP = 'claude.desktop-sessions';
const LOCK = '<home>/.config/ai-usage/usage-store.sqlite.engine.lock';
const FOUND = ['TEND-1', 'TEND-2', 'BEDS-1', 'TEND-3', 'TEND-4', 'BEDS-5'];

/** The change is found and noted before anybody looks at it. Otherwise nobody would for six hours. */
export const collectionJiraIssuesKilled: Scenario = {
  cases: [
    ...sharedCases(KILLED, {
      endings: [{ action: 'killed', ending: 'signalled null', process: 'command' }],
      files: [
        { action: 'killed', change: 'added', kind: 'file', mode: '600', path: LOCK },
        { action: 'again', change: 'removed', path: LOCK },
      ],
    }),
    {
      expected: {
        asked: {
          first: { changes: [], seen: 'BEDS-1 BEDS-5 TEND-1 TEND-2 TEND-3 TEND-4', sites: 0 },
          killed: { changes: [changesOf(FOUND, 7)], seen: 'TEND-1', sites: 0 },
          again: { changes: [changesOf(FOUND, 7)], seen: 'TEND-1', sites: 0 },
          // It is before the last question for changes and after the last look at all of them.
          'set back': { changes: [], seen: 'BEDS-1 BEDS-5 TEND-1 TEND-2 TEND-3 TEND-4', sites: 0 },
        },
        found: ['TEND-1'],
        left: [
          { checkedThrough: time('10:10:00'), fullScanAt: time('10:05:00'), knownKeys: FOUND, pendingKeys: ['TEND-1'] },
        ],
      },
      id: `${KILLED}/a-change-is-not-forgotten`,
      project: (observation) => ({
        asked: eachAsked(observation),
        found: foundIn(observation, 'again').map(({ issue_key }) => `${issue_key}`),
        left: checkpointIn(observation, 'killed'),
      }),
    },
  ],
  collects: [`collection.source/${SOURCE}`],
  fixture: { files: { ...machineFiles, ...KNOWN }, id: KILLED, tools: { acli: readingJira() }, version: 1 },
  id: KILLED,
  perform: async ({ play, remove, write }) => {
    const looking = (sequence: number, sourceId = SOURCE) => asking(sequence, { command: 'run-source', sourceId });
    await play('registry', looking(1, DESKTOP), time('10:00:00'));
    await play('first', looking(2), time('10:05:00'));
    await write(ENDING);
    await play('killed', { ...looking(3), isKilledByTool: true }, time('10:10:00'));
    await remove([placeOf('ending')]);
    await write(changed([]));
    await play('again', looking(4), time('10:15:00'));
    await play('set back', looking(5), time('10:12:30'));
  },
};
