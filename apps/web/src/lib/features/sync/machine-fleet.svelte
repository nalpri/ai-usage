<script lang="ts">
  import { css, cx } from '@ai-usage/design-system/css';
  import {
    actionRow,
    panelHeader,
    panelSub,
    panelTitle,
    statusPill,
    statusPillInfo,
    statusPillOk,
    statusPillWarn,
  } from '@ai-usage/design-system/svelte';
  import MachineLabelEditor from './machine-label-editor.svelte';
  import {
    formatFleetAge,
    INVALID_STORED_ROWS_EXPLANATION,
    invalidStoredRowsSummary,
    STALE_MACHINE_COLLECTION_GUIDANCE,
    type SyncFleetMachineView,
  } from './manual-transfer-model';

  let {
    machines,
    now,
    omittedMachines,
    onRename,
    renameAvailable = false,
    shares = new Map(),
    skipped,
  }: {
    machines: readonly SyncFleetMachineView[];
    now: number;
    omittedMachines: number;
    onRename?: (label: string) => Promise<string | null>;
    renameAvailable?: boolean;
    shares?: ReadonlyMap<string, string>;
    skipped: number;
  } = $props();

  const renameMachine = async (label: string): Promise<string | null> => (await onRename?.(label)) ?? null;

  const fleetGrid = css({
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr)',
    borderTop: '1px solid token(colors.line)',
  });
  const machineCard = css({
    display: 'grid',
    gap: '18px 32px',
    minW: 0,
    py: '22px',
    gridTemplateColumns: { base: 'minmax(0, 1fr)', xl: 'minmax(220px, 0.8fr) minmax(0, 1.2fr)' },
    borderBottom: '1px solid token(colors.line)',
  });
  const machineCardCurrent = css({ '& h3': { color: 'accent' } });
  const machineHeader = css({
    alignItems: 'start',
    display: 'grid',
    gap: '10px',
  });
  const machineFacts = css({
    display: 'grid',
    gap: '16px',
    gridTemplateColumns: { base: 'repeat(2, minmax(0, 1fr))', md: 'repeat(4, minmax(0, 1fr))' },
  });
  const machineFact = css({
    display: 'grid',
    gap: '6px',
    minW: 0,
    '& > span:last-child': { textStyle: 'numeric', fontSize: '19px', letterSpacing: '-0.04em' },
  });
  const machineFactLabel = css({ color: 'muted', fontSize: '11px', fontWeight: 700, textTransform: 'uppercase' });
  const disclosure = css({
    color: 'muted',
    fontSize: '12px',
    lineHeight: 1.6,
    gridColumn: '1 / -1',
    '& > summary': { cursor: 'pointer', _hover: { color: 'accent' } },
  });
  const snapshotCommand = css({
    bg: 'surfaceMuted',
    border: '1px solid token(colors.line)',
    borderRadius: 'sm',
    color: 'ink',
    display: 'block',
    fontFamily: 'mono',
    fontSize: '12px',
    maxW: '100%',
    overflowWrap: 'anywhere',
    p: '6px 8px',
    width: 'fit-content',
  });

  const freshnessLabel = (machine: Pick<SyncFleetMachineView, 'current' | 'stale'>): string => {
    if (!machine.stale) {
      return 'Fresh';
    }
    return machine.current ? 'Needs collection' : 'Stale';
  };
</script>

<section aria-labelledby="machine-fleet-title">
  <div class={panelHeader}>
    <h2 class={panelTitle} id="machine-fleet-title">Machine fleet</h2>
    <div class={panelSub}>Freshness is evaluated against the report's default 30-day window.</div>
  </div>
  <div class={fleetGrid}>
    {#each machines as machine (machine.id)}
      <article class={cx(machineCard, machine.current && machineCardCurrent)} data-machine-stale={machine.stale}>
        <div class={machineHeader}>
          <MachineLabelEditor
            editable={machine.current && renameAvailable && onRename !== undefined}
            label={machine.label}
            onRename={renameMachine}
          />
          <div class={actionRow}>
            {#if machine.current}
              <span class={cx(statusPill, statusPillInfo)}>Current machine</span>
            {/if}
            <span class={cx(statusPill, machine.stale ? statusPillWarn : statusPillOk)}>{freshnessLabel(machine)}</span>
          </div>
        </div>
        <div class={machineFacts}>
          <div class={machineFact}>
            <span class={machineFactLabel}>Stored sessions</span><span>{machine.sessionCount.toLocaleString()}</span>
          </div>
          {#if machines.length + omittedMachines > 1}
            <!-- A share only compares; one machine has nothing to compare against. -->
            <div class={machineFact} data-machine-fleet-share>
              <span class={machineFactLabel}>Fleet share</span><span>{shares.get(machine.id) ?? '0%'}</span>
            </div>
          {/if}
          <div class={machineFact}>
            <span class={machineFactLabel}>Newest session</span
            ><span>{formatFleetAge(machine.newestSessionAt, now)}</span>
          </div>
          <div class={machineFact}>
            <span class={machineFactLabel}>{machine.current ? 'Last observed' : 'Last import'}</span>
            <span>{formatFleetAge(machine.lastSeenAt, now)}</span>
          </div>
        </div>
        {#if machine.stale}
          <details
            aria-label={`Collection guidance for ${machine.label}`}
            class={disclosure}
            data-stale-machine-guidance
          >
            <summary>Collect a fresh snapshot</summary>
            <p>{STALE_MACHINE_COLLECTION_GUIDANCE.description}</p>
            <code class={snapshotCommand}>{STALE_MACHINE_COLLECTION_GUIDANCE.command}</code>
          </details>
        {/if}
      </article>
    {/each}
  </div>
  {#if skipped > 0}
    <details class={disclosure} data-invalid-stored-rows>
      <summary>{invalidStoredRowsSummary(skipped)}</summary>
      <p class={panelSub}>{INVALID_STORED_ROWS_EXPLANATION}</p>
    </details>
  {/if}
  {#if omittedMachines > 0}
    <p class={panelSub} role="status">
      {omittedMachines.toLocaleString()}
      additional machines were omitted from this bounded fleet view.
    </p>
  {/if}
</section>
