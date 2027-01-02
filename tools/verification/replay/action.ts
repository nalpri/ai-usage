import type { JsonValue } from '../digest';
import type { Clock } from '../sandbox/environment';
import { type FileRecord, isPrivateFile } from './files';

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

/** Messages to the server of tools, one after the other over its standard input. A text is sent as it is. */
export interface ConversationAction {
  /** Added to the environment of the server, as the client that starts it would. */
  readonly env?: Readonly<Record<string, string>>;
  /** Everything is said at once and nothing waited for: the client is gone before it was answered. */
  readonly hangsUp?: true;
  readonly kind: 'mcp';
  readonly messages: readonly JsonValue[];
}

/** One thing done to an implementation, named by what it does and not by how the implementation does it. */
export type SingleAction =
  | ConversationAction
  /** One command-line invocation. `besideEngine` gives it an engine to find and counts its attempts to reach it. */
  | {
      readonly arguments: readonly string[];
      readonly besideEngine?: true;
      /** Added to its environment, as the one that starts it would. */
      readonly env?: Readonly<Record<string, string>>;
      /** What it finds on its standard input, as JSON. */
      readonly input?: JsonValue;
      readonly kind: 'cli';
    }
  /**
   * One engine command in a process of its own, given as the raw text it receives. It may be killed on the way: at a
   * point of its own, or, with `isKilledByTool`, by an answer of a fake tool that ends its caller.
   */
  | {
      readonly interruptedAt?: InterruptionPoint;
      readonly isKilledByTool?: true;
      readonly kind: 'engine-once';
      readonly request: string;
    }
  /**
   * Requests to a serving engine's private endpoint. With `isToldToEndMeanwhile` the engine is told to end while it
   * renames the machine, as one of them asks: that cannot be over before, because the harness holds the file it writes.
   */
  | {
      readonly isToldToEndMeanwhile?: true;
      readonly kind: 'engine-http';
      readonly requests: readonly HttpRequest[];
    }
  /** Questions the pages ask, by the name and the input of each. How they travel is the adapter's affair. */
  | { readonly calls: readonly ProcedureCall[]; readonly kind: 'procedures' }
  /** Requests to the production web server, for what only HTTP can say. `besideEngine` runs a real engine too. */
  | { readonly besideEngine?: true; readonly kind: 'web'; readonly requests: readonly HttpRequest[] }
  /** Observations handed to the store writer with the key of the event each came from. */
  | { readonly events: readonly JsonValue[]; readonly importedAt: string; readonly kind: 'import-quota' }
  /** The drawing the Quotas page computes from a history answer, which may be a sampled or an incomplete one. */
  | { readonly kind: 'plot'; readonly partial: boolean; readonly points: JsonValue; readonly window: JsonValue };

/** What an answer is waited for, by the places in it that are looked at. */
export interface Awaited {
  /** The one waited for has these values. */
  readonly holds: Readonly<Record<string, JsonValue>>;
  /**
   * One that has any of these at each of these places is on the way there, and the same is asked again. Any other is the
   * last one: an attempt that failed is what came of the step, and not something to try again.
   */
  readonly meanwhile: Readonly<Record<string, readonly JsonValue[]>>;
  /** Places where one that is on the way there has nothing at all, such as an error. */
  readonly without?: readonly string[];
}

/**
 * One of several things done as one action. Whether an engine is there is said once, for all of them. With `until` it is
 * asked again until its answer is there, or time is up: for work that goes on behind an answer.
 */
export type Step = SingleAction & {
  readonly besideEngine?: never;
  readonly isToldToEndMeanwhile?: never;
  readonly until?: Awaited;
};

/**
 * Several things done as one action, by name: one after the other, or all at once. `besideEngine` gives them one real
 * engine to find, which has nothing left to do before each of them. Their effects are those of the whole action.
 *
 * A step after another may repeat what that one was answered: `<from name: path/to/value>` stands for it. A step of an
 * earlier action is named after that one: `<from action/name: path/to/value>`.
 */
export interface StepsAction {
  readonly atOnce?: true;
  readonly besideEngine?: true;
  /** The engine is killed after the last step, instead of being told to end. */
  readonly engineIsKilled?: true;
  readonly kind: 'steps';
  /** What it leaves running goes on beside the next action, as it does on a machine, and is only counted after this one. */
  readonly leavesRunning?: true;
  readonly steps: Readonly<Record<string, Step>>;
}

export type ProductAction = SingleAction | StepsAction;

/** What an action is made of. */
export const partsOf = (action: Action): readonly Action[] =>
  action.kind === 'steps' ? Object.values(action.steps) : [action];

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
  /** Where it repeated what the scenario says nobody may be told: `output`, or a file. Never the value. */
  readonly betrays?: readonly string[];
  /**
   * What the fake tools received while it ran. A set: an application may talk to several at once, and which one is
   * faster is not a fact about it.
   */
  readonly calls: readonly Conversation[];
  readonly clock: Clock;
  /** Files below the working directory that it left different. The store has a description of its own. */
  readonly files: readonly FileRecord[];
  /** Processes that still run once it is over. They are ended before the next one, unless it says otherwise. */
  readonly leftRunning: number;
  readonly name: string;
  readonly result: JsonValue;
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
  /** The actions in which a log says that a write was slow. What it says is not compared: a busy machine does that. */
  readonly slowLogs: readonly string[];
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

/** What an action did to the address of an engine it was run beside, unless it left that alone. */
const effectOnEngine = (result: JsonValue): Readonly<Record<string, JsonValue>> => {
  const engineAddress = valueAt(result, ['engineAddress']);
  return engineAddress === undefined || engineAddress === 'untouched' ? {} : { engineAddress };
};

/** What an action changed outside itself, the files aside that are the implementation's own affair. */
export const effectsOf = ({ calls, files, leftRunning, result, stored }: ActionRecord): Effects => ({
  ...effectOnEngine(result),
  calls: calls.length,
  files: files.filter((file) => !isPrivateFile(file)).map(({ change, path }) => ({ change, path })),
  leftRunning,
  stored,
});
