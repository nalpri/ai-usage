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

/** Every action in which `gh` is asked about pull requests that somebody follows, and those that store something. */
const ASKED = ['first', 'later', 'enable'];
const STORED = ['first', 'later', 'disable', 'disabled', 'enable', 'switched off'];
const FOLLOWING = STORED.slice(1);
/** The same of what GitHub refuses. */
const REFUSED = ['signed out', 'rejected', 'offline', 'at once again', 'still offline', 'set back'];
const REFUSALS_STORED = REFUSED.filter((action) => action !== 'at once again');

export const PULL_REQUEST_MUTATIONS: readonly Mutation[] = [
  {
    fault: {
      file: LOOK,
      from: "      return 'failure';\n    } else if (CHECK_PENDING",
      kind: 'source',
      to: "      if (pending) return 'pending'; return 'failure';\n    } else if (CHECK_PENDING",
    },
    id: 'pending-check-hides-one-that-failed',
    invariants: ['what-github-says'],
    parity: { 'parity.stored': STORED },
    scenario: collectionPullRequests,
  },
  {
    fault: {
      file: LOOK,
      from: 'title: view.title.slice(0, maxShortText)',
      kind: 'source',
      to: "title: [...view.title].slice(0, maxShortText).join('')",
    },
    id: 'title-is-cut-by-its-letters',
    invariants: ['in-which-order', 'what-became-of-them', 'what-github-says', 'who-asked'],
    parity: { 'parity.stored': STORED },
    scenario: collectionPullRequests,
  },
  {
    fault: {
      file: LOOK,
      from: "parsed.state === 'OPEN' ? detail.reviewThreads : { count: null, message: null }",
      kind: 'source',
      to: 'detail.reviewThreads',
    },
    id: 'threads-of-a-merged-one-are-counted',
    invariants: ['what-github-says'],
    parity: { 'parity.stored': STORED },
    scenario: collectionPullRequests,
  },
  {
    fault: {
      file: LOOK,
      from: ' || left.kind.localeCompare(right.kind)',
      kind: 'source',
      to: '',
    },
    id: 'history-is-in-the-order-of-its-times-alone',
    invariants: ['what-became-of-them'],
    parity: { 'parity.stored': STORED },
    scenario: collectionPullRequests,
  },
  {
    fault: {
      file: LOOK,
      from: "{ haltsRun: false, message: 'GitHub returned HTTP 403",
      kind: 'source',
      to: "{ haltsRun: true, message: 'GitHub returned HTTP 403",
    },
    id: 'one-refusal-ends-the-questions',
    invariants: [
      'what-a-run-says',
      'what-became-of-them',
      'what-cannot-be-told',
      'what-github-says',
      'which-are-asked-about',
    ],
    parity: { 'parity.calls': ASKED, 'parity.result': ['later', 'enable'], 'parity.stored': STORED },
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
      to: "context.run({ ...context.base, args: context.environment.GH_TOKEN === undefined ? args : [...args.slice(0, 1), '--token=' + context.environment.GH_TOKEN, ...args.slice(1)], command",
    },
    id: 'token-is-an-argument',
    invariants: [
      'as-they-are-spelled',
      'how-gh-is-asked',
      'nobody-is-told-a-secret',
      'what-a-run-says',
      'what-became-of-them',
      'what-cannot-be-told',
      'what-github-says',
      'which-are-asked-about',
      'who-asked',
    ],
    parity: { 'parity.calls': ASKED, 'parity.result': ['later', 'enable'], 'parity.stored': STORED },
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
      from: '          AND observation.history IS NOT NULL\n',
      kind: 'source',
      to: '',
    },
    id: 'merged-one-without-its-history-is-let-go',
    invariants: ['what-a-run-says', 'which-are-asked-about'],
    parity: { 'parity.calls': ['enable'], 'parity.result': ['enable'], 'parity.stored': ['enable', 'switched off'] },
    scenario: collectionPullRequests,
  },
  {
    fault: {
      file: SOURCE,
      from: 'if (config.github?.enabled === false) {',
      kind: 'source',
      to: 'if (config.github?.enabled === undefined && false) {',
    },
    id: 'configuration-does-not-switch-it-off',
    invariants: ['what-a-run-says', 'which-are-asked-about'],
    parity: { 'parity.calls': ['switched off'], 'parity.result': ['switched off'], 'parity.stored': ['switched off'] },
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
      'parity.result': ['nothing', 'first', 'later', 'enable'],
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
    parity: { 'parity.calls': ['rejected', 'at once again'], 'parity.stored': REFUSALS_STORED.slice(1) },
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
    parity: { 'parity.calls': REFUSED, 'parity.result': REFUSED, 'parity.stored': REFUSALS_STORED },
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
    parity: { 'parity.stored': ['later', 'histories', 'registry', ...REFUSALS_STORED] },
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
    parity: { 'parity.calls': REFUSED, 'parity.stored': REFUSALS_STORED },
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
    parity: { 'parity.stored': ['signed out', 'rejected'] },
    scenario: collectionPullRequestsRefused,
  },
  {
    fault: {
      file: STORE,
      from: 'AND number = ?\n          ORDER BY observed_at DESC, id DESC',
      kind: 'source',
      to: 'AND number = ?\n          ORDER BY id DESC',
    },
    id: 'last-written-looks-are-kept',
    invariants: ['how-many-looks-are-kept'],
    parity: { 'parity.stored': ['set back'] },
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
      from: "{ haltsRun: true, message: 'gh timed out', outcome",
      kind: 'source',
      to: "{ haltsRun: false, message: 'gh timed out', outcome",
    },
    id: 'silent-gh-is-asked-again',
    invariants: ['it-is-not-waited-for'],
    parity: { 'parity.calls': ['asked'], 'parity.stored': ['asked', 'asked as others'] },
    scenario: collectionPullRequestsTooSlow,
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
      from: 'statusCheckRollup: Schema.optional(Schema.NullOr(Schema.Array(Schema.Unknown)))',
      kind: 'source',
      to: 'statusCheckRollup: Schema.optional(Schema.Array(Schema.Unknown))',
    },
    id: 'commit-that-nobody-checks-is-refused',
    invariants: ['what-github-says'],
    parity: { 'parity.stored': STORED },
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
      file: LOOK,
      from: '        observation: {\n          accountLabel: context.accountLabel,',
      kind: 'source',
      to: "        observation: {\n          accountLabel: context.accountLabel ?? 'active',",
    },
    id: 'login-in-use-has-a-name',
    invariants: ['who-asked'],
    parity: { 'parity.stored': FOLLOWING },
    scenario: collectionPullRequests,
  },
  {
    fault: {
      file: SOURCE,
      from: '    host: link.host.trim().toLowerCase(),',
      kind: 'source',
      to: "    host: 'github.com',",
    },
    id: 'same-number-on-another-host-is-the-same-one',
    invariants: [
      'in-which-order',
      'what-a-run-says',
      'what-became-of-them',
      'what-github-says',
      'which-are-asked-about',
      'who-asked',
    ],
    parity: { 'parity.calls': ASKED, 'parity.result': ASKED, 'parity.stored': STORED },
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
