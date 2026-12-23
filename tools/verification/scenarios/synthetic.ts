import type { JsonValue } from '../digest';
import type { HttpRequest } from '../replay/action';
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

/** A procedure call as the browser client of the reference frames it. */
export const procedureCall = (method: 'GET' | 'POST', procedure: string, input: JsonValue = {}): HttpRequest => {
  const path = `/rpc/${procedure.replaceAll('.', '/')}`;
  const headers = { 'sec-fetch-site': 'same-origin' };
  return method === 'GET'
    ? { headers, method, path: `${path}?data=${encodeURIComponent(JSON.stringify({ json: input }))}` }
    : {
        body: JSON.stringify({ json: input }),
        headers: { ...headers, 'content-type': 'application/json' },
        method,
        path,
      };
};

/** A model the reference has a price for, and one nobody can price. */
export const PRICED_MODEL = 'claude-sonnet-4-5-20250929';
export const UNPRICED_MODEL = 'synthetic-unpriced-1';

export interface SyntheticSession {
  readonly at: string;
  readonly id: string;
  readonly inputTokens: number;
  readonly model?: string;
  readonly outputTokens: number;
  /** How often the transcript repeats the answer. One call written twice is still one call. */
  readonly timesWritten?: number;
}

/** One Claude Code transcript with one request and its answer. */
export const claudeTranscript = (session: SyntheticSession): Files => {
  const { at, id, inputTokens, model = PRICED_MODEL, outputTokens, timesWritten = 1 } = session;
  const shared = {
    cwd: '/work/repository',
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
  return { [`.claude/projects/-work-repository/${id}.jsonl`]: { content, modifiedAt: at } };
};

/** A signed-in Codex that reports one five-hour window. */
export const codexTool = (usedPercent: number, resetsAt: string): ToolBehaviour => ({
  kind: 'json-rpc',
  results: {
    'account/rateLimits/read': {
      accountId: 'synthetic-account',
      rateLimits: {
        limitId: 'codex',
        limitName: 'Codex',
        planType: 'pro',
        primary: { resetsAt: Date.parse(resetsAt) / 1000, usedPercent, windowDurationMins: 300 },
        secondary: null,
      },
    },
    'account/read': {
      account: { email: 'synthetic@example.invalid', planType: 'pro', type: 'chatgpt' },
      requiresOpenaiAuth: true,
    },
    initialize: { userAgent: 'synthetic' },
  },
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
