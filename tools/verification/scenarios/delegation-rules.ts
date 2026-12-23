import type { JsonValue } from '../digest';
import { type Observation, type Step, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import {
  besideEngine,
  delegationFixture,
  leftToChance,
  page,
  pageAnswer,
  qualify,
  start,
  startIn,
} from './delegations';
import { CHECKOUT, REVIEW_ROUTES, reviewRequest, reviewSettings } from './reviews';
import { sharedCases } from './shared-cases';
import { cli, stepsOf } from './step-results';

const AT = new Date(Date.UTC(2026, 6, 15, 12)).toISOString();

const REQUEST = reviewRequest();

interface Rules {
  readonly [key: string]: JsonValue;
}

const withRules = (rules: readonly Rules[], defaults: Rules = {}) => ({
  defaults,
  routes: REVIEW_ROUTES,
  rules,
});

/** Writes the rules over those that an earlier step was shown. */
const save = (seen: string, delegation: Rules): readonly [string, Rules] => [
  'delegation.saveSettings',
  { delegation, expectedRevision: `<from ${seen}/value/revision>` },
];

const NOT_HERE = { effect: 'forbid', id: 'not-here', match: { repository: 'synthetic/repository' } };
const NOT_FOR_THIS_ACCOUNT = {
  effect: 'forbid',
  id: 'not-for-this-account',
  match: { githubAccount: 'synthetic-login' },
};
const ONCE = { effect: 'require', id: 'once', match: {}, require: { maxAttempts: 1, reservePercent: 50 } };

const RULES_IN_THE_END = withRules([], { qualificationTtlSeconds: 60 });

/** What a caller is told of the one account there is: whether it may be used, what stops it and which rules say so. */
const qualificationIn = (observation: Observation, step: string): JsonValue => {
  const answer = valueAt(stepsOf(observation, 'ruled')[step] ?? null, ['stdout']) ?? null;
  const rules = valueAt(answer, ['appliedRules']);
  return {
    blockers: valueAt(answer, ['routes', 0, 'blockers']) ?? null,
    outcome: valueAt(answer, ['outcome']) ?? null,
    requirements: valueAt(answer, ['routes', 0, 'requirements']) ?? null,
    rules: Array.isArray(rules)
      ? rules.map((rule: JsonValue) => [valueAt(rule, ['id']) ?? null, valueAt(rule, ['applies']) ?? null])
      : null,
    validUntil: valueAt(answer, ['validUntil']) ?? null,
  };
};

const refusalIn = (observation: Observation, step: string): JsonValue => {
  const result = stepsOf(observation, 'ruled')[step] ?? null;
  const stderr = valueAt(result, ['stderr']);
  return stderr === '' ? (valueAt(result, ['stdout', 'refusal', 'reason']) ?? null) : (stderr ?? null);
};

const NOBODY_QUALIFIED = ['--qualification', '50000000-0000-4000-8000-000000000001', '--route', 'any'];

/** Requests that are refused whatever the rules say. */
const REFUSED: Readonly<Record<string, Step>> = {
  'another field': qualify({ ...REQUEST, extra: true }),
  'no such change': qualify(reviewRequest(CHECKOUT, { scope: { commit: 'unheard-of', kind: 'commit' } })),
  'no such checkout': qualify(reviewRequest('/work/nothing')),
  'not a review': qualify(reviewRequest(CHECKOUT, { action: 'commit' })),
  'outside the checkouts': qualify(reviewRequest('/work')),
};

const DEFAULTS = { identityEvidence: 'declared', maxAttempts: 2, maxConcurrent: 1, reservePercent: 20 };
const FOR_TEN_MINUTES = '2026-07-15T12:10:00.000Z';

/** Who may review is what the owner of the machine wrote down, read again before anything starts. */
export const delegationRules: Scenario = {
  cases: [
    ...sharedCases('delegation.rules', {
      endings: ['another field', 'not a review'].map((step) => ({
        action: 'ruled',
        ending: 'exited 1',
        process: `${step}: command`,
      })),
      files: [
        {
          action: 'ruled',
          change: 'modified',
          // The accounts and the checkouts that no save spoke of are still there.
          content: reviewSettings(RULES_IN_THE_END),
          kind: 'file',
          mode: '600',
          path: '<home>/.config/ai-usage/config.json',
        },
      ],
    }),
    {
      expected: {
        invalid: {
          code: 'InvalidInput',
          data: {
            issues: [{ path: 'delegation.rules[1].effect', reason: "must be 'forbid', 'restrict', 'require'" }],
            reason: 'invalid-configuration',
          },
        },
        saved: 'written',
        // Whoever read the settings before somebody else changed them reads them again.
        stale: { code: 'Conflict', isToldTheRevision: true },
      },
      id: 'delegation.rules/saved-over-what-was-read',
      project: (observation) => {
        const { forbidden } = stepsOf(observation, 'ruled');
        const [invalid = null, saved = null, stale = null] = [0, 1, 2].map((index) => pageAnswer(forbidden, index));
        return {
          invalid,
          saved: valueAt(saved, ['result']) ?? null,
          stale: {
            code: valueAt(stale, ['code']) ?? null,
            isToldTheRevision: valueAt(stale, ['data', 'revision']) === valueAt(saved, ['revision']),
          },
        };
      },
    },
    {
      expected: {
        'more is kept in reserve than is left': {
          blockers: ['reserve'],
          outcome: 'no-admissible-route',
          requirements: { ...DEFAULTS, reservePercent: 90 },
          rules: [],
          validUntil: FOR_TEN_MINUTES,
        },
        'no rule': {
          blockers: [],
          outcome: 'routes-available',
          requirements: DEFAULTS,
          rules: [],
          validUntil: FOR_TEN_MINUTES,
        },
        'one rule forbids it': {
          blockers: ['forbidden-by-rule'],
          outcome: 'no-admissible-route',
          requirements: DEFAULTS,
          rules: [['not-here', 'yes']],
          validUntil: FOR_TEN_MINUTES,
        },
        // A rule about something nobody knows applies: what is not known never opens a door.
        'one rule may forbid it': {
          blockers: ['forbidden-by-rule'],
          outcome: 'no-admissible-route',
          requirements: { ...DEFAULTS, maxAttempts: 1, reservePercent: 50 },
          rules: [
            ['not-for-this-account', 'assumed'],
            ['once', 'yes'],
          ],
          validUntil: FOR_TEN_MINUTES,
        },
        'the rules are lifted': {
          blockers: [],
          outcome: 'routes-available',
          requirements: DEFAULTS,
          rules: [],
          validUntil: '2026-07-15T12:01:00.000Z',
        },
      },
      id: 'delegation.rules/who-may-review',
      project: (observation) =>
        Object.fromEntries(
          [
            'more is kept in reserve than is left',
            'no rule',
            'one rule forbids it',
            'one rule may forbid it',
            'the rules are lifted',
          ].map((step) => [step, qualificationIn(observation, step)]),
        ),
    },
    {
      expected: {
        'after a change': { reason: 'policy-changed', reused: false, state: 'refused' },
        'nobody qualified': { reason: 'qualification-unknown', reused: false, state: 'refused' },
        reviews: 0,
      },
      id: 'delegation.rules/nothing-starts-on-old-rules',
      project: (observation) => ({
        'after a change': startIn(observation, 'ruled', 'after a change'),
        'nobody qualified': startIn(observation, 'ruled', 'nobody qualified'),
        reviews:
          observation.actions[0]?.calls.filter(
            ({ arguments: [command, option] }) => command === 'exec' && option === '-C',
          ).length ?? null,
      }),
    },
    {
      expected: {
        'another field': 'Error: The delegation request is invalid:\n  request: unknown field(s): extra',
        'no such change': 'scope-unavailable',
        'no such checkout': 'checkout-unavailable',
        'not a review':
          "Error: action-unsupported: Action 'commit' is not executed by this version; the supported action is 'read-only-review'.",
        'outside the checkouts': 'checkout-not-admitted',
      },
      id: 'delegation.rules/refused-requests',
      project: (observation) =>
        Object.fromEntries(Object.keys(REFUSED).map((step) => [step, refusalIn(observation, step)])),
    },
  ],
  fixture: delegationFixture('delegation.rules'),
  id: 'delegation.rules',
  perform: async ({ play }) => {
    await play(
      'ruled',
      besideEngine({
        settings: page(['delegation.settings']),
        'no rule': qualify(REQUEST),
        forbidden: page(
          save('settings: answers/0', withRules([NOT_HERE, { effect: 'wrong', id: 'unheard-of', match: {} }])),
          save('settings: answers/0', withRules([NOT_HERE])),
          save('settings: answers/0', withRules([])),
        ),
        'one rule forbids it': qualify(REQUEST),
        'after a change': start(REQUEST, 'no rule', 'synthetic-key-1'),
        reserved: page(save('forbidden: answers/1', withRules([], { reservePercent: 90 }))),
        'more is kept in reserve than is left': qualify(REQUEST),
        unknown: page(save('reserved: answers/0', withRules([NOT_FOR_THIS_ACCOUNT, ONCE]))),
        'one rule may forbid it': qualify(REQUEST),
        lifted: page(save('unknown: answers/0', RULES_IN_THE_END)),
        'the rules are lifted': qualify(REQUEST),
        'nobody qualified': {
          ...cli('delegation', 'start', '--request', '-', '--key', 'synthetic-key-2', '--json', ...NOBODY_QUALIFIED),
          input: REQUEST,
        },
        ...REFUSED,
      }),
      AT,
    );
  },
  undecided: leftToChance('ruled'),
};
