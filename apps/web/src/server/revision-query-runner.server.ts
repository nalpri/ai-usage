import {
  annotateWideEvent,
  type BoundaryClassification,
  classifyExit,
  runBoundaryEffect,
  type WideEventResourceService,
  WideEventService,
  type WideEventSink,
  withMeasuredIfAvailable,
} from '@ai-usage/effect-runtime';
import {
  type FocusedBreakdownRequest,
  type FocusedBreakdownResult,
  type FocusedOverviewRequest,
  type FocusedOverviewResult,
  type FocusedReportQueryKind,
  type FocusedRevisionRequest,
  type FocusedSupportResult,
  focusedRevisionFingerprint,
  parseFocusedReportQueryResult,
  parseFocusedRevisionRequest,
  prepareFocusedBreakdown,
  prepareFocusedOverview,
} from '@ai-usage/report-core/focused-report-query';
import {
  parseSessionDetailAnchorResult,
  parseSessionDetailRequest,
  type SessionDetailAnchorResult,
  type SessionDetailRequest,
  sessionDetailRequestFingerprint,
} from '@ai-usage/report-core/session-detail';
import {
  parseSessionLookupRequest,
  parseSessionLookupResult,
  prepareSessionCampaignChildren,
  prepareSessionNeighbor,
  prepareSessionQuery,
  type SessionCampaignChildrenRequest,
  type SessionCampaignChildrenResult,
  type SessionLookupRequest,
  type SessionLookupResult,
  type SessionNeighborRequest,
  type SessionNeighborResult,
  type SessionPageResult,
  type SessionQueryRequest,
  type SessionQueryServerResult,
  sessionLookupFingerprint,
} from '@ai-usage/report-core/session-query';
import { sourceControlBounds } from '@ai-usage/report-core/source-control';
import { Effect, Exit, Option } from 'effect';
import { parseReportRevision, type ReportRevision } from '../lib/features/report/web-report-payload';
import type { UsageReadModel } from './usage-read-model.server';
import { resolveUsageReadModelForServer } from './usage-read-model-resolver.server';
import { runWebReadEffect } from './web-read-observability.server';

export type RevisionQueryKind =
  | FocusedReportQueryKind
  | 'campaign-children'
  | 'neighbors'
  | 'session-detail-anchor'
  | 'session-lookup'
  | 'sessions';

interface RevisionQueryResultByKind {
  breakdown: FocusedBreakdownResult;
  'campaign-children': SessionCampaignChildrenResult;
  neighbors: SessionNeighborResult;
  overview: FocusedOverviewResult;
  'session-detail-anchor': SessionDetailAnchorResult;
  'session-lookup': SessionLookupResult;
  sessions: SessionPageResult;
  support: FocusedSupportResult;
}

type RevisionQueryResult = RevisionQueryResultByKind[RevisionQueryKind];

interface ParsedRevisionRequest<Result extends RevisionQueryResult> {
  readonly fingerprint: string;
  readonly request: unknown;
  readonly revision: ReportRevision;
  readonly sessionSummary?: {
    readonly hasCursor: boolean;
    readonly pageSize: number;
  };
  readonly validateResult: (value: unknown) => Result;
}

interface RevisionQuerySpec<Result extends RevisionQueryResult> {
  readonly parse: (input: unknown) => ParsedRevisionRequest<Result>;
}

export interface RevisionQueryExecutionRequest {
  readonly kind: RevisionQueryKind;
  readonly request: unknown;
  readonly revision: ReportRevision;
  readonly signal?: AbortSignal;
}

interface RevisionQueryExecutionDiagnostics {
  readonly sqliteReadMs?: number;
}

export type RevisionQueryExecutionResult =
  | {
      readonly diagnostics?: RevisionQueryExecutionDiagnostics;
      readonly failure: 'query-failed' | 'revision-expired';
      readonly ok: false;
    }
  | {
      readonly diagnostics?: RevisionQueryExecutionDiagnostics;
      readonly ok: true;
      readonly value: unknown;
    };

export interface RevisionQueryRunnerDependencies {
  readonly execute: (request: RevisionQueryExecutionRequest) => Promise<RevisionQueryExecutionResult>;
  readonly runEffect?: <Value, Failure>(
    effect: Effect.Effect<Value, Failure, WideEventResourceService | WideEventSink>,
    options?: { readonly signal?: AbortSignal },
  ) => Promise<Value>;
}

const classifySessionQueryResult = (
  exit: Exit.Exit<SessionQueryServerResult<SessionPageResult>, unknown>,
): BoundaryClassification => {
  if (Exit.isFailure(exit)) {
    return { ...classifyExit(exit), annotations: { failureKind: 'query-failed' } };
  }
  if (exit.value.ok) {
    return { outcome: 'success' };
  }
  return {
    outcome: 'failure',
    annotations: {
      failureKind: exit.value.error.tag === 'RevisionExpired' ? 'revision-expired' : 'query-failed',
    },
  };
};

const boundedPhaseDuration = (value: number): number =>
  Number.isFinite(value) && value >= 0 ? Math.min(value, sourceControlBounds.maxDurationMs) : 0;

const isRevisionExpiry = (error: unknown): boolean => {
  if (!(typeof error === 'object' && error !== null && 'reason' in error)) {
    return false;
  }
  return error.reason === 'revision-expired' || error.reason === 'revision-unavailable';
};

export const resolveRevisionQueryRunnerDependenciesForServer = async (
  resolveReadModel: () => Promise<Pick<UsageReadModel, 'queryRevision'>> = resolveUsageReadModelForServer,
): Promise<RevisionQueryRunnerDependencies> => {
  const readModel = await resolveReadModel();
  return {
    execute: async ({ kind, request, revision, signal }) => {
      const startedAt = performance.now();
      try {
        const value = await readModel.queryRevision(
          { kind, request, revision },
          signal === undefined ? {} : { signal },
        );
        return {
          diagnostics: { sqliteReadMs: boundedPhaseDuration(performance.now() - startedAt) },
          ok: true,
          value,
        };
      } catch (error) {
        signal?.throwIfAborted();
        return {
          diagnostics: { sqliteReadMs: boundedPhaseDuration(performance.now() - startedAt) },
          failure: isRevisionExpiry(error) ? 'revision-expired' : 'query-failed',
          ok: false,
        };
      }
    },
    runEffect: runWebReadEffect,
  };
};

const executionAnnotations = (diagnostics: RevisionQueryExecutionDiagnostics | undefined): Record<string, number> =>
  diagnostics?.sqliteReadMs === undefined ? {} : { sqliteReadMs: diagnostics.sqliteReadMs };

type SessionQueryFailure = Extract<SessionQueryServerResult<never>, { ok: false }>;

const queryFailedResult = (request: {
  readonly fingerprint: string;
  readonly revision: ReportRevision;
}): SessionQueryFailure => ({
  error: {
    message: 'The report query could not be completed.',
    revision: request.revision,
    tag: 'QueryFailed',
  },
  ok: false,
  requestFingerprint: request.fingerprint,
  revision: request.revision,
});

const revisionExpiredResult = (request: {
  readonly fingerprint: string;
  readonly revision: ReportRevision;
}): SessionQueryFailure => ({
  error: {
    message: 'The requested report revision is unavailable.',
    revision: request.revision,
    tag: 'RevisionExpired',
  },
  ok: false,
  requestFingerprint: request.fingerprint,
  revision: request.revision,
});

const successfulQueryResult = <Result extends RevisionQueryResult>(
  request: { readonly fingerprint: string; readonly revision: ReportRevision },
  data: Result,
): SessionQueryServerResult<Result> => ({
  data,
  ok: true,
  requestFingerprint: request.fingerprint,
  revision: request.revision,
});

const annotateWideEventIfAvailable = (annotations: Readonly<Record<string, number>>): Effect.Effect<void> =>
  Effect.serviceOption(WideEventService).pipe(
    Effect.flatMap((wideEvent) => (Option.isNone(wideEvent) ? Effect.void : wideEvent.value.annotate(annotations))),
  );

const runParsedRevisionQuery = <Result extends RevisionQueryResult>(
  kind: RevisionQueryKind,
  request: ParsedRevisionRequest<Result>,
  dependencies: RevisionQueryRunnerDependencies,
  signal?: AbortSignal,
): Effect.Effect<SessionQueryServerResult<Result>, never> =>
  Effect.gen(function* () {
    const execution = yield* Effect.tryPromise({
      try: (effectSignal) =>
        dependencies.execute({
          kind,
          request: request.request,
          revision: request.revision,
          signal: signal ?? effectSignal,
        }),
      catch: (error) => error,
    }).pipe(
      Effect.tap(({ diagnostics }) => annotateWideEventIfAvailable(executionAnnotations(diagnostics))),
      withMeasuredIfAvailable('revision.execute'),
    );

    if (!execution.ok) {
      return execution.failure === 'revision-expired' ? revisionExpiredResult(request) : queryFailedResult(request);
    }

    const data = yield* Effect.try({
      try: () => request.validateResult(execution.value),
      catch: (error) => error,
    }).pipe(withMeasuredIfAvailable('revision.parse'));
    return successfulQueryResult(request, data);
  }).pipe(Effect.catch(() => Effect.succeed(queryFailedResult(request))));

const withSessionQueryBoundary = (
  request: ParsedRevisionRequest<SessionPageResult>,
  query: Effect.Effect<SessionQueryServerResult<SessionPageResult>, never>,
) =>
  runBoundaryEffect(
    {
      boundary: 'web.sessions.read',
      annotations: { fingerprint: request.fingerprint, revision: request.revision },
      classify: classifySessionQueryResult,
    },
    query.pipe(
      Effect.tap((result) => {
        if (!result.ok) {
          return Effect.void;
        }
        return annotateWideEvent({
          hasCursor: request.sessionSummary?.hasCursor ?? false,
          hasMore: result.data.nextCursor !== null,
          itemCount: result.data.itemCount,
          pageSize: request.sessionSummary?.pageSize ?? result.data.items.length,
          queryKind: 'sessions',
          sessionCount: result.data.sessionCount,
        });
      }),
    ),
  );

const revisionQuerySpecs: {
  readonly [Kind in RevisionQueryKind]: RevisionQuerySpec<RevisionQueryResultByKind[Kind]>;
} = {
  breakdown: {
    parse: (input) => {
      const { transport: request, fingerprint, validateResult } = prepareFocusedBreakdown(input);
      return {
        fingerprint,
        request,
        validateResult,
        revision: parseReportRevision(request.query.revision),
      };
    },
  },
  'campaign-children': {
    parse: (input) => {
      const { transport: request, fingerprint, validateResult } = prepareSessionCampaignChildren(input);
      return {
        fingerprint,
        request,
        validateResult,
        revision: parseReportRevision(request.query.revision),
      };
    },
  },
  neighbors: {
    parse: (input) => {
      const { transport: request, fingerprint, validateResult } = prepareSessionNeighbor(input);
      return {
        fingerprint,
        request,
        validateResult,
        revision: parseReportRevision(request.query.revision),
      };
    },
  },
  'session-detail-anchor': {
    parse: (input) => {
      const request = parseSessionDetailRequest(input);
      return {
        fingerprint: sessionDetailRequestFingerprint(request),
        request,
        revision: parseReportRevision(request.revision),
        validateResult: (value) => parseSessionDetailAnchorResult(value, request),
      };
    },
  },
  'session-lookup': {
    parse: (input) => {
      const request = parseSessionLookupRequest(input);
      return {
        fingerprint: sessionLookupFingerprint(request),
        request,
        revision: parseReportRevision(request.revision),
        validateResult: (value) => parseSessionLookupResult(value, request),
      };
    },
  },
  overview: {
    parse: (input) => {
      const { transport: request, fingerprint, validateResult } = prepareFocusedOverview(input);
      return {
        fingerprint,
        request,
        validateResult,
        revision: parseReportRevision(request.query.revision),
      };
    },
  },
  sessions: {
    parse: (input) => {
      const { transport: request, fingerprint, validateResult } = prepareSessionQuery(input);
      return {
        fingerprint,
        request,
        validateResult,
        revision: parseReportRevision(request.revision),
        sessionSummary: { hasCursor: request.cursor !== null, pageSize: request.pageSize },
      };
    },
  },
  support: {
    parse: (input) => {
      const request = parseFocusedRevisionRequest(input);
      return {
        fingerprint: focusedRevisionFingerprint('support', request),
        request,
        revision: parseReportRevision(request.revision),
        validateResult: (value) => parseFocusedReportQueryResult('support', value, request),
      };
    },
  },
};

const parseRevisionRequest = <Kind extends RevisionQueryKind>(
  kind: Kind,
  input: unknown,
): ParsedRevisionRequest<RevisionQueryResultByKind[Kind]> => revisionQuerySpecs[kind].parse(input);

export function runRevisionQueryForServer(
  kind: 'breakdown',
  input: FocusedBreakdownRequest,
  dependencies?: RevisionQueryRunnerDependencies,
  options?: { readonly signal?: AbortSignal },
): Promise<SessionQueryServerResult<FocusedBreakdownResult>>;
export function runRevisionQueryForServer(
  kind: 'campaign-children',
  input: SessionCampaignChildrenRequest,
  dependencies?: RevisionQueryRunnerDependencies,
  options?: { readonly signal?: AbortSignal },
): Promise<SessionQueryServerResult<SessionCampaignChildrenResult>>;
export function runRevisionQueryForServer(
  kind: 'neighbors',
  input: SessionNeighborRequest,
  dependencies?: RevisionQueryRunnerDependencies,
  options?: { readonly signal?: AbortSignal },
): Promise<SessionQueryServerResult<SessionNeighborResult>>;
export function runRevisionQueryForServer(
  kind: 'session-detail-anchor',
  input: SessionDetailRequest,
  dependencies?: RevisionQueryRunnerDependencies,
  options?: { readonly signal?: AbortSignal },
): Promise<SessionQueryServerResult<SessionDetailAnchorResult>>;
export function runRevisionQueryForServer(
  kind: 'session-lookup',
  input: SessionLookupRequest,
  dependencies?: RevisionQueryRunnerDependencies,
  options?: { readonly signal?: AbortSignal },
): Promise<SessionQueryServerResult<SessionLookupResult>>;
export function runRevisionQueryForServer(
  kind: 'overview',
  input: FocusedOverviewRequest,
  dependencies?: RevisionQueryRunnerDependencies,
  options?: { readonly signal?: AbortSignal },
): Promise<SessionQueryServerResult<FocusedOverviewResult>>;
export function runRevisionQueryForServer(
  kind: 'sessions',
  input: SessionQueryRequest,
  dependencies?: RevisionQueryRunnerDependencies,
  options?: { readonly signal?: AbortSignal },
): Promise<SessionQueryServerResult<SessionPageResult>>;
export function runRevisionQueryForServer(
  kind: 'support',
  input: FocusedRevisionRequest,
  dependencies?: RevisionQueryRunnerDependencies,
  options?: { readonly signal?: AbortSignal },
): Promise<SessionQueryServerResult<FocusedSupportResult>>;
export async function runRevisionQueryForServer(
  kind: RevisionQueryKind,
  input: unknown,
  dependencies?: RevisionQueryRunnerDependencies,
  options: { readonly signal?: AbortSignal } = {},
): Promise<SessionQueryServerResult<RevisionQueryResult>> {
  options.signal?.throwIfAborted();
  const activeDependencies = dependencies ?? (await resolveRevisionQueryRunnerDependenciesForServer());
  if (kind === 'sessions') {
    const request = parseRevisionRequest('sessions', input);
    const query = runParsedRevisionQuery('sessions', request, activeDependencies, options.signal);
    try {
      const result = await (activeDependencies.runEffect ?? runWebReadEffect)(
        withSessionQueryBoundary(request, query),
        options.signal === undefined ? {} : { signal: options.signal },
      );
      options.signal?.throwIfAborted();
      return result;
    } catch {
      options.signal?.throwIfAborted();
      return queryFailedResult(request);
    }
  }
  const request = parseRevisionRequest(kind, input);
  let result: SessionQueryServerResult<RevisionQueryResult>;
  try {
    result = await Effect.runPromise(
      runParsedRevisionQuery(kind, request, activeDependencies, options.signal),
      options.signal === undefined ? undefined : { signal: options.signal },
    );
  } catch (error) {
    options.signal?.throwIfAborted();
    throw error;
  }
  options.signal?.throwIfAborted();
  return result;
}
