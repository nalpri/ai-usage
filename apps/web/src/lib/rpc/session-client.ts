import { parseSessionDetailRequest, SessionDetailValidationError } from '@ai-usage/report-core/session-detail-request';
import {
  parseSessionLookupRequest,
  parseSessionLookupServerResult,
  prepareSessionCampaignChildren,
  prepareSessionNeighbor,
  prepareSessionQuery,
} from '@ai-usage/report-core/session-query';
import { parseSessionVcsResolveRequest, parseSessionVcsResolveResponse } from '@ai-usage/report-core/session-vcs';
import type {
  SessionCampaignChildrenRequest,
  SessionCampaignChildrenResult,
  SessionContractClient,
  SessionDetailRequest,
  SessionDetailResponse,
  SessionLookupRequest,
  SessionLookupResult,
  SessionNeighborRequest,
  SessionNeighborResult,
  SessionPageResult,
  SessionQueryRequest,
  SessionQueryServerResult,
  SessionVcsResolveRequest,
  SessionVcsResolveResponse,
} from '@ai-usage/web-contract/session';

export type SessionRpcTransport = Pick<
  SessionContractClient,
  'campaignChildren' | 'detail' | 'lookup' | 'neighbors' | 'page' | 'vcs'
>;

interface SessionCallOptions {
  readonly signal?: AbortSignal;
}

const signalOptions = (signal: AbortSignal | undefined): SessionCallOptions => (signal === undefined ? {} : { signal });

export interface SessionClientAdapter {
  campaignChildren: (
    input: SessionCampaignChildrenRequest,
    signal?: AbortSignal,
  ) => Promise<SessionQueryServerResult<SessionCampaignChildrenResult>>;
  detail: (input: SessionDetailRequest, signal?: AbortSignal) => Promise<SessionDetailResponse>;
  lookup: (input: SessionLookupRequest, signal?: AbortSignal) => Promise<SessionQueryServerResult<SessionLookupResult>>;
  neighbors: (
    input: SessionNeighborRequest,
    signal?: AbortSignal,
  ) => Promise<SessionQueryServerResult<SessionNeighborResult>>;
  page: (input: SessionQueryRequest, signal?: AbortSignal) => Promise<SessionQueryServerResult<SessionPageResult>>;
  vcs: (input: SessionVcsResolveRequest, signal?: AbortSignal) => Promise<SessionVcsResolveResponse>;
}

export const createSessionClientAdapter = (transport: SessionRpcTransport): SessionClientAdapter => ({
  campaignChildren: async (input, signal) => {
    const prepared = prepareSessionCampaignChildren(input);
    const response = await transport.campaignChildren(prepared.transport, signalOptions(signal));
    return prepared.validateServerResult(response);
  },
  detail: async (input, signal) => {
    const request = parseSessionDetailRequest(input);
    const [{ parseSessionDetailResponse }, rawResponse] = await Promise.all([
      import('@ai-usage/report-core/session-detail'),
      transport.detail(request, signalOptions(signal)),
    ]);
    const response = parseSessionDetailResponse(rawResponse);
    if (response.status === 'available' && response.revision !== request.revision) {
      throw new SessionDetailValidationError('Session detail response does not match its requested revision');
    }
    return response;
  },
  lookup: async (input, signal) => {
    const request = parseSessionLookupRequest(input);
    const response = await transport.lookup(request, signalOptions(signal));
    return parseSessionLookupServerResult(response, request);
  },
  neighbors: async (input, signal) => {
    const prepared = prepareSessionNeighbor(input);
    const response = await transport.neighbors(prepared.transport, signalOptions(signal));
    return prepared.validateServerResult(response);
  },
  page: async (input, signal) => {
    const prepared = prepareSessionQuery(input);
    const response = await transport.page(prepared.transport, signalOptions(signal));
    return prepared.validateServerResult(response);
  },
  vcs: async (input, signal) => {
    const request = parseSessionVcsResolveRequest(input);
    return parseSessionVcsResolveResponse(await transport.vcs(request, signalOptions(signal)));
  },
});
