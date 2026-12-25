import type { FocusedSupportResult } from '@ai-usage/report-core/focused-report-query';
import type { UsageMergeBundle } from '@ai-usage/report-core/merge-bundle';
import type { ReportActivityRange, ReportActivitySelection } from '@ai-usage/report-core/report-activity-range';
import {
  MAX_SESSION_LAUNCH_QUERY_EDGES,
  type SessionLaunchesRequest,
  type SessionLaunchesResult,
} from '@ai-usage/report-core/session-launch-query';
import type { SkillObservationDataset } from '@ai-usage/report-core/skill-observation-summary';
import { queryCurrentReportActivityRange } from '@ai-usage/report-data/report-activity-range';
import {
  queryServedRevisionData,
  type ServedRevisionQueryKind,
  type ServedRevisionQueryResult,
} from '@ai-usage/report-data/served-revision-query';
import { querySkillObservationDataset } from '@ai-usage/report-data/skill-observation-read';
import {
  type CurrentServedLocalProjectSources,
  type QueryUsageSyncFleetResult,
  queryCurrentServedLocalProjectSources,
  queryCurrentServedReportRevision,
  queryCurrentServedReportRevisionBootstrap,
  queryLocalMergeBundle,
  queryLocalRowLastSeen,
  querySessionLaunchEdges,
  queryUsageLocalMachine,
  queryUsageSyncFleet,
  type ServedReportRevisionManifest,
  type ServedRevisionQueryTrace,
} from '@ai-usage/usage-store/reader';
import {
  MAX_SKILL_OBSERVATION_SKILLS as MAX_CONTRACT_COLLECTION_ITEMS,
  MAX_SKILL_OBSERVATIONS_RESPONSE_BYTES,
} from '@ai-usage/web-contract/skills';
import { Effect, type Result } from 'effect';
import { resolveUsageWebRuntimePaths } from './usage-runtime-paths.server';

export interface UsageReadModelBootstrap {
  readonly manifest: ServedReportRevisionManifest;
  readonly support: FocusedSupportResult;
}

export interface UsageReadModelQuery {
  readonly kind: ServedRevisionQueryKind;
  readonly request: unknown;
  readonly revision: string;
  readonly trace?: (query: ServedRevisionQueryTrace) => void;
}

export interface UsageReadModelCallOptions {
  readonly signal?: AbortSignal;
}

export interface SkillObservationReadOptions extends UsageReadModelCallOptions {
  readonly expectedProducerHarnessKeys?: readonly string[];
  readonly harnessKey?: string;
  readonly incompleteProducerHarnessKeys?: readonly string[];
  readonly machineId?: string;
  readonly minimumProducerCollectedAt?: string;
}

export interface UsageLocalRowIdentity {
  readonly harnessKey: string;
  readonly machineId: string;
  readonly sourceSessionId: string;
}

export interface UsageReadModel {
  readonly queryRevision: (
    input: UsageReadModelQuery,
    options?: UsageReadModelCallOptions,
  ) => Promise<ServedRevisionQueryResult>;
  /**
   * The shell reads the current or inspected revision's activity without loading the bootstrap.
   */
  readonly readCurrentActivityRange: (
    selection: ReportActivitySelection,
    options?: UsageReadModelCallOptions,
  ) => Promise<ReportActivityRange>;
  readonly readCurrentBootstrap: (options?: UsageReadModelCallOptions) => Promise<UsageReadModelBootstrap>;
  readonly readCurrentLocalProjectSources: (
    options?: UsageReadModelCallOptions,
  ) => Promise<CurrentServedLocalProjectSources>;
  readonly readCurrentManifest: (options?: UsageReadModelCallOptions) => Promise<ServedReportRevisionManifest>;
  readonly readLocalMachine: (
    options?: UsageReadModelCallOptions,
  ) => Promise<{ readonly id: string; readonly label: string }>;
  readonly readLocalMergeBundle: (options?: UsageReadModelCallOptions) => Promise<UsageMergeBundle>;
  /** When local history last confirmed this machine's active stored row of one session; `null` without one. */
  readonly readLocalRowLastSeen: (
    input: UsageLocalRowIdentity,
    options?: UsageReadModelCallOptions,
  ) => Promise<string | null>;
  /** The dated launches some parent sessions declared (ADR 0111). They are facts beside the rows, not a revision. */
  readonly readSessionLaunches: (
    request: SessionLaunchesRequest,
    options?: UsageReadModelCallOptions,
  ) => Promise<SessionLaunchesResult>;
  /**
   * The skill-observation fact family (ADR 0022), folded into its presented dataset.
   *
   * Like `readCurrentActivityRange` this deliberately bypasses the report bootstrap, and for a
   * sharper reason than cost: observations are collected on their own cycle and answer a question
   * about the *skills inventory*, not about a report revision. Routing them through the bootstrap
   * would make an inventory fact expire with a revision it has nothing to do with, and would make
   * `/skills` — which never renders report rows — unable to answer until a revision was published.
   */
  readonly readSkillObservations: (options?: SkillObservationReadOptions) => Promise<SkillObservationDataset>;
  readonly readSyncFleet: (options?: UsageReadModelCallOptions) => Promise<QueryUsageSyncFleetResult>;
}

/**
 * Skill exposure observations are retained for 400 days while the much rarer invocation facts are
 * durable, so a few thousand is still the realistic ceiling for one machine's history. The bound
 * exists so a corrupt or runaway table cannot be read whole into a page render; when it bites, the
 * reader reports it and the dataset presents its counts as a lower bound rather than as numbers.
 */
const MAXIMUM_SKILL_OBSERVATIONS = 20_000;

/**
 * The response bounds, which must not exceed what the contract will accept.
 *
 * These are lower than the observation bound on purpose: 20,000 observations can name more distinct
 * skills, and serialize to more bytes, than one response may carry. Clamping here — and reporting
 * it through `lowerBound` — keeps a large but entirely valid store answerable. Without the clamp the
 * contract would reject the assembled response and the whole procedure would fail, turning "you have
 * a lot of history" into "skill observations are unavailable".
 *
 * They are stated as the contract's own caps so the two cannot drift apart silently.
 */
const MAXIMUM_OBSERVED_SKILLS = MAX_CONTRACT_COLLECTION_ITEMS;
const MAXIMUM_SKILL_OBSERVATION_BYTES = MAX_SKILL_OBSERVATIONS_RESPONSE_BYTES;

export interface SqliteUsageReadModelOptions {
  readonly dbPath: string;
  readonly now?: () => number;
}

const optionalNow = (now: (() => number) | undefined): { readonly now?: number } =>
  now === undefined ? {} : { now: now() };

const runReadEffect = async <Value, Failure>(
  effect: Effect.Effect<Value, Failure>,
  options: UsageReadModelCallOptions = {},
): Promise<Value> => {
  options.signal?.throwIfAborted();
  let result: Result.Result<Value, Failure>;
  try {
    result = await Effect.runPromise(
      Effect.result(effect),
      options.signal === undefined ? undefined : { signal: options.signal },
    );
  } catch (error) {
    options.signal?.throwIfAborted();
    throw error;
  }
  options.signal?.throwIfAborted();
  if (result._tag === 'Failure') {
    throw result.failure;
  }
  return result.success;
};

export const createSqliteUsageReadModel = (options: SqliteUsageReadModelOptions): UsageReadModel => ({
  queryRevision: (input, callOptions) =>
    runReadEffect(
      queryServedRevisionData({
        dbPath: options.dbPath,
        kind: input.kind,
        ...optionalNow(options.now),
        request: input.request,
        revision: input.revision,
        ...(input.trace === undefined ? {} : { trace: input.trace }),
      }),
      callOptions,
    ),
  readCurrentActivityRange: (selection, callOptions) =>
    runReadEffect(
      queryCurrentReportActivityRange({
        dbPath: options.dbPath,
        ...optionalNow(options.now),
        selection,
      }),
      callOptions,
    ),
  readCurrentBootstrap: (callOptions) =>
    runReadEffect(
      queryCurrentServedReportRevisionBootstrap({
        dbPath: options.dbPath,
        ...optionalNow(options.now),
      }),
      callOptions,
    ),
  readCurrentLocalProjectSources: (callOptions) =>
    runReadEffect(
      queryCurrentServedLocalProjectSources({
        dbPath: options.dbPath,
        ...optionalNow(options.now),
      }),
      callOptions,
    ),
  readCurrentManifest: (callOptions) =>
    runReadEffect(
      queryCurrentServedReportRevision({
        dbPath: options.dbPath,
        ...optionalNow(options.now),
      }),
      callOptions,
    ),
  readLocalMergeBundle: (callOptions) =>
    runReadEffect(
      queryLocalMergeBundle({
        dbPath: options.dbPath,
        ...(options.now === undefined ? {} : { generatedAt: new Date(options.now()) }),
      }),
      callOptions,
    ),
  readLocalMachine: (callOptions) => runReadEffect(queryUsageLocalMachine({ dbPath: options.dbPath }), callOptions),
  readLocalRowLastSeen: (input, callOptions) =>
    runReadEffect(queryLocalRowLastSeen({ dbPath: options.dbPath, ...input }), callOptions),
  readSessionLaunches: (request, callOptions) =>
    runReadEffect(
      querySessionLaunchEdges({ dbPath: options.dbPath, ...request }).pipe(
        Effect.map(({ edges, sessions, skipped, truncated }) => ({
          incomplete: truncated || skipped > 0 || edges.length > MAX_SESSION_LAUNCH_QUERY_EDGES,
          launches: edges
            .slice(0, MAX_SESSION_LAUNCH_QUERY_EDGES)
            .map(({ launchKey: _launchKey, ...launch }) => launch),
          parents: sessions.map(({ complete, parentSourceSessionId }) => ({
            complete,
            sourceSessionId: parentSourceSessionId,
          })),
        })),
      ),
      callOptions,
    ),
  readSkillObservations: (callOptions = {}) =>
    runReadEffect(
      querySkillObservationDataset({
        dbPath: options.dbPath,
        ...(callOptions.expectedProducerHarnessKeys === undefined
          ? {}
          : { expectedProducerHarnessKeys: callOptions.expectedProducerHarnessKeys }),
        ...(callOptions.harnessKey === undefined ? {} : { harnessKey: callOptions.harnessKey }),
        ...(callOptions.incompleteProducerHarnessKeys === undefined
          ? {}
          : { incompleteProducerHarnessKeys: callOptions.incompleteProducerHarnessKeys }),
        ...(callOptions.machineId === undefined ? {} : { machineId: callOptions.machineId }),
        ...(callOptions.minimumProducerCollectedAt === undefined
          ? {}
          : { minimumProducerCollectedAt: callOptions.minimumProducerCollectedAt }),
        maximumBytes: MAXIMUM_SKILL_OBSERVATION_BYTES,
        maximumObservations: MAXIMUM_SKILL_OBSERVATIONS,
        maximumSkills: MAXIMUM_OBSERVED_SKILLS,
      }),
      callOptions,
    ),
  readSyncFleet: (callOptions) => runReadEffect(queryUsageSyncFleet({ dbPath: options.dbPath }), callOptions),
});

export const createLiveUsageReadModel = (): UsageReadModel =>
  createSqliteUsageReadModel({ dbPath: resolveUsageWebRuntimePaths().databasePath });
