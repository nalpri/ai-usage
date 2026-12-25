import type { JsonValue } from '../digest';
import type { ScriptedAnswer, ToolBehaviour } from '../sandbox/fake-tools';
import type { Fixture } from '../sandbox/fixture';
import { codexTool } from './synthetic';

/** A checkout whose review ends by itself, and one whose review goes on until somebody stops it. */
export const CHECKOUT = '/work/repository';
export const SLOW_CHECKOUT = '/work/slow';

export const HEAD = 'a'.repeat(40);
export const PARENT = 'b'.repeat(40);
export const TREE = 'c'.repeat(40);

/** What the application makes of the account the fake Codex is signed in to. */
export const ACCOUNT = '200a6569bcd71a65';
export const MODEL = 'synthetic-model';
/** The session of the harness that did the review, as it names it. */
export const REVIEW_SESSION = '60000000-0000-4000-8000-000000000001';
const DECLARED_AT = '2026-07-01T00:00:00.000Z';

const headOf = (checkout: string): string => `<work>/${checkout}/.git/HEAD`;
export const checkoutsNamed = (...names: readonly string[]): Fixture['files'] =>
  Object.fromEntries(names.map((name) => [headOf(name), { content: 'ref: refs/heads/main\n' }]));
export const checkoutFiles = checkoutsNamed('repository', 'slow');

const PATCH = `diff --git a/src/total.ts b/src/total.ts
index 1111111..2222222 100644
--- a/src/total.ts
+++ b/src/total.ts
@@ -1 +1 @@
-export const total = 0;
+export const total = 1;
`;

const COMMIT = `tree ${TREE}
parent ${PARENT}
author Synthetic <synthetic@example.invalid> 1784000000 +0000
committer Synthetic <synthetic@example.invalid> 1784000000 +0000

Change the total
`;

const ORIGIN = 'https://github.com/synthetic/repository.git';

/** Checkouts with one commit on another, which is all that is ever asked of them. */
const ONE_COMMIT: readonly ScriptedAnswer[] = [
  { asked: ['rev-parse', '--show-toplevel'], stdout: '<directory>\n' },
  { asked: ['rev-parse', '--show-prefix'], stdout: '\n' },
  { asked: ['--end-of-options', 'HEAD^{commit}'], stdout: `${HEAD}\n` },
  { asked: ['rev-list', '--parents'], stdout: `${HEAD} ${PARENT}\n` },
  { asked: ['remote', '-v'], stdout: `origin\t${ORIGIN} (fetch)\norigin\t${ORIGIN} (push)\n` },
  { asked: ['config', '--get', 'user.email'], stdout: 'synthetic@example.invalid\n' },
  { asked: ['cat-file', 'commit'], stdout: COMMIT },
  { asked: ['diff-tree'], stdout: PATCH },
  { asked: ['status', '--porcelain=v1'] },
  // A revision nobody has.
  { asked: ['rev-parse', '--verify'], code: 1 },
];

/** Git, with what is different in some checkouts before what is the same in all of them. */
export const gitWith = (...answers: readonly ScriptedAnswer[]): ToolBehaviour => ({
  answers: [...answers, ...ONE_COMMIT],
  kind: 'script',
});
export const gitTool = gitWith();

export const FINDING = {
  detail: 'The total starts at one.',
  evidence: [{ line: 1, path: 'src/total.ts' }],
  severity: 'major',
  title: 'Wrong total',
};

const REVIEW = {
  checks: ['read the patch'],
  coverage: { notReviewed: [], reviewed: 'src/total.ts' },
  findings: [FINDING],
  limits: [],
  summary: 'One synthetic finding.',
};

const lines = (...events: readonly JsonValue[]): string => events.map((event) => `${JSON.stringify(event)}\n`).join('');

const STARTED = { thread_id: REVIEW_SESSION, type: 'thread.started' };

const REVIEW_FLAGS = [
  '--color',
  '--config',
  '--cd',
  '--disable',
  '--ignore-rules',
  '--ignore-user-config',
  '--json',
  '--model',
  '--output-last-message',
  '--output-schema',
  '--sandbox',
  '--skip-git-repo-check',
];

/** Long enough for the application to have answered whoever asked for the review, and for them to look at it once. */
const THINKS_MS = 1000;

const reviewing: Omit<ScriptedAnswer, 'asked'> = {
  afterMs: THINKS_MS,
  reads: true,
  schema: '--output-schema',
  variables: ['AI_USAGE_DELEGATION_DEPTH'],
};

/** A signed-in Codex with a quota, which reviews what it is given. */
export const reviewingCodex = (usedPercent: number, resetsAt: string): ToolBehaviour => ({
  answers: [
    { asked: ['app-server'], results: codexTool(usedPercent, resetsAt).results },
    { asked: ['--version'], stdout: 'codex-cli 0.200.0\n' },
    { asked: ['login', 'status'], stdout: 'Logged in using ChatGPT\n' },
    { asked: ['exec', '--help'], stdout: `${REVIEW_FLAGS.join('\n')}\n` },
    { ...reviewing, asked: ['exec', '-C', SLOW_CHECKOUT], stays: true, stdout: lines(STARTED) },
    {
      ...reviewing,
      asked: ['exec', '-C', CHECKOUT],
      stdout: lines(
        STARTED,
        { item: { text: JSON.stringify(REVIEW), type: 'agent_message' }, type: 'item.completed' },
        { type: 'turn.completed', usage: { cached_input_tokens: 20, input_tokens: 100, output_tokens: 30 } },
      ),
    },
  ],
  kind: 'script',
});

/** The one account that reviews, for the work it is paid for. */
export const REVIEW_ROUTES = [{ accountScope: ACCOUNT, context: 'personal', harness: 'codex' }];

/** What the owner of a machine wrote down: who may review, on which account, and where. */
export const reviewSettings = (delegation: { readonly [key: string]: JsonValue } = { routes: REVIEW_ROUTES }) => ({
  delegation,
  routing: {
    executors: [
      {
        accountFingerprint: ACCOUNT,
        accountScope: ACCOUNT,
        authorization: 'allowed',
        capabilities: ['read-only-review'],
        declaredAt: DECLARED_AT,
        effort: 'high',
        harness: 'codex',
        model: MODEL,
        quality: 'review-capable',
        subscription: 'verified',
        targets: [{ kind: 'any-local-session' }],
      },
    ],
    reviewTargets: [CHECKOUT, SLOW_CHECKOUT].map((checkoutPath) => ({ checkoutPath })),
  },
});

export const reviewRequest = (checkout = CHECKOUT, others: { readonly [key: string]: JsonValue } = {}) => ({
  action: 'read-only-review',
  checkout: { path: checkout },
  constraints: ['Do not review generated files'],
  criteria: ['Name every wrong total'],
  objective: 'Check the synthetic change.',
  schemaVersion: 1,
  scope: { commit: 'HEAD', kind: 'commit' },
  taskCategory: 'correctness',
  ...others,
});
