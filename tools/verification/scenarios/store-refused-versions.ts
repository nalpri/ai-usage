import type { JsonValue } from '../digest';
import { NO_EFFECTS, type Observation, recordOf, valueAt } from '../replay/action';
import type { Case, Scenario } from '../replay/replay';
import { answersOf, effectsOfActions } from './projections';
import { sharedCases } from './shared-cases';
import { codexTool, engineRequest, machineFiles } from './synthetic';

const AT = '2026-07-15T10:00:00.000Z';
const RESETS_AT = '2026-07-15T13:00:00.000Z';
const STORE = '.config/ai-usage/usage-store.sqlite';
const DATABASE = `<home>/${STORE}`;
const PAGE_BYTES = 4096;
const STARTUP_REASON = /startupReason=(\S+)/u;

/** The bytes of a number that takes four of them. */
const word = (value: number): number[] => [24, 16, 8, 0].map((shift) => Math.floor(value / 2 ** shift) % 256);

/** A store that holds nothing but the version it is stamped with: one page, whose every byte is a character. */
const emptyStore = (version: number): string => {
  const bytes = [
    ...new TextEncoder().encode('SQLite format 3\0'),
    ...[PAGE_BYTES / 256, 0, 1, 1, 0, 64, 32, 32],
    ...[1, 1, 0, 0, 0, 0, 0, 0, 1, version, 0, 0, 0, 0, 0, 0, 0, 1, 3_046_000].flatMap(word),
    ...[13, 0, 0, 0, 0, PAGE_BYTES / 256, 0, 0],
  ];
  return String.fromCharCode(...bytes).padEnd(PAGE_BYTES, '\0');
};

const read = (...words: readonly string[]) => ({ arguments: words, besideEngine: true, kind: 'cli' }) as const;
const READERS = {
  delegations: read('delegation', 'list', '--json'),
  feed: read('quota', '--stored', '--json'),
  pages: { calls: [{ input: {}, procedure: 'report.revisionManifest' }], kind: 'procedures' },
  report: read('report', '--stored', '--json'),
} as const;

const DAMAGED = 'damaged';
const OLDER = 'older';
const NEWER = 'newer';
/** In this order: the harness looks at a store once somebody has written to it, and only the last one is written to. */
const STORES = [DAMAGED, OLDER, NEWER];
/** A writer brings an older store up to date. That needs one with something in it, which no text can be. */
const WRITERS = [`${DAMAGED}-writer`, `${NEWER}-writer`];
const readersOf = (store: string): string[] => Object.keys(READERS).map((reader) => `${store}-${reader}`);
const COMMANDS = ['delegations', 'feed', 'report'];

/** The quota feed and the report say it alike. */
const twice = (reason: string): string[] =>
  Array.from({ length: 2 }, () => `Error: openUsageStoreReader ${DATABASE}: ${reason}`);

const said = (observation: Observation, action: string): JsonValue =>
  valueAt(recordOf(observation, action).result, ['stderr']) ?? null;

/** Nobody but the engine of a later version can use its store. After ours has met it, it is still whole and of that version. */
const withStoreLeft = (cases: readonly Case[]): Case[] =>
  cases.map((shared) =>
    shared.id.endsWith('/unsound-stores')
      ? {
          ...shared,
          expected: [
            { action: `${NEWER}-writer`, store: { exists: true, integrity: 'ok', isPrivate: true, userVersion: 6 } },
          ],
        }
      : shared,
  );

/** Stores that this version cannot use. Everybody who meets one says why, and leaves it as it is. */
export const storeRefusedVersions: Scenario = {
  cases: [
    ...withStoreLeft(
      sharedCases('store.refused-versions', {
        endings: STORES.flatMap((store) => [
          ...COMMANDS.map((command) => `${store}-${command}`),
          ...WRITERS.filter((writer) => writer === `${store}-writer`),
        ]).map((action) => ({ action, ending: 'exited 1', process: 'command' })),
      }),
    ),
    {
      expected: {
        damaged: [
          'Error: The usage store is not compatible with this version of ai-usage.',
          ...twice('file is not a database'),
        ],
        newer: [
          'Error: The usage store is not compatible with this version of ai-usage.',
          ...twice('Usage store schema 6 is newer than supported schema 5'),
        ],
        older: [
          'Error: The usage store has not been upgraded for this version yet; the engine upgrades it when it next starts.',
          ...twice('Usage store schema 3 is older than required schema 5'),
        ],
      },
      id: 'store.refused-versions/commands',
      project: (observation) =>
        Object.fromEntries(
          STORES.map((store) => [store, COMMANDS.map((command) => said(observation, `${store}-${command}`))]),
        ),
    },
    {
      expected: { damaged: 'store-corrupt', newer: 'store-newer', older: 'store-older' },
      id: 'store.refused-versions/pages',
      project: (observation) =>
        Object.fromEntries(
          STORES.map((store) => [
            store,
            valueAt(answersOf(observation, `${store}-pages`)[0]?.value ?? null, ['error', 'reason']) ?? null,
          ]),
        ),
    },
    {
      expected: STORES.flatMap(readersOf).map(() => NO_EFFECTS),
      id: 'store.refused-versions/readers-change-nothing',
      project: (observation) => effectsOfActions(observation, STORES.flatMap(readersOf)),
    },
    {
      // The engine stops before it asks a provider or lays a table in the store. That of the later version is looked at
      // for the first time here, and holds none.
      expected: {
        'damaged-writer': { calls: 0, reason: 'storage-failure', stored: 'unchanged' },
        'newer-writer': { calls: 0, reason: 'schema-too-new', stored: {} },
      },
      id: 'store.refused-versions/writers',
      project: (observation) =>
        Object.fromEntries(
          WRITERS.map((action) => {
            const { calls, stored, written = null } = recordOf(observation, action);
            const reason = STARTUP_REASON.exec(String(said(observation, action)))?.[1] ?? null;
            return [action, { calls: calls.length, reason, stored: valueAt(written, ['tables']) ?? stored }];
          }),
        ),
    },
  ],
  fixture: {
    files: machineFiles,
    id: 'store.refused-versions',
    tools: { codex: codexTool(40, RESETS_AT) },
    version: 1,
  },
  id: 'store.refused-versions',
  perform: async ({ play, write }) => {
    const contents: Readonly<Record<string, string>> = {
      [DAMAGED]: 'not a store',
      [NEWER]: emptyStore(6),
      [OLDER]: emptyStore(3),
    };
    for (const store of STORES) {
      await write({ [STORE]: { content: contents[store] ?? '' } });
      for (const [reader, action] of Object.entries(READERS)) {
        await play(`${store}-${reader}`, action, AT);
      }
      const writer = `${store}-writer`;
      if (WRITERS.includes(writer)) {
        const command = { command: 'collect-fresh-report', harness: 'codex', includeCursor: false };
        await play(writer, { kind: 'engine-once', request: engineRequest(WRITERS.indexOf(writer) + 1, command) }, AT);
      }
    }
  },
};
