import {
  type CollectionSourceGroup,
  collectionSourceDefinitions,
  type SourceControlEntryView,
} from '@ai-usage/report-core/source-control';
import type { SourceControlClientState } from '../../foundation/source-control-client';
import { presentSourceState } from '../../foundation/source-control-presentation-model';

export const revisionDisplayBounds = { maxInlineLength: 24, prefixLength: 12, suffixLength: 8 } as const;

export interface PendingAriaBusyAttributes {
  readonly 'aria-busy'?: 'true';
}

export const pendingAriaBusyAttributes = (pending: boolean): PendingAriaBusyAttributes =>
  pending ? { 'aria-busy': 'true' } : {};

// Keep the catalogue order stable even when engine snapshots arrive out of order.
export const orderedSources = (state: SourceControlClientState): readonly SourceControlEntryView[] => {
  const byId = new Map(state.snapshot?.sources.map((source) => [source.id, source] as const) ?? []);
  return collectionSourceDefinitions.flatMap((definition) => {
    const source = byId.get(definition.id);
    return source ? [source] : [];
  });
};

export const healthySources = (sources: readonly SourceControlEntryView[]): readonly SourceControlEntryView[] =>
  sources.filter((source) => presentSourceState(source).tone === 'ok');

export const deviationSources = (sources: readonly SourceControlEntryView[]): readonly SourceControlEntryView[] =>
  sources.filter((source) => presentSourceState(source).tone !== 'ok');

export const sourceGroup = (sourceId: SourceControlEntryView['id']): CollectionSourceGroup | undefined =>
  collectionSourceDefinitions.find((definition) => definition.id === sourceId)?.group;

export const sourcesInGroup = (
  sources: readonly SourceControlEntryView[],
  group: CollectionSourceGroup,
): readonly SourceControlEntryView[] => sources.filter((source) => sourceGroup(source.id) === group);

export const sourceCanRun = (source: SourceControlEntryView): boolean =>
  source.policy === 'enabled' &&
  source.availability === 'detected' &&
  !['queued', 'running', 'pausing'].includes(source.lifecycle);

export const sourceMutationDisabledReason = (pending: boolean, available: boolean): string | undefined => {
  if (!available) {
    return 'The usage engine is not available for source commands.';
  }
  if (pending) {
    return 'Another source command is pending.';
  }
};

export const sourceRunDisabledReason = (
  source: SourceControlEntryView,
  pending: boolean,
  available: boolean,
): string | undefined => {
  const mutationReason = sourceMutationDisabledReason(pending, available);
  if (mutationReason) {
    return mutationReason;
  }
  if (source.policy === 'disabled') {
    return 'Enable this source before running it.';
  }
  if (source.availability !== 'detected') {
    return 'Detect a supported input before running this source.';
  }
  if (!sourceCanRun(source)) {
    return 'This source is already queued or running.';
  }
};

export const conciseSourceStatus = (state: SourceControlClientState): string => {
  if (state.commandError) {
    return state.commandError;
  }
  if (state.connection === 'disconnected') {
    return 'Connection interrupted; reconnecting.';
  }
  if (state.connection === 'protocol-mismatch') {
    return 'The usage engine protocol is incompatible.';
  }
  return state.publication ? 'Report published.' : '';
};

export const compactRevision = (revision: string): string =>
  revision.length <= revisionDisplayBounds.maxInlineLength
    ? revision
    : `${revision.slice(0, revisionDisplayBounds.prefixLength)}…${revision.slice(-revisionDisplayBounds.suffixLength)}`;

/** What the Sources page says while it has no snapshot, by the reason it has none. */
export const sourceControlPlaceholder = (state: Pick<SourceControlClientState, 'connection'>): string => {
  if (state.connection === 'protocol-mismatch') {
    return 'The usage engine is incompatible with this web app. Restart both on the same version; this page reconnects by itself.';
  }
  if (state.connection === 'disconnected') {
    return 'The usage engine is unreachable. Reconnecting…';
  }
  return 'Connecting to the source control plane…';
};
