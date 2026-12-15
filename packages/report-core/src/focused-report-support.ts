import {
  type FocusedFilterOption,
  type FocusedMachineFreshness,
  type FocusedMachineFreshnessEntry,
  type FocusedReportSupport,
  type FocusedRevisionRequest,
  type FocusedSupportProjectionOptions,
  type FocusedSupportResult,
  MAX_SUPPORT_ITEMS,
} from './focused-report-model';
import { focusedRevisionFingerprint, parseFocusedRevisionRequest } from './focused-report-requests';
import { parseProviderStatusDataset } from './provider-status';
import { MAX_SERVED_BOOTSTRAP_BYTES } from './report-budgets';
import type { SessionPresentationRow } from './session-query';

const fitFreshnessMachines = (
  machines: readonly FocusedMachineFreshnessEntry[],
  accepted: FocusedMachineFreshnessEntry[],
  fits: () => boolean,
): boolean => {
  if (!fits()) {
    return false;
  }
  for (const machine of machines.slice(0, MAX_SUPPORT_ITEMS)) {
    accepted.push(machine);
    if (!fits()) {
      accepted.pop();
    }
  }
  return machines.length === 0 || accepted.length > 0;
};

export const projectFocusedSupport = (
  support: FocusedReportSupport,
  filterOptions: FocusedSupportResult['filterOptions'],
  input: FocusedRevisionRequest,
  options: FocusedSupportProjectionOptions = {},
): FocusedSupportResult => {
  const request = parseFocusedRevisionRequest(input);
  const { dateDomain = null, providerRows = [], sourceOmissions = {} } = options;
  const providerStatus =
    parseProviderStatusDataset(support.datasets?.providerStatus) ??
    parseProviderStatusDataset(support.facets?.providerStatus);
  const textEncoder = new TextEncoder();
  const fitsTextBudget = (value: string | null, maximumBytes: number): boolean =>
    value === null || textEncoder.encode(value).byteLength <= maximumBytes;
  const project = fitsTextBudget(support.filters.project, 4096) ? support.filters.project : null;
  const since = fitsTextBudget(support.filters.since, 256) ? support.filters.since : null;
  const acceptedHarnesses: string[] = [];
  const acceptedMachines: FocusedFilterOption[] = [];
  const acceptedProviderRows: SessionPresentationRow[] = [];
  const acceptedProviderStatuses: NonNullable<typeof providerStatus>['providers'] = [];
  const acceptedWarnings: NonNullable<FocusedReportSupport['warnings']> = [];
  const sourceMachineFreshness: FocusedMachineFreshness = support.machineFreshness ?? {
    kind: 'unavailable',
    observedAt: support.generatedAt,
    omittedMachines: 0,
    reason: 'not-captured',
    skippedRows: 0,
  };
  const acceptedFreshnessMachines: FocusedMachineFreshnessEntry[] = [];
  let availableFreshnessFitsBudget = true;
  const projectedMachineFreshness = (): FocusedMachineFreshness => {
    if (sourceMachineFreshness.kind === 'unavailable') {
      return sourceMachineFreshness;
    }
    const omittedMachines =
      sourceMachineFreshness.omittedMachines +
      sourceMachineFreshness.machines.length -
      acceptedFreshnessMachines.length;
    if (!availableFreshnessFitsBudget) {
      return {
        kind: 'unavailable',
        observedAt: sourceMachineFreshness.observedAt,
        omittedMachines,
        reason: 'bootstrap-budget',
        skippedRows: sourceMachineFreshness.skippedRows,
      };
    }
    return {
      kind: 'available',
      machines: acceptedFreshnessMachines,
      observedAt: sourceMachineFreshness.observedAt,
      omittedMachines,
      skippedRows: sourceMachineFreshness.skippedRows,
    };
  };
  const truncation: FocusedSupportResult['truncation'] = {
    filterProjectOmitted: project === support.filters.project ? 0 : 1,
    filterSinceOmitted: since === support.filters.since ? 0 : 1,
    harnessOptionsOmitted:
      (sourceOmissions.harnessOptionsOmitted ?? 0) + Math.max(0, filterOptions.harness.length - MAX_SUPPORT_ITEMS),
    machineOptionsOmitted:
      (sourceOmissions.machineOptionsOmitted ?? 0) + Math.max(0, filterOptions.machine.length - MAX_SUPPORT_ITEMS),
    providerRowsOmitted:
      (sourceOmissions.providerRowsOmitted ?? 0) + Math.max(0, providerRows.length - MAX_SUPPORT_ITEMS),
    providerStatusesOmitted: providerStatus?.providers.length ?? 0,
    warningsOmitted: support.warnings?.length ?? 0,
  };

  const createResult = (): FocusedSupportResult => ({
    dateDomain,
    filterOptions: {
      harness: acceptedHarnesses,
      machine: acceptedMachines,
      truncated:
        filterOptions.truncated ||
        truncation.harnessOptionsOmitted > 0 ||
        truncation.machineOptionsOmitted > 0 ||
        truncation.providerRowsOmitted > 0,
    },
    machineFreshness: projectedMachineFreshness(),
    providerRows: acceptedProviderRows,
    requestFingerprint: focusedRevisionFingerprint('support', request),
    revision: request.revision,
    support: {
      analytics: {
        ...support.analytics,
        byHarness: [],
        byModel: [],
        byProvider: [],
      },
      filters: { ...support.filters, project, since },
      generatedAt: support.generatedAt,
      omittedRows: support.omittedRows,
      timeZone: support.timeZone,
      ...(providerStatus === null
        ? {}
        : { datasets: { providerStatus: { ...providerStatus, providers: acceptedProviderStatuses } } }),
      ...(support.warnings === undefined ? {} : { warnings: acceptedWarnings }),
    },
    truncation,
  });
  const resultFitsBudget = (): boolean =>
    textEncoder.encode(JSON.stringify(createResult())).byteLength <= MAX_SERVED_BOOTSTRAP_BYTES;

  if (sourceMachineFreshness.kind === 'available') {
    availableFreshnessFitsBudget = fitFreshnessMachines(
      sourceMachineFreshness.machines,
      acceptedFreshnessMachines,
      resultFitsBudget,
    );
  }

  // Keep the omission counts current while evaluating the byte size of each candidate.
  const admit = <T>(
    items: readonly T[],
    accepted: T[],
    omitted:
      | 'harnessOptionsOmitted'
      | 'machineOptionsOmitted'
      | 'providerRowsOmitted'
      | 'providerStatusesOmitted'
      | 'warningsOmitted',
  ) => {
    for (const item of items.slice(0, MAX_SUPPORT_ITEMS)) {
      accepted.push(item);
      // Statuses and warnings start fully omitted. Options only count excess items until admission fails.
      if (omitted === 'providerStatusesOmitted' || omitted === 'warningsOmitted') {
        truncation[omitted] -= 1;
      }
      if (!resultFitsBudget()) {
        accepted.pop();
        truncation[omitted] += 1;
      }
    }
  };
  admit(filterOptions.harness, acceptedHarnesses, 'harnessOptionsOmitted');
  admit(filterOptions.machine, acceptedMachines, 'machineOptionsOmitted');
  admit(providerRows, acceptedProviderRows, 'providerRowsOmitted');
  admit(providerStatus?.providers ?? [], acceptedProviderStatuses, 'providerStatusesOmitted');
  admit(support.warnings ?? [], acceptedWarnings, 'warningsOmitted');
  const result = createResult();
  if (textEncoder.encode(JSON.stringify(result)).byteLength > MAX_SERVED_BOOTSTRAP_BYTES) {
    throw new Error('The fixed focused bootstrap fields exceed the served bootstrap byte budget');
  }
  return result;
};
