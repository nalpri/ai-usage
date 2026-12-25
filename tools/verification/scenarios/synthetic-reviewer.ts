import type { JsonValue } from '../digest';
import type { ToolBehaviour } from '../sandbox/fake-tools';
import type { Fixture } from '../sandbox/fixture';
import { CHECKOUT, SLOW_CHECKOUT } from './reviews';
import { MACHINE } from './synthetic';

/** What the application makes of the account that the fake Claude is signed in to. */
const ACCOUNT = '5d4bb01ee930fdf2';
const ACCOUNT_SCOPE = 'subscription';
const MODEL = 'synthetic-model';
const OTHER_MODEL = 'synthetic-model-2';

const NAMED = `declared:${JSON.stringify([MACHINE.id, 'claude-code', ACCOUNT_SCOPE])}`;
/** The two ways to do a review here: one account, and either of its models. */
export const CANDIDATE = NAMED;
export const OTHER_CANDIDATE = `${NAMED}:model:1:${OTHER_MODEL}`;

const ACCOUNT_FILE = 'claude/account.json';
const signedInTo = (orgId: string): Fixture['files'] => ({
  [`<work>/${ACCOUNT_FILE}`]: {
    content: JSON.stringify({ authMethod: 'claude.ai', email: 'synthetic@example.invalid', loggedIn: true, orgId }),
  },
});

/** Somebody signs in to another account between two actions. */
export const SIGNED_IN_ELSEWHERE = signedInTo('another-organization');
export const SIGNED_IN_AGAIN = signedInTo('synthetic-organization');

/** The session of the harness that did the review, as it names it. */
export const REVIEW_SESSION = '60000000-0000-4000-8000-000000000001';
const lines = (...events: readonly JsonValue[]): string => events.map((event) => `${JSON.stringify(event)}\n`).join('');
const STARTED = { model: MODEL, session_id: REVIEW_SESSION, subtype: 'init', type: 'system' };
export const REVIEW = 'The total starts at one.';
const REVIEWED = lines(STARTED, {
  duration_ms: 1200,
  is_error: false,
  num_turns: 3,
  result: REVIEW,
  session_id: REVIEW_SESSION,
  subtype: 'success',
  type: 'result',
});

const FLAGS = [
  '--allowedTools',
  '--disallowedTools',
  '--effort',
  '--max-turns',
  '--model',
  '--output-format',
  '--permission-mode',
  '--print',
  '--safe-mode',
  '--session-id',
  '--setting-sources',
  '--strict-mcp-config',
  '--tools',
  '--verbose',
];

/** Long enough for the application to have answered whoever asked for the review, and for them to look at it once. */
const THINKS_MS = 1000;
const reviewing = { afterMs: THINKS_MS, asked: ['-p'], reads: true } as const;

/** A signed-in Claude. Its review of one checkout ends by itself, and that of any other one goes on. */
export const reviewingClaude: ToolBehaviour = {
  answers: [
    { asked: ['--version'], stdout: '2.1.303 (Claude Code)\n' },
    { asked: ['--help'], stdout: `${FLAGS.join('\n')}\n` },
    { asked: ['auth', 'status'], stdoutOf: `/work/${ACCOUNT_FILE}` },
    { ...reviewing, stdoutOf: '/work/claude<directory>/review.jsonl' },
    { ...reviewing, stays: true, stdout: lines(STARTED) },
  ],
  kind: 'script',
};

export const reviewerFiles: Fixture['files'] = {
  ...SIGNED_IN_AGAIN,
  [`<work>/claude${CHECKOUT}/review.jsonl`]: { content: REVIEWED },
};

/** What the owner of the machine wrote down: who may review, on which account, and where. */
export const reviewerSettings = {
  delegation: { routes: [{ accountScope: ACCOUNT_SCOPE, context: 'personal', harness: 'claude-code' }] },
  routing: {
    executors: [
      {
        accountFingerprint: ACCOUNT,
        accountScope: ACCOUNT_SCOPE,
        alternateModels: [OTHER_MODEL],
        authorization: 'allowed',
        capabilities: ['read-only-review'],
        declaredAt: '2026-07-01T00:00:00.000Z',
        effort: 'high',
        harness: 'claude-code',
        model: MODEL,
        quality: 'review-capable',
        subscription: 'verified',
        targets: [{ kind: 'any-local-session' }],
      },
    ],
    reviewTargets: [CHECKOUT, SLOW_CHECKOUT].map((checkoutPath) => ({ checkoutPath })),
  },
  // The application asks the tool itself for its quotas otherwise, in a conversation that no fake tool has.
  sourcePolicies: { 'claude.usage-limits': { enabled: false } },
};

/** What is left of the subscription, as Claude tells it. */
export const claudeQuota = (observedAt: string, resetsAt: string): JsonValue => ({
  observation: {
    accountScope: null,
    machineId: MACHINE.id,
    machineLabel: MACHINE.label,
    observedAt,
    plan: 'max',
    providerGeneratedAt: null,
    providerKey: 'claude',
    providerLabel: 'Claude',
    source: { confidence: 'authoritative', key: 'claude-agent-sdk', mode: 'poll' },
    state: 'ok',
    windows: [
      {
        blocked: false,
        group: '5h',
        id: 'session',
        label: '5h',
        limitSeconds: null,
        remainingPercent: 80,
        resetsAt,
        scope: 'global',
        usedPercent: 20,
      },
    ],
  },
  sourceEventKey: 'synthetic-event-1',
});
