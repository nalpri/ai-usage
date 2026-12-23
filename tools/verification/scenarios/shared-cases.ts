import type { JsonValue } from '../digest';
import { type ActionRecord, type Observation, type StoreState, valueAt } from '../replay/action';
import { isPrivateFile } from '../replay/files';
import type { Case } from '../replay/replay';

/** The version the reference stamps on its store. It opens no store with another one. */
const STORE_VERSION = 5;

const endingOf = (process: JsonValue | undefined): string => {
  const [ending, exitCode] = ['ending', 'exitCode'].map((key) => valueAt(process ?? null, [key]) ?? null);
  return `${ending} ${exitCode}`;
};

/** A function of the application called directly fails without ending any process. */
const failureOf = ({ result }: ActionRecord): { readonly ending: string; readonly process: string }[] =>
  valueAt(result, ['failure']) === undefined ? [] : [{ ending: 'failed', process: 'function' }];

/** Every process of the application behind a result, by the name the result gives it. That of a step comes after its step. */
const processesOf = (result: JsonValue): (readonly [string, JsonValue])[] => {
  const named = ['engine', 'server'].flatMap((name) => {
    const process = valueAt(result, [name]);
    return process === undefined ? [] : [[name, process] as const];
  });
  const steps = Object.entries(valueAt(result, ['steps']) ?? {}).flatMap(([step, own]) =>
    processesOf(own as JsonValue).map(([name, process]) => [`${step}: ${name}`, process] as const),
  );
  return valueAt(result, ['ending']) === undefined
    ? [...named, ...steps]
    : [...named, ...steps, ['command', result] as const];
};

const listed = (
  observation: Observation,
  describe: (action: ActionRecord) => readonly { readonly [key: string]: JsonValue }[],
): JsonValue =>
  observation.actions.flatMap((action) => describe(action).map((entry) => ({ action: action.name, ...entry })));

const isSound = ({ exists, integrity, isPrivate, userVersion }: StoreState): boolean =>
  exists && integrity === 'ok' && isPrivate && userVersion === STORE_VERSION;

/** Their names, after the scenario's. */
export const SHARED_CASES: ReadonlySet<string> = new Set([
  'endings',
  'left-running',
  'public-files',
  'stores-rewritten-by-readers',
  'unsound-stores',
]);

export interface SharedExpectations {
  /** Processes that must not end well, by action. Every other one exits with 0. */
  readonly endings?: readonly { readonly action: string; readonly ending: string; readonly process: string }[];
  /** Files people or other programs read that an action must change. No other one may change. */
  readonly files?: readonly { readonly [key: string]: JsonValue }[];
}

/** What every scenario holds each of its actions to, whether or not another case looks at that action. */
export const sharedCases = (
  scenario: string,
  { endings = [], files = [] }: SharedExpectations = {},
): readonly Case[] => [
  {
    expected: endings,
    id: `${scenario}/endings`,
    project: (observation) =>
      listed(observation, (action) => [
        ...failureOf(action),
        ...processesOf(action.result)
          .map(([process, result]) => ({ ending: endingOf(result), process }))
          .filter(({ ending }) => ending !== 'exited 0'),
      ]),
  },
  {
    expected: [],
    id: `${scenario}/left-running`,
    project: (observation) =>
      listed(observation, ({ leftRunning }) => (leftRunning === 0 ? [] : [{ processes: leftRunning }])),
  },
  {
    // The scenario's own files are among them: an application reads its sources and never edits them.
    expected: files,
    id: `${scenario}/public-files`,
    project: (observation) =>
      listed(observation, (action) =>
        action.files
          .filter((file) => !isPrivateFile(file))
          .map((file) => ({ ...(file as unknown as { readonly [key: string]: JsonValue }) })),
      ),
  },
  {
    // Whoever only reads leaves the store to its engine: no page of it is moved, and nothing of its write-ahead log.
    expected: [],
    id: `${scenario}/stores-rewritten-by-readers`,
    project: (observation) => listed(observation, ({ rewrittenByReader }) => (rewrittenByReader ? [{}] : [])),
  },
  {
    // Once there is a store there always is one, and it can be read, opened by the reference and seen by its owner alone.
    expected: [],
    id: `${scenario}/unsound-stores`,
    project: ({ actions }) => {
      const first = actions.findIndex(({ store }) => store.exists);
      return actions
        .slice(first < 0 ? actions.length : first)
        .filter(({ store }) => !isSound(store))
        .map(({ name, store }) => ({ action: name, store: { ...store } }));
    },
  },
];
