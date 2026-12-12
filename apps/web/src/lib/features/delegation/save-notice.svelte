<script lang="ts">
  import { Notice } from '@ai-usage/design-system/svelte';
  import type { Snippet } from 'svelte';
  import type { DelegationSaveOutcome } from './delegation-contract';
  import { conflictText, reappliedText } from './delegation-model';
  import type { DraftResolution } from './delegation-rebase';
  import { compactList, formActions, noticeStack, workButton } from './delegation-styles';

  let {
    dirty,
    onDiscard,
    onReapply,
    outcome,
    pending,
    resolution,
    revision,
    stale,
  }: {
    /** The form has edits its last save did not carry (made while it was pending, or since). */
    dirty: boolean;
    /** Drops the operator's edits and loads the latest settings. */
    onDiscard: () => Promise<void>;
    /** Loads the latest settings and re-applies the operator's edits onto them. */
    onReapply: () => Promise<void>;
    outcome: DelegationSaveOutcome | null;
    pending: boolean;
    /** The last re-apply of this form's draft, if any. */
    resolution: DraftResolution | null;
    /** The revision the settings are at now; named when the draft went stale under a reload. */
    revision: string;
    /** The settings moved on in what this form writes while its draft was dirty. */
    stale: boolean;
  } = $props();

  // A refused save and a draft gone stale under a reload are the same situation for the operator:
  // the edits are kept and cannot be saved as they are.
  const conflictRevision = $derived.by<string | null>(() => {
    if (stale) {
      return revision;
    }
    return outcome?.kind === 'conflict' ? outcome.revision : null;
  });
  const conflict = $derived(stale || outcome?.kind === 'conflict');

  interface Shown {
    readonly details?: Snippet | undefined;
    readonly marker?: 'conflict' | 'reapplied';
    readonly message: string;
    readonly tone: 'error' | 'info' | 'success';
  }
  const shown = $derived.by<Shown | null>(() => {
    if (pending) {
      return { message: 'Saving…', tone: 'info' };
    }
    if (conflict) {
      return {
        details: conflictActions,
        marker: 'conflict',
        message: conflictText(conflictRevision),
        tone: 'error',
      };
    }
    if (outcome?.kind === 'written') {
      const kept = dirty ? ' Edits made since are kept below and not saved yet.' : '';
      return { message: `Saved. The configuration is now at revision ${outcome.revision}.${kept}`, tone: 'success' };
    }
    if (outcome?.kind === 'invalid') {
      return {
        details: outcome.issues.length > 0 ? invalidIssues : undefined,
        message: outcome.message,
        tone: 'error',
      };
    }
    if (outcome?.kind === 'unavailable') {
      return { message: `${outcome.message} (${outcome.tag})`, tone: 'error' };
    }
    if (resolution !== null) {
      const conflicted = resolution.conflicts.length > 0;
      return {
        details: conflicted ? reapplyConflicts : undefined,
        marker: 'reapplied',
        message: reappliedText(resolution),
        tone: conflicted ? 'error' : 'success',
      };
    }
    return null;
  });
</script>

{#snippet conflictActions()}
  <div class={formActions}>
    <button class={workButton} onclick={onDiscard} type="button">Discard my edits and load the latest</button>
    <button class={workButton} onclick={onReapply} type="button">Re-apply my edits to the latest</button>
  </div>
{/snippet}

{#snippet invalidIssues()}
  {#if outcome?.kind === 'invalid'}
    <ul class={compactList}>
      {#each outcome.issues as issue, index (`${issue.path}:${index}`)}
        <li><code>{issue.path}</code>: {issue.reason}</li>
      {/each}
    </ul>
  {/if}
{/snippet}

{#snippet reapplyConflicts()}
  <ul class={compactList}>
    {#each resolution?.conflicts ?? [] as entry, index (`${entry.path}:${index}`)}
      <li><code>{entry.path}</code>: yours {entry.mine}, latest {entry.theirs}</li>
    {/each}
  </ul>
{/snippet}

<div class={noticeStack} data-delegation-save-notice>
  <Notice
    data-delegation-conflict={shown?.marker === 'conflict' ? '' : undefined}
    data-delegation-reapplied={shown?.marker === 'reapplied' ? '' : undefined}
    details={shown?.details}
    message={shown?.message ?? null}
    tone={shown?.tone ?? 'info'}
  />
</div>
