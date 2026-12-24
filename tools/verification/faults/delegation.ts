import { delegationInterruptions } from '../scenarios/delegation-interruptions';
import { delegationJobs } from '../scenarios/delegation-jobs';
import { delegationRules } from '../scenarios/delegation-rules';
import { mcpDelegatedReview } from '../scenarios/mcp-delegated-review';
import { type Mutation, PRIVATE_PLACE } from './mutation';

const ENGINE = 'packages/usage-engine-runtime/src/delegation.ts';
const JOB = 'packages/report-core/src/delegation-job.ts';
const POLICY = 'packages/report-core/src/delegation-policy.ts';
const QUALIFICATION = 'packages/report-core/src/delegation-qualification.ts';
const REVIEWER = 'packages/local-collectors/src/codex-review-worker.ts';
const STORE = 'packages/usage-store/src/delegation-store.ts';
const WORKER = 'packages/local-collectors/src/review-worker.ts';
const COMMANDS = 'apps/cli/src/delegation.ts';
const RESERVATIONS = 'packages/usage-store/src/review-reservations.ts';
const PROCESSES = 'packages/usage-engine-runtime/src/review-attempts-process.ts';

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
    fault: { file: REVIEWER, from: "flag: 'wx', mode: 0o600", kind: 'source', to: "flag: 'wx', mode: 0o644" },
    id: 'schema-is-readable-by-everybody',
    invariants: ['one-read-only-review'],
    parity: { 'parity.calls': ['reviewed'] },
    scenario: delegationJobs,
  },
  {
    fault: {
      file: REVIEWER,
      from: 'await writeFile(schemaPath, JSON.stringify(spec.outputSchema)',
      kind: 'source',
      to: "await writeFile(schemaPath, ''",
    },
    id: 'reviewer-is-given-an-empty-schema',
    invariants: ['one-key-one-job', 'one-read-only-review', 'result', 'three-separate-facts'],
    parity: { 'parity.calls': ['reviewed'], 'parity.result': ['reviewed'], 'parity.stored': ['reviewed'] },
    scenario: delegationJobs,
  },
  {
    // The first time it is asked it fails, whatever the state is by then, and later it answers. It fails once the review
    // is over: what is asked next would otherwise meet it running or not, by chance.
    fault: {
      file: COMMANDS,
      from: '      return renderDelegationJob(await readJobView(dependencies, command.args.jobId), command.args.json);',
      kind: 'source',
      to: `      {
        const { existsSync, writeFileSync } = require('node:fs');
        const asked = ${PRIVATE_PLACE} + 'asked-about-' + command.args.jobId;
        const isFirst = !existsSync(asked);
        writeFileSync(asked, '');
        let view = await readJobView(dependencies, command.args.jobId);
        while (isFirst && (view.reservation.held || view.evaluations.automatedChecks.length === 0)) {
          await Bun.sleep(50);
          view = await readJobView(dependencies, command.args.jobId);
        }
        if (isFirst) {
          throw new CliDelegationError('store-missing', 'The job is busy.');
        }
        return renderDelegationJob(view, command.args.json);
      }`,
    },
    id: 'first-status-fails',
    invariants: ['endings', 'result', 'three-separate-facts'],
    parity: { 'parity.result': ['reviewed'] },
    scenario: delegationJobs,
  },
  {
    fault: {
      file: ENGINE,
      from: "return { evaluationId: recorded.evaluationId, kind: 'delegation-evaluation', refusal: null };",
      kind: 'source',
      to: "return { evaluationId: command.jobId, kind: 'delegation-evaluation', refusal: null };",
    },
    id: 'judgment-is-answered-under-another-name',
    invariants: ['three-separate-facts'],
    parity: { 'parity.result': ['reviewed'] },
    scenario: delegationJobs,
  },
  {
    fault: {
      file: QUALIFICATION,
      from: "    cited.purpose !== 'delegation' ||\n",
      kind: 'source',
      to: '',
    },
    id: 'simulation-passes-for-a-qualification',
    invariants: ['simulation-starts-nothing'],
    parity: {
      'parity.calls': ['simulated'],
      'parity.result': ['simulated'],
      'parity.stored': ['reviewed', 'simulated'],
    },
    scenario: delegationJobs,
  },
  {
    fault: {
      file: QUALIFICATION,
      from: '    cited.request.digest !== input.requestDigest ||\n',
      kind: 'source',
      to: '',
    },
    id: 'qualification-serves-any-request',
    invariants: ['one-read-only-review', 'qualified-for-one-request'],
    parity: { 'parity.calls': ['reviewed'], 'parity.result': ['reviewed'], 'parity.stored': ['reviewed'] },
    scenario: delegationJobs,
  },
  {
    fault: {
      file: STORE,
      from: '            job.selectionDigest,\n',
      kind: 'source',
      to: '            job.requestDigest,\n',
    },
    id: 'choice-is-kept-under-another-digest',
    invariants: [],
    parity: { 'parity.stored': ['simulated', 'reviewed'] },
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
    invariants: ['ended-with-its-engine', 'lost-with-its-engine'],
    parity: {
      'parity.calls': ['recovered'],
      'parity.result': ['afterwards', 'recovered'],
      'parity.stored': ['recovered'],
    },
    scenario: delegationInterruptions,
  },
  {
    fault: {
      file: ENGINE,
      from: "if (scans.get(jobId)?.kind === 'absent') {",
      kind: 'source',
      to: 'if (scans.get(jobId) !== undefined) {',
    },
    id: 'lost-review-loses-its-place-at-once',
    invariants: ['kept-while-its-reviewer-runs'],
    parity: {
      'parity.calls': ['outlived'],
      'parity.result': ['crashed again', 'outlived'],
      'parity.stored': ['crashed again', 'outlived', 'recovered'],
    },
    scenario: delegationInterruptions,
  },
  {
    fault: { file: ENGINE, from: "if (scan?.kind !== 'absent') {", kind: 'source', to: 'if (scan === null) {' },
    id: 'next-review-takes-a-place-still-in-use',
    invariants: ['kept-while-its-reviewer-runs'],
    parity: {
      'parity.calls': ['outlived'],
      'parity.result': ['crashed again', 'outlived'],
      'parity.stored': ['crashed again', 'outlived', 'recovered'],
    },
    scenario: delegationInterruptions,
  },
  {
    fault: {
      file: RESERVATIONS,
      from: 'const occupiesPool = (holder: ReviewReservationHolder, pool: ReviewReservationPool): boolean => {',
      kind: 'source',
      to: `const occupiesPool = (holder: ReviewReservationHolder, pool: ReviewReservationPool): boolean => {
  if (holder.state === 'lost') {
    return false;
  }`,
    },
    id: 'lost-review-frees-its-account',
    invariants: ['kept-while-its-reviewer-runs'],
    parity: {
      'parity.calls': ['outlived'],
      'parity.result': ['outlived'],
      'parity.stored': ['crashed again', 'outlived', 'recovered'],
    },
    scenario: delegationInterruptions,
  },
  {
    fault: {
      file: ENGINE,
      from: 'await settleLostDelegationJobs(machineId, signal);',
      kind: 'source',
      to: '',
    },
    id: 'start-does-not-look-whether-a-reviewer-is-gone',
    invariants: ['ended-with-its-engine', 'free-once-its-reviewer-is-gone', 'lost-with-its-engine'],
    parity: {
      'parity.calls': ['crashed again', 'recovered'],
      'parity.left-running': ['crashed again'],
      'parity.result': ['afterwards', 'crashed again', 'recovered'],
      'parity.stored': ['crashed again', 'recovered'],
    },
    scenario: delegationInterruptions,
  },
  {
    fault: {
      file: PROCESSES,
      from: 'if (argument.includes(token)) {',
      kind: 'source',
      to: 'if (argument === token) {',
    },
    id: 'reviewer-that-goes-on-is-not-found',
    invariants: ['kept-while-its-reviewer-runs'],
    parity: {
      'parity.calls': ['outlived'],
      'parity.result': ['crashed again', 'outlived'],
      'parity.stored': ['crashed again', 'outlived', 'recovered'],
    },
    scenario: delegationInterruptions,
  },
  {
    fault: {
      file: REVIEWER,
      from: 'return { args, guarantee, outcome, pid: child.pid,',
      kind: 'source',
      to: `const seen = globalThis as { firstReviewer?: number };
  seen.firstReviewer ??= child.pid;
  return { args, guarantee, outcome, pid: seen.firstReviewer,`,
    },
    id: 'job-is-kept-with-the-process-of-another',
    invariants: [],
    parity: {
      'parity.result': ['cancelled'],
      'parity.stored': ['cancelled', 'crashed', 'crashed again', 'outlived', 'recovered'],
    },
    scenario: delegationInterruptions,
  },
  {
    fault: { file: STORE, from: "SET state = 'lost'", kind: 'source', to: "SET state = 'failed'" },
    id: 'nobody-saw-it-end-and-it-failed',
    invariants: ['ended-with-its-engine', 'kept-while-its-reviewer-runs', 'lost-with-its-engine'],
    parity: {
      'parity.calls': ['outlived'],
      'parity.result': ['afterwards', 'crashed again', 'outlived', 'recovered'],
      'parity.stored': ['crashed again', 'outlived', 'recovered'],
    },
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
    parity: { 'parity.result': ['ruled'], 'parity.stored': ['later', 'ruled'] },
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
    parity: { 'parity.calls': ['ruled'], 'parity.result': ['ruled'], 'parity.stored': ['later', 'ruled'] },
    scenario: delegationRules,
  },
  {
    fault: {
      file: QUALIFICATION,
      from: 'if (compareText(input.now, cited.validUntil) > 0) {',
      kind: 'source',
      to: "if (cited.validUntil === '') {",
    },
    id: 'starts-on-an-expired-qualification',
    invariants: ['nothing-starts-on-old-rules'],
    parity: { 'parity.calls': ['later'], 'parity.result': ['later'], 'parity.stored': ['later'] },
    scenario: delegationRules,
  },
  {
    fault: {
      file: COMMANDS,
      from: 'if (DELEGATION_DEPTH_ENVIRONMENT_KEY in dependencies.environment) {',
      kind: 'source',
      to: "if (dependencies.environment[DELEGATION_DEPTH_ENVIRONMENT_KEY] === '') {",
    },
    id: 'worker-delegates-on-the-command-line',
    invariants: ['worker-never-delegates'],
    parity: { 'parity.result': ['worker qualifies', 'worker starts'] },
    scenario: delegationRules,
  },
  {
    fault: {
      file: COMMANDS,
      from: 'if (DELEGATION_DEPTH_ENVIRONMENT_KEY in dependencies.environment) {',
      kind: 'source',
      to: "if (DELEGATION_DEPTH_ENVIRONMENT_KEY in dependencies.environment && !process.argv.includes('-')) {",
    },
    id: 'worker-delegates-through-standard-input',
    invariants: ['worker-never-delegates'],
    parity: { 'parity.result': ['worker starts'] },
    scenario: delegationRules,
  },
  {
    fault: {
      file: COMMANDS,
      from: 'if (DELEGATION_DEPTH_ENVIRONMENT_KEY in dependencies.environment) {',
      kind: 'source',
      to: "if (DELEGATION_DEPTH_ENVIRONMENT_KEY in dependencies.environment || !process.argv.includes('-')) {",
    },
    id: 'whoever-asks-from-a-file-is-a-worker',
    invariants: ['endings', 'nothing-starts-on-old-rules', 'who-may-review'],
    parity: { 'parity.calls': ['ruled'], 'parity.result': ['ruled'], 'parity.stored': ['later', 'ruled'] },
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
    parity: { 'parity.result': ['ruled'], 'parity.stored': ['later', 'ruled'] },
    scenario: delegationRules,
  },
];
