import path from 'node:path';
import { canonicalJson, digestJson, type JsonValue } from '../digest';
import { VerificationRefusal } from '../refusal';
import { type Clock, INNER, TRANSPILER_CACHE } from '../sandbox/environment';
import { decodeFixture, type Fixture } from '../sandbox/fixture';
import type { ProductTree } from '../sandbox/namespace';
import { type Sandbox, withSandbox } from '../sandbox/sandbox';
import { captureTree } from '../sandbox/world';
import type { Action, ActionRecord, Observation } from './action';
import type { Adapter, Places } from './adapter';
import { conversationsOf } from './conversations';
import { fileRecords, isStorePrivate } from './files';
import { createLabeller, identifiersIn } from './opaque';
import { labelPlaces } from './places';
import { labelContent, readContent, type StoreDump } from './store-content';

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
  /** Actions that leave the store to chance, by design of the reference. What they wrote is then not compared. */
  readonly undecided?: readonly string[];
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

/** Where the application keeps files of its own, relative to the home directory. A fixture may seed some of them. */
const APPLICATION_STATE = '.config/ai-usage/';

/** The store as SQL sees it. Nothing of the application runs meanwhile. */
const readStore = async (sandbox: Sandbox, places: Places): Promise<StoreDump> => {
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
  return readContent(JSON.parse(stdout) as StoreDump);
};

/** An action as it was seen. The content of the store stays apart until its identifiers are named. */
interface Seen {
  readonly content?: StoreDump;
  readonly record: Omit<ActionRecord, 'written'>;
}

/** The part of an action that the scenario alone decides. A question may name what an earlier answer said. */
const inputOf = (action: Action): JsonValue => {
  switch (action.kind) {
    case 'plot':
      return { kind: action.kind, partial: action.partial };
    case 'procedures':
      return { kind: action.kind, procedures: action.calls.map(({ procedure }) => procedure) };
    default:
      return action as unknown as JsonValue;
  }
};

interface Recording {
  readonly actions: readonly Seen[];
  readonly declared: ReadonlySet<string>;
  readonly inputs: readonly JsonValue[];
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
  const look = () => captureTree(work, isHarnessFile);
  const actions: Seen[] = [];
  const inputs: JsonValue[] = [{ timeZone }];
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
      inputs.push(inputOf(action));
      const clock: Clock = { at, mode: 'frozen' };
      const callsBefore = sandbox.calls().length;
      const isStore = action.kind === 'store';
      const moment = { action: name, clock, timeZone };
      const outcome = isStore ? null : await adapter.perform(sandbox, action, moment);
      // Before anything is read from the host: nothing may move the files meanwhile.
      const leftRunning = await sandbox.endLeftovers();
      const after = await look();
      const touched = [...sources].filter((file) => before.modified.get(file) !== after.modified.get(file));
      const states = { after: after.manifest, before: before.manifest, touched };
      const { files, mayHaveStored } = await fileRecords(work, states, places);
      const latest = mayHaveStored ? await readStore(sandbox, places) : stored;
      const hasStored = canonicalJson(latest) !== canonicalJson(stored);
      const { exists, integrity = null, userVersion = null } = latest;
      actions.push({
        ...(isStore || hasStored ? { content: latest } : {}),
        record: {
          calls: conversationsOf(sandbox.calls().slice(callsBefore)),
          clock,
          files,
          leftRunning,
          name,
          result: outcome,
          store: { exists, integrity, isPrivate: isStorePrivate(after.manifest, places), userVersion },
          stored: hasStored ? 'changed' : 'unchanged',
        },
      });
      for (const identifier of identifiersIn([outcome, latest as unknown as JsonValue])) {
        observed.add(identifier);
      }
      stored = latest;
      before = after;
      return outcome;
    },
    write: async (files) => {
      declare(files as unknown as JsonValue);
      inputs.push(files as unknown as JsonValue);
      const placed = Object.entries(files).map(([file, content]) => [belowHome(file), content] as const);
      await sandbox.write(Object.fromEntries(placed));
      for (const [file] of placed) {
        sources.add(file);
      }
      before = await look();
    },
  });
  return { actions, declared, inputs };
};

/** The records in order, with everything the harness assigned or the application drew at random named. */
const labelled = ({ actions, declared }: Recording, scenario: Scenario, places: Places): ActionRecord[] => {
  const labeller = createLabeller(declared);
  const label = <Value>(value: Value): Value =>
    labeller.label(labelPlaces(value as unknown as JsonValue, places)) as unknown as Value;
  return actions.map(({ content, record: { result, ...rest } }) => {
    const observation = { ...label(rest), result: label(result) };
    if (content === undefined) {
      return observation;
    }
    return scenario.undecided?.includes(rest.name)
      ? { ...observation, written: '<undecided>' }
      : {
          ...observation,
          written: labelContent(labelPlaces(content as unknown as JsonValue, places) as unknown as StoreDump, labeller),
        };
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
  const performed = new Set(recording.actions.map(({ record: { name } }) => name));
  const unknown = scenario.undecided?.find((name) => !performed.has(name));
  if (unknown !== undefined) {
    throw new VerificationRefusal('replay.unknown-action', `${scenario.id} never performs ${unknown}.`);
  }
  if (recording.actions.length === 0) {
    throw new VerificationRefusal('replay.no-action', `${scenario.id} performed nothing.`);
  }
  if (digestJson(scenario.fixture as unknown as JsonValue) !== fixtureSha256) {
    throw new VerificationRefusal('replay.fixture-modified', `The declaration of ${scenario.id} changed.`);
  }
  return {
    actions: labelled(recording, scenario, places),
    fixtureSha256,
    inputsSha256: digestJson(recording.inputs),
    scenario: scenario.id,
  };
};
