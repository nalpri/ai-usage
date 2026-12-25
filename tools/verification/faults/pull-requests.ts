import {
  collectionPullRequests,
  collectionPullRequestsTooSlow,
  collectionPullRequestsWithoutGh,
} from '../scenarios/collection-pull-requests';
import { collectionPullRequestsRefused } from '../scenarios/collection-pull-requests-refused';
import type { Mutation } from './mutation';

const LOOK = 'packages/local-collectors/src/github-pull-requests.ts';
const SEARCH = 'packages/local-collectors/src/github-pull-request-discovery.ts';
const SOURCE = 'packages/usage-engine-runtime/src/pull-request-source.ts';
const DESKTOP = 'packages/usage-engine-runtime/src/desktop-work-fact-wake.ts';
const STORE = 'packages/usage-store/src/work-fact-store.ts';
const REPORT = 'packages/usage-store/src/served-report-store.ts';
const TASKS = 'packages/usage-store/src/work-thread-reads.ts';
const DETECTION = 'packages/usage-engine-runtime/src/source-adapters.ts';

/** Every action in which a login that somebody named is asked, those in which any is, and those with something in the store. */
const ASKED = ['first', 'later', 'enable'];
const ASKED_ALL = [...ASKED, 'without logins'];
const STORED = ['first', 'later', 'disable', 'disabled', 'enable', 'switched off', 'without logins', 'many logins'];
/** Every action in which GitHub refuses something. */
const REFUSED = ['signed out', 'rejected', 'offline', 'at once again', 'still offline', 'set back'];

export const PULL_REQUEST_MUTATIONS: readonly Mutation[] = [
  {
    fault: {
      file: LOOK,
      from: '  for (const item of items) {\n    const status = checkItemStatus',
      kind: 'source',
      to: '  for (const item of items.slice(0, 50)) {\n    const status = checkItemStatus',
    },
    id: 'only-fifty-checks-are-read',
    invariants: ['what-github-says'],
    parity: { 'parity.stored': STORED },
    scenario: collectionPullRequests,
  },
  {
    fault: {
      file: LOOK,
      from: 'const REPOSITORY_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?\\/[A-Za-z0-9._-]+$/;',
      kind: 'source',
      to: 'const REPOSITORY_PATTERN = /^[A-Za-z0-9-]+\\/[A-Za-z0-9-]+$/;',
    },
    id: 'repository-with-a-point-in-its-name-is-none',
    invariants: [
      'how-gh-is-asked',
      'in-which-order',
      'what-a-run-says',
      'what-cannot-be-told',
      'which-are-asked-about',
      'who-asked',
    ],
    parity: {
      'parity.calls': ASKED_ALL,
      'parity.result': ['first', 'later', 'enable', 'without logins', 'many logins'],
      'parity.stored': STORED,
    },
    scenario: collectionPullRequests,
  },
  {
    fault: {
      file: LOOK,
      from: "...(ghUser === null ? [] : ['--user', ghUser]),",
      kind: 'source',
      to: '',
    },
    id: 'every-login-gets-the-token-of-the-one-in-use',
    invariants: ['how-gh-is-asked', 'which-are-asked-about'],
    parity: { 'parity.calls': ASKED },
    scenario: collectionPullRequests,
  },
  {
    fault: {
      file: LOOK,
      from: 'context.run({ ...context.base, args, command',
      kind: 'source',
      to: "context.run({ ...context.base, args: context.environment.GH_TOKEN === undefined ? args : [...args, '--token=' + context.environment.GH_TOKEN], command",
    },
    id: 'token-is-an-argument',
    invariants: ['how-gh-is-asked', 'nobody-is-told-a-secret'],
    parity: { 'parity.calls': ASKED_ALL },
    scenario: collectionPullRequests,
  },
  {
    fault: {
      file: SEARCH,
      from: "{ discoveryRole: 'review-requested', query: ['user-review-requested:@me'] },\n      { discoveryRole: 'team-review-requested', query: ['--review-requested=@me'] },",
      kind: 'source',
      to: "{ discoveryRole: 'team-review-requested', query: ['--review-requested=@me'] },\n      { discoveryRole: 'review-requested', query: ['user-review-requested:@me'] },",
    },
    id: 'request-to-a-person-is-one-to-the-team',
    invariants: ['who-asked'],
    parity: { 'parity.stored': STORED },
    scenario: collectionPullRequests,
  },
  {
    fault: {
      file: SOURCE,
      from: "const owner = link.repository.split('/')[0]?.toLowerCase() ?? '';",
      kind: 'source',
      to: "const owner = link.repository.split('/')[0] ?? '';",
    },
    id: 'owner-in-another-spelling-has-no-login',
    invariants: ['which-are-asked-about'],
    parity: { 'parity.calls': ['later', 'enable'], 'parity.stored': STORED.slice(1) },
    scenario: collectionPullRequests,
  },
  {
    fault: {
      file: DESKTOP,
      from: '14 * 86_400_000',
      kind: 'source',
      to: '14 * 86_400_000 + 1',
    },
    id: 'session-of-more-than-two-weeks-ago-counts',
    invariants: ['in-which-order', 'what-a-run-says', 'what-cannot-be-told', 'which-are-asked-about', 'who-asked'],
    parity: { 'parity.calls': ['first'], 'parity.result': ['first'], 'parity.stored': STORED },
    scenario: collectionPullRequests,
  },
  {
    fault: {
      file: REPORT,
      from: 'const value of records.iterate(...(input.machineId === undefined ? [since] : [since, input.machineId]))',
      kind: 'source',
      to: 'const value of records.all(...(input.machineId === undefined ? [since] : [since, input.machineId])).toReversed()',
    },
    id: 'oldest-session-comes-first',
    invariants: ['in-which-order'],
    parity: { 'parity.stored': ['first'] },
    scenario: collectionPullRequests,
  },
  {
    fault: {
      file: TASKS,
      from: "observation.state = 'MERGED'",
      kind: 'source',
      to: "observation.state IN ('MERGED', 'CLOSED')",
    },
    id: 'closed-one-is-let-go',
    invariants: ['what-a-run-says', 'what-became-of-them', 'which-are-asked-about'],
    parity: {
      'parity.calls': ['enable', 'without logins'],
      'parity.result': ['enable', 'without logins', 'many logins'],
      'parity.stored': ['enable', 'switched off', 'without logins', 'many logins'],
    },
    scenario: collectionPullRequests,
  },
  {
    fault: {
      file: SOURCE,
      from: '      mergeDiscoveredPullRequests(unique, discovery.links, account);',
      kind: 'source',
      to: '      if (account !== null) mergeDiscoveredPullRequests(unique, discovery.links, account);',
    },
    id: 'login-in-use-finds-nothing',
    invariants: ['what-a-run-says', 'which-are-asked-about'],
    parity: {
      'parity.calls': ['without logins'],
      'parity.result': ['without logins', 'many logins'],
      'parity.stored': ['without logins', 'many logins'],
    },
    scenario: collectionPullRequests,
  },
  {
    fault: {
      file: STORE,
      from: '              observation.host,\n              observation.repository,\n              observation.number,\n              observation.observedAt,',
      kind: 'source',
      to: '              observation.host,\n              observation.repository.toLowerCase(),\n              observation.number,\n              observation.observedAt,',
    },
    id: 'store-has-one-spelling-for-all',
    invariants: ['as-they-are-spelled', 'who-asked'],
    parity: { 'parity.stored': STORED },
    scenario: collectionPullRequests,
  },
  {
    fault: {
      file: STORE,
      from: '          for (const key of touched.values()) {\n            result.pruned += retainPullRequest(db, key);',
      kind: 'source',
      to: '          db.query("UPDATE usage_store_metadata SET value = value + 1 WHERE key = \'generation\'").run();\n          for (const key of touched.values()) {\n            result.pruned += retainPullRequest(db, key);',
    },
    id: 'every-look-at-a-pull-request-is-news-to-the-store',
    invariants: ['no-look-makes-another-report'],
    parity: {
      'parity.result': ['nothing', 'first', 'later', 'enable', 'without logins', 'many logins'],
      'parity.stored': ['nothing', 'histories', 'registry', ...STORED],
    },
    scenario: collectionPullRequests,
  },
  {
    fault: {
      file: LOOK,
      from: "{ haltsRun: true, message: 'GitHub rejected the credentials",
      kind: 'source',
      to: "{ haltsRun: false, message: 'GitHub rejected the credentials",
    },
    id: 'rejected-login-goes-on-asking',
    invariants: ['what-ends-the-questions', 'which-are-asked-about'],
    parity: { 'parity.calls': ['rejected'], 'parity.stored': REFUSED.slice(1) },
    scenario: collectionPullRequestsRefused,
  },
  {
    fault: {
      file: SOURCE,
      from: '      observations.push(...batch.observations);\n',
      kind: 'source',
      to: "      observations.push(...batch.observations);\n      if (batch.observations.some(({ outcomeMessage }) => outcomeMessage?.startsWith('not attempted'))) break;\n",
    },
    id: 'rejected-login-silences-the-others',
    invariants: ['how-many-looks-are-kept', 'what-a-run-says', 'what-ends-the-questions', 'which-are-asked-about'],
    parity: {
      'parity.calls': ['signed out', 'rejected', 'offline', 'still offline', 'set back'],
      'parity.result': ['signed out', 'rejected', 'offline', 'still offline', 'set back'],
      'parity.stored': REFUSED,
    },
    scenario: collectionPullRequestsRefused,
  },
  {
    fault: {
      file: LOOK,
      from: '    return failure(classifyRestError(rest));',
      kind: 'source',
      to: "    const classified = classifyRestError(rest);\n    return failure({ ...classified, message: classified.message + ' ' + context.environment.GH_TOKEN });",
    },
    id: 'token-is-told-with-a-refusal',
    invariants: ['nobody-is-told-a-secret', 'what-ends-the-questions'],
    parity: { 'parity.stored': ['histories', 'registry', 'later', ...REFUSED] },
    scenario: collectionPullRequestsRefused,
  },
  {
    fault: {
      file: SOURCE,
      from: '      ...threadPullRequests,\n      ...desktop.links,\n      ...served.links,',
      kind: 'source',
      to: '      ...desktop.links,\n      ...served.links,\n      ...threadPullRequests,',
    },
    id: 'followed-ones-come-last',
    invariants: ['how-many-looks-are-kept', 'what-a-run-says', 'what-ends-the-questions', 'which-are-asked-about'],
    parity: { 'parity.calls': REFUSED, 'parity.stored': REFUSED },
    scenario: collectionPullRequestsRefused,
  },
  {
    fault: {
      file: SOURCE,
      from: '          discoveryFailures +\n',
      kind: 'source',
      to: '',
    },
    id: 'search-that-fails-is-not-counted',
    invariants: ['what-a-run-says'],
    parity: { 'parity.stored': ['signed out', 'rejected', 'set back'] },
    scenario: collectionPullRequestsRefused,
  },
  {
    fault: {
      file: STORE,
      from: 'INSERT OR IGNORE INTO pull_request_observations',
      kind: 'source',
      to: 'INSERT OR REPLACE INTO pull_request_observations',
    },
    id: 'second-look-at-one-moment-replaces-the-first',
    invariants: ['how-many-looks-are-kept'],
    parity: { 'parity.stored': ['at once again', 'still offline', 'set back'] },
    scenario: collectionPullRequestsRefused,
  },
  {
    fault: {
      file: STORE,
      from: "AND number = ? AND outcome = 'observed'",
      kind: 'source',
      to: "AND number = ? AND outcome = 'nothing'",
    },
    id: 'last-look-that-told-something-is-lost',
    invariants: ['how-many-looks-are-kept'],
    parity: { 'parity.stored': ['still offline', 'set back'] },
    scenario: collectionPullRequestsRefused,
  },
  {
    fault: {
      file: LOOK,
      from: "return { haltsRun: true, message: 'gh timed out during",
      kind: 'source',
      to: "return { haltsRun: false, message: 'gh timed out during",
    },
    id: 'silent-reason-does-not-end-the-questions',
    invariants: ['it-is-not-waited-for'],
    parity: { 'parity.calls': ['asked as others'], 'parity.stored': ['asked as others'] },
    scenario: collectionPullRequestsTooSlow,
  },
  {
    fault: {
      file: LOOK,
      from: 'mergeStateStatus: Schema.optional(Schema.NullOr(Schema.String)),',
      kind: 'source',
      to: "mergeStateStatus: Schema.optional(Schema.NullOr(Schema.Literals(['BEHIND', 'BLOCKED', 'CLEAN', 'DIRTY', 'DRAFT', 'HAS_HOOKS', 'UNKNOWN', 'UNSTABLE']))),",
    },
    id: 'word-that-nobody-knows-is-refused',
    invariants: [
      'as-they-are-spelled',
      'how-gh-is-asked',
      'what-a-run-says',
      'what-became-of-them',
      'what-cannot-be-told',
      'what-github-says',
      'which-are-asked-about',
    ],
    parity: {
      'parity.calls': ASKED_ALL,
      'parity.result': ['later', 'enable', 'without logins', 'many logins'],
      'parity.stored': STORED,
    },
    scenario: collectionPullRequests,
  },
  {
    fault: {
      file: LOOK,
      from: 'complete: reviews.complete && timeline.complete',
      kind: 'source',
      to: 'complete: timeline.complete',
    },
    id: 'more-reviews-than-are-read-make-a-whole-history',
    invariants: ['what-became-of-them'],
    parity: { 'parity.stored': STORED },
    scenario: collectionPullRequests,
  },
  {
    fault: {
      file: SOURCE,
      from: '    repository: link.repository.trim().toLowerCase(),\n  });',
      kind: 'source',
      to: "    repository: link.repository.trim().toLowerCase().split('/')[1] ?? '',\n  });",
    },
    id: 'same-number-and-name-of-another-owner-is-the-same-one',
    invariants: [
      'in-which-order',
      'what-a-run-says',
      'what-became-of-them',
      'what-github-says',
      'which-are-asked-about',
      'who-asked',
    ],
    parity: { 'parity.calls': ['first', 'later'], 'parity.result': ['first', 'later'], 'parity.stored': STORED },
    scenario: collectionPullRequests,
  },
  {
    fault: {
      file: DETECTION,
      from: "if (!(options.ghAvailable?.() ?? Bun.which('gh') !== null)) {",
      kind: 'source',
      to: 'if (options.ghAvailable?.() === false) {',
    },
    id: 'gh-is-not-looked-for',
    invariants: ['endings', 'nothing-is-looked-at'],
    parity: { 'parity.result': ['asked'], 'parity.stored': ['asked'] },
    scenario: collectionPullRequestsWithoutGh,
  },
];
