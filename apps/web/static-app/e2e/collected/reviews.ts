import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ProviderQuotaObservation } from '@ai-usage/report-core/provider-quota';
import { normalizeCodexAppServerQuotaObservation } from '@ai-usage/report-core/provider-quota';
import type { Step } from '../store';
import { codexDirectory, jsonLines } from './histories';

/**
 * What an operator has who lets Claude Code, and maybe Codex, make reviews: the accounts that he declares, the checkout
 * that one of his Sessions works in, and what both accounts have left.
 */

interface Identity {
  readonly id: string;
  readonly label: string;
}

const CLAUDE_ACCOUNT = 'fixture';
/** The name that the application gives to the account that the stand-in for Codex is signed in to. */
export const CODEX_ACCOUNT = createHash('sha256')
  .update('ai-usage codex account v1\nfixture-account\nreview@example.test')
  .digest('hex')
  .slice(0, 16);
/** The subject of the commit that is reviewed. */
export const REVIEWED_SUBJECT = 'fixture: change the review target';
/** Where the Session that waits works, from its repository. */
const WORKTREE = '.claude/worktrees/checkout-3';

export const claudeCandidateId = (machineId: string): string =>
  `declared:${JSON.stringify([machineId, 'claude-code', CLAUDE_ACCOUNT])}`;

const AUTHOR = {
  GIT_AUTHOR_DATE: '2026-07-01T08:00:00Z',
  GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_AUTHOR_NAME: 'Fixture',
  GIT_COMMITTER_DATE: '2026-07-01T08:00:00Z',
  GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'Fixture',
};

const declared = (harness: 'claude-code' | 'codex', accountScope: string, declaredAt: string) => ({
  accountScope,
  authorization: 'allowed',
  capabilities: ['read-only-review'],
  declaredAt,
  harness,
  quality: 'review-capable',
  subscription: 'verified',
  targets: [{ kind: 'any-local-session' }],
});

/** The settings. An account is asked only when its owner says what it is for. */
export const reviewSettings = (repository: string, now: Date, withCodex: boolean) => {
  const codexRoute = { accountScope: CODEX_ACCOUNT, context: 'personal', harness: 'codex' };
  const codex = {
    ...declared('codex', CODEX_ACCOUNT, now.toISOString()),
    accountFingerprint: CODEX_ACCOUNT,
    alternateModels: ['gpt-6-sol'],
    effort: 'high',
    model: 'gpt-6-astra',
  };
  return {
    delegation: {
      routes: [
        { accountScope: CLAUDE_ACCOUNT, context: 'personal', harness: 'claude-code' },
        ...(withCodex ? [codexRoute] : []),
      ],
    },
    routing: {
      executors: [declared('claude-code', CLAUDE_ACCOUNT, '2026-07-01T08:00:00.000Z'), ...(withCodex ? [codex] : [])],
      reviewTargets: [{ checkoutPath: repository, label: 'fixture checkout' }],
    },
  };
};

interface NativeCodex {
  readonly binary: string;
  readonly effort: string;
  readonly home: string;
  readonly model: string;
}

/** The Codex of the host that a person lets the tests start. */
export const nativeCodex = (): NativeCodex => {
  const named = (name: string): string => {
    const value = process.env[`AI_USAGE_NATIVE_CODEX_${name}`];
    if (value === undefined) {
      throw new Error(`AI_USAGE_NATIVE_CODEX_${name} has to be given.`);
    }
    return value;
  };
  const codex = { binary: named('BINARY'), effort: named('EFFORT'), home: named('HOME'), model: named('MODEL') };
  if (!(path.isAbsolute(codex.binary) && path.isAbsolute(codex.home))) {
    throw new Error('The Codex of the host and its home are named by their whole path.');
  }
  return codex;
};

/** The settings for that Codex. Its account is not known before the engine has asked it, and is told later. */
export const nativeReviewSettings = (
  repository: string,
  now: Date,
  { effort, model }: NativeCodex,
  account?: string,
) => {
  const { routing } = reviewSettings(repository, now, false);
  const codex = { ...declared('codex', account ?? 'native-subscription', now.toISOString()), effort, model };
  return {
    delegation: { routes: account ? [{ accountScope: account, context: 'personal', harness: 'codex' }] : [] },
    routing: { ...routing, executors: [account ? { ...codex, accountFingerprint: account } : codex] },
  };
};

/** Two commits, so that there is one to review and one to compare it with. */
export const writeReviewedCheckout = async (repository: string): Promise<void> => {
  const checkout = path.join(repository, WORKTREE);
  await mkdir(checkout, { recursive: true });
  const git = async (...args: readonly string[]): Promise<void> => {
    const run = Bun.spawn(['git', '-c', 'core.hooksPath=/dev/null', ...args], {
      cwd: checkout,
      env: { ...AUTHOR, GIT_CONFIG_NOSYSTEM: '1', HOME: checkout, PATH: process.env.PATH ?? '' },
      stderr: 'inherit',
      stdout: 'ignore',
    });
    if ((await run.exited) !== 0) {
      throw new Error(`git ${args[0]} failed.`);
    }
  };
  await git('init', '-q', '-b', 'main');
  await writeFile(path.join(checkout, 'a.ts'), 'export const value = 1;\n');
  await git('add', 'a.ts');
  await git('commit', '-q', '-m', 'fixture: first');
  await writeFile(path.join(checkout, 'a.ts'), 'export const value = 2;\n');
  await git('commit', '-q', '-am', REVIEWED_SUBJECT);
};

/** What is left of the allowance of Claude. Nothing else tells it, since no machine of a test has a credential. */
export const claudeAllowance = (machine: Identity, now: Date): Step => {
  const observation: ProviderQuotaObservation = {
    accountScope: null,
    machineId: machine.id,
    machineLabel: machine.label,
    observedAt: now.toISOString(),
    plan: 'max',
    providerGeneratedAt: null,
    providerKey: 'claude',
    providerLabel: 'Claude',
    source: { confidence: 'authoritative', key: 'work-attempt-e2e-fixture', mode: 'poll' },
    state: 'ok',
    windows: [
      {
        blocked: false,
        group: '5h',
        id: 'five_hour',
        label: '5h',
        limitSeconds: 18_000,
        remainingPercent: 70,
        resetsAt: new Date(now.getTime() + 3 * 3_600_000).toISOString(),
        scope: 'global',
        usedPercent: 30,
      },
    ],
  };
  return { importedAt: now, items: [{ observation }], step: 'import-quota' };
};

/** The same of Codex. A review still asks the client itself what it may use. */
export const codexAllowance = (machine: Identity, now: Date, account = CODEX_ACCOUNT): Step => {
  const inSeconds = (seconds: number): number => Math.floor(now.getTime() / 1000) + seconds;
  const observation = normalizeCodexAppServerQuotaObservation({
    accountScope: account,
    machineId: machine.id,
    machineLabel: machine.label,
    observedAt: now,
    result: {
      rateLimits: {
        planType: 'pro',
        primary: { resetsAt: inSeconds(3600), usedPercent: 20, windowDurationMins: 300 },
        secondary: { resetsAt: inSeconds(86_400), usedPercent: 25, windowDurationMins: 10_080 },
      },
    },
  });
  return { importedAt: now, items: [{ observation }], step: 'import-quota' };
};

type Events = readonly Record<string, unknown>[];

/**
 * Codex worked in the checkout that is reviewed, where it asked something that nobody answered. It also did two months
 * before in another project what it did there.
 */
export const moveCodexToReviewedCheckout = async (home: string, repository: string, rollout: string): Promise<void> => {
  const events = (await readFile(rollout, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const change = (ofType: (type: unknown, payload: Record<string, unknown>) => Record<string, unknown>): Events =>
    events.map((event) => ({ ...event, payload: { ...event.payload, ...ofType(event.type, event.payload) } }));
  const old = change((type, payload) => {
    if (type === 'session_meta') {
      return { cwd: path.join(home, 'work/hidden-context'), id: 'codex-old-context' };
    }
    return payload.type === 'user_message' ? { message: 'Old scoped exploration' } : {};
  }).map((event) => ({
    ...event,
    timestamp: new Date(Date.parse(String(event.timestamp)) - 60 * 86_400_000).toISOString(),
  }));
  await writeFile(
    path.join(codexDirectory(home), 'rollout-2026-05-03T09-00-00-codex-old-context.jsonl'),
    jsonLines(...old),
  );
  const moved = change((type) => (type === 'session_meta' ? { cwd: path.join(repository, WORKTREE) } : {}));
  await writeFile(rollout, jsonLines(...moved));
  const questions = [
    {
      options: [
        { description: 'Retain context', label: 'Keep' },
        { description: 'Defer', label: 'Later' },
      ],
      title: 'Keep the scoped context available across worktrees?',
    },
  ];
  await appendFile(
    rollout,
    // Codex writes the time and the kinds first, and a reader looks for them there.
    jsonLines(
      {
        timestamp: '2026-07-02T09:04:00.000Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: 'request_user_input_async',
          call_id: 'fixture-native-question',
          arguments: JSON.stringify({ questions }),
        },
      },
      {
        timestamp: '2026-07-02T09:04:01.000Z',
        type: 'response_item',
        payload: {
          type: 'function_call_output',
          call_id: 'fixture-native-question',
          output: JSON.stringify({ accepted: true }),
        },
      },
    ),
  );
};
