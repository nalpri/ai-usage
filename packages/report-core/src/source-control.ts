import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import { isCanonicalInstant } from './canonical-instant';
import { isRecord } from './datasets';
import type { HarnessKey } from './harness-metadata';
import { MAX_PORTABLE_USAGE_ROWS } from './portable-usage';
import { decodeOwned, utf8MaxBytes } from './schema-boundary';
import { isServedRevision } from './served-revision';

export const collectionSourceIds = [
  'claude.sessions',
  'codex.sessions',
  'opencode.sessions',
  'cursor.sessions',
  'codex.usage-limits',
  'claude.usage-limits',
  'opencode.usage-limits',
  'rtk.savings',
  // The Desktop registry names the checkouts and pull requests the two fact producers read, so it
  // precedes them: the single worker runs the startup jobs in catalogue order, and a first cycle
  // that read the producers before the registry observed nothing for up to ten minutes.
  'claude.desktop-sessions',
  'executors.capabilities',
  'checkouts.status',
  'github.pull-requests',
  'jira.issues',
] as const;

export type CollectionSourceId = (typeof collectionSourceIds)[number];

export type CollectionSourceGroup = 'sessions' | 'provider-usage' | 'enrichments';

export type CollectionSourceKind = 'producer' | 'enricher' | 'dataset-producer';

export interface CollectionSourceDefinition {
  readonly cadenceMs: number;
  readonly defaultEnabled: boolean;
  /**
   * Marks a source whose upstream is undocumented or self-declared unstable, so consumers can say so
   * rather than presenting it as a settled reading. It is a label on the source, not a second on/off
   * plane: enablement stays with the one mechanism every source already uses, the persisted policy
   * override. Absent means the source rests on a documented, stable upstream.
   */
  readonly experimental?: boolean;
  readonly group: CollectionSourceGroup;
  /** The harness whose session history this source produces, when applicable. */
  readonly harnessKey?: HarnessKey;
  readonly id: CollectionSourceId;
  readonly kind: CollectionSourceKind;
  readonly label: string;
}

const oneMinuteMs = 60_000;
const fiveMinutesMs = 5 * oneMinuteMs;
const fifteenMinutesMs = 15 * oneMinuteMs;
const tenMinutesMs = 10 * oneMinuteMs;

export const collectionSourceDefinitions = [
  {
    cadenceMs: oneMinuteMs,
    defaultEnabled: true,
    group: 'sessions',
    harnessKey: 'claude',
    id: 'claude.sessions',
    kind: 'producer',
    label: 'Claude sessions',
  },
  {
    cadenceMs: oneMinuteMs,
    defaultEnabled: true,
    group: 'sessions',
    harnessKey: 'codex',
    id: 'codex.sessions',
    kind: 'producer',
    label: 'Codex sessions',
  },
  {
    cadenceMs: oneMinuteMs,
    defaultEnabled: true,
    group: 'sessions',
    harnessKey: 'opencode',
    id: 'opencode.sessions',
    kind: 'producer',
    label: 'OpenCode sessions',
  },
  {
    cadenceMs: oneMinuteMs,
    defaultEnabled: true,
    group: 'sessions',
    harnessKey: 'cursor',
    id: 'cursor.sessions',
    kind: 'producer',
    label: 'Cursor sessions',
  },
  {
    cadenceMs: fiveMinutesMs,
    defaultEnabled: true,
    group: 'provider-usage',
    id: 'codex.usage-limits',
    kind: 'producer',
    label: 'Codex usage limits',
  },
  {
    cadenceMs: fiveMinutesMs,
    defaultEnabled: true,
    // The Agent SDK's usage method is undocumented and names itself unstable, so this source is
    // flagged rather than presented as settled. It stays on by default because a quota nobody can
    // see is the problem being solved; the flag is what makes the reliance explicit and revocable.
    experimental: true,
    group: 'provider-usage',
    id: 'claude.usage-limits',
    kind: 'producer',
    label: 'Claude usage limits',
  },
  {
    cadenceMs: fiveMinutesMs,
    defaultEnabled: true,
    // OpenCode serves its Go allowance on a route it names `experimental`, so the same flag applies.
    experimental: true,
    group: 'provider-usage',
    id: 'opencode.usage-limits',
    kind: 'producer',
    label: 'OpenCode usage limits',
  },
  {
    cadenceMs: oneMinuteMs,
    defaultEnabled: true,
    group: 'enrichments',
    id: 'rtk.savings',
    kind: 'enricher',
    label: 'RTK savings',
  },
  {
    cadenceMs: oneMinuteMs,
    defaultEnabled: true,
    // Claude Desktop's per-session registry: declared turn outcomes, proposals and declared pull
    // requests (ADR 0050). An auxiliary fact family; it carries no `harnessKey` because it produces
    // no Session rows and must not join
    // the session harness roster. Listed before the fact producers it feeds (see the id list).
    group: 'enrichments',
    id: 'claude.desktop-sessions',
    kind: 'dataset-producer',
    label: 'Claude Desktop sessions',
  },
  {
    // Spawns `claude --version` / `codex login status` style metadata commands, so it polls far
    // less often than the file readers. It qualifies review routing; it is never report data.
    cadenceMs: fifteenMinutesMs,
    defaultEnabled: true,
    group: 'enrichments',
    id: 'executors.capabilities',
    kind: 'producer',
    label: 'Executor capabilities',
  },
  // The two fact producers of the Work view (ADR 0051) spawn one read-only process per known
  // checkout or linked pull request, so they poll more slowly than the file-based sources. Their
  // facts stay outside the served revision; a run never marks the report dirty.
  {
    cadenceMs: fiveMinutesMs,
    defaultEnabled: true,
    group: 'enrichments',
    id: 'checkouts.status',
    kind: 'producer',
    label: 'Checkout status',
  },
  {
    cadenceMs: tenMinutesMs,
    defaultEnabled: true,
    group: 'enrichments',
    id: 'github.pull-requests',
    kind: 'producer',
    label: 'GitHub pull requests',
  },
  {
    // Incremental Jira changes; pending detail batches continue without waiting for the next poll.
    cadenceMs: 2 * oneMinuteMs,
    defaultEnabled: true,
    group: 'enrichments',
    id: 'jira.issues',
    kind: 'producer',
    label: 'Jira issues',
  },
] as const satisfies readonly CollectionSourceDefinition[];

const collectionSourceIdSet = new Set<string>(collectionSourceIds);
const collectionSourceDefinitionById = new Map(
  collectionSourceDefinitions.map((definition) => [definition.id, definition] as const),
);

export const isCollectionSourceId = (value: unknown): value is CollectionSourceId =>
  typeof value === 'string' && collectionSourceIdSet.has(value);

/**
 * Every source that polls a provider for its remaining allowance. Derived from the catalogue rather
 * than listed by hand: a quota refresh means "refresh the providers", and hardcoding one id made the
 * second provider silently invisible to the CLI and to the on-demand refresh.
 */
export const providerUsageSourceIds: readonly CollectionSourceId[] = collectionSourceDefinitions
  .filter((definition) => definition.group === 'provider-usage')
  .map((definition) => definition.id);

export const getCollectionSourceDefinition = (id: CollectionSourceId): CollectionSourceDefinition => {
  const definition = collectionSourceDefinitionById.get(id);
  if (!definition) {
    throw new Error(`Unknown collection source: ${id}`);
  }
  return definition;
};

export interface SourcePolicyOverride {
  readonly enabled: boolean;
}

export type SourcePolicyOverrides = Partial<Record<CollectionSourceId, SourcePolicyOverride>>;

const isSourcePolicyOverride = (value: unknown): value is SourcePolicyOverride => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return Object.keys(record).length === 1 && typeof record.enabled === 'boolean';
};

export const isSourcePolicyOverrides = (value: unknown): value is SourcePolicyOverrides => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  return Object.entries(value).every(
    // Old home configurations may retain this inert policy; it is never scheduled or listed.
    ([sourceId, policy]) =>
      (isCollectionSourceId(sourceId) || sourceId === 'cursor.commit-attribution') && isSourcePolicyOverride(policy),
  );
};

export const resolveSourceEnabled = (id: CollectionSourceId, overrides?: SourcePolicyOverrides): boolean =>
  overrides?.[id]?.enabled ?? getCollectionSourceDefinition(id).defaultEnabled;

/**
 * Harnesses selected by the current machine's session-source policy.
 *
 * The source catalogue owns the source-to-harness mapping, and source policy
 * owns selection. Availability is deliberately absent: detected input and a
 * completed producer sweep are different facts, so detection cannot stand in
 * for persisted completeness.
 */
export const enabledSessionHarnessKeys = (overrides?: SourcePolicyOverrides): readonly HarnessKey[] =>
  collectionSourceDefinitions.flatMap((definition) =>
    definition.group === 'sessions' &&
    definition.harnessKey !== undefined &&
    resolveSourceEnabled(definition.id, overrides)
      ? [definition.harnessKey]
      : [],
  );

export const updateSourcePolicyOverrides = (
  overrides: SourcePolicyOverrides | undefined,
  id: CollectionSourceId,
  enabled: boolean | undefined,
): SourcePolicyOverrides | undefined => {
  const next = { ...overrides };
  const defaultEnabled = getCollectionSourceDefinition(id).defaultEnabled;
  if (enabled === undefined || enabled === defaultEnabled) {
    delete next[id];
  } else {
    next[id] = { enabled };
  }
  return Object.keys(next).length === 0 ? undefined : next;
};

export type SourceControlCommand =
  | {
      readonly command: 'set-enabled';
      readonly enabled: boolean;
      readonly sourceId: CollectionSourceId;
    }
  | {
      readonly command: 'run-now';
      readonly sourceId: CollectionSourceId;
    }
  | { readonly command: 'run-all' }
  | { readonly command: 'detect-all' };

/** A source id of the catalogue. Shared with the control plane, whose commands name sources too. */
export const CollectionSourceIdSchema = Schema.declare(isCollectionSourceId, { expected: 'a collection source ID' });

/** The command the Sources page sends. Exported for the web contract's command schema. */
export const SourceControlCommandSchema = Schema.Union([
  Schema.Struct({
    command: Schema.Literal('set-enabled'),
    enabled: Schema.Boolean,
    sourceId: CollectionSourceIdSchema,
  }),
  Schema.Struct({ command: Schema.Literal('run-now'), sourceId: CollectionSourceIdSchema }),
  Schema.Struct({ command: Schema.Literals(['run-all', 'detect-all']) }),
]);

const decodeSourceControlCommand = decodeOwned(SourceControlCommandSchema);

/**
 * The message of a refused command, chosen by the command it names: the page shows it, so it keeps the
 * hand parser's text. This picks a message only; the schema has already refused the value.
 */
const commandFailureMessage = (value: unknown): string => {
  if (!isRecord(value) || typeof value.command !== 'string') {
    return 'Source control command must be an object.';
  }
  switch (value.command) {
    case 'run-all':
    case 'detect-all':
      return 'Source control command contains unknown fields.';
    case 'run-now':
      return 'Run-now requires one known source ID.';
    case 'set-enabled':
      return 'Set-enabled requires one known source ID and a boolean policy.';
    default:
      return 'Unknown source control command.';
  }
};

export const parseSourceControlCommand = (value: unknown): SourceControlCommand => {
  const decoded = decodeSourceControlCommand(value);
  if (Result.isFailure(decoded)) {
    throw new Error(commandFailureMessage(value));
  }
  return { ...decoded.success };
};

export type SourcePolicyState = 'enabled' | 'disabled';
export type SourceAvailability = 'detected' | 'not-detected' | 'unsupported' | 'misconfigured';
export type SourceLifecycle = 'dormant' | 'scheduled' | 'queued' | 'running' | 'pausing';
export type SourceLastOutcome = 'not-run' | 'success' | 'warning' | 'failed' | 'skipped' | 'timed-out';

export type SourceReasonCode =
  | 'none'
  | 'input-missing'
  | 'input-unreadable'
  | 'unsupported-platform'
  | 'misconfigured'
  | 'policy-disabled'
  | 'stale-policy'
  | 'already-pending'
  | 'run-unavailable'
  | 'run-failed'
  | 'timed-out'
  | 'shutting-down'
  | 'partial-results';

export interface SourceReason {
  readonly code: SourceReasonCode;
  readonly message?: string;
}

export type SourceProgressPhase = 'discovering' | 'reading' | 'normalizing' | 'importing';

export interface SourceProgress {
  readonly completed?: number;
  readonly message?: string;
  readonly phase: SourceProgressPhase;
  readonly total?: number;
}

export interface SourceWarning {
  readonly code: string;
  readonly message?: string;
}

export interface SourceDetectionResult {
  readonly availability: SourceAvailability;
  readonly reason: SourceReason;
}

export interface SourceRunResult {
  readonly changed: boolean;
  /** Successful bounded work has a durable backlog. Autonomous collection continues after one second. */
  readonly continueSoon?: boolean;
  readonly inputCount: number;
  readonly outputCount: number;
  readonly servedProjectionChanged?: boolean;
  readonly unavailable?: SourceReason;
  /**
   * Sources this run produced new inputs for, to be queued once as a dependency run instead of
   * waiting for their cadence (the Desktop registry feeds the two Work fact producers). A woken
   * source never wakes anything itself, so there is no chain and no loop; a source already queued
   * or running is left alone.
   */
  readonly wake?: readonly CollectionSourceId[];
  readonly warnings: readonly SourceWarning[];
}

export interface SourceControlEntryView {
  readonly availability: SourceAvailability;
  readonly cadenceMs: number;
  readonly durationMs?: number;
  readonly id: CollectionSourceId;
  readonly inputCount?: number;
  readonly label: string;
  readonly lastFinishedAt?: string;
  readonly lastOutcome: SourceLastOutcome;
  readonly lastStartedAt?: string;
  readonly lastSuccessAt?: string;
  readonly lifecycle: SourceLifecycle;
  readonly nextDueAt?: string;
  readonly outputCount?: number;
  readonly policy: SourcePolicyState;
  readonly progress?: SourceProgress;
  readonly queueDelayMs?: number;
  readonly reason: SourceReason;
  readonly warnings: readonly SourceWarning[];
}

export interface SourcePublicationView {
  readonly acknowledgedRequestGeneration: number;
  readonly dirty: boolean;
  readonly dirtyGeneration: number;
  readonly lastDurationMs?: number;
  readonly lastOutcome: 'not-run' | 'success' | 'failed';
  readonly lastPublishedAt?: string;
  readonly pendingDemand: boolean;
  readonly publishedGeneration: number;
  readonly queued: boolean;
  readonly requestedGeneration: number;
  readonly revision?: string;
  readonly rtkCompletedGeneration: number;
  readonly rtkRequiredGeneration: number;
  readonly running: boolean;
}

export interface SourceControlView {
  readonly generatedAt: string;
  readonly generation: number;
  readonly instanceId: string;
  readonly publication: SourcePublicationView;
  readonly queueDepth: number;
  readonly runningCount: number;
  readonly sources: readonly SourceControlEntryView[];
}

const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;
const QUEUE_SLOTS_PER_SOURCE = 3;
const QUEUE_CONTROL_SLOTS = 3;
const MAX_QUEUE_DEPTH = collectionSourceDefinitions.length * QUEUE_SLOTS_PER_SOURCE + QUEUE_CONTROL_SLOTS;
const MAX_CONCURRENT_SOURCES = 8;

export const sourceControlBounds = {
  maxCadenceMs: Math.max(...collectionSourceDefinitions.map(({ cadenceMs }) => cadenceMs)),
  maxCount: MAX_PORTABLE_USAGE_ROWS,
  maxDurationMs: MILLISECONDS_PER_DAY,
  maxEventBytes: 4096,
  maxGeneration: Number.MAX_SAFE_INTEGER,
  maxMessageLength: 240,
  maxQueueDelayMs: MAX_QUEUE_DEPTH * MILLISECONDS_PER_DAY,
  maxQueueDepth: MAX_QUEUE_DEPTH,
  maxRunningCount: MAX_CONCURRENT_SOURCES,
  maxSnapshotBytes: 64 * 1024,
  maxWarningCodeLength: 64,
  maxWarningsPerSource: 8,
  minCadenceMs: Math.min(...collectionSourceDefinitions.map(({ cadenceMs }) => cadenceMs)),
  /**
   * The longest one source run may take before the engine times it out. A command that waits for
   * collection waits longer (`usageEngineCommandCompletionCeilingMs` in usage-engine-control).
   */
  sourceRunTimeoutMs: 10 * 60_000,
} as const;

export interface ReportPublishedEvent {
  readonly instanceId: string;
  readonly publishedAt: string;
  readonly revision: string;
  readonly sourceControlGeneration: number;
}

export type SourceControlCommandResponse =
  | {
      readonly accepted: boolean | number;
      readonly ok: true;
      readonly snapshot: SourceControlView;
    }
  | {
      readonly error: {
        readonly message: string;
        readonly reason: string;
        readonly tag: 'SourceControlCommandError';
      };
      readonly ok: false;
    };

export class SourceControlParseError extends Error {
  override readonly name = 'SourceControlParseError';
}

const boundedCodePattern = /^[a-zA-Z0-9._-]{1,64}$/;
const unsafeWarningCodeCharacterPattern = /[^a-zA-Z0-9._-]/g;

export const sanitizeSourceWarningCode = (code: string): string =>
  code.replace(unsafeWarningCodeCharacterPattern, '-').slice(0, sourceControlBounds.maxWarningCodeLength) ||
  'source-warning';

export const sanitizeSourceWarningCodes = (warnings: readonly SourceWarning[]): readonly string[] =>
  [
    ...new Set(
      warnings.slice(0, sourceControlBounds.maxWarningsPerSource).map(({ code }) => sanitizeSourceWarningCode(code)),
    ),
  ].sort();

const parseFailure = (message: string): never => {
  throw new SourceControlParseError(message);
};

const textEncoder = new TextEncoder();

const serializedBytes = (value: unknown): number => textEncoder.encode(JSON.stringify(value)).byteLength;

const assertSerializedBound = (value: unknown, maximumBytes: number, label: string): void => {
  let serialized = '';
  try {
    serialized = JSON.stringify(value);
  } catch {
    parseFailure(`${label} is not serializable.`);
  }
  if (textEncoder.encode(serialized).byteLength > maximumBytes) {
    parseFailure(`${label} exceeds its size limit.`);
  }
};

/**
 * The serialized size bound as a check, for the exported schemas that Standard Schema consumers run
 * whole. The parsers run `assertSerializedBound` before decoding instead: it bounds the work on hostile
 * input and owns the size and serialization messages.
 */
const serializedWithin = <T>(maximumBytes: number) =>
  Schema.makeFilter<T>(
    (value) => serializedBytes(value) <= maximumBytes || `Expected at most ${maximumBytes} serialized bytes`,
  );

/** A non-empty string of at most `maximumBytes` UTF-8 bytes. */
const BoundedText = (maximumBytes: number = sourceControlBounds.maxMessageLength) =>
  Schema.String.check(Schema.isMinLength(1), utf8MaxBytes(maximumBytes));
/** A non-negative safe integer of at most `maximum` (`isInt` accepts only safe integers). */
const BoundedCount = (maximum: number) =>
  Schema.Number.check(Schema.isInt(), Schema.isBetween({ maximum, minimum: 0 }));
const NonNegativeSafeInteger = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const Generation = BoundedCount(sourceControlBounds.maxGeneration);
const IsoTimestamp = Schema.declare(isCanonicalInstant, { expected: 'a canonical ISO timestamp' });
const PublicationRevision = Schema.declare(isServedRevision, { expected: 'a canonical opaque identifier' });
const BoundedCode = Schema.String.check(Schema.isPattern(boundedCodePattern));
const InstanceId = BoundedText(160);

const SourceReasonSchema = Schema.Struct({
  code: Schema.Literals([
    'none',
    'input-missing',
    'input-unreadable',
    'unsupported-platform',
    'misconfigured',
    'policy-disabled',
    'stale-policy',
    'already-pending',
    'run-unavailable',
    'run-failed',
    'timed-out',
    'shutting-down',
    'partial-results',
  ]),
  message: Schema.optional(BoundedText()),
});

const SourceWarningSchema = Schema.Struct({ code: BoundedCode, message: Schema.optional(BoundedText()) });

const SourceProgressSchema = Schema.Struct({
  completed: Schema.optional(BoundedCount(sourceControlBounds.maxCount)),
  message: Schema.optional(BoundedText()),
  phase: Schema.Literals(['discovering', 'reading', 'normalizing', 'importing']),
  total: Schema.optional(BoundedCount(sourceControlBounds.maxCount)),
});

interface SourceLifecycleFacts {
  readonly availability: SourceAvailability;
  readonly lifecycle: SourceLifecycle;
  readonly policy: SourcePolicyState;
  readonly progress?: unknown;
}

const isSourceLifecycleConsistent = (source: SourceLifecycleFacts): boolean => {
  if (source.progress !== undefined && source.lifecycle !== 'running' && source.lifecycle !== 'pausing') {
    return false;
  }
  if (source.lifecycle === 'running') {
    return source.policy === 'enabled';
  }
  if (source.lifecycle === 'pausing') {
    return source.policy === 'disabled';
  }
  if (source.lifecycle === 'scheduled' || source.lifecycle === 'queued') {
    return source.policy === 'enabled' && source.availability === 'detected';
  }
  return true;
};

const SourceEntrySchema = Schema.Struct({
  availability: Schema.Literals(['detected', 'not-detected', 'unsupported', 'misconfigured']),
  cadenceMs: Schema.Number,
  durationMs: Schema.optional(BoundedCount(sourceControlBounds.maxDurationMs)),
  id: CollectionSourceIdSchema,
  inputCount: Schema.optional(BoundedCount(sourceControlBounds.maxCount)),
  label: Schema.String,
  lastFinishedAt: Schema.optional(IsoTimestamp),
  lastOutcome: Schema.Literals(['not-run', 'success', 'warning', 'failed', 'skipped', 'timed-out']),
  lastStartedAt: Schema.optional(IsoTimestamp),
  lastSuccessAt: Schema.optional(IsoTimestamp),
  lifecycle: Schema.Literals(['dormant', 'scheduled', 'queued', 'running', 'pausing']),
  nextDueAt: Schema.optional(IsoTimestamp),
  outputCount: Schema.optional(BoundedCount(sourceControlBounds.maxCount)),
  policy: Schema.Literals(['enabled', 'disabled']),
  progress: Schema.optional(SourceProgressSchema),
  queueDelayMs: Schema.optional(BoundedCount(sourceControlBounds.maxQueueDelayMs)),
  reason: SourceReasonSchema,
  warnings: Schema.Array(SourceWarningSchema).check(Schema.isMaxLength(sourceControlBounds.maxWarningsPerSource)),
}).check(
  Schema.makeFilter((source) => {
    const definition = getCollectionSourceDefinition(source.id);
    return [
      ...(source.label === definition.label ? [] : [{ issue: 'Expected the label of the source', path: ['label'] }]),
      ...(source.cadenceMs === definition.cadenceMs
        ? []
        : [{ issue: 'Expected the cadence of the source', path: ['cadenceMs'] }]),
      ...(isSourceLifecycleConsistent(source)
        ? []
        : [
            {
              issue: 'Expected a lifecycle consistent with the policy, availability and progress',
              path: ['lifecycle'],
            },
          ]),
    ];
  }),
);

type DecodedSourceEntry = typeof SourceEntrySchema.Type;

const SourcePublicationSchema = Schema.Struct({
  acknowledgedRequestGeneration: Generation,
  dirty: Schema.Boolean,
  dirtyGeneration: Generation,
  lastDurationMs: Schema.optional(BoundedCount(sourceControlBounds.maxDurationMs)),
  lastOutcome: Schema.Literals(['not-run', 'success', 'failed']),
  lastPublishedAt: Schema.optional(IsoTimestamp),
  pendingDemand: Schema.Boolean,
  publishedGeneration: Generation,
  queued: Schema.Boolean,
  requestedGeneration: Generation,
  revision: Schema.optional(PublicationRevision),
  rtkCompletedGeneration: Generation,
  rtkRequiredGeneration: Generation,
  running: Schema.Boolean,
}).check(
  Schema.makeFilter((publication) => [
    ...(publication.acknowledgedRequestGeneration <= publication.requestedGeneration
      ? []
      : [{ issue: 'Expected no acknowledgement past the request', path: ['acknowledgedRequestGeneration'] }]),
    ...(publication.publishedGeneration <= publication.dirtyGeneration
      ? []
      : [{ issue: 'Expected no publication past the dirty generation', path: ['publishedGeneration'] }]),
    ...(publication.rtkCompletedGeneration <= publication.rtkRequiredGeneration
      ? []
      : [{ issue: 'Expected no RTK completion past its requirement', path: ['rtkCompletedGeneration'] }]),
    ...(publication.rtkRequiredGeneration <= publication.dirtyGeneration
      ? []
      : [{ issue: 'Expected no RTK requirement past the dirty generation', path: ['rtkRequiredGeneration'] }]),
    ...(publication.queued && publication.running
      ? [{ issue: 'Expected a publication queued or running, not both', path: ['queued'] }]
      : []),
    ...(publication.dirty === publication.dirtyGeneration > publication.publishedGeneration
      ? []
      : [{ issue: 'Expected dirty exactly when the dirty generation is unpublished', path: ['dirty'] }]),
    ...(publication.pendingDemand ===
    (publication.requestedGeneration > publication.acknowledgedRequestGeneration ||
      publication.dirtyGeneration > publication.publishedGeneration)
      ? []
      : [
          {
            issue: 'Expected pending demand exactly when a request or a change is outstanding',
            path: ['pendingDemand'],
          },
        ]),
  ]),
);

type DecodedPublication = typeof SourcePublicationSchema.Type;

const SourceControlSnapshotSchema = Schema.Struct({
  generatedAt: IsoTimestamp,
  generation: Generation,
  instanceId: InstanceId,
  publication: SourcePublicationSchema,
  queueDepth: BoundedCount(sourceControlBounds.maxQueueDepth),
  runningCount: BoundedCount(sourceControlBounds.maxRunningCount),
  sources: Schema.Array(SourceEntrySchema),
}).check(
  Schema.makeFilter(({ publication, queueDepth, runningCount, sources }) => {
    const sourceIds = new Set(sources.map(({ id }) => id));
    const activeCount = sources.filter(({ lifecycle }) => lifecycle === 'running' || lifecycle === 'pausing').length;
    const visiblyQueuedCount = sources.filter(({ lifecycle }) => lifecycle === 'queued').length;
    const completeCatalogue =
      sources.length === collectionSourceDefinitions.length &&
      sourceIds.size === collectionSourceDefinitions.length &&
      collectionSourceIds.every((sourceId) => sourceIds.has(sourceId));
    return [
      ...(completeCatalogue
        ? []
        : [{ issue: 'Expected every source of the catalogue exactly once', path: ['sources'] }]),
      ...(runningCount === activeCount
        ? []
        : [{ issue: 'Expected the count of running and pausing sources', path: ['runningCount'] }]),
      ...(activeCount + (publication.running ? 1 : 0) <= sourceControlBounds.maxRunningCount
        ? []
        : [{ issue: 'Expected no more running work than the running limit', path: ['runningCount'] }]),
      ...(queueDepth >= visiblyQueuedCount + (publication.queued ? 1 : 0)
        ? []
        : [{ issue: 'Expected a queue depth covering the queued work', path: ['queueDepth'] }]),
    ];
  }),
);

type DecodedSnapshot = typeof SourceControlSnapshotSchema.Type;

const SourceControlCommandErrorSchema = Schema.Struct({
  message: BoundedText(),
  reason: BoundedCode,
  tag: Schema.Literal('SourceControlCommandError'),
});

/** The command response around `snapshot`: one shape, two uses (the parser's envelope, the export). */
const commandResponseSchema = <S extends Schema.Top>(snapshot: S) =>
  Schema.Union([
    Schema.Struct({
      accepted: Schema.Union([Schema.Boolean, BoundedCount(collectionSourceIds.length)]),
      ok: Schema.Literal(true),
      snapshot,
    }),
    Schema.Struct({ error: SourceControlCommandErrorSchema, ok: Schema.Literal(false) }),
  ]);

/**
 * The parser's envelope: the snapshot is left to `parseSourceControlSnapshot`, which carries its own
 * size bound and messages (a refused snapshot is reported as such, not as a refused response).
 */
const SourceControlCommandResponseEnvelope = commandResponseSchema(Schema.optional(Schema.Unknown));

/**
 * The whole command response, the snapshot and its serialized bound included. Exported for the web
 * contract's response schema, which validates through Standard Schema rather than through the parser.
 * The parser's bound on the whole response needs no check here: around a snapshot within its own
 * bound, the envelope's bounded fields cannot reach it.
 */
export const SourceControlCommandResponseSchema = commandResponseSchema(
  SourceControlSnapshotSchema.check(serializedWithin(sourceControlBounds.maxSnapshotBytes)),
);

const ReportPublishedEventSchema = Schema.Struct({
  instanceId: InstanceId,
  publishedAt: IsoTimestamp,
  revision: PublicationRevision,
  sourceControlGeneration: NonNegativeSafeInteger,
});

const decodeSourceEntry = decodeOwned(SourceEntrySchema);
const decodeSnapshot = decodeOwned(SourceControlSnapshotSchema);
const decodeCommandResponseEnvelope = decodeOwned(SourceControlCommandResponseEnvelope);
const decodeReportPublishedEvent = decodeOwned(ReportPublishedEventSchema);

// The nested reason, warnings and progress are copied with every key the input held, as the hand
// parser did: an optional key holding `undefined` stays (the characterization table pins it), which
// the exact optional types of the views do not describe, hence the assertions on these three copies.
const copySourceControlEntry = (source: DecodedSourceEntry): SourceControlEntryView => ({
  availability: source.availability,
  cadenceMs: source.cadenceMs,
  id: source.id,
  label: source.label,
  lastOutcome: source.lastOutcome,
  lifecycle: source.lifecycle,
  policy: source.policy,
  reason: { ...source.reason } as SourceReason,
  warnings: source.warnings.map((warning) => ({ ...warning }) as SourceWarning),
  ...(source.durationMs === undefined ? {} : { durationMs: source.durationMs }),
  ...(source.inputCount === undefined ? {} : { inputCount: source.inputCount }),
  ...(source.lastFinishedAt === undefined ? {} : { lastFinishedAt: source.lastFinishedAt }),
  ...(source.lastStartedAt === undefined ? {} : { lastStartedAt: source.lastStartedAt }),
  ...(source.lastSuccessAt === undefined ? {} : { lastSuccessAt: source.lastSuccessAt }),
  ...(source.nextDueAt === undefined ? {} : { nextDueAt: source.nextDueAt }),
  ...(source.outputCount === undefined ? {} : { outputCount: source.outputCount }),
  ...(source.progress === undefined ? {} : { progress: { ...source.progress } as SourceProgress }),
  ...(source.queueDelayMs === undefined ? {} : { queueDelayMs: source.queueDelayMs }),
});

const copyPublication = (publication: DecodedPublication): SourcePublicationView => ({
  acknowledgedRequestGeneration: publication.acknowledgedRequestGeneration,
  dirty: publication.dirty,
  dirtyGeneration: publication.dirtyGeneration,
  lastOutcome: publication.lastOutcome,
  pendingDemand: publication.pendingDemand,
  publishedGeneration: publication.publishedGeneration,
  queued: publication.queued,
  requestedGeneration: publication.requestedGeneration,
  rtkCompletedGeneration: publication.rtkCompletedGeneration,
  rtkRequiredGeneration: publication.rtkRequiredGeneration,
  running: publication.running,
  ...(publication.lastDurationMs === undefined ? {} : { lastDurationMs: publication.lastDurationMs }),
  ...(publication.lastPublishedAt === undefined ? {} : { lastPublishedAt: publication.lastPublishedAt }),
  ...(publication.revision === undefined ? {} : { revision: publication.revision }),
});

const copySnapshot = (snapshot: DecodedSnapshot): SourceControlView => ({
  generatedAt: snapshot.generatedAt,
  generation: snapshot.generation,
  instanceId: snapshot.instanceId,
  publication: copyPublication(snapshot.publication),
  queueDepth: snapshot.queueDepth,
  runningCount: snapshot.runningCount,
  sources: snapshot.sources.map(copySourceControlEntry),
});

export const parseSourceControlEntryView = (value: unknown): SourceControlEntryView => {
  assertSerializedBound(value, sourceControlBounds.maxEventBytes, 'Source control entry');
  const decoded = decodeSourceEntry(value);
  if (Result.isFailure(decoded)) {
    return parseFailure('Source control entry is invalid.');
  }
  return copySourceControlEntry(decoded.success);
};

export const parseSourceControlSnapshot = (value: unknown): SourceControlView => {
  assertSerializedBound(value, sourceControlBounds.maxSnapshotBytes, 'Source control snapshot');
  const decoded = decodeSnapshot(value);
  if (Result.isFailure(decoded)) {
    return parseFailure('Source control snapshot is invalid.');
  }
  return copySnapshot(decoded.success);
};

export const chooseNewestSourceControlSnapshot = (
  current: SourceControlView | null | undefined,
  candidate: SourceControlView,
): SourceControlView => {
  if (!current || current.instanceId !== candidate.instanceId || candidate.generation >= current.generation) {
    return candidate;
  }
  return current;
};

export const parseSourceControlCommandResponse = (value: unknown): SourceControlCommandResponse => {
  assertSerializedBound(
    value,
    sourceControlBounds.maxSnapshotBytes + sourceControlBounds.maxEventBytes,
    'Command response',
  );
  const decoded = decodeCommandResponseEnvelope(value);
  if (Result.isFailure(decoded)) {
    return parseFailure('Source control command response is invalid.');
  }
  const response = decoded.success;
  if (response.ok) {
    return { accepted: response.accepted, ok: true, snapshot: parseSourceControlSnapshot(response.snapshot) };
  }
  return {
    error: { message: response.error.message, reason: response.error.reason, tag: response.error.tag },
    ok: false,
  };
};

export const parseReportPublishedEvent = (value: unknown): ReportPublishedEvent => {
  assertSerializedBound(value, sourceControlBounds.maxEventBytes, 'Report publication event');
  const decoded = decodeReportPublishedEvent(value);
  if (Result.isFailure(decoded)) {
    return parseFailure('Report publication event is invalid.');
  }
  return {
    instanceId: decoded.success.instanceId,
    publishedAt: decoded.success.publishedAt,
    revision: decoded.success.revision,
    sourceControlGeneration: decoded.success.sourceControlGeneration,
  };
};
