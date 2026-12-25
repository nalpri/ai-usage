import { byCodeUnit, canonicalJson, type JsonValue } from '../digest';
import type { ToolCall } from '../sandbox/call-log';
import type { Conversation } from './action';
import { textWithoutIdentifiers } from './opaque';

/** By what they say but for the identifiers drawn at random, which would order them otherwise in every run. */
const byWhatTheySay = (left: Conversation, right: Conversation): number => {
  const [one, other] = [canonicalJson(left), canonicalJson(right)];
  return byCodeUnit(textWithoutIdentifiers(one), textWithoutIdentifiers(other)) || byCodeUnit(one, other);
};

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
  return [...conversations.values()].sort(byWhatTheySay);
};
