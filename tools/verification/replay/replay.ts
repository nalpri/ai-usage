import path from 'node:path';
import { canonicalJson, digestJson, type JsonValue } from '../digest';
import { VerificationRefusal } from '../refusal';
import { type Clock, DEFAULT_LAYOUT, INNER, type Layout, TRANSPILER_CACHE } from '../sandbox/environment';
import { decodeFixture, type Fixture } from '../sandbox/fixture';
import type { ProductTree } from '../sandbox/namespace';
import { type Sandbox, withSandbox } from '../sandbox/sandbox';
import { captureManifest, type Manifest, manifestChanges } from '../sandbox/world';
import type { Action, ActionRecord, Observation } from './action';
import type { Adapter } from './adapter';
import { conversationsOf } from './conversations';
import { identifiersIn, labelOpaqueIdentifiers, sortRows } from './opaque';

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
  readonly layout?: Layout;
  /** Host directory created for this replay alone. */
  readonly root: string;
  readonly timeZone?: string;
  readonly tree: ProductTree;
}

/** The harness's own files below the working directory. */
const isHarnessFile = (relativePath: string): boolean => relativePath === TRANSPILER_CACHE;

const isRecord = (value: JsonValue): value is { readonly [key: string]: JsonValue } =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const withSortedTables = (dump: JsonValue): JsonValue => {
  if (!(isRecord(dump) && isRecord(dump.tables ?? null))) {
    return dump;
  }
  const tables = Object.entries(dump.tables as Record<string, readonly JsonValue[]>);
  return { ...dump, tables: Object.fromEntries(tables.map(([name, rows]) => [name, sortRows(rows)])) };
};

/** Where the application keeps files of its own, relative to the home directory. A fixture may seed some of them. */
const APPLICATION_STATE = '.config/ai-usage/';

/** Files other tools wrote must reach the end as they were: an application reads its sources and never edits them. */
const assertSourcesIntact = (written: Manifest, current: Manifest): void => {
  const touched = [...written].filter(([file, description]) => current.get(file) !== description);
  if (touched.length > 0) {
    throw new VerificationRefusal('replay.fixture-modified', `${touched.length} fixture files were modified.`);
  }
};

const record = async (
  sandbox: Sandbox,
  scenario: Scenario,
  { adapter, timeZone = 'UTC' }: ReplayOptions,
  homeBelowWork: string,
): Promise<{ readonly actions: readonly ActionRecord[]; readonly declared: readonly string[] }> => {
  const { work } = sandbox.world;
  const manifest = (): Promise<Manifest> => captureManifest(work, isHarnessFile);
  const actions: ActionRecord[] = [];
  let before = await manifest();
  const sources = new Map(before);
  const declared = new Set(identifiersIn(scenario.fixture as unknown as JsonValue));
  await scenario.perform({
    play: async (name, action, at) => {
      if (actions.some((earlier) => earlier.name === name)) {
        throw new VerificationRefusal('replay.duplicate-action', `${scenario.id} performs ${name} twice.`);
      }
      const clock: Clock = { at, mode: 'frozen' };
      const callsBefore = sandbox.calls().length;
      const outcome = await adapter.perform(sandbox, action, { clock, timeZone });
      const after = await manifest();
      const result = action.kind === 'store' ? withSortedTables(outcome) : outcome;
      const calls = conversationsOf(sandbox.calls().slice(callsBefore));
      actions.push({ calls, clock, files: manifestChanges(before, after), name, result });
      before = after;
      return result;
    },
    write: async (files) => {
      for (const identifier of identifiersIn(files as unknown as JsonValue)) {
        declared.add(identifier);
      }
      const placed = Object.entries(files).map(([file, content]) => [path.posix.join(homeBelowWork, file), content]);
      await sandbox.write(Object.fromEntries(placed));
      const after = await manifest();
      for (const { path: changed } of manifestChanges(before, after)) {
        sources.set(changed, after.get(changed) ?? '');
      }
      before = after;
    },
  });
  // Directories are left out: an application may create its own next to a source.
  const ownState = path.posix.join(homeBelowWork, APPLICATION_STATE);
  const written = [...sources].filter(
    ([file, description]) => description.startsWith('file ') && !file.startsWith(ownState),
  );
  assertSourcesIntact(new Map(written), before);
  return { actions, declared: [...declared] };
};

/** Runs one scenario against one implementation in a sandbox of its own. */
export const replay = async (scenario: Scenario, options: ReplayOptions): Promise<Observation> => {
  const declared = decodeFixture(scenario.fixture);
  const fixtureSha256 = digestJson(declared as unknown as JsonValue);
  const layout = options.layout ?? DEFAULT_LAYOUT;
  const homeBelowWork = path.posix.relative(INNER.work, layout.home);
  const files = Object.entries(declared.files).map(([file, content]) => [
    path.posix.join(homeBelowWork, file),
    content,
  ]);
  const fixture = { ...declared, files: Object.fromEntries(files) };
  const { actions, declared: identifiers } = await withSandbox(
    { fixture, layout, root: options.root, tree: options.tree },
    (sandbox) => record(sandbox, scenario, options, homeBelowWork),
  );
  if (actions.length === 0) {
    throw new VerificationRefusal('replay.no-action', `${scenario.id} performed nothing.`);
  }
  if (digestJson(scenario.fixture as unknown as JsonValue) !== fixtureSha256) {
    throw new VerificationRefusal('replay.fixture-modified', `The declaration of ${scenario.id} changed.`);
  }
  const labelled = labelOpaqueIdentifiers(
    JSON.parse(canonicalJson(actions as unknown as JsonValue)) as JsonValue,
    new Set(identifiers),
  );
  return { actions: labelled as unknown as ActionRecord[], fixtureSha256, scenario: scenario.id };
};
