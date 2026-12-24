<script lang="ts">
  import { Notice, page, pageStack, shell, unavailablePanel, unavailableText } from '@ai-usage/design-system/svelte';
  import { useQueryClient } from '@tanstack/svelte-query';
  import { browser } from '$app/env';
  import type { SourceControlConnectionState } from '../../foundation/source-control-client';
  import { invalidateSyncFleet } from '../../query/options/sync';
  import { createRetainedQueryFailure } from '../../query/retained-failure.svelte';
  import UnavailableRegion from '../shell/unavailable-region.svelte';
  import WorkspaceHeader from '../shell/workspace-header.svelte';
  import MachineFleet from './machine-fleet.svelte';
  import ManualTransfer from './manual-transfer.svelte';
  import { buildSyncFleetMachineViews, manualTransferMutationAvailability } from './manual-transfer-model';
  import type { SyncPageData } from './sync-load';
  import { buildSyncFleetComparisonRows } from './sync-machine-comparison-model';
  import { createHydratedSyncFleetQuery, createSyncMachineRenamer } from './sync-query.svelte';

  let { connection = 'connecting', data }: { connection?: SourceControlConnectionState; data: SyncPageData } = $props();
  const queryClient = useQueryClient();
  const fleetQuery = createHydratedSyncFleetQuery(browser, () => data.compatibleGeneration);
  const renameMachine = createSyncMachineRenamer(browser);
  const fleet = $derived(fleetQuery.data);
  // A retry of a failed read keeps the unavailable region and its focused Retry until it is answered.
  const fleetFailure = createRetainedQueryFailure(() => fleetQuery);
  const machines = $derived(
    fleet ? buildSyncFleetMachineViews(fleet.currentMachine, fleet.machines, data.renderedAt) : [],
  );
  const fleetShares = $derived(
    new Map(
      (fleet ? buildSyncFleetComparisonRows(fleet.currentMachine, fleet.machines, data.renderedAt) : []).map(
        (row) => [row.id, row.sessionShareLabel] as const,
      ),
    ),
  );
  const mutation = $derived(manualTransferMutationAvailability(connection, data.transferUnavailable === undefined));
  // A merge preview is bound to the store generation, so any sibling mutation stales its proof.
  // Renaming happens outside the transfer panel, which has no way to learn about it: remount the
  // panel so an armed Confirm cannot sit in front of a proof that can now only fail. The panel's own
  // mutations drop their preview themselves, because remounting them would also discard the outcome
  // message the user just earned.
  let manualTransferEpoch = $state(0);
  const invalidateAfterSiblingMutation = async (): Promise<void> => {
    manualTransferEpoch += 1;
    await invalidateSyncFleet(queryClient, data.compatibleGeneration);
  };
  // Renaming issues an engine command, so it rides the same availability signal as manual imports.
  const onRenameLocalMachine = async (label: string): Promise<string | null> => {
    if (!(renameMachine && mutation.available)) {
      return null;
    }
    try {
      const renamed = await renameMachine(label);
      await invalidateAfterSiblingMutation();
      return renamed;
    } catch {
      return null;
    }
  };
</script>

<div class={shell}>
  <main class={page} data-route-shell="sync">
    <WorkspaceHeader
      description="Bring your machine histories together, one file at a time."
      eyebrow="Across your machines"
      heading="Sync"
    />
    <div class={pageStack}>
      <!-- Mounted before the fleet arrives, so its live containers are on the page when the message shows. -->
      <Notice data-sync-engine-notice message={fleet ? mutation.message : null} tone="info" />
      {#if fleet}
        <MachineFleet
          {machines}
          now={data.renderedAt}
          omittedMachines={fleet.omittedMachines}
          onRename={onRenameLocalMachine}
          renameAvailable={mutation.available}
          shares={fleetShares}
          skipped={fleet.skipped}
        />
      {:else if fleetQuery.isPending && fleetFailure.current === null}
        <section aria-live="polite" class={unavailablePanel}>
          <div class={unavailableText}>Loading machine fleet…</div>
        </section>
      {:else}
        <UnavailableRegion
          label="Machine fleet"
          onRetry={async () => {
            await fleetQuery.refetch({ throwOnError: true });
          }}
        />
      {/if}
      {#key manualTransferEpoch}
        <ManualTransfer
          importUnavailable={data.importUnavailable ?? null}
          mutationAvailable={mutation.available}
          onCompleted={async () => await invalidateSyncFleet(queryClient, data.compatibleGeneration)}
        />
      {/key}
    </div>
  </main>
</div>
