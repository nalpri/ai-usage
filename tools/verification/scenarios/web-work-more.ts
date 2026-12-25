import type { JsonValue } from '../digest';
import type { Observation, ProcedureCall } from '../replay/action';
import type { Case, Player } from '../replay/replay';
import { insert } from './synthetic-database';
import {
  activityOf,
  answersByName,
  byTitle,
  intakeIn,
  readingOf,
  requestsOf,
  sourcesIn,
  suggestionsIn,
  tasksIn,
} from './work-answers';
import { detail, list } from './work-questions';
import { prepared, tasksOf } from './work-stores';
import { NO_REPORT } from './work-tasks';
import { july, numbered, taskId } from './work-writes';

const LISTS = {
  done: list({ tab: 'done' }),
  open: list({ limit: 100 }),
} as const;
/** The store lost its report, and the last look at Claude Desktop did not read all of it. */
const APART = {
  'a task of Claude Desktop': detail(taskId(205)),
  open: LISTS.open,
} as const;

/** Belongs to a task that was combined into another one. */
const UNREADABLE_EVENT = insert('work_thread_events', {
  at: july(12, '11:00'),
  event_id: numbered(9, 9101),
  event_json: 'no JSON',
  thread_id: taskId(261),
});
const PARTIAL_LOOK = 'UPDATE claude_desktop_collection_state SET files_seen = files_seen + 1, rejected = 1;';

export const MORE_READS = ['more listed', 'more seen', 'more without a report'];

export const readMore = async ({
  ask,
  write,
}: {
  readonly ask: (name: string, calls: readonly ProcedureCall[], minute: number) => Promise<JsonValue>;
  readonly write: Player['write'];
}): Promise<void> => {
  await write(prepared('work-more', UNREADABLE_EVENT));
  await ask('more listed', Object.values(LISTS), 6);
  await ask('more seen', tasksOf('work-more').map(detail), 6);
  await write(prepared('work-more', `${NO_REPORT} ${PARTIAL_LOOK}`));
  await ask('more without a report', Object.values(APART), 7);
};

const openIn = (observation: Observation): JsonValue => answersByName(LISTS, observation, 'more listed').open ?? null;
const apartIn = (observation: Observation): JsonValue =>
  answersByName(APART, observation, 'more without a report').open ?? null;

/** One task for each thing in which two implementations can disagree although they agree on what is regular. */
export const MORE_CASES: readonly Case[] = [
  {
    expected: {
      done: [
        'Ended with the ticket 323 12T09:00 13T09:00 70000000-0000-4000-8000-000000000223',
        'Ended with the ticket 406 12T09:00 13T09:00 70000000-0000-4000-8000-000000000225',
      ],
      open: [
        'Closed half a minute before its merge 10T09:00 14T10:00 70000000-0000-4000-8000-000000000251',
        'Two repositories 10T09:00 14T09:00 70000000-0000-4000-8000-000000000209',
        'A repository spelt twice 10T09:00 14T09:00 70000000-0000-4000-8000-000000000210',
        'Spelt otherwise on another machine 10T09:00 14T09:00 70000000-0000-4000-8000-000000000211',
        'Identifiers in another order 10T09:00 14T09:00 70000000-0000-4000-8000-000000000213',
        'The ticket that stands for none 10T09:00 14T09:00 70000000-0000-4000-8000-000000000217',
        'With both tickets in its branch 10T09:00 14T09:00 70000000-0000-4000-8000-000000000218',
        'Reviews the ticket 328 10T09:00 14T09:00 70000000-0000-4000-8000-000000000221',
        'Reviews the ticket 405 10T09:00 14T09:00 70000000-0000-4000-8000-000000000224',
        'In conflict, by one word of two 10T09:00 14T09:00 70000000-0000-4000-8000-000000000245',
        'Merged, and files are left 10T09:00 14T09:00 70000000-0000-4000-8000-000000000247',
        'Merged, and gone with its files 10T09:00 14T09:00 70000000-0000-4000-8000-000000000248',
        'Changes asked for, and failing checks 10T09:00 14T09:00 70000000-0000-4000-8000-000000000249',
        'Went on after Claude Desktop 01T09:00 14T08:20 70000000-0000-4000-8000-000000000205',
        'Without one of its children 12T09:00 14T08:10 70000000-0000-4000-8000-000000000240',
        'With milliseconds 12T09:00 14T08:00:00.123Z 70000000-0000-4000-8000-000000000206',
        'Two questions of one call 12T09:00 14T08:00 70000000-0000-4000-8000-000000000201',
        'A question that was left out 12T09:00 14T08:00 70000000-0000-4000-8000-000000000202',
        'A question that was cut 12T09:00 14T08:00 70000000-0000-4000-8000-000000000203',
        'Asked in a file that is gone 01T09:00 14T08:00 70000000-0000-4000-8000-000000000204',
        'Gave its work to nobody known 12T09:00 14T08:00 70000000-0000-4000-8000-000000000241',
        'With a judge, and without one that was not read 12T09:00 14T08:00 70000000-0000-4000-8000-000000000242',
        'A place that nobody looked at 01T09:00 14T08:00 70000000-0000-4000-8000-000000000243',
        'An open ticket, and a commit 12T09:00 14T08:00 70000000-0000-4000-8000-000000000250',
        'Committed 14T07:00 14T08:00 90000000-0000-4000-8000-000000000063',
        'Left files behind 14T07:00 14T08:00 90000000-0000-4000-8000-000000000066',
        'Lost its files 14T07:00 14T08:00 90000000-0000-4000-8000-000000000069',
        'Of the ticket 320 12T09:00 13T09:00 70000000-0000-4000-8000-000000000207',
        '😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀 12T09:00 13T09:00 70000000-0000-4000-8000-000000000208',
        'Two links taken away at once 12T09:00 13T09:00 70000000-0000-4000-8000-000000000212',
        'One name on two sites 12T09:00 13T09:00 70000000-0000-4000-8000-000000000214',
        'A ticket that says everything 12T09:00 13T09:00 70000000-0000-4000-8000-000000000216',
        'Of one of both 12T09:00 13T09:00 70000000-0000-4000-8000-000000000219',
        'Of the ticket 328 12T09:00 13T09:00 70000000-0000-4000-8000-000000000220',
        'Of the ticket 323 12T09:00 13T09:00 70000000-0000-4000-8000-000000000222',
        'Has the request 12T09:00 13T09:00 70000000-0000-4000-8000-000000000226',
        'Gave the request away 12T09:00 13T09:00 70000000-0000-4000-8000-000000000227',
        'One of nine 230 12T09:00 13T09:00 70000000-0000-4000-8000-000000000230',
        'One of nine 231 12T09:00 13T09:00 70000000-0000-4000-8000-000000000231',
        'One of nine 232 12T09:00 13T09:00 70000000-0000-4000-8000-000000000232',
        'One of nine 233 12T09:00 13T09:00 70000000-0000-4000-8000-000000000233',
        'One of nine 234 12T09:00 13T09:00 70000000-0000-4000-8000-000000000234',
        'One of nine 235 12T09:00 13T09:00 70000000-0000-4000-8000-000000000235',
        'One of nine 236 12T09:00 13T09:00 70000000-0000-4000-8000-000000000236',
        'One of nine 237 12T09:00 13T09:00 70000000-0000-4000-8000-000000000237',
        'One of nine 238 12T09:00 13T09:00 70000000-0000-4000-8000-000000000238',
        'With the testers, and no request 12T09:00 13T09:00 70000000-0000-4000-8000-000000000244',
        'One of three 260 12T09:00 13T09:00 70000000-0000-4000-8000-000000000260',
        'With an aim 12T09:00 12T09:00 70000000-0000-4000-8000-000000000215',
        'An analysis of nothing 12T09:00 12T09:00 70000000-0000-4000-8000-000000000246',
      ],
    },
    id: 'web.work/more-order',
    project: (observation) =>
      Object.fromEntries(
        Object.entries(answersByName(LISTS, observation, 'more listed')).map(([name, answer]) => [
          name,
          tasksIn(answer).map(activityOf),
        ]),
      ),
  },
  {
    expected: {
      'Closed half a minute before its merge': 'to-tidy ready-to-close merged-complete end-follow-up / 14T10:00 merged',
      'Two repositories':
        'yours to-resume ready-to-merge open-pr / 10T09:00 pull-request / ready-to-merge / ready-to-merge',
      'A repository spelt twice': 'yours to-resume ready-to-merge open-pr / 10T09:00 pull-request / ready-to-merge',
      'Spelt otherwise on another machine':
        'yours to-resume ready-to-merge open-pr / 10T09:00 pull-request / ready-to-merge',
      'Identifiers in another order':
        'yours to-resume ready-to-merge open-pr / 10T09:00 pull-request / ready-to-merge / ready-to-merge / ready-to-merge',
      'The ticket that stands for none':
        'yours to-resume ready-to-merge open-pr / 10T09:00 pull-request / ready-to-merge',
      'With both tickets in its branch':
        'yours to-resume ready-to-merge open-pr / 10T09:00 pull-request / ready-to-merge',
      'Reviews the ticket 328': 'yours to-resume ready-to-merge open-pr / 10T09:00 pull-request / ready-to-merge',
      'Reviews the ticket 405':
        'yours to-resume ready-to-merge open-pr / 10T09:00 pull-request / ready-to-merge / source-unknown',
      'In conflict, by one word of two':
        'yours to-resume merge-conflict open-pr / 10T09:00 pull-request / merge-conflict',
      'Merged, and files are left':
        'to-tidy to-resume local-files copy-context / 12T09:00 last-commit / source-unknown / local-files / source-unavailable',
      'Merged, and gone with its files':
        'to-tidy undecided unread-checkout copy-context / 14T09:00 merged / source-unknown / source-unavailable / source-unavailable',
      'Changes asked for, and failing checks':
        'yours to-resume changes-requested open-pr / 10T09:00 pull-request / changes-requested / failing-checks',
      'Went on after Claude Desktop':
        'yours to-resume native-request resume-session / 14T08:00 asked / native-request / source-unknown / source-unavailable',
      'Without one of its children':
        'in-flight undecided source-unavailable copy-context / 14T08:10 activity / source-unknown / source-unavailable',
      'With milliseconds':
        'in-flight undecided source-unavailable copy-context / 14T08:00:00.123Z activity / source-unknown / source-unavailable',
      'Two questions of one call':
        'yours to-resume native-request resume-session / 14T07:10 asked / native-request / native-request / source-unavailable',
      'A question that was left out':
        'in-flight undecided source-unavailable copy-context / 14T08:00 activity / source-unknown / source-unavailable',
      'A question that was cut':
        'yours to-resume native-request resume-session / 14T07:10 asked / native-request / source-unknown / source-unavailable',
      'Asked in a file that is gone':
        'yours to-resume native-request resume-session / 14T08:00 asked / native-request / source-unknown / source-unavailable',
      'Gave its work to nobody known':
        'in-flight undecided source-unavailable copy-context / 14T08:00 activity / source-unknown / source-unavailable',
      'With a judge, and without one that was not read':
        'in-flight undecided source-unavailable copy-context / 14T08:00 activity / source-unknown / source-unavailable',
      'A place that nobody looked at':
        'in-flight undecided source-unavailable copy-context / 14T08:00 activity / source-unknown / source-unknown / source-unavailable',
      'An open ticket, and a commit':
        'yours to-resume unpushed-commits copy-context / 12T09:00 last-commit / source-unknown / unpushed-commits / jira-open / source-unavailable',
      Committed:
        'yours to-resume unpushed-commits copy-context / 12T09:00 last-commit / source-unknown / unpushed-commits / source-unavailable',
      'Left files behind':
        'yours to-resume local-files copy-context / 12T09:00 last-commit / source-unknown / local-files / source-unavailable',
      'Lost its files':
        'in-flight undecided source-unavailable copy-context / 14T08:00 activity / source-unknown / source-unavailable / source-unavailable',
      'Of the ticket 320': 'yours to-resume jira-open open-jira / 13T09:00 activity / jira-open',
      '😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀':
        'yours to-resume jira-open open-jira / 13T09:00 activity / jira-open',
      'Two links taken away at once': 'in-flight undecided next-step copy-context / 13T09:00 activity',
      'One name on two sites': 'yours to-resume jira-open open-jira / 13T09:00 activity / source-unknown / jira-open',
      'A ticket that says everything': 'yours to-resume jira-open open-jira / 13T09:00 activity / jira-open',
      'Of one of both': 'yours to-resume jira-open open-jira / 13T09:00 activity / jira-open',
      'Of the ticket 328': 'yours to-resume jira-open open-jira / 13T09:00 activity / jira-open',
      'Of the ticket 323': 'yours to-resume jira-open open-jira / 13T09:00 activity / jira-open',
      'Has the request': 'yours to-resume jira-open open-jira / 13T09:00 activity / source-unknown / jira-open',
      'Gave the request away': 'yours to-resume jira-open open-jira / 13T09:00 activity / jira-open',
      'One of nine 230': 'yours to-resume jira-open open-jira / 13T09:00 activity / jira-open',
      'One of nine 231': 'yours to-resume jira-open open-jira / 13T09:00 activity / jira-open',
      'One of nine 232': 'yours to-resume jira-open open-jira / 13T09:00 activity / jira-open',
      'One of nine 233': 'yours to-resume jira-open open-jira / 13T09:00 activity / jira-open',
      'One of nine 234': 'yours to-resume jira-open open-jira / 13T09:00 activity / jira-open',
      'One of nine 235': 'yours to-resume jira-open open-jira / 13T09:00 activity / jira-open',
      'One of nine 236': 'yours to-resume jira-open open-jira / 13T09:00 activity / jira-open',
      'One of nine 237': 'yours to-resume jira-open open-jira / 13T09:00 activity / jira-open',
      'One of nine 238': 'yours to-resume jira-open open-jira / 13T09:00 activity / jira-open',
      'With the testers, and no request': 'yours to-resume jira-open open-jira / 13T09:00 activity / jira-open',
      'One of three 260': 'yours to-resume jira-open open-jira / 13T09:00 activity / jira-open',
      'With an aim': 'in-flight undecided next-step copy-context / 12T09:00 activity',
      'An analysis of nothing': 'in-flight undecided next-step copy-context / 12T09:00 activity',
    },
    id: 'web.work/more-readings',
    project: (observation) => byTitle(openIn(observation), (task) => readingOf(task).join(' / ')),
  },
  {
    expected: {
      'without a report': {
        'Asked in a file that is gone': [
          'Please look open claude-desktop-declaration 14T08:00 - The session declared a request. No attributable answer is recorded.',
        ],
        'Went on after Claude Desktop': [
          'Please look open claude-desktop-declaration 14T08:00 - The session declared a request. No attributable answer is recorded.',
        ],
      },
      'Went on after Claude Desktop': [
        'Please look open claude-desktop-declaration 14T08:00 - The session declared a request. No attributable answer is recorded.',
      ],
      'Two questions of one call': [
        'Which other size? open codex-request-user-input 14T07:10 - Invocation observed; presentation is not confirmed. No attributable answer is recorded.',
        'Which size? open codex-request-user-input 14T07:10 - Invocation observed; presentation is not confirmed. No attributable answer is recorded.',
      ],
      'A question that was cut': [
        'Begins and open codex-request-user-input 14T07:10 - Invocation observed; presentation is not confirmed. No attributable answer is recorded.',
      ],
      'Asked in a file that is gone': [
        'Please look open claude-desktop-declaration 14T08:00 - The session declared a request. No attributable answer is recorded.',
      ],
    },
    id: 'web.work/more-requests',
    project: (observation) => ({
      'without a report': byTitle(apartIn(observation), requestsOf),
      ...byTitle(openIn(observation), requestsOf),
    }),
  },
  {
    expected: {
      intake: ['jira:default/SHOP-405 12T09:00 -', 'jira:default/SHOP-406 12T09:00 -'],
      sources: [
        'checkouts ok 15T09:40 -',
        'github ok 15T09:40 -',
        'jira truncated 15T09:40 -',
        'sessions truncated 15T09:00 Some linked session evidence was unavailable or exceeded the read bounds. Running state is unknown for the linked sessions.',
      ],
      suggestions: [
        {
          blockers: [
            '“😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀” has a note; move or clear it first.',
          ],
          issue: 'Ticket SHOP-320',
          tasks: [
            'keeps Of the ticket 320 user 0',
            'goes 😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀 user 0',
          ],
        },
        {
          blockers: ['github.com/example/shop#2111 is detached from one task but active on another.'],
          issue: 'Ticket SHOP-324',
          tasks: ['keeps Has the request user 0 github.com/example/shop#2111', 'goes Gave the request away user 0'],
        },
        {
          blockers: ['More than 8 tasks follow this ticket.'],
          issue: 'Ticket SHOP-325',
          tasks: [
            'keeps One of nine 230 user 0',
            'goes One of nine 231 user 0',
            'goes One of nine 232 user 0',
            'goes One of nine 233 user 0',
            'goes One of nine 234 user 0',
            'goes One of nine 235 user 0',
            'goes One of nine 236 user 0',
            'goes One of nine 237 user 0',
            'goes One of nine 238 user 0',
          ],
        },
      ],
      'without a report': [
        'checkouts ok 15T09:40 -',
        'github ok 15T09:40 -',
        'jira truncated 15T09:40 -',
        'sessions truncated 15T09:00 Some linked session evidence was unavailable or exceeded the read bounds. Running state is unknown for the linked sessions.',
      ],
    },
    id: 'web.work/more-together',
    project: (observation) => ({
      intake: intakeIn(openIn(observation)),
      sources: sourcesIn(openIn(observation)),
      suggestions: suggestionsIn(openIn(observation)),
      'without a report': sourcesIn(apartIn(observation)),
    }),
  },
];
