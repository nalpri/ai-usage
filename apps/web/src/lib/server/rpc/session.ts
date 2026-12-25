import { parseSessionDetailResponse } from '@ai-usage/report-core/session-detail';
import { parseSessionLaunchesResult, type SessionLaunchesRequest } from '@ai-usage/report-core/session-launch-query';
import {
  parseSessionCampaignChildrenServerResult,
  parseSessionLookupServerResult,
  parseSessionNeighborServerResult,
  parseSessionPageServerResult,
} from '@ai-usage/report-core/session-query';
import { parseSessionVcsResolveResponse } from '@ai-usage/report-core/session-vcs';
import {
  type SessionCampaignChildrenRequest,
  type SessionDetailRequest,
  type SessionLookupRequest,
  type SessionNeighborRequest,
  type SessionQueryRequest,
  type SessionQueryServerResult,
  type SessionVcsResolveRequest,
  sessionContract,
} from '@ai-usage/web-contract/session';
import { implement } from '@orpc/server';

export type SessionRevisionQueryKind = 'campaign-children' | 'neighbors' | 'session-lookup' | 'sessions';

interface SessionRevisionQueryInputByKind {
  'campaign-children': SessionCampaignChildrenRequest;
  neighbors: SessionNeighborRequest;
  'session-lookup': SessionLookupRequest;
  sessions: SessionQueryRequest;
}

export interface SessionRpcDependencies {
  readonly getDetail: (request: SessionDetailRequest, signal: AbortSignal | undefined) => Promise<unknown>;
  readonly readLaunches: (request: SessionLaunchesRequest, signal: AbortSignal | undefined) => Promise<unknown>;
  readonly resolveVcs: (request: SessionVcsResolveRequest, signal: AbortSignal | undefined) => Promise<unknown>;
  readonly runRevisionQuery: <Kind extends SessionRevisionQueryKind>(
    kind: Kind,
    request: SessionRevisionQueryInputByKind[Kind],
    signal: AbortSignal | undefined,
  ) => Promise<unknown>;
}

interface ExactQueryErrorFactories {
  readonly incompatibleStore: (cause: unknown) => Error;
}

const throwIfAborted = (signal: AbortSignal | undefined): void => {
  signal?.throwIfAborted();
};

const rethrowCancellation = (error: unknown, signal: AbortSignal | undefined): void => {
  throwIfAborted(signal);
  if (error instanceof DOMException && error.name === 'AbortError') {
    throw error;
  }
};

const runExactQuery = async <Request, Result>(
  request: Request,
  signal: AbortSignal | undefined,
  execute: (request: Request, signal: AbortSignal | undefined) => Promise<unknown>,
  parse: (value: unknown, request: Request) => SessionQueryServerResult<Result>,
  errors: ExactQueryErrorFactories,
): Promise<SessionQueryServerResult<Result>> => {
  throwIfAborted(signal);
  try {
    const value = await execute(request, signal);
    throwIfAborted(signal);
    return parse(value, request);
  } catch (error) {
    rethrowCancellation(error, signal);
    throw errors.incompatibleStore(error);
  }
};

const runLocalRead = async <Request, Response>(
  request: Request,
  signal: AbortSignal | undefined,
  execute: (request: Request, signal: AbortSignal | undefined) => Promise<unknown>,
  parse: (value: unknown) => Response,
  unavailable: (cause: unknown) => Error,
): Promise<Response> => {
  throwIfAborted(signal);
  try {
    const value = await execute(request, signal);
    throwIfAborted(signal);
    return parse(value);
  } catch (error) {
    rethrowCancellation(error, signal);
    throw unavailable(error);
  }
};

export const createSessionRpcRouter = (dependencies: SessionRpcDependencies) => {
  const session = implement(sessionContract);

  return {
    campaignChildren: session.campaignChildren.handler(
      async ({ errors, input, signal }) =>
        await runExactQuery(
          input,
          signal,
          (request, requestSignal) => dependencies.runRevisionQuery('campaign-children', request, requestSignal),
          parseSessionCampaignChildrenServerResult,
          {
            incompatibleStore: (cause) =>
              errors.IncompatibleStore({
                cause,
                data: { reason: 'incompatible-store' },
                message: 'The exact Session campaign query is unavailable for this report store.',
              }),
          },
        ),
    ),
    detail: session.detail.handler(
      async ({ errors, input, signal }) =>
        await runLocalRead(input, signal, dependencies.getDetail, parseSessionDetailResponse, (cause) =>
          errors.Unavailable({
            cause,
            data: { reason: 'session-detail-unavailable' },
            message: 'Session detail could not be read safely.',
          }),
        ),
    ),
    launches: session.launches.handler(
      async ({ errors, input, signal }) =>
        await runLocalRead(input, signal, dependencies.readLaunches, parseSessionLaunchesResult, (cause) =>
          errors.Unavailable({
            cause,
            data: { reason: 'session-launches-unavailable' },
            message: 'Recorded launch times could not be read safely.',
          }),
        ),
    ),
    lookup: session.lookup.handler(
      async ({ errors, input, signal }) =>
        await runExactQuery(
          input,
          signal,
          (request, requestSignal) => dependencies.runRevisionQuery('session-lookup', request, requestSignal),
          parseSessionLookupServerResult,
          {
            incompatibleStore: (cause) =>
              errors.IncompatibleStore({
                cause,
                data: { reason: 'incompatible-store' },
                message: 'The exact Session lookup is unavailable for this report store.',
              }),
          },
        ),
    ),
    neighbors: session.neighbors.handler(
      async ({ errors, input, signal }) =>
        await runExactQuery(
          input,
          signal,
          (request, requestSignal) => dependencies.runRevisionQuery('neighbors', request, requestSignal),
          parseSessionNeighborServerResult,
          {
            incompatibleStore: (cause) =>
              errors.IncompatibleStore({
                cause,
                data: { reason: 'incompatible-store' },
                message: 'The exact Session neighbor query is unavailable for this report store.',
              }),
          },
        ),
    ),
    page: session.page.handler(
      async ({ errors, input, signal }) =>
        await runExactQuery(
          input,
          signal,
          (request, requestSignal) => dependencies.runRevisionQuery('sessions', request, requestSignal),
          parseSessionPageServerResult,
          {
            incompatibleStore: (cause) =>
              errors.IncompatibleStore({
                cause,
                data: { reason: 'incompatible-store' },
                message: 'The exact Session page is unavailable for this report store.',
              }),
          },
        ),
    ),
    vcs: session.vcs.handler(
      async ({ errors, input, signal }) =>
        await runLocalRead(input, signal, dependencies.resolveVcs, parseSessionVcsResolveResponse, (cause) =>
          errors.Unavailable({
            cause,
            data: { reason: 'session-vcs-unavailable' },
            message: 'Session version-control context could not be resolved safely.',
          }),
        ),
    ),
  };
};
