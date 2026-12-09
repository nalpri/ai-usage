import {
  isLiveReviewAttemptState,
  REVIEW_RESERVATION_RELEASE_ACTION,
  type ReviewAttemptState,
  type ReviewCheckoutOrigin,
  type ReviewReservationReleaseEvidence,
} from '@ai-usage/report-core/work-attempts';
import { executorHarnessLabel } from '@ai-usage/report-core/work-executors';
import type { ReviewCandidate, ReviewRecommendation } from '@ai-usage/report-core/work-routing';
import type {
  WorkAttemptGuaranteeWire,
  WorkAttemptScopeWire,
  WorkAttemptsListData,
  WorkAttemptsReleaseOutput,
  WorkAttemptsStopOutput,
  WorkAttemptWire,
} from '@ai-usage/web-contract/work-attempts';
import { ORPCError } from '@orpc/client';
import { fmtBytes } from '../../../foundation/presentation/format';
import { WorkRequestError } from '../../../rpc/work-attempts-client';

/** What a failed Work request says on the page: the declared code (or `Unavailable`) and its public message. */
export interface WorkRequestFailure {
  readonly message: string;
  readonly tag: string;
}

/**
 * Names a failed Work request (review attempts, routing): a declared oRPC error by its code, a
 * client-side failure by its own tag (`WorkRequestError`), anything else as `Unavailable`. The message
 * is always the error's own, which the server or the client already worded for the page.
 */
export const workRequestFailure = (error: Error): WorkRequestFailure => {
  if (error instanceof ORPCError) {
    return { message: error.message, tag: error.code };
  }
  const tag = 'tag' in error && typeof error.tag === 'string' ? error.tag : 'Unavailable';
  return { message: error.message, tag };
};

/**
 * Runs one Work engine command from a page action and answers what it got: the command's answer, or
 * the failure it rejected with, so the page can say it and end its pending state. A rejection that is
 * not an `Error` is kept as the cause of a `WorkRequestError` rather than dropped.
 */
export const commandOutcome = async <Output>(command: () => Promise<Output>): Promise<Output | Error> => {
  try {
    return await command();
  } catch (error) {
    return error instanceof Error ? error : new WorkRequestError('The request did not complete.', { cause: error });
  }
};

/**
 * What the Work view says beside the launch button, and why the button is absent. The browser
 * never decides: the engine re-checks the declaration, the target and the recommendation at launch
 * and refuses with its own typed reason. This only names, before the click, the fix that would
 * otherwise come back as a refusal.
 */
export const DEMO_EXECUTION_TEXT = 'Execution is not available in the demo.';
export const START_REVIEW_LABEL = 'Start read-only review (Claude Code)';
export const startReviewLabel = (harness: ReviewCandidate['harness']): string =>
  `Start read-only review (${executorHarnessLabel(harness)})`;

export interface LaunchGateInput {
  /** The last list read; `null` while none has answered. */
  readonly attempts: WorkAttemptsListData | null;
  /** The failure of the list read, whether or not an earlier answer is still shown. */
  readonly attemptsFailure?: Pick<WorkRequestFailure, 'tag'> | null;
  readonly attemptsPending: boolean;
  readonly chosen: ReviewCandidate | undefined;
  /**
   * The failure of the routing context read, whether or not an earlier context is still shown: the
   * candidate and the declared review targets are built from that context.
   */
  readonly contextFailure?: Pick<WorkRequestFailure, 'tag'> | null;
  readonly recommendation: ReviewRecommendation | null;
  readonly reviewTargetsDeclared: number;
}

export type LaunchGate =
  | { readonly kind: 'open'; readonly checkoutPath: string }
  | { readonly kind: 'closed'; readonly reason: string };

export const liveAttemptOf = (attempts: WorkAttemptsListData | null): WorkAttemptWire | null =>
  attempts?.attempts.find((attempt) => isLiveReviewAttemptState(attempt.state)) ?? null;

/** Ordered like the engine's refusals, so the text here is the refusal the engine would answer. */
export const launchGate = (input: LaunchGateInput): LaunchGate => {
  const { chosen, recommendation } = input;
  if (!(chosen && recommendation) || recommendation.kind !== 'real' || recommendation.candidateId !== chosen.id) {
    return {
      kind: 'closed',
      reason:
        recommendation?.kind === 'conditional'
          ? 'the recommendation is conditional; a conditional simulation never permits a launch.'
          : 'launch requires a real recommendation, and none selects a candidate.',
    };
  }
  if (chosen.harness === 'codex' && (chosen.identity?.state !== 'confirmed' || !chosen.model)) {
    return {
      kind: 'closed',
      reason: 'Codex needs a confirmed account fingerprint and an explicit model before launch.',
    };
  }
  // A failed read closes the gate even with its earlier answer kept on screen: the page could not confirm it.
  // The context goes first: the candidate and the declared targets come from it.
  if (input.contextFailure) {
    return { kind: 'closed', reason: `routing context is unavailable (${input.contextFailure.tag}).` };
  }
  if (input.attemptsFailure) {
    return { kind: 'closed', reason: `review attempts are unavailable (${input.attemptsFailure.tag}).` };
  }
  const live = liveAttemptOf(input.attempts);
  if (live) {
    return { kind: 'closed', reason: `a review is already running (attempt ${live.attemptId}); wait for it to end.` };
  }
  if (input.attemptsPending || input.attempts === null) {
    return { kind: 'closed', reason: 'the target checkout and existing attempts are still being read.' };
  }
  const target = input.attempts.target;
  if (target === null || target.checkoutPath === null) {
    return {
      kind: 'closed',
      reason:
        'the target session names no checkout (no Desktop worktree or cwd, no served session path); nothing to review.',
    };
  }
  if (input.reviewTargetsDeclared === 0) {
    return {
      kind: 'closed',
      reason: `no checkout is declared for execution; add routing.reviewTargets for ${target.checkoutPath} to the home config.`,
    };
  }
  if (!target.admitted) {
    return { kind: 'closed', reason: `add routing.reviewTargets for ${target.checkoutPath}.` };
  }
  return { checkoutPath: target.checkoutPath, kind: 'open' };
};

const STATE_LABELS: Readonly<Record<ReviewAttemptState, string>> = {
  failed: 'failed',
  finished: 'finished',
  lost: 'contact lost; verify in the harness',
  refused: 'refused',
  requested: 'requested',
  running: 'running',
  starting: 'starting',
};

export const reviewAttemptStateLabel = (state: ReviewAttemptState): string => STATE_LABELS[state];

const ORIGIN_LABELS: Readonly<Record<ReviewCheckoutOrigin, string>> = {
  'desktop-cwd': 'Desktop session cwd',
  'desktop-worktree': 'Desktop session worktree',
  'served-session': 'served session path',
};

export const checkoutOriginLabel = (origin: ReviewCheckoutOrigin): string => ORIGIN_LABELS[origin];

export const shortAttemptId = (attemptId: string): string => attemptId.slice(0, 8);

/** A process timing in seconds to the tenth (`12.3 s`), a different measure from a session duration. */
export const formatDurationSeconds = (durationMs: number | null): string | null =>
  durationMs === null ? null : `${Math.round(durationMs / 100) / 10} s`;

const RELEASE_LABELS: Readonly<Record<ReviewReservationReleaseEvidence, string>> = {
  'outcome-recorded-late': 'the engine that launched it recorded its end after contact was lost',
  'process-absent': 'no process on this machine carried its launch marker any more',
  'recorded-before-reservations': 'it was lost under the earlier rule, which kept no reservation',
  'operator-declared-ended': 'you declared that its review no longer runs; nothing was stopped',
};

export { REVIEW_RESERVATION_RELEASE_ACTION } from '@ai-usage/report-core/work-attempts';

/**
 * What the engine did with an operator release (ADR 0055); it never stops anything. A rejected
 * command (the engine could not run it) is said with the failure's own message.
 */
export const releaseOutcomeText = (output: WorkAttemptsReleaseOutput | Error): string => {
  if (output instanceof Error) {
    return `Not released: ${output.message}`;
  }
  switch (output.result) {
    case 'released':
      return output.evidence === 'process-absent'
        ? 'Reservation released: no process carries its launch marker any more. A review can start again.'
        : 'Reservation released on your declaration; nothing was stopped. A review can start again.';
    case 'process-found':
      return `Not released: a process still carries its launch marker (pid ${output.pids.slice(0, 4).join(', ')}). End that review in the harness first; nothing was stopped.`;
    default:
      return 'Nothing to release: this attempt no longer reserves the target.';
  }
};

/**
 * What a lost attempt means for the next launch (ADR 0055). A held reservation keeps the button:
 * the click is the explicit request for the engine to look for that process, and the engine
 * refuses while it still runs. Nothing here decides; the engine does.
 */
export const reservationNotice = (attempt: Pick<WorkAttemptWire, 'reservation' | 'state'>): string | null => {
  if (attempt.state !== 'lost') {
    return null;
  }
  if (attempt.reservation.held) {
    return `It still reserves this target: a new review is accepted here once no process carries its launch marker. Starting a review asks the engine to look first; it never adopts or stops that process. If no such review still runs and the engine cannot tell, use “${REVIEW_RESERVATION_RELEASE_ACTION}”.`;
  }
  const evidence = attempt.reservation.releaseEvidence;
  return evidence === null ? null : `Reservation released: ${RELEASE_LABELS[evidence]}.`;
};

const shortSha = (sha: string): string => sha.slice(0, 12);

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`;

/** One sentence naming exactly what the review was given, and what it was not. */
export const scopeSummary = (scope: WorkAttemptScopeWire): string => {
  const base =
    scope.base === 'empty-tree'
      ? 'the empty tree (a root commit)'
      : `its first parent ${shortSha(scope.baseSha)}${scope.parentCount > 1 ? ' (a merge, first parent only)' : ''}`;
  const patch = scope.truncated
    ? `partial: ${fmtBytes(scope.includedBytes)} of ${fmtBytes(scope.patchBytes)}, ${scope.includedLines} of ${scope.patchLines} lines`
    : `complete: ${fmtBytes(scope.patchBytes)}, ${plural(scope.patchLines, 'line')}`;
  const counts = new Map<string, number>();
  for (const file of scope.files) {
    counts.set(file.coverage, (counts.get(file.coverage) ?? 0) + 1);
  }
  const coverage = ['complete', 'partial', 'omitted', 'binary']
    .filter((kind) => (counts.get(kind) ?? 0) > 0)
    .map((kind) => `${counts.get(kind)} ${kind}`)
    .join(', ');
  const unlisted = scope.fileCount - scope.files.length;
  return `Reviewed commit ${shortSha(scope.headSha)}${scope.subject === null ? '' : ` "${scope.subject}"`} against ${base}, one revision only. Patch ${patch}; ${plural(scope.fileCount, 'file')} (${coverage}${unlisted > 0 ? `, ${unlisted} not listed` : ''}); sha256 ${shortSha(scope.patchSha256)}.`;
};

export const DIRTY_TREE_TEXT =
  'The working tree had uncommitted changes: files the review read may differ from this commit.';

/** The guarantee the launch rested on, and the limits of "read-only", in the operator's words. */
export const guaranteeSummary = (guarantee: WorkAttemptGuaranteeWire): string => {
  if ('kind' in guarantee) {
    return `Ran under Codex ${guarantee.cliVersion} through app-server: model ${guarantee.model}${guarantee.effort === null ? '' : `, effort ${guarantee.effort}`}; account ${guarantee.accountFingerprint}; read-only sandbox, approvals never, network off, external tools disabled. Managed policy remains inherited. Codex may write its own session logs; this does not establish that every descendant process stopped.`;
  }
  const sources =
    guarantee.settingSources.length === 0
      ? 'none (user, project and local settings, and their hooks, were not loaded)'
      : guarantee.settingSources.join(', ');
  const managed =
    guarantee.managedSettings === 'present'
      ? 'a managed policy file exists on this machine and cannot be excluded: its hooks, if any, still ran'
      : 'no managed policy file on this machine (policy delivered by an organization is not observable here)';
  return `Ran under Claude Code ${guarantee.cliVersion}: settings loaded ${sources}; safe mode ${guarantee.safeMode ? 'on' : 'off'}; tools ${guarantee.tools.join(', ')}; model ${guarantee.model ?? 'not passed (CLI default)'}${guarantee.effort === null ? '' : `, effort ${guarantee.effort}`}; ${managed}. Read-only means no repository write and no external action by the review's tools; Claude Code still writes its own session logs, and no OS sandbox is claimed.`;
};

/** The line above the excerpt: its kind, whether the scope was partial, turns, duration and exit. */
export const resultHeading = (
  attempt: Pick<WorkAttemptWire, 'durationMs' | 'exitCode' | 'numTurns' | 'resultKind' | 'scope'>,
): string => {
  const duration = formatDurationSeconds(attempt.durationMs);
  return [
    `Result (${attempt.resultKind ?? 'unknown'}${attempt.scope?.truncated ? ', partial: the patch was truncated' : ''})`,
    ...(attempt.numTurns === null ? [] : [`${attempt.numTurns} turns`]),
    ...(duration === null ? [] : [duration]),
    ...(attempt.exitCode === null ? [] : [`exit ${attempt.exitCode}`]),
  ]
    .join(' · ')
    .concat(':');
};

/** What the engine answered to a stop request; a rejected command is said with the failure's own message. */
export const stopOutcomeText = (output: WorkAttemptsStopOutput | Error): string => {
  if (output instanceof Error) {
    return `Stop unconfirmed: ${output.message}`;
  }
  if (output.result === 'requested') {
    return 'Stop requested; waiting for native confirmation. Partial output is kept. Descendant processes are not confirmed stopped.';
  }
  if (output.result === 'not-owned') {
    return 'Stop unavailable: the engine no longer owns this attempt. Check its native session; no external session was stopped.';
  }
  return 'The attempt already ended; its recorded result is kept.';
};

export const canRequestStop = (attempt: WorkAttemptWire): boolean =>
  attempt.executorHarness === 'codex' &&
  isLiveReviewAttemptState(attempt.state) &&
  !attempt.stopRequestedAt &&
  !attempt.stopConfirmedAt;

export const attemptProgressLabel = (attempt: WorkAttemptWire): string => {
  if (attempt.stopConfirmedAt) {
    return 'stopped (native turn confirmed)';
  }
  if (attempt.stopRequestedAt && isLiveReviewAttemptState(attempt.state)) {
    return 'stop requested; awaiting native confirmation';
  }
  return reviewAttemptStateLabel(attempt.state);
};
