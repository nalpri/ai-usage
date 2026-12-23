import { byCodeUnit, canonicalJson, type JsonValue } from '../digest';
import type { ToolCall } from '../sandbox/call-log';
import type { Conversation } from './action';

/** The calls of each started tool, gathered from the order in which the runner received them all. */
export const conversationsOf = (calls: readonly ToolCall[]): Conversation[] => {
  const conversations = new Map<
    number,
    { arguments: string[]; requests: Conversation['requests'][number][]; tool: string }
  >();
  for (const { arguments: given, method, parameters, process, tool } of calls) {
    const conversation = conversations.get(process) ?? { arguments: [...given], requests: [], tool };
    conversations.set(process, conversation);
    if (method !== null) {
      conversation.requests.push({ method, parameters: parameters as JsonValue });
    }
  }
  return [...conversations.values()].sort((left, right) => byCodeUnit(canonicalJson(left), canonicalJson(right)));
};
