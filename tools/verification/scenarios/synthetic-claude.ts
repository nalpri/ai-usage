import type { JsonValue } from '../digest';
import type { Fixture } from '../sandbox/fixture';
import { PRICED_MODEL } from './synthetic';

type Files = Fixture['files'];
type Fields = Readonly<Record<string, JsonValue>>;

export interface ClaudeUsage {
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
  readonly input: number;
  readonly output: number;
}

export interface ClaudeCall {
  readonly at: string;
  /** Names the call: Claude Code repeats it on every line that tells of the same answer. */
  readonly id: string;
  readonly model?: string;
  readonly usage: ClaudeUsage;
}

/** The counters as the provider spells them. */
export const claudeUsage = ({ cacheRead = 0, cacheWrite = 0, input, output }: ClaudeUsage): Fields => ({
  cache_creation_input_tokens: cacheWrite,
  cache_read_input_tokens: cacheRead,
  input_tokens: input,
  output_tokens: output,
});

/** What every record of one Session says of where it was written. */
const placed = (session: string): Fields => ({
  cwd: '/work/repository',
  gitBranch: 'main',
  isSidechain: false,
  sessionId: session,
  userType: 'external',
  version: '2.1.0',
});

export const claudeRequest = (session: string, at: string, text: string, more: Fields = {}): Fields => ({
  ...placed(session),
  message: { content: text, role: 'user' },
  parentUuid: null,
  timestamp: at,
  type: 'user',
  uuid: `${session}-${at}`,
  ...more,
});

/** One line of an answer. `content` is a text unless it is given. */
export const claudeAnswer = (
  session: string,
  { at, id, model = PRICED_MODEL, usage }: ClaudeCall,
  more: Fields = {},
): Fields => ({
  ...placed(session),
  message: {
    content: [{ text: 'Synthetic answer', type: 'text' }],
    id: `msg_${id}`,
    model,
    role: 'assistant',
    type: 'message',
    usage: claudeUsage(usage),
  },
  requestId: `req_${id}`,
  timestamp: at,
  type: 'assistant',
  uuid: `${session}-${id}`,
  ...more,
});

/** A request that hands work to a sub-agent, and its result, which names the sub-agent unless `isNamed` is false. */
export const claudeLaunch = (session: string, call: ClaudeCall, agent: string, isNamed = true): Fields[] => {
  const answer = claudeAnswer(session, call);
  return [
    {
      ...answer,
      message: {
        ...(answer.message as Fields),
        content: [
          {
            id: `toolu_${agent}`,
            input: { description: 'Synthetic errand', prompt: 'Synthetic request', subagent_type: 'reviewer' },
            name: 'Agent',
            type: 'tool_use',
          },
        ],
      },
    },
    claudeRequest(session, call.at, '', {
      message: { content: [{ content: 'Done', tool_use_id: `toolu_${agent}`, type: 'tool_result' }], role: 'user' },
      toolUseResult: { ...(isNamed ? { agentId: agent } : {}), status: 'completed' },
      uuid: `${session}-${agent}-result`,
    }),
  ];
};

/** The record with a field that nobody reads, so long that its line has exactly `bytes` bytes without its end. */
export const paddedTo = (record: Fields, bytes: number): Fields => {
  // One of its letters takes two bytes, so it has fewer letters than bytes.
  const padded = (padding: string): Fields => ({ ...record, image: `é${padding}` });
  return padded('A'.repeat(bytes - Buffer.byteLength(JSON.stringify(padded('')), 'utf8')));
};

/** What Claude Code keeps beside the transcript of a sub-agent: which request started it. */
export const claudeSidecar = (agent: string): string =>
  JSON.stringify({ agentType: 'reviewer', toolUseId: `toolu_${agent}` });

const PROJECT = '.claude/projects/-work-repository';

export const claudeFile = (name: string, content: string, modifiedAt: string): Files => ({
  [`${PROJECT}/${name}`]: { content, modifiedAt },
});

export const claudeLines = (records: readonly Fields[]): string =>
  records.map((record) => `${JSON.stringify(record)}\n`).join('');

/** An answer of the given blocks. */
export const claudeBlocks = (session: string, call: ClaudeCall, content: readonly JsonValue[]): Fields => {
  const answer = claudeAnswer(session, call);
  return { ...answer, message: { ...(answer.message as Fields), content } };
};

/** One use of a Skill. `id` names it. */
export interface ClaudeSkillUse {
  readonly args?: string;
  readonly id: string;
  readonly skill: string;
}

/** An answer that uses a Skill. */
export const claudeSkillCall = (session: string, call: ClaudeCall, { id, ...input }: ClaudeSkillUse): Fields =>
  claudeBlocks(session, call, [{ id: `toolu_${id}`, input, name: 'Skill', type: 'tool_use' }]);

/** What the use returned: `result` is what Claude Code keeps of it beside what the model is told. */
export const claudeSkillResult = (session: string, at: string, id: string, result: JsonValue): Fields =>
  claudeRequest(session, at, '', {
    message: { content: [{ content: 'Done', tool_use_id: `toolu_${id}`, type: 'tool_result' }], role: 'user' },
    toolUseResult: result,
    uuid: `${session}-${id}-result`,
  });

/** What the model is given of the Skill, which begins with the directory it is in. */
export const claudeSkillText = (session: string, at: string, id: string, directory: string): Fields =>
  claudeRequest(session, at, '', {
    isMeta: true,
    message: {
      content: [{ text: `Base directory for this skill: ${directory}\n\n# Synthetic Skill`, type: 'text' }],
      role: 'user',
    },
    sourceToolUseID: `toolu_${id}`,
    uuid: `${session}-${id}-text`,
  });

/** An answer that uses a skill, and what the use returned. */
export const claudeSkill = (session: string, call: ClaudeCall, skill: string): Fields[] => [
  claudeSkillCall(session, call, { id: skill, skill }),
  claudeSkillResult(session, call.at, skill, { commandName: skill, success: true }),
];

/** What stays of a Session that was opened and closed without a request. */
export const openedAndClosed = (session: string, closedAt: string): Fields[] => [
  { mode: 'normal', sessionId: session, type: 'mode' },
  {
    content: '<command-name>/resume</command-name>',
    isSidechain: false,
    parentUuid: null,
    subtype: 'local_command',
    timestamp: closedAt,
    type: 'system',
    uuid: `${session}-closed`,
  },
];
