import type { JsonValue } from '../digest';
import { type ConversationAction, valueAt } from '../replay/action';

/** The version of the protocol that the clients of these scenarios speak. */
export const SPOKEN_VERSION = '2025-06-18';
/** What the client calls itself. */
export const CLIENT_NAME = 'synthetic-client';

const asked = (id: number, method: string, params: JsonValue): JsonValue => ({ id, jsonrpc: '2.0', method, params });

/** The two messages every client starts with. */
export const greeting = (protocolVersion = SPOKEN_VERSION): readonly JsonValue[] => [
  asked(0, 'initialize', {
    capabilities: {},
    clientInfo: { name: CLIENT_NAME, version: '1.0.0' },
    protocolVersion,
  }),
  { jsonrpc: '2.0', method: 'notifications/initialized' },
];

type Question = readonly [method: string, params: JsonValue];

export const usesTool = (name: string, input: JsonValue): Question => ['tools/call', { arguments: input, name }];

/** The questions after the greeting, which are numbered from 1. */
export const talk = (...questions: readonly Question[]): ConversationAction => ({
  kind: 'mcp',
  messages: [...greeting(), ...questions.map(([method, params], index) => asked(index + 1, method, params))],
});

/** The answer to the question of this number: what the server says, or the error it answers with. */
export const answerTo = (conversation: JsonValue | undefined, id: number): JsonValue => {
  const messages = valueAt(conversation ?? null, ['messages']);
  const answer = Array.isArray(messages) ? messages.find((message) => valueAt(message, ['id']) === id) : undefined;
  return valueAt(answer ?? null, ['result']) ?? valueAt(answer ?? null, ['error']) ?? null;
};

/** What a tool answers: a value, or a text when it refuses. */
export const toldBy = (conversation: JsonValue | undefined, id: number): JsonValue =>
  valueAt(answerTo(conversation, id), ['content', 0, 'text']) ?? null;

/** Every answer of the tools in the order they were asked. */
export const allTold = (conversation: JsonValue | undefined, questions: number): JsonValue[] =>
  Array.from({ length: questions }, (_, index) => toldBy(conversation, index + 1));
