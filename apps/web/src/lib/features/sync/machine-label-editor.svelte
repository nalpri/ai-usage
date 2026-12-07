<script lang="ts">
  import { css } from '@ai-usage/design-system/css';
  import { searchInput } from '@ai-usage/design-system/svelte';
  import { tick } from 'svelte';
  import {
    editingMachineLabel,
    machineLabelDraftError,
    machineLabelIsSavable,
    machineLabelSaved,
    machineLabelSaveFailed,
    savingMachineLabel,
    viewingMachineLabel,
  } from './machine-label-editor-model';
  import { actionRow, ghostButton } from './styles';

  // Only the local machine is editable: the engine command renames *this* machine, and labels for
  // peers travel with their merge bundles.
  let {
    editable,
    label,
    onRename,
  }: {
    editable: boolean;
    label: string;
    onRename: (label: string) => Promise<string | null>;
  } = $props();

  const machineTitle = css({ fontSize: '18px', fontWeight: 500, letterSpacing: '-0.03em', overflowWrap: 'anywhere' });
  const viewLayout = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px', minW: 0 });
  const editorLayout = css({ display: 'grid', gap: '8px', minW: 0 });
  const editorStatus = css({ color: 'muted', fontSize: '12px' });
  const visuallyHidden = css({ srOnly: true });

  let editor = $state(viewingMachineLabel());
  const savable = $derived(machineLabelIsSavable(editor, label, editable));
  const draftError = $derived(machineLabelDraftError(editor, editable));
  let labelInput = $state<HTMLInputElement>();
  let renameButton = $state<HTMLButtonElement>();
  // Lives outside the view/edit branches, so it is still mounted when the result is written into it.
  let announcement = $state('');

  // Focus never falls to the page body: each step moves it to the control that replaced the one used.
  const focusAfterRender = async (target: () => HTMLElement | undefined): Promise<void> => {
    await tick();
    target()?.focus();
  };
  const startEditing = async (): Promise<void> => {
    announcement = '';
    editor = editingMachineLabel(label);
    await focusAfterRender(() => labelInput);
  };
  const cancel = async (): Promise<void> => {
    editor = viewingMachineLabel();
    await focusAfterRender(() => renameButton);
  };
  const save = async (): Promise<void> => {
    if (!savable) {
      return;
    }
    const draft = editor.draft.trim();
    editor = savingMachineLabel(editor);
    const renamed = await onRename(draft);
    if (renamed === null) {
      editor = machineLabelSaveFailed(editor);
      await focusAfterRender(() => labelInput);
      return;
    }
    editor = machineLabelSaved();
    announcement = `Machine renamed to ${renamed}.`;
    await focusAfterRender(() => renameButton);
  };
</script>

{#if editor.phase === 'view'}
  <div class={viewLayout} data-machine-label-editor="view">
    <h3 class={machineTitle}>{label}</h3>
    {#if editable}
      <button class={ghostButton} onclick={startEditing} type="button" bind:this={renameButton}>Rename</button>
    {/if}
  </div>
{:else}
  <div class={editorLayout} data-machine-label-editor={editor.phase}>
    <label class={editorStatus} for="machine-fleet-label">Machine label</label>
    <div class={actionRow}>
      <input
        class={searchInput}
        disabled={editor.phase === 'saving'}
        id="machine-fleet-label"
        bind:this={labelInput}
        bind:value={editor.draft}
      >
      <button class={ghostButton} disabled={editor.phase === 'saving' || !savable} onclick={save} type="button">
        {editor.phase === 'saving' ? 'Saving' : 'Save'}
      </button>
      <button class={ghostButton} disabled={editor.phase === 'saving'} onclick={cancel} type="button">Cancel</button>
    </div>
    <div aria-live="polite" class={editorStatus}>
      {#if editor.phase === 'saving'}
        Renaming this machine…
      {:else if draftError}
        {draftError}
      {/if}
    </div>
  </div>
{/if}
<div aria-live="polite" class={visuallyHidden} data-machine-label-announcement>{announcement}</div>
