import { type ChildProcessByStdio, execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { createInterface, type Interface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { promisify } from 'node:util';
import type { DelegationRequest, DelegationReviewResult } from '@ai-usage/report-core/delegation-contracts';
import { importProviderQuotaBatch } from '@ai-usage/usage-store/testing';
import { runPromise } from 'effect/Effect';
import type { EngineKind, Machine } from './machine';
import { quietMachineTest } from './machine-test';
import { staticQuotaReadings } from './quota-fixture';
import { DECLARED, REVIEW_SETTINGS } from './review-fixture';
import { candidateDirectory } from './web-program';

/**
 * A person at the command line and their assistant, which uses the MCP server. Both programs are those of the candidate.
 * Either one hands reviews to the Claude Code of the machine.
 */

/** Longer than an engine that has just started needs before it answers. */
const LONGEST_MS = 60_000;
/** The assistant, by the name that it gives itself. */
export const ASSISTANT = 'assistant-one';

/** What Claude Code hands in. */
export const REVIEW: DelegationReviewResult = {
  checks: ['read parser.ts'],
  coverage: { notReviewed: [], reviewed: 'parser.ts' },
  findings: [
    {
      detail: 'Nothing says why there are two.',
      evidence: [{ line: 1, path: 'parser.ts' }],
      severity: 'minor',
      title: 'The number of tokens is not explained.',
    },
  ],
  limits: ['no tests were run'],
  summary: 'One finding.',
};

const storeAllowance = async (dbPath: string, now: Date): Promise<void> => {
  const reading = staticQuotaReadings(now).findLast(({ providerKey }) => providerKey === 'claude');
  if (reading === undefined) {
    throw new Error('Claude told nothing of its allowance.');
  }
  const observation = { ...reading, accountScope: DECLARED.accountScope };
  await runPromise(importProviderQuotaBatch({ checkpointUpdates: [], dbPath, items: [{ observation }] }));
};

/** Lets one account review a checkout, beside an engine of this kind. Gives the request for its last commit. */
export const prepare = async (machine: Machine, kind: EngineKind): Promise<DelegationRequest> => {
  const checkoutPath = await machine.checkout();
  await machine.configure({
    delegation: REVIEW_SETTINGS.delegation,
    routing: { executors: [DECLARED], reviewTargets: [{ checkoutPath, label: 'The atlas' }] },
    // These ask a client for its allowance, and the clients of the machine only know reviews.
    sourcePolicies: { 'claude.usage-limits': { enabled: false }, 'codex.usage-limits': { enabled: false } },
  });
  await machine.store(storeAllowance);
  await machine.claudeReviews(REVIEW);
  await machine.startEngine(kind);
  return {
    action: 'read-only-review',
    checkout: { path: checkoutPath },
    constraints: [],
    criteria: ['The last token is kept once.'],
    objective: 'Look at the parser once more.',
    schemaVersion: 1,
    scope: { commit: 'HEAD', kind: 'commit' },
    taskCategory: 'correctness',
  };
};

const programOf = (name: string): string => path.join(candidateDirectory(), 'bin', name);

/** What `ai-usage delegation` answers the person. Its test fails when it does not end, or not well. */
export const commandLine = async <Answer>(
  machine: Machine,
  args: readonly string[],
  request?: DelegationRequest,
): Promise<Answer> => {
  const asked = request === undefined ? [] : ['--request', '-'];
  const running = promisify(execFile)(programOf('ai-usage'), ['delegation', ...args, ...asked, '--json'], {
    cwd: machine.home,
    env: machine.environment,
    killSignal: 'SIGKILL',
    timeout: LONGEST_MS,
  });
  running.child.stdin?.end(JSON.stringify(request));
  return JSON.parse((await running).stdout);
};

/** It asks the MCP server one thing after the other, over the standard input and output of that. */
export class Assistant {
  readonly #answers: Interface;
  readonly #ended: Promise<unknown[]>;
  readonly #server: ChildProcessByStdio<Writable, Readable, null>;
  #asked = 0;

  constructor(machine: Machine) {
    this.#server = spawn(programOf('ai-usage-mcp'), [], {
      cwd: machine.home,
      env: machine.environment,
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    this.#ended = once(this.#server, 'exit');
    this.#answers = createInterface({ input: this.#server.stdout });
  }

  async introducesItself(): Promise<void> {
    await this.#ask('initialize', {
      capabilities: {},
      clientInfo: { name: ASSISTANT, version: '1.0.0' },
      protocolVersion: '2025-11-25',
    });
    this.#say({ method: 'notifications/initialized' });
  }

  /** What this tool of the server gives. */
  async uses<Answer>(tool: string, input: Readonly<Record<string, unknown>>): Promise<Answer> {
    return (await this.#ask('tools/call', { arguments: input, name: tool })).structuredContent;
  }

  /** The server then has nobody to answer, and ends by itself. */
  async leaves(): Promise<void> {
    const late = setTimeout(() => this.#server.kill('SIGKILL'), LONGEST_MS);
    this.#server.stdin.end();
    const [code] = await this.#ended;
    clearTimeout(late);
    if (code !== 0) {
      throw new Error(`The MCP server did not end well: ${code}.`);
    }
  }

  async #ask(method: string, params: Readonly<Record<string, unknown>>) {
    this.#asked += 1;
    const id = this.#asked;
    const answered = once(this.#answers, 'line', { signal: AbortSignal.timeout(LONGEST_MS) });
    this.#say({ id, method, params });
    const [line] = await answered;
    const { id: answers, result } = JSON.parse(line);
    if (answers !== id || result === undefined || result.isError) {
      throw new Error(`The MCP server does not do ${method}: ${line}`);
    }
    return result;
  }

  #say(message: Readonly<Record<string, unknown>>): void {
    this.#server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  }
}

/** The assistant is there before the engine is, as its server needs none to start. */
export const test = quietMachineTest.extend<{ assistant: Assistant }>({
  assistant: async ({ machine }, use) => {
    const assistant = new Assistant(machine);
    try {
      await assistant.introducesItself();
      await use(assistant);
    } finally {
      await assistant.leaves();
    }
  },
});
