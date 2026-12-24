import type { JsonValue } from '../digest';
import { NO_EFFECTS, type Observation, recordOf, valueAt } from '../replay/action';
import type { Case, Scenario } from '../replay/replay';
import { answersOf, effectsOfActions } from './projections';
import { RECORDED_OBJECTS, storeAfter } from './recorded-store';
import { sharedCases } from './shared-cases';
import { codexTool, engineRequest, machineFiles } from './synthetic';

const AT = '2026-07-15T10:00:00.000Z';
const RESETS_AT = '2026-07-15T13:00:00.000Z';
const STORE = '.config/ai-usage/usage-store.sqlite';
const DATABASE = `<home>/${STORE}`;
const STARTUP_REASON = /startupReason=(\S+)/u;

const read = (...words: readonly string[]) => ({ arguments: words, besideEngine: true, kind: 'cli' }) as const;
const READERS = {
  delegations: read('delegation', 'list', '--json'),
  feed: read('quota', '--stored', '--json'),
  pages: { calls: [{ input: {}, procedure: 'report.revisionManifest' }], kind: 'procedures' },
  report: read('report', '--stored', '--json'),
} as const;

/** The kind of the first page of a database, behind its header. There is none of this one. */
const [FIRST_PAGE_KIND, NO_KIND] = [100, 99];
const broken = (): Buffer => {
  const store = storeAfter('SELECT 1');
  store.writeUInt8(NO_KIND, FIRST_PAGE_KIND);
  return store;
};

/** What the application finds in the place of its store. Each is made of a copy of the same one, which holds a Session. */
const STORES: Readonly<Record<string, Buffer>> = {
  newer: storeAfter('PRAGMA user_version = 6'),
  older: storeAfter('PRAGMA user_version = 4'),
  reshaped: storeAfter('ALTER TABLE usage_rows RENAME TO usage_rows_elsewhere'),
  broken: broken(),
  damaged: Buffer.from('not a store'),
};
const NAMES = Object.keys(STORES);
/** A writer brings an older store up to date, which is another matter than to refuse it. */
const WRITERS = ['newer-writer', 'broken-writer', 'damaged-writer'];
const readersOf = (store: string): string[] => Object.keys(READERS).map((reader) => `${store}-${reader}`);
const actionsOf = (store: string): string[] => [
  ...readersOf(store),
  ...WRITERS.filter((writer) => writer === `${store}-writer`),
];
const COMMANDS = ['delegations', 'feed', 'report'];

/** The quota feed and the report say it alike. */
const twice = (reason: string): string[] =>
  Array.from({ length: 2 }, () => `Error: openUsageStoreReader ${DATABASE}: ${reason}`);

const said = (observation: Observation, action: string): JsonValue =>
  valueAt(recordOf(observation, action).result, ['stderr']) ?? null;

/** What is there after each action that met a store: the store as it was, and never none or another one. */
const LEFT: readonly (readonly [string, { readonly [key: string]: JsonValue }])[] = [
  ['newer', { integrity: 'ok', userVersion: 6 }],
  ['older', { integrity: 'ok', userVersion: 4 }],
  ['broken', { integrity: 'SQLITE_CORRUPT', userVersion: null }],
  ['damaged', { integrity: 'SQLITE_NOTADB', userVersion: null }],
];
const withStoresLeft = (cases: readonly Case[]): Case[] =>
  cases.map((shared) =>
    shared.id.endsWith('/unsound-stores')
      ? {
          ...shared,
          expected: LEFT.flatMap(([store, left]) =>
            actionsOf(store).map((action) => ({ action, store: { exists: true, isPrivate: true, ...left } })),
          ),
        }
      : shared,
  );

/** Stores that this version cannot use. Everybody who meets one says why, and leaves it as it is. */
export const storeRefusedVersions: Scenario = {
  cases: [
    ...withStoresLeft(
      sharedCases('store.refused-versions', {
        endings: NAMES.flatMap((store) => [
          ...COMMANDS.map((command) => `${store}-${command}`),
          ...WRITERS.filter((writer) => writer === `${store}-writer`),
        ]).map((action) => ({ action, ending: 'exited 1', process: 'command' })),
      }),
    ),
    {
      expected: {
        broken: [
          'Error: The usage store is not compatible with this version of ai-usage.',
          ...twice('database disk image is malformed'),
        ],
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
          ...twice('Usage store schema 4 is older than required schema 5'),
        ],
        reshaped: [
          'Error: The usage store is not compatible with this version of ai-usage.',
          ...twice('Usage store schema is missing required table usage_rows'),
        ],
      },
      id: 'store.refused-versions/commands',
      project: (observation) =>
        Object.fromEntries(
          NAMES.map((store) => [store, COMMANDS.map((command) => said(observation, `${store}-${command}`))]),
        ),
    },
    {
      expected: {
        broken: 'store-corrupt',
        damaged: 'store-corrupt',
        newer: 'store-newer',
        older: 'store-older',
        reshaped: 'store-corrupt',
      },
      id: 'store.refused-versions/pages',
      project: (observation) =>
        Object.fromEntries(
          NAMES.map((store) => [
            store,
            valueAt(answersOf(observation, `${store}-pages`)[0]?.value ?? null, ['error', 'reason']) ?? null,
          ]),
        ),
    },
    {
      expected: NAMES.flatMap(readersOf).map(() => NO_EFFECTS),
      id: 'store.refused-versions/readers-change-nothing',
      project: (observation) => effectsOfActions(observation, NAMES.flatMap(readersOf)),
    },
    {
      // The stores below are what the application itself makes, and not what one looked like at another time.
      expected: [...RECORDED_OBJECTS],
      id: 'store.refused-versions/recorded-as-made',
      project: (observation) => {
        const objects = valueAt(recordOf(observation, 'made').written ?? null, ['objects']);
        return (Array.isArray(objects) ? objects : []).map((object) => valueAt(object, ['name']) ?? null).sort();
      },
    },
    {
      // The engine stops before it asks a provider, and changes no byte of the store. The same command asked one before.
      expected: {
        'broken-writer': { calls: 0, reason: 'storage-failure', stored: 'unchanged' },
        'damaged-writer': { calls: 0, reason: 'storage-failure', stored: 'unchanged' },
        made: { calls: 1, reason: null, stored: 'changed' },
        'newer-writer': { calls: 0, reason: 'schema-too-new', stored: 'unchanged' },
      },
      id: 'store.refused-versions/writers',
      project: (observation) =>
        Object.fromEntries(
          ['made', ...WRITERS].map((action) => {
            const { calls, stored } = recordOf(observation, action);
            const reason = STARTUP_REASON.exec(String(said(observation, action)))?.[1] ?? null;
            return [action, { calls: calls.length, reason, stored }];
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
    let asked = 0;
    const collect = async (name: string): Promise<void> => {
      asked += 1;
      await play(name, { kind: 'engine-once', request: engineRequest(asked, { command: 'collect-fresh-quota' }) }, AT);
    };
    const meet = async (store: string): Promise<void> => {
      for (const [reader, action] of Object.entries(READERS)) {
        await play(`${store}-${reader}`, action, AT);
      }
      const writer = `${store}-writer`;
      if (WRITERS.includes(writer)) {
        await collect(writer);
      }
    };
    await collect('made');
    for (const store of NAMES) {
      await write({ [STORE]: { content: STORES[store]?.toString('base64') ?? '', encoding: 'base64' } });
      await meet(store);
    }
  },
};
