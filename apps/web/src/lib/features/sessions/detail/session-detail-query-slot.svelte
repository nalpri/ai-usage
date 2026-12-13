<script lang="ts">
  import { type SessionPresentationRow, sessionNeighborFingerprint } from '@ai-usage/report-core/session-query';
  import { createQuery, type QueryClient } from '@tanstack/svelte-query';
  import { onMount, type Snippet, tick } from 'svelte';
  import { drawerCommandForKey } from '../../../foundation/navigation/svelte/navigation';
  import {
    sessionAnalysisTargetForOverviewRow,
    sessionAnalysisTargetForSession,
  } from '../../../foundation/session/session-analysis-target';
  import {
    optionalSessionDetailQueryOptions,
    optionalSessionNeighborsQueryOptions,
    optionalSessionVcsQueryOptions,
  } from '../../../query/options/session';
  import type { SessionClientAdapter } from '../../../rpc/session-client';
  import { createLazyModuleLoader } from '../../report/composition/lazy-module-loader';
  import { classifySessionAnalysisError } from '../session-analysis-error';
  import SessionDetailChunkRetry from './session-detail-chunk-retry.svelte';
  import { createSessionDetailRecovery } from './session-detail-recovery';
  import type { SessionDetailController, SessionDetailControllerSnapshot, SessionSelectionInput } from './types';

  type SessionDrawerModule = typeof import('./session-detail-members-query-slot.svelte');
  const interactiveElementTagPattern = /^(INPUT|SELECT|TEXTAREA)$/;
  const openDrawerContentSelector = '[data-scope="drawer"][data-part="content"][data-state="open"][role="dialog"]';

  const escapeBelongsToActiveOverlay = (event: Pick<KeyboardEvent, 'defaultPrevented' | 'key' | 'target'>): boolean => {
    if (event.key !== 'Escape') {
      return false;
    }
    if (event.defaultPrevented) {
      return true;
    }
    const targetElement = event.target;
    return targetElement instanceof Element && targetElement.closest(openDrawerContentSelector) !== null;
  };

  let {
    campaignLabelSlot,
    campaignSlot,
    client,
    memberRows = [],
    onClosingChange,
    onFieldFilter,
    onSelectionChange,
    onSelectMember,
    queryClient,
    rows,
    selection,
  }: {
    campaignLabelSlot?: Snippet;
    campaignSlot?: Snippet;
    client: SessionClientAdapter;
    /** Campaign member rows the panel joins child sessions to; usage stays on those rows. */
    memberRows?: readonly SessionPresentationRow[];
    onClosingChange?: (closing: boolean) => void;
    onFieldFilter?: (key: 'model' | 'project', value: string) => void;
    onSelectionChange: (selection: SessionSelectionInput | null) => void;
    /** Opens a campaign member from the rounds reader; the destination owns the route change. */
    onSelectMember?: (row: SessionPresentationRow) => void;
    queryClient: QueryClient;
    rows: readonly SessionPresentationRow[];
    selection: SessionSelectionInput | null;
  } = $props();

  // Rounds are the panel's first view, so the local detail loads as soon as a
  // row is selected; the toggle only lets the reader release it.
  let analysisOpen = $state(true);
  let vcsRequested = $state(false);
  let selectedIdentity = $state('');
  let drawerModule = $state<SessionDrawerModule>();
  let drawerLoadFailed = $state(false);
  let drawerClosing = false;

  const handleClosingChange = (closing: boolean): void => {
    drawerClosing = closing;
    onClosingChange?.(closing);
  };

  const identityFor = (next: SessionSelectionInput | null): string => {
    if (!next) {
      return '';
    }
    if (next.query) {
      return sessionNeighborFingerprint({ query: next.query, rowId: next.row.rowId });
    }
    return next.revision ? `revision:${next.revision}:${next.row.rowId}` : `local:${next.row.rowId}`;
  };
  const revision = $derived(selection?.query?.revision ?? selection?.revision);
  const target = $derived(
    selection?.target ?? (selection ? sessionAnalysisTargetForSession(selection.row) : undefined),
  );
  const neighborsQuery = createQuery(() =>
    optionalSessionNeighborsQueryOptions(
      client,
      selection?.query ? { query: selection.query, rowId: selection.row.rowId } : undefined,
      { browser: typeof globalThis.location !== 'undefined' },
    ),
  );
  const detailQuery = createQuery(() =>
    optionalSessionDetailQueryOptions(
      client,
      analysisOpen && revision && target ? { revision, rowId: target.reportRowId } : undefined,
      { browser: typeof globalThis.location !== 'undefined' },
    ),
  );
  const vcsQuery = createQuery(() =>
    optionalSessionVcsQueryOptions(
      client,
      vcsRequested && revision && target ? { revision, rowId: target.reportRowId } : undefined,
      { browser: typeof globalThis.location !== 'undefined' },
    ),
  );
  // Keep observing the query across a closed panel or an Overview selection without a page query.
  const navigation = $derived.by(() => {
    const { data, isFetching } = neighborsQuery;
    if (!selection?.query) {
      return;
    }
    const neighbors = data?.ok ? data.data : undefined;
    return {
      loading: isFetching,
      next: neighbors?.next ?? null,
      previous: neighbors?.previous ?? null,
      total: selection.total ?? rows.length,
    };
  });
  const snapshot = $derived<SessionDetailControllerSnapshot>({
    analysisError: detailQuery.error ? classifySessionAnalysisError(detailQuery.error) : null,
    analysisLoading: detailQuery.isFetching,
    analysisOpen,
    analysisResponse: detailQuery.data ?? null,
    navigation,
    revision: revision ?? null,
    row: selection?.row ?? null,
    target: target ?? null,
    vcsResolution:
      vcsQuery.error === null ? (vcsQuery.data ?? null) : { reason: 'resolver-unavailable', status: 'unavailable' },
    vcsResolving: vcsQuery.isFetching,
  });

  const drawerLoader = createLazyModuleLoader({
    importModule: () => import('./session-detail-members-query-slot.svelte'),
    onFailureChange: (failed) => {
      // Keep the failed surface mounted while a retry runs so its button retains focus.
      if (failed) {
        drawerLoadFailed = true;
      }
    },
    onLoaded: (module) => {
      drawerModule = module;
    },
  });
  const recovery = createSessionDetailRecovery(detailQuery, drawerLoader, () =>
    Boolean(analysisOpen && revision && target),
  );

  const navigate = (delta: -1 | 1): void => {
    if (drawerClosing) {
      return;
    }
    const current = selection;
    if (!current) {
      return;
    }
    if (current.query) {
      const neighbor = delta > 0 ? navigation?.next : navigation?.previous;
      if (neighbor) {
        const { target: _target, ...preserved } = current;
        onSelectionChange({ ...preserved, row: neighbor });
      }
      return;
    }
    const index = rows.findIndex((row) => row.rowId === current.row.rowId);
    if (index < 0) {
      return;
    }
    const next = rows[index + delta];
    if (next) {
      onSelectionChange({ ...current, row: next, target: sessionAnalysisTargetForOverviewRow(next) });
    }
  };

  const controller: SessionDetailController = {
    close: () => onSelectionChange(null),
    current: () => snapshot,
    dispose: () => undefined,
    handleKeyDown: (event) => {
      // A component that already answered the key (the rounds rail's arrows) opts out.
      if (drawerClosing || !snapshot.row || event.defaultPrevented) {
        return;
      }
      if (escapeBelongsToActiveOverlay(event)) {
        return;
      }
      const targetElement = event.target;
      const tagName: unknown = targetElement ? Reflect.get(targetElement, 'tagName') : undefined;
      const editable: unknown = targetElement ? Reflect.get(targetElement, 'isContentEditable') : undefined;
      if ((typeof tagName === 'string' && interactiveElementTagPattern.test(tagName)) || editable === true) {
        return;
      }
      const command = drawerCommandForKey(event.key);
      if (command === 'close') {
        onSelectionChange(null);
      } else if (command === 'next') {
        event.preventDefault();
        navigate(1);
      } else if (command === 'previous') {
        event.preventDefault();
        navigate(-1);
      }
    },
    navigate,
    resolveVcs: async () => {
      vcsRequested = true;
      await tick();
      await vcsQuery.refetch();
    },
    recoverRegion: recovery.recoverRegion,
    retryAnalysis: recovery.retryAnalysis,
    select: (nextSelection) => onSelectionChange(nextSelection),
    subscribe: (listener) => {
      listener(snapshot);
      return () => undefined;
    },
    toggleAnalysis: async () => {
      analysisOpen = !analysisOpen;
      if (analysisOpen) {
        await tick();
        await detailQuery.refetch();
      }
    },
  };

  $effect(() => {
    const identity = identityFor(selection);
    if (identity === selectedIdentity) {
      return;
    }
    selectedIdentity = identity;
    analysisOpen = true;
    vcsRequested = false;
    if (selection && !drawerModule) {
      drawerLoader.start();
    }
  });

  onMount(() => {
    const keydown = (event: KeyboardEvent): void => controller.handleKeyDown(event);
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  });
</script>

<div data-selected-row-id={selection?.row.rowId} data-session-detail-slot>
  {#if drawerModule}
    {@const SessionDrawer = drawerModule.default}
    <SessionDrawer
      {...campaignLabelSlot === undefined ? {} : { campaignLabelSlot }}
      {...campaignSlot === undefined ? {} : { campaignSlot }}
      {client}
      {controller}
      {memberRows}
      onClosingChange={handleClosingChange}
      {...onFieldFilter === undefined ? {} : { onFieldFilter }}
      {...onSelectMember === undefined ? {} : { onSelectMember }}
      {queryClient}
      {rows}
      {snapshot}
    />
  {:else if selection?.row && drawerLoadFailed}
    <SessionDetailChunkRetry onRetry={recovery.retryChunk} />
  {/if}
</div>
