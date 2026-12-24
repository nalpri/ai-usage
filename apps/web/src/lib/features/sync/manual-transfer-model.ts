import type { UsageMachine } from '@ai-usage/report-core/snapshot';
import type { UsageEngineMergePreviewOutput } from '@ai-usage/usage-engine-control';
import type { UsageMachineFleetItem } from '@ai-usage/usage-store/reader';
import {
  MACHINE_FLEET_FRESHNESS_WINDOW_DAYS,
  machineFreshnessIsStale,
} from '../../foundation/machine-freshness-presentation';
import { fmtAge } from '../../foundation/presentation/format';
import type { SourceControlConnectionState } from '../../foundation/source-control-client';
import { MANUAL_TRANSFER_EXPORT_ACTION } from './manual-transfer-contract';

export {
  MACHINE_FLEET_STALE_AFTER_MS,
  type MachineFreshnessObservation,
  type MachineFreshnessSnapshot,
  type MachineLabelPresentation,
  machineFreshnessSnapshotFromFocused,
  machineFreshnessStatusLabel,
  machineLabelPresentation,
  machineLabelPresentationForSnapshot,
} from '../../foundation/machine-freshness-presentation';

export const INVALID_STORED_ROWS_EXPLANATION = 'Rows failed stored-row validation; details were not retained.';

export const invalidStoredRowsSummary = (skippedRows: number): string =>
  `${skippedRows.toLocaleString()} invalid stored ${skippedRows === 1 ? 'row was' : 'rows were'} excluded from fleet metadata.`;

const FRESH_MACHINE_LABEL = 'Fresh';

export const syncMachineFreshnessLabel = (machine: Pick<SyncFleetMachineView, 'current' | 'stale'>): string => {
  if (!machine.stale) {
    return FRESH_MACHINE_LABEL;
  }
  return machine.current ? 'Needs collection' : 'Stale';
};

export interface MachineCollectionGuidance {
  readonly description: string;
  readonly steps: readonly string[];
  readonly summary: string;
}

// A peer reaches this store only as a merge file: `/sync` imports nothing else, and only the export
// action on that machine's Sync page writes one (a CLI usage snapshot is refused). The export reads
// that machine's store without collecting, so the steps wait for its own card to read fresh first.
export const STALE_MACHINE_COLLECTION_GUIDANCE: MachineCollectionGuidance = {
  description: `This machine is outside the ${MACHINE_FLEET_FRESHNESS_WINDOW_DAYS}-day freshness window. Bring its stored usage here as a merge file:`,
  steps: [
    `On that machine, open Sync and wait until its card shows ${FRESH_MACHINE_LABEL}.`,
    `Choose ${MANUAL_TRANSFER_EXPORT_ACTION}.`,
    'Copy the downloaded merge file to this machine and import it here.',
  ],
  summary: 'Import a merge file from that machine',
};

// The current machine is collected, never imported: its own export would be refused as a self-merge.
export const CURRENT_MACHINE_COLLECTION_GUIDANCE: MachineCollectionGuidance = {
  description: `This machine has not been observed within the ${MACHINE_FLEET_FRESHNESS_WINDOW_DAYS}-day freshness window. Its usage is collected from local history here:`,
  steps: ['Open Sources.', 'Choose Run all enabled.'],
  summary: 'Collect this machine',
};

export const collectionGuidanceFor = (machine: Pick<SyncFleetMachineView, 'current'>): MachineCollectionGuidance =>
  machine.current ? CURRENT_MACHINE_COLLECTION_GUIDANCE : STALE_MACHINE_COLLECTION_GUIDANCE;

export interface SyncFleetMachineView {
  current: boolean;
  hasLocalObservedRows: boolean;
  hasPortableRows: boolean;
  id: string;
  label: string;
  lastSeenAt: string | null;
  newestSessionAt: string | null;
  sessionCount: number;
  stale: boolean;
}

export const formatManualImportSummary = (result: UsageEngineMergePreviewOutput): string => {
  const changed = result.result.inserted + result.result.updated + result.result.superseded + result.result.deleted;
  return `Imported usage: ${changed.toLocaleString()} changed, ${result.result.unchanged.toLocaleString()} unchanged.`;
};

/**
 * Before confirmation, names the updated rows the merge brings back to active (ADR 0089 "Known limit"):
 * an older bundle merged after a newer one undoes its retirements. `null` when there are none.
 */
export const mergeReactivationNotice = (reactivated: number): string | null => {
  if (reactivated === 0) {
    return null;
  }
  const become =
    reactivated === 1 ? 'was retired or superseded here and becomes' : 'were retired or superseded here and become';
  return `${reactivated.toLocaleString()} of the updated rows ${become} active again. If this bundle is older than one you already merged, cancel.`;
};

export interface ManualTransferMutationAvailability {
  readonly available: boolean;
  readonly message: string | null;
}

/** What goes on without the engine. A server that takes in no files says so in its own place. */
const remaining = (importsFiles: boolean, when = ''): string =>
  importsFiles
    ? `Imports are disabled${when}; exports and stored fleet reads remain available.`
    : 'Exports and stored fleet reads remain available.';

export const manualTransferMutationAvailability = (
  connection: SourceControlConnectionState,
  importsFiles = true,
): ManualTransferMutationAvailability => {
  if (connection === 'live') {
    return { available: true, message: null };
  }
  if (connection === 'protocol-mismatch') {
    return {
      available: false,
      message: `This usage engine version is incompatible. ${remaining(importsFiles)}`,
    };
  }
  if (connection === 'disconnected') {
    return {
      available: false,
      message: `The usage engine is disconnected. ${remaining(importsFiles, ' while reconnecting')}`,
    };
  }
  return {
    available: false,
    message: `Connecting to the usage engine. ${remaining(importsFiles)}`,
  };
};

export const buildSyncFleetMachineViews = (
  currentMachine: UsageMachine,
  machines: readonly UsageMachineFleetItem[],
  now = Date.now(),
): SyncFleetMachineView[] => {
  const views: SyncFleetMachineView[] = machines.map((machine) => ({
    ...machine,
    current: machine.id === currentMachine.id,
    stale: machineFreshnessIsStale(machine.lastSeenAt, now),
  }));
  if (!views.some((machine) => machine.current)) {
    views.push({
      current: true,
      hasLocalObservedRows: false,
      hasPortableRows: false,
      id: currentMachine.id,
      label: currentMachine.label,
      lastSeenAt: null,
      newestSessionAt: null,
      sessionCount: 0,
      stale: true,
    });
  }
  return views.sort(
    (left, right) => Number(right.current) - Number(left.current) || left.label.localeCompare(right.label),
  );
};

export const formatFleetAge = (timestamp: string | null, now = Date.now()): string => {
  if (timestamp === null) {
    return 'No activity recorded';
  }
  const observedAt = Date.parse(timestamp);
  if (!Number.isFinite(observedAt)) {
    return 'Unknown';
  }
  return fmtAge(now - observedAt);
};
