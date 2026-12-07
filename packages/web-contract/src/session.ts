import { contractSchema } from '@ai-usage/report-core/schema-boundary';
import { parseSessionDetailRequest, parseSessionDetailResponse } from '@ai-usage/report-core/session-detail';
import {
  parseSessionCampaignChildrenRequest,
  parseSessionLookupRequest,
  parseSessionNeighborRequest,
  parseSessionQueryRequest,
  type SessionCampaignChildrenResult,
  type SessionLookupResult,
  type SessionNeighborResult,
  type SessionPageResult,
} from '@ai-usage/report-core/session-query';
import { parseSessionVcsResolveRequest, parseSessionVcsResolveResponse } from '@ai-usage/report-core/session-vcs';
import type { ContractRouterClient } from '@orpc/contract';
import * as Schema from 'effect/Schema';
import { publicErrorMap } from './errors';
import { rpcProcedure } from './rpc-procedure';
import { isJsonWireValue, jsonWire, handParserContract as parserSchema } from './schema-conventions';

const exactSessionErrors = {
  ForbiddenDemo: publicErrorMap.ForbiddenDemo,
  IncompatibleStore: publicErrorMap.IncompatibleStore,
  InvalidInput: publicErrorMap.InvalidInput,
  RevisionExpired: publicErrorMap.RevisionExpired,
} as const;

const localSessionErrors = {
  Forbidden: publicErrorMap.Forbidden,
  ForbiddenDemo: publicErrorMap.ForbiddenDemo,
  InvalidInput: publicErrorMap.InvalidInput,
  Unavailable: publicErrorMap.Unavailable,
} as const;

export const sessionQueryRequestSchema = parserSchema(
  parseSessionQueryRequest,
  'Expected an exact bounded Session page request.',
);
export const sessionCampaignChildrenRequestSchema = parserSchema(
  parseSessionCampaignChildrenRequest,
  'Expected an exact bounded Session campaign-children request.',
);
export const sessionNeighborRequestSchema = parserSchema(
  parseSessionNeighborRequest,
  'Expected an exact bounded Session neighbor request.',
);
export const sessionLookupRequestSchema = parserSchema(
  parseSessionLookupRequest,
  'Expected an exact bounded Session lookup request.',
);
export const sessionDetailRequestSchema = parserSchema(
  parseSessionDetailRequest,
  'Expected an exact bounded Session detail request.',
);
export const sessionVcsResolveRequestSchema = parserSchema(
  parseSessionVcsResolveRequest,
  'Expected an exact bounded Session VCS request.',
);

const sessionQueryDataSchema = <Output>() =>
  Schema.declare((input: unknown): input is Output => isJsonWireValue(input), {
    message: 'Expected finite JSON Session query data without files, streams, dates, class instances, or accessors.',
  });

// Envelope-only on purpose: the browser parses the data structure (plan 148 packet D1 changes this).
const sessionQueryOutputSchema = <Output>() =>
  contractSchema(
    jsonWire(
      Schema.Union([
        Schema.Struct({
          data: sessionQueryDataSchema<Output>(),
          ok: Schema.Literal(true),
          requestFingerprint: Schema.String,
          revision: Schema.String,
        }),
        Schema.Struct({
          error: Schema.Struct({
            message: Schema.String.check(Schema.isMinLength(1, { message: 'Session query errors must not be empty.' })),
            revision: Schema.String,
            tag: Schema.Literals(['QueryFailed', 'RevisionExpired']),
          }),
          ok: Schema.Literal(false),
          requestFingerprint: Schema.String,
          revision: Schema.String,
        }),
      ]),
    ),
  );

export const sessionPageOutputSchema = sessionQueryOutputSchema<SessionPageResult>();
export const sessionCampaignChildrenOutputSchema = sessionQueryOutputSchema<SessionCampaignChildrenResult>();
export const sessionNeighborOutputSchema = sessionQueryOutputSchema<SessionNeighborResult>();
export const sessionLookupOutputSchema = sessionQueryOutputSchema<SessionLookupResult>();
export const sessionDetailResponseSchema = parserSchema(
  parseSessionDetailResponse,
  'Expected an exact bounded Session detail response.',
);
export const sessionVcsResolveResponseSchema = parserSchema(
  parseSessionVcsResolveResponse,
  'Expected an exact bounded Session VCS response.',
);

export const sessionContract = {
  campaignChildren: rpcProcedure({
    errors: exactSessionErrors,
    method: 'POST',
    path: '/session/campaign-children',
    requestSize: 'bounded-rpc-json',
    responseSize: 'bounded-json',
    transport: 'query',
  })
    .input(sessionCampaignChildrenRequestSchema)
    .output(sessionCampaignChildrenOutputSchema),
  detail: rpcProcedure({
    errors: localSessionErrors,
    method: 'POST',
    path: '/session/detail',
    requestSize: 'bounded-rpc-json',
    responseSize: 'bounded-json',
    transport: 'query',
  })
    .input(sessionDetailRequestSchema)
    .output(sessionDetailResponseSchema),
  lookup: rpcProcedure({
    errors: exactSessionErrors,
    method: 'POST',
    path: '/session/lookup',
    requestSize: 'bounded-rpc-json',
    responseSize: 'bounded-json',
    transport: 'query',
  })
    .input(sessionLookupRequestSchema)
    .output(sessionLookupOutputSchema),
  neighbors: rpcProcedure({
    errors: exactSessionErrors,
    method: 'POST',
    path: '/session/neighbors',
    requestSize: 'bounded-rpc-json',
    responseSize: 'bounded-json',
    transport: 'query',
  })
    .input(sessionNeighborRequestSchema)
    .output(sessionNeighborOutputSchema),
  page: rpcProcedure({
    errors: exactSessionErrors,
    method: 'POST',
    path: '/session/page',
    requestSize: 'bounded-rpc-json',
    responseSize: 'bounded-json',
    transport: 'query',
  })
    .input(sessionQueryRequestSchema)
    .output(sessionPageOutputSchema),
  vcs: rpcProcedure({
    errors: localSessionErrors,
    method: 'POST',
    path: '/session/vcs',
    requestSize: 'bounded-rpc-json',
    responseSize: 'bounded-json',
    transport: 'query',
  })
    .input(sessionVcsResolveRequestSchema)
    .output(sessionVcsResolveResponseSchema),
} as const;

export type SessionContractClient = ContractRouterClient<typeof sessionContract>;
export type { SessionDetailRequest, SessionDetailResponse } from '@ai-usage/report-core/session-detail';
export type {
  SessionCampaignChildrenRequest,
  SessionCampaignChildrenResult,
  SessionLookupRequest,
  SessionLookupResult,
  SessionNeighborRequest,
  SessionNeighborResult,
  SessionPageResult,
  SessionQueryRequest,
  SessionQueryServerResult,
} from '@ai-usage/report-core/session-query';
export type { SessionVcsResolveRequest, SessionVcsResolveResponse } from '@ai-usage/report-core/session-vcs';
