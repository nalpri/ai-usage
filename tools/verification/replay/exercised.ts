import type { JsonValue } from '../digest';
import { type Action, type HttpRequest, partsOf, valueAt } from './action';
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

const HELP: ReadonlySet<string> = new Set(['--help', '-h']);

/** As the reference reads a line: help wins over everything, and one that starts with no command asks for the report. */
const byCommandLine = (words: readonly string[]): string[] => {
  if (words.some((word) => HELP.has(word))) {
    return ['cli.command/Help'];
  }
  const line = words.join(' ');
  const [, command] = COMMAND_LINES.find(([name]) => line === name || line.startsWith(`${name} `)) ?? [];
  if (command !== undefined) {
    return [`cli.command/${command}`];
  }
  // A group of commands without one of them is refused before it is any command.
  const isGroup = COMMAND_LINES.some(([name]) => name.startsWith(`${words[0]} `));
  return isGroup ? [] : ['cli.command/Report'];
};

const toolIn = (message: JsonValue): string[] => {
  const name = valueAt(message, ['params', 'name']);
  return valueAt(message, ['method']) === 'tools/call' && typeof name === 'string' ? [`mcp.tool/${name}`] : [];
};

/** Operations of the inventory that an action asks for, as `<surface>/<id>`. One it asks for wrongly counts. */
export const operationsAskedFor = (action: Action): string[] => {
  switch (action.kind) {
    case 'steps':
      return [
        ...(action.besideEngine === undefined ? [] : ['engine.mode/serve']),
        ...partsOf(action).flatMap(operationsAskedFor),
      ];
    case 'cli':
      return byCommandLine(action.arguments);
    case 'mcp':
      return action.messages.flatMap(toolIn);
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
