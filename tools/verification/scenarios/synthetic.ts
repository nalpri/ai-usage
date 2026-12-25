import type { JsonValue } from '../digest';
import type { ToolBehaviour } from '../sandbox/fake-tools';
import type { Fixture } from '../sandbox/fixture';

/** The machine every scenario runs on. Fixed, so that it is data and not an identifier drawn at random. */
export const MACHINE = { id: '10000000-0000-4000-8000-000000000001', label: 'fixture-machine' } as const;

const PROTOCOL_VERSION = 5;

type Files = Fixture['files'];

export const machineFiles: Files = {
  '.config/ai-usage/machine.json': { content: `${JSON.stringify(MACHINE, null, 2)}\n` },
};

/** The text of one engine command, as a client sends it. */
export const engineRequest = (sequence: number, command: JsonValue): string =>
  JSON.stringify({
    command,
    commandId: `20000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`,
    protocolVersion: PROTOCOL_VERSION,
  });

/** A model the reference has a price for, and one nobody can price. */
export const PRICED_MODEL = 'claude-sonnet-4-5-20250929';
export const UNPRICED_MODEL = 'synthetic-unpriced-1';

export interface SyntheticSession {
  readonly at: string;
  readonly id: string;
  readonly inputTokens: number;
  readonly model?: string;
  readonly outputTokens: number;
  /** The directory it worked in. */
  readonly project?: string;
  /** How often the transcript repeats the answer. One call written twice is still one call. */
  readonly timesWritten?: number;
}

/** One Claude Code transcript with one request and its answer. */
export const claudeTranscript = (session: SyntheticSession): Files => {
  const { at, id, inputTokens, model = PRICED_MODEL, outputTokens, project = 'repository', timesWritten = 1 } = session;
  const shared = {
    cwd: `/work/${project}`,
    gitBranch: 'main',
    isSidechain: false,
    sessionId: id,
    timestamp: at,
    userType: 'external',
    version: '2.1.0',
  };
  const request = {
    ...shared,
    message: { content: 'Synthetic request', role: 'user' },
    parentUuid: null,
    type: 'user',
    uuid: `${id}-u`,
  };
  const answers = Array.from({ length: timesWritten }, (_, index) => ({
    ...shared,
    message: {
      content: [{ text: 'Synthetic answer', type: 'text' }],
      id: `msg_${id}`,
      model,
      role: 'assistant',
      stop_reason: 'end_turn',
      type: 'message',
      usage: {
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
        input_tokens: inputTokens,
        output_tokens: outputTokens,
      },
    },
    parentUuid: `${id}-u`,
    requestId: `req_${id}`,
    type: 'assistant',
    uuid: `${id}-a${index}`,
  }));
  const content = [request, ...answers].map((line) => `${JSON.stringify(line)}\n`).join('');
  return { [`.claude/projects/-work-${project.replaceAll('/', '-')}/${id}.jsonl`]: { content, modifiedAt: at } };
};

export interface RolloutReading {
  readonly at: string;
  readonly resetsAt: string;
  readonly usedPercent: number;
}

/** One Codex transcript with the quota Codex noted after each of its answers. */
export const codexRollout = (id: string, startedAt: string, readings: readonly RolloutReading[]): Files => {
  const lines = [
    { payload: { cwd: '/work/repository', id, timestamp: startedAt }, timestamp: startedAt, type: 'session_meta' },
    ...readings.map(({ at, resetsAt, usedPercent }) => ({
      payload: {
        rate_limits: {
          limit_id: 'codex',
          plan_type: 'pro',
          primary: { resets_at: Date.parse(resetsAt) / 1000, used_percent: usedPercent, window_minutes: 300 },
          secondary: null,
        },
        type: 'token_count',
      },
      timestamp: at,
      type: 'event_msg',
    })),
  ];
  const [day = '', time = ''] = startedAt.split('T');
  const name = `rollout-${day}T${time.slice(0, 8).replaceAll(':', '-')}-${id}.jsonl`;
  const content = lines.map((line) => `${JSON.stringify(line)}\n`).join('');
  return {
    [`.codex/sessions/${day.replaceAll('-', '/')}/${name}`]: { content, modifiedAt: readings.at(-1)?.at ?? startedAt },
  };
};

const RATE_LIMITS = 'account/rateLimits/read';

const rateLimits = (usedPercent: number, resetsAt: string) => ({
  accountId: 'synthetic-account',
  rateLimits: {
    limitId: 'codex',
    limitName: 'Codex',
    planType: 'pro',
    primary: { resetsAt: Date.parse(resetsAt) / 1000, usedPercent, windowDurationMins: 300 },
    secondary: null,
  },
});

/** A signed-in Codex that reports one five-hour window. */
export const codexTool = (usedPercent: number, resetsAt: string) => ({
  kind: 'json-rpc' as const,
  results: {
    [RATE_LIMITS]: rateLimits(usedPercent, resetsAt),
    'account/read': {
      account: { email: 'synthetic@example.invalid', planType: 'pro', type: 'chatgpt' },
      requiresOpenaiAuth: true,
    },
    initialize: { userAgent: 'synthetic' },
  },
});

/** The same, with one percent more used each time it is asked, whichever process asks. */
export const codexToolInUse = (resetsAt: string, readings: number): ToolBehaviour => ({
  ...codexTool(0, resetsAt),
  turns: { [RATE_LIMITS]: Array.from({ length: readings }, (_, index) => rateLimits(index, resetsAt)) },
});

export interface QuotaReading {
  readonly accountScope: string;
  readonly observedAt: string;
  readonly resetsAt: string;
  /** Distinct for each source event. A replay repeats it. */
  readonly sequence: number;
  readonly usedPercent: number;
}

/** An authoritative reading of one five-hour Codex window, with the key of the source event it came from. */
export const quotaEvent = ({ accountScope, observedAt, resetsAt, sequence, usedPercent }: QuotaReading): JsonValue => ({
  observation: {
    accountScope,
    machineId: MACHINE.id,
    machineLabel: MACHINE.label,
    observedAt,
    plan: 'pro',
    providerGeneratedAt: null,
    providerKey: 'codex',
    providerLabel: 'Codex',
    source: { confidence: 'authoritative', key: 'codex-app-server', mode: 'poll' },
    state: 'ok',
    windows: [
      {
        blocked: false,
        group: null,
        id: 'codex:primary',
        label: '5h',
        limitSeconds: 18_000,
        remainingPercent: 100 - usedPercent,
        resetsAt,
        scope: 'global',
        usedPercent,
      },
    ],
  },
  sourceEventKey: `synthetic-event-${sequence}`,
});
