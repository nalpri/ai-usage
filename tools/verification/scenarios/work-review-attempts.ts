import type { JsonValue } from '../digest';
import { type Conversation, NO_EFFECTS, type Observation, recordOf, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { besideEngine, leftToChance, page, pageAnswer } from './delegations';
import { engineCommand } from './engine-requests';
import { effectsOfActions, listIn, pick, type Row, responsesOf, rowsOf } from './projections';
import {
  attemptsIn,
  candidateOf,
  factsOf,
  hasEnded,
  instant,
  isRunning,
  NOBODYS,
  outcomeOf,
  prepareReviews,
  qualifying,
  releasing,
  resultOf,
  reviewersAmong,
  reviewFixture,
  SESSION,
  start,
  starting,
  stopping,
} from './review-attempts';
import { CHECKOUT, HEAD, PARENT, SLOW_CHECKOUT } from './reviews';
import { sharedCases } from './shared-cases';
import { stepsOf } from './step-results';
import {
  CANDIDATE,
  OTHER_CANDIDATE,
  REVIEW,
  REVIEW_SESSION,
  SIGNED_IN_AGAIN,
  SIGNED_IN_ELSEWHERE,
} from './synthetic-reviewer';

const DONE = { desktopSessionId: null, ...SESSION.done };
const REVIEWING = { action: 'read-only-review', command: 'start-review-attempt' };

/** What a program asks the engine without a page. The last four are no commands. */
const COMMANDS = [
  { command: 'qualify-review-routing', target: DONE },
  { ...REVIEWING, candidateId: 'declared:nobody', target: DONE },
  { attemptId: NOBODYS, command: 'stop-review-attempt' },
  { attemptId: NOBODYS, command: 'release-review-reservation' },
  { command: 'qualify-review-routing' },
  { ...REVIEWING, action: 'commit', candidateId: CANDIDATE, target: DONE },
  { command: 'stop-review-attempt' },
  { attemptId: '', command: 'release-review-reservation' },
];

const questionsOf = (observation: Observation, action: string, step: string, question = 0): JsonValue =>
  pageAnswer(stepsOf(observation, action)[step], question);

/** What a qualification says: who may do the review, who is chosen, and what is in the way. */
const qualificationIn = (qualification: JsonValue): JsonValue => ({
  candidates: listIn(qualification, ['candidates']).map((candidate) => [
    candidateOf(candidate.candidateId),
    candidate.eligible ?? null,
    valueAt(candidate, ['identity', 'state']) ?? null,
  ]),
  chosen: candidateOf(valueAt(qualification, ['chosenCandidateId'])),
  kind: valueAt(qualification, ['recommendation', 'kind']) ?? null,
});

/** The words after an option, up to the next one. */
const after = (given: readonly string[], option: string): readonly string[] => {
  const rest = given.slice(given.indexOf(option) + 1);
  const end = rest.findIndex((word) => word.startsWith('--'));
  return rest.slice(0, end < 0 ? rest.length : end);
};
const handedTo = ({ arguments: given, requests }: Conversation): JsonValue => {
  const [started, read] = requests.map(({ parameters }) => parameters ?? null);
  const text = String(valueAt(read ?? null, ['text']));
  return {
    directory: valueAt(started ?? null, ['directory']) ?? null,
    effort: [...after(given, '--effort')],
    hasThePatch: text.includes('+export const total = 1;'),
    model: [...after(given, '--model')],
    namesBothCommits: text.includes(HEAD) && text.includes(PARENT),
    mode: [...after(given, '--permission-mode')],
    settings: [...after(given, '--setting-sources')],
    tools: [...after(given, '--tools')],
  };
};

const ALLOWED = ['first model', true, 'confirmed'];
const HANDED = {
  directory: CHECKOUT,
  effort: ['high'],
  hasThePatch: true,
  model: ['synthetic-model'],
  mode: ['plan'],
  namesBothCommits: true,
  settings: [''],
  tools: ['Read', 'Grep', 'Glob'],
};
const FINISHED = {
  isReserved: false,
  reason: null,
  released: null,
  result: 'review',
  state: 'finished',
  stopAsked: null,
};

/**
 * Reviews of the work of a Session that somebody asks for on a page: which account does them, what the reviewer is
 * handed, what is told of them, and what is refused.
 */
export const workReviewAttempts: Scenario = {
  cases: [
    ...sharedCases('work.review-attempts'),
    {
      expected: {
        checkouts: [CHECKOUT, SLOW_CHECKOUT],
        declared: [{ alternateModels: ['synthetic-model-2'], harness: 'claude-code', model: 'synthetic-model' }],
        mistakes: [[], []],
        observed: [
          { authState: 'logged-in', harness: 'claude-code', outcome: 'observed', version: '2.1.303 (Claude Code)' },
          // There is no such program on the machine.
          { authState: 'unknown', harness: 'codex', outcome: 'unavailable', version: null },
        ],
      },
      id: 'work.review-attempts/what-its-owner-wrote-down',
      project: (observation) => {
        const context = questionsOf(observation, 'reviewed', 'qualified', 1);
        return {
          checkouts: listIn(context, ['reviewTargets']).map(({ checkoutPath }) => checkoutPath ?? null),
          declared: listIn(context, ['declarations']).map((one) => pick(one, ['alternateModels', 'harness', 'model'])),
          mistakes: ['declarationErrors', 'reviewTargetErrors'].map((name) => valueAt(context, [name]) ?? null),
          observed: listIn(context, ['executorObservations']).map((one) =>
            pick(one, ['authState', 'harness', 'outcome', 'version']),
          ),
        };
      },
    },
    {
      // Somebody else is signed in: whoever is meant to do the review does not do it.
      expected: {
        again: { candidates: [ALLOWED, ['other model', true, 'confirmed']], chosen: 'first model', kind: 'real' },
        elsewhere: {
          candidates: [
            ['first model', false, 'contradicted'],
            ['other model', false, 'contradicted'],
          ],
          chosen: null,
          kind: 'none',
        },
        first: { candidates: [ALLOWED, ['other model', true, 'confirmed']], chosen: 'first model', kind: 'real' },
      },
      id: 'work.review-attempts/who-may-review',
      project: (observation) => ({
        again: qualificationIn(questionsOf(observation, 'signed in again', 'qualified')),
        elsewhere: qualificationIn(questionsOf(observation, 'signed in elsewhere', 'qualified')),
        first: qualificationIn(questionsOf(observation, 'reviewed', 'qualified')),
      }),
    },
    {
      expected: [
        { candidate: 'other model', ended: instant(4), ...FINISHED },
        { candidate: 'first model', ended: instant(3), ...FINISHED },
      ],
      id: 'work.review-attempts/reviewed',
      project: (observation) => attemptsIn(observation, 'reviewed again', 'finished').map(factsOf),
    },
    {
      expected: {
        coverage: ['src/total.ts', 'complete'],
        durationMs: 1200,
        nativeSessionId: REVIEW_SESSION,
        numTurns: 3,
        range: [PARENT, HEAD],
        resultExcerpt: REVIEW,
        validations: [],
      },
      id: 'work.review-attempts/what-came-of-it',
      project: (observation) => {
        const [review = {}] = attemptsIn(observation, 'reviewed', 'finished');
        const at = (...keys: readonly (number | string)[]): JsonValue => valueAt(review, keys) ?? null;
        return {
          ...pick(review, ['durationMs', 'nativeSessionId', 'numTurns', 'resultExcerpt', 'validations']),
          coverage: ['path', 'coverage'].map((key) => at('scope', 'files', 0, key)),
          range: [at('scope', 'baseSha'), at('scope', 'headSha')],
        };
      },
    },
    {
      // It reads, and neither writes nor runs anything. Nothing that the owner configured for Claude counts either.
      expected: [HANDED, { ...HANDED, model: ['synthetic-model-2'] }, { ...HANDED, directory: SLOW_CHECKOUT }],
      id: 'work.review-attempts/read-only-reviewers',
      project: (observation) => observation.actions.flatMap(({ calls }) => reviewersAmong(calls)).map(handedTo),
    },
    {
      // Whoever asks twice gets the review that runs, whichever model they ask for the second time.
      expected: {
        otherModel: { reused: true, state: 'running' },
        same: { reused: true, state: 'running' },
        started: { reused: false, state: 'starting' },
        stopped: ['requested', 'already-ended'],
      },
      id: 'work.review-attempts/acts-once',
      project: (observation) => ({
        otherModel: outcomeOf(observation, 'stopped', 'other model'),
        same: outcomeOf(observation, 'stopped', 'same'),
        started: outcomeOf(observation, 'stopped', 'started'),
        stopped: ['stop', 'stop again'].map((step) => resultOf(observation, 'stopped', step)),
      }),
    },
    {
      expected: [
        {
          candidate: 'first model',
          ended: instant(5),
          isReserved: false,
          reason: 'terminated by the engine',
          released: null,
          result: 'error',
          state: 'failed',
          stopAsked: instant(5),
        },
      ],
      id: 'work.review-attempts/stopped',
      project: (observation) => attemptsIn(observation, 'stopped', 'ended').map(factsOf),
    },
    {
      expected: {
        // The account is at work, and does one review at a time.
        beside: 'pool-busy',
        elsewhere: 'target-not-allowed',
        nobody: 'no-declaration',
        // What is known of the subscription was read before somebody else was signed in.
        signedInAgain: 'policy-refused',
        signedInElsewhere: 'recommendation-not-real',
        unknown: 'target-not-allowed',
      },
      id: 'work.review-attempts/refused',
      project: (observation) => ({
        beside: outcomeOf(observation, 'stopped', 'beside'),
        elsewhere: outcomeOf(observation, 'reviewed again', 'refused', 1),
        nobody: outcomeOf(observation, 'reviewed again', 'refused'),
        signedInAgain: outcomeOf(observation, 'signed in again', 'start'),
        signedInElsewhere: outcomeOf(observation, 'signed in elsewhere', 'start'),
        unknown: outcomeOf(observation, 'reviewed again', 'refused', 2),
      }),
    },
    {
      // There is nothing to stop and nothing to let go of.
      expected: { ended: 'not-held', nobodys: ['not-owned', 'not-held'] },
      id: 'work.review-attempts/nothing-to-stop',
      project: (observation) => ({
        ended: resultOf(observation, 'stopped', 'stop again', 1),
        nobodys: [1, 2].map((question) => resultOf(observation, 'stopped', 'stop', question)),
      }),
    },
    {
      expected: [
        ['BAD_REQUEST', ['limit']],
        ['BAD_REQUEST', ['target', 'sourceSessionId']],
        ['BAD_REQUEST', ['candidateId']],
        ['BAD_REQUEST', ['attemptId']],
        ['BAD_REQUEST', ['attemptId']],
      ],
      id: 'work.review-attempts/no-questions',
      project: (observation) =>
        [0, 1, 2, 3, 4].map((question) => {
          const { code, data = null } = questionsOf(observation, 'reviewed again', 'no questions', question) as Row;
          return [code ?? null, valueAt(data, ['issues', 0, 'path']) ?? null];
        }),
    },
    {
      expected: {
        ends: [
          { kind: 'routing-qualification', reason: null, result: null },
          { kind: 'review-attempt', reason: 'no-declaration', result: 'refused' },
          { kind: 'review-attempt-stop', reason: null, result: 'not-owned' },
          { kind: 'review-reservation-release', reason: null, result: 'not-held' },
        ],
        statuses: [200, 200, 200, 200, 400, 400, 400, 400],
      },
      id: 'work.review-attempts/asked-directly',
      project: (observation) => ({
        ends: listIn(recordOf(observation, 'asked directly').result, ['ends']).map((end) => {
          const output = valueAt(end, [0, 'output']) ?? null;
          return {
            kind: valueAt(output, ['kind']) ?? null,
            reason: valueAt(output, ['refusal', 'reason']) ?? null,
            result: valueAt(output, ['result']) ?? valueAt(output, ['attempt', 'state']) ?? null,
          };
        }),
        statuses: responsesOf(observation, 'asked directly').map(({ status }) => status),
      }),
    },
    {
      // A refusal is kept like any other review, so that a page can say why there is none. A second request is not kept.
      expected: { failed: 1, finished: 2, refused: 7 },
      id: 'work.review-attempts/kept',
      project: (observation) => {
        const states = rowsOf(observation, 'signed in again', 'review_attempts').map(({ state }) => String(state));
        return Object.fromEntries(
          [...new Set(states)].sort().map((state) => [state, states.filter((one) => one === state).length]),
        );
      },
    },
    {
      expected: [NO_EFFECTS],
      id: 'work.review-attempts/questions-change-nothing',
      project: (observation) => effectsOfActions(observation, ['afterwards']),
    },
  ],
  fixture: reviewFixture('work.review-attempts'),
  id: 'work.review-attempts',
  perform: async ({ play, write }) => {
    await prepareReviews(play);
    await play(
      'reviewed',
      besideEngine({
        qualified: page(qualifying(SESSION.done), ['workRouting.context']),
        started: start(SESSION.done),
        finished: hasEnded(SESSION.done),
      }),
      instant(3),
    );
    // Later than the first one: what is asked for in one instant is listed by its random identifier.
    await play(
      'reviewed again',
      besideEngine({
        started: start(SESSION.done, OTHER_CANDIDATE),
        finished: hasEnded(SESSION.done),
        all: page(['workAttempts.list'], ['workAttempts.list', { limit: 1 }]),
        refused: page(
          starting(SESSION.done, 'declared:nobody'),
          starting(SESSION.elsewhere),
          starting(SESSION.unknown),
        ),
        'no questions': page(
          ['workAttempts.list', { limit: 0 }],
          ['workRouting.qualify', { target: { harness: 'claude' } }],
          starting(SESSION.done, ''),
          ['workAttempts.stop', {}],
          ['workAttempts.release', {}],
        ),
      }),
      instant(4),
    );
    await play(
      'stopped',
      besideEngine({
        started: start(SESSION.slow),
        running: isRunning(SESSION.slow),
        same: start(SESSION.slow),
        'other model': start(SESSION.slow, OTHER_CANDIDATE),
        beside: start(SESSION.beside),
        stop: page(
          stopping('started'),
          ['workAttempts.stop', { attemptId: NOBODYS }],
          ['workAttempts.release', { attemptId: NOBODYS }],
        ),
        ended: hasEnded(SESSION.slow, 'failed'),
        'stop again': page(stopping('started'), releasing('started')),
      }),
      instant(5),
    );
    await play(
      'afterwards',
      page(['workAttempts.list', { target: SESSION.slow }], ['workRouting.context']),
      instant(6),
    );
    await play(
      'asked directly',
      { kind: 'engine-http', requests: COMMANDS.map((command, index) => engineCommand(index + 1, command)) },
      instant(7),
    );
    await write(SIGNED_IN_ELSEWHERE);
    await play(
      'signed in elsewhere',
      besideEngine({ qualified: page(qualifying(SESSION.done)), start: start(SESSION.done) }),
      instant(8),
    );
    await write(SIGNED_IN_AGAIN);
    await play(
      'signed in again',
      besideEngine({ qualified: page(qualifying(SESSION.done)), start: start(SESSION.done) }),
      instant(9),
    );
  },
  undecided: leftToChance(
    'reviewed',
    'reviewed again',
    'stopped',
    'asked directly',
    'signed in elsewhere',
    'signed in again',
  ),
};
