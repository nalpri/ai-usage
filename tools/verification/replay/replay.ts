import path from 'node:path';
import { withDeadline } from '../deadline';
import { byCodeUnit, canonicalJson, digestJson, type JsonValue } from '../digest';
import { VerificationRefusal } from '../refusal';
import { type Clock, INNER, INTERRUPTED_LOG, TRANSPILER_CACHE } from '../sandbox/environment';
import { decodeFixture, type Fixture } from '../sandbox/fixture';
import type { HostTools } from '../sandbox/host-tools';
import type { ProductTree } from '../sandbox/namespace';
import { type Sandbox, withSandbox } from '../sandbox/sandbox';
import { captureTree, manifestChanges } from '../sandbox/world';
import {
  type Action,
  type ActionRecord,
  type InterruptionPoint,
  type Observation,
  type ProcedureCall,
  partsOf,
} from './action';
import type { Adapter, Places } from './adapter';
import { withInterruption } from './alterations';
import { begunReviews } from './begun-reviews';
import { type Companion, type CompanionProgram, type Companions, companionsIn } from './companions';
import { listenFor, overheard } from './confidential';
import { conversationsOf } from './conversations';
import { withoutDiskOrder } from './disk-order';
import { operationsAskedFor, storeObjectsRead } from './exercised';
import { storedFiles } from './file-identity';
import {
  type ChangedFiles,
  type FileRecord,
  fileRecords,
  isIndexOfLog,
  isStorePrivate,
  placeOf,
  sortedByPlace,
} from './files';
import { configurationFiles, INSTALLATION } from './installation';
import { measuredDurations } from './measured-durations';
import { createLabeller, identifiersIn } from './opaque';
import { atPlaces, fileBelowWork, labelPlaces } from './places';
import { namePreviewProofs } from './preview-proofs';
import { nameStartedTools, type StartedTools, startedTools } from './process-numbers';
import { nameSelectionDigests } from './selection-digests';
import { withEarlierAnswers } from './steps';
import { decidedOf, labelContent, readContent, type StoreDump } from './store-content';
import { saysSlowWrite } from './telemetry';

export interface Player {
  /** Gives the installation another configuration, as its owner would between two actions. */
  readonly configure: (configuration: JsonValue) => Promise<void>;
  /**
   * Performs one action at one instant and records what came of it under a name unique in the scenario. `<home>` and
   * `<installation>` in it are those of the implementation.
   */
  readonly play: (name: string, action: Action, at: string) => Promise<JsonValue>;
  /** Takes files away, as a coding tool would between two actions. One that the application took away is gone already. */
  readonly remove: (files: readonly string[]) => Promise<void>;
  /**
   * Starts a program that works on its own files, as a coding tool does, and waits until it has done what `request` asks.
   * It then stays beside every action until the scenario ends it. `<home>` in the request is that of the implementation.
   */
  readonly start: (program: CompanionProgram, request: JsonValue) => Promise<Companion>;
  /** Adds files as a fixture has them, as a coding tool would between two actions. */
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
  /** Sources that a command makes the application collect. Nothing the command says names them. */
  readonly collects?: readonly `collection.source/${string}`[];
  /** Values that nobody may be told: each action is searched for them, in what it says, logs and writes. */
  readonly confidential?: readonly string[];
  /**
   * What the installation is configured to do, whichever way an implementation reads it. The installation then has a
   * directory of its own, which the application may write to. Without one it is the product's, with what that says.
   */
  readonly configuration?: JsonValue;
  /** File paths are relative to the home directory, or start with `<installation>`. Their content may name both. */
  readonly fixture: Fixture;
  readonly id: string;
  /** The points at which it kills the application. */
  readonly interruptions?: readonly InterruptionPoint[];
  readonly perform: (player: Player) => Promise<void>;
  /** Facts that only a port is held to: what was decided to differ. The reference itself misses each of them. */
  readonly portCases?: readonly Case[];
  /**
   * What an action leaves to chance, by design of the reference, and is then not compared: a `table`, one
   * `table.column`, such as the digest of what is drawn at random, or `EARLIER_REVISIONS`.
   */
  readonly undecided?: Readonly<Record<string, readonly string[]>>;
}

export interface ReplayOptions {
  readonly adapter: Adapter;
  /** Those of the host, unless the implementation needs a sandbox that holds more. */
  readonly hostTools?: HostTools;
  /** Host directory created for this replay alone. */
  readonly root: string;
  readonly timeoutMs?: number;
  readonly timeZone?: string;
  readonly tree: ProductTree;
}

/** What a file that nobody restricts lets others do. Programs inherit it, so the host would decide it. */
const UMASK = 0o022;
/** The replays under way in this process, which has one mask for all of them, and the mask it had before. */
const masked = { before: UMASK, replays: 0 };

/** Runs `work` with the mask of a replay. The process has its own again once none is under way, however it ended. */
const withReplayMask = async <Value>(work: () => Promise<Value>): Promise<Value> => {
  if (masked.replays === 0) {
    masked.before = process.umask(UMASK);
  }
  masked.replays += 1;
  try {
    return await work();
  } finally {
    masked.replays -= 1;
    if (masked.replays === 0) {
      process.umask(masked.before);
    }
  }
};

const STORE_TIMEOUT_MS = 30_000;
const STORE_LIMIT_BYTES = 256 * 1024 * 1024;

/** Past this, one replay is given up. It does not depend on how many others a check makes. */
export const REPLAY_TIMEOUT_MS = 120_000;
const EXPIRED = Symbol('expired');

/** The harness's own files below the working directory. */
const isHarnessFile = (relativePath: string): boolean =>
  relativePath === TRANSPILER_CACHE || relativePath === INTERRUPTED_LOG;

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
  return nameSelectionDigests(readContent(JSON.parse(stdout) as StoreDump));
};

/** An action as it was seen. The content of the store stays apart until its identifiers are named. */
interface Seen {
  readonly content?: StoreDump;
  readonly record: Omit<ActionRecord, 'written'>;
}

type Fields = ProcedureCall['input'];

const isFields = (value: JsonValue | undefined): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The fields without the one that a path leads to. */
const withoutField = (fields: Fields, [name = '', ...deeper]: readonly string[]): Fields => {
  const { [name]: value, ...rest } = fields;
  if (deeper.length === 0) {
    return rest;
  }
  return isFields(value) ? { ...fields, [name]: withoutField(value, deeper) } : fields;
};

const askedByScenario = ({ answered = [], input, procedure }: ProcedureCall): JsonValue => ({
  answered,
  input: answered.reduce((fields, field) => withoutField(fields, field.split('.')), input),
  procedure,
});

/** The part of an action that the scenario alone decides. The rest may differ as the answers did. */
export const inputOf = (action: Action): JsonValue => {
  switch (action.kind) {
    case 'plot':
      return { kind: action.kind, window: action.window };
    case 'procedures':
      return { calls: action.calls.map(askedByScenario), kind: action.kind };
    case 'steps': {
      const steps = Object.entries(action.steps).map(([name, step]) => [name, inputOf(step)] as const);
      // One after the other, their order is part of what is asked. The keys of an object have none in a digest.
      return { ...action, steps: action.atOnce === true ? Object.fromEntries(steps) : steps };
    }
    default:
      return action as unknown as JsonValue;
  }
};

/** A point nobody prepared would leave the application running to its end, and the scenario testing nothing. */
export const assertInterruptible = (
  { id, interruptions = [] }: Pick<Scenario, 'id' | 'interruptions'>,
  action: Action,
): void => {
  for (const part of partsOf(action)) {
    const point = part.kind === 'engine-once' ? part.interruptedAt : undefined;
    if (point !== undefined && !interruptions.includes(point)) {
      throw new VerificationRefusal(
        'replay.undeclared-interruption',
        `${id} does not declare that it kills at ${point}.`,
      );
    }
  }
};

/** Commands that never start an engine, and options that keep any command from it. */
const READING_COMMANDS: ReadonlySet<string> = new Set(['delegation', 'machine', 'work']);
const READING_OPTIONS = ['--history', '--stored'];

const onlyReads = ([command = '', ...rest]: readonly string[]): boolean =>
  READING_COMMANDS.has(command) || READING_OPTIONS.some((option) => command === option || rest.includes(option));

/**
 * An engine writes the store, and so does the seam that hands it quota events. A command may start an engine of its own,
 * unless it finds one or only reads what is stored. Everything else only ever reads.
 */
const mayWrite = (action: Action): boolean => {
  switch (action.kind) {
    case 'cli':
      return !(action.besideEngine === true || onlyReads(action.arguments));
    case 'engine-http':
    case 'engine-once':
    case 'import-quota':
      return true;
    case 'steps':
      return action.besideEngine === true || partsOf(action).some(mayWrite);
    case 'web':
      return action.besideEngine === true;
    default:
      return false;
  }
};

/** What a process that is ending is given before it counts as one that goes on. */
const GOES_ON_AFTER_MS = 1000;
const REMOVE_TIMEOUT_MS = 15_000;

/**
 * How many processes an action leaves running. They are ended, unless the next action is to meet them: its scenario then
 * knows that they change nothing more.
 */
const leftRunningAfter = (companions: Companions, action: Action): Promise<number> =>
  action.kind !== 'steps' || action.leavesRunning === undefined
    ? companions.endLeftovers()
    : companions.othersAfter(GOES_ON_AFTER_MS);

const removeFiles = async (sandbox: Sandbox, files: readonly string[]): Promise<void> => {
  const { ending, exitCode, stderr } = await sandbox.run({
    command: [INNER.bun, `${INNER.verifier}/remove-files.ts`],
    stdin: JSON.stringify(files),
    timeoutMs: REMOVE_TIMEOUT_MS,
  });
  if (ending !== 'exited' || exitCode !== 0) {
    throw new VerificationRefusal('fixture.remove-failed', 'The sandbox could not remove its files.', {
      detail: stderr,
    });
  }
};

/** The files of the store count where nobody may have written them, or where they are left without a database. */
export const filesToTell = (
  action: Action,
  hasStored: boolean,
  { files, ofReader, orphans }: ChangedFiles,
): FileRecord[] =>
  // A store that holds something else afterwards is told by what it holds.
  sortedByPlace([...files, ...(mayWrite(action) || hasStored || orphans.length > 0 ? orphans : ofReader)]);

interface Recording {
  readonly actions: readonly Seen[];
  readonly declared: ReadonlySet<string>;
  readonly exercised: ReadonlySet<string>;
  readonly inputs: readonly JsonValue[];
  readonly slowLogs: ReadonlySet<string>;
  readonly tools: StartedTools;
}

const record = async (
  sandbox: Sandbox,
  scenario: Scenario,
  { adapter, timeZone = 'UTC' }: ReplayOptions,
): Promise<Recording> => {
  const { places } = adapter;
  const { work } = sandbox.world;
  const { configuration } = scenario;
  const sources = new Set(Object.keys(scenario.fixture.files).map((file) => fileBelowWork(file, places)));
  const pointedTo = storedFiles(places);
  const look = async () => {
    const tree = await captureTree(work, isHarnessFile);
    pointedTo.seen(tree.identities);
    return tree;
  };
  const companions = companionsIn(sandbox);
  const actions: Seen[] = [];
  const results: Record<string, JsonValue> = {};
  const inputs: JsonValue[] = [{ timeZone }];
  const declared = new Set(identifiersIn(scenario.fixture as unknown as JsonValue));
  const observed = new Set<string>();
  const exercised = new Set<string>(scenario.collects ?? []);
  const slowLogs = new Set<string>();
  // An identifier the scenario brings in is data, unless it repeats one the application drew.
  const declare = (value: JsonValue): void => {
    for (const identifier of identifiersIn(value)) {
      if (!observed.has(identifier)) {
        declared.add(identifier);
      }
    }
  };
  const configure = async (configured: JsonValue): Promise<void> => {
    declare(configured);
    inputs.push({ configuration: configured });
    const files = configurationFiles(adapter.configuration(atPlaces(configured, places)));
    await sandbox.write(files);
    for (const file of Object.keys(files)) {
      sources.add(file);
    }
  };
  if (configuration !== undefined) {
    await configure(configuration);
  }
  const lookIntoStore = async () => {
    const held = await readStore(sandbox, places);
    return { held, told: pointedTo.named(held) };
  };
  let before = await look();
  let stored = await lookIntoStore();
  await scenario.perform({
    configure: async (configured) => {
      if (configuration === undefined) {
        throw new VerificationRefusal('replay.no-installation', `${scenario.id} declares no configuration to change.`);
      }
      await configure(configured);
      before = await look();
    },
    play: async (name, action, at) => {
      if (actions.some((earlier) => earlier.record.name === name)) {
        throw new VerificationRefusal('replay.duplicate-action', `${scenario.id} performs ${name} twice.`);
      }
      assertInterruptible(scenario, action);
      declare(action as unknown as JsonValue);
      inputs.push(inputOf(action));
      for (const operation of operationsAskedFor(action)) {
        exercised.add(operation);
      }
      const clock: Clock = { at, mode: 'frozen' };
      const callsBefore = sandbox.calls().length;
      const isStore = action.kind === 'store';
      const installation = configuration === undefined ? {} : { installation: INSTALLATION };
      const moment = { action: name, clock, ...installation, timeZone };
      const heard = overheard(sandbox, ({ stderr, stdout }) => {
        if (saysSlowWrite(stderr) || saysSlowWrite(stdout)) {
          slowLogs.add(name);
        }
      });
      const listening = listenFor(heard, scenario.confidential);
      const outcome = isStore
        ? null
        : await adapter.perform(listening.sandbox, atPlaces(withEarlierAnswers(action, results), places), moment);
      results[name] = outcome;
      // Before anything is read from the host: nothing may move the files meanwhile.
      const leftRunning = await leftRunningAfter(companions, action);
      const after = await look();
      const touched = [...sources].filter((file) => before.modified.get(file) !== after.modified.get(file));
      const states = { after: after.manifest, before: before.manifest, touched };
      const changed = await fileRecords(work, states, places);
      // The files that it points to may have come and gone meanwhile, which changes nothing in the store.
      const latest = changed.touchesStore ? await lookIntoStore() : stored;
      const hasStored = canonicalJson(latest.held) !== canonicalJson(stored.held);
      const { exists, integrity = null, userVersion = null } = latest.told;
      actions.push({
        ...(isStore || hasStored ? { content: latest.told } : {}),
        record: {
          ...(await listening.betrayed(work, states, places)),
          calls: conversationsOf(sandbox.calls().slice(callsBefore)),
          clock,
          files: filesToTell(action, hasStored, changed),
          leftRunning,
          name,
          result: pointedTo.answered(outcome),
          store: { exists, integrity, isPrivate: isStorePrivate(after.manifest, places), userVersion },
          stored: hasStored ? 'changed' : 'unchanged',
        },
      });
      for (const identifier of identifiersIn([outcome, latest.told as unknown as JsonValue])) {
        observed.add(identifier);
      }
      for (const object of storeObjectsRead(latest.told)) {
        exercised.add(object);
      }
      stored = latest;
      before = after;
      return outcome;
    },
    remove: async (files) => {
      inputs.push({ removed: files });
      await removeFiles(
        sandbox,
        files.map((file) => fileBelowWork(file, places)),
      );
      before = await look();
    },
    start: async (program, request) => {
      declare(request);
      inputs.push({ program, request });
      const { close, kill } = await companions.start(program, atPlaces(request, places));
      const after = await look();
      for (const { path: file } of manifestChanges(before.manifest, after.manifest)) {
        // What it writes is a source as well. A reader may write to the index of a log.
        if (after.manifest.get(file)?.startsWith('file ') && !isIndexOfLog(placeOf(file, places))) {
          sources.add(file);
        }
      }
      before = after;
      const ending = (name: string, end: () => Promise<void>) => async (): Promise<void> => {
        inputs.push({ [name]: program });
        await end();
        before = await look();
      };
      return { close: ending('closed', close), kill: ending('killed', kill) };
    },
    write: async (files) => {
      declare(files as unknown as JsonValue);
      inputs.push(files as unknown as JsonValue);
      const placed = Object.entries(files).map(([file, content]) => [fileBelowWork(file, places), content] as const);
      await sandbox.write(atPlaces(Object.fromEntries(placed), places));
      for (const [file] of placed) {
        sources.add(file);
      }
      before = await look();
      // What the application then makes of a store that was put in its place is told from that store, and not from none.
      if (Object.keys(files).some((file) => file.startsWith(`${APPLICATION_STATE}usage-store.sqlite`))) {
        stored = await lookIntoStore();
      }
    },
  });
  if (companions.running() > 0) {
    throw new VerificationRefusal('replay.program-goes-on', `${scenario.id} ends with a program that it started.`);
  }
  return { actions, declared, exercised, inputs, slowLogs, tools: startedTools(sandbox.calls()) };
};

/** The records in order, with everything the harness assigned or the application drew at random named. */
const labelled = ({ actions, declared, tools }: Recording, scenario: Scenario, places: Places): ActionRecord[] => {
  const labeller = createLabeller(declared);
  const nameBegun = begunReviews();
  const nameDurations = measuredDurations();
  const named = (value: JsonValue): JsonValue =>
    labelPlaces(nameStartedTools(nameDurations(nameBegun(value)), tools), places);
  const label = <Value>(value: Value): Value =>
    labeller.label(named(value as unknown as JsonValue)) as unknown as Value;
  return actions.map(({ content, record: { result, ...rest } }) => {
    const observation = { ...label(rest), result: label(namePreviewProofs(withoutDiskOrder(result))) };
    if (content === undefined) {
      return observation;
    }
    const undecided = scenario.undecided?.[rest.name] ?? [];
    const { tables = {}, ...described } = named(content as unknown as JsonValue) as unknown as StoreDump;
    return { ...observation, written: labelContent({ ...described, tables: decidedOf(tables, undecided) }, labeller) };
  });
};

const performReplay = async (scenario: Scenario, options: ReplayOptions): Promise<Observation> => {
  const declared = decodeFixture(scenario.fixture);
  const fixtureSha256 = digestJson(declared as unknown as JsonValue);
  const { places } = options.adapter;
  const files = Object.entries(declared.files).map(([file, content]) => [fileBelowWork(file, places), content]);
  const links = Object.entries(declared.links ?? {}).map(([name, place]) => [
    fileBelowWork(name, places),
    'to' in place ? place : { sameFileAs: fileBelowWork(place.sameFileAs, places) },
  ]);
  const fixture = {
    ...declared,
    files: atPlaces(Object.fromEntries(files), places),
    ...(links.length === 0 ? {} : { links: atPlaces(Object.fromEntries(links), places) }),
  };
  let { tree } = options;
  for (const point of scenario.interruptions ?? []) {
    tree = await withInterruption(tree, options.adapter.interruptions[point]);
  }
  const { hostTools, root, timeoutMs = REPLAY_TIMEOUT_MS } = options;
  const sandboxed = { fixture, layout: places, root, tree, ...(hostTools === undefined ? {} : { hostTools }) };
  const recording = await withSandbox(sandboxed, async (sandbox) => {
    const recorded = await withDeadline(record(sandbox, scenario, options), timeoutMs, EXPIRED);
    if (recorded === EXPIRED) {
      throw new VerificationRefusal('harness.replay-timeout', `${scenario.id} did not end in ${timeoutMs / 1000} s.`);
    }
    return recorded;
  });
  const performed = new Set(recording.actions.map(({ record: { name } }) => name));
  const unknown = Object.keys(scenario.undecided ?? {}).find((name) => !performed.has(name));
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
    exercised: [...recording.exercised].sort(byCodeUnit),
    fixtureSha256,
    inputsSha256: digestJson(recording.inputs),
    scenario: scenario.id,
    slowLogs: [...recording.slowLogs],
  };
};

/**
 * Runs one scenario against one implementation in a sandbox of its own. One that does not end is given up by its name,
 * and whoever asked for it hears so once its sandbox is closed, with every process and file of it gone.
 */
export const replay = (scenario: Scenario, options: ReplayOptions): Promise<Observation> =>
  withReplayMask(() => performReplay(scenario, options));
