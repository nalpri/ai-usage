import type { Scenario } from '../replay/replay';
import { eachSaid, nobodyIsToldASecret } from './pull-request-looks';
import { sharedCases } from './shared-cases';
import { TOKENS } from './synthetic-github';
import { askedTwice, followedIn, linksOf, notProven, saying, waitsIn } from './work-followed';
import { LATER_REVIEWS, REVIEWS } from './work-reviews';

const WAITS = 'waiting 2, for something';
const ENDED = 'following 3';
/** How a request was reviewed, and how it was seen before. */
const reviewed = (decision: string, at: string, before: string, seenAt: string): string =>
  `following (Pull request review ${decision}; source updated at 2026-07-${at}:00.000Z; ` +
  `previous ${before} observed at 2026-07-${seenAt}:00.000Z)`;
const { madeIn, toldFrom } = followedIn('work-reviews');

export const workPullRequestWaits: Scenario = askedTwice({
  cases: [
    ...sharedCases('work.pull-request-waits'),
    {
      // After the first run and after the second one, with the number of changes to where the task stands.
      expected: {
        // Nothing says when these were reviewed. The last one is closed, and what it got is no decision.
        'Waits, and no review was needed': [WAITS, WAITS],
        'Waits, and somebody only commented': [WAITS, WAITS],
        'Waits, and was seen before': [WAITS, WAITS],
        'Waits since the last change, and has another one that is merged': [WAITS, WAITS],
        'Waits, and it is closed': [WAITS, WAITS],
        // The review was there when these began to wait, and so was the merge.
        'Waits for the same one since it was reviewed': [WAITS, WAITS],
        'Waits since it was merged': [WAITS, WAITS],
        'Waits, and it was merged a minute before': [WAITS, WAITS],
        // What is merged is not what these wait for.
        'Waits for one that somebody took away': [WAITS, WAITS],
        'Waits for one that is merged, on another machine': [WAITS, WAITS],
        'Waits for somebody, and has one that is merged': ['waiting 2', 'waiting 2'],
        // The first run ends these. That one of them needs a review again does not make its task wait.
        'Waits for one that is merged': [ENDED, ENDED],
        'Waits for the request of a task in it': ['following 4', 'following 4'],
        'Waits, and is merged as it is seen': [ENDED, ENDED],
        'Waits, and is reviewed as it is seen': [ENDED, ENDED],
        'Waits, and the last look failed': [ENDED, ENDED],
        'Waits, and the last look told of the same review': [ENDED, ENDED],
        'Waits, and was seen as it began': [ENDED, ENDED],
        'Waits, and was seen to be merged': [ENDED, ENDED],
        'Waits, and was seen when it changed': [ENDED, ENDED],
        'Waits, and was seen with its review': [ENDED, ENDED],
        // The second one ends these.
        'Waits, and is seen twice at one moment': [WAITS, ENDED],
        'Waits, and it is merged by a clock that is ahead': [WAITS, ENDED],
        'Waits, and the clock of GitHub is ahead': [WAITS, ENDED],
        'Waits, and was never seen': [WAITS, ENDED],
      },
      id: 'work.pull-request-waits/which-end',
      project: waitsIn,
    },
    {
      // The last look before the change that told of another review is named. No task has the branches that are
      // everybody's: develop, development, master and trunk.
      expected: {
        first: [
          'Waits for one that is merged: wait-satisfied #43, following (Pull request MERGED at 2026-07-14T18:31:00.000Z)',
          'Waits for the request of a task in it: link-added @feat/number-51 (Head branch of #51)',
          'Waits for the request of a task in it: wait-satisfied #51, following ' +
            '(Pull request MERGED at 2026-07-14T18:00:00.000Z)',
          'Waits since it was merged: link-added @feat/number-44 (Head branch of #44)',
          'Waits since the last change, and has another one that is merged: link-added @feat/number-46 (Head branch of #46)',
          'Waits, and is merged as it is seen: link-added @feat/number-62 (Head branch of #62)',
          'Waits, and is merged as it is seen: wait-satisfied #62, following ' +
            '(Pull request MERGED at 2026-07-15T10:05:00.000Z)',
          'Waits, and is reviewed as it is seen: link-added @feat/number-61 (Head branch of #61)',
          `Waits, and is reviewed as it is seen: wait-satisfied #61, ${reviewed('APPROVED', '15T10:05', 'REVIEW_REQUIRED', '14T09:00')}`,
          'Waits, and it is closed: link-added @feat/number-50 (Head branch of #50)',
          'Waits, and it is merged by a clock that is ahead: link-added @feat/number-58 (Head branch of #58)',
          'Waits, and it was merged a minute before: link-added @feat/number-55 (Head branch of #55)',
          'Waits, and somebody only commented: link-added @feat/number-63 (Head branch of #63)',
          'Waits, and the clock of GitHub is ahead: link-added @feat/number-39 (Head branch of #39)',
          'Waits, and the last look failed: link-added @feat/number-59 (Head branch of #59)',
          `Waits, and the last look failed: wait-satisfied #59, ${reviewed('APPROVED', '14T18:30', 'REVIEW_REQUIRED', '14T10:00')}`,
          'Waits, and the last look told of the same review: link-added @feat/number-66 (Head branch of #66)',
          `Waits, and the last look told of the same review: wait-satisfied #66, ${reviewed('APPROVED', '14T18:30', 'REVIEW_REQUIRED', '14T09:00')}`,
          'Waits, and was seen as it began: link-added @feat/number-38 (Head branch of #38)',
          `Waits, and was seen as it began: wait-satisfied #38, ${reviewed('APPROVED', '14T18:30', 'REVIEW_REQUIRED', '13T12:00')}`,
          'Waits, and was seen to be merged: wait-satisfied #37, following ' +
            '(Pull request MERGED at 2026-07-14T13:00:00.000Z)',
          'Waits, and was seen when it changed: link-added @feat/number-41 (Head branch of #41)',
          `Waits, and was seen when it changed: wait-satisfied #41, ${reviewed('CHANGES_REQUESTED', '14T09:00', 'REVIEW_REQUIRED', '14T09:00')}`,
          'Waits, and was seen with its review: link-added @feat/number-60 (Head branch of #60)',
          `Waits, and was seen with its review: wait-satisfied #60, ${reviewed('APPROVED', '14T11:00', 'REVIEW_REQUIRED', '14T09:00')}`,
        ],
        later: [
          'Waits, and is seen twice at one moment: link-added @feat/number-45 (Head branch of #45)',
          `Waits, and is seen twice at one moment: wait-satisfied #45, ${reviewed('APPROVED', '15T10:08', 'REVIEW_REQUIRED', '15T10:05')}`,
          'Waits, and it is merged by a clock that is ahead: wait-satisfied #58, following ' +
            '(Pull request MERGED at 2026-07-15T10:06:00.000Z)',
          `Waits, and the clock of GitHub is ahead: wait-satisfied #39, ${reviewed('APPROVED', '15T10:06', 'REVIEW_REQUIRED', '14T09:00')}`,
          `Waits, and was never seen: wait-satisfied #42, ${reviewed('APPROVED', '15T10:07', 'CHANGES_REQUESTED', '15T10:05')}`,
        ],
      },
      id: 'work.pull-request-waits/why-they-end',
      project: (observation) => ({
        first: toldFrom(observation, 'first', false),
        later: toldFrom(observation, 'later', false),
      }),
    },
    {
      // The run that ends the waits makes tasks as well. No branch has the name HEAD, and main is everybody's.
      expected: { 'About 64': ['#64 origin'], 'About 65': ['#65 origin'] },
      id: 'work.pull-request-waits/what-is-found-as-they-end',
      project: (observation) =>
        Object.fromEntries(
          madeIn(observation, 'first').map(({ thread_id, title }) => [
            `${title}`,
            linksOf(observation, 'first', thread_id),
          ]),
        ),
    },
    {
      // One of them cannot be looked at any more.
      expected: { first: saying('10:05', 23, 1, notProven(2)), later: saying('10:10', 18, 1, notProven(4)) },
      id: 'work.pull-request-waits/what-a-run-says',
      project: eachSaid,
    },
    nobodyIsToldASecret('work.pull-request-waits'),
  ],
  confidential: Object.values(TOKENS),
  files: REVIEWS,
  id: 'work.pull-request-waits',
  later: LATER_REVIEWS,
  store: 'work-reviews',
});
