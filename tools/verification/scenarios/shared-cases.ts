import type { JsonValue } from '../digest';
import { type ActionRecord, type Observation, valueAt } from '../replay/action';
import { isPrivateFile } from '../replay/files';
import type { Case } from '../replay/replay';

/** The version the reference stamps on its store. It opens no store with another one. */
const STORE_VERSION = 5;

const endingOf = (process: JsonValue | undefined): string => {
  const [ending, exitCode] = ['ending', 'exitCode'].map((key) => valueAt(process ?? null, [key]) ?? null);
  return `${ending} ${exitCode}`;
};

/** Every process of the application an action started, by the name its result gives it. */
const processesOf = ({ result }: ActionRecord): (readonly [string, JsonValue])[] => {
  const named = ['engine', 'failed', 'server'].flatMap((name) => {
    const process = valueAt(result, [name]);
    return process === undefined ? [] : [[name, process] as const];
  });
  return valueAt(result, ['ending']) === undefined ? named : [...named, ['command', result] as const];
};

const listed = (
  observation: Observation,
  describe: (action: ActionRecord) => readonly { readonly [key: string]: JsonValue }[],
): JsonValue =>
  observation.actions.flatMap((action) => describe(action).map((entry) => ({ action: action.name, ...entry })));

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
      listed(observation, (action) =>
        processesOf(action)
          .map(([process, result]) => ({ ending: endingOf(result), process }))
          .filter(({ ending }) => ending !== 'exited 0'),
      ),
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
    expected: [],
    id: `${scenario}/unsound-stores`,
    project: (observation) =>
      listed(observation, ({ result }) => {
        const integrity = valueAt(result, ['integrity']);
        const version = valueAt(result, ['userVersion']);
        const isSound = integrity === 'ok' && version === STORE_VERSION;
        return integrity === undefined || isSound ? [] : [{ integrity, version: version ?? null }];
      }),
  },
];
