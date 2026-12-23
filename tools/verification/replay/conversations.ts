import { byCodeUnit, canonicalJson } from '../digest';
import type { ToolCall } from '../sandbox/call-log';
import type { Conversation } from './action';

/** The calls of each started tool, gathered from the order in which the runner received them all. */
export const conversationsOf = (calls: readonly ToolCall[]): Conversation[] => {
  const conversations = new Map<number, { arguments: string[]; methods: string[]; tool: string }>();
  for (const { arguments: given, method, process, tool } of calls) {
    const conversation = conversations.get(process) ?? { arguments: [...given], methods: [], tool };
    conversations.set(process, conversation);
    if (method !== null) {
      conversation.methods.push(method);
    }
  }
  return [...conversations.values()].sort((left, right) => byCodeUnit(canonicalJson(left), canonicalJson(right)));
};
