import { prepareFocusedBreakdown, prepareFocusedOverview } from '@ai-usage/report-core/focused-report-query';
import {
  type CampaignLabelOverrideMutation,
  type CampaignLabelOverridesResult,
  type FocusedBreakdownRequest,
  type FocusedBreakdownResult,
  type FocusedOverviewRequest,
  type FocusedOverviewResult,
  type FocusedReportServerResult,
  type FocusedRevisionRequest,
  type FocusedSupportResult,
  type ProviderQuotaHistoryRequest,
  type ProviderQuotaHistoryResult,
  parseFocusedBreakdownServerResult,
  parseFocusedOverviewServerResult,
  parseFocusedSupportServerResult,
  type ReportActivityRangeResult,
  type ReportActivitySelection,
  type ReportContractClient,
  type ReportRevisionBootstrapResult,
  type ReportRevisionManifestResult,
  type SaveProjectGroupsInput,
} from '@ai-usage/web-contract/report';

export interface ReportClientCallOptions {
  readonly signal?: AbortSignal;
}

const signalOptions = (options: ReportClientCallOptions | undefined): { readonly signal?: AbortSignal } =>
  options?.signal ? { signal: options.signal } : {};

export interface ReportClient {
  readonly getCampaignLabelOverrides: (options?: ReportClientCallOptions) => Promise<CampaignLabelOverridesResult>;
  readonly getFocusedReportBreakdown: (
    input: FocusedBreakdownRequest,
    options?: ReportClientCallOptions,
  ) => Promise<FocusedReportServerResult<FocusedBreakdownResult>>;
  readonly getFocusedReportOverview: (
    input: FocusedOverviewRequest,
    options?: ReportClientCallOptions,
  ) => Promise<FocusedReportServerResult<FocusedOverviewResult>>;
  readonly getFocusedReportSupport: (
    input: FocusedRevisionRequest,
    options?: ReportClientCallOptions,
  ) => Promise<FocusedReportServerResult<FocusedSupportResult>>;
  readonly getProviderQuotaHistory: (
    input: ProviderQuotaHistoryRequest,
    options?: ReportClientCallOptions,
  ) => Promise<ProviderQuotaHistoryResult>;
  readonly getReportActivityRange: (
    selection: ReportActivitySelection,
    options?: ReportClientCallOptions,
  ) => Promise<ReportActivityRangeResult>;
  readonly getReportPerfEnabled: (options?: ReportClientCallOptions) => Promise<boolean>;
  readonly getReportRevisionBootstrap: (options?: ReportClientCallOptions) => Promise<ReportRevisionBootstrapResult>;
  readonly getReportRevisionManifest: (options?: ReportClientCallOptions) => Promise<ReportRevisionManifestResult>;
  readonly saveProjectGroups: (
    input: SaveProjectGroupsInput,
    options?: ReportClientCallOptions,
  ) => Promise<{ readonly accepted: true }>;
  readonly setCampaignLabelOverride: (
    input: CampaignLabelOverrideMutation,
    options?: ReportClientCallOptions,
  ) => Promise<CampaignLabelOverridesResult>;
}

export const createReportClient = (client: ReportContractClient): ReportClient => ({
  getCampaignLabelOverrides: async (options) => await client.campaign.labelOverrides({}, signalOptions(options)),
  getFocusedReportBreakdown: async (input, options) => {
    const { transport } = prepareFocusedBreakdown(input);
    return parseFocusedBreakdownServerResult(
      await client.report.focusedBreakdown(transport, signalOptions(options)),
      transport,
    );
  },
  getFocusedReportOverview: async (input, options) => {
    const { transport } = prepareFocusedOverview(input);
    return parseFocusedOverviewServerResult(
      await client.report.focusedOverview(transport, signalOptions(options)),
      transport,
    );
  },
  getFocusedReportSupport: async (input, options) =>
    parseFocusedSupportServerResult(await client.report.focusedSupport(input, signalOptions(options)), input),
  getProviderQuotaHistory: async (input, options) => await client.quota.history(input, signalOptions(options)),
  getReportActivityRange: async (selection, options) =>
    await client.report.activityRange(selection, signalOptions(options)),
  getReportPerfEnabled: async (options) => await client.runtime.reportPerfEnabled({}, signalOptions(options)),
  getReportRevisionBootstrap: async (options) => await client.report.revisionBootstrap({}, signalOptions(options)),
  getReportRevisionManifest: async (options) => await client.report.revisionManifest({}, signalOptions(options)),
  saveProjectGroups: async (input, options) => await client.projectGroup.save(input, signalOptions(options)),
  setCampaignLabelOverride: async (input, options) =>
    await client.campaign.setLabelOverride(input, signalOptions(options)),
});
