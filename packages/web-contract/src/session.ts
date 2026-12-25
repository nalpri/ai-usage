import { contractSchema } from '@ai-usage/report-core/schema-boundary';
import { SessionDetailResponseSchema } from '@ai-usage/report-core/session-detail';
import { SessionDetailRequestSchema } from '@ai-usage/report-core/session-detail-request';
import { SessionLaunchesRequestSchema, SessionLaunchesResultSchema } from '@ai-usage/report-core/session-launch-query';
import {
  type SessionCampaignChildrenResult,
  SessionCampaignChildrenResultSchema,
  SessionCampaignChildrenTransportSchema,
  SessionLookupRequestSchema,
  type SessionLookupResult,
  SessionLookupResultSchema,
  type SessionNeighborResult,
  SessionNeighborResultSchema,
  SessionNeighborTransportSchema,
  type SessionPageResult,
  SessionPageResultSchema,
  SessionQueryTransportSchema,
} from '@ai-usage/report-core/session-query';
import { SessionVcsResolveRequestSchema, SessionVcsResolveResponseSchema } from '@ai-usage/report-core/session-vcs';
import type { ContractRouterClient } from '@orpc/contract';
import * as Schema from 'effect/Schema';
import { publicErrorMap } from './errors';
import { rpcProcedure } from './rpc-procedure';
import { jsonWire } from './schema-conventions';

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

// Search handlers receive a bounded spelling suitable for another raw boundary. Each schema is exposed through a
// copy (`annotate({})`): contractSchema writes onto its argument, and the report-core constants stay untouched
// for every other importer.
export const sessionQueryRequestSchema = contractSchema(SessionQueryTransportSchema.annotate({}));
export const sessionCampaignChildrenRequestSchema = contractSchema(SessionCampaignChildrenTransportSchema.annotate({}));
export const sessionNeighborRequestSchema = contractSchema(SessionNeighborTransportSchema.annotate({}));
export const sessionLookupRequestSchema = contractSchema(SessionLookupRequestSchema.annotate({}));
export const sessionDetailRequestSchema = contractSchema(SessionDetailRequestSchema.annotate({}));
export const sessionLaunchesRequestSchema = contractSchema(SessionLaunchesRequestSchema.annotate({}));
export const sessionVcsResolveRequestSchema = contractSchema(SessionVcsResolveRequestSchema.annotate({}));

// The envelope checks JSON safety once. The shared result schemas check structure, and the
// request-aware parsers in the server and browser still verify which request the result answers.
const sessionQueryOutputSchema = <Output>(data: Schema.Codec<Output>) =>
  contractSchema(
    jsonWire(
      Schema.Union([
        Schema.Struct({
          data,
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

export const sessionPageOutputSchema = sessionQueryOutputSchema<SessionPageResult>(SessionPageResultSchema);
export const sessionCampaignChildrenOutputSchema = sessionQueryOutputSchema<SessionCampaignChildrenResult>(
  SessionCampaignChildrenResultSchema,
);
export const sessionNeighborOutputSchema = sessionQueryOutputSchema<SessionNeighborResult>(SessionNeighborResultSchema);
export const sessionLookupOutputSchema = sessionQueryOutputSchema<SessionLookupResult>(SessionLookupResultSchema);
export const sessionDetailResponseSchema = contractSchema(SessionDetailResponseSchema.annotate({}));
export const sessionLaunchesResultSchema = contractSchema(SessionLaunchesResultSchema.annotate({}));
export const sessionVcsResolveResponseSchema = contractSchema(SessionVcsResolveResponseSchema.annotate({}));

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
  launches: rpcProcedure({
    errors: localSessionErrors,
    method: 'POST',
    path: '/session/launches',
    requestSize: 'bounded-rpc-json',
    responseSize: 'bounded-json',
    transport: 'query',
  })
    .input(sessionLaunchesRequestSchema)
    .output(sessionLaunchesResultSchema),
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
