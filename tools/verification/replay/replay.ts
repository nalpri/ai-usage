import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { byCodeUnit, canonicalJson, digestJson, type JsonValue } from '../digest';
import { VerificationRefusal } from '../refusal';
import { type Clock, INNER, TRANSPILER_CACHE } from '../sandbox/environment';
import { decodeFixture, type Fixture } from '../sandbox/fixture';
import type { ProductTree } from '../sandbox/namespace';
import { type Sandbox, withSandbox } from '../sandbox/sandbox';
import { captureManifest } from '../sandbox/world';
import type { Action, ActionRecord, Observation } from './action';
import type { Adapter, Places } from './adapter';
import { conversationsOf } from './conversations';
import { fileRecords } from './files';
import { createLabeller, identifiersIn } from './opaque';
import { labelPlaces } from './places';

export interface Player {
  /** Performs one action at one instant and records what came of it under a name unique in the scenario. */
  readonly play: (name: string, action: Action, at: string) => Promise<JsonValue>;
  /** Adds synthetic history below the home directory, as a coding tool would between two actions. */
  readonly write: (files: Fixture['files']) => Promise<void>;
}

/** One expected fact of a scenario: a projection of what was observed, and the value the harness holds it to. */
export interface Case {
  readonly expected: JsonValue;
  /** Stable: a difference is reported under it. */
  readonly id: string;
  readonly project: (observation: Observation) => JsonValue;
}

export interface Scenario {
  readonly cases: readonly Case[];
  /** File paths are relative to the home directory. */
  readonly fixture: Fixture;
  readonly id: string;
  readonly perform: (player: Player) => Promise<void>;
}

export interface ReplayOptions {
  readonly adapter: Adapter;
  /** Host directory created for this replay alone. */
  readonly root: string;
  readonly timeZone?: string;
  readonly tree: ProductTree;
}

const STORE_TIMEOUT_MS = 30_000;
const STORE_LIMIT_BYTES = 256 * 1024 * 1024;

/** The harness's own files below the working directory. */
const isHarnessFile = (relativePath: string): boolean => relativePath === TRANSPILER_CACHE;

const isRecord = (value: JsonValue): value is { readonly [key: string]: JsonValue } =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Rows in the order of their text, so that two readings of one content are equal whatever its pages look like. */
const withSortedTables = (dump: JsonValue): JsonValue => {
  if (!(isRecord(dump) && isRecord(dump.tables ?? null))) {
    return dump;
  }
  const tables = Object.entries(dump.tables as Record<string, readonly JsonValue[]>).map(([name, rows]) => {
    const keyed = rows.map((row) => ({ key: canonicalJson(row), row }));
    return [name, keyed.sort((left, right) => byCodeUnit(left.key, right.key)).map(({ row }) => row)];
  });
  return { ...dump, tables: Object.fromEntries(tables) };
};

/** Where the application keeps files of its own, relative to the home directory. A fixture may seed some of them. */
const APPLICATION_STATE = '.config/ai-usage/';

/** The store as SQL sees it. Nothing of the application runs meanwhile. */
const readStore = async (sandbox: Sandbox, places: Places): Promise<JsonValue> => {
  const { ending, exitCode, stderr, stdout } = await sandbox.run({
    command: [
      INNER.bun,
      '--no-env-file',
      `${INNER.verifier}/store-dump.ts`,
      path.posix.join(places.home, APPLICATION_STATE, 'usage-store.sqlite'),
    ],
    outputLimitBytes: STORE_LIMIT_BYTES,
    timeoutMs: STORE_TIMEOUT_MS,
  });
  if (ending !== 'exited' || exitCode !== 0) {
    throw new VerificationRefusal('replay.store-unreadable', 'The harness could not read the store.', {
      detail: stderr,
    });
  }
  return withSortedTables(JSON.parse(stdout) as JsonValue);
};

/** When each of the scenario's own files was last written. An application may recognise a file by that time. */
const modificationTimes = async (work: string, files: ReadonlySet<string>): Promise<ReadonlyMap<string, number>> =>
  new Map(
    await Promise.all(
      [...files].map(async (file): Promise<[string, number]> => {
        const stats = await lstat(path.join(work, file)).catch(() => undefined);
        return [file, stats?.mtimeMs ?? 0];
      }),
    ),
  );

interface Recording {
  readonly actions: readonly { readonly isStore: boolean; readonly record: ActionRecord }[];
  readonly declared: ReadonlySet<string>;
}

const record = async (
  sandbox: Sandbox,
  scenario: Scenario,
  { adapter, timeZone = 'UTC' }: ReplayOptions,
  homeBelowWork: string,
): Promise<Recording> => {
  const { places } = adapter;
  const { work } = sandbox.world;
  const belowHome = (file: string): string => path.posix.join(homeBelowWork, file);
  const sources = new Set(Object.keys(scenario.fixture.files).map(belowHome));
  const look = async () => ({
    manifest: await captureManifest(work, isHarnessFile),
    times: await modificationTimes(work, sources),
  });
  const actions: { isStore: boolean; record: ActionRecord }[] = [];
  const declared = new Set(identifiersIn(scenario.fixture as unknown as JsonValue));
  const observed = new Set<string>();
  // An identifier the scenario brings in is data, unless it repeats one the application drew.
  const declare = (value: JsonValue): void => {
    for (const identifier of identifiersIn(value)) {
      if (!observed.has(identifier)) {
        declared.add(identifier);
      }
    }
  };
  let stored = await readStore(sandbox, places);
  let before = await look();
  await scenario.perform({
    play: async (name, action, at) => {
      if (actions.some((earlier) => earlier.record.name === name)) {
        throw new VerificationRefusal('replay.duplicate-action', `${scenario.id} performs ${name} twice.`);
      }
      declare(action as unknown as JsonValue);
      const clock: Clock = { at, mode: 'frozen' };
      const callsBefore = sandbox.calls().length;
      const isStore = action.kind === 'store';
      const outcome = isStore ? stored : await adapter.perform(sandbox, action, { action: name, clock, timeZone });
      // Before anything is read from the host: nothing may move the files meanwhile.
      const leftRunning = await sandbox.endLeftovers();
      const after = await look();
      const touched = [...sources].filter((file) => before.times.get(file) !== after.times.get(file));
      const states = { after: after.manifest, before: before.manifest, touched };
      const { files, mayHaveStored } = await fileRecords(work, states, places);
      const latest = mayHaveStored ? await readStore(sandbox, places) : stored;
      actions.push({
        isStore,
        record: {
          calls: conversationsOf(sandbox.calls().slice(callsBefore)),
          clock,
          files,
          leftRunning,
          name,
          result: outcome,
          stored: canonicalJson(latest) === canonicalJson(stored) ? 'unchanged' : 'changed',
        },
      });
      for (const identifier of identifiersIn([outcome, latest])) {
        observed.add(identifier);
      }
      stored = latest;
      before = after;
      return outcome;
    },
    write: async (files) => {
      declare(files as unknown as JsonValue);
      const placed = Object.entries(files).map(([file, content]) => [belowHome(file), content] as const);
      await sandbox.write(Object.fromEntries(placed));
      for (const [file] of placed) {
        sources.add(file);
      }
      before = await look();
    },
  });
  return { actions, declared };
};

const isTables = (value: JsonValue | undefined): value is { readonly [key: string]: readonly JsonValue[] } =>
  isRecord(value ?? null);

/** The records in order, with everything the harness assigned or the application drew at random named. */
const labelled = ({ actions, declared }: Recording, places: Places): ActionRecord[] => {
  const labeller = createLabeller(declared);
  const labelStore = (dump: JsonValue): JsonValue => {
    if (!(isRecord(dump) && isTables(dump.tables))) {
      return labeller.label(dump);
    }
    const { tables, ...rest } = dump;
    const names = Object.keys(tables).sort();
    const sorted = names.map((name) => [name, labeller.labelRows(tables[name] ?? [])]);
    return { ...(labeller.label(rest) as typeof rest), tables: Object.fromEntries(sorted) };
  };
  return actions.map(({ isStore, record: action }) => {
    const { result, ...rest } = labelPlaces(action as unknown as JsonValue, places) as unknown as ActionRecord;
    const observation = labeller.label(rest as unknown as JsonValue) as unknown as Omit<ActionRecord, 'result'>;
    return { ...observation, result: isStore ? labelStore(result) : labeller.label(result) };
  });
};

/** Runs one scenario against one implementation in a sandbox of its own. */
export const replay = async (scenario: Scenario, options: ReplayOptions): Promise<Observation> => {
  const declared = decodeFixture(scenario.fixture);
  const fixtureSha256 = digestJson(declared as unknown as JsonValue);
  const { places } = options.adapter;
  const homeBelowWork = path.posix.relative(INNER.work, places.home);
  const files = Object.entries(declared.files).map(([file, content]) => [
    path.posix.join(homeBelowWork, file),
    content,
  ]);
  const fixture = { ...declared, files: Object.fromEntries(files) };
  const recording = await withSandbox({ fixture, layout: places, root: options.root, tree: options.tree }, (sandbox) =>
    record(sandbox, scenario, options, homeBelowWork),
  );
  if (recording.actions.length === 0) {
    throw new VerificationRefusal('replay.no-action', `${scenario.id} performed nothing.`);
  }
  if (digestJson(scenario.fixture as unknown as JsonValue) !== fixtureSha256) {
    throw new VerificationRefusal('replay.fixture-modified', `The declaration of ${scenario.id} changed.`);
  }
  return { actions: labelled(recording, places), fixtureSha256, scenario: scenario.id };
};
