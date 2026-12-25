import type { JsonValue } from '../digest';
import type { Fixture } from '../sandbox/fixture';

type Files = Fixture['files'];

/** A model the reference has a price for. */
export const CODEX_MODEL = 'gpt-5.3-codex';

export interface CodexUsage {
  readonly cached: number;
  readonly input: number;
  readonly output: number;
}

/** When a record was written: a text, or the milliseconds since 1970. */
type Dated = number | string;

/** One line of a rollout. Codex writes the instant, then the type, then the rest, and readers rely on that order. */
export const rolloutLine = (timestamp: Dated, type: string, payload: JsonValue): string =>
  JSON.stringify({ timestamp, type, payload });

/** The counters as Codex writes them: the cached tokens are among the input. */
export const codexCounters = ({ cached, input, output }: CodexUsage): JsonValue => ({
  cached_input_tokens: cached,
  input_tokens: input,
  output_tokens: output,
  total_tokens: input + output,
});

export interface RolloutStart {
  /** The first second of the Session. */
  readonly at: string;
  /** Where Codex was started. With `null` it does not say. */
  readonly directory?: string | null;
  readonly id: string;
  readonly prompt: string;
}

const LAST_SECONDS = /\d{2}\.\d{3}Z$/;

/** An instant of the same minute. */
export const secondOf = (at: string, second: number): string =>
  at.replace(LAST_SECONDS, `${String(second).padStart(2, '0')}.000Z`);

const turnOf = (id: string): string => `turn-${id.slice(-4)}`;

/** The Session, its only turn, the model in use and what was asked, in the first four seconds. */
export const rolloutStart = ({ at, directory = '/work/repository', id, prompt }: RolloutStart): string[] => [
  rolloutLine(at, 'session_meta', {
    ...(directory === null ? {} : { cwd: directory }),
    id,
    source: 'cli',
    timestamp: at,
  }),
  rolloutLine(secondOf(at, 1), 'event_msg', { turn_id: turnOf(id), type: 'task_started' }),
  rolloutLine(secondOf(at, 2), 'turn_context', { effort: 'high', model: CODEX_MODEL, turn_id: turnOf(id) }),
  rolloutLine(secondOf(at, 3), 'event_msg', { message: prompt, type: 'user_message' }),
];

/** What Codex notes after an answer: all that the Session used so far. `bytes` makes the line that long. */
export const tokenCount = (at: string, total: CodexUsage, bytes?: number): string => {
  const counted = { info: { total_token_usage: codexCounters(total) }, type: 'token_count' };
  if (bytes === undefined) {
    return rolloutLine(at, 'event_msg', counted);
  }
  // One of its letters takes two bytes, so it has fewer letters than bytes.
  const padded = (padding: string) => rolloutLine(at, 'event_msg', { ...counted, padding: `é${padding}` });
  return padded('x'.repeat(bytes - Buffer.byteLength(padded(''), 'utf8')));
};

/** The answer that summed up a long Session, then the line that says which answer it was. */
export const compaction = (id: string, response: string, at: string, usage: CodexUsage): string[] => [
  rolloutLine(at, 'token_usage_record', {
    response_id: response,
    thread_id: id,
    turn_id: turnOf(id),
    usage: codexCounters(usage),
  }),
  rolloutLine(at, 'compacted', { compaction_response_id: response }),
];

export const rolloutEnd = (id: string, at: string): string =>
  rolloutLine(at, 'event_msg', { turn_id: turnOf(id), type: 'task_complete' });

/** Where Codex keeps a rollout, by the instant and the Session its name says. */
export const rolloutPath = (at: string, id: string): string => {
  const [day = '', time = ''] = at.split('T');
  return `.codex/sessions/${day.replaceAll('-', '/')}/rollout-${day}T${time.slice(0, 8).replaceAll(':', '-')}-${id}.jsonl`;
};

export const linesOf = (lines: readonly string[]): string => lines.map((line) => `${line}\n`).join('');

/** One rollout, last written at `modifiedAt`. */
export const rolloutFile = (path: string, content: string, modifiedAt: string): Files => ({
  [path]: { content, modifiedAt },
});

/** One record of the conversation. Codex names its type first, and what it is of next. */
const responseItem = (at: Dated, type: string, item: { readonly [key: string]: JsonValue }): string =>
  rolloutLine(at, 'response_item', { type, ...item });

/** A message, as the model is given it, in one block or in several. */
export const message = (at: string, role: string, ...texts: readonly string[]): string =>
  responseItem(at, 'message', { role, content: texts.map((text) => ({ type: 'input_text', text })) });

/** The list of Skills that Codex puts before the model, in a message of the developer. */
export const skillList = (at: string, skills: readonly string[]): string =>
  message(
    at,
    'developer',
    [
      '## Skills',
      'Sets of instructions to follow.',
      '### Available skills',
      ...skills,
      '### How to use skills',
      '- example: Shows how an entry of the list looks. (file: /opt/skills/example/SKILL.md)',
    ].join('\n'),
  );

const toolCall = (at: Dated, call: string | null, name: string, given: JsonValue): string =>
  responseItem(at, 'function_call', {
    name,
    arguments: JSON.stringify(given),
    ...(call === null ? {} : { call_id: call }),
  });

/** A command that the model runs with the tool that Codex has for it. `call` names the call, when anything does. */
export const command = (at: Dated, call: string | null, cmd: string): string =>
  toolCall(at, call, 'exec_command', { cmd, workdir: '/work/repository' });

/** The same with the tool of older models. It takes a text, or the words of a program, which no shell reads. */
export const olderCommand = (at: string, call: string, given: string | readonly string[]): string =>
  toolCall(at, call, 'shell', { command: given });

/** What the model gives to a tool that takes any text. */
export const toolInput = (at: string, call: string, name: string, input: string): string =>
  responseItem(at, 'custom_tool_call', { call_id: call, name, input });

/** A command in JavaScript, as newer models write it. */
export const scriptedCommand = (at: string, call: string, cmd: string): string =>
  toolInput(
    at,
    call,
    'exec',
    `const done = await tools.exec_command({ cmd: ${JSON.stringify(cmd)}, workdir: "/work/repository" });\ntext(done.output);`,
  );

/** What the model is given of a call. */
export const toolOutput = (at: string, call: string, output: string): string =>
  responseItem(at, 'function_call_output', { call_id: call, output });
