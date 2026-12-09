import {
  DELEGATION_ENDED_STATES,
  type DelegationAcceptanceVerdict,
  type DelegationEvaluationAuthor,
  type DelegationJobState,
} from '@ai-usage/report-core/delegation-vocabulary';
import { type ExecutorHarness, executorHarnessLabel } from '@ai-usage/report-core/work-executors';
import type {
  DelegationCancelOutput,
  DelegationEvaluationViewWire,
  DelegationJobsOutput,
  DelegationJobViewWire,
  DelegationRecordAcceptanceOutput,
  DelegationSelectionWire,
} from '@ai-usage/web-contract/delegation';
import { fmtBytes } from '../../../foundation/presentation/format';
import { type DelegationClientResult, DelegationReadError } from '../../../rpc/delegation-client';

/**
 * The words of the Work view's Delegations panel. Everything here names a fact the store holds or
 * an answer the engine gave; nothing judges. Execution, verification and acceptance stay three
 * sentences, and a selector's rationale is always labelled as its statement.
 */
export const DEMO_DELEGATION_TEXT = 'Delegation is not available in the demo.';
export const EMPTY_DELEGATION_TEXT =
  'No delegation yet. A delegation is started by an MCP client or the CLI (docs/delegation.md).';
/** Jobs the Work panel lists; the newest first, bounded by the contract. */
export const WORK_DELEGATIONS_LIMIT = 20;
export const SELECTOR_STATEMENT_LABEL = 'stated by the selector, not measured';
export const USAGE_SOURCE_LABEL = 'as reported by the harness';
export const CANCEL_DELEGATION_LABEL = 'Cancel delegation';
/** The worker reported its own session, but the current served report holds no row for it yet. */
export const WORKER_SESSION_NOT_IN_REPORT_TEXT = 'The worker session is not in the current report yet.';

export const ACCEPTANCE_ACTIONS: readonly { readonly label: string; readonly verdict: DelegationAcceptanceVerdict }[] =
  [
    { label: 'Accept', verdict: 'accepted' },
    { label: 'Reject', verdict: 'rejected' },
    { label: 'Taken over', verdict: 'taken-over' },
  ];

const STATE_LABELS: Readonly<Record<DelegationJobState, string>> = {
  abstained: 'abstained (kept with the caller)',
  cancelled: 'cancelled',
  failed: 'failed',
  finished: 'finished',
  lost: 'contact lost; verify in the harness',
  refused: 'refused',
  requested: 'requested',
  running: 'running',
  starting: 'starting',
};

export const delegationStateLabel = (state: DelegationJobState): string => STATE_LABELS[state];

export const isEndedDelegationState = (state: DelegationJobState): boolean =>
  (DELEGATION_ENDED_STATES as readonly DelegationJobState[]).includes(state);

export const delegationHarnessLabel = (harness: ExecutorHarness | null): string =>
  harness === null ? 'unknown harness' : executorHarnessLabel(harness);

export const shortJobId = (jobId: string): string => jobId.slice(0, 8);

/** The route the job ran on, with the requested model and the resolved one ("resolved: unknown" when the harness said nothing). */
export const routeLine = (route: DelegationJobViewWire['route']): string => {
  if (route === null) {
    return 'No route: nothing was launched.';
  }
  const context = route.context === null ? '' : ` (${route.context})`;
  const effort = route.effort === null ? '' : ` · effort ${route.effort}`;
  return `${delegationHarnessLabel(route.harness)} · ${route.accountScope ?? 'unknown account'}${context} · model requested ${route.modelRequested ?? 'none'}, resolved: ${route.modelResolved}${effort}.`;
};

export const scopeLine = (scope: DelegationJobViewWire['request']['scope']): string =>
  scope.kind === 'commit' ? `commit ${scope.commit}` : `range ${scope.base}..${scope.head}`;

const EXECUTED_LABELS: Readonly<Record<DelegationJobViewWire['status']['executed'], string>> = {
  cancelled: 'cancelled',
  failed: 'failed',
  'not-run': 'not run',
  running: 'running',
  succeeded: 'succeeded',
  unknown: 'unknown (contact lost)',
};

export const executedLabel = (executed: DelegationJobViewWire['status']['executed']): string =>
  EXECUTED_LABELS[executed];

export const verifiedLabel = (verified: DelegationJobViewWire['status']['verified']): string =>
  verified === 'not-verified' ? 'not verified' : verified;

export const acceptedLabel = (accepted: DelegationJobViewWire['status']['accepted']): string =>
  accepted === 'pending' ? 'pending — not recorded by you' : accepted;

/** A refusal is a decision; a failure is what happened to a launched job. One sentence either way. */
export const refusalOrFailureText = (job: Pick<DelegationJobViewWire, 'failure' | 'refusal'>): string | null => {
  if (job.refusal !== null) {
    return `Refused (${job.refusal.reason}): ${job.refusal.message}`;
  }
  return job.failure === null ? null : `Failure: ${job.failure}`;
};

const tokens = (count: number | null): string => (count === null ? 'not reported' : count.toLocaleString('en'));

export const usageLine = (usage: DelegationJobViewWire['usage']): string =>
  usage === null
    ? 'No usage reported by the harness.'
    : `Usage ${USAGE_SOURCE_LABEL}: input ${tokens(usage.inputTokens)} · cached input ${tokens(usage.cachedInputTokens)} · output ${tokens(usage.outputTokens)} tokens.`;

/** The selector's choice or abstention, as its statement. */
export const selectionText = (selection: DelegationSelectionWire | null): string => {
  if (selection === null) {
    return 'No selection recorded.';
  }
  if (selection.kind === 'abstain') {
    return `Abstained (${selection.reason})${selection.note === undefined ? '' : `: ${selection.note}`}; selector ${selection.selectorVersion}.`;
  }
  const rationale =
    selection.rationale === undefined || selection.rationale.length === 0
      ? ''
      : `; rationale: ${selection.rationale.join('; ')}`;
  const confidence = selection.confidence === undefined ? '' : `; confidence ${selection.confidence} (self-reported)`;
  return `Choice: route ${selection.routeId} (${SELECTOR_STATEMENT_LABEL})${rationale}${confidence}; selector ${selection.selectorVersion}.`;
};

export const coverageText = (coverage: NonNullable<DelegationJobViewWire['result']>['coverage']): string => {
  if (coverage === null) {
    return 'Coverage: not stated.';
  }
  const notReviewed = coverage.notReviewed.length === 0 ? 'nothing declared' : coverage.notReviewed.join('; ');
  return `Reviewed: ${coverage.reviewed} Not reviewed: ${notReviewed}.`;
};

export const evidenceText = (evidence: readonly { readonly line: number | null; readonly path: string }[]): string =>
  evidence.length === 0
    ? 'no evidence path'
    : evidence.map((entry) => (entry.line === null ? entry.path : `${entry.path}:${entry.line}`)).join(', ');

const TRUNCATION_LABELS: Readonly<Record<keyof DelegationJobViewWire['truncation'], string>> = {
  automatedChecks: 'automated check(s)',
  characters: 'character(s) of free text',
  constraints: 'constraint(s)',
  criteria: 'criteria',
  evaluationChecks: 'evaluation check line(s)',
  evaluations: 'evaluation(s)',
  evidence: 'evidence entr(y/ies)',
  findings: 'finding(s)',
  guaranteeControls: 'guarantee control(s)',
  guaranteeLimits: 'guarantee limit(s)',
  notReviewed: 'not-reviewed entr(y/ies)',
  rationale: 'rationale line(s)',
  resultChecks: 'result check(s)',
  resultLimits: 'result limit(s)',
  scopeFiles: 'scope file(s)',
};

/** What the server left out of this view to stay under its byte bound, counter by counter; `null` when nothing was. */
export const truncationText = (truncation: DelegationJobViewWire['truncation']): string | null => {
  const omitted = (Object.keys(TRUNCATION_LABELS) as (keyof typeof TRUNCATION_LABELS)[])
    .filter((key) => truncation[key] > 0)
    .map((key) => `${truncation[key]} ${TRUNCATION_LABELS[key]}`);
  return omitted.length === 0
    ? null
    : `Cut for this view: ${omitted.join(', ')} omitted; the store keeps the whole record.`;
};

/** The scope as the engine froze it when the job was admitted: what was reviewed, whatever the refs point to now. */
export const frozenScopeText = (scope: DelegationJobViewWire['frozenScope']): string => {
  if (scope === null) {
    return 'Frozen scope: none recorded; nothing was resolved for this job.';
  }
  const commits = `${scope.commitCount} commit${scope.commitCount === 1 ? '' : 's'}`;
  if (scope.kind === 'commit') {
    const base = scope.base === 'empty-tree' ? 'the empty tree' : 'its first parent';
    return `Frozen scope: commit ${scope.headSha} (${scope.headRef}) against ${base} ${scope.baseSha}; ${commits}.`;
  }
  return `Frozen scope: range ${scope.baseSha}..${scope.headSha} (${scope.baseRef ?? 'base'}..${scope.headRef}); ${commits}.`;
};

export const executedScopeText = (scope: NonNullable<DelegationJobViewWire['executedScope']>): string =>
  `Scope given to the worker: ${scope.fileCount} file(s), patch ${fmtBytes(scope.patchBytes)} (${fmtBytes(scope.includedBytes)} given${scope.truncated ? ', truncated' : ''})${scope.workingTreeDirty ? '; the working tree had uncommitted changes' : ''}; sha256 ${scope.patchSha256.slice(0, 12)}.`;

export const guaranteeText = (guarantee: NonNullable<DelegationJobViewWire['guarantee']>): string =>
  `Ran under ${delegationHarnessLabel(guarantee.harness)} ${guarantee.cliVersion}, model ${guarantee.model ?? 'not passed (CLI default)'}${guarantee.effort === null ? '' : `, effort ${guarantee.effort}`}. Controls: ${guarantee.controls.join('; ')}. Limits: ${guarantee.limits.length === 0 ? 'none stated' : guarantee.limits.join('; ')}.`;

const AUTHOR_LABELS: Readonly<Record<DelegationEvaluationAuthor, string>> = {
  'automated-check': 'an automated check',
  'calling-model': 'the calling model',
  operator: 'the operator',
};

export const evaluationAuthorLabel = (
  evaluation: Pick<DelegationEvaluationViewWire, 'author' | 'authorLabel'>,
): string =>
  `${AUTHOR_LABELS[evaluation.author]}${evaluation.authorLabel === null ? '' : ` (${evaluation.authorLabel})`}`;

export const evaluationLine = (evaluation: DelegationEvaluationViewWire, when: string): string =>
  `${evaluation.verdict} — by ${evaluationAuthorLabel(evaluation)}, ${when}${evaluation.checks.length === 0 ? '' : `; checks: ${evaluation.checks.join('; ')}`}${evaluation.note === null || evaluation.note.length === 0 ? '' : `; note: ${evaluation.note}`}.`;

export interface DelegationActionOutcome {
  readonly failed: boolean;
  readonly message: string;
}

const CANCEL_TEXTS: Readonly<Record<DelegationCancelOutput['result'], string>> = {
  'already-ended': 'Nothing to cancel: the job had already ended.',
  cancelling: 'Cancellation requested: the engine terminates the worker and records the end.',
  'not-cancellable-lost':
    'Not cancellable: contact with this job is lost, so nothing is signalled; verify in the harness.',
  'not-found': 'Nothing to cancel: no job has this id.',
};

export const cancelOutcome = (result: DelegationClientResult<DelegationCancelOutput>): DelegationActionOutcome =>
  result.ok
    ? { failed: false, message: CANCEL_TEXTS[result.data.result] }
    : { failed: true, message: `Not cancelled: ${result.error.message}` };

export const acceptanceOutcome = (
  result: DelegationClientResult<DelegationRecordAcceptanceOutput>,
  verdict: DelegationAcceptanceVerdict,
): DelegationActionOutcome =>
  result.ok
    ? { failed: false, message: `Recorded as ${verdict} by you (evaluation ${shortJobId(result.data.evaluationId)}).` }
    : { failed: true, message: `Not recorded: ${result.error.message}` };

/** Names the jobs read in its refusal region and on its Retry. */
export const DELEGATIONS_READ_LABEL = 'Delegations';
/** What a jobs failure does not establish. */
export const DELEGATIONS_FAILURE_CAVEAT = 'This does not establish that there are no delegations.';
/** What a jobs failure says when the client gave it no delegation message. */
const INCOMPLETE_REQUEST = 'The request did not complete.';

/** What the Delegations section shows outside the demo. */
export interface WorkDelegationsShown {
  /** The alert's message while a jobs failure is kept, or `null`. */
  readonly failure: string | null;
  /** The list to render: the last one read, kept through a failed re-read; `null` before any answer. */
  readonly jobs: DelegationJobsOutput | null;
  /** Whether the section says it is reading: only while nothing has answered and no failure is kept. */
  readonly reading: boolean;
}

/**
 * The one decision of the Delegations section over its jobs read. The failure is the one the section
 * keeps (`retainedQueryFailure`: through a Retry, until a read answers or settles without one): it is
 * shown, with what failed, whether or not a list is kept, and above that list when there is one. A
 * defined failure keeps the server's message; any other gets fixed text. The section says it is reading
 * only when it has neither a list nor a failure, so it never says so of a read that has already failed.
 */
export const workDelegationsShown = (observed: {
  readonly failure: Error | null;
  readonly jobs: DelegationJobsOutput | undefined;
}): WorkDelegationsShown => {
  const { failure } = observed;
  let message: string | null = null;
  if (failure !== null) {
    message = `Delegations could not be read: ${failure instanceof DelegationReadError ? failure.message : INCOMPLETE_REQUEST}`;
  }
  const jobs = observed.jobs ?? null;
  return { failure: message, jobs, reading: message === null && jobs === null };
};
