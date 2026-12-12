<script lang="ts">
  import { isLiveReviewAttemptState } from '@ai-usage/report-core/work-attempts';
  import { executorHarnessLabel } from '@ai-usage/report-core/work-executors';
  import type { WorkAttemptsListData } from '@ai-usage/web-contract/work-attempts';
  import { displayTitle } from '../../../foundation/presentation/display-title';
  import { sessionRoutePathname } from '../../sessions/detail/session-route';
  import { formatExactInstant, formatRelativeAge } from '../work-attention-model';
  import type { ObservedRead } from '../work-read-failure';
  import WorkReadFailure from '../work-read-failure.svelte';
  import {
    workButton,
    workExcerpt,
    workFactList,
    workHeading,
    workLink,
    workMuted,
    workPanel,
    workStack,
  } from '../work-styles';
  import {
    attemptProgressLabel,
    canRequestStop,
    checkoutOriginLabel,
    DIRTY_TREE_TEXT,
    guaranteeSummary,
    REVIEW_RESERVATION_RELEASE_ACTION,
    reservationNotice,
    resultHeading,
    scopeSummary,
    shortAttemptId,
    type WorkRequestFailure,
  } from './work-attempts-model';

  let {
    attempts,
    failure = null,
    onRelease,
    onStop,
    pending,
    reads,
  }: {
    /** The last list read; `null` when none has answered. */
    attempts: WorkAttemptsListData | null;
    /** The failure of the list read; shown alone, or above the last list read as possibly out of date. */
    failure?: WorkRequestFailure | null;
    /**
     * The operator's release of a held reservation (ADR 0055): resolves to the text saying what the
     * engine did. Absent where no engine can answer; then no release is offered.
     */
    onRelease?: (attemptId: string) => Promise<string>;
    onStop?: (attemptId: string) => Promise<string>;
    pending: boolean;
    /** The read a Retry asks again; without it (a supplied failure) the failure is said with no Retry. */
    reads?: () => readonly ObservedRead[];
  } = $props();
  // The section that holds the attempts: where focus goes when the failure whose Retry held it leaves.
  let sectionElement = $state<HTMLElement>();
  const failureMessage = $derived(failure ? `Review attempts unavailable (${failure.tag}: ${failure.message}).` : null);
  const FAILURE_CAVEAT = 'This does not establish that this session has no review attempt.';
  const STALE_CAVEAT = 'The review attempts below are the last answer read and may be out of date.';
  let releases = $state<Record<string, { readonly message: string | null; readonly pending: boolean }>>({});
  const release = async (attemptId: string): Promise<void> => {
    if (!onRelease || releases[attemptId]?.pending) {
      return;
    }
    releases = { ...releases, [attemptId]: { message: 'Recording your declaration…', pending: true } };
    const message = await onRelease(attemptId);
    releases = { ...releases, [attemptId]: { message, pending: false } };
  };
  let stops = $state<Record<string, { readonly message: string; readonly pending: boolean }>>({});
  const stop = async (attemptId: string): Promise<void> => {
    if (!onStop || stops[attemptId]?.pending) {
      return;
    }
    stops = { ...stops, [attemptId]: { message: 'Requesting a stop…', pending: true } };
    const message = await onStop(attemptId);
    stops = { ...stops, [attemptId]: { message, pending: false } };
  };
  const reference = $derived(attempts ? attempts.generatedAt : new Date().toISOString());
  const detailHref = (rowId: string) => `${sessionRoutePathname({ kind: 'session', rowId })}?tab=sessions&range=all`;
  const when = (instant: string): string => `${formatRelativeAge(instant, reference)} (${formatExactInstant(instant)})`;
  type UnreadableAttempt = WorkAttemptsListData['unreadable'][number];
  /** What the page can say of an attempt that no longer parses: its id, and its state or when contact was lost. */
  const unreadableLine = (attempt: UnreadableAttempt): string => {
    if (attempt.state !== 'lost') {
      return `Attempt ${attempt.attemptId} could not be read; its state is ${attempt.state}.`;
    }
    return attempt.endedAt === null
      ? `Attempt ${attempt.attemptId} could not be read; contact lost at an unknown time.`
      : `Attempt ${attempt.attemptId} could not be read; contact lost at ${attempt.endedAt}.`;
  };
</script>

{#snippet releaseControl(
  attemptId: string,
)}
  {@const state = releases[attemptId]}
  <p class={workMuted}>
    Use this only if no such review still runs: the engine looks for its process first, then records the release as your
    declaration with its time; it stops nothing.
  </p>
  <button
    class={workButton}
    data-work-attempt-release={attemptId}
    disabled={state?.pending === true}
    onclick={() => release(attemptId)}
    type="button"
  >
    {REVIEW_RESERVATION_RELEASE_ACTION}
  </button>
  {#if state?.message}
    <p class={workMuted} role="status">{state.message}</p>
  {/if}
{/snippet}

<section
  aria-labelledby="work-attempts-heading"
  class={workStack}
  data-work-attempts
  tabindex="-1"
  bind:this={sectionElement}
>
  <h4 class={workHeading} id="work-attempts-heading">Review attempts</h4>
  <!-- One place for the failure, with or without a list kept below it, so a Retry keeps its region. -->
  {#if failureMessage !== null}
    {@const caveat = attempts === null ? FAILURE_CAVEAT : STALE_CAVEAT}
    {#if reads}
      <WorkReadFailure
        {caveat}
        class={workMuted}
        label="Review attempts"
        message={failureMessage}
        {reads}
        recoveredFocus={() => sectionElement ?? null}
      />
    {:else}
      <p class={workMuted} role="status">{failureMessage} {caveat}</p>
    {/if}
  {/if}
  {#if attempts === null && failureMessage !== null}
    <!-- The failure above says what is known. -->
  {:else if pending}
    <p class={workMuted} role="status">Reading review attempts…</p>
  {:else if attempts === null}
    <p class={workMuted} role="status">Review attempts are unavailable.</p>
  {:else if attempts.attempts.length === 0 && attempts.unreadable.length === 0}
    <p class={workMuted}>No review attempt for this session yet.</p>
  {:else}
    <ul class={workFactList}>
      {#each attempts.attempts as attempt (attempt.attemptId)}
        {@const live = isLiveReviewAttemptState(attempt.state)}
        {@const notice = reservationNotice(attempt)}
        <li class={workPanel} data-work-attempt={attempt.attemptId} data-work-attempt-state={attempt.state}>
          <p class={workHeading}>{attemptProgressLabel(attempt)} · attempt {shortAttemptId(attempt.attemptId)}</p>
          <p class={workMuted}>
            {executorHarnessLabel(attempt.executorHarness)}
            review · {displayTitle(attempt.target.sessionTitle ?? attempt.target.sourceSessionId)}
          </p>
          {#if attempt.declared}
            <p class={workMuted}>
              model {attempt.declared.model ?? 'unknown'} · effort {attempt.declared.effort ?? 'unknown'}
            </p>
          {/if}
          {#if attempt.scope}
            <p class={workMuted}>
              Commit {attempt.scope.headSha.slice(0, 8)} · one revision · {attempt.scope.fileCount} files
            </p>
          {/if}
          {#if attempt.resultExcerpt}
            <p class={workMuted}>{resultHeading(attempt)}</p>
            <pre class={workExcerpt} data-work-attempt-excerpt>{attempt.resultExcerpt}</pre>
          {/if}
          {#if attempt.failureReason}
            <p class={workMuted}>Failure: {attempt.failureReason}</p>
          {/if}
          {#if attempt.stopRequestedAt}
            <p class={workMuted} data-work-stop-requested>Stop requested; awaiting native confirmation.</p>
          {/if}
          {#if attempt.stopConfirmedAt}
            <p class={workMuted} data-work-stop-confirmed>
              Native turn stopped. Partial output is kept; descendant processes are not confirmed stopped.
            </p>
          {/if}
          {#if canRequestStop(attempt) && onStop}
            <button
              class={workButton}
              data-work-attempt-stop={attempt.attemptId}
              disabled={stops[attempt.attemptId]?.pending === true}
              onclick={() => stop(attempt.attemptId)}
              type="button"
            >
              Request stop (Codex)
            </button>
          {/if}
          {#if stops[attempt.attemptId]?.message}
            <p class={workMuted} role="status">{stops[attempt.attemptId]?.message}</p>
          {/if}
          {#if attempt.state === 'lost'}
            <p class={workMuted}>Contact lost; verify in the harness. The engine never relaunches an attempt.</p>
            {#if notice}
              <p class={workMuted} data-work-attempt-reservation={attempt.reservation.held ? 'held' : 'released'}>
                {notice}
              </p>
            {/if}
            {#if attempt.reservation.held && onRelease}
              {@render releaseControl(attempt.attemptId)}
            {/if}
          {/if}
          <details class={workStack} data-work-attempt-evidence>
            <summary class={workHeading}>Execution evidence</summary>
            {#if attempt.stopRequestedAt}
              <p class={workMuted}>Stop requested {when(attempt.stopRequestedAt)}.</p>
            {/if}
            {#if attempt.stopConfirmedAt}
              <p class={workMuted}>Stop confirmed {when(attempt.stopConfirmedAt)}.</p>
            {/if}
            <p class={workMuted}>
              Requested {when(attempt.requestedAt)}{attempt.startedAt ? ` · started ${when(attempt.startedAt)}` : ''}
              {attempt.endedAt ? ` · ended ${when(attempt.endedAt)}` : ''}{live
                ? ` · last heartbeat ${formatRelativeAge(attempt.updatedAt, reference)}`
                : ''}.
            </p>
            {#if attempt.declared}
              <p class={workMuted}>
                Launched with account {attempt.declared.accountScope} · model {attempt.declared.model ?? 'unknown'} ·
                effort {attempt.declared.effort ?? 'unknown'}.
              </p>
            {/if}
            <p class={workMuted}>
              Checkout: {attempt.target.checkoutPath ?? 'unknown'}
              {attempt.target.checkoutOrigin ? ` (${checkoutOriginLabel(attempt.target.checkoutOrigin)})` : ''}.
            </p>
            <p class={workMuted}>
              Native session: {attempt.nativeSessionId ?? 'not reported yet'}
              {#if attempt.nativeTurnId}
                · turn {attempt.nativeTurnId}
              {/if}
              {#if attempt.nativeSessionRowId}
                · <a class={workLink} href={detailHref(attempt.nativeSessionRowId)}>Open session detail</a>
              {:else if attempt.nativeSessionId}
                · not collected yet
              {/if}
            </p>
            {#if attempt.scope}
              <p class={workMuted} data-work-attempt-scope>{scopeSummary(attempt.scope)}</p>
              {#if attempt.scope.workingTreeDirty}
                <p class={workMuted}>{DIRTY_TREE_TEXT}</p>
              {/if}
            {/if}
            {#if attempt.guarantee}
              <p class={workMuted} data-work-attempt-guarantee>{guaranteeSummary(attempt.guarantee)}</p>
            {/if}
          </details>
          <p class={workMuted}>
            Validations executed:
            {attempt.validations.length === 0 ? 'none (read-only review)' : attempt.validations.join('; ')}.
          </p>
          <p class={workMuted}>
            Acceptance: {attempt.acceptance === 'pending' ? 'pending — not reviewed by you' : attempt.acceptance}.
          </p>
        </li>
      {/each}
      {#each attempts.unreadable as unreadable (unreadable.attemptId)}
        <li
          class={workPanel}
          data-work-attempt-state={unreadable.state}
          data-work-attempt-unreadable={unreadable.attemptId}
        >
          <p class={workMuted}>{unreadableLine(unreadable)}</p>
          {#if unreadable.state === 'lost'}
            <p class={workMuted} data-work-attempt-reservation={unreadable.reservationHeld ? 'held' : 'released'}>
              {unreadable.reservationHeld ? 'It still reserves this target.' : 'Reservation released.'}
            </p>
          {/if}
          {#if unreadable.state === 'lost' && unreadable.reservationHeld && onRelease}
            {@render releaseControl(unreadable.attemptId)}
          {/if}
        </li>
      {/each}
    </ul>
    {#if attempts.skipped > 0 || attempts.truncated}
      <p class={workMuted}>
        Attempts partially read: {attempts.skipped} refused on re-validation{attempts.truncated
          ? '; older attempts not shown'
          : ''}.
      </p>
    {/if}
  {/if}
</section>
