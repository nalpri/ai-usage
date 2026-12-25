import { collectionJiraIssues } from '../scenarios/collection-jira-issues';
import { collectionJiraIssuesKilled } from '../scenarios/collection-jira-issues-killed';
import {
  collectionJiraIssuesRefused,
  collectionJiraIssuesTooSlow,
  collectionJiraIssuesWithoutAcli,
} from '../scenarios/collection-jira-issues-refused';
import { workJiraIssues, workJiraIssuesMany } from '../scenarios/work-jira-issues';
import type { Mutation } from './mutation';

const VIEW = 'packages/local-collectors/src/jira-issues.ts';
const SEARCH = 'packages/local-collectors/src/jira-issue-discovery.ts';
const SYNC = 'packages/usage-engine-runtime/src/jira-sync.ts';
const SOURCE = 'packages/usage-engine-runtime/src/jira-issue-source.ts';
const DETECTION = 'packages/usage-engine-runtime/src/source-adapters.ts';
const STORE = 'packages/usage-store/src/work-fact-store.ts';
const INTAKE = 'packages/usage-store/src/work-thread-jira-intake.ts';
const TASKS = 'packages/usage-store/src/work-thread-reads.ts';
const WAITS = 'packages/usage-store/src/work-thread-waits.ts';

export const JIRA_MUTATIONS: readonly Mutation[] = [
  {
    fault: {
      file: VIEW,
      from: '  if (at >= 0) {\n    label = label.slice(0, at).trim();\n  }\n',
      kind: 'source',
      to: '',
    },
    id: 'address-is-a-name',
    invariants: ['in-which-order', 'what-a-run-says', 'what-is-left-to-do', 'what-jira-says', 'which-are-asked-about'],
    parity: {
      'parity.stored': ['first', 'rest', 'later', 'again', 'switched off'],
      'parity.result': ['rest', 'later', 'again'],
      'parity.calls': ['later', 'again'],
    },
    scenario: collectionJiraIssues,
  },
  {
    fault: {
      file: VIEW,
      from: 'if (context.browserSite === undefined) {',
      kind: 'source',
      to: 'if (context.browserSite !== null) {',
    },
    id: 'site-is-asked-for-each-ticket',
    invariants: ['which-are-asked-about'],
    parity: { 'parity.calls': ['first'] },
    scenario: collectionJiraIssues,
  },
  {
    fault: {
      file: VIEW,
      from: "haltsRun: false, message: 'acli returned an unexpected issue shape'",
      kind: 'source',
      to: "haltsRun: true, message: 'acli returned an unexpected issue shape'",
    },
    id: 'refused-ticket-ends-the-questions',
    invariants: [
      'in-which-order',
      'what-a-run-says',
      'what-cannot-be-told',
      'what-is-left-to-do',
      'what-jira-says',
      'which-are-asked-about',
    ],
    parity: {
      'parity.calls': ['first', 'rest', 'later', 'again'],
      'parity.result': ['first', 'rest', 'later', 'again'],
      'parity.stored': ['first', 'rest', 'later', 'again', 'switched off'],
    },
    scenario: collectionJiraIssues,
  },
  {
    fault: {
      file: SOURCE,
      from: 'handedOff.has(observation.status.trim().toLowerCase())',
      kind: 'source',
      to: 'handedOff.has(observation.status)',
    },
    id: 'handed-off-status-as-it-is-spelled',
    invariants: ['what-jira-says'],
    parity: { 'parity.stored': ['later', 'again', 'switched off'] },
    scenario: collectionJiraIssues,
  },
  {
    fault: {
      file: SOURCE,
      from: '...desktop.jiraKeys, ...discovery.keys',
      kind: 'source',
      to: '...discovery.keys, ...desktop.jiraKeys',
    },
    id: 'ours-come-before-those-of-desktop',
    invariants: [
      'how-acli-is-asked',
      'in-which-order',
      'looks-of-one-moment',
      'what-a-run-says',
      'what-cannot-be-told',
      'what-is-left-to-do',
      'which-are-asked-about',
    ],
    parity: {
      'parity.calls': ['first', 'rest', 'later'],
      'parity.result': ['first', 'rest'],
      'parity.stored': ['first', 'rest', 'later', 'again', 'switched off'],
    },
    scenario: collectionJiraIssues,
  },
  {
    fault: {
      file: SOURCE,
      from: " || observation.outcome === 'not-found')\n      .map",
      kind: 'source',
      to: ')\n      .map',
    },
    id: 'ticket-that-is-not-there-is-asked-for-again',
    invariants: [
      'in-which-order',
      'what-a-run-says',
      'what-cannot-be-told',
      'what-is-left-to-do',
      'which-are-asked-about',
    ],
    parity: {
      'parity.result': ['first', 'rest', 'later', 'again'],
      'parity.stored': ['first', 'rest', 'later', 'again', 'switched off'],
      'parity.calls': ['rest', 'later', 'again'],
    },
    scenario: collectionJiraIssues,
  },
  {
    fault: {
      file: SYNC,
      from: 'state: { ...input.state, pendingKeys: input.pendingKeys }',
      kind: 'source',
      to: 'state: { ...input.state, pendingKeys: [] }',
    },
    id: 'what-is-left-is-forgotten',
    invariants: [
      'in-which-order',
      'looks-of-one-moment',
      'what-a-run-says',
      'what-cannot-be-told',
      'what-is-left-to-do',
      'which-are-asked-about',
    ],
    parity: {
      'parity.stored': ['first', 'rest', 'later', 'again', 'switched off'],
      'parity.calls': ['rest', 'later', 'again'],
      'parity.result': ['rest', 'again'],
    },
    scenario: collectionJiraIssues,
  },
  {
    fault: {
      file: STORE,
      from: 'INSERT OR IGNORE INTO jira_issue_observations',
      kind: 'source',
      to: 'INSERT OR REPLACE INTO jira_issue_observations',
    },
    id: 'second-look-at-a-ticket-replaces-the-first',
    invariants: ['looks-of-one-moment'],
    parity: { 'parity.stored': ['again', 'switched off'] },
    scenario: collectionJiraIssues,
  },
  {
    fault: {
      file: WAITS,
      from: '      if (evidence.reason === null) {',
      kind: 'source',
      to: '      if (evidence.reason === null || fact === undefined) {',
    },
    id: 'only-this-run-ends-a-wait',
    invariants: ['what-is-told-of-the-tasks', 'which-waits-end'],
    parity: { 'parity.stored': ['later'] },
    scenario: workJiraIssues,
  },
  {
    fault: {
      file: VIEW,
      from: '      haltsRun: true,\n      message: `Jira rejected',
      kind: 'source',
      to: '      haltsRun: false,\n      message: `Jira rejected',
    },
    id: 'refused-login-goes-on-asking',
    invariants: ['what-ends-the-questions', 'which-are-asked-about'],
    parity: {
      'parity.calls': ['signed out'],
      'parity.stored': [
        'signed out',
        'offline',
        'soon again',
        'nearly six hours',
        'six hours',
        'full',
        'set back',
        'registry again',
        'many',
        'many in part',
      ],
    },
    scenario: collectionJiraIssuesRefused,
  },
  {
    fault: {
      file: SEARCH,
      from: 'result.keys.some((key) => !options.keys.includes(key)) ? invalid : result',
      kind: 'source',
      to: 'result',
    },
    id: 'change-that-nobody-asked-about-counts',
    invariants: ['in-which-order', 'since-when-changes-are-asked-for', 'what-a-run-says', 'which-are-asked-about'],
    parity: {
      'parity.calls': ['foreign', 'changes refused', 'in part', 'signed out'],
      'parity.result': ['foreign'],
      'parity.stored': [
        'foreign',
        'changes refused',
        'in part',
        'signed out',
        'offline',
        'soon again',
        'nearly six hours',
        'six hours',
        'full',
        'set back',
        'registry again',
        'many',
        'many in part',
      ],
    },
    scenario: collectionJiraIssuesRefused,
  },
  {
    fault: {
      file: SYNC,
      from: 'yield* writeJiraSyncState({ dbPath: input.dbPath, machineId: input.machineId, state });',
      kind: 'source',
      to: 'yield* writeJiraSyncState({ ...input, state: { ...state, pendingKeys: [] } });',
    },
    id: 'change-is-noted-as-seen-before-anybody-looks',
    invariants: ['a-change-is-not-forgotten'],
    parity: { 'parity.stored': ['killed', 'again', 'set back'], 'parity.calls': ['again'], 'parity.result': ['again'] },
    scenario: collectionJiraIssuesKilled,
  },
  {
    fault: { file: SOURCE, from: 'complete: !discovery.truncated', kind: 'source', to: 'complete: true' },
    id: 'part-of-ours-lets-the-others-go',
    invariants: ['which-are-ours'],
    parity: { 'parity.stored': ['foreign', 'six hours', 'full'] },
    scenario: collectionJiraIssuesRefused,
  },
  {
    fault: {
      file: SYNC,
      from: 'changeSearchIncomplete ? (previous?.checkedThrough ?? now) : now',
      kind: 'source',
      to: 'now',
    },
    id: 'refused-question-moves-the-time-on',
    invariants: [
      'how-many-looks-are-kept',
      'in-which-order',
      'since-when-changes-are-asked-for',
      'what-a-run-says',
      'which-are-asked-about',
    ],
    parity: {
      'parity.stored': [
        'foreign',
        'changes refused',
        'in part',
        'offline',
        'soon again',
        'nearly six hours',
        'six hours',
        'full',
        'set back',
        'registry again',
        'many',
        'many in part',
      ],
      'parity.calls': [
        'changes refused',
        'in part',
        'signed out',
        'soon again',
        'nearly six hours',
        'six hours',
        'full',
      ],
      'parity.result': ['nearly six hours', 'six hours', 'full'],
    },
    scenario: collectionJiraIssuesRefused,
  },
  {
    fault: { file: SYNC, from: '>= FULL_CHECK_INTERVAL_MS', kind: 'source', to: '> FULL_CHECK_INTERVAL_MS' },
    id: 'full-check-comes-late',
    invariants: ['in-which-order', 'since-when-changes-are-asked-for', 'what-a-run-says', 'which-are-asked-about'],
    parity: {
      'parity.calls': ['six hours', 'full'],
      'parity.result': ['six hours', 'full'],
      'parity.stored': ['six hours', 'full', 'set back', 'registry again', 'many', 'many in part'],
    },
    scenario: collectionJiraIssuesRefused,
  },
  {
    fault: {
      file: VIEW,
      from: 'Math.max(1, Math.min(3, Math.floor(options.concurrency ?? 1)))',
      kind: 'source',
      to: '2',
    },
    id: 'two-at-a-time',
    invariants: ['it-is-not-waited-for'],
    parity: {
      'parity.calls': ['asked', 'refused meanwhile'],
      'parity.stored': ['asked', 'asked again', 'registry again', 'refused meanwhile'],
      'parity.result': ['refused meanwhile'],
    },
    scenario: collectionJiraIssuesTooSlow,
  },
  {
    fault: {
      file: DETECTION,
      from: "if (!(options.acliAvailable?.() ?? Bun.which('acli') !== null)) {",
      kind: 'source',
      to: 'if (options.acliAvailable?.() === false) {',
    },
    id: 'acli-is-not-looked-for',
    invariants: ['endings', 'nothing-is-looked-at'],
    parity: { 'parity.result': ['asked'], 'parity.stored': ['asked'] },
    scenario: collectionJiraIssuesWithoutAcli,
  },
  {
    fault: {
      file: SOURCE,
      from: "item.latest.outcome === 'observed' ? item.latest : item.latestObserved",
      kind: 'source',
      to: 'item.latest',
    },
    id: 'branch-of-a-request-that-cannot-be-read-is-lost',
    invariants: ['in-which-order', 'what-a-run-says', 'which-are-asked-about'],
    parity: { 'parity.result': ['first', 'later'], 'parity.stored': ['first', 'later'], 'parity.calls': ['later'] },
    scenario: workJiraIssues,
  },
  {
    fault: {
      file: TASKS,
      from: 'JOIN work_threads threads ON threads.thread_id = COALESCE(combination.kept_thread_id, links.thread_id)\n        WHERE threads.machine_id = ? AND threads.follow_state',
      kind: 'source',
      to: 'JOIN work_threads threads ON threads.thread_id = links.thread_id\n        WHERE threads.machine_id = ? AND threads.follow_state',
    },
    id: 'kept-task-does-not-count-for-the-other',
    invariants: [
      'in-which-order',
      'what-a-run-says',
      'what-is-told-of-the-tasks',
      'which-are-asked-about',
      'which-waits-end',
    ],
    parity: {
      'parity.calls': ['first', 'later'],
      'parity.result': ['first', 'later'],
      'parity.stored': ['first', 'later'],
    },
    scenario: workJiraIssues,
  },
  {
    fault: {
      file: WAITS,
      from: '(fact.updatedAt > wait.since && fact.updatedAt <= now)',
      kind: 'source',
      to: '(fact.updatedAt > wait.since)',
    },
    id: 'change-that-is-still-to-come-ends-a-wait',
    invariants: ['what-a-run-says', 'what-is-told-of-the-tasks', 'which-waits-end'],
    parity: { 'parity.result': ['first'], 'parity.stored': ['first', 'later'] },
    scenario: workJiraIssues,
  },
  {
    fault: {
      file: WAITS,
      from: '          fact.updatedAt !== null &&\n          item.observedAt <= fact.updatedAt,',
      kind: 'source',
      to: '          fact.updatedAt !== null,',
    },
    id: 'status-after-the-change-was-before-it',
    invariants: ['what-a-run-says', 'what-is-told-of-the-tasks', 'which-waits-end'],
    parity: { 'parity.result': ['first'], 'parity.stored': ['first', 'later'] },
    scenario: workJiraIssues,
  },
  {
    fault: {
      file: INTAKE,
      from: 'SET assigned = 1, assigned_at = excluded.assigned_at',
      kind: 'source',
      to: 'SET assigned = 1, dismissed_at = NULL, assigned_at = excluded.assigned_at',
    },
    id: 'dismissed-ticket-comes-back',
    invariants: ['which-are-ours'],
    parity: { 'parity.stored': ['first', 'later'] },
    scenario: workJiraIssues,
  },
  {
    fault: { file: SYNC, from: "stored.kind === 'unreadable'", kind: 'source', to: "stored.kind === 'never'" },
    id: 'damaged-checkpoint-is-not-told',
    invariants: ['two-hundred-are-followed'],
    parity: { 'parity.result': ['asked'], 'parity.stored': ['asked'] },
    scenario: workJiraIssuesMany,
  },
  {
    fault: {
      file: STORE,
      from: "WHERE machine_id = ? AND issue_key = ? AND outcome = 'observed'\n          ORDER BY observed_at DESC, id DESC\n          LIMIT 1\n        )\n    `).run(key.machineId, key.key, key.machineId, key.key, key.machineId, key.key);",
      kind: 'source',
      to: "WHERE machine_id = ? AND issue_key = ? AND outcome = 'nothing'\n          ORDER BY observed_at DESC, id DESC\n          LIMIT 1\n        )\n    `).run(key.machineId, key.key, key.machineId, key.key, key.machineId, key.key);",
    },
    id: 'last-look-at-a-ticket-that-told-something-is-lost',
    invariants: ['how-many-looks-are-kept'],
    parity: {
      'parity.stored': [
        'signed out',
        'offline',
        'soon again',
        'nearly six hours',
        'six hours',
        'full',
        'set back',
        'registry again',
        'many',
        'many in part',
      ],
    },
    scenario: collectionJiraIssuesRefused,
  },
];
