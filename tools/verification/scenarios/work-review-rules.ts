import type { JsonValue } from '../digest';
import type { Player, Scenario } from '../replay/replay';
import type { Fixture } from '../sandbox/fixture';
import {
  besideEngine,
  jobIsRunning,
  leftToChance,
  page,
  pageAnswer,
  qualify,
  start as startDelegated,
  startIn,
} from './delegations';
import { listIn, rowsOf } from './projections';
import {
  instant,
  outcomeOf,
  prepareReviews,
  qualifying,
  reviewersAmong,
  reviewFixture,
  SESSION,
  start,
  starting,
} from './review-attempts';
import { CHECKOUT, reviewRequest, SLOW_CHECKOUT } from './reviews';
import { sharedCases } from './shared-cases';
import { stepsOf } from './step-results';
import { MACHINE } from './synthetic';
import {
  claudeQuota,
  reviewerSettingsFor,
  SIGNED_IN_AGAIN,
  SIGNED_IN_BY_KEY,
  SIGNED_IN_ELSEWHERE,
  SIGNED_OUT,
} from './synthetic-reviewer';

const SETTINGS = reviewerSettingsFor(1, [CHECKOUT, SLOW_CHECKOUT]);
const [ALLOWED] = SETTINGS.routing.executors;

/** Others that the owner wrote down beside the one that may review, each with one thing that keeps it from that. */
const OTHERS = {
  elsewhere: { targets: [{ kind: 'project', projectLabel: 'another-project' }] },
  forbidden: { authorization: 'forbidden' },
  paid: { subscription: 'api' },
  unpinned: { accountFingerprint: undefined },
} as const;
const settingsWith = (others: { readonly [key: string]: JsonValue } = {}): Fixture['files'] => ({
  '.config/ai-usage/config.json': { content: `${JSON.stringify({ ...SETTINGS, ...others }, null, 2)}\n` },
});
const CODEX = `declared:${JSON.stringify([MACHINE.id, 'codex', 'nobody'])}`;
const DECLARED = {
  ...SETTINGS,
  routing: {
    ...SETTINGS.routing,
    executors: [
      ALLOWED,
      // With one model each: a page is told of eight candidates and no more.
      ...Object.entries(OTHERS).map(([accountScope, other]) => ({
        ...ALLOWED,
        accountScope,
        alternateModels: undefined,
        ...other,
      })),
      { ...ALLOWED, accountScope: 'nobody', alternateModels: undefined, harness: 'codex' },
    ],
  },
};

/** Nobody looks any more who is signed in: what was seen last is all that is known. */
const NOBODY_LOOKS = settingsWith({
  sourcePolicies: { ...SETTINGS.sourcePolicies, 'executors.capabilities': { enabled: false } },
});

interface Left {
  readonly remains?: number;
  readonly resetsAt?: string;
}
const quotaAt = async (play: Player['play'], minute: number, { remains = 80, resetsAt = instant(600) }: Left = {}) => {
  const event = claudeQuota(instant(minute), resetsAt, remains);
  await play(
    `quota ${minute}`,
    { events: [event], importedAt: instant(minute), kind: 'import-quota' },
    instant(minute),
  );
};

/** A review that a program asks for, with no page. It goes on until the engine ends. */
const DELEGATED = reviewRequest(SLOW_CHECKOUT);
const REFUSALS = [
  'not read lately',
  'used up',
  'to be read again',
  'somebody else',
  'not looked at lately',
  'signed out',
  'paid by request',
] as const;
const NOT_REAL = 'recommendation-not-real';
const WHOSE_QUOTA = 'Quota observation is not established.';

/** What keeps an account from a review: what its owner wrote down, what is left of it, and how old it is what is known. */
export const workReviewRules: Scenario = {
  cases: [
    ...sharedCases('work.review-rules'),
    {
      // Of several accounts nobody can tell whose quota is known, so that not even the one that may review does.
      expected: {
        elsewhere: ['Authorization bound to a target is not established.', WHOSE_QUOTA],
        forbidden: ['Read-only review is forbidden for this candidate.', WHOSE_QUOTA],
        paid: ['API billing is outside the subscription-only policy.', WHOSE_QUOTA],
        subscription: [WHOSE_QUOTA],
        unpinned: [
          'Account identity 5d4bb01ee930fdf2 is observed but not pinned by the declaration; nothing ties the signed-in account to this route.',
          WHOSE_QUOTA,
        ],
        // Another program, which is not on this machine.
        nobody: [
          'Candidate is unavailable.',
          'Account identity observation for the pinned account is not established.',
          WHOSE_QUOTA,
        ],
        // The account that the quota was read of, which the owner said nothing about.
        undeclared: [
          'Review authorization is not established.',
          'Authorization bound to a target is not established.',
          'Verified subscription billing is not established.',
          'Read-only review capability is not established.',
          'Review-capable quality is not established.',
          'Known account scope for quota attribution is not established.',
          'Quota window 7d Opus applicability to this model is not established.',
          'Quota window 7d Opus is exhausted or blocked.',
        ],
      },
      id: 'work.review-rules/who-may-not',
      project: (observation) =>
        Object.fromEntries(
          listIn(pageAnswer(stepsOf(observation, 'looked at').qualified), ['candidates']).map((candidate) => [
            String(candidate.accountScope ?? 'undeclared'),
            candidate.exclusionReasons ?? null,
          ]),
        ),
    },
    {
      expected: {
        'not looked at lately': 'executor-unavailable',
        'not read lately': NOT_REAL,
        'paid by request': NOT_REAL,
        'signed out': 'executor-unavailable',
        // It is looked at once more before anything starts, whatever was known.
        'somebody else': 'identity-changed',
        'to be read again': NOT_REAL,
        'used up': NOT_REAL,
      },
      id: 'work.review-rules/refused',
      project: (observation) =>
        Object.fromEntries(REFUSALS.map((action) => [action, outcomeOf(observation, action, 'start')])),
    },
    {
      expected: [],
      id: 'work.review-rules/nobody-reviews',
      project: ({ actions }) =>
        actions
          .filter(({ calls, name }) => name !== 'handed over' && reviewersAmong(calls).length > 0)
          .map(({ name }) => name),
    },
    {
      // One account does one review at a time, whoever asked for the other one.
      expected: { job: { reason: null, reused: false, state: 'starting' }, review: 'pool-busy' },
      id: 'work.review-rules/beside-one-handed-over',
      project: (observation) => ({
        job: startIn(observation, 'handed over', 'job'),
        review: outcomeOf(observation, 'handed over', 'start'),
      }),
    },
    {
      expected: [['refused', 'codex']],
      id: 'work.review-rules/whose-refusal-it-is',
      project: (observation) =>
        rowsOf(observation, 'looked at', 'review_attempts').map(({ executor_harness: harness, state }) => [
          state ?? null,
          harness ?? null,
        ]),
    },
  ],
  fixture: reviewFixture('work.review-rules', { settings: DECLARED }),
  id: 'work.review-rules',
  perform: async ({ play, write }) => {
    await prepareReviews(play);
    await play(
      'looked at',
      besideEngine({
        qualified: page(qualifying(SESSION.done)),
        codex: page(starting(SESSION.done, CODEX)),
      }),
      instant(3),
    );
    await write(settingsWith());
    const asked = besideEngine({ start: start(SESSION.done) });
    await play('not read lately', asked, instant(18));
    await quotaAt(play, 19, { remains: 0 });
    await play('used up', asked, instant(20));
    await quotaAt(play, 21, { resetsAt: instant(22) });
    await play('to be read again', asked, instant(23));
    await quotaAt(play, 24);
    await write({ ...SIGNED_IN_ELSEWHERE, ...NOBODY_LOOKS });
    await play('somebody else', asked, instant(25));
    await write(SIGNED_IN_AGAIN);
    await quotaAt(play, 54);
    await play('not looked at lately', asked, instant(55));
    await write({ ...settingsWith(), ...SIGNED_OUT });
    await quotaAt(play, 56);
    await play('signed out', asked, instant(57));
    await write(SIGNED_IN_BY_KEY);
    await play('paid by request', asked, instant(58));
    await write(SIGNED_IN_AGAIN);
    await play(
      'handed over',
      besideEngine({
        qualified: qualify(DELEGATED),
        job: startDelegated(DELEGATED, 'qualified', 'synthetic-key-1'),
        running: jobIsRunning('job'),
        start: start(SESSION.done),
      }),
      instant(59),
    );
  },
  undecided: leftToChance('looked at', ...REFUSALS, 'handed over'),
};
