import { applyCampaignLabelOverrideMutation, type CampaignLabelOverride } from '@ai-usage/report-core/campaign-label';
import {
  buildFocusedDateDomain,
  type FocusedReportSupport,
  type FocusedSupportResult,
  focusedRevisionFingerprint,
  parseFocusedRevisionRequest,
  prepareFocusedBreakdown,
  prepareFocusedOverview,
  projectFocusedBreakdown,
  projectFocusedOverview,
  projectFocusedSupport,
} from '@ai-usage/report-core/focused-report-query';
import { parseProviderQuotaHistoryRequest } from '@ai-usage/report-core/provider-quota';
import { parseReportActivitySelection } from '@ai-usage/report-core/report-activity-range';
import type { SerializedRow } from '@ai-usage/report-core/report-data';
import { parseSessionDetailRequest } from '@ai-usage/report-core/session-detail-request';
import { parseSessionLaunchesRequest } from '@ai-usage/report-core/session-launch-query';
import {
  enrichSessionPresentationRow,
  parseSessionLookupRequest,
  prepareSessionCampaignChildren,
  prepareSessionNeighbor,
  prepareSessionQuery,
  projectSessionCampaignChildren,
  projectSessionLookup,
  projectSessionNeighbors,
  projectSessionPage,
  type SessionPresentationRow,
  type SessionQueryServerResult,
  sessionLookupFingerprint,
} from '@ai-usage/report-core/session-query';
import { parseSessionVcsResolveRequest } from '@ai-usage/report-core/session-vcs';
import type { WebContractClient } from '@ai-usage/web-contract';
import type { ReportActivityRangeResult } from '@ai-usage/web-contract/report';
import { type ClientLink, createORPCClient, type InferClientContext, ORPCError } from '@orpc/client';
import {
  parseReportRevision,
  reportManifestRequestFingerprint,
  type WebReportRevisionManifest,
} from '../web-report-payload';
import { projectSyntheticActivityRange } from './synthetic-activity-range';

export type InMemoryReadLeg = 'breakdown' | 'campaign-children' | 'overview' | 'session-page';

export interface InMemoryReportRpcOptions {
  readonly beforeAnswer?: (leg: InMemoryReadLeg) => Promise<void>;
  readonly filterOptions: {
    readonly harness: readonly string[];
    readonly machine: readonly { label: string; value: string }[];
    readonly truncated: boolean;
  };
  readonly machineFreshness?: FocusedSupportResult['machineFreshness'];
  readonly providerRows?: readonly SessionPresentationRow[];
  readonly quotaHistory?: WebContractClient['quota']['history'];
  readonly revision: () => string;
  readonly rows: readonly SerializedRow[];
  readonly support: FocusedReportSupport;
}

// Cancelling a Query must release its caller even when the fixture is still holding other reads.
const withCancellation = async <T>(request: Promise<T>, signal: AbortSignal | undefined): Promise<T> => {
  if (!signal) {
    return await request;
  }
  const cancellation = Promise.withResolvers<never>();
  const abort = () => cancellation.reject(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  try {
    if (signal.aborted) {
      abort();
    }
    const result = await Promise.race([request, cancellation.promise]);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener('abort', abort);
  }
};

const unavailableRevision = 'The requested synthetic report revision is unavailable.';

export const createInMemoryReportRpc = (options: InMemoryReportRpcOptions): WebContractClient => {
  const rows = [...options.rows];
  const support = { ...options.support };
  if (options.machineFreshness) {
    support.machineFreshness = options.machineFreshness;
  }
  const dateDomain = buildFocusedDateDomain(
    rows.map(enrichSessionPresentationRow).flatMap(({ activeTime }) => (activeTime === null ? [] : [activeTime])),
  );
  const bootstrap = (revision: string) =>
    projectFocusedSupport(
      support,
      {
        ...options.filterOptions,
        harness: [...options.filterOptions.harness],
        machine: [...options.filterOptions.machine],
      },
      { revision },
      { dateDomain, providerRows: [...(options.providerRows ?? [])] },
    );
  // Publication changes the current alias only. A drawer may still inspect a previously served revision.
  const served = new Set<string>();
  const currentRevision = () => {
    const revision = parseReportRevision(options.revision());
    served.add(revision);
    return revision;
  };
  const manifest = (): WebReportRevisionManifest => ({
    captureFingerprint: 'e'.repeat(64),
    expiresAt: Date.parse('2030-01-01T00:00:00.000Z'),
    generatedAt: support.generatedAt,
    publishedAt: Date.parse(support.generatedAt),
    revision: currentRevision(),
    rowsBytes: 1,
    supportBytes: 1,
  });
  const activityRange = (input: unknown): ReportActivityRangeResult => {
    const selection = parseReportActivitySelection(input);
    const revision = selection.revision ?? currentRevision();
    if (!served.has(revision)) {
      return { error: { message: unavailableRevision, reason: 'read-failed', tag: 'RevisionUnavailable' }, ok: false };
    }
    return { ok: true, range: projectSyntheticActivityRange(rows, support, selection, revision) };
  };

  let campaignLabelOverrides: CampaignLabelOverride[] = [];
  const link: ClientLink<InferClientContext<WebContractClient>> = {
    async call(path, input, { signal }) {
      signal?.throwIfAborted();
      const exact = async <T extends { requestFingerprint: string; revision: string }>(
        revision: string,
        fingerprint: () => string,
        project: () => T,
        leg?: InMemoryReadLeg,
      ): Promise<SessionQueryServerResult<T>> => {
        if (!served.has(revision)) {
          return {
            error: { message: unavailableRevision, revision, tag: 'RevisionExpired' },
            ok: false,
            requestFingerprint: fingerprint(),
            revision,
          };
        }
        if (leg && options.beforeAnswer) {
          await withCancellation(options.beforeAnswer(leg), signal);
        }
        signal?.throwIfAborted();
        const data = project();
        return { data, ok: true, requestFingerprint: data.requestFingerprint, revision };
      };
      switch (path.join('.')) {
        case 'report.revisionManifest':
          return { manifest: manifest(), ok: true, requestFingerprint: reportManifestRequestFingerprint };
        case 'report.revisionBootstrap': {
          const snapshot = manifest();
          return {
            bootstrap: bootstrap(snapshot.revision),
            manifest: snapshot,
            ok: true,
            requestFingerprint: reportManifestRequestFingerprint,
          };
        }
        case 'report.activityRange':
          return activityRange(input);
        case 'report.focusedSupport': {
          const request = parseFocusedRevisionRequest(input);
          return await exact(
            request.revision,
            () => focusedRevisionFingerprint('support', request),
            () => bootstrap(request.revision),
          );
        }
        case 'report.focusedOverview': {
          const { transport: request, fingerprint } = prepareFocusedOverview(input);
          return await exact(
            request.query.revision,
            () => fingerprint,
            () => projectFocusedOverview(rows, support, request),
            'overview',
          );
        }
        case 'report.focusedBreakdown': {
          const { transport: request, fingerprint } = prepareFocusedBreakdown(input);
          // A linked filter suggestion runs independently of the destination and must not consume its failure.
          const leg = request.partition ? undefined : 'breakdown';
          return await exact(
            request.query.revision,
            () => fingerprint,
            () => projectFocusedBreakdown(rows, support, request),
            leg,
          );
        }
        case 'session.page': {
          const { transport: request, fingerprint } = prepareSessionQuery(input);
          return await exact(
            request.revision,
            () => fingerprint,
            () => projectSessionPage(rows, request, support.timeZone),
            'session-page',
          );
        }
        case 'session.campaignChildren': {
          const { transport: request, fingerprint } = prepareSessionCampaignChildren(input);
          return await exact(
            request.query.revision,
            () => fingerprint,
            () => projectSessionCampaignChildren(rows, request, support.timeZone),
            'campaign-children',
          );
        }
        case 'session.lookup': {
          const request = parseSessionLookupRequest(input);
          return await exact(
            request.revision,
            () => sessionLookupFingerprint(request),
            () => projectSessionLookup(rows, request),
          );
        }
        case 'session.neighbors': {
          const { transport: request, fingerprint } = prepareSessionNeighbor(input);
          return await exact(
            request.query.revision,
            () => fingerprint,
            () => projectSessionNeighbors(rows, request, support.timeZone),
          );
        }
        case 'session.detail': {
          const request = parseSessionDetailRequest(input);
          if (!served.has(request.revision)) {
            return { message: unavailableRevision, reason: 'revision-expired', status: 'unavailable' };
          }
          return { message: 'Synthetic session.', reason: 'unsupported', status: 'unavailable' };
        }
        case 'session.launches':
          parseSessionLaunchesRequest(input);
          // No parent is named: synthetic sessions have no captured launch, which is not the same as none.
          return { incomplete: false, launches: [], parents: [] };
        case 'session.vcs':
          parseSessionVcsResolveRequest(input);
          throw new ORPCError('Unavailable', { message: 'Synthetic sessions have no version-control context.' });
        case 'campaign.labelOverrides':
          return { campaignLabelOverrides: structuredClone(campaignLabelOverrides) };
        case 'campaign.setLabelOverride':
          campaignLabelOverrides = applyCampaignLabelOverrideMutation(campaignLabelOverrides, input);
          return { campaignLabelOverrides: structuredClone(campaignLabelOverrides) };
        case 'runtime.reportPerfEnabled':
          return false;
        case 'quota.history':
          if (options.quotaHistory) {
            return await withCancellation(
              options.quotaHistory(parseProviderQuotaHistoryRequest(input), signal ? { signal } : {}),
              signal,
            );
          }
          throw new ORPCError('ForbiddenDemo', { message: 'Quota history is unavailable in demo mode.' });
        default:
          throw new ORPCError('ForbiddenDemo', { message: 'This operation is unavailable for synthetic data.' });
      }
    },
  };
  return createORPCClient<WebContractClient>(link);
};
