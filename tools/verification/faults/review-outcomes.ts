import { workReviewOutcomes } from '../scenarios/work-review-outcomes';
import { workReviewRules } from '../scenarios/work-review-rules';
import type { Mutation } from './mutation';
import { inSource } from './reviews';

const ADMISSION = 'packages/report-core/src/work-attempts.ts';
const CLIENT = 'packages/local-collectors/src/claude-review-cli.ts';
const ENGINE = 'packages/usage-engine-runtime/src/review-attempts.ts';
const LAUNCHER = 'packages/local-collectors/src/claude-review-launcher.ts';
const PROCESSES = 'packages/usage-engine-runtime/src/review-attempts-process.ts';
const RESERVATIONS = 'packages/usage-store/src/review-reservations.ts';
const ROUTING = 'packages/report-core/src/work-routing.ts';
const SCOPE = 'packages/local-collectors/src/claude-review-scope.ts';

/** What a port could do wrong with changes and reviewers that are not as plain as they may be, and with who may review. */
export const REVIEW_OUTCOME_MUTATIONS: readonly Mutation[] = [
  {
    fault: inSource(LAUNCHER, '    if (state.isError) {', '    if (state.isError && state.text === null) {'),
    id: 'error-that-the-reviewer-names-is-not-told',
    invariants: ['how-they-ended'],
    parity: { 'parity.result': ['reviewed'], 'parity.stored': ['asked again', 'older program', 'reviewed'] },
    scenario: workReviewOutcomes,
  },
  {
    fault: inSource(LAUNCHER, '    if (exitCode !== 0) {', '    if (exitCode === null) {'),
    id: 'code-after-an-answer-does-not-count',
    invariants: ['how-they-ended'],
    parity: { 'parity.result': ['reviewed'], 'parity.stored': ['asked again', 'older program', 'reviewed'] },
    scenario: workReviewOutcomes,
  },
  {
    fault: inSource(LAUNCHER, '    if (!state.resultSeen) {', '    if (!state.resultSeen && exitCode !== 0) {'),
    id: 'reviewer-without-an-answer-has-finished',
    invariants: ['how-they-ended'],
    parity: {
      'parity.result': ['older program', 'reviewed'],
      'parity.stored': ['asked again', 'older program', 'reviewed'],
    },
    scenario: workReviewOutcomes,
  },
  {
    fault: inSource(ADMISSION, '  if (cleaned.trim().length === 0) {', '  if (cleaned.length === 0) {'),
    id: 'answer-of-blanks-is-an-answer',
    invariants: ['what-they-said'],
    parity: { 'parity.result': ['reviewed'], 'parity.stored': ['asked again', 'older program', 'reviewed'] },
    scenario: workReviewOutcomes,
  },
  {
    fault: inSource(
      ADMISSION,
      'REVIEW_ATTEMPT_BOUNDS.maxExcerpt - 12)}\\n[truncated]`',
      'REVIEW_ATTEMPT_BOUNDS.maxExcerpt - 1)}…`',
    ),
    id: 'long-answer-is-cut-without-a-word',
    invariants: ['what-is-kept-of-a-long-one'],
    parity: { 'parity.result': ['reviewed'], 'parity.stored': ['asked again', 'older program', 'reviewed'] },
    scenario: workReviewOutcomes,
  },
  {
    fault: inSource(SCOPE, '      includedLines + 1 <= limits.maxPatchPromptLines', '      includedLines + 1 > 0'),
    id: 'patch-of-any-number-of-lines',
    invariants: ['how-much-of-a-commit'],
    parity: {
      'parity.calls': ['reviewed'],
      'parity.result': ['reviewed'],
      'parity.stored': ['asked again', 'older program', 'reviewed'],
    },
    scenario: workReviewOutcomes,
  },
  {
    fault: inSource(SCOPE, '    const bytes = byteLength(line);', '    const bytes = line.length;'),
    id: 'patch-is-measured-in-letters',
    invariants: ['how-much-of-a-commit'],
    parity: {
      'parity.calls': ['reviewed'],
      'parity.result': ['reviewed'],
      'parity.stored': ['asked again', 'older program', 'reviewed'],
    },
    scenario: workReviewOutcomes,
  },
  {
    fault: inSource(
      SCOPE,
      "      status = line.startsWith('rename') ? 'renamed' : 'copied';",
      "      status = 'copied';",
    ),
    id: 'moved-file-is-a-copy',
    invariants: ['files-of-a-commit'],
    parity: {
      'parity.calls': ['reviewed'],
      'parity.result': ['reviewed'],
      'parity.stored': ['asked again', 'older program', 'reviewed'],
    },
    scenario: workReviewOutcomes,
  },
  {
    fault: inSource(
      SCOPE,
      'return quoted === null ? null : stripPrefix(quoted.value, prefix);',
      'return stripPrefix(value.slice(1, -1), prefix);',
    ),
    id: 'name-in-octal-numbers-stays-one',
    invariants: ['files-of-a-commit'],
    parity: {
      'parity.calls': ['reviewed'],
      'parity.result': ['reviewed'],
      'parity.stored': ['asked again', 'older program', 'reviewed'],
    },
    scenario: workReviewOutcomes,
  },
  {
    fault: inSource(SCOPE, "      coverage = section.binary ? 'binary' : 'complete';", "      coverage = 'complete';"),
    id: 'change-that-is-no-text-is-reviewed',
    invariants: ['files-of-a-commit', 'how-much-of-a-commit'],
    parity: {
      'parity.calls': ['reviewed'],
      'parity.result': ['reviewed'],
      'parity.stored': ['asked again', 'older program', 'reviewed'],
    },
    scenario: workReviewOutcomes,
  },
  {
    fault: inSource(
      SCOPE,
      "    base = parents.length === 0 ? 'empty-tree' : 'first-parent';",
      "    base = 'first-parent';",
    ),
    id: 'first-commit-has-a-parent',
    invariants: ['how-much-of-a-commit', 'how-they-ended', 'what-they-said'],
    parity: {
      'parity.calls': ['reviewed'],
      'parity.result': ['reviewed'],
      'parity.stored': ['asked again', 'older program', 'reviewed'],
    },
    scenario: workReviewOutcomes,
  },
  {
    fault: inSource(SCOPE, '    workingTreeDirty = status.stdout.length > 0;', '    workingTreeDirty = false;'),
    id: 'open-change-is-not-told',
    invariants: ['how-much-of-a-commit', 'what-a-reviewer-is-told'],
    parity: {
      'parity.calls': ['reviewed'],
      'parity.result': ['reviewed'],
      'parity.stored': ['asked again', 'older program', 'reviewed'],
    },
    scenario: workReviewOutcomes,
  },
  {
    fault: inSource(CLIENT, "  '--safe-mode',\n", ''),
    id: 'client-that-reads-its-configuration-reviews',
    invariants: ['older-program'],
    parity: {
      'parity.calls': ['older program'],
      'parity.result': ['older program'],
      'parity.stored': ['asked again', 'older program'],
    },
    scenario: workReviewOutcomes,
  },
  {
    fault: inSource(
      LAUNCHER,
      '    if (event === null) {\n      return;',
      '    if (event === null) {\n      console.error(line);\n      return;',
    ),
    id: 'reviewer-is-heard-in-the-log',
    invariants: ['nobody-is-told-the-rest'],
    parity: { 'parity.result': ['reviewed'] },
    scenario: workReviewOutcomes,
  },
  {
    fault: inSource(
      SCOPE,
      '  const firstParentBase = parents[0] ?? emptyTree;',
      '  const firstParentBase = parents.at(-1) ?? emptyTree;',
    ),
    id: 'merge-is-compared-with-what-it-brought',
    invariants: [
      'files-of-a-commit',
      'how-much-of-a-commit',
      'how-they-ended',
      'what-a-reviewer-is-told',
      'what-is-kept-of-a-long-one',
      'where-it-is-reviewed',
    ],
    parity: {
      'parity.calls': ['reviewed'],
      'parity.result': ['reviewed'],
      'parity.stored': ['asked again', 'older program', 'reviewed'],
    },
    scenario: workReviewOutcomes,
  },
  {
    fault: inSource(
      ADMISSION,
      'return normalized.startsWith(prefix);',
      'return normalized.startsWith(target.checkoutPath);',
    ),
    id: 'checkout-of-a-longer-name-is-that-one',
    invariants: ['where-it-is-reviewed'],
    parity: {
      'parity.calls': ['reviewed'],
      'parity.left-running': ['older program', 'reviewed'],
      'parity.result': ['older program', 'reviewed'],
      'parity.stored': ['asked again', 'older program', 'reviewed'],
    },
    scenario: workReviewOutcomes,
  },
  {
    fault: inSource(PROCESSES, 'args[index + 1] === launchMarker', 'args[index + 1] !== undefined'),
    id: 'any-reviewer-is-the-one-that-was-lost',
    invariants: ['asked-again'],
    parity: {
      'parity.calls': ['asked again'],
      'parity.result': ['asked again', 'older program'],
      'parity.stored': ['asked again', 'older program'],
    },
    scenario: workReviewOutcomes,
  },
  {
    fault: inSource(
      ENGINE,
      '      if (current.accountFingerprint !== pin) {',
      "      if (current.accountFingerprint === '') {",
    ),
    id: 'whoever-is-signed-in-by-now-reviews',
    invariants: ['nobody-reviews', 'refused'],
    parity: {
      'parity.calls': ['somebody else'],
      'parity.result': ['somebody else'],
      'parity.stored': [
        'handed over',
        'not looked at lately',
        'paid by request',
        'quota 54',
        'quota 56',
        'signed out',
        'somebody else',
      ],
    },
    scenario: workReviewRules,
  },
  {
    fault: inSource(
      ROUTING,
      '  if (window.blocked || (used !== null && used >= 100)) {\n    result.excluded',
      '  if (used === -1) {\n    result.excluded',
    ),
    id: 'used-up-is-only-below-the-reserve',
    invariants: ['refused', 'who-may-not'],
    parity: {
      'parity.calls': ['used up'],
      'parity.result': ['looked at', 'used up'],
      'parity.stored': [
        'handed over',
        'not looked at lately',
        'paid by request',
        'quota 21',
        'quota 24',
        'quota 54',
        'quota 56',
        'signed out',
        'somebody else',
        'to be read again',
        'used up',
      ],
    },
    scenario: workReviewRules,
  },
  {
    fault: inSource(
      RESERVATIONS,
      "  if (tableExists(db, 'delegation_jobs')) {",
      "  if (tableExists(db, 'delegation_jobs of nobody')) {",
    ),
    id: 'review-of-a-program-takes-no-place',
    invariants: ['beside-one-handed-over'],
    parity: { 'parity.calls': ['handed over'], 'parity.result': ['handed over'], 'parity.stored': ['handed over'] },
    scenario: workReviewRules,
  },
];
