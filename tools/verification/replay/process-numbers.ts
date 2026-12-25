import type { JsonValue } from '../digest';
import type { ToolCall } from '../sandbox/call-log';
import { identifiersIn } from './opaque';

/** Which start of a fake tool each process number was. No two starts have one name. */
export type StartedTools = ReadonlyMap<number, string>;

/** As `pid=7`, and as `pid 7, 8` in a sentence. */
const IN_TEXT = /\bpid(?:=\d+| \d+(?:, \d+)*)\b/g;
const NUMBER = /\d+/g;

/**
 * By the tool, what it was asked for, and the identifiers it was given, which are named like any other afterwards. All
 * of its arguments stand for a start without one, and starts that not even those tell apart are counted.
 */
export const startedTools = (calls: readonly Pick<ToolCall, 'arguments' | 'process' | 'tool'>[]): StartedTools => {
  const names = new Map<number, string>();
  const starts = new Map<string, number>();
  for (const { arguments: given, process, tool } of calls) {
    if (!names.has(process)) {
      const identifiers = [...identifiersIn(given)];
      const asked = identifiers.length === 0 ? given.join(' ') : `${given[0]} with ${identifiers.join(' and ')}`;
      const name = `${tool} ${asked}`.trim();
      const start = (starts.get(name) ?? 0) + 1;
      starts.set(name, start);
      names.set(process, `<process of ${name}${start === 1 ? '' : `, start ${start}`}>`);
    }
  }
  return names;
};

/**
 * `value` with the tool an application started instead of the number the system gave its process: under `pid`, in a
 * list under `pids`, and after the first of these words in a text. A number that no tool had stays as it is.
 */
export const nameStartedTools = (value: JsonValue, tools: StartedTools): JsonValue => {
  if (typeof value === 'string') {
    return value.replaceAll(IN_TEXT, (found) =>
      found.replaceAll(NUMBER, (number) => tools.get(Number(number)) ?? number),
    );
  }
  if (Array.isArray(value)) {
    return value.map((entry) => nameStartedTools(entry, tools));
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  const named = (number: JsonValue): JsonValue =>
    typeof number === 'number' ? (tools.get(number) ?? number) : nameStartedTools(number, tools);
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => {
      if (key === 'pid') {
        return [key, named(entry)];
      }
      return [key, key === 'pids' && Array.isArray(entry) ? entry.map(named) : nameStartedTools(entry, tools)];
    }),
  );
};
