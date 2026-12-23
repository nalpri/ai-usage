import type { JsonValue } from '../digest';
import { VerificationRefusal } from '../refusal';
import { INNER } from '../sandbox/environment';
import type { StepResult } from '../sandbox/sandbox';
import type { ConversationAction } from './action';
import { withoutTelemetry } from './telemetry';
import { readWire } from './wire';

/** For one answer, and for the server to end once its client is gone. */
const ANSWER_TIMEOUT_MS = 10_000;
/** Longer than any conversation of a scenario takes, so that the client ends first and says what it waited for. */
const CLIENT_TIMEOUT_MS = 60_000;

/** What `stdio-client.ts` prints. */
interface Conversation {
  readonly endedByItself: boolean;
  readonly exitCode: number | null;
  readonly stderr: string;
  readonly told: readonly string[];
  readonly unanswered: readonly JsonValue[];
}

type Fields = Readonly<Record<string, JsonValue>>;

const fieldsOf = (value: JsonValue | undefined): Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : {};

/** An answer of a tool is a text, and most of them hold a value written as JSON. */
const readContent = (part: JsonValue): JsonValue => {
  const { text } = fieldsOf(part);
  return typeof text === 'string' ? { ...fieldsOf(part), text: readWire(text) } : part;
};

/** One message. A line that is none stays a text: only messages belong there. */
const readMessage = (line: string): JsonValue => {
  const message = readWire(line);
  const { content, ...result } = fieldsOf(fieldsOf(message).result);
  return Array.isArray(content)
    ? { ...fieldsOf(message), result: { ...result, content: content.map(readContent) } }
    : message;
};

/** Several questions asked at once may be answered in any order. */
const byQuestion = (one: JsonValue, other: JsonValue): number =>
  Number(fieldsOf(one).id ?? -1) - Number(fieldsOf(other).id ?? -1);

/** Starts a server of tools by its command, talks to it, and answers every message it sent. */
export const converse = async (
  command: readonly string[],
  { env = {}, hangsUp, messages }: ConversationAction,
  run: (
    command: readonly string[],
    options: { readonly input: JsonValue; readonly timeoutMs: number },
  ) => Promise<Pick<StepResult, 'ending' | 'exitCode' | 'stderr' | 'stdout'>>,
): Promise<JsonValue> => {
  const { ending, exitCode, stderr, stdout } = await run(
    [INNER.bun, '--no-env-file', `${INNER.verifier}/stdio-client.ts`],
    {
      input: {
        command: [...command],
        env,
        hangsUp: hangsUp === true,
        lines: messages.map((message) => (typeof message === 'string' ? message : JSON.stringify(message))),
        timeoutMs: ANSWER_TIMEOUT_MS,
      },
      timeoutMs: CLIENT_TIMEOUT_MS,
    },
  );
  if (ending !== 'exited' || exitCode !== 0) {
    throw new VerificationRefusal('replay.probe-failed', 'The client of the tool server ended without a result.', {
      detail: `${ending} ${exitCode}\n${stderr}`,
    });
  }
  const conversation = JSON.parse(stdout) as Conversation;
  const answers = conversation.told.map(readMessage);
  return {
    // What the server does once its client is gone.
    ending: conversation.endedByItself ? 'exited' : 'stayed',
    exitCode: conversation.exitCode,
    messages: hangsUp === true ? answers.toSorted(byQuestion) : answers,
    stderr: withoutTelemetry(conversation.stderr).trim(),
    unanswered: conversation.unanswered,
  };
};
