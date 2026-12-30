import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * What Codex and Claude Code write down of the Sessions of `sessionsWithHistories`, each in its own form and with the
 * counters of that report. No report has a prompt or a round, so a page that shows one was given what is here.
 */
export interface History {
  /** Below the home. */
  readonly file: string;
  readonly records: readonly unknown[];
}

const MINUTE_MS = 60 * 1000;
const BEGUN = Date.parse('2026-08-20T10:00:00.000Z');
const at = (minutes: number): string => new Date(BEGUN + minutes * MINUTE_MS).toISOString();

const event = (minutes: number, type: string, payload: Readonly<Record<string, unknown>>) => ({
  payload,
  timestamp: at(minutes),
  type,
});
/** Codex counts everything since the Session began. */
const counted = (minutes: number, input: number, output: number) =>
  event(minutes, 'event_msg', {
    info: {
      total_token_usage: {
        cached_input_tokens: 0,
        input_tokens: input,
        output_tokens: output,
        total_tokens: input + output,
      },
    },
    type: 'token_count',
  });
const runs = (minutes: number) => event(minutes, 'response_item', { name: 'shell', type: 'function_call' });
/** A prompt, and four minutes of work. */
const round = (begun: number, name: string, message: string, ...work: readonly unknown[]): readonly unknown[] => [
  event(begun, 'event_msg', { turn_id: name, type: 'task_started' }),
  event(begun, 'turn_context', { effort: 'high', model: 'gpt-5.4', turn_id: name }),
  event(begun, 'event_msg', { message, type: 'user_message' }),
  ...work,
  event(begun + 4, 'event_msg', { duration_ms: 4 * MINUTE_MS, turn_id: name, type: 'task_complete' }),
];

export const CODEX_HISTORY: History = {
  file: '.codex/sessions/2026/08/20/rollout-parser.jsonl',
  records: [
    event(0, 'session_meta', { id: 'parser' }),
    ...round(
      0,
      'one',
      'Keep the last token of a line once.',
      runs(1),
      runs(1),
      runs(1),
      counted(2, 1000, 300),
      counted(3, 2000, 600),
    ),
    ...round(
      10,
      'two',
      'Then run the tests again.',
      runs(11),
      runs(11),
      runs(11),
      counted(12, 2500, 800),
      counted(13, 3000, 1000),
    ),
  ],
};
/** The Session goes on after the report. */
export const goesOn = ({ file, records }: History): History => ({
  file,
  records: [...records, ...round(20, 'three', 'And write down why.', counted(21, 4000, 1100))],
});

const asks = (id: string, parentUuid: string | null, minutes: number, content: unknown, more = {}) => ({
  message: { content, role: 'user' },
  parentUuid,
  timestamp: at(minutes),
  type: 'user',
  uuid: id,
  ...more,
});
const answers = (id: string, parentUuid: string, minutes: number, ...tools: readonly unknown[]) => ({
  message: {
    content: tools,
    id: `message-${id}`,
    model: 'claude-opus-4-6',
    usage: { input_tokens: 750, output_tokens: 250 },
  },
  parentUuid,
  requestId: `request-${id}`,
  timestamp: at(minutes),
  type: 'assistant',
  uuid: id,
});
const uses = (id: string, name: string, input = {}) => ({ id, input, name, type: 'tool_use' });
const worked = (parentUuid: string, minutes: number, lasted: number) => ({
  durationMs: lasted * MINUTE_MS,
  parentUuid,
  subtype: 'turn_duration',
  timestamp: at(minutes),
  type: 'system',
  uuid: `end-${minutes}`,
});

/** Its first round launches an agent, which has a history of its own. */
export const CLAUDE_HISTORIES: readonly History[] = [
  {
    file: '.claude/projects/beacon/release.jsonl',
    records: [
      asks('a', null, 0, 'Write what is new in the release.'),
      answers(
        'b',
        'a',
        1,
        uses('launch', 'Agent', { description: 'Check the notes', subagent_type: 'reviewer' }),
        uses('read-one', 'Read'),
        uses('read-two', 'Read'),
      ),
      asks('c', 'b', 2, [{ content: 'Checked.', tool_use_id: 'launch', type: 'tool_result' }], {
        toolUseResult: { agentId: 'notes' },
      }),
      answers('d', 'c', 3),
      worked('d', 4, 4),
      asks('e', 'd', 10, 'Then tag it.'),
      answers('f', 'e', 11, uses('run-one', 'Bash'), uses('run-two', 'Bash'), uses('run-three', 'Bash')),
      answers('g', 'f', 13),
      worked('g', 14, 4),
    ],
  },
  {
    file: '.claude/projects/beacon/release/subagents/agent-notes.jsonl',
    records: [asks('h', null, 1, 'Is each note true?'), answers('i', 'h', 2, uses('read-three', 'Read'))],
  },
];

export const writeHistory = async (home: string, { file, records }: History): Promise<void> => {
  const target = path.join(home, file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, records.map((record) => `${JSON.stringify(record)}\n`).join(''));
};
