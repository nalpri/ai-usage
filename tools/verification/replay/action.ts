import type { JsonValue } from '../digest';
import type { Clock } from '../sandbox/environment';
import { type FileRecord, isLog } from './files';

export interface HttpRequest {
  readonly body?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly method: 'DELETE' | 'GET' | 'POST';
  readonly path: string;
}

/**
 * A moment at which an implementation can be killed. Its writer then holds an open transaction:
 * - `quota-import`: the observations, the events and the cursors of the first batch that has cursors are written;
 * - `publication`: the new revision is written and named current.
 *
 * It says so first, in one line of standard error: `interrupted at <point>, transaction open: <true or false>`.
 */
export type InterruptionPoint = 'publication' | 'quota-import';

export interface ProcedureCall {
  /**
   * The fields of the input that repeat what an earlier answer said, those of a nested one as `query.cursor`. The
   * scenario decides all the others.
   */
  readonly answered?: readonly string[];
  readonly input: { readonly [key: string]: JsonValue };
  readonly procedure: string;
}

/** One thing done to an implementation, named by what it does and not by how the implementation does it. */
export type SingleAction =
  /** One command-line invocation. `besideEngine` gives it an engine to find and counts its attempts to reach it. */
  | { readonly arguments: readonly string[]; readonly besideEngine?: true; readonly kind: 'cli' }
  /** One engine command in a process of its own, given as the raw text it receives. It may be killed on the way. */
  | { readonly interruptedAt?: InterruptionPoint; readonly kind: 'engine-once'; readonly request: string }
  /** Requests to a serving engine's private endpoint. */
  | { readonly kind: 'engine-http'; readonly requests: readonly HttpRequest[] }
  /** Questions the pages ask, by the name and the input of each. How they travel is the adapter's affair. */
  | { readonly calls: readonly ProcedureCall[]; readonly kind: 'procedures' }
  /** Requests to the production web server, for what only HTTP can say. `besideEngine` runs a real engine too. */
  | { readonly besideEngine?: true; readonly kind: 'web'; readonly requests: readonly HttpRequest[] }
  /** Observations handed to the store writer with the key of the event each came from. */
  | { readonly events: readonly JsonValue[]; readonly importedAt: string; readonly kind: 'import-quota' }
  /** The drawing the Quotas page computes from a history answer, which may be a sampled or an incomplete one. */
  | { readonly kind: 'plot'; readonly partial: boolean; readonly points: JsonValue; readonly window: JsonValue };

/** One of several things done as one action. Whether an engine is there is said once, for all of them. */
export type Step = SingleAction & { readonly besideEngine?: never };

/**
 * Several things done as one action, by name: one after the other, or all at once. `besideEngine` gives them one real
 * engine to find, which has nothing left to do before each of them. Their effects are those of the whole action.
 */
export interface StepsAction {
  readonly atOnce?: true;
  readonly besideEngine?: true;
  readonly kind: 'steps';
  readonly steps: Readonly<Record<string, Step>>;
}

export type ProductAction = SingleAction | StepsAction;

/** What an action is made of. */
export const partsOf = (action: Action): readonly Action[] =>
  action.kind === 'steps' ? Object.values(action.steps) : [action];

const WITHOUT_ENGINE: ReadonlySet<Action['kind']> = new Set(['cli', 'plot', 'procedures', 'web']);

/** Whether an action starts no engine. The one that a command line finds beside it is no real one. */
export const isWithoutEngine = (action: Action): boolean =>
  (action.kind === 'cli' || !('besideEngine' in action && action.besideEngine === true)) &&
  partsOf(action).every(({ kind }) => WITHOUT_ENGINE.has(kind));

/** The harness itself reads the logical content of the store. */
export type Action = ProductAction | { readonly kind: 'store' };

/** One start of a fake tool and what it was then asked, in order. */
export interface Conversation {
  readonly arguments: readonly string[];
  readonly requests: readonly { readonly method: string; readonly parameters: JsonValue }[];
  readonly tool: string;
}

/** The store once an action is over. */
export interface StoreState {
  readonly exists: boolean;
  /** What SQLite says of its pages, or `null` without a store. */
  readonly integrity: string | null;
  /** Whether its files, and those of the caches beside it, are plain ones that only their owner can open. */
  readonly isPrivate: boolean;
  readonly userVersion: number | null;
}

export interface ActionRecord {
  /**
   * What the fake tools received while it ran. A set: an application may talk to several at once, and which one is
   * faster is not a fact about it.
   */
  readonly calls: readonly Conversation[];
  readonly clock: Clock;
  /** Files below the working directory that it left different. The store has a description of its own. */
  readonly files: readonly FileRecord[];
  /** Processes it left running behind it. They are ended before the next one. */
  readonly leftRunning: number;
  readonly name: string;
  readonly result: JsonValue;
  /**
   * Whether an action that starts no engine and changes no row left other bytes in the store or its log. An engine may
   * tidy both. A command that collects or renames writes rows, which `stored` tells.
   */
  readonly rewrittenByReader: boolean;
  readonly store: StoreState;
  /** Whether the rows or the schema of the store differ from before. Its pages and its write-ahead log may. */
  readonly stored: 'changed' | 'unchanged';
  /** All that the store holds, where the action changed it or reads it. */
  readonly written?: JsonValue;
}

/** Everything observed of one implementation in one scenario. */
export interface Observation {
  readonly actions: readonly ActionRecord[];
  /** Operations of the inventory it asked for, and what it read of the store. */
  readonly exercised: readonly string[];
  readonly fixtureSha256: string;
  /** Of what the scenario asked and added on the way, and of the time zone. What an answer decided is not in it. */
  readonly inputsSha256: string;
  readonly scenario: string;
}

/** The record of a named action. A missing one is an error of the harness, not an observation. */
export const recordOf = ({ actions, scenario }: Observation, name: string): ActionRecord => {
  const record = actions.find((action) => action.name === name);
  if (record === undefined) {
    throw new Error(`Scenario ${scenario} has no action ${name}.`);
  }
  return record;
};

/** The value at a path, or nothing when the path leads nowhere. */
export const valueAt = (value: JsonValue, keys: readonly (number | string)[]): JsonValue | undefined => {
  let current: JsonValue | undefined = value;
  for (const key of keys) {
    current =
      typeof current === 'object' && current !== null
        ? (current as Readonly<Record<number | string, JsonValue>>)[key]
        : undefined;
  }
  return current;
};

export interface Effects {
  readonly calls: number;
  readonly files: readonly { readonly change: string; readonly path: string }[];
  readonly leftRunning: number;
  readonly stored: 'changed' | 'unchanged';
  readonly [key: string]: JsonValue;
}

export const NO_EFFECTS: Effects = { calls: 0, files: [], leftRunning: 0, stored: 'unchanged' };

/** What an action changed outside itself, the application's log aside. */
export const effectsOf = ({ calls, files, leftRunning, stored }: ActionRecord): Effects => ({
  calls: calls.length,
  files: files.filter((file) => !isLog(file)).map(({ change, path }) => ({ change, path })),
  leftRunning,
  stored,
});
