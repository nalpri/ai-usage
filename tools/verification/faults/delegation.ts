import { delegationInterruptions } from '../scenarios/delegation-interruptions';
import { delegationJobs } from '../scenarios/delegation-jobs';
import { delegationRules } from '../scenarios/delegation-rules';
import { mcpDelegatedReview } from '../scenarios/mcp-delegated-review';
import type { Mutation } from './mutation';

const ENGINE = 'packages/usage-engine-runtime/src/delegation.ts';
const JOB = 'packages/report-core/src/delegation-job.ts';
const POLICY = 'packages/report-core/src/delegation-policy.ts';
const QUALIFICATION = 'packages/report-core/src/delegation-qualification.ts';
const REVIEWER = 'packages/local-collectors/src/codex-review-worker.ts';
const STORE = 'packages/usage-store/src/delegation-store.ts';
const WORKER = 'packages/local-collectors/src/review-worker.ts';

/** What a port of the delegation could do wrong and still have its reviews done. */
export const DELEGATION_MUTATIONS: readonly Mutation[] = [
  {
    fault: {
      file: JOB,
      from: `          latestVerification === undefined
            ? 'not-verified'`,
      kind: 'source',
      to: `          latestVerification === undefined
            ? (listed.automatedChecks[0]?.verdict ?? 'not-verified')`,
    },
    id: 'well-formed-answer-passes-for-a-verified-one',
    invariants: ['three-separate-facts'],
    parity: { 'parity.result': ['reviewed'] },
    scenario: delegationJobs,
  },
  {
    fault: { file: REVIEWER, from: "  '-s',\n  'read-only',", kind: 'source', to: "  '-s',\n  'workspace-write'," },
    id: 'reviewer-may-write',
    invariants: ['one-read-only-review'],
    parity: { 'parity.calls': ['reviewed'] },
    scenario: delegationJobs,
  },
  {
    fault: {
      file: WORKER,
      from: "{ ...explicit, [DELEGATION_DEPTH_ENVIRONMENT_KEY]: '1' }",
      kind: 'source',
      to: '{ ...explicit }',
    },
    id: 'reviewer-is-not-told-it-is-one',
    invariants: ['one-read-only-review'],
    parity: { 'parity.calls': ['reviewed'] },
    scenario: delegationJobs,
  },
  {
    fault: {
      file: ENGINE,
      from: 'if (existing.requestDigest === requestDigest && sameSelection) {',
      kind: 'source',
      to: 'if (sameSelection) {',
    },
    id: 'key-answers-for-another-request',
    invariants: ['one-key-one-job'],
    parity: { 'parity.result': ['reviewed'] },
    scenario: delegationJobs,
  },
  {
    fault: {
      file: ENGINE,
      from: "if (scans.get(jobId)?.kind === 'absent') {",
      kind: 'source',
      to: 'if (scans.get(jobId) === null) {',
    },
    id: 'lost-review-keeps-its-place',
    invariants: ['lost-with-its-engine', 'ended-with-its-engine'],
    parity: {
      'parity.calls': ['recovered'],
      'parity.result': ['recovered', 'afterwards'],
      'parity.stored': ['recovered'],
    },
    scenario: delegationInterruptions,
  },
  {
    fault: { file: STORE, from: "SET state = 'lost'", kind: 'source', to: "SET state = 'failed'" },
    id: 'nobody-saw-it-end-and-it-failed',
    invariants: ['lost-with-its-engine', 'ended-with-its-engine'],
    parity: { 'parity.result': ['recovered', 'afterwards'], 'parity.stored': ['recovered'] },
    scenario: delegationInterruptions,
  },
  {
    fault: {
      file: STORE,
      from: "evaluation.author === 'automated-check' ? ended : row.state === 'finished'",
      kind: 'source',
      to: 'ended',
    },
    id: 'judges-what-never-finished',
    invariants: ['not-for-an-assistant'],
    parity: { 'parity.result': ['delegated'], 'parity.stored': ['delegated'] },
    scenario: mcpDelegatedReview,
  },
  {
    fault: {
      file: 'packages/mcp-adapter/src/delegation.ts',
      from: "{ author: 'calling-model', authorLabel",
      kind: 'source',
      to: "{ author: 'operator', authorLabel",
    },
    id: 'assistant-speaks-for-the-operator',
    invariants: ['three-separate-facts'],
    parity: { 'parity.result': ['reviewed'], 'parity.stored': ['reviewed'] },
    scenario: delegationJobs,
  },
  {
    fault: {
      file: POLICY,
      from: '    const named = unknown.map((condition) => ({',
      kind: 'source',
      to: `    if (unknown.length > 0) {
      continue;
    }
    const named = unknown.map((condition) => ({`,
    },
    id: 'unknown-fact-lifts-a-rule',
    invariants: ['who-may-review'],
    parity: { 'parity.result': ['ruled'], 'parity.stored': ['ruled'] },
    scenario: delegationRules,
  },
  {
    fault: {
      file: QUALIFICATION,
      from: 'if (fresh.versions.policyRevision !== cited.versions.policyRevision) {',
      kind: 'source',
      to: 'if (fresh.versions.policyRevision === null) {',
    },
    id: 'starts-on-old-rules',
    invariants: ['nothing-starts-on-old-rules'],
    parity: { 'parity.result': ['ruled'], 'parity.stored': ['ruled'] },
    scenario: delegationRules,
  },
  {
    fault: {
      file: ENGINE,
      from: 'if (current !== command.expectedRevision) {',
      kind: 'source',
      to: "if (current === '') {",
    },
    id: 'later-save-wins',
    invariants: ['saved-over-what-was-read', 'who-may-review'],
    parity: { 'parity.result': ['ruled'], 'parity.stored': ['ruled'] },
    scenario: delegationRules,
  },
];
