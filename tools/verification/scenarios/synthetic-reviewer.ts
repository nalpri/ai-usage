import type { JsonValue } from '../digest';
import { LONGEST_MS } from '../replay/measured-durations';
import type { ScriptedAnswer, ToolBehaviour } from '../sandbox/fake-tools';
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
const accountIs = (account: { readonly [key: string]: JsonValue }): Fixture['files'] => ({
  [`<work>/${ACCOUNT_FILE}`]: { content: JSON.stringify(account) },
});
const signedInTo = (orgId: string, authMethod = 'claude.ai'): Fixture['files'] =>
  accountIs({ authMethod, email: 'synthetic@example.invalid', loggedIn: true, orgId });

/** Somebody signs in to another account between two actions. */
export const SIGNED_IN_ELSEWHERE = signedInTo('another-organization');
export const SIGNED_OUT = accountIs({ loggedIn: false });
export const SIGNED_IN_AGAIN = signedInTo('synthetic-organization');
/** The same account, with a key that every request is paid by. */
export const SIGNED_IN_BY_KEY = signedInTo('synthetic-organization', 'api_key');

/** The session of the harness that did the review, as it names it. */
export const REVIEW_SESSION = '60000000-0000-4000-8000-000000000001';
export const lines = (...events: readonly JsonValue[]): string =>
  events.map((event) => `${JSON.stringify(event)}\n`).join('');
export const STARTED = { model: MODEL, session_id: REVIEW_SESSION, subtype: 'init', type: 'system' };
export const REVIEW = 'The total starts at one.';
/** Longer than any review goes on, so that no clock beside it can measure this. */
export const SAID_MS = LONGEST_MS * 2 + 41_007;
export const RESULT = {
  duration_ms: SAID_MS,
  is_error: false,
  num_turns: 3,
  result: REVIEW,
  session_id: REVIEW_SESSION,
  subtype: 'success',
  type: 'result',
};

/** What its help names. It takes `--max-turns` too, and does not say so. */
const FLAGS = [
  '--allowedTools',
  '--disallowedTools',
  '--effort',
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
const REVIEWING = { asked: ['-p'], reads: true } as const;

const HELP_FILE = 'claude/help.txt';
/** What its help says, without some of it. */
export const helpFile = (...without: readonly string[]): Fixture['files'] => ({
  [`<work>/${HELP_FILE}`]: { content: `${FLAGS.filter((flag) => !without.includes(flag)).join('\n')}\n` },
});

/** A signed-in Claude that reviews in one of these ways. Each of them is asked for a review, and reads the whole of it. */
export const clientOf = (...reviews: readonly Omit<ScriptedAnswer, 'asked' | 'reads'>[]): ToolBehaviour => ({
  answers: [
    { asked: ['--version'], stdout: '2.1.303 (Claude Code)\n' },
    { asked: ['--help'], stdoutOf: `/work/${HELP_FILE}` },
    { asked: ['auth', 'status'], stdoutOf: `/work/${ACCOUNT_FILE}` },
    ...reviews.map((review) => ({ ...REVIEWING, ...review })),
  ],
  kind: 'script',
});

const thinking = { afterMs: THINKS_MS, tellsVariables: true, variables: ['HOME', 'PATH'] } as const;
/** Its review of one checkout ends by itself, and that of any other one goes on. */
export const reviewingClaude = clientOf(
  { ...thinking, stdoutOf: '/work/claude<directory>/review.jsonl' },
  { ...thinking, stays: true, stdout: lines(STARTED) },
);

export const reviewerFiles: Fixture['files'] = {
  ...SIGNED_IN_AGAIN,
  ...helpFile(),
  [`<work>/claude${CHECKOUT}/review.jsonl`]: { content: lines(STARTED, RESULT) },
};

/** What the owner of the machine wrote down: who may review, on which account, how many at once, and where. */
export const reviewerSettingsFor = (atOnce: number, checkouts: readonly string[]) => ({
  delegation: {
    defaults: { maxConcurrentPerPool: atOnce },
    routes: [{ accountScope: ACCOUNT_SCOPE, context: 'personal', harness: 'claude-code' }],
  },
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
    reviewTargets: checkouts.map((checkoutPath) => ({ checkoutPath })),
  },
  // The application asks the tool itself for its quotas otherwise, in a conversation that no fake tool has.
  sourcePolicies: { 'claude.usage-limits': { enabled: false } },
});
export const reviewerSettings = reviewerSettingsFor(1, [CHECKOUT, SLOW_CHECKOUT]);

/** What is left of the subscription, as Claude tells it. */
export const claudeQuota = (observedAt: string, resetsAt: string, remainingPercent = 80): JsonValue => ({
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
        remainingPercent,
        resetsAt,
        scope: 'global',
        usedPercent: 100 - remainingPercent,
      },
      // Used up, and not for the model that reviews.
      {
        blocked: true,
        group: '7d',
        id: 'weekly-opus',
        label: '7d Opus',
        limitSeconds: null,
        remainingPercent: 0,
        resetsAt,
        scope: 'model',
        usedPercent: 100,
      },
    ],
  },
  sourceEventKey: `synthetic-event-${observedAt}`,
});
