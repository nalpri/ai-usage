import type { JsonValue } from '../digest';
import { type Observation, type ProcedureCall, valueAt } from '../replay/action';
import type { Case, Player } from '../replay/replay';
import { answersOf, listIn, pick, type Row } from './projections';
import {
  activityOf,
  answersByName,
  byTitle,
  detailIn,
  figuresOf,
  intakeIn,
  markersOf,
  marksOf,
  pageIn,
  readingOf,
  requestsOf,
  sourcesIn,
  suggestionsIn,
  tasksIn,
  titleOf,
  titlesIn,
} from './work-answers';
import { detail, list } from './work-questions';
import { prepared, tasksOf } from './work-stores';
import { NO_REPORT, NO_TASK, TASK, UNREADABLE_RUN, unreadableRequest } from './work-tasks';

const LISTS = {
  done: list({ tab: 'done' }),
  open: list({ limit: 100 }),
  // The only one of its project fills the page.
  'the only one': list({ limit: 1, project: 'exact' }),
} as const;
/** The store lowers the letters of English alone, and no sign stands for others. */
const SEARCHES = Object.fromEntries(
  ['%', '_', 'ETÉ', 'a_b', 'renamed in', 'shop#4141', 'ÉTÉ', 'été'].map((search) => [search, list({ search })]),
);
const LISTED = { ...LISTS, ...SEARCHES };
/** All of them, whatever their state. */
const TASKS = tasksOf('work-rules');

export const RULES_READS = [
  'rules listed',
  'rules seen',
  'an old report',
  'with rows nobody can read',
  'without anything',
];

export const readRules = async ({
  ask,
  write,
}: {
  readonly ask: (name: string, calls: readonly ProcedureCall[], minute: number) => Promise<JsonValue>;
  readonly write: Player['write'];
}): Promise<void> => {
  await write(prepared('work-rules', unreadableRequest(89)));
  await ask('rules listed', Object.values(LISTED), 2);
  await ask('rules seen', TASKS.map(detail), 2);
  await write(prepared('work-old'));
  await ask('an old report', [list(), detail(TASK.few)], 3);
  await write(prepared('work-old', `${UNREADABLE_RUN} ${unreadableRequest(1)}`));
  await ask('with rows nobody can read', [list(), detail(TASK.few)], 4);
  await write(prepared('work-few', `${NO_REPORT} ${NO_TASK}`));
  await ask('without anything', [list()], 5);
};

const listedIn = (observation: Observation): Readonly<Record<string, JsonValue>> =>
  answersByName(LISTED, observation, 'rules listed');
const openIn = (observation: Observation): JsonValue => listedIn(observation).open ?? null;
/** What each task tells by itself, where no other one hides what was read of it. */
const seenIn = (observation: Observation): JsonValue[] =>
  answersOf(observation, 'rules seen').map(({ value = null }) => value);
const rowsIn = (observation: Observation): JsonValue => ({
  rows: seenIn(observation).map((answer) => valueAt(answer, ['row']) ?? null),
});

/** The tasks that have other dates by themselves than in the list. */
const datedOtherwise = (observation: Observation): string[] => {
  const listed = new Map(tasksIn(openIn(observation)).map((task) => [titleOf(task), activityOf(task)]));
  return tasksIn(rowsIn(observation))
    .filter((task) => (listed.get(titleOf(task)) ?? activityOf(task)) !== activityOf(task))
    .map(activityOf);
};

/** So many are enough to tell which they are. Of more, how many there are and what is at either end. */
const FEW = 6;
const inShort = (told: readonly JsonValue[]): JsonValue[] =>
  (told.length > FEW ? [told.length, told[0] ?? null, told.at(-1) ?? null] : told).map((value) =>
    Array.isArray(value) ? inShort(value) : value,
  );
/** How many Sessions, what they cost, how much of that is known, and how many were measured, wholly or not. */
const inOneLine = (figures: JsonValue): string =>
  [
    [['sessions']],
    [
      ['apiValue', 'knownCost'],
      ['apiValue', 'state'],
      ['apiValue', 'unpricedFreshTokens'],
    ],
    [['coverage'], ['incomplete']],
    [['measuredSessions'], ['partialSessions'], ['rootOwnedSessions'], ['unmeasuredSessions']],
  ]
    .map((paths) => paths.map((path) => valueAt(figures, path) ?? '-').join(' '))
    .join(' / ');
/** One thing of each task by itself. Those that have nothing to tell are left out. */
const toldIn = (observation: Observation, field: 'detached' | 'facts' | 'sessions', atLeast = 1): Row =>
  Object.fromEntries(
    seenIn(observation).flatMap((answer) => {
      const told = listIn(detailIn(answer, null), [field]) as readonly JsonValue[];
      return told.length < atLeast ? [] : [[titleOf(valueAt(answer, ['row']) as Row), inShort(told)]];
    }),
  );

/** One task for each rule by which the reference reads what it was told. */
export const RULES_CASES: readonly Case[] = [
  {
    expected: {
      'dated otherwise by itself': [
        'A Session of another machine 09T09:00 14T08:00 70000000-0000-4000-8000-000000000045',
        'Known by a file alone 12T09:00 13T08:00 70000000-0000-4000-8000-000000000046',
        'A request that nobody can read 12T09:00 12T09:00 70000000-0000-4000-8000-000000000089',
        'Counts that changed 12T08:00 14T03:00 70000000-0000-4000-8000-000000000088',
        'Begun from Desktop 01T09:00 14T08:30 70000000-0000-4000-8000-000000000163',
        'Became one 02T09:00 03T09:00 70000000-0000-4000-8000-000000000112',
        'Was one for an hour 02T09:00 02T09:00 70000000-0000-4000-8000-000000000114',
        'By itself again 03T09:00 03T09:00 70000000-0000-4000-8000-000000000115',
        'Session that committed 12T08:00 14T03:00 90000000-0000-4000-8000-000000000156',
      ],
      open: [
        'Back and forth 10T09:00 14T10:00:30.000Z 70000000-0000-4000-8000-000000000082',
        'Behind its base 10T09:00 14T09:00 70000000-0000-4000-8000-000000000054',
        'A review asked of its owner 10T09:00 14T09:00 70000000-0000-4000-8000-000000000055',
        'Without checks 10T09:00 14T09:00 70000000-0000-4000-8000-000000000056',
        'With checks that are not needed 10T09:00 14T09:00 70000000-0000-4000-8000-000000000057',
        'Changes and open threads 10T09:00 14T09:00 70000000-0000-4000-8000-000000000058',
        'A draft with checks 10T09:00 14T09:00 70000000-0000-4000-8000-000000000060',
        'Threads that nobody counted 10T09:00 14T09:00 70000000-0000-4000-8000-000000000061',
        'Merged and closed 10T09:00 14T09:00 70000000-0000-4000-8000-000000000064',
        'Merged and open 10T09:00 14T09:00 70000000-0000-4000-8000-000000000065',
        'Merged and never read 10T09:00 14T09:00 70000000-0000-4000-8000-000000000067',
        'Merged and closed, read long ago 02T09:00 14T09:00 70000000-0000-4000-8000-000000000068',
        'A question and failing checks 10T09:00 14T09:00 70000000-0000-4000-8000-000000000069',
        'More than it tells 10T09:00 14T09:00 70000000-0000-4000-8000-000000000084',
        'A year and two days 2025-07-01T00:00 14T09:00 70000000-0000-4000-8000-000000000085',
        'A branch with two tickets 10T09:00 14T09:00 70000000-0000-4000-8000-000000000087',
        'A request that nobody can read 12T09:00 14T09:00 70000000-0000-4000-8000-000000000089',
        'Not of the ticket 303 10T09:00 14T09:00 70000000-0000-4000-8000-000000000125',
        'The same number elsewhere 01T09:00 14T09:00 70000000-0000-4000-8000-000000000180',
        'A number, and no request 01T09:00 14T09:00 70000000-0000-4000-8000-000000000181',
        'Waits and is asked 12T09:00 14T08:00 70000000-0000-4000-8000-000000000070',
        'Tells everything 01T09:00 14T08:00 70000000-0000-4000-8000-000000000150',
        'A tool that cannot resume 12T09:00 14T08:00 70000000-0000-4000-8000-000000000151',
        'A branch by its full name 12T09:00 14T08:00 70000000-0000-4000-8000-000000000152',
        'Only in Desktop 01T09:00 14T08:00 70000000-0000-4000-8000-000000000153',
        'Two files of one Session 01T09:00 14T08:00 70000000-0000-4000-8000-000000000154',
        'Many below one 12T09:00 14T08:00 70000000-0000-4000-8000-000000000160',
        'One below the other, and both followed 12T09:00 14T08:00 70000000-0000-4000-8000-000000000161',
        'Claude gave work to Codex 12T09:00 14T08:00 70000000-0000-4000-8000-000000000162',
        'Begun from Desktop 01T09:00 14T08:00 70000000-0000-4000-8000-000000000163',
        'Known by its branch 12T09:00 14T08:00 70000000-0000-4000-8000-000000000164',
        'Told in part 12T09:00 14T08:00 70000000-0000-4000-8000-000000000172',
        'Put away with a question 01T09:00 14T08:00 70000000-0000-4000-8000-000000000182',
        'Questions of other kinds 12T09:00 14T08:00 70000000-0000-4000-8000-000000000183',
        'Sixty-five questions 12T09:00 14T08:00 70000000-0000-4000-8000-000000000184',
        'Under an earlier identity 01T09:00 14T06:00 70000000-0000-4000-8000-000000000042',
        'Closed and then unread 10T09:00 13T09:00 70000000-0000-4000-8000-000000000062',
        'A status that Jira does not group 12T09:00 13T09:00 70000000-0000-4000-8000-000000000072',
        'Gone, and nothing was in it 10T09:00 13T09:00 70000000-0000-4000-8000-000000000074',
        'Closed without a history 10T09:00 13T09:00 70000000-0000-4000-8000-000000000083',
        'Newer of 302 13T09:00 13T09:00 70000000-0000-4000-8000-000000000120',
        'Older of 302 12T09:00 13T09:00 70000000-0000-4000-8000-000000000121',
        'Newer of 301 13T09:00 13T09:00 70000000-0000-4000-8000-000000000122',
        'Older of 301 12T09:00 13T09:00 70000000-0000-4000-8000-000000000123',
        'Of the ticket 303 12T09:00 13T09:00 70000000-0000-4000-8000-000000000124',
        'Keeps another one 12T09:00 13T09:00 70000000-0000-4000-8000-000000000126',
        'TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT 12T09:00 13T09:00 70000000-0000-4000-8000-000000000128',
        'Followed on another machine 12T09:00 13T09:00 70000000-0000-4000-8000-000000000130',
        'A branch that nobody knows elsewhere 12T09:00 13T08:00 70000000-0000-4000-8000-000000000073',
        'Reviewed to the end 12T09:00 13T08:00 70000000-0000-4000-8000-000000000075',
        'Three of one moment 12T09:00 13T08:00 70000000-0000-4000-8000-000000000086',
        'Dates that are not whole 12T09:00 13T08:00 70000000-0000-4000-8000-000000000155',
        'A busy branch 12T09:00 13T08:00 70000000-0000-4000-8000-000000000165',
        'Four kinds of Sessions 12T09:00 13T08:00 70000000-0000-4000-8000-000000000166',
        'Without an upstream 13T07:00 13T08:00 90000000-0000-4000-8000-000000000159',
        'ÉTÉ 100% of a_b 12T09:00 12T09:00 70000000-0000-4000-8000-000000000040',
        'Its request was taken away 12T09:00 12T09:00 70000000-0000-4000-8000-000000000041',
        'A Session of another machine 09T09:00 12T09:00 70000000-0000-4000-8000-000000000045',
        'Known by a file alone 12T09:00 12T09:00 70000000-0000-4000-8000-000000000046',
        'Not of that ticket 10T09:00 12T09:00 70000000-0000-4000-8000-000000000047',
        'Alone in its project 12T09:00 12T09:00 70000000-0000-4000-8000-000000000048',
        'Counts that changed 12T08:00 12T09:00 70000000-0000-4000-8000-000000000088',
        'Counted by its root 10T07:00 12T09:00 70000000-0000-4000-8000-000000000170',
        'Not all of them were read 11T07:00 12T09:00 70000000-0000-4000-8000-000000000171',
        'Counted by a root of nobody 11T07:00 12T09:00 70000000-0000-4000-8000-000000000173',
        'Session that committed 12T08:00 12T09:00 90000000-0000-4000-8000-000000000156',
        'Its owner linked it 01T09:00 10T09:00 70000000-0000-4000-8000-000000000043',
        'Made by its request 09T09:00 10T09:00 70000000-0000-4000-8000-000000000044',
        'Its Session said so later 09T07:00 10T09:00 70000000-0000-4000-8000-000000000049',
        'Was one for an hour 02T09:00 09T13:00 70000000-0000-4000-8000-000000000114',
        'By itself again 03T09:00 09T13:00 70000000-0000-4000-8000-000000000115',
        'Became one 02T09:00 09T12:00 70000000-0000-4000-8000-000000000112',
        'Waited for its ticket 02T09:00 09T11:00 70000000-0000-4000-8000-000000000111',
        'Got a name 02T09:00 09T09:00 70000000-0000-4000-8000-000000000110',
        'Quiet for seven days 08T10:00 08T10:00 70000000-0000-4000-8000-000000000077',
        'Quiet for a minute more 08T09:59 08T09:59 70000000-0000-4000-8000-000000000078',
        'Closed long ago and then unread 01T09:00 04T09:00 70000000-0000-4000-8000-000000000063',
        'Merged and open long ago 01T09:00 04T09:00 70000000-0000-4000-8000-000000000066',
        'Merged long ago with an open ticket 01T09:00 04T09:00 70000000-0000-4000-8000-000000000071',
        'Read a minute too long ago 02T09:00 04T09:00 70000000-0000-4000-8000-000000000079',
        'Asked long ago 03T09:00 04T08:00 70000000-0000-4000-8000-000000000076',
      ],
      others: {
        done: ['Went on after its end', 'Ended with its last change', null],
        'the only one': ['Alone in its project', null],
      },
    },
    id: 'web.work/rules-order',
    project: (observation) => ({
      'dated otherwise by itself': datedOtherwise(observation),
      open: tasksIn(openIn(observation)).map(activityOf),
      others: Object.fromEntries(
        Object.entries(pick(listedIn(observation), ['done', 'the only one'])).map(([name, answer]) => [
          name,
          [...titlesIn(answer), valueAt(answer, ['nextCursor']) ?? null],
        ]),
      ),
    }),
  },
  {
    expected: {
      '%': ['ÉTÉ 100% of a_b'],
      _: ['ÉTÉ 100% of a_b'],
      ETÉ: [],
      a_b: ['ÉTÉ 100% of a_b'],
      'renamed in': ['Under an earlier identity'],
      'shop#4141': [],
      ÉTÉ: ['ÉTÉ 100% of a_b'],
      été: [],
    },
    id: 'web.work/rules-found',
    project: (observation) =>
      Object.fromEntries(
        Object.entries(pick(listedIn(observation), Object.keys(SEARCHES))).map(([name, answer]) => [
          name,
          titlesIn(answer),
        ]),
      ),
  },
  {
    expected: {
      'ÉTÉ 100% of a_b': 'in-flight undecided next-step copy-context / 12T09:00 activity',
      'Its request was taken away': 'in-flight undecided next-step copy-context / 12T09:00 activity',
      'Under an earlier identity':
        'in-flight undecided source-unknown copy-context / 14T06:00 activity / source-unknown',
      'Its owner linked it': 'in-flight undecided source-unknown open-jira / 10T09:00 activity / source-unknown',
      'Made by its request': 'yours to-resume ready-to-merge open-pr / 09T09:00 pull-request / ready-to-merge',
      'Its Session said so later':
        'yours to-resume ready-to-merge open-pr / 09T09:00 pull-request / source-unknown / ready-to-merge',
      'A Session of another machine':
        'yours to-resume ready-to-merge open-pr / 09T09:00 pull-request / source-unknown / ready-to-merge',
      'Known by a file alone': 'in-flight undecided source-unknown copy-context / 13T08:00 activity / source-unknown',
      'Not of that ticket': 'yours to-resume ready-to-merge open-pr / 10T09:00 pull-request / ready-to-merge',
      'Alone in its project': 'in-flight undecided next-step copy-context / 12T09:00 activity',
      'Behind its base': 'yours to-resume behind-base open-pr / 10T09:00 pull-request / behind-base',
      'A review asked of its owner':
        'yours to-resume review-requested open-pr / 10T09:00 pull-request / review-requested',
      'Without checks': 'yours to-resume open-pr open-pr / 10T09:00 pull-request / open-pr',
      'With checks that are not needed': 'yours to-resume open-pr open-pr / 10T09:00 pull-request / open-pr',
      'Changes and open threads':
        'yours to-resume unresolved-review-threads open-pr / 10T09:00 pull-request / changes-requested / unresolved-review-threads',
      'A request that nobody can read':
        'in-flight undecided source-unknown open-pr / 12T09:00 activity / source-unknown',
      'A draft with checks': 'yours to-resume draft-pr open-pr / 10T09:00 pull-request / pending-checks / draft-pr',
      'Threads that nobody counted': 'yours to-resume open-pr open-pr / 12T09:00 pull-request / open-pr',
      'Closed and then unread':
        'in-flight undecided source-unavailable open-pr / 10T09:00 pull-request / source-unavailable',
      'Closed long ago and then unread':
        'dormant undecided source-unavailable open-pr / 02T09:00 pull-request / source-unavailable',
      'Merged and closed': 'to-tidy ready-to-close merged-complete end-follow-up / 14T09:00 merged',
      'Merged and open': 'in-flight waiting awaiting-review open-pr / 10T09:00 pull-request / awaiting-review',
      'Merged and open long ago': 'dormant to-resume ready-to-merge open-pr / 02T09:00 pull-request / ready-to-merge',
      'Merged and never read': 'in-flight undecided source-unknown open-pr / 14T09:00 activity / source-unknown',
      'Merged and closed, read long ago':
        'in-flight undecided source-stale open-pr / 02T09:00 pull-request / source-stale',
      'A question and failing checks':
        'yours to-resume failing-checks open-pr / 10T09:00 pull-request / native-request / failing-checks',
      'Waits and is asked':
        'yours to-resume native-request resume-session / 14T07:10 asked / native-request / native-request',
      'Merged long ago with an open ticket': 'to-tidy to-resume jira-open open-jira / 04T09:00 activity / jira-open',
      'A status that Jira does not group':
        'in-flight undecided source-unknown open-jira / 13T09:00 activity / source-unknown',
      'A branch that nobody knows elsewhere':
        'in-flight undecided source-unknown copy-context / 13T08:00 activity / source-unknown / source-unknown',
      'Gone, and nothing was in it': 'to-tidy ready-to-close merged-complete end-follow-up / 13T09:00 merged',
      'Reviewed to the end': 'to-tidy ready-to-close no-remainder end-follow-up / 13T08:00 activity',
      'Asked long ago':
        'dormant to-resume native-request resume-session / 04T07:10 asked / native-request / native-request / source-unknown',
      'Quiet for seven days': 'dormant undecided next-step copy-context / 08T10:00 activity',
      'Quiet for a minute more': 'dormant undecided next-step copy-context / 08T09:59 activity',
      'Read a minute too long ago':
        'dormant to-resume ready-to-merge open-pr / 02T09:00 pull-request / source-stale / ready-to-merge',
      'Went on after its end': 'done done follow-up-ended reopen / 14T09:00 activity',
      'Ended with its last change': 'done done follow-up-ended reopen / 14T09:00 activity',
      'Back and forth': 'to-tidy ready-to-close merged-complete end-follow-up / 14T10:00 merged',
      'Closed without a history': 'to-tidy ready-to-close closed-unmerged end-follow-up / 13T09:00 closed',
      'More than it tells': '7 / yours to-resume ready-to-merge open-pr / ready-to-merge',
      'A year and two days': 'yours to-resume ready-to-merge open-pr / 15T10:02 pull-request / ready-to-merge',
      'Three of one moment': 'in-flight undecided source-unknown copy-context / 13T08:00 activity / source-unknown',
      'A branch with two tickets': 'yours to-resume ready-to-merge open-pr / 10T09:00 pull-request / ready-to-merge',
      'Counts that changed':
        'yours to-resume unpushed-commits copy-context / 12T09:00 last-commit / source-unknown / unpushed-commits',
      'Tells everything': 'yours to-resume unpushed-commits copy-context / 12T09:00 last-commit / unpushed-commits',
      'A tool that cannot resume':
        'in-flight undecided source-unknown copy-context / 14T08:00 activity / source-unknown',
      'A branch by its full name':
        'yours to-resume local-files copy-context / 12T09:00 last-commit / source-unknown / local-files',
      'Only in Desktop': 'in-flight undecided source-unknown copy-context / 14T08:00 activity / source-unknown',
      'Two files of one Session':
        'in-flight undecided source-unknown copy-context / 14T08:00 activity / source-unknown',
      'Dates that are not whole':
        'in-flight undecided source-unknown copy-context / 13T08:00 activity / source-unknown',
      'Many below one':
        'in-flight undecided source-unavailable copy-context / 14T08:00 activity / source-unknown / source-unavailable',
      'One below the other, and both followed':
        'in-flight undecided source-unknown copy-context / 14T08:00 activity / source-unknown',
      'Claude gave work to Codex':
        'in-flight undecided source-unknown copy-context / 14T08:00 activity / source-unknown',
      'Begun from Desktop': 'in-flight undecided source-unknown copy-context / 14T08:30 activity / source-unknown',
      'Known by its branch':
        'yours to-resume unpushed-commits copy-context / 12T09:00 last-commit / source-unknown / unpushed-commits',
      'A busy branch':
        'in-flight undecided source-unavailable copy-context / 13T08:00 activity / source-unknown / source-unknown / source-unavailable',
      'Four kinds of Sessions':
        'in-flight undecided source-unknown copy-context / 13T08:00 activity / source-unknown / source-unknown',
      'Counted by its root': 'in-flight undecided source-unknown copy-context / 12T09:00 activity / source-unknown',
      'Counted by a root of nobody':
        'in-flight undecided source-unknown copy-context / 12T09:00 activity / source-unknown',
      'Not all of them were read':
        'in-flight undecided source-unknown copy-context / 12T09:00 activity / source-unknown',
      'Told in part': 'in-flight undecided source-unknown copy-context / 14T08:00 activity / source-unknown',
      'The same number elsewhere':
        'in-flight waiting awaiting-review open-pr / 10T09:00 pull-request / awaiting-review',
      'A number, and no request': 'yours to-resume native-request resume-session / 14T08:00 asked / native-request',
      'Put away with a question':
        'in-flight undecided source-unknown copy-context / 14T08:00 activity / source-unknown',
      'Questions of other kinds':
        'yours to-resume native-request resume-session / 14T07:10 asked / native-request / native-request / source-unknown',
      'Sixty-five questions': '67 / yours to-resume native-request resume-session / source-unknown',
      'Got a name': 'in-flight undecided next-step copy-context / 09T09:00 activity',
      'Waited for its ticket': 'yours to-resume jira-open open-jira / 09T11:00 activity / source-stale / jira-open',
      'Became one': 'dormant undecided source-unknown open-jira / 03T09:00 activity / source-unknown',
      'Became part of it': 'dormant undecided source-unknown open-jira / 03T09:00 activity / source-unknown',
      'Was one for an hour': 'dormant undecided source-unknown open-jira / 02T09:00 activity / source-unknown',
      'By itself again': 'dormant undecided source-unknown open-jira / 03T09:00 activity / source-unknown',
      'Newer of 302': 'yours to-resume jira-open open-jira / 13T09:00 activity / jira-open',
      'Older of 302': 'yours to-resume jira-open open-jira / 13T09:00 activity / jira-open',
      'Newer of 301': 'yours to-resume jira-open open-jira / 13T09:00 activity / jira-open',
      'Older of 301': 'in-flight waiting explicit-wait copy-context / 13T09:00 activity / jira-open',
      'Of the ticket 303': 'yours to-resume jira-open open-jira / 13T09:00 activity / jira-open',
      'Not of the ticket 303': 'yours to-resume ready-to-merge open-pr / 10T09:00 pull-request / ready-to-merge',
      'Keeps another one': 'yours to-resume jira-open open-jira / 13T09:00 activity / jira-open',
      'Is kept by it': 'yours to-resume jira-open open-jira / 13T09:00 activity / jira-open',
      TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT:
        'yours to-resume jira-open open-jira / 13T09:00 activity / jira-open',
      'Followed on another machine': 'in-flight undecided next-step copy-context / 13T09:00 activity',
      'Session that committed':
        'yours to-resume unpushed-commits copy-context / 12T09:00 last-commit / source-unknown / unpushed-commits',
      'Without an upstream':
        'in-flight undecided source-unknown copy-context / 13T08:00 activity / source-unknown / source-unknown',
    },
    id: 'web.work/rules-readings',
    project: (observation) => byTitle(rowsIn(observation), (task) => inShort(readingOf(task)).join(' / ')),
  },
  {
    expected: {
      'Its owner linked it': ['jira:default/SHOP-43 - -'],
      'Merged long ago with an open ticket': ['jira:default/SHOP-71 observed In Progress'],
      'A status that Jira does not group': ['jira:default/SHOP-72 observed In Progress'],
      'A branch that nobody knows elsewhere': [
        'session:10000000-0000-4000-8000-000000000001/claude/50000000-0000-4000-8000-000000000730 session-checkout /work/alone observed alone - false 0 0',
      ],
      'Gone, and nothing was in it': [
        'session:10000000-0000-4000-8000-000000000001/codex/50000000-0000-4000-8000-000000000740 session-checkout /work/empty missing change-74 0 false 0 0',
      ],
      'A branch with two tickets': [
        'jira:default/SHOP-87 observed In Progress',
        'jira:default/SHOP-187 observed In Progress',
      ],
      'Counts that changed': [
        'session:10000000-0000-4000-8000-000000000001/claude/50000000-0000-4000-8000-000000000880 session-checkout /work/counts observed counts 1 false 0 0',
      ],
      'Tells everything': [
        'session:10000000-0000-4000-8000-000000000001/claude/50000000-0000-4000-8000-000000000500 session-checkout /work/tree observed refs/heads/tree 1 false 0 0',
      ],
      'A branch by its full name': [
        'branch:github.com/example/shop@refs/heads/full branch-link /work/full observed full 0 true 1 0',
      ],
      'Known by its branch': ['branch:github.com/example/shop@seen branch-link /work/seen observed seen 2 false 0 0'],
      'A busy branch': ['branch:github.com/example/shop@busy branch-link /work/repository - - - - - -'],
      'Four kinds of Sessions': ['branch:github.com/example/shop@kinds branch-link /work/repository - - - - - -'],
      'Waited for its ticket': ['jira:default/SHOP-111 observed Done'],
      'Became one': ['jira:default/SHOP-112 - -'],
      'Became part of it': ['jira:default/SHOP-112 - -'],
      'Was one for an hour': ['jira:default/SHOP-114 - -'],
      'By itself again': ['jira:default/SHOP-114 - -'],
      'Newer of 302': ['jira:default/SHOP-302 observed In Progress'],
      'Older of 302': ['jira:default/SHOP-302 observed In Progress'],
      'Newer of 301': ['jira:default/SHOP-301 observed In Progress'],
      'Older of 301': ['jira:default/SHOP-301 observed In Progress'],
      'Of the ticket 303': ['jira:default/SHOP-303 observed In Progress'],
      'Keeps another one': ['jira:default/SHOP-304 observed In Progress'],
      'Is kept by it': ['jira:default/SHOP-304 observed In Progress'],
      TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT: [
        'jira:default/SHOP-304 observed In Progress',
      ],
      'Session that committed': [
        'branch:github.com/example/shop@counts branch-link /work/counts observed counts 1 false 0 0',
      ],
      'Without an upstream': [
        'branch:github.com/example/shop@alone branch-link /work/alone observed alone - false 0 0',
      ],
    },
    id: 'web.work/rules-checkouts',
    project: (observation) =>
      byTitle(rowsIn(observation), (task) => markersOf(task).filter((marker) => !marker.startsWith('github.com'))),
  },
  {
    expected: {
      'A question and failing checks': [
        'Go on? open codex-request-user-input 14T07:10 - Invocation observed; presentation is not confirmed. No attributable answer is recorded.',
      ],
      'Waits and is asked': [
        'Two? open codex-request-user-input 14T07:20 - Invocation observed; presentation is not confirmed. No attributable answer is recorded.',
        'One? open codex-request-user-input 14T07:10 - Invocation observed; presentation is not confirmed. No attributable answer is recorded.',
      ],
      'Asked long ago': [
        'Second? open codex-request-user-input 04T07:20 - Invocation observed; presentation is not confirmed. No attributable answer is recorded.',
        'First? open codex-request-user-input 04T07:10 - Invocation observed; presentation is not confirmed. No attributable answer is recorded.',
      ],
      'The same number elsewhere': [
        'Please merge https://github.com/else/where/pull/180 open claude-desktop-declaration 14T08:00 - The session declared a request. No attributable answer is recorded.',
      ],
      'A number, and no request': [
        'Please merge #99 open claude-desktop-declaration 14T08:00 - A later user message is recorded; it does not identify an answer to this request.',
      ],
      'Put away with a question': [
        'Please look withdrawn claude-desktop-declaration 14T08:00 - The session was archived natively; no answer is established.',
      ],
      'Questions of other kinds': [
        'Taken? open codex-request-user-input 14T07:20 - The tool accepted this request. No attributable answer is recorded.',
        'Later? open codex-request-user-input-async 14T07:10 - Invocation observed; presentation is not confirmed. No attributable answer is recorded.',
      ],
      'Sixty-five questions': [
        64,
        'Question 22 of 554........................................................................ open codex-request-user-input 14T07:22 - Invocation observed; presentation is not confirmed. No attributable answer is recorded.',
        'Question 10 of 557........................................................................ open codex-request-user-input 14T07:10 - Invocation observed; presentation is not confirmed. No attributable answer is recorded.',
      ],
    },
    id: 'web.work/rules-requests',
    project: (observation) => byTitle(rowsIn(observation), (task) => inShort(requestsOf(task))),
  },
  {
    // Of those that are measured as a whole, and have a price, nothing is said here.
    expected: {
      'Only in Desktop': '1 0 0 / 0 zero 0 / partial false / 0 0 0 1',
      'Many below one': '1 20 0 / 0.052920000000000016 measured 0 / partial true / 21 0 0 0',
      'A busy branch': '60 0 0 / 0.15119999999999983 measured 0 / partial true / 60 0 0 0',
      'Counted by its root': '2 2 0 / 0.00252 partially measured 1400 / complete false / 3 0 1 0',
      'Counted by a root of nobody': '1 0 0 / 0 zero 0 / partial false / 0 0 0 1',
      'Not all of them were read': '1 1 0 / 0.00252 partially measured 700 / partial true / 2 0 0 0',
      'Told in part': '2 0 0 / 0.00252 measured 0 / partial false / 2 1 0 0',
    },
    id: 'web.work/rules-figures',
    project: (observation) =>
      byTitle(rowsIn(observation), (task) => {
        const figures = figuresOf(task);
        const isPlain =
          valueAt(figures, ['coverage']) === 'complete' &&
          valueAt(figures, ['rootOwnedSessions']) === 0 &&
          valueAt(figures, ['apiValue', 'unpricedFreshTokens']) === 0;
        return figures === null || isPlain ? null : inOneLine(figures);
      }),
  },
  {
    expected: {
      'Under an earlier identity': [
        [
          "Renamed in Desktop claude human claude --resume '50000000-0000-4000-8000-000000000420' /work/nowhere",
          '01T09:00 14T06:00 1112400000 19000 -',
        ],
      ],
      'Its Session said so later': [
        [
          "Session that says so codex human codex resume '50000000-0000-4000-8000-000000000490' /work/repository",
          '09T07:00 09T08:00 3600000 19000 -',
        ],
      ],
      'A Session of another machine': [
        [
          "Session of elsewhere codex human codex resume '50000000-0000-4000-8000-000000000450' /work/repository",
          '14T07:00 14T08:00 3600000 19000 -',
        ],
      ],
      'Known by a file alone': [
        [
          "Told by a file codex human codex resume '50000000-0000-4000-8000-000000000460' /work/repository",
          '13T07:00 13T08:00 3600000 19000 -',
        ],
      ],
      'A question and failing checks': [
        [
          "Asks with a request codex human codex resume '50000000-0000-4000-8000-000000000690' /work/repository",
          '14T07:00 14T08:00 3600000 19000 -',
        ],
      ],
      'Waits and is asked': [
        [
          "Asks while waiting codex human codex resume '50000000-0000-4000-8000-000000000700' /work/repository",
          '14T07:00 14T08:00 3600000 19000 -',
        ],
      ],
      'A branch that nobody knows elsewhere': [
        [
          "Without an upstream claude human claude --resume '50000000-0000-4000-8000-000000000730' /work/alone",
          '13T07:00 13T08:00 3600000 19000 -',
        ],
      ],
      'Gone, and nothing was in it': [
        [
          "Session in an empty place codex human codex resume '50000000-0000-4000-8000-000000000740' /work/empty",
          '12T07:00 12T08:00 3600000 19000 -',
        ],
      ],
      'Reviewed to the end': [
        [
          "Session that reviewed codex human codex resume '50000000-0000-4000-8000-000000000750' /work/repository",
          '13T07:00 13T08:00 3600000 19000 -',
        ],
      ],
      'Asked long ago': [
        [
          "Session of long ago codex human codex resume '50000000-0000-4000-8000-000000000760' /work/repository",
          '04T07:00 04T08:00 3600000 19000 -',
        ],
      ],
      'More than it tells': [
        [
          "Beside many reviews codex human codex resume '50000000-0000-4000-8000-000000000840' /work/repository",
          '12T07:00 12T08:00 3600000 19000 -',
        ],
      ],
      'Three of one moment': [
        [
          "Zebra codex human codex resume '50000000-0000-4000-8000-000000000860' /work/repository",
          '13T07:00 13T08:00 3600000 19000 -',
        ],
        [
          "apple codex human codex resume '50000000-0000-4000-8000-000000000861' /work/repository",
          '13T07:00 13T08:00 3600000 19000 -',
        ],
        [
          "Éclair codex human codex resume '50000000-0000-4000-8000-000000000862' /work/repository",
          '13T07:00 13T08:00 3600000 19000 -',
        ],
      ],
      'Counts that changed': [
        [
          "Session that committed claude human claude --resume '50000000-0000-4000-8000-000000000880' /work/counts",
          '12T08:00 12T09:00 3600000 19000 -',
        ],
      ],
      'Tells everything': [
        [
          "A working tree claude human claude --resume '50000000-0000-4000-8000-000000000500' /work/tree",
          '01T09:00 14T08:00 1119600000 19000 -',
        ],
      ],
      'A tool that cannot resume': [
        [
          'Of another tool opencode human CLI resume is not verified for this harness. -',
          '14T07:00 14T08:00 3600000 19000 -',
        ],
      ],
      'A branch by its full name': [
        [
          "On a full name codex human codex resume '50000000-0000-4000-8000-000000000502' /work/full",
          '14T07:00 14T08:00 3600000 19000 -',
        ],
      ],
      'Only in Desktop': [
        [
          "Never collected claude - claude --resume '50000000-0000-4000-8000-000000000503' /work/repository",
          '01T09:00 14T08:00 1119600000 - -',
        ],
      ],
      'Two files of one Session': [
        [
          "The newer file claude human claude --resume '50000000-0000-4000-8000-000000000504' /work/repository",
          '01T09:00 14T08:00 1119600000 19000 -',
        ],
      ],
      'Dates that are not whole': [
        [
          "Ended before it began codex human codex resume '50000000-0000-4000-8000-000000000506' /work/repository",
          '13T09:00 13T08:00 - 19000 -',
        ],
        [
          "Without an end codex human codex resume '50000000-0000-4000-8000-000000000505' /work/repository",
          '13T07:00 - - 19000 -',
        ],
      ],
      'Many below one': [
        [
          42,
          "Has many below codex human codex resume '50000000-0000-4000-8000-000000000510' /work/repository",
          '  below Has many below 13T07:00 13T08:00 3600000 19000 -',
        ],
      ],
      'One below the other, and both followed': [
        [
          "Upper codex human codex resume '50000000-0000-4000-8000-000000000511' /work/repository",
          '14T07:00 14T08:00 3600000 19000 -',
          "  below Upper Lower codex human codex resume '50000000-0000-4000-8000-000000000512' /work/repository",
          '  below Upper 14T07:00 14T08:00 3600000 19000 -',
          "  below Upper   below Lower Lowest codex delegated codex resume '50000000-0000-4000-8000-000000000513' /work/repository",
          '  below Upper   below Lower 14T07:00 14T08:00 3600000 19000 -',
        ],
        [
          "A judge codex automated-review codex resume '50000000-0000-4000-8000-000000000514' /work/repository",
          '13T07:00 13T08:00 3600000 19000 -',
        ],
      ],
      'Claude gave work to Codex': [
        [
          "Gives work away claude human claude --resume '50000000-0000-4000-8000-000000000515' /work/repository",
          '14T07:00 14T08:00 3600000 19000 -',
          "  below Gives work away Works for Claude codex delegated codex resume '50000000-0000-4000-8000-000000000516' /work/repository",
          '  below Gives work away 14T07:00 14T08:00 3600000 19000 -',
        ],
      ],
      'Begun from Desktop': [
        [
          "The first claude human claude --resume '50000000-0000-4000-8000-000000000517' /work/repository",
          '01T09:00 14T08:00 1119600000 19000 -',
          "  below The first The second claude human claude --resume '50000000-0000-4000-8000-000000000518' /work/repository",
          '  below The first 01T09:00 14T08:30 1121400000 19000 -',
        ],
      ],
      'Known by its branch': [
        [
          "Seen on the branch codex human codex resume '50000000-0000-4000-8000-000000000519' /work/seen",
          '14T07:00 14T08:00 3600000 19000 -',
        ],
      ],
      'A busy branch': [
        60,
        [
          "Busy 5259 codex human codex resume '50000000-0000-4000-8000-000000005259' /work/repository",
          '13T06:59 13T08:00 3660000 19000 -',
        ],
        [
          "Busy 5200 codex human codex resume '50000000-0000-4000-8000-000000005200' /work/repository",
          '13T06:00 13T08:00 7200000 19000 -',
        ],
      ],
      'Four kinds of Sessions': [
        [
          "By a program codex human codex resume '50000000-0000-4000-8000-000000000531' /work/repository",
          '13T07:00 13T08:00 3600000 19000 -',
        ],
        [
          "By nobody knows whom codex human codex resume '50000000-0000-4000-8000-000000000534' /work/repository",
          '13T07:00 13T08:00 3600000 19000 -',
        ],
      ],
      'Counted by its root': [
        [
          "Root of a fork codex human codex resume '50000000-0000-4000-8000-000000000540' /work/repository",
          '11T07:00 11T08:00 3600000 19000 -',
          "  below Root of a fork Counted by its root codex delegated codex resume '50000000-0000-4000-8000-000000000541' /work/repository",
          '  below Root of a fork 11T07:00 11T08:00 3600000 19000 -',
          "  below Root of a fork Below, without a price codex delegated codex resume '50000000-0000-4000-8000-000000000542' /work/repository",
          '  below Root of a fork 11T07:00 11T08:00 3600000 19000 -',
        ],
        [
          "Beside, without a price codex human codex resume '50000000-0000-4000-8000-000000000543' /work/repository",
          '10T07:00 10T08:00 3600000 19000 -',
        ],
      ],
      'Counted by a root of nobody': [
        [
          "Fork without its root codex delegated codex resume '50000000-0000-4000-8000-000000000536' /work/repository",
          '11T07:00 11T08:00 3600000 19000 -',
        ],
      ],
      'Not all of them were read': [
        [
          "First of three codex human codex resume '50000000-0000-4000-8000-000000000544' /work/repository",
          '11T07:00 11T08:00 3600000 19000 -',
          "  below First of three Second of three codex delegated codex resume '50000000-0000-4000-8000-000000000545' /work/repository",
          '  below First of three 11T07:00 11T08:00 3600000 19000 -',
        ],
      ],
      'Told in part': [
        [
          "Told in part codex human codex resume '50000000-0000-4000-8000-000000000547' /work/repository",
          '14T07:00 14T08:00 3600000 19000 -',
        ],
        [
          "Used nothing codex human codex resume '50000000-0000-4000-8000-000000000548' /work/repository",
          '14T07:00 14T08:00 3600000 19000 -',
        ],
      ],
      'The same number elsewhere': [
        [
          "An address claude human claude --resume '50000000-0000-4000-8000-000000000550' /work/repository",
          '01T09:00 14T08:00 1119600000 19000 -',
        ],
      ],
      'A number, and no request': [
        [
          "A number claude human claude --resume '50000000-0000-4000-8000-000000000551' /work/repository",
          '01T09:00 14T09:00 1123200000 19000 -',
        ],
      ],
      'Put away with a question': [
        [
          "Put away claude human claude --resume '50000000-0000-4000-8000-000000000552' /work/repository",
          '01T09:00 14T08:00 1119600000 19000 -',
        ],
      ],
      'Questions of other kinds': [
        [
          "Asks in other ways codex human codex resume '50000000-0000-4000-8000-000000000553' /work/repository",
          '14T07:00 14T08:00 3600000 19000 -',
        ],
      ],
      'Sixty-five questions': [
        [
          "Many questions 554 codex human codex resume '50000000-0000-4000-8000-000000000554' /work/repository",
          '14T07:00 14T08:00 3600000 19000 -',
        ],
        [
          "Many questions 555 codex human codex resume '50000000-0000-4000-8000-000000000555' /work/repository",
          '14T07:00 14T08:00 3600000 19000 -',
        ],
        [
          "Many questions 556 codex human codex resume '50000000-0000-4000-8000-000000000556' /work/repository",
          '14T07:00 14T08:00 3600000 19000 -',
        ],
        [
          "Many questions 557 codex human codex resume '50000000-0000-4000-8000-000000000557' /work/repository",
          '14T07:00 14T08:00 3600000 19000 -',
        ],
        [
          "Many questions 558 codex human codex resume '50000000-0000-4000-8000-000000000558' /work/repository",
          '14T07:00 14T08:00 3600000 19000 -',
        ],
      ],
      'Session that committed': [
        [
          "Session that committed claude human claude --resume '50000000-0000-4000-8000-000000000880' /work/counts",
          '12T08:00 12T09:00 3600000 19000 -',
        ],
      ],
      'Without an upstream': [
        [
          "Without an upstream claude human claude --resume '50000000-0000-4000-8000-000000000730' /work/alone",
          '13T07:00 13T08:00 3600000 19000 -',
        ],
      ],
    },
    id: 'web.work/rules-sessions',
    project: (observation) => toldIn(observation, 'sessions'),
  },
  {
    expected: {
      facts: {
        'Threads that nobody counted': [
          '10T09:00 pull-request-opened - PR #61 Change 61',
          '12T09:00 pull-request-closed someone PR #61 Change 61',
          '12T09:00 pull-request-draft someone PR #61 Change 61',
        ],
        'Merged and closed': [
          '10T09:00 pull-request-opened - PR #164 Change 164',
          '10T09:00 pull-request-opened - PR #64 Change 64',
          '14T09:00 pull-request-merged - PR #64 Change 64',
        ],
        'Merged and open': [
          '10T09:00 pull-request-opened - PR #165 Change 165',
          '10T09:00 pull-request-opened - PR #65 Change 65',
          '14T09:00 pull-request-merged - PR #65 Change 65',
        ],
        'Merged and open long ago': [
          '02T09:00 pull-request-opened - PR #166 Change 166',
          '02T09:00 pull-request-opened - PR #66 Change 66',
          '04T09:00 pull-request-merged - PR #66 Change 66',
        ],
        'Merged and closed, read long ago': [
          '02T09:00 pull-request-opened - PR #168 Change 168',
          '10T09:00 pull-request-opened - PR #68 Change 68',
          '14T09:00 pull-request-merged - PR #68 Change 68',
        ],
        'Back and forth': [
          '10T09:00 pull-request-opened - PR #82 Change 82',
          '10T12:00 pull-request-draft synthetic-owner PR #82 Change 82',
          '11T12:00 pull-request-ready synthetic-owner PR #82 Change 82',
          '12T12:00 pull-request-closed - PR #82 Change 82',
          '13T12:00 pull-request-reopened - PR #82 Change 82',
          '14T10:00 pull-request-merged - PR #82 Change 82',
        ],
        'More than it tells': [
          192,
          '10T09:00 pull-request-opened - PR #101 Change 101',
          '11T00:47 pull-request-approved synthetic-reviewer PR #101 Change 101',
        ],
        'A year and two days': [
          '2025-07-01T00:00 pull-request-opened - PR #85 Change 85',
          '2025-07-13T10:01 pull-request-approved a PR #85 Change 85',
          '2025-07-13T10:02 pull-request-approved b PR #85 Change 85',
          '15T10:02 pull-request-approved c PR #85 Change 85',
          '15T10:03 pull-request-approved d PR #85 Change 85',
        ],
      },
      marks: {
        'More than it tells': [
          240,
          '10T09:00 event pull-request-opened PR #101 opened github.com/example/shop#101',
          '13T00:47 event - Following -',
        ],
        'A year and two days': [
          '2025-07-13T10:02 event pull-request-approved PR #85 approved by b github.com/example/shop#85',
          '15T10:02 event pull-request-approved PR #85 approved by c github.com/example/shop#85',
        ],
        'A busy branch': [60, '13T06:00 session codex Busy 5200 -', '13T06:59 session codex Busy 5259 -'],
      },
    },
    id: 'web.work/rules-facts',
    project: (observation) => ({
      facts: toldIn(observation, 'facts', 3),
      marks: byTitle(rowsIn(observation), (task) => {
        const marks = marksOf(task);
        return marks.length > FEW || titleOf(task) === 'A year and two days' ? inShort(marks) : null;
      }),
    }),
  },
  {
    expected: {
      detached: {
        'Its request was taken away': ['github.com/example/shop#4141'],
        'Not of that ticket': ['jira:default/SHOP-47'],
        'Not of the ticket 303': ['jira:default/SHOP-303'],
        'Followed on another machine': ['github.com/example/shop#1302', 'github.com/example/shop#1301'],
      },
      intake: [
        'jira:default/SHOP-402 12T09:00 -',
        'jira:default/SHOP-403 12T09:00 -',
        'jira:default/SHOP-401 11T09:00 -',
      ],
      suggestions: [
        {
          blockers: [],
          issue: null,
          tasks: ['keeps Was one for an hour user 0', 'goes By itself again user 0'],
        },
        {
          blockers: ['“Older of 301” is Waiting; resume following it first.'],
          issue: 'Ticket SHOP-301',
          tasks: ['goes Newer of 301 user 0', 'keeps Older of 301 user 0'],
        },
        {
          blockers: ['“Older of 302” is a review; a review stays its own task.'],
          issue: 'Ticket SHOP-302',
          tasks: ['goes Newer of 302 user 0', 'keeps Older of 302 user 0'],
        },
        {
          blockers: [
            '“Keeps another one” is already part of a combination.',
            '“Is kept by it” is already part of a combination.',
            '“TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT” has a note; move or clear it first.',
          ],
          issue: 'Ticket SHOP-304',
          tasks: [
            'keeps Keeps another one user 0',
            'goes Is kept by it user 0',
            'goes TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT user 0',
          ],
        },
      ],
    },
    id: 'web.work/rules-together',
    project: (observation) => ({
      detached: toldIn(observation, 'detached'),
      intake: intakeIn(openIn(observation)),
      suggestions: suggestionsIn(openIn(observation)),
    }),
  },
  {
    expected: {
      'with a request nobody can read': [
        'checkouts ok 15T09:40 -',
        'github truncated 15T09:40 -',
        'jira ok 15T09:40 -',
        'sessions truncated 15T09:00 Some linked session evidence was unavailable or exceeded the read bounds. Running state is unknown for the linked sessions.',
      ],
      'an old report': [
        'checkouts ok 15T09:40 -',
        'github unauthenticated 15T09:40 -',
        'jira never-run - -',
        'sessions ok 08T09:59 Running state is unknown for the linked sessions.',
      ],
      'with rows nobody can read': [
        'checkouts unavailable - Some source run records could not be read.',
        'github unauthenticated 15T09:40 -',
        'jira unavailable - Some source run records could not be read.',
        'sessions ok 08T09:59 Running state is unknown for the linked sessions.',
      ],
      'without anything': [
        'checkouts failed 15T09:40 -',
        'github never-run - -',
        'jira disabled 15T09:40 Synthetic reason',
        'sessions never-run - -',
      ],
    },
    id: 'web.work/rules-sources',
    project: (observation) =>
      Object.fromEntries([
        ['with a request nobody can read', sourcesIn(openIn(observation))],
        ...['an old report', 'with rows nobody can read', 'without anything'].map((action) => [
          action,
          sourcesIn(pageIn(observation, action)),
        ]),
      ]),
  },
];
