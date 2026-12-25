import type { Scenario } from '../replay/replay';
import { pick, type Row, rowsOf } from './projections';
import { eachSaid, nobodyIsToldASecret } from './pull-request-looks';
import { sharedCases } from './shared-cases';
import { TOKENS } from './synthetic-github';
import { askedTwice, followedIn, MANY_BRANCHES, saying, shortly, titlesIn, waitsIn } from './work-followed';
import { LATER_REQUESTS, NOTING_SESSIONS, REQUESTS, TILL } from './work-found';

const caseId = (name: string): string => `work.pull-requests/${name}`;

const FIRST_RUN = '2026-07-15T10:05:00.000Z';
/** A task that the first run makes, with its links. */
const made = (title: string, links: readonly string[], more: Row = {}): Row => ({
  at: [FIRST_RUN],
  follow_state: 'following',
  intent: 'change',
  links: [...links],
  origin: 'pull-request',
  project_label: 'example/shop',
  title,
  ...more,
});
const linkOf = ({ detached_at, link_key, provenance }: Row): string =>
  `${shortly(link_key)} ${provenance}${detached_at === null ? '' : ', taken away'}`;
const LONG_TITLE = `é${'t'.repeat(198)}\u{fffd}`;

/** The branches of what is found, and the Sessions that noted it, do not tell of everything. */
const NOT_SURE = {
  ...MANY_BRANCHES,
  'declared-sessions-truncated':
    'Some declared session links could not be read or exceeded the read or attachment limits.',
  'work-thread-identity-uncertain':
    'Session evidence does not establish a unique task identity; pull requests remain independently discovered.',
};
const { madeIn, toldFrom } = followedIn('work-found');

export const workPullRequests: Scenario = askedTwice({
  cases: [
    ...sharedCases('work.pull-requests'),
    {
      expected: {
        // A branch names a ticket when that is a part of its own. This one is merged, and the search still has it.
        '#1': made('Paint the shop', ['#1 origin', '@SHOP-9-door declared'], { project_label: 'Example/Shop' }),
        // Of three requests for one ticket, the first one makes its task, as their names are sorted and not their numbers.
        '#11': made('About 11', [
          '#11 origin',
          '#15 declared',
          '#2 declared',
          '@SHOP-11 declared',
          '@again/SHOP-11 declared',
          '@other/SHOP-11 declared',
          'SHOP-11 declared',
        ]),
        // Somebody took its branch away from the task that had it.
        '#13': made('About 13', ['#13 origin']),
        // A ticket that two follow is of neither. A branch of small letters is another one.
        '#14': made('About 14', ['#14 origin', '@SHOP-14 declared']),
        // A branch that names two tickets says of neither that the task follows it. Yet another request finds the task by it.
        '#16': made('About 16', ['#16 origin', '#18 declared', '@SHOP-16/SHOP-17 declared', '@fix/SHOP-16 declared']),
        // No ticket has the number 0.
        '#19': made('About 19', ['#19 origin', '@SHOP-0/paint declared']),
        // Somebody who is asked for a review does not work on the branch, nor on its ticket.
        '#21': made('About 21', ['#21 origin', '@SHOP-10/review declared', 'Session 21 declared'], {
          intent: 'review',
        }),
        '#22': made('About 22', ['#22 origin'], { intent: 'review' }),
        // Whoever ended the task of a ticket gets another one. The Session was taken away from its task.
        '#3': made(LONG_TITLE, ['#3 origin', '@SHOP-13 declared', 'Session 3 declared']),
        // The Sessions say too little: two tasks have one each, it is not the client's own word, there was a request
        // before, or there is one, or two tasks have the same one. No branch has the name HEAD, nor one of 256 letters.
        '#33': made('About 33', ['#33 origin', 'Session 33 declared', 'Session 34 declared']),
        '#35': made('About 35', ['#35 origin', 'Session 35 declared']),
        // Two tasks have its branch, and the ticket was taken away from the one whose request names it.
        '#36': made('About 36', ['#36 origin', 'SHOP-38 declared', 'Session 36 declared']),
        // The branch is of a task that ended or is full, or everybody's, and the ticket of the first one is of a full task.
        '#5': made('example/shop#5', ['#5 origin']),
        '#6': made('About 6', ['#6 origin', 'Session 6 declared']),
        '#8': made('About 8', ['#8 origin', 'Session 8 declared']),
        // Another repository has a branch of the same name.
        'github.com/example/till#27': made(
          'About 27',
          ['branch:github.com/example/till@change-4 declared', 'github.com/example/till#27 origin'],
          { project_label: TILL },
        ),
      },
      id: caseId('what-a-task-is-made-of'),
      project: (observation) =>
        Object.fromEntries(
          madeIn(observation, 'first').map((task) => [
            shortly(task.origin_key),
            {
              ...pick(task, ['follow_state', 'intent', 'origin', 'project_label', 'title']),
              at: [...new Set([task.created_at, task.last_activity_at, task.updated_at])].map((at) => `${at}`),
              links: rowsOf(observation, 'first', 'work_thread_links')
                .filter(({ thread_id }) => thread_id === task.thread_id)
                .map(linkOf)
                .sort(),
            },
          ]),
        ),
    },
    {
      // A branch that is known, that is everybody's or of a fork, or for which there is no room, is not added.
      expected: [
        'Had the Session, and ended: link-added #50',
        'Had the Session, and ended: link-added @feat/number-50 (Head branch of #50)',
        'Had the Session, and ended: link-added Session 29',
        'Has the Session of a request: link-added #32',
        'Has the Sessions of two requests, and room for both: link-added #31',
        'Has the Sessions of two requests, and room for both: link-added #57',
        // Whoever has a branch has it on every machine. A ticket is followed on one.
        'Has the branch on another machine: link-added #26 (Head branch change-26)',
        'Has the branch, and is a task of its own again: link-added #4 (Head branch change-4)',
        'Has the request, and not its Session: link-added Session 37',
        'Has the same request: link-added Session 37',
        'Is made of a branch: link-added #60 (Head branch change-60)',
        'Keeps another task: link-added #49',
        'Keeps another task: link-added #52 (Head branch change-52)',
        'Keeps another task: link-added #61 (Head branch names SHOP-47)',
        `Keeps another task: link-added @${'b'.repeat(255)} (Head branch of #49)`,
        'Keeps another task: link-added @feat/number-51 (Head branch of #51)',
        'Keeps another task: link-added Session 51',
        'Waits, and has the branch, which names a ticket: link-added #24 (Head branch SHOP-24/change)',
        'Waits, and has two tickets: link-added #7 (Head branch names SHOP-9)',
        'Waits, and has two tickets: link-added #9 (Head branch names SHOP-9)',
        'Waits, and has two tickets: link-added @SHOP-9/SHOP-9 (Head branch of #9)',
      ],
      id: caseId('which-tasks-they-belong-to'),
      project: (observation) => toldFrom(observation, 'first', false),
    },
    {
      expected: [
        ...[11, 13, 14, 16, 19, 21, 22, 27, 33, 35, 36, 6, 8].map((number) => `About ${number}: created, following`),
        'About 11: link-added #15 (Head branch names SHOP-11)',
        'About 11: link-added #2 (Head branch names SHOP-11)',
        'About 11: link-added @again/SHOP-11 (Head branch of #15)',
        'About 11: link-added @other/SHOP-11 (Head branch of #2)',
        'About 11: link-added SHOP-11 (Head branch names SHOP-11)',
        'About 16: link-added #18 (Head branch names SHOP-16)',
        'About 16: link-added @fix/SHOP-16 (Head branch of #18)',
        'About 33: link-added Session 34',
        'About 36: link-added SHOP-38 (Head branch names SHOP-38)',
        ...[21, 33, 35, 36, 6, 8].map((number) => `About ${number}: link-added Session ${number}`),
        'Paint the shop: created, following',
        'example/shop#5: created, following',
        `${LONG_TITLE}: created, following`,
        `${LONG_TITLE}: link-added Session 3`,
      ].sort(),
      id: caseId('what-is-told-of-a-new-task'),
      project: (observation) => toldFrom(observation, 'first', true),
    },
    {
      // Nobody can look at what these wait for, and a request that they get does not end it.
      expected: {
        'Waits, and has the branch, which names a ticket': ['waiting 2', 'waiting 2'],
        'Waits, and has two tickets': ['waiting 2', 'waiting 2'],
      },
      id: caseId('a-new-request-ends-no-wait'),
      project: waitsIn,
    },
    {
      // A request that GitHub did not show before takes the last place of its task. Two others want one place, and neither
      // gets it. Everything else was there, and a task keeps the title that it has.
      expected: [
        0,
        1,
        ['Has the Session of a request that nobody can see yet, and room for it alone: link-added #56'],
        [],
        [],
      ],
      id: caseId('nothing-is-made-twice'),
      project: (observation) => [
        ...['work_threads', 'work_thread_links'].map(
          (table) => rowsOf(observation, 'later', table).length - rowsOf(observation, 'first', table).length,
        ),
        toldFrom(observation, 'later', false),
        toldFrom(observation, 'later', true),
        madeIn(observation, 'later').flatMap(({ thread_id, title }) =>
          titlesIn(observation, 'first')(thread_id) === title ? [] : [`${title}`],
        ),
      ],
    },
    {
      expected: { first: saying('10:05', 40, 3, NOT_SURE), later: saying('10:10', 40, 0, NOT_SURE) },
      id: caseId('what-a-run-says'),
      project: eachSaid,
    },
    nobodyIsToldASecret('work.pull-requests'),
  ],
  confidential: Object.values(TOKENS),
  files: { ...NOTING_SESSIONS, ...REQUESTS },
  id: 'work.pull-requests',
  later: LATER_REQUESTS,
  store: 'work-found',
});
