import { createHash } from 'node:crypto';
import {
  type FailureCauseRules,
  projectFailureCause,
  type SanitizedTaggedError,
  type TaggedErrorPolicy,
} from '@ai-usage/effect-runtime';
import type { CollectionSourceId, SourceControlView } from '@ai-usage/report-core/source-control';
import type { UsageEngineErrorCode } from '@ai-usage/usage-engine-control';

const BUILTIN_ERROR_NAMES = [
  'AbortError',
  'AggregateError',
  'Error',
  'RangeError',
  'SyntaxError',
  'TimeoutError',
  'TypeError',
] as const;

/**
 * How engine failures project into wide events (ADR 0014): keys are exact `_tag` or `name` values,
 * and every named field holds a code-owned constant or union (never `path`, `sql` or a message).
 * A new engine error class needs a row here, or it is recorded as `unclassified`.
 */
export const engineFailureCauseRules: FailureCauseRules = new Map([
  ['SourceRunError', { wrapsCause: true }],
  ['LocalHistoryError', { operationField: 'operation' }],
  ['UsageStoreError', { operationField: 'operation', reasonField: 'reason' }],
  ['UsageMergeError', { operationField: 'operation', reasonField: 'reason' }],
  ['BoundedProcessError', { reasonField: 'kind' }],
  ['CodexQuotaCollectionError', { reasonField: 'reason' }],
  ['ClaudeQuotaCollectionError', { reasonField: 'reason' }],
  ['OpenCodeQuotaCollectionError', { reasonField: 'reason' }],
  ['ProviderQuotaRefreshAborted', {}],
  ['SourceControlCommandError', { reasonField: 'reason' }],
  ['SourceControlStartupError', { reasonField: 'reason' }],
  ['ServedRevisionQueryError', { reasonField: 'reason' }],
  ['UsageEngineCommandError', { reasonField: 'code' }],
  ['UsageEngineSoftSourceError', { reasonField: 'reason' }],
  ['UsageEngineStartupError', { reasonField: 'phase' }],
  ['UsageEngineFatalConsistencyError', {}],
  ['SQLiteError', { reasonField: 'code' }],
  ...BUILTIN_ERROR_NAMES.map((name) => [name, {}] as const),
]);

/** The one classifier policy of engine boundaries: no public messages, causes projected by the rules. */
export const ENGINE_ERROR_POLICY: TaggedErrorPolicy = {
  allowedTags: new Set<string>(),
  causeRules: engineFailureCauseRules,
};

export const projectEngineFailureCause = (value: unknown): SanitizedTaggedError =>
  projectFailureCause(value, engineFailureCauseRules);

const MACHINE_ID_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** How a merge's origin machine appears in a wide event: its id only when it is UUID-shaped. */
export type UsageEngineMergeOriginTrace =
  | { readonly originMachineId: string }
  | { readonly originMachineIdHash: string };

/**
 * The peer's machine id comes from its merge bundle and is untrusted: locally created ids are
 * UUIDs, so any other value is replaced by the first 16 hex characters of its SHA-256 and never
 * emitted. The machine label is never traced (it defaults to the hostname).
 */
export const originMachineTrace = (id: string): UsageEngineMergeOriginTrace =>
  MACHINE_ID_UUID_PATTERN.test(id)
    ? { originMachineId: id }
    : { originMachineIdHash: createHash('sha256').update(id).digest('hex').slice(0, 16) };

export type UsageEngineStartupPhase =
  | 'config-validation'
  | 'initial-publication'
  | 'recovery'
  | 'source-control-start'
  | 'store-initialization'
  | 'writer-lease';

/** Names the startup phase that failed; the original failure is its `cause`, never its message. */
export class UsageEngineStartupError extends Error {
  override readonly name = 'UsageEngineStartupError';
  readonly phase: UsageEngineStartupPhase;

  constructor(phase: UsageEngineStartupPhase, options: { readonly cause: unknown }) {
    super(`Usage engine startup failed during ${phase}.`, { cause: options.cause });
    this.phase = phase;
  }
}

export class UsageEngineFatalConsistencyError extends AggregateError {
  override readonly name = 'UsageEngineFatalConsistencyError';
}

export type UsageEngineCommandErrorCode = Extract<
  UsageEngineErrorCode,
  | 'command-rejected'
  | 'merge-invalid-input'
  | 'merge-invalid-json'
  | 'merge-self-merge'
  | 'merge-store-failed'
  | 'preview-stale'
  | 'project-groups-stale'
>;

export class UsageEngineCommandError extends Error {
  readonly code: UsageEngineCommandErrorCode;
  override readonly name = 'UsageEngineCommandError';

  constructor(code: UsageEngineCommandErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

export type UsageEngineSoftSourceErrorReason = 'disabled' | 'failed' | 'not-admitted' | 'not-detected' | 'timed-out';

export class UsageEngineSoftSourceError extends Error {
  override readonly name = 'UsageEngineSoftSourceError';
  readonly reason: UsageEngineSoftSourceErrorReason;
  readonly snapshot: SourceControlView;
  readonly sourceId: CollectionSourceId;

  constructor(
    input: {
      readonly reason: UsageEngineSoftSourceErrorReason;
      readonly snapshot: SourceControlView;
      readonly sourceId: CollectionSourceId;
    },
    options?: ErrorOptions,
  ) {
    super(`Usage source ${input.sourceId} completed with ${input.reason}.`, options);
    this.reason = input.reason;
    this.snapshot = input.snapshot;
    this.sourceId = input.sourceId;
  }
}
