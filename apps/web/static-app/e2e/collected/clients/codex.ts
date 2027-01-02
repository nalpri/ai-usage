import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { isRecord } from '@ai-usage/report-core/datasets';
import { CODEX_LOG, CODEX_MODE, CODEX_REVIEW_MS } from './said';

/**
 * A Codex that is signed in, and reviews what its app server is given. A file in the home that the first argument names
 * says how: `success` hands in a result, `hold` goes on until it is told to stop. Every request is noted in another one.
 */

const [home = '', ...args] = process.argv.slice(2);
const IDS = { threadId: 'native-thread-1', turnId: 'native-turn-1' };
const TURNED_OFF = [
  'apps',
  'browser_use',
  'computer_use',
  'goals',
  'hooks',
  'image_generation',
  'memories',
  'multi_agent',
  'plugins',
  'shell_tool',
];

const send = (message: Readonly<Record<string, unknown>>): void => {
  process.stdout.write(`${JSON.stringify(message)}\n`);
};
const inSeconds = (seconds: number): number => Math.floor(Date.now() / 1000) + seconds;

const allowance = () => ({
  accountId: 'fixture-account',
  ordinaryUsageAllowed: true,
  rateLimits: {
    credits: { balance: null, hasCredits: false, unlimited: false },
    individualLimit: null,
    limitId: 'codex',
    normalModelSlug: null,
    planType: 'pro',
    primary: { resetsAt: inSeconds(3600), usedPercent: 20, windowDurationMins: 300 },
    rateLimitReachedType: null,
    secondary: { resetsAt: inSeconds(86_400), usedPercent: 25, windowDurationMins: 10_080 },
    spendControlReached: false,
  },
  rateLimitsByLimitId: null,
});

const begin = (params: Readonly<Record<string, unknown>>) => ({
  approvalPolicy: 'never',
  model: params.model,
  modelProvider: 'openai',
  reasoningEffort: (isRecord(params.config) ? params.config.model_reasoning_effort : undefined) ?? null,
  sandbox: { networkAccess: false, type: 'readOnly' },
  thread: { id: IDS.threadId },
});

const review = (): void => {
  send({ method: 'item/agentMessage/delta', params: { ...IDS, delta: 'Partial review' } });
  if (readFileSync(path.join(home, CODEX_MODE), 'utf8') !== 'success') {
    return;
  }
  setTimeout(() => {
    const text = 'No findings in supplied patch. Coverage: supplied commit only.';
    send({ method: 'item/completed', params: { ...IDS, item: { text, type: 'agentMessage' } } });
    endTurn('completed');
  }, CODEX_REVIEW_MS);
};
const endTurn = (status: 'completed' | 'interrupted'): void =>
  send({ method: 'turn/completed', params: { threadId: IDS.threadId, turn: { id: IDS.turnId, status } } });

const handle = (request: Readonly<Record<string, unknown>>): void => {
  const reply = (result: unknown): void => send({ id: request.id, result });
  switch (request.method) {
    case 'initialize':
      reply({ userAgent: 'fixture' });
      break;
    case 'account/read':
      reply({
        account: { email: 'review@example.test', planType: 'pro', type: 'chatgpt' },
        requiresOpenaiAuth: true,
      });
      break;
    case 'account/rateLimits/read':
      reply(allowance());
      break;
    case 'config/read':
      reply({
        config: {
          features: Object.fromEntries(TURNED_OFF.map((feature) => [feature, false])),
          mcp_servers: { fixture: { enabled: true } },
          model_provider: 'openai',
          project_doc_max_bytes: 0,
          web_search: 'disabled',
        },
      });
      break;
    case 'thread/start':
      reply(begin(isRecord(request.params) ? request.params : {}));
      break;
    case 'mcpServerStatus/list':
      reply({ data: [], nextCursor: null });
      break;
    case 'turn/start':
      reply({ turn: { id: IDS.turnId, status: 'inProgress' } });
      review();
      break;
    case 'turn/interrupt':
      reply({});
      endTurn('interrupted');
      break;
    default:
  }
};

if (args[0] === '--version') {
  process.stdout.write('codex-cli 0.163.0\n');
} else if (args[0] === 'login' && args[1] === 'status') {
  process.stdout.write('Logged in using ChatGPT\n');
} else if (args[0] === 'app-server') {
  for await (const line of createInterface({ input: process.stdin })) {
    appendFileSync(path.join(home, CODEX_LOG), `${line}\n`);
    handle(JSON.parse(line));
  }
} else {
  process.exitCode = 9;
}
