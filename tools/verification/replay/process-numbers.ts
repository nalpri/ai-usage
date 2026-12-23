import type { JsonValue } from '../digest';
import type { ToolCall } from '../sandbox/call-log';

/** Which start of a fake tool each process number was, by the tool and the first of its arguments. */
export type StartedTools = ReadonlyMap<number, string>;

const IN_TEXT = /\bpid=(\d+)\b/g;

export const startedTools = (calls: readonly ToolCall[]): StartedTools =>
  new Map(calls.map(({ arguments: [asked = ''], process, tool }) => [process, `<process of ${tool} ${asked}>`]));

/**
 * `value` with the tool an application started instead of the number the system gave its process: under `pid`, and
 * after `pid=` in a text. A number that no tool had stays as it is.
 */
export const nameStartedTools = (value: JsonValue, tools: StartedTools): JsonValue => {
  if (typeof value === 'string') {
    return value.replaceAll(IN_TEXT, (text, number: string) => {
      const tool = tools.get(Number(number));
      return tool === undefined ? text : `pid=${tool}`;
    });
  }
  if (Array.isArray(value)) {
    return value.map((entry) => nameStartedTools(entry, tools));
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      key === 'pid' && typeof entry === 'number' ? (tools.get(entry) ?? entry) : nameStartedTools(entry, tools),
    ]),
  );
};
