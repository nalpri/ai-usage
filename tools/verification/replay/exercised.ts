import { type Action, type HttpRequest, valueAt } from './action';
import type { StoreDump } from './store-content';
import { readWire } from './wire';

/** Names of the command line, longest first where one begins another. */
const COMMAND_LINES: readonly (readonly [string, string])[] = [
  ['cursor import', 'CursorImport'],
  ['delegation cancel', 'DelegationCancel'],
  ['delegation list', 'DelegationList'],
  ['delegation qualify', 'DelegationQualify'],
  ['delegation start', 'DelegationStart'],
  ['delegation status', 'DelegationStatus'],
  ['machine set-label', 'MachineSetLabel'],
  ['machine', 'Machine'],
  ['merge', 'Merge'],
  ['projects list', 'ProjectsList'],
  ['quota', 'Quota'],
  ['report', 'Report'],
  ['snapshot', 'Snapshot'],
  ['work context', 'WorkContext'],
];

const ONE_COMMAND = /^\/v1\/commands\/[^/]+$/;
const PROCEDURE = /^\/rpc\/([^/?]+)\/([^/?]+)/;

const commandIn = (request: string): string[] => {
  const name = valueAt(readWire(request), ['command', 'command']);
  return typeof name === 'string' ? [`engine.command/${name}`] : [];
};

const byEngine = ({ body = '', method, path }: HttpRequest): string[] => [
  `engine.endpoint/${method} ${path.replace(ONE_COMMAND, '/v1/commands/{}')}`,
  ...commandIn(body),
];

const byWeb = ({ method, path }: HttpRequest): string[] => {
  const [, namespace, name] = PROCEDURE.exec(path) ?? [];
  return namespace === undefined
    ? [`web.http/${method} ${path}`]
    : [`web.http/${method} /rpc/[...rest]`, `web.rpc/${namespace}.${name}`];
};

/** Operations of the inventory that an action asks for, as `<surface>/<id>`. One it asks for wrongly counts. */
export const operationsAskedFor = (action: Action): string[] => {
  switch (action.kind) {
    case 'cli': {
      const line = action.arguments.join(' ');
      const [, command] = COMMAND_LINES.find(([words]) => line === words || line.startsWith(`${words} `)) ?? [];
      return command === undefined ? [] : [`cli.command/${command}`];
    }
    case 'engine-once':
      return ['engine.mode/once', ...commandIn(action.request)];
    case 'engine-http':
      return ['engine.mode/serve', ...action.requests.flatMap(byEngine)];
    case 'procedures':
      return action.calls.map(({ procedure }) => `web.rpc/${procedure}`);
    case 'web':
      return [...(action.besideEngine === undefined ? [] : ['engine.mode/serve']), ...action.requests.flatMap(byWeb)];
    default:
      return [];
  }
};

/** What of the store was read back: the definition of an object it has, and the rows of a table that has some. */
export const storeObjectsRead = ({ objects = [], tables = {} }: StoreDump): string[] => [
  ...objects.map(({ name, type }) => `store.object/${type} ${name}#definition`),
  ...Object.entries(tables)
    .filter(([, rows]) => rows.length > 0)
    .map(([name]) => `store.object/table ${name}#rows`),
];
