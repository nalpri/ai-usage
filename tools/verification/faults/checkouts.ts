import { collectionCheckouts } from '../scenarios/collection-checkouts';
import type { Mutation } from './mutation';

const GIT = 'packages/local-collectors/src/checkout-status.ts';
const SOURCE = 'packages/usage-engine-runtime/src/work-fact-sources.ts';
const SESSIONS = 'packages/usage-engine-runtime/src/desktop-work-fact-wake.ts';
const STORE = 'packages/usage-store/src/work-fact-store.ts';

/** Every action in which Git is asked about the checkouts of Sessions, and every one from the first of them on. */
const LOOKS = ['first', 'later', 'enable', 'fourth', 'fifth', 'sixth', 'many', 'between', 'between again', 'set back'];
const STORED = [
  ...['first', 'later', 'disable', 'disabled', 'enable', 'fourth', 'fifth', 'sixth'],
  ...['histories again', 'registry again', 'many', 'between', 'set back'],
];
/** Those with more directories than are looked at. */
const TOO_MANY = ['between', 'between again', 'set back'];
const since = (action: string): readonly string[] => STORED.slice(STORED.indexOf(action));

export const CHECKOUT_MUTATIONS: readonly Mutation[] = [
  {
    fault: {
      file: GIT,
      from: '    const modifiedCount = parsed.modified + parsed.unmerged;',
      kind: 'source',
      to: '    const modifiedCount = parsed.modified;',
    },
    id: 'conflict-is-no-change',
    invariants: ['each-count-on-its-own', 'what-git-says'],
    parity: { 'parity.stored': STORED },
    scenario: collectionCheckouts,
  },
  {
    fault: {
      file: GIT,
      from: '    if (status.exitCode === NOT_A_REPOSITORY_EXIT_CODE) {',
      kind: 'source',
      to: '    if (status.exitCode !== 0) {',
    },
    id: 'any-failure-of-git-is-no-repository',
    invariants: ['what-a-run-says', 'what-cannot-be-told'],
    parity: { 'parity.stored': STORED },
    scenario: collectionCheckouts,
  },
  {
    fault: {
      file: GIT,
      from: "  GIT_NO_LAZY_FETCH: '1',\n",
      kind: 'source',
      to: '',
    },
    id: 'git-may-fetch-what-it-lacks',
    invariants: ['how-git-is-asked'],
    parity: { 'parity.calls': LOOKS },
    scenario: collectionCheckouts,
  },
  {
    fault: {
      file: SESSIONS,
      from: 'input.now.getTime() - DESKTOP_WORK_FACT_WINDOW_MS',
      kind: 'source',
      to: 'input.now.getTime() - DESKTOP_WORK_FACT_WINDOW_MS - 1',
    },
    id: 'older-session-names-its-checkout',
    invariants: ['how-git-is-asked', 'source-states', 'what-a-run-says', 'which-checkouts-git-is-asked-about'],
    parity: { 'parity.calls': ['first'], 'parity.result': ['first'], 'parity.stored': STORED },
    scenario: collectionCheckouts,
  },
  {
    fault: {
      file: SOURCE,
      from: '      worktrees.add(localPath);',
      kind: 'source',
      to: '      worktrees.size;',
    },
    id: 'second-checkout-is-left-out',
    invariants: [
      'each-count-on-its-own',
      'how-git-is-asked',
      'source-states',
      'too-many-directories',
      'what-a-run-says',
      'which-checkouts-git-is-asked-about',
    ],
    parity: { 'parity.calls': LOOKS, 'parity.result': LOOKS, 'parity.stored': STORED },
    scenario: collectionCheckouts,
  },
  {
    fault: {
      file: SOURCE,
      from: '        if (candidates.length > CHECKOUT_STATUS_DEFAULTS.maxPaths) {',
      kind: 'source',
      to: '        if (candidates.length > 100 * CHECKOUT_STATUS_DEFAULTS.maxPaths) {',
    },
    id: 'directories-that-are-gone-take-the-place-of-others',
    invariants: ['too-many-directories', 'what-a-run-says'],
    parity: { 'parity.calls': TOO_MANY, 'parity.stored': ['between', 'set back'] },
    scenario: collectionCheckouts,
  },
  {
    fault: {
      file: SOURCE,
      from: "...(truncation === null ? [] : [{ code: 'checkouts-truncated', message: truncation }]),",
      kind: 'source',
      to: '',
    },
    id: 'directories-that-were-left-out-are-no-warning',
    invariants: ['source-states'],
    parity: { 'parity.result': TOO_MANY },
    scenario: collectionCheckouts,
  },
  {
    fault: {
      file: SOURCE,
      from: '          observed,\n          ranAt',
      kind: 'source',
      to: '          observed: observed - batch.observations.filter(({ branch }) => (branch?.length ?? 0) > 256).length,\n          ranAt',
    },
    id: 'what-the-store-refuses-was-not-observed',
    invariants: ['what-a-run-says'],
    parity: { 'parity.stored': ['first'] },
    scenario: collectionCheckouts,
  },
  {
    fault: {
      file: STORE,
      from: "WHERE machine_id = ? AND checkout_path = ? AND outcome = 'observed'\n          ORDER BY observed_at DESC, id DESC\n          LIMIT 1",
      kind: 'source',
      to: "WHERE machine_id = ? AND checkout_path = ? AND outcome = 'observed'\n          ORDER BY observed_at DESC, id DESC\n          LIMIT 0",
    },
    id: 'last-look-that-told-something-is-forgotten',
    invariants: ['how-many-looks-are-kept'],
    parity: { 'parity.stored': since('sixth') },
    scenario: collectionCheckouts,
  },
  {
    fault: {
      file: STORE,
      from: '(column) => previous?.[column] !== null && record[column] !== null && previous?.[column] !== record[column],',
      kind: 'source',
      to: '(column) => previous?.[column] !== record[column],',
    },
    id: 'count-that-was-unknown-has-changed',
    invariants: ['when-counts-changed'],
    parity: { 'parity.stored': since('later') },
    scenario: collectionCheckouts,
  },
  {
    fault: {
      file: STORE,
      from: 'checkpoint && checkpoint > previous.observed_at && checkpoint <= record.observed_at',
      kind: 'source',
      to: 'checkpoint === undefined',
    },
    id: 'earlier-look-moves-the-date-of-a-change',
    invariants: ['when-counts-changed'],
    parity: { 'parity.stored': ['set back'] },
    scenario: collectionCheckouts,
  },
  {
    fault: {
      file: STORE,
      from: '          for (const key of touched.values()) {\n            updateCheckoutCountChanges(',
      kind: 'source',
      to: '          db.query("UPDATE usage_store_metadata SET value = value + 1 WHERE key = \'generation\'").run();\n          for (const key of touched.values()) {\n            updateCheckoutCountChanges(',
    },
    id: 'every-look-is-news-to-the-store',
    invariants: ['no-look-makes-another-report', 'two-looks-at-one-moment'],
    parity: {
      'parity.result': ['nothing', ...LOOKS],
      'parity.stored': ['nothing', 'histories', 'registry', ...STORED, 'between again'],
    },
    scenario: collectionCheckouts,
  },
];
