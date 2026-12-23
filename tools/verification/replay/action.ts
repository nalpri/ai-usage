import type { JsonValue } from '../digest';
import type { Clock } from '../sandbox/environment';
import type { FileChange } from '../sandbox/world';

export interface HttpRequest {
  readonly body?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly method: 'DELETE' | 'GET' | 'POST';
  readonly path: string;
}

/** One thing done to an implementation, named by what it does and not by how the implementation does it. */
export type Action =
  /** One command-line invocation. */
  | { readonly arguments: readonly string[]; readonly kind: 'cli' }
  /** One engine command in a process of its own, given as the raw text it receives. */
  | { readonly kind: 'engine-once'; readonly request: string }
  /** Requests to a serving engine's private endpoint. */
  | { readonly kind: 'engine-http'; readonly requests: readonly HttpRequest[] }
  /** Requests to the production web server. */
  | { readonly kind: 'web'; readonly requests: readonly HttpRequest[] }
  /** Observations handed to the store writer with the key of the event each came from. */
  | { readonly events: readonly JsonValue[]; readonly importedAt: string; readonly kind: 'import-quota' }
  /** The drawing the Quotas page computes from a history answer. */
  | { readonly kind: 'plot'; readonly points: JsonValue; readonly window: JsonValue }
  /** The logical content of the store, read by the harness. */
  | { readonly kind: 'store' };

/** One start of a fake tool and the methods it was then asked, in order. */
export interface Conversation {
  readonly arguments: readonly string[];
  readonly methods: readonly string[];
  readonly tool: string;
}

export interface ActionRecord {
  /**
   * What the fake tools received while it ran. A set: an application may talk to several at once, and which one is
   * faster is not a fact about it.
   */
  readonly calls: readonly Conversation[];
  readonly clock: Clock;
  /** Files below the working directory that it left different. */
  readonly files: readonly FileChange[];
  readonly name: string;
  readonly result: JsonValue;
}

/** Everything observed of one implementation in one scenario. */
export interface Observation {
  readonly actions: readonly ActionRecord[];
  readonly fixtureSha256: string;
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

/** The application's own log of what it did. Written on every invocation, whatever was asked. */
const isLog = ({ path }: FileChange): boolean => path === 'logs' || path.includes('logs/');

/** What an action changed outside itself, the application's log aside. */
export const effectsOf = ({ calls, files }: ActionRecord): { readonly calls: number; readonly files: JsonValue[] } => ({
  calls: calls.length,
  files: files.filter((file) => !isLog(file)).map(({ change, path }) => ({ change, path })),
});
