import type { JsonValue } from '../digest';
import { VerificationRefusal } from '../refusal';
import { INNER, sandboxEnvironment } from '../sandbox/environment';
import type { StepResult } from '../sandbox/sandbox';
import type { Limits, Report } from '../sandbox/stdio-client';
import type { ConversationAction } from './action';
import { withoutTelemetry } from './telemetry';
import { readWire } from './wire';

const CONVERSATION_LIMITS: Limits = {
  answerMs: 10_000,
  conversationMs: 30_000,
  endMs: 5000,
  // Within the 4 MiB that the sandbox lets one program say.
  reportBytes: 4_000_000,
  streamBytes: 1_500_000,
};
/** Longer than all of its waits together: whatever the server does, its client ends by itself and says what it did. */
const CLIENT_TIMEOUT_MS = 60_000;

/** What the application starts a delegated worker with, and nobody else sets. */
const WORKER_DEPTH = 'AI_USAGE_DELEGATION_DEPTH';
const DEPTH = /^\d$/;

/** The same rules as for every process of a sandbox, for variables that a program of the harness hands on. */
export const assertEnvironment = ({ [WORKER_DEPTH]: depth, ...others }: Readonly<Record<string, string>>): void => {
  sandboxEnvironment(others, undefined);
  if (depth !== undefined && !DEPTH.test(depth)) {
    throw new VerificationRefusal('environment.not-allowlisted', `${WORKER_DEPTH} is one digit.`);
  }
};

type Fields = Readonly<Record<string, JsonValue>>;

const fieldsOf = (value: JsonValue | undefined): Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : {};

/**
 * An answer of a tool is a text, and most of them hold a value written as JSON. One that gives the value itself where
 * the text belongs is not understood by a client, and must not read like one that does.
 */
const readContent = (part: JsonValue): JsonValue => {
  const { text, ...rest } = fieldsOf(part);
  if (text === undefined) {
    return part;
  }
  return typeof text === 'string' ? { ...rest, text: readWire(text) } : { ...rest, insteadOfText: text };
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
  limits: Limits = CONVERSATION_LIMITS,
): Promise<JsonValue> => {
  assertEnvironment(env);
  const { ending, exitCode, stderr, stdout } = await run(
    [INNER.bun, '--no-env-file', `${INNER.verifier}/stdio-client.ts`],
    {
      input: {
        command: [...command],
        env,
        hangsUp: hangsUp === true,
        limits: { ...limits },
        lines: messages.map((message) => (typeof message === 'string' ? message : JSON.stringify(message))),
      },
      timeoutMs: CLIENT_TIMEOUT_MS,
    },
  );
  if (ending !== 'exited' || exitCode !== 0) {
    throw new VerificationRefusal('replay.probe-failed', 'The client of the tool server ended without a result.', {
      detail: `${ending} ${exitCode}\n${stderr}`,
    });
  }
  const { told, ...report } = JSON.parse(stdout) as Report & { readonly unanswered: JsonValue[] };
  const answers = told.map(readMessage);
  return {
    ...(report as unknown as Fields),
    messages: hangsUp === true ? answers.toSorted(byQuestion) : answers,
    stderr: withoutTelemetry(report.stderr).trim(),
  };
};
