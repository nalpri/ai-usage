<script lang="ts">
  import { css } from '@ai-usage/design-system/css';
  import {
    actionRow,
    commandButton,
    ghostButton,
    Notice,
    panelHeader,
    panelSub,
    panelTitle,
  } from '@ai-usage/design-system/svelte';
  import type { UsageEngineMergePreviewOutput } from '@ai-usage/usage-engine-control';
  import { onDestroy } from 'svelte';
  import { fmtBytes } from '../../foundation/presentation/format';
  import {
    createManualTransferClient,
    type ManualTransferOperation,
    type ManualUploadProgress,
  } from './manual-transfer-client';
  import { MANUAL_TRANSFER_EXPORT_ACTION } from './manual-transfer-contract';
  import { formatManualImportSummary, mergeReactivationNotice } from './manual-transfer-model';
  import ManualTransferProgress from './manual-transfer-progress.svelte';
  import { strongCell } from './styles';

  let {
    cursorImportUnavailable = null,
    mutationAvailable,
    onCompleted,
  }: {
    /** Why this server takes in no export of Cursor. */
    cursorImportUnavailable?: string | null;
    mutationAvailable: boolean;
    onCompleted?: () => Promise<void> | void;
  } = $props();
  const canImportCursor = $derived(mutationAvailable && cursorImportUnavailable === null);

  type PendingOperation = ManualTransferOperation;
  let fileInput: HTMLInputElement;
  let cursorInput: HTMLInputElement;
  let pending = $state<PendingOperation | null>(null);
  let preview = $state<{ data: UsageEngineMergePreviewOutput; file: File } | null>(null);
  let notice = $state<{ kind: 'error' | 'status'; message: string } | null>(null);
  let progress = $state<ManualUploadProgress | null>(null);
  let progressNow = $state(Date.now());
  let dragActive = $state(false);
  let operationController: AbortController | undefined;
  let progressTimer: ReturnType<typeof setInterval> | undefined;
  const client = createManualTransferClient();

  const transferSection = css({ display: 'grid', gap: '18px', minW: 0 });
  const transferGrid = css({
    display: 'grid',
    gap: '16px',
    minW: 0,
    gridTemplateColumns: { base: 'minmax(0, 1fr)', lg: 'minmax(220px, 0.75fr) minmax(0, 1.25fr)' },
  });
  const exportSection = css({
    display: 'grid',
    gap: '12px',
    alignContent: 'center',
    p: '24px',
    border: '1px solid token(colors.line)',
    borderRadius: 'md',
    bg: 'surface',
  });
  const sectionLabel = css({
    color: 'muted',
    fontSize: '11px',
    letterSpacing: '0.12em',
    textTransform: 'uppercase',
    fontWeight: 600,
  });
  const dropZone = css.raw({
    bg: 'accentTint',
    border: '1px dashed token(colors.lineStrong)',
    borderRadius: 'md',
    cursor: 'pointer',
    display: 'grid',
    gap: '6px',
    minH: '180px',
    p: '24px',
    placeItems: 'center',
    textAlign: 'center',
    color: 'ink',
    _hover: { borderColor: 'accent' },
    _focusVisible: { outline: '2px solid token(colors.accent)', outlineOffset: '2px' },
    _disabled: { cursor: 'not-allowed', bg: 'surfaceMuted', borderColor: 'line' },
  });
  const dropZoneActive = css.raw({ bg: 'surfaceElevated', borderColor: 'accent' });
  const dropZoneCompact = css.raw({ minH: '140px' });
  const operationPanelStyle = css.raw({
    bg: 'surface',
    border: '1px solid token(colors.line)',
    borderRadius: 'md',
    display: 'grid',
    gap: '8px',
    p: '18px 20px',
  });
  const previewPanel = css.raw({ borderLeft: '2px solid token(colors.accent)', bg: 'accentTint' });
  const cursorSection = css({
    borderTop: '1px solid token(colors.line)',
    display: 'grid',
    gap: '10px',
    pt: '22px',
  });
  const warningList = css({
    color: 'muted',
    display: 'grid',
    gap: '4px',
    listStyle: 'none',
    m: 0,
    mt: '6px',
    overflowWrap: 'anywhere',
    p: 0,
  });

  // The bundle's own generation instant, not an age: "superseded: 40" is only readable once you can
  // see whether the file predates the rows it would supersede.
  const bundleGeneratedFormatter = new Intl.DateTimeFormat('en', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
    minute: '2-digit',
  });

  const formatBundleGeneratedAt = (value: string): string => bundleGeneratedFormatter.format(new Date(value));

  const begin = (operation: PendingOperation): AbortSignal | undefined => {
    if (pending) {
      return;
    }
    operationController?.abort();
    operationController = new AbortController();
    pending = operation;
    progress = null;
    notice = null;
    return operationController.signal;
  };

  const finish = (): void => {
    if (progressTimer) {
      clearInterval(progressTimer);
      progressTimer = undefined;
    }
    progress = null;
    pending = null;
    operationController = undefined;
  };

  const updateProgress = (next: ManualUploadProgress): void => {
    progress = next;
    progressNow = Date.now();
    if (next.phase === 'processing' && !progressTimer) {
      progressTimer = setInterval(() => {
        progressNow = Date.now();
      }, 1000);
    }
  };

  const showUnexpectedFailure = (signal: AbortSignal): void => {
    if (!signal.aborted) {
      notice = { kind: 'error', message: 'Manual transfer failed.' };
    }
  };

  const exportCurrentMachine = async (): Promise<void> => {
    const signal = begin('export');
    if (!signal) {
      return;
    }
    try {
      const download = await client.download(signal);
      const blob = await download.response.blob();
      signal.throwIfAborted();
      const url = URL.createObjectURL(blob);
      try {
        const anchor = document.createElement('a');
        anchor.download = download.filename;
        anchor.href = url;
        anchor.click();
      } finally {
        URL.revokeObjectURL(url);
      }
      notice = {
        kind: 'status',
        message: `Exported ${download.filename}: ${download.rows.toLocaleString()} rows, ${fmtBytes(blob.size)}.`,
      };
    } catch {
      showUnexpectedFailure(signal);
    } finally {
      finish();
    }
  };

  const previewFile = async (file: File | undefined): Promise<void> => {
    if (!(file && mutationAvailable)) {
      return;
    }
    const signal = begin('preview');
    if (!signal) {
      return;
    }
    try {
      const result = await client.preview(file, signal, updateProgress);
      if (result.ok) {
        preview = { data: result.data, file };
        notice = { kind: 'status', message: 'Preview ready. Review the changes before confirming.' };
      } else {
        notice = { kind: 'error', message: result.error.message };
      }
    } catch {
      showUnexpectedFailure(signal);
    } finally {
      finish();
    }
  };

  // Separate from the merge drop zone on purpose: a Cursor export is not a merge bundle, and it is
  // staged for collection rather than merged into the store.
  const importCursorExport = async (file: File | undefined): Promise<void> => {
    if (!(file && canImportCursor)) {
      return;
    }
    const signal = begin('cursor');
    if (!signal) {
      return;
    }
    try {
      const result = await client.importCursor(file, signal, updateProgress);
      if (result.ok) {
        notice = {
          kind: 'status',
          message: result.data.alreadyImported
            ? 'Already imported.'
            : `Import staged as ${result.data.artifactName}. Collection picks it up automatically.`,
        };
        // The import moves the store generation, so any preview opened before it can no
        // longer be confirmed. Drop it here rather than leaving an armed button: this panel
        // owns that preview, and it just learned the proof is stale.
        preview = null;
        // The engine re-runs the Cursor source before the command completes, so this machine's
        // session count and freshness can have moved even when the artifact was already imported.
        await onCompleted?.();
      } else {
        notice = { kind: 'error', message: result.error.message };
      }
    } catch {
      showUnexpectedFailure(signal);
    } finally {
      finish();
    }
  };

  const confirmImport = async (): Promise<void> => {
    const current = preview;
    if (!(current && mutationAvailable)) {
      return;
    }
    const signal = begin('confirm');
    if (!signal) {
      return;
    }
    try {
      const result = await client.confirm(current.file, current.data, signal, updateProgress);
      if (result.ok) {
        preview = null;
        notice = { kind: 'status', message: formatManualImportSummary(current.data) };
        await onCompleted?.();
      } else {
        if (result.error.reason === 'preview-stale') {
          preview = null;
        }
        notice = { kind: 'error', message: result.error.message };
      }
    } catch {
      showUnexpectedFailure(signal);
    } finally {
      finish();
    }
  };

  onDestroy(() => {
    operationController?.abort();
    if (progressTimer) {
      clearInterval(progressTimer);
    }
  });
</script>

<section class={transferSection} data-manual-transfer>
  <div class={panelHeader}>
    <h2 class={panelTitle}>Manual transfer</h2>
    <div class={panelSub}>Export usage as a file or import a file from another machine.</div>
  </div>
  <Notice message={notice?.message ?? null} tone={notice?.kind === 'error' ? 'error' : 'info'} />
  <div class={transferGrid}>
    <div class={exportSection}>
      <span class={sectionLabel}>Export</span>
      <h3 class={strongCell}>Take your history with you</h3>
      <p class={panelSub}>Download this machine's stored usage, ready to import on another machine.</p>
      <div class={actionRow}>
        <button class={ghostButton} disabled={pending !== null} onclick={exportCurrentMachine} type="button">
          {pending === 'export' ? 'Exporting' : MANUAL_TRANSFER_EXPORT_ACTION}
        </button>
      </div>
    </div>
    <input
      accept=".json,application/json"
      disabled={!mutationAvailable || pending !== null}
      hidden
      onchange={async (event) => {
        const input = event.currentTarget;
        await previewFile(input.files?.[0]);
        input.value = '';
      }}
      type="file"
      bind:this={fileInput}
    >
    <button
      class={css(dropZone, dragActive && dropZoneActive, preview && dropZoneCompact)}
      disabled={!mutationAvailable || pending !== null}
      onclick={() => fileInput.click()}
      ondragenter={() => (dragActive = true)}
      ondragleave={() => (dragActive = false)}
      ondragover={(event) => event.preventDefault()}
      ondrop={async (event) => {
        event.preventDefault();
        dragActive = false;
        if (mutationAvailable && pending === null) {
          await previewFile(event.dataTransfer?.files[0]);
        }
      }}
      type="button"
    >
      <span class={sectionLabel}>Import</span>
      <span class={strongCell}>Drop a merge file here or choose a file</span>
      <span class={panelSub}>JSON only. The file is previewed before any local usage changes.</span>
    </button>
  </div>
  {#if preview}
    {@const reactivationNotice = mergeReactivationNotice(preview.data.result.reactivated)}
    <div class={css(operationPanelStyle, previewPanel)} data-merge-import-preview role="status">
      <div class={strongCell}>Review merge import</div>
      <div>{preview.file.name} · {preview.data.rows.toLocaleString()} rows · {fmtBytes(preview.data.bytes)}</div>
      <div class={panelSub}>
        From {preview.data.bundle.machineLabel} · generated {formatBundleGeneratedAt(preview.data.bundle.generatedAt)}
      </div>
      <div>
        {preview.data.result.inserted}
        inserted, {preview.data.result.updated} updated,
        {preview.data.result.unchanged}
        unchanged, {preview.data.result.superseded} superseded,
        {preview.data.result.deleted}
        deleted
      </div>
      {#if reactivationNotice !== null}
        <div>{reactivationNotice}</div>
      {/if}
      {#if preview.data.warningCount === 0}
        <div>0 warnings</div>
      {:else}
        <details>
          <summary>{preview.data.warningCount.toLocaleString()} warnings</summary>
          <ul class={warningList}>
            {#each preview.data.warningItems as warning}
              <li>{warning}</li>
            {/each}
            {#if preview.data.warningCount > preview.data.warningItems.length}
              <li>and {(preview.data.warningCount - preview.data.warningItems.length).toLocaleString()} more</li>
            {/if}
          </ul>
        </details>
      {/if}
      <div class={panelSub}>Peer provenance is preserved; local history is not replaced wholesale.</div>
      <div class={actionRow}>
        <button
          class={commandButton}
          disabled={!mutationAvailable || pending !== null}
          onclick={confirmImport}
          type="button"
        >
          {pending === 'confirm' ? 'Confirming' : 'Confirm import'}
        </button>
        <button class={ghostButton} disabled={pending !== null} onclick={() => (preview = null)} type="button">
          Cancel
        </button>
      </div>
    </div>
  {/if}
  <div class={cursorSection}>
    <div class={strongCell}>Cursor usage export</div>
    <div class={panelSub}>
      From cursor.com &rarr; usage events export. Copied into local ignored storage, then collected like any other
      source.
    </div>
    {#if cursorImportUnavailable !== null}
      <div class={panelSub}>{cursorImportUnavailable}</div>
    {/if}
    <input
      accept=".csv,text/csv"
      disabled={!canImportCursor || pending !== null}
      hidden
      onchange={async (event) => {
        const input = event.currentTarget;
        await importCursorExport(input.files?.[0]);
        input.value = '';
      }}
      type="file"
      bind:this={cursorInput}
    >
    <div class={actionRow}>
      <button
        class={ghostButton}
        disabled={!canImportCursor || pending !== null}
        onclick={() => cursorInput.click()}
        type="button"
      >
        {pending === 'cursor' ? 'Importing' : 'Import a Cursor usage CSV'}
      </button>
    </div>
  </div>
  {#if progress}
    <ManualTransferProgress now={progressNow} operation={pending ?? 'preview'} {progress} />
  {/if}
</section>
