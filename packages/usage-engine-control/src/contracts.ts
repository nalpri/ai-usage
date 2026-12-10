// biome-ignore-all lint/style/noExcessiveLinesPerFile: legacy, plan 127
import {
  type CampaignLabelOverrideMutation,
  MAX_CAMPAIGN_KEY_BYTES,
  parseCampaignLabelOverrideMutation,
} from '@ai-usage/report-core/campaign-label';
import { isCanonicalInstant } from '@ai-usage/report-core/canonical-instant';
import { isRecord } from '@ai-usage/report-core/datasets';
// The delegation vocabulary is import-free; the answer shapes are types only. The delegation parsers
// (request, policy, qualification) stay out of this module: the edges run them, the control plane
// checks shape and bounds.
import type { DelegationCancelAnswer, DelegationStartAnswer } from '@ai-usage/report-core/delegation-contracts';
import {
  DELEGATION_BOUNDS,
  DELEGATION_CANCEL_RESULTS,
  DELEGATION_CONFIG_WRITE_RESULTS,
  DELEGATION_IDEMPOTENCY_KEY_PATTERN,
  DELEGATION_JOB_STATES,
  DELEGATION_QUALIFICATION_OUTCOMES,
  DELEGATION_QUALIFICATION_PURPOSES,
  DELEGATION_REFUSAL_REASONS,
  type DelegationConfigWriteResult,
  type DelegationQualificationOutcome,
  type DelegationQualificationPurpose,
} from '@ai-usage/report-core/delegation-vocabulary';
import { type HarnessKey, isHarnessKey } from '@ai-usage/report-core/harness-metadata';
import {
  isMergeConfirmationToken,
  isMergeDocumentDigest,
  type MergePreviewProof,
} from '@ai-usage/report-core/merge-proof';
import { MAX_PORTABLE_USAGE_BYTES, MAX_PORTABLE_USAGE_ROWS } from '@ai-usage/report-core/portable-usage';
import type { ProjectAliasEntry } from '@ai-usage/report-core/project-alias';
import {
  type ProjectGroupConfig,
  type ProjectSourceSelector,
  parseProjectGroupConfigs,
} from '@ai-usage/report-core/project-group';
import {
  type BoundaryIssue,
  boundaryFailureMessage,
  decodeForeign,
  decodeOwned,
  utf8MaxBytes,
} from '@ai-usage/report-core/schema-boundary';
import { isServedRevision, type ServedRevision } from '@ai-usage/report-core/served-revision';
import {
  type CollectionSourceId,
  CollectionSourceIdSchema,
  collectionSourceIds,
  parseReportPublishedEvent,
  parseSourceControlEntryView,
  parseSourceControlSnapshot,
  type ReportPublishedEvent,
  type SourceControlEntryView,
  type SourceControlView,
  sourceControlBounds,
} from '@ai-usage/report-core/source-control';
// The import-free vocabulary module: the shell closure must not pull the launch policy with two arrays.
import type { ReviewAttemptState, ReviewLaunchRefusalReason } from '@ai-usage/report-core/work-attempts-vocabulary';
import { REVIEW_ATTEMPT_STATES, REVIEW_LAUNCH_REFUSAL_REASONS } from '@ai-usage/report-core/work-attempts-vocabulary';
// Likewise for the routing qualification: the parser without the routing policy (ADR 0057).
import { parseRoutingQualification, type RoutingQualification } from '@ai-usage/report-core/work-routing-vocabulary';
import {
  isWorkThreadId,
  parseWorkThreadCommand,
  WORK_THREAD_COMMAND_FAILURES,
  type WorkIntakeCommandResult,
  type WorkThreadCommand,
  type WorkThreadCommandResult,
} from '@ai-usage/report-core/work-thread';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';

export type UsageEngineProtocolVersion = typeof ProtocolVersion.Type;
export type UsageEngineInstanceId = typeof InstanceId.Type;
export type UsageEngineCommandId = typeof CommandId.Type;
export type UsageEngineEventId = typeof EventId.Type;
export type UsageEngineEventSequence = typeof EventSequence.Type;
export type UsageEngineHandoffId = typeof HandoffId.Type;
export type UsageEnginePublicationRevision = ServedRevision;
export type UsageEngineProjectSourceReference = typeof ProjectSourceReference.Type;

// Protocol 4 removed the `replication-status` command that protocol 3 introduced. A version is never
// reused: a long-running protocol-3 engine must fail closed instead of answering a command set that
// no longer matches this contract. Protocol 5 adds `reactivated` to the merge preview result.
export const USAGE_ENGINE_PROTOCOL_VERSION = 5 as UsageEngineProtocolVersion;

const kibibyte = 1024;
const maxOpaqueIdBytes = 160;
/** Native session ids, candidate ids and attempt ids (report-core `REVIEW_ATTEMPT_BOUNDS.maxId`). */
const maxReviewIdentityBytes = 512;
/** A refusal message names a checkout path, so it is allowed more than one status message. */
const maxReviewMessageBytes = 1024;
/**
 * Refusal and status messages of the review-attempt and delegation answers (UTF-8 bytes). Exported
 * on its own rather than in `usageEngineControlBounds`: that object is in the report's first load,
 * and only the engine and tests read this bound.
 */
export const usageEngineMaxReviewMessageBytes = maxReviewMessageBytes;
/** Policy and catalog revisions are 16 hexadecimal characters; the bound leaves room for a later format. */
const maxDelegationRevisionBytes = 64;
/** Config issues one `update-delegation-config` answer lists (the rule bound of the config). */
const maxDelegationConfigIssues = 64;
const DELEGATION_EVALUATION_COMMAND_AUTHORS = ['calling-model', 'operator'] as const;
const DELEGATION_EVALUATION_REFUSAL_REASONS = ['invalid', 'not-ended', 'not-found'] as const;
const maxCommandCompletionEventBytes = sourceControlBounds.maxSnapshotBytes;
const maxStatusBytes = sourceControlBounds.maxSnapshotBytes + 32 * kibibyte;
const maxForegroundEnvelopeBytes = 4 * kibibyte;

export const usageEngineControlBounds = {
  maxCommandBytes: MAX_CAMPAIGN_KEY_BYTES + 4 * kibibyte,
  maxCommandCompletionEventBytes,
  maxCommandResultBytes: 8 * kibibyte,
  maxErrorResponseBytes: 4 * kibibyte,
  maxEventBytes: sourceControlBounds.maxEventBytes,
  maxFilePathBytes: 4 * kibibyte,
  maxForegroundOutcomeBytes: maxStatusBytes + maxCommandCompletionEventBytes + maxForegroundEnvelopeBytes,
  maxMessageBytes: sourceControlBounds.maxMessageLength,
  maxOpaqueIdBytes,
  maxProjectAliases: 500,
  maxProjectAliasMatches: 500,
  maxProjectGroups: 256,
  maxRendezvousBytes: 4 * kibibyte,
  maxSnapshotEventBytes: sourceControlBounds.maxSnapshotBytes + 2 * kibibyte,
  maxStatusEventBytes: sourceControlBounds.maxSnapshotBytes + 34 * kibibyte,
  maxStatusBytes,
  maxTokenBytes: 256,
  minTokenBytes: 32,
} as const;

const opaqueIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/;
const replayEventIdPattern = /^(engine|snapshot):(0|[1-9]\d*)$/;
const boundedCodePattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const projectSourceReferencePattern = /^project-source:[a-f0-9]{64}$/;
const encoder = new TextEncoder();

export type UsageEngineContractErrorReason = 'invalid-contract' | 'protocol-mismatch';

export class UsageEngineContractError extends Error {
  override readonly name = 'UsageEngineContractError';
  readonly reason: UsageEngineContractErrorReason;
  /** Decoding issues (paths and messages, never values) when the failure comes from a schema. */
  readonly issues: readonly BoundaryIssue[];

  constructor(reason: UsageEngineContractErrorReason, message: string, issues: readonly BoundaryIssue[] = []) {
    super(message);
    this.reason = reason;
    this.issues = issues;
  }
}

/** An `invalid-contract` failure: `label` alone, or `<label>: <path> <message>` from the first issue. */
const fail = (label: string, issues: readonly BoundaryIssue[] = []): never => {
  throw new UsageEngineContractError('invalid-contract', boundaryFailureMessage(label, issues), issues);
};

/** A decoder of an owned format that fails as `invalid-contract` under `label`. */
const decoderOf = <S extends Schema.ConstraintDecoder<unknown>>(schema: S, label: string) => {
  const decode = decodeOwned(schema);
  return (value: unknown): S['Type'] => {
    const decoded = decode(value);
    return Result.isSuccess(decoded) ? decoded.success : fail(label, decoded.failure);
  };
};

const decodeProtocolVersionField = decodeForeign(Schema.Struct({ protocolVersion: Schema.Unknown }));

/**
 * Version before structure (ADR 0106): a present, unequal `protocolVersion` is a `protocol-mismatch`
 * whatever else the payload carries. A non-object or a missing version keeps its structural failure.
 */
const assertProtocolVersionFirst = (value: unknown): void => {
  const version = decodeProtocolVersionField(value);
  if (Result.isSuccess(version)) {
    parseUsageEngineProtocolVersion(version.success.protocolVersion);
  }
};

const serializedByteLength = (value: unknown, label: string): number => {
  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) {
      return fail(`${label} is not serializable.`);
    }
    return encoder.encode(serialized).byteLength;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith(label)) {
      throw error;
    }
    return fail(`${label} is not serializable.`);
  }
};

/** Bounds the work spent on hostile input: checked before any decoding. */
const assertSerializedBound = (value: unknown, maximum: number, label: string): void => {
  if (serializedByteLength(value, label) > maximum) {
    fail(`${label} exceeds its byte limit.`);
  }
};

const TRUNCATION_MARKER = '…';
const utf8ByteLengthOfCodePoint = (codePoint: number): number => {
  if (codePoint < 0x80) {
    return 1;
  }
  if (codePoint < 0x8_00) {
    return 2;
  }
  return codePoint < 0x1_00_00 ? 3 : 4;
};

/**
 * The message a review-attempt or delegation answer carries, cut to `maxReviewMessageBytes` UTF-8
 * bytes so the completion the engine publishes always parses: the cut falls on a code-point
 * boundary (never inside a surrogate pair or a multi-byte sequence) and ends with a visible `…`
 * counted inside the budget. A message within the bound is returned unchanged. The producer's
 * stored row keeps its own, larger bound; only the control-plane answer is cut.
 */
export const boundUsageEngineReviewMessage = (message: string): string => {
  if (encoder.encode(message).byteLength <= maxReviewMessageBytes) {
    return message;
  }
  const budget = maxReviewMessageBytes - encoder.encode(TRUNCATION_MARKER).byteLength;
  let bytes = 0;
  let kept = '';
  for (const character of message) {
    const next = bytes + utf8ByteLengthOfCodePoint(character.codePointAt(0) ?? 0);
    if (next > budget) {
      break;
    }
    bytes = next;
    kept += character;
  }
  return `${kept}${TRUNCATION_MARKER}`;
};

/**
 * Serialized UTF-8 bytes the issues of one invalid delegation config answer take at most: half the
 * completion event bound, so the envelope (command, ids, timestamps, revision) always fits beside.
 */
const maxDelegationConfigIssuesBytes = maxCommandCompletionEventBytes / 2;

interface DelegationConfigIssueText {
  readonly path: string;
  readonly reason: string;
}

/**
 * The issues an invalid `update-delegation-config` answer lists: each path and reason cut by
 * `boundUsageEngineReviewMessage`, in order, while both the count (`maxDelegationConfigIssues`) and
 * the serialized size (`maxDelegationConfigIssuesBytes`) leave room for one closing entry; the
 * issues left out are never dropped in silence, the closing entry counts them.
 */
export const boundUsageEngineDelegationConfigIssues = (
  issues: readonly DelegationConfigIssueText[],
): DelegationConfigIssueText[] => {
  const closing = (omitted: number): DelegationConfigIssueText => ({
    path: 'delegation',
    reason: `${omitted} more issue(s) not listed to keep the answer bounded; correct the ones above and save again to see them.`,
  });
  // The closing entry with the widest count this answer could carry, reserved up front.
  const reserved = encoder.encode(JSON.stringify(closing(issues.length))).byteLength + 1;
  const listed: DelegationConfigIssueText[] = [];
  let bytes = 2;
  for (const issue of issues) {
    const entry = {
      path: boundUsageEngineReviewMessage(issue.path),
      reason: boundUsageEngineReviewMessage(issue.reason),
    };
    const size = encoder.encode(JSON.stringify(entry)).byteLength + (listed.length === 0 ? 0 : 1);
    // The last issue needs no room for a closing entry: listing it lists everything.
    const isLast = listed.length === issues.length - 1;
    const byteRoom = isLast ? maxDelegationConfigIssuesBytes : maxDelegationConfigIssuesBytes - reserved;
    const countRoom = isLast ? maxDelegationConfigIssues : maxDelegationConfigIssues - 1;
    if (listed.length >= countRoom || bytes + size > byteRoom) {
      break;
    }
    listed.push(entry);
    bytes += size;
  }
  return listed.length === issues.length ? listed : [...listed, closing(issues.length - listed.length)];
};

/** A non-empty string of at most `maximumBytes` UTF-8 bytes (or possibly empty when `allowEmpty`). */
const BoundedString = (maximumBytes: number, allowEmpty = false) =>
  allowEmpty
    ? Schema.String.check(utf8MaxBytes(maximumBytes))
    : Schema.String.check(Schema.isMinLength(1), utf8MaxBytes(maximumBytes));
const OpaqueId = Schema.String.check(Schema.isPattern(opaqueIdPattern), utf8MaxBytes(maxOpaqueIdBytes));
const NonNegativeSafeInteger = (maximum: number) =>
  Schema.Number.check(Schema.isInt(), Schema.isBetween({ maximum, minimum: 0 }));
const IsoTimestamp = Schema.declare(isCanonicalInstant, { expected: 'a canonical ISO timestamp' });
const MergeConfirmationToken = Schema.declare(isMergeConfirmationToken, { expected: 'a merge confirmation token' });
const MergeDocumentDigest = Schema.declare(isMergeDocumentDigest, { expected: 'a merge document digest' });
const PublicationRevision = Schema.declare(isServedRevision, { expected: 'a canonical opaque identifier' });
/** A nested delegation payload: an object the engine parses; its size is bounded by the command bound. */
const DelegationPayload = Schema.declare(isRecord, { expected: 'an object' });

/** The type of the protocol version; its value is checked by `parseUsageEngineProtocolVersion`. */
const ProtocolVersion = Schema.Number.pipe(Schema.brand('UsageEngineProtocolVersion'));
const InstanceId = OpaqueId.pipe(Schema.brand('UsageEngineInstanceId'));
const CommandId = OpaqueId.pipe(Schema.brand('UsageEngineCommandId'));
const EventId = OpaqueId.pipe(Schema.brand('UsageEngineEventId'));
const HandoffId = OpaqueId.pipe(Schema.brand('UsageEngineHandoffId'));
const EventSequence = NonNegativeSafeInteger(sourceControlBounds.maxGeneration).pipe(
  Schema.brand('UsageEngineEventSequence'),
);
const ProjectSourceReference = Schema.String.check(Schema.isPattern(projectSourceReferencePattern)).pipe(
  Schema.brand('UsageEngineProjectSourceReference'),
);

export const parseUsageEngineProtocolVersion = (value: unknown): UsageEngineProtocolVersion => {
  if (value !== USAGE_ENGINE_PROTOCOL_VERSION) {
    throw new UsageEngineContractError('protocol-mismatch', 'Usage engine protocol version mismatch.');
  }
  return USAGE_ENGINE_PROTOCOL_VERSION;
};

const decodeInstanceId = decoderOf(InstanceId, 'Usage engine instance ID is invalid');
const decodeCommandId = decoderOf(CommandId, 'Usage engine command ID is invalid');
const decodeEventSequence = decoderOf(EventSequence, 'Usage engine event sequence is invalid');
const decodeEventId = decoderOf(EventId, 'Usage engine event ID is invalid');
const decodeHandoffId = decoderOf(HandoffId, 'Usage engine handoff ID is invalid');
const decodePublicationRevision = decoderOf(PublicationRevision, 'Usage engine publication revision is invalid');
const decodeProjectSourceReference = decoderOf(
  ProjectSourceReference,
  'Usage engine project source reference is invalid',
);
const decodeReplayCursorText = decoderOf(
  Schema.String.check(Schema.isPattern(replayEventIdPattern)),
  'Usage engine replay cursor is invalid',
);

export const parseUsageEngineInstanceId = (value: unknown): UsageEngineInstanceId => decodeInstanceId(value);

export const parseUsageEngineCommandId = (value: unknown): UsageEngineCommandId => decodeCommandId(value);

export const parseUsageEngineEventSequence = (value: unknown): UsageEngineEventSequence => decodeEventSequence(value);

export type UsageEngineReplayCursorKind = 'engine' | 'snapshot';

export interface UsageEngineReplayCursor {
  readonly eventId: UsageEngineEventId;
  readonly kind: UsageEngineReplayCursorKind;
  readonly replaySequence: UsageEngineEventSequence;
}

export const usageEngineEventIdFor = (
  kind: UsageEngineReplayCursorKind,
  replaySequence: UsageEngineEventSequence,
): UsageEngineEventId => `${kind}:${replaySequence}` as UsageEngineEventId;

export const parseUsageEngineReplayCursor = (value: unknown): UsageEngineReplayCursor => {
  const [kind, sequence] = decodeReplayCursorText(value).split(':') as [UsageEngineReplayCursorKind, string];
  const replaySequence = parseUsageEngineEventSequence(Number(sequence));
  return {
    eventId: usageEngineEventIdFor(kind, replaySequence),
    kind,
    replaySequence,
  };
};

export const parseUsageEngineEventId = (value: unknown): UsageEngineEventId => decodeEventId(value);

export const parseUsageEngineHandoffId = (value: unknown): UsageEngineHandoffId => decodeHandoffId(value);

export const parseUsageEnginePublicationRevision = (value: unknown): UsageEnginePublicationRevision =>
  decodePublicationRevision(value);

export const parseUsageEngineProjectSourceReference = (value: unknown): UsageEngineProjectSourceReference =>
  decodeProjectSourceReference(value);

export interface UsageEngineProjectGroupReferenceConfig {
  readonly id: string;
  readonly name: string;
  readonly sources: readonly UsageEngineProjectSourceReference[];
}

export type UsageEngineFileInput =
  | {
      readonly handoffId: UsageEngineHandoffId;
      readonly kind: 'inbox-handoff';
    }
  | {
      readonly filePath: string;
      readonly kind: 'operator-file';
    };

export type UsageEngineCommand =
  | { readonly command: 'work-thread'; readonly input: WorkThreadCommand }
  | { readonly command: 'detect-all' }
  | { readonly command: 'collect-fresh-report'; readonly harness: HarnessKey | null; readonly includeCursor: boolean }
  | { readonly command: 'run-all-enabled' }
  | { readonly command: 'run-source'; readonly sourceId: CollectionSourceId }
  | { readonly command: 'publish' }
  | {
      readonly command: 'set-source-enabled';
      readonly enabled: boolean;
      readonly sourceId: CollectionSourceId;
    }
  | {
      readonly command: 'replace-project-groups';
      readonly projectGroups: readonly ProjectGroupConfig[];
    }
  | {
      readonly command: 'replace-project-groups-by-reference';
      readonly projectGroups: readonly UsageEngineProjectGroupReferenceConfig[];
      readonly revision: UsageEnginePublicationRevision;
    }
  | {
      readonly command: 'replace-project-aliases';
      readonly projectAliases: readonly ProjectAliasEntry[];
    }
  | { readonly command: 'set-machine-label'; readonly label: string }
  | ({ readonly command: 'set-campaign-label-override' } & CampaignLabelOverrideMutation)
  | {
      readonly action: 'read-only-review';
      readonly candidateId: string;
      readonly command: 'start-review-attempt';
      readonly target: UsageEngineReviewAttemptTarget;
    }
  | { readonly command: 'qualify-review-routing'; readonly target: UsageEngineReviewAttemptTarget }
  /** The operator declares that the lost attempt's review no longer runs (ADR 0055); nothing is stopped. */
  | { readonly attemptId: string; readonly command: 'release-review-reservation' }
  /**
   * Delegation (ADR 0077). The nested payloads travel as bounded objects: the control plane checks
   * their shape and size, the engine parses them strictly and answers a typed refusal, never a
   * contract failure, when a caller's request or selection does not conform.
   */
  | {
      readonly command: 'qualify-delegation';
      readonly purpose: DelegationQualificationPurpose;
      readonly request: Readonly<Record<string, unknown>>;
    }
  | {
      readonly command: 'start-delegation';
      readonly idempotencyKey: string;
      readonly request: Readonly<Record<string, unknown>>;
      readonly selection: Readonly<Record<string, unknown>>;
    }
  | { readonly command: 'cancel-delegation'; readonly jobId: string }
  /** `automated-check` is the engine's own author and is never accepted from a command. */
  | {
      readonly author: 'calling-model' | 'operator';
      readonly authorLabel: string | null;
      readonly command: 'record-delegation-evaluation';
      readonly evaluation: Readonly<Record<string, unknown>>;
      readonly jobId: string;
    }
  | {
      readonly command: 'update-delegation-config';
      readonly delegation?: Readonly<Record<string, unknown>>;
      readonly executors?: readonly unknown[];
      readonly expectedRevision: string;
      readonly reviewTargets?: readonly unknown[];
    }
  | { readonly attemptId: string; readonly command: 'stop-review-attempt' }
  | { readonly command: 'collect-fresh-quota' }
  | { readonly command: 'import-cursor'; readonly input: UsageEngineFileInput }
  | { readonly command: 'preview-merge'; readonly input: UsageEngineFileInput }
  | ({
      readonly command: 'confirm-merge';
      readonly input: UsageEngineFileInput;
    } & MergePreviewProof);

export interface UsageEngineFreshReportSelection {
  readonly harness: HarnessKey | null;
  readonly includeCursor: boolean;
}

export const usageEngineReportSourceIdsFor = (
  selection: UsageEngineFreshReportSelection,
): readonly CollectionSourceId[] => {
  const cursorIsSelected = selection.includeCursor && (selection.harness === null || selection.harness === 'cursor');
  let sessionSourceIds: CollectionSourceId[];
  if (selection.harness === null) {
    sessionSourceIds = ['claude.sessions', 'codex.sessions', 'opencode.sessions'];
  } else if (selection.harness === 'cursor' && !cursorIsSelected) {
    sessionSourceIds = [];
  } else {
    sessionSourceIds = [`${selection.harness}.sessions`];
  }
  if (cursorIsSelected && selection.harness === null) {
    sessionSourceIds.push('cursor.sessions');
  }
  return [...sessionSourceIds, ...(sessionSourceIds.length === 0 ? [] : (['rtk.savings'] as const))];
};

type UsageEngineFileCommand = Extract<UsageEngineCommand, { readonly input: UsageEngineFileInput }>;
type UsageEngineProjectGroupCommand = Extract<UsageEngineCommand, { readonly command: 'replace-project-groups' }>;
type UsageEngineProjectAliasCommand = Extract<UsageEngineCommand, { readonly command: 'replace-project-aliases' }>;
/** The web never launches a delegation in this version; it qualifies, cancels, evaluates and configures. */
type UsageEngineDelegationStartCommand = Extract<UsageEngineCommand, { readonly command: 'start-delegation' }>;
type UsageEngineCommandWithoutWebPaths = Exclude<
  UsageEngineCommand,
  | UsageEngineDelegationStartCommand
  | UsageEngineFileCommand
  | UsageEngineProjectAliasCommand
  | UsageEngineProjectGroupCommand
>;
type UsageEngineInboxFileInput = Extract<UsageEngineFileInput, { readonly kind: 'inbox-handoff' }>;

export interface WebProjectGroupConfig {
  readonly id: string;
  readonly name: string;
  readonly sources: readonly Omit<ProjectSourceSelector, 'sourcePath'>[];
}

export type WebUsageEngineCommand =
  | UsageEngineCommandWithoutWebPaths
  | {
      readonly command: 'replace-project-groups';
      readonly projectGroups: readonly WebProjectGroupConfig[];
    }
  | {
      readonly command: 'import-cursor' | 'preview-merge';
      readonly input: UsageEngineInboxFileInput;
    }
  | ({
      readonly command: 'confirm-merge';
      readonly input: UsageEngineInboxFileInput;
    } & MergePreviewProof);

const maxMessageBytes = usageEngineControlBounds.maxMessageBytes;
const maxFilePathBytes = usageEngineControlBounds.maxFilePathBytes;

/** A filter that every element key `keyOf` picks is unique, failing with `message`. */
const uniqueBy = <T>(keyOf: (item: T) => unknown, message: string) =>
  Schema.makeFilter<readonly T[]>((items) => new Set(items.map(keyOf)).size === items.length || message);

const HarnessKeyOrNull = Schema.NullOr(
  Schema.declare((value: unknown): value is HarnessKey => typeof value === 'string' && isHarnessKey(value), {
    expected: 'a harness key',
  }),
);
const SourceId = CollectionSourceIdSchema;

const ProjectSource = Schema.Struct({
  gitRemote: Schema.optional(BoundedString(maxFilePathBytes)),
  machineId: Schema.optional(BoundedString(maxFilePathBytes)),
  project: Schema.optional(BoundedString(maxFilePathBytes)),
  sourcePath: Schema.optional(BoundedString(maxFilePathBytes)),
}).check(Schema.makeFilter((source) => Object.keys(source).length > 0 || 'Expected at least one selector field'));

const ProjectGroups = Schema.Array(
  Schema.Struct({
    id: BoundedString(maxMessageBytes),
    name: BoundedString(maxMessageBytes),
    sources: Schema.Array(ProjectSource),
  }),
).check(Schema.isMaxLength(usageEngineControlBounds.maxProjectGroups));

/** Texts the project group editor shows when the save is refused: they keep their wording (plan 148 decision 7). */
const projectGroupReferenceMessages = {
  envelope: 'Usage engine command must be an object.',
  group: 'Usage engine project group reference contains unknown or missing fields.',
  groups: 'Usage engine project group references are invalid or exceed their limit.',
  id: 'Project group ID is invalid or exceeds its byte limit.',
  keys: 'Usage engine replace-project-groups-by-reference command contains unknown fields.',
  kind: 'Usage engine project group reference command kind is invalid.',
  name: 'Project group name is invalid or exceeds its byte limit.',
  revision: 'Usage engine publication revision is invalid.',
  source: 'Usage engine project source reference is invalid.',
  sources: 'Usage engine project group source references are invalid.',
  uniqueIds: 'Usage engine project group reference IDs must be unique.',
  uniqueSources: 'Usage engine project group source references must be unique.',
} as const;

const ProjectGroupReferencesCommand = Schema.Struct({
  command: Schema.Literal('replace-project-groups-by-reference'),
  projectGroups: Schema.Array(
    Schema.Struct({
      id: BoundedString(maxMessageBytes),
      name: BoundedString(maxMessageBytes),
      sources: Schema.Array(ProjectSourceReference).check(
        Schema.isMinLength(1),
        uniqueBy((source: UsageEngineProjectSourceReference) => source, projectGroupReferenceMessages.uniqueSources),
      ),
    }),
  ).check(
    Schema.isMaxLength(usageEngineControlBounds.maxProjectGroups),
    uniqueBy((group: { readonly id: string }) => group.id, projectGroupReferenceMessages.uniqueIds),
  ),
  revision: PublicationRevision,
});
const decodeProjectGroupReferencesCommand = decodeOwned(ProjectGroupReferencesCommand);

const isProjectGroupText = Schema.is(BoundedString(maxMessageBytes));
const isProjectSourceReference = Schema.is(ProjectSourceReference);
const isPublicationRevision = Schema.is(PublicationRevision);

const hasExactFields = (record: Record<string, unknown>, fields: readonly string[]): boolean => {
  const keys = Object.keys(record);
  return keys.length === fields.length && fields.every((field) => Object.hasOwn(record, field));
};

/** The editor text of a group's first fault, in the order the editor's texts were defined. */
const projectGroupReferenceFault = (group: unknown, seenIds: Set<unknown>): string | undefined => {
  if (!(isRecord(group) && hasExactFields(group, ['id', 'name', 'sources']))) {
    return projectGroupReferenceMessages.group;
  }
  if (!(Array.isArray(group.sources) && group.sources.length > 0)) {
    return projectGroupReferenceMessages.sources;
  }
  if (!isProjectGroupText(group.id)) {
    return projectGroupReferenceMessages.id;
  }
  if (seenIds.has(group.id)) {
    return projectGroupReferenceMessages.uniqueIds;
  }
  seenIds.add(group.id);
  if (!group.sources.every(isProjectSourceReference)) {
    return projectGroupReferenceMessages.source;
  }
  if (new Set(group.sources).size !== group.sources.length) {
    return projectGroupReferenceMessages.uniqueSources;
  }
  return isProjectGroupText(group.name) ? undefined : projectGroupReferenceMessages.name;
};

/**
 * The editor text of a command the schema refused. The schema alone decides acceptance; this only
 * picks which fault the editor names when there are several, in a fixed order (command keys, each
 * group in turn, then the revision). It reads the raw value, never a joined issue path, because a key
 * may itself contain a dot. A refusal it cannot name keeps the boundary message, never a guess.
 */
const projectGroupReferenceText = (command: Record<string, unknown>, issues: readonly BoundaryIssue[]): string => {
  if (!hasExactFields(command, ['command', 'projectGroups', 'revision'])) {
    return projectGroupReferenceMessages.keys;
  }
  const groups = command.projectGroups;
  if (!(Array.isArray(groups) && groups.length <= usageEngineControlBounds.maxProjectGroups)) {
    return projectGroupReferenceMessages.groups;
  }
  const seenIds = new Set<unknown>();
  for (const group of groups) {
    const fault = projectGroupReferenceFault(group, seenIds);
    if (fault !== undefined) {
      return fault;
    }
  }
  return isPublicationRevision(command.revision)
    ? boundaryFailureMessage('Usage engine replace-project-groups-by-reference command', issues)
    : projectGroupReferenceMessages.revision;
};

const ProjectAliases = Schema.Array(
  Schema.Struct({
    match: Schema.Array(BoundedString(maxFilePathBytes)).check(
      Schema.isMaxLength(usageEngineControlBounds.maxProjectAliasMatches),
    ),
    name: BoundedString(maxMessageBytes),
  }),
).check(Schema.isMaxLength(usageEngineControlBounds.maxProjectAliases));

const FileInput = Schema.Union([
  Schema.Struct({ handoffId: HandoffId, kind: Schema.Literal('inbox-handoff') }),
  Schema.Struct({
    filePath: BoundedString(maxFilePathBytes).check(
      Schema.makeFilter((filePath: string) => !filePath.includes('\0') || 'Expected a path without NUL'),
    ),
    kind: Schema.Literal('operator-file'),
  }),
]);

const ReviewAttemptTarget = Schema.Struct({
  desktopSessionId: Schema.optional(Schema.NullOr(BoundedString(maxReviewIdentityBytes))),
  harness: BoundedString(maxMessageBytes),
  sourceSessionId: BoundedString(maxReviewIdentityBytes),
});

const reviewAttemptTarget = (target: typeof ReviewAttemptTarget.Type): UsageEngineReviewAttemptTarget => ({
  desktopSessionId: target.desktopSessionId ?? null,
  harness: target.harness,
  sourceSessionId: target.sourceSessionId,
});

const DelegationJobId = BoundedString(maxReviewIdentityBytes);
const DelegationRevision = BoundedString(maxDelegationRevisionBytes);
const commandOnly = <const Name extends string>(name: Name) => Schema.Struct({ command: Schema.Literal(name) });

/** The command shapes that decode to exactly the command they carry. */
const plainCommandSchemas = [
  commandOnly('collect-fresh-quota'),
  commandOnly('detect-all'),
  commandOnly('publish'),
  commandOnly('run-all-enabled'),
  Schema.Struct({ command: Schema.Literal('cancel-delegation'), jobId: DelegationJobId }),
  Schema.Struct({
    command: Schema.Literal('collect-fresh-report'),
    harness: HarnessKeyOrNull,
    includeCursor: Schema.Boolean,
  }),
  Schema.Struct({ command: Schema.Literals(['import-cursor', 'preview-merge']), input: FileInput }),
  Schema.Struct({
    command: Schema.Literal('qualify-delegation'),
    purpose: Schema.Literals(DELEGATION_QUALIFICATION_PURPOSES),
    request: DelegationPayload,
  }),
  Schema.Struct({
    author: Schema.Literals(DELEGATION_EVALUATION_COMMAND_AUTHORS),
    authorLabel: Schema.NullOr(BoundedString(maxMessageBytes)),
    command: Schema.Literal('record-delegation-evaluation'),
    evaluation: DelegationPayload,
    jobId: DelegationJobId,
  }),
  Schema.Struct({
    attemptId: BoundedString(maxReviewIdentityBytes),
    command: Schema.Literals(['release-review-reservation', 'stop-review-attempt']),
  }),
  Schema.Struct({ command: Schema.Literal('replace-project-aliases'), projectAliases: ProjectAliases }),
  Schema.Struct({ command: Schema.Literal('run-source'), sourceId: SourceId }),
  Schema.Struct({ command: Schema.Literal('set-machine-label'), label: BoundedString(maxMessageBytes) }),
  Schema.Struct({ command: Schema.Literal('set-source-enabled'), enabled: Schema.Boolean, sourceId: SourceId }),
  Schema.Struct({
    command: Schema.Literal('start-delegation'),
    idempotencyKey: Schema.String.check(Schema.isPattern(DELEGATION_IDEMPOTENCY_KEY_PATTERN)),
    request: DelegationPayload,
    selection: DelegationPayload,
  }),
  Schema.Struct({
    command: Schema.Literal('confirm-merge'),
    confirmationToken: MergeConfirmationToken,
    documentDigest: MergeDocumentDigest,
    input: FileInput,
  }),
] as const;

type CommandParser = (value: unknown) => UsageEngineCommand;

const commandLabel = (command: string): string => `Usage engine ${command} command is invalid`;

const decodeWorkThreadEnvelope = decoderOf(
  Schema.Struct({ command: Schema.Literal('work-thread'), input: Schema.Unknown }),
  commandLabel('work-thread'),
);
const decodeProjectGroupsCommand = decoderOf(
  Schema.Struct({ command: Schema.Literal('replace-project-groups'), projectGroups: ProjectGroups }),
  commandLabel('replace-project-groups'),
);
const decodeReviewAttemptCommand = decoderOf(
  Schema.Struct({
    action: Schema.Literal('read-only-review'),
    candidateId: BoundedString(maxReviewIdentityBytes),
    command: Schema.Literal('start-review-attempt'),
    target: ReviewAttemptTarget,
  }),
  commandLabel('start-review-attempt'),
);
const decodeRoutingCommand = decoderOf(
  Schema.Struct({ command: Schema.Literal('qualify-review-routing'), target: ReviewAttemptTarget }),
  commandLabel('qualify-review-routing'),
);
const decodeDelegationConfigCommand = decoderOf(
  Schema.Struct({
    command: Schema.Literal('update-delegation-config'),
    delegation: Schema.optional(DelegationPayload),
    executors: Schema.optional(Schema.Array(Schema.Unknown)),
    expectedRevision: DelegationRevision,
    reviewTargets: Schema.optional(Schema.Array(Schema.Unknown)),
  }),
  commandLabel('update-delegation-config'),
);
const decodeCampaignLabelCommand = decoderOf(
  Schema.Struct({
    campaignKey: Schema.Unknown,
    command: Schema.Literal('set-campaign-label-override'),
    label: Schema.Unknown,
  }),
  commandLabel('set-campaign-label-override'),
);

const commandParsers = new Map<string, CommandParser>([
  ...plainCommandSchemas.flatMap((schema): [string, CommandParser][] => {
    const commandSchema = schema.fields.command;
    const names: readonly string[] = 'literals' in commandSchema ? commandSchema.literals : [commandSchema.literal];
    return names.map((name) => [name, decoderOf(schema, commandLabel(name)) as CommandParser]);
  }),
  [
    'work-thread',
    (value) => {
      const input = parseWorkThreadCommand(decodeWorkThreadEnvelope(value).input);
      return input === null
        ? fail(commandLabel('work-thread'), [{ message: 'Expected a valid work-thread command', path: 'input' }])
        : { command: 'work-thread', input };
    },
  ],
  [
    'replace-project-groups',
    (value) => {
      const groups = decodeProjectGroupsCommand(value).projectGroups.map((group) => ({
        id: group.id,
        name: group.name,
        sources: group.sources.map((source) =>
          Object.fromEntries(Object.entries(source).filter(([, field]) => field !== undefined)),
        ),
      }));
      try {
        return {
          command: 'replace-project-groups',
          projectGroups: parseProjectGroupConfigs(groups).map((group) => ({
            id: group.id,
            name: group.name,
            sources: group.sources.map((source) => ({ ...source })),
          })),
        };
      } catch {
        return fail('Usage engine project groups are invalid.');
      }
    },
  ],
  ['replace-project-groups-by-reference', (value) => parseUsageEngineProjectGroupReferenceCommand(value)],
  [
    'start-review-attempt',
    (value) => {
      const command = decodeReviewAttemptCommand(value);
      return { ...command, target: reviewAttemptTarget(command.target) };
    },
  ],
  [
    'qualify-review-routing',
    (value) => ({ command: 'qualify-review-routing', target: reviewAttemptTarget(decodeRoutingCommand(value).target) }),
  ],
  [
    'update-delegation-config',
    (value) => {
      const { delegation, executors, expectedRevision, reviewTargets } = decodeDelegationConfigCommand(value);
      if (delegation === undefined && executors === undefined && reviewTargets === undefined) {
        return fail('Usage engine update-delegation-config command names no section to write.');
      }
      return {
        command: 'update-delegation-config',
        ...(delegation === undefined ? {} : { delegation }),
        ...(executors === undefined ? {} : { executors }),
        expectedRevision,
        ...(reviewTargets === undefined ? {} : { reviewTargets }),
      };
    },
  ],
  [
    'set-campaign-label-override',
    (value) => {
      const { campaignKey, label } = decodeCampaignLabelCommand(value);
      try {
        return {
          command: 'set-campaign-label-override',
          ...parseCampaignLabelOverrideMutation({ campaignKey, label }),
        };
      } catch (error) {
        return fail(error instanceof Error ? error.message : 'Usage engine campaign label command is invalid.');
      }
    },
  ],
]);

const decodeCommandEnvelope = decodeForeign(Schema.Struct({ command: Schema.String }));

/** The command kind, after the serialized bound; an envelope that names none fails here. */
const requireCommandKind = (value: unknown): string => {
  assertSerializedBound(value, usageEngineControlBounds.maxCommandBytes, 'Usage engine command');
  const envelope = decodeCommandEnvelope(value);
  if (Result.isFailure(envelope)) {
    // The exact text: the project group editor shows it (see `projectGroupReferenceMessages`).
    throw new UsageEngineContractError('invalid-contract', projectGroupReferenceMessages.envelope, envelope.failure);
  }
  return envelope.success.command;
};

type ProjectGroupsByReferenceCommand = Extract<
  UsageEngineCommand,
  { readonly command: 'replace-project-groups-by-reference' }
>;

/**
 * The one command the report builds in the browser (project groups edited in Analysis). It has its
 * own parser so the report's first load carries this command's validation only, not every engine
 * command's; `parseUsageEngineCommand` and the web projection answer it identically. Its failure
 * texts reach the editor, so they keep their wording.
 */
export const parseUsageEngineProjectGroupReferenceCommand = (value: unknown): ProjectGroupsByReferenceCommand => {
  if (requireCommandKind(value) !== 'replace-project-groups-by-reference') {
    return fail(projectGroupReferenceMessages.kind);
  }
  const decoded = decodeProjectGroupReferencesCommand(value);
  if (Result.isFailure(decoded)) {
    throw new UsageEngineContractError(
      'invalid-contract',
      projectGroupReferenceText(value as Record<string, unknown>, decoded.failure),
      decoded.failure,
    );
  }
  return decoded.success;
};

export const parseUsageEngineCommand = (value: unknown): UsageEngineCommand => {
  const parse = commandParsers.get(requireCommandKind(value));
  return parse === undefined ? fail('Usage engine command kind is unknown.') : parse(value);
};

export const parseWebUsageEngineCommand = (value: unknown): WebUsageEngineCommand => {
  const command = parseUsageEngineCommand(value);
  if (
    command.command === 'import-cursor' ||
    command.command === 'preview-merge' ||
    command.command === 'confirm-merge'
  ) {
    if (command.input.kind === 'operator-file') {
      return fail('Web usage engine commands cannot name operator file paths.');
    }
    if (command.command === 'confirm-merge') {
      return {
        command: 'confirm-merge',
        confirmationToken: command.confirmationToken,
        documentDigest: command.documentDigest,
        input: command.input,
      };
    }
    return { command: command.command, input: command.input };
  }
  if (command.command === 'replace-project-groups') {
    return {
      command: 'replace-project-groups',
      projectGroups: command.projectGroups.map((group) => ({
        id: group.id,
        name: group.name,
        sources: group.sources.map((source) => {
          if (source.sourcePath !== undefined) {
            return fail('Web usage engine project groups cannot name source paths.');
          }
          return {
            ...(source.gitRemote === undefined ? {} : { gitRemote: source.gitRemote }),
            ...(source.machineId === undefined ? {} : { machineId: source.machineId }),
            ...(source.project === undefined ? {} : { project: source.project }),
          };
        }),
      })),
    };
  }
  if (command.command === 'replace-project-aliases') {
    return fail('Web usage engine commands cannot replace path-bearing project aliases.');
  }
  if (command.command === 'start-delegation') {
    return fail('Web usage engine commands cannot start a delegation.');
  }
  return command;
};

export interface UsageEngineCommandRequest {
  readonly command: UsageEngineCommand;
  readonly commandId: UsageEngineCommandId;
  readonly protocolVersion: UsageEngineProtocolVersion;
}

const decodeCommandRequest = decoderOf(
  Schema.Struct({ command: Schema.Unknown, commandId: CommandId, protocolVersion: Schema.Unknown }),
  'Usage engine command request is invalid',
);

export const parseUsageEngineCommandRequest = (value: unknown): UsageEngineCommandRequest => {
  assertSerializedBound(value, usageEngineControlBounds.maxCommandBytes, 'Usage engine command request');
  assertProtocolVersionFirst(value);
  const request = decodeCommandRequest(value);
  return {
    command: parseUsageEngineCommand(request.command),
    commandId: request.commandId,
    protocolVersion: parseUsageEngineProtocolVersion(request.protocolVersion),
  };
};

const USAGE_ENGINE_ERROR_CODES = [
  'aborted',
  'authentication-failed',
  'command-failed',
  'command-rejected',
  'engine-busy',
  'engine-unavailable',
  'invalid-response',
  'merge-invalid-input',
  'merge-invalid-json',
  'merge-self-merge',
  'merge-store-failed',
  'preview-stale',
  'project-groups-stale',
  'protocol-mismatch',
  'request-too-large',
  'response-too-large',
  'timeout',
  'transport-failed',
] as const;

export type UsageEngineErrorCode = (typeof USAGE_ENGINE_ERROR_CODES)[number];

export interface UsageEngineErrorPayload {
  readonly code: UsageEngineErrorCode;
  readonly message: string;
}

const ErrorPayload = Schema.Struct({
  code: Schema.Literals(USAGE_ENGINE_ERROR_CODES),
  message: BoundedString(usageEngineControlBounds.maxMessageBytes),
});

export type UsageEngineCommandResult =
  | {
      readonly admission: 'accepted' | 'coalesced';
      readonly commandId: UsageEngineCommandId;
      readonly instanceId: UsageEngineInstanceId;
      readonly ok: true;
      readonly protocolVersion: UsageEngineProtocolVersion;
    }
  | {
      readonly commandId: UsageEngineCommandId;
      readonly error: UsageEngineErrorPayload;
      readonly instanceId: UsageEngineInstanceId;
      readonly ok: false;
      readonly protocolVersion: UsageEngineProtocolVersion;
    };

const decodeCommandResultEnvelope = decodeForeign(Schema.Struct({ ok: Schema.Boolean }));
const decodeAcceptedCommandResult = decoderOf(
  Schema.Struct({
    admission: Schema.Literals(['accepted', 'coalesced']),
    commandId: CommandId,
    instanceId: InstanceId,
    ok: Schema.Literal(true),
    protocolVersion: Schema.Unknown,
  }),
  'Usage engine command result is invalid',
);
const decodeRejectedCommandResult = decoderOf(
  Schema.Struct({
    commandId: CommandId,
    error: ErrorPayload,
    instanceId: InstanceId,
    ok: Schema.Literal(false),
    protocolVersion: Schema.Unknown,
  }),
  'Usage engine command result is invalid',
);

export const parseUsageEngineCommandResult = (value: unknown): UsageEngineCommandResult => {
  assertSerializedBound(value, usageEngineControlBounds.maxCommandResultBytes, 'Usage engine command result');
  assertProtocolVersionFirst(value);
  const envelope = decodeCommandResultEnvelope(value);
  if (Result.isFailure(envelope)) {
    return fail('Usage engine command result is invalid', envelope.failure);
  }
  if (envelope.success.ok) {
    const accepted = decodeAcceptedCommandResult(value);
    return { ...accepted, protocolVersion: parseUsageEngineProtocolVersion(accepted.protocolVersion) };
  }
  const rejected = decodeRejectedCommandResult(value);
  return { ...rejected, protocolVersion: parseUsageEngineProtocolVersion(rejected.protocolVersion) };
};

export type UsageEngineCommandCancellationDisposition = 'already-completed' | 'cancelled' | 'cancelling' | 'finishing';

export interface UsageEngineCommandCancellationResult {
  readonly commandId: UsageEngineCommandId;
  readonly disposition: UsageEngineCommandCancellationDisposition;
  readonly instanceId: UsageEngineInstanceId;
  readonly protocolVersion: UsageEngineProtocolVersion;
}

const decodeCommandCancellationResult = decoderOf(
  Schema.Struct({
    commandId: CommandId,
    disposition: Schema.Literals(['already-completed', 'cancelled', 'cancelling', 'finishing']),
    instanceId: InstanceId,
    protocolVersion: Schema.Unknown,
  }),
  'Usage engine cancellation result is invalid',
);

export const parseUsageEngineCommandCancellationResult = (value: unknown): UsageEngineCommandCancellationResult => {
  assertSerializedBound(value, usageEngineControlBounds.maxCommandResultBytes, 'Usage engine cancellation result');
  assertProtocolVersionFirst(value);
  const result = decodeCommandCancellationResult(value);
  return { ...result, protocolVersion: parseUsageEngineProtocolVersion(result.protocolVersion) };
};

export type UsageEngineCommandName = UsageEngineCommand['command'];

export interface UsageEngineMergeImportResult {
  readonly deleted: number;
  readonly fleetChanged: boolean;
  readonly inserted: number;
  /** The part of `updated` whose stored row was retired or superseded: rows the merge brings back to active. */
  readonly reactivated: number;
  readonly superseded: number;
  readonly unchanged: number;
  readonly updated: number;
  readonly warnings: number;
}

export interface UsageEngineMergePreviewOutput extends MergePreviewProof {
  readonly bundle: {
    readonly generatedAt: string;
    readonly machineId: string;
    readonly machineLabel: string;
  };
  readonly bytes: number;
  readonly kind: 'merge-preview';
  readonly result: UsageEngineMergeImportResult;
  readonly rows: number;
  readonly warningCount: number;
  readonly warningItems: readonly string[];
}

export interface UsageEngineCursorImportOutput {
  readonly alreadyImported: boolean;
  readonly artifactName: string;
  readonly kind: 'cursor-import';
}

export interface UsageEngineCollectionOutput {
  readonly kind: 'collection';
  readonly publication: UsageEngineCurrentPublication;
  readonly sources: readonly SourceControlEntryView[];
}

export interface UsageEngineMachineOutput {
  readonly kind: 'machine';
  readonly machine: { readonly id: string; readonly label: string };
}

export interface UsageEngineReviewAttemptTarget {
  /** The Claude Desktop session that declared the transcript, when the cockpit knows it. */
  readonly desktopSessionId: string | null;
  /** The target session's harness key (`claude`, `codex`, ...). */
  readonly harness: string;
  readonly sourceSessionId: string;
}

/**
 * What a `start-review-attempt` command answers: the attempt row the engine created or reused, and
 * the typed refusal when the policy launched nothing. A refusal is a decision, not an engine failure,
 * so it travels in a succeeded completion.
 */
export interface UsageEngineReviewAttemptOutput {
  readonly attempt: { readonly attemptId: string; readonly reused: boolean; readonly state: ReviewAttemptState };
  readonly kind: 'review-attempt';
  readonly refusal: { readonly message: string; readonly reason: ReviewLaunchRefusalReason } | null;
}

/**
 * What a `qualify-review-routing` command answers (ADR 0057): the decision the engine took from the
 * executor observation it has just run, the declarations re-read from the home config and the
 * stored quota. A decision, not report data; it starts nothing.
 */
export interface UsageEngineRoutingQualificationOutput {
  readonly kind: 'routing-qualification';
  readonly qualification: RoutingQualification;
}

/**
 * What a `release-review-reservation` command answers (ADR 0055): `released` with the evidence
 * recorded (`process-absent` when the scan could look and found nothing, otherwise the operator's
 * declaration), `process-found` when a process still carries the attempt's marker (nothing is
 * released, stopped or adopted), or `not-held` when the attempt holds no reservation.
 */
export interface UsageEngineReviewReservationReleaseOutput {
  readonly attemptId: string;
  readonly evidence: 'operator-declared-ended' | 'process-absent' | null;
  readonly kind: 'review-reservation-release';
  readonly pids: readonly number[];
  readonly releasedAt: string | null;
  readonly result: 'not-held' | 'process-found' | 'released';
}

/**
 * The qualification as the control plane carries it (ADR 0077): its version, id and outcome are
 * checked here with its byte bound; every other field travels as the engine produced it, and an
 * edge runs `parseDelegationQualification` (report-core) before trusting any of them.
 */
export interface UsageEngineDelegationQualificationEnvelope {
  readonly outcome: DelegationQualificationOutcome;
  readonly qualificationId: string;
  readonly schemaVersion: 1;
}

export interface UsageEngineDelegationQualificationOutput {
  readonly kind: 'delegation-qualification';
  readonly qualification: UsageEngineDelegationQualificationEnvelope;
}

/** A refusal is a decision recorded as data, so it travels in a succeeded completion. */
export interface UsageEngineDelegationStartOutput extends DelegationStartAnswer {
  readonly kind: 'delegation-start';
}

export interface UsageEngineDelegationCancelOutput extends DelegationCancelAnswer {
  readonly kind: 'delegation-cancel';
}

export type UsageEngineDelegationEvaluationRefusalReason = (typeof DELEGATION_EVALUATION_REFUSAL_REASONS)[number];

export interface UsageEngineDelegationEvaluationOutput {
  readonly evaluationId: string | null;
  readonly kind: 'delegation-evaluation';
  readonly refusal: { readonly message: string; readonly reason: UsageEngineDelegationEvaluationRefusalReason } | null;
}

export interface UsageEngineDelegationConfigOutput {
  /** Config paths and reasons, never values; empty unless `result` is `invalid`. */
  readonly issues: readonly { readonly path: string; readonly reason: string }[];
  readonly kind: 'delegation-config';
  readonly result: DelegationConfigWriteResult;
  /** The policy revision after the write, or the current one when nothing was written. */
  readonly revision: string;
}

/** An interrupt request is not confirmation that the native turn or its descendants stopped. */
export interface UsageEngineReviewAttemptStopOutput {
  readonly attemptId: string;
  readonly kind: 'review-attempt-stop';
  readonly result: 'requested' | 'not-owned' | 'already-ended';
}

export interface UsageEnginePublicationOutput {
  readonly kind: 'publication';
  readonly publication: UsageEngineCurrentPublication;
}

export interface UsageEngineWorkThreadOutput {
  readonly kind: 'work-thread';
  readonly result: WorkThreadCommandResult | WorkIntakeCommandResult;
}

interface UsageEngineCommandCompletionBase {
  readonly commandId: UsageEngineCommandId;
  readonly completedAt: string;
}

export type UsageEngineCommandCompletion =
  | (UsageEngineCommandCompletionBase & {
      readonly command: 'work-thread';
      readonly output: UsageEngineWorkThreadOutput;
      readonly state: 'succeeded';
    })
  | (UsageEngineCommandCompletionBase & {
      readonly command: 'preview-merge';
      readonly output: UsageEngineMergePreviewOutput;
      readonly state: 'succeeded';
    })
  | (UsageEngineCommandCompletionBase & {
      readonly command: 'import-cursor';
      readonly output: UsageEngineCursorImportOutput;
      readonly state: 'succeeded';
    })
  | (UsageEngineCommandCompletionBase & {
      readonly command: 'collect-fresh-quota' | 'collect-fresh-report';
      readonly output: UsageEngineCollectionOutput;
      readonly state: 'succeeded';
    })
  | (UsageEngineCommandCompletionBase & {
      readonly command: 'set-machine-label';
      readonly output: UsageEngineMachineOutput;
      readonly state: 'succeeded';
    })
  | (UsageEngineCommandCompletionBase & {
      readonly command: 'publish';
      readonly output: UsageEnginePublicationOutput;
      readonly state: 'succeeded';
    })
  | (UsageEngineCommandCompletionBase & {
      readonly command: 'start-review-attempt';
      readonly output: UsageEngineReviewAttemptOutput;
      readonly state: 'succeeded';
    })
  | (UsageEngineCommandCompletionBase & {
      readonly command: 'qualify-review-routing';
      readonly output: UsageEngineRoutingQualificationOutput;
      readonly state: 'succeeded';
    })
  | (UsageEngineCommandCompletionBase & {
      readonly command: 'release-review-reservation';
      readonly output: UsageEngineReviewReservationReleaseOutput;
      readonly state: 'succeeded';
    })
  | (UsageEngineCommandCompletionBase & {
      readonly command: 'qualify-delegation';
      readonly output: UsageEngineDelegationQualificationOutput;
      readonly state: 'succeeded';
    })
  | (UsageEngineCommandCompletionBase & {
      readonly command: 'start-delegation';
      readonly output: UsageEngineDelegationStartOutput;
      readonly state: 'succeeded';
    })
  | (UsageEngineCommandCompletionBase & {
      readonly command: 'cancel-delegation';
      readonly output: UsageEngineDelegationCancelOutput;
      readonly state: 'succeeded';
    })
  | (UsageEngineCommandCompletionBase & {
      readonly command: 'record-delegation-evaluation';
      readonly output: UsageEngineDelegationEvaluationOutput;
      readonly state: 'succeeded';
    })
  | (UsageEngineCommandCompletionBase & {
      readonly command: 'update-delegation-config';
      readonly output: UsageEngineDelegationConfigOutput;
      readonly state: 'succeeded';
    })
  | (UsageEngineCommandCompletionBase & {
      readonly command: 'stop-review-attempt';
      readonly output: UsageEngineReviewAttemptStopOutput;
      readonly state: 'succeeded';
    })
  | (UsageEngineCommandCompletionBase & {
      readonly command: Exclude<
        UsageEngineCommandName,
        | 'cancel-delegation'
        | 'collect-fresh-quota'
        | 'collect-fresh-report'
        | 'import-cursor'
        | 'preview-merge'
        | 'publish'
        | 'qualify-delegation'
        | 'record-delegation-evaluation'
        | 'set-machine-label'
        | 'start-delegation'
        | 'start-review-attempt'
        | 'qualify-review-routing'
        | 'release-review-reservation'
        | 'update-delegation-config'
        | 'stop-review-attempt'
        | 'work-thread'
      >;
      readonly output: { readonly kind: 'none' };
      readonly state: 'succeeded';
    })
  | (UsageEngineCommandCompletionBase & {
      readonly command: UsageEngineCommandName;
      readonly error: UsageEngineErrorPayload;
      readonly state: 'failed';
    });

const CommandName = Schema.Literals([
  'cancel-delegation',
  'collect-fresh-report',
  'collect-fresh-quota',
  'confirm-merge',
  'detect-all',
  'import-cursor',
  'preview-merge',
  'publish',
  'qualify-delegation',
  'qualify-review-routing',
  'record-delegation-evaluation',
  'release-review-reservation',
  'replace-project-aliases',
  'replace-project-groups',
  'replace-project-groups-by-reference',
  'run-all-enabled',
  'run-source',
  'set-campaign-label-override',
  'set-machine-label',
  'set-source-enabled',
  'start-delegation',
  'start-review-attempt',
  'update-delegation-config',
  'stop-review-attempt',
  'work-thread',
] satisfies readonly UsageEngineCommandName[]);

const MergeCount = NonNegativeSafeInteger(MAX_PORTABLE_USAGE_ROWS);
const MergeWarningCount = NonNegativeSafeInteger(Number.MAX_SAFE_INTEGER);

const MergeImportResult = Schema.Struct({
  deleted: MergeCount,
  fleetChanged: Schema.Boolean,
  inserted: MergeCount,
  reactivated: MergeCount,
  superseded: MergeCount,
  unchanged: MergeCount,
  updated: MergeCount,
  warnings: MergeWarningCount,
});

// The merge service truncates preview warnings before they cross this boundary
// (MAX_MANUAL_MERGE_PREVIEW_WARNINGS / MAX_PREVIEW_WARNING_CHARACTERS in @ai-usage/usage-merge).
// Both truncations count UTF-16 code units, so these ceilings do too: a byte bound would reject a
// legitimately truncated multi-byte warning.
const MAX_MERGE_PREVIEW_WARNING_ITEMS = 20;
const MAX_MERGE_PREVIEW_WARNING_ITEM_CHARACTERS = 512;

const MergePreviewOutput = Schema.Struct({
  bundle: Schema.Struct({
    generatedAt: IsoTimestamp,
    machineId: BoundedString(maxOpaqueIdBytes),
    // Machine labels are one domain value across rename, export, and preview. Use the same UTF-8 byte
    // bound as the engine command instead of a second character-based cap that rejects valid exports.
    machineLabel: BoundedString(maxMessageBytes),
  }),
  bytes: NonNegativeSafeInteger(MAX_PORTABLE_USAGE_BYTES),
  confirmationToken: MergeConfirmationToken,
  documentDigest: MergeDocumentDigest,
  kind: Schema.Literal('merge-preview'),
  result: MergeImportResult,
  rows: MergeCount,
  warningCount: MergeWarningCount,
  warningItems: Schema.Array(Schema.String.check(Schema.isMaxLength(MAX_MERGE_PREVIEW_WARNING_ITEM_CHARACTERS))).check(
    Schema.isMaxLength(MAX_MERGE_PREVIEW_WARNING_ITEMS),
  ),
}).check(
  Schema.makeFilter(({ result, rows, warningCount, warningItems }) => [
    ...(result.deleted + result.inserted + result.superseded + result.unchanged + result.updated === rows
      ? []
      : [{ issue: 'Expected the classified counts to add up to the row count', path: ['rows'] }]),
    // `reactivated` is a part of `updated`, not a sixth classification, so it stays out of the sum above.
    ...(result.reactivated <= result.updated
      ? []
      : [{ issue: 'Expected no more reactivated rows than updated rows', path: ['result', 'reactivated'] }]),
    // The items are an excerpt of the counted warnings, so more excerpts than warnings is incoherent:
    // the panel would list rows its own summary denies exist.
    ...(warningItems.length <= warningCount
      ? []
      : [{ issue: 'Expected no more warning items than warnings', path: ['warningItems'] }]),
  ]),
);
const decodeMergePreviewOutput = decoderOf(MergePreviewOutput, 'Usage engine merge preview output is invalid');

export const parseUsageEngineMergePreviewOutput = (value: unknown): UsageEngineMergePreviewOutput => {
  const output = decodeMergePreviewOutput(value);
  return { ...output, warningItems: Object.freeze([...output.warningItems]) };
};

const decodeCursorImportOutput = decoderOf(
  Schema.Struct({
    alreadyImported: Schema.Boolean,
    artifactName: BoundedString(maxFilePathBytes).check(
      Schema.makeFilter(
        (name: string) =>
          !(name === '.' || name === '..' || name.includes('/') || name.includes('\\')) || 'Expected a file name',
      ),
    ),
    kind: Schema.Literal('cursor-import'),
  }),
  'Usage engine Cursor import output is invalid',
);

export const parseUsageEngineCursorImportOutput = (value: unknown): UsageEngineCursorImportOutput =>
  decodeCursorImportOutput(value);

const RequiredPublication = Schema.Struct({ publishedAt: IsoTimestamp, revision: PublicationRevision });

const decodeCollectionOutput = decoderOf(
  Schema.Struct({
    kind: Schema.Literal('collection'),
    publication: RequiredPublication,
    sources: Schema.Array(Schema.Unknown).check(Schema.isMaxLength(collectionSourceIds.length)),
  }),
  'Usage engine collection output is invalid',
);

export const parseUsageEngineCollectionOutput = (value: unknown): UsageEngineCollectionOutput => {
  const output = decodeCollectionOutput(value);
  const sources = output.sources.map(parseSourceControlEntryView);
  if (new Set(sources.map(({ id }) => id)).size !== sources.length) {
    return fail('Usage engine collection output contains duplicate sources.');
  }
  return { kind: 'collection', publication: output.publication, sources };
};

const decodeMachineOutput = decoderOf(
  Schema.Struct({
    kind: Schema.Literal('machine'),
    machine: Schema.Struct({ id: BoundedString(maxOpaqueIdBytes), label: BoundedString(maxMessageBytes) }),
  }),
  'Usage engine machine output is invalid',
);

export const parseUsageEngineMachineOutput = (value: unknown): UsageEngineMachineOutput => decodeMachineOutput(value);

const decodePublicationOutput = decoderOf(
  Schema.Struct({ kind: Schema.Literal('publication'), publication: RequiredPublication }),
  'Usage engine publication output is invalid',
);

export const parseUsageEnginePublicationOutput = (value: unknown): UsageEnginePublicationOutput =>
  decodePublicationOutput(value);

const decodeReviewAttemptOutput = decoderOf(
  Schema.Struct({
    attempt: Schema.Struct({
      attemptId: BoundedString(maxReviewIdentityBytes),
      reused: Schema.Boolean,
      state: Schema.Literals(REVIEW_ATTEMPT_STATES),
    }),
    kind: Schema.Literal('review-attempt'),
    refusal: Schema.NullOr(
      Schema.Struct({
        message: BoundedString(maxReviewMessageBytes),
        reason: Schema.Literals(REVIEW_LAUNCH_REFUSAL_REASONS),
      }),
    ),
  }),
  'Usage engine review attempt output is invalid',
);

export const parseUsageEngineReviewAttemptOutput = (value: unknown): UsageEngineReviewAttemptOutput =>
  decodeReviewAttemptOutput(value);

const decodeRoutingQualificationOutput = decoderOf(
  Schema.Struct({ kind: Schema.Literal('routing-qualification'), qualification: Schema.Unknown }),
  'Usage engine routing qualification output is invalid',
);

export const parseUsageEngineRoutingQualificationOutput = (value: unknown): UsageEngineRoutingQualificationOutput => {
  const qualification = parseRoutingQualification(decodeRoutingQualificationOutput(value).qualification);
  if (qualification === null) {
    return fail('Usage engine routing qualification is invalid or exceeds its bounds.');
  }
  return { kind: 'routing-qualification', qualification };
};

const RESERVATION_RELEASE_RESULTS = ['not-held', 'process-found', 'released'] as const;
const RESERVATION_RELEASE_EVIDENCE = ['operator-declared-ended', 'process-absent'] as const;
const MAX_RELEASE_PIDS = 16;

const decodeReviewAttemptStopOutput = decoderOf(
  Schema.Struct({
    attemptId: BoundedString(maxReviewIdentityBytes),
    kind: Schema.Literal('review-attempt-stop'),
    result: Schema.Literals(['requested', 'not-owned', 'already-ended']),
  }),
  'Usage engine review stop output is invalid',
);

export const parseUsageEngineReviewAttemptStopOutput = (value: unknown): UsageEngineReviewAttemptStopOutput =>
  decodeReviewAttemptStopOutput(value);

const decodeReviewReservationReleaseOutput = decoderOf(
  Schema.Struct({
    attemptId: BoundedString(maxReviewIdentityBytes),
    evidence: Schema.NullOr(Schema.Literals(RESERVATION_RELEASE_EVIDENCE)),
    kind: Schema.Literal('review-reservation-release'),
    pids: Schema.Array(Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0))).check(
      Schema.isMaxLength(MAX_RELEASE_PIDS),
    ),
    releasedAt: Schema.NullOr(IsoTimestamp),
    result: Schema.Literals(RESERVATION_RELEASE_RESULTS),
  }),
  'Usage engine review reservation release output is invalid',
);

export const parseUsageEngineReviewReservationReleaseOutput = (
  value: unknown,
): UsageEngineReviewReservationReleaseOutput => decodeReviewReservationReleaseOutput(value);

/**
 * The qualification envelope: version, id and outcome are checked; every other field travels as the
 * engine produced it (an edge runs `parseDelegationQualification` before trusting it).
 */
const decodeDelegationQualificationOutput = decoderOf(
  Schema.Struct({
    kind: Schema.Literal('delegation-qualification'),
    qualification: Schema.StructWithRest(
      Schema.Struct({
        outcome: Schema.Literals(DELEGATION_QUALIFICATION_OUTCOMES),
        qualificationId: BoundedString(maxReviewIdentityBytes),
        schemaVersion: Schema.Literal(1),
      }),
      [Schema.Record(Schema.String, Schema.Unknown)],
    ),
  }),
  'Usage engine delegation qualification output is invalid',
);

export const parseUsageEngineDelegationQualificationOutput = (
  value: unknown,
): UsageEngineDelegationQualificationOutput => {
  const { qualification } = decodeDelegationQualificationOutput(value);
  assertSerializedBound(
    qualification,
    DELEGATION_BOUNDS.maxQualificationBytes,
    'Usage engine delegation qualification',
  );
  return { kind: 'delegation-qualification', qualification };
};

const DelegationRefusal = Schema.NullOr(
  Schema.Struct({
    message: BoundedString(maxReviewMessageBytes),
    reason: Schema.Literals(DELEGATION_REFUSAL_REASONS),
  }),
);

const decodeDelegationStartOutput = decoderOf(
  Schema.Struct({
    job: Schema.NullOr(
      Schema.Struct({ jobId: DelegationJobId, reused: Schema.Boolean, state: Schema.Literals(DELEGATION_JOB_STATES) }),
    ),
    kind: Schema.Literal('delegation-start'),
    refusal: DelegationRefusal,
  }).check(
    Schema.makeFilter(
      ({ job, refusal }) => job !== null || refusal !== null || { issue: 'Expected a job or a refusal', path: ['job'] },
    ),
  ),
  'Usage engine delegation start output is invalid',
);

export const parseUsageEngineDelegationStartOutput = (value: unknown): UsageEngineDelegationStartOutput =>
  decodeDelegationStartOutput(value);

const decodeDelegationCancelOutput = decoderOf(
  Schema.Struct({
    jobId: DelegationJobId,
    kind: Schema.Literal('delegation-cancel'),
    result: Schema.Literals(DELEGATION_CANCEL_RESULTS),
    state: Schema.NullOr(Schema.Literals(DELEGATION_JOB_STATES)),
  }),
  'Usage engine delegation cancel output is invalid',
);

export const parseUsageEngineDelegationCancelOutput = (value: unknown): UsageEngineDelegationCancelOutput =>
  decodeDelegationCancelOutput(value);

const decodeDelegationEvaluationOutput = decoderOf(
  Schema.Struct({
    evaluationId: Schema.NullOr(DelegationJobId),
    kind: Schema.Literal('delegation-evaluation'),
    refusal: Schema.NullOr(
      Schema.Struct({
        message: BoundedString(maxReviewMessageBytes),
        reason: Schema.Literals(DELEGATION_EVALUATION_REFUSAL_REASONS),
      }),
    ),
  }).check(
    Schema.makeFilter(
      ({ evaluationId, refusal }) =>
        (evaluationId === null) !== (refusal === null) || {
          issue: 'Expected an evaluation id or a refusal, not both',
          path: ['evaluationId'],
        },
    ),
  ),
  'Usage engine delegation evaluation output is invalid',
);

export const parseUsageEngineDelegationEvaluationOutput = (value: unknown): UsageEngineDelegationEvaluationOutput =>
  decodeDelegationEvaluationOutput(value);

const decodeDelegationConfigOutput = decoderOf(
  Schema.Struct({
    issues: Schema.Array(
      Schema.Struct({ path: BoundedString(maxReviewMessageBytes), reason: BoundedString(maxReviewMessageBytes) }),
    ).check(Schema.isMaxLength(maxDelegationConfigIssues)),
    kind: Schema.Literal('delegation-config'),
    result: Schema.Literals(DELEGATION_CONFIG_WRITE_RESULTS),
    revision: DelegationRevision,
  }).check(
    Schema.makeFilter(
      ({ issues, result }) =>
        (result === 'invalid') === issues.length > 0 || {
          issue: 'Expected issues exactly when the configuration is invalid',
          path: ['issues'],
        },
    ),
  ),
  'Usage engine delegation config output is invalid',
);

export const parseUsageEngineDelegationConfigOutput = (value: unknown): UsageEngineDelegationConfigOutput =>
  decodeDelegationConfigOutput(value);

const WorkThreadRevision = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1));

const decodeWorkThreadOutput = decoderOf(
  Schema.Struct({
    kind: Schema.Literal('work-thread'),
    result: Schema.Union([
      Schema.Struct({
        applied: Schema.Boolean,
        followRevision: WorkThreadRevision,
        ok: Schema.Literal(true),
        threadId: Schema.NullOr(Schema.declare(isWorkThreadId, { expected: 'a work thread id' })),
      }),
      Schema.Struct({
        currentRevision: Schema.NullOr(WorkThreadRevision),
        failure: Schema.Literals(WORK_THREAD_COMMAND_FAILURES),
        message: BoundedString(maxMessageBytes),
        ok: Schema.Literal(false),
      }),
    ]),
  }),
  'Usage engine work-thread output is invalid',
);

export const parseUsageEngineWorkThreadOutput = (value: unknown): UsageEngineWorkThreadOutput =>
  decodeWorkThreadOutput(value);

const NoneOutput = Schema.Struct({ kind: Schema.Literal('none') });
const decodeNoneOutput = decoderOf(NoneOutput, 'Only a preview command may carry merge preview output');

/** The output parser of each command that answers one; every other command answers `{ kind: 'none' }`. */
const completionOutputParsers = new Map<UsageEngineCommandName, (value: unknown) => unknown>([
  ['cancel-delegation', parseUsageEngineDelegationCancelOutput],
  ['collect-fresh-quota', parseUsageEngineCollectionOutput],
  ['collect-fresh-report', parseUsageEngineCollectionOutput],
  ['import-cursor', parseUsageEngineCursorImportOutput],
  ['preview-merge', parseUsageEngineMergePreviewOutput],
  ['publish', parseUsageEnginePublicationOutput],
  ['qualify-delegation', parseUsageEngineDelegationQualificationOutput],
  ['qualify-review-routing', parseUsageEngineRoutingQualificationOutput],
  ['record-delegation-evaluation', parseUsageEngineDelegationEvaluationOutput],
  ['release-review-reservation', parseUsageEngineReviewReservationReleaseOutput],
  ['set-machine-label', parseUsageEngineMachineOutput],
  ['start-delegation', parseUsageEngineDelegationStartOutput],
  ['start-review-attempt', parseUsageEngineReviewAttemptOutput],
  ['stop-review-attempt', parseUsageEngineReviewAttemptStopOutput],
  ['update-delegation-config', parseUsageEngineDelegationConfigOutput],
  ['work-thread', parseUsageEngineWorkThreadOutput],
]);

const decodeCompletionState = decodeForeign(Schema.Struct({ state: Schema.String }));
const decodeFailedCompletion = decoderOf(
  Schema.Struct({
    command: CommandName,
    commandId: CommandId,
    completedAt: IsoTimestamp,
    error: ErrorPayload,
    state: Schema.Literal('failed'),
  }),
  'Usage engine failed command completion is invalid',
);
const decodeSucceededCompletion = decoderOf(
  Schema.Struct({
    command: CommandName,
    commandId: CommandId,
    completedAt: IsoTimestamp,
    output: Schema.Unknown,
    state: Schema.Literal('succeeded'),
  }),
  'Usage engine successful command completion is invalid',
);

export const parseUsageEngineCommandCompletion = (value: unknown): UsageEngineCommandCompletion => {
  assertSerializedBound(
    value,
    usageEngineControlBounds.maxCommandCompletionEventBytes,
    'Usage engine command completion',
  );
  const envelope = decodeCompletionState(value);
  if (Result.isFailure(envelope)) {
    return fail('Usage engine command completion is invalid', envelope.failure);
  }
  if (envelope.success.state === 'failed') {
    return decodeFailedCompletion(value);
  }
  if (envelope.success.state !== 'succeeded') {
    return fail('Usage engine command completion state is invalid', [
      { message: 'Expected "failed" or "succeeded"', path: 'state' },
    ]);
  }
  const completion = decodeSucceededCompletion(value);
  const parseOutput = completionOutputParsers.get(completion.command) ?? decodeNoneOutput;
  // The map pairs each command with its own output parser, which the completion union cannot express.
  return { ...completion, output: parseOutput(completion.output) } as UsageEngineCommandCompletion;
};

export type UsageEngineForegroundOutcome =
  | {
      readonly completion: UsageEngineCommandCompletion;
      readonly instanceId: UsageEngineInstanceId;
      readonly kind: 'command-completed';
      readonly protocolVersion: UsageEngineProtocolVersion;
      readonly status: UsageEngineStatus;
    }
  | {
      readonly kind: 'admission-rejected';
      readonly result: Extract<UsageEngineCommandResult, { readonly ok: false }>;
    };

const decodeOutcomeKind = decodeForeign(Schema.Struct({ kind: Schema.String }));
const decodeCompletedOutcome = decoderOf(
  Schema.Struct({
    completion: Schema.Unknown,
    instanceId: InstanceId,
    kind: Schema.Literal('command-completed'),
    protocolVersion: Schema.Unknown,
    status: Schema.Unknown,
  }),
  'Usage engine completed foreground outcome is invalid',
);
const decodeRejectedOutcome = decoderOf(
  Schema.Struct({ kind: Schema.Literal('admission-rejected'), result: Schema.Unknown }),
  'Usage engine rejected foreground outcome is invalid',
);

export const parseUsageEngineForegroundOutcome = (value: unknown): UsageEngineForegroundOutcome => {
  assertSerializedBound(value, usageEngineControlBounds.maxForegroundOutcomeBytes, 'Usage engine foreground outcome');
  assertProtocolVersionFirst(value);
  const envelope = decodeOutcomeKind(value);
  if (Result.isFailure(envelope)) {
    return fail('Usage engine foreground outcome is invalid', envelope.failure);
  }
  if (envelope.success.kind === 'command-completed') {
    const outcome = decodeCompletedOutcome(value);
    const status = parseUsageEngineStatus(outcome.status);
    if (status.instanceId !== outcome.instanceId) {
      return fail('Usage engine foreground outcome has inconsistent instance identities.');
    }
    return {
      completion: parseUsageEngineCommandCompletion(outcome.completion),
      instanceId: outcome.instanceId,
      kind: 'command-completed',
      protocolVersion: parseUsageEngineProtocolVersion(outcome.protocolVersion),
      status,
    };
  }
  if (envelope.success.kind === 'admission-rejected') {
    const result = parseUsageEngineCommandResult(decodeRejectedOutcome(value).result);
    if (result.ok) {
      return fail('Usage engine rejected foreground outcome must contain a rejected admission.');
    }
    return { kind: 'admission-rejected', result };
  }
  return fail('Usage engine foreground outcome kind is unknown.');
};

export type UsageEngineReadiness = 'starting' | 'ready' | 'degraded' | 'stopping';

export interface UsageEngineDegradedReason {
  readonly code: string;
  readonly message?: string;
}

export interface UsageEngineCurrentPublication {
  readonly publishedAt: string;
  readonly revision: UsageEnginePublicationRevision;
}

export interface UsageEngineStatus {
  readonly currentPublication: UsageEngineCurrentPublication | null;
  readonly degradedReason: UsageEngineDegradedReason | null;
  readonly generatedAt: string;
  readonly generation: number;
  readonly instanceId: UsageEngineInstanceId;
  readonly protocolVersion: UsageEngineProtocolVersion;
  readonly readiness: UsageEngineReadiness;
  readonly sourceControl: SourceControlView;
  readonly storeSchemaVersion: number | null;
}

const UsageEngineStatusFields = Schema.Struct({
  currentPublication: Schema.NullOr(RequiredPublication),
  degradedReason: Schema.NullOr(
    Schema.Struct({
      code: Schema.String.check(Schema.isPattern(boundedCodePattern)),
      message: Schema.optional(BoundedString(maxMessageBytes)),
    }),
  ),
  generatedAt: IsoTimestamp,
  generation: NonNegativeSafeInteger(sourceControlBounds.maxGeneration),
  instanceId: InstanceId,
  protocolVersion: Schema.Unknown,
  readiness: Schema.Literals(['starting', 'ready', 'degraded', 'stopping']),
  sourceControl: Schema.Unknown,
  storeSchemaVersion: Schema.NullOr(NonNegativeSafeInteger(Number.MAX_SAFE_INTEGER)),
}).check(
  Schema.makeFilter(({ degradedReason, readiness, storeSchemaVersion }) => [
    ...((readiness === 'degraded') === (degradedReason !== null)
      ? []
      : [{ issue: 'Expected a degraded reason exactly when the engine is degraded', path: ['degradedReason'] }]),
    ...(readiness === 'ready' && (storeSchemaVersion === null || storeSchemaVersion === 0)
      ? [{ issue: 'Expected a compatible store schema when the engine is ready', path: ['storeSchemaVersion'] }]
      : []),
  ]),
);
const decodeStatus = decoderOf(UsageEngineStatusFields, 'Usage engine status is invalid');

/** The rules that compare the status with its parsed source-control snapshot, each with its path. */
const statusSnapshotIssues = (
  status: typeof UsageEngineStatusFields.Type,
  sourceControl: SourceControlView,
): BoundaryIssue[] => [
  ...(sourceControl.instanceId === status.instanceId
    ? []
    : [{ message: 'Expected the source-control snapshot of this instance', path: 'sourceControl.instanceId' }]),
  ...((status.currentPublication?.revision ?? undefined) === sourceControl.publication.revision
    ? []
    : [{ message: 'Expected the published revision of the source-control snapshot', path: 'currentPublication' }]),
  ...(status.currentPublication === null ||
  status.currentPublication.publishedAt === sourceControl.publication.lastPublishedAt
    ? []
    : [
        {
          message: 'Expected the publication time of the source-control snapshot',
          path: 'currentPublication.publishedAt',
        },
      ]),
];

export const parseUsageEngineStatus = (value: unknown): UsageEngineStatus => {
  assertSerializedBound(value, usageEngineControlBounds.maxStatusBytes, 'Usage engine status');
  assertProtocolVersionFirst(value);
  const status = decodeStatus(value);
  const sourceControl = parseSourceControlSnapshot(status.sourceControl);
  const inconsistencies = statusSnapshotIssues(status, sourceControl);
  if (inconsistencies.length > 0) {
    return fail('Usage engine status is inconsistent', inconsistencies);
  }
  const { degradedReason } = status;
  return {
    currentPublication: status.currentPublication,
    degradedReason:
      degradedReason === null
        ? null
        : {
            code: degradedReason.code,
            ...(degradedReason.message === undefined ? {} : { message: degradedReason.message }),
          },
    generatedAt: status.generatedAt,
    generation: status.generation,
    instanceId: status.instanceId,
    protocolVersion: parseUsageEngineProtocolVersion(status.protocolVersion),
    readiness: status.readiness,
    sourceControl,
    storeSchemaVersion: status.storeSchemaVersion,
  };
};

export type UsageEngineEvent =
  | {
      readonly completion: UsageEngineCommandCompletion;
      readonly event: 'command-completed';
      readonly eventId: UsageEngineEventId;
      readonly instanceId: UsageEngineInstanceId;
      readonly sequence: UsageEngineEventSequence;
    }
  | {
      readonly event: 'status';
      readonly eventId: UsageEngineEventId;
      readonly instanceId: UsageEngineInstanceId;
      readonly sequence: UsageEngineEventSequence;
      readonly status: UsageEngineStatus;
    }
  | {
      readonly event: 'source-control';
      readonly eventId: UsageEngineEventId;
      readonly instanceId: UsageEngineInstanceId;
      readonly sequence: UsageEngineEventSequence;
      readonly snapshot: SourceControlView;
    }
  | {
      readonly event: 'report-published';
      readonly eventId: UsageEngineEventId;
      readonly instanceId: UsageEngineInstanceId;
      readonly publication: ReportPublishedEvent;
      readonly sequence: UsageEngineEventSequence;
    };

const eventBounds = new Map<string, number>([
  ['command-completed', usageEngineControlBounds.maxCommandCompletionEventBytes],
  ['report-published', usageEngineControlBounds.maxEventBytes],
  ['status', usageEngineControlBounds.maxStatusEventBytes],
]);

const eventDecoder = <const Kind extends string, const Payload extends string>(kind: Kind, payload: Payload) =>
  decoderOf(
    Schema.Struct({
      event: Schema.Literal(kind),
      eventId: EventId,
      instanceId: InstanceId,
      sequence: EventSequence,
      ...({ [payload]: Schema.Unknown } as Record<Payload, typeof Schema.Unknown>),
    }),
    `Usage engine ${kind} event is invalid`,
  );

const decodeEventKind = decodeForeign(Schema.Struct({ event: Schema.String }));
const decodeCompletionEvent = eventDecoder('command-completed', 'completion');
const decodeStatusEvent = eventDecoder('status', 'status');
const decodeSourceControlEvent = eventDecoder('source-control', 'snapshot');
const decodePublicationEvent = eventDecoder('report-published', 'publication');
/** Every event names its instance; a payload of another instance is incoherent. */
const sameInstance = (event: string, payloadInstanceId: string, instanceId: string): void => {
  if (payloadInstanceId !== instanceId) {
    fail(`Usage engine ${event} event has inconsistent instance identities.`);
  }
};

export const parseUsageEngineEvent = (value: unknown): UsageEngineEvent => {
  const kind = decodeEventKind(value);
  if (Result.isFailure(kind)) {
    return fail('Usage engine event is invalid', kind.failure);
  }
  const event = kind.success.event;
  assertSerializedBound(
    value,
    eventBounds.get(event) ?? usageEngineControlBounds.maxSnapshotEventBytes,
    'Usage engine event',
  );
  if (event === 'command-completed') {
    const decoded = decodeCompletionEvent(value);
    return { ...decoded, completion: parseUsageEngineCommandCompletion(decoded.completion) };
  }
  if (event === 'status') {
    const decoded = decodeStatusEvent(value);
    const status = parseUsageEngineStatus(decoded.status);
    sameInstance(event, status.instanceId, decoded.instanceId);
    return { ...decoded, status };
  }
  if (event === 'source-control') {
    const decoded = decodeSourceControlEvent(value);
    const snapshot = parseSourceControlSnapshot(decoded.snapshot);
    sameInstance(event, snapshot.instanceId, decoded.instanceId);
    return { ...decoded, snapshot };
  }
  if (event === 'report-published') {
    const decoded = decodePublicationEvent(value);
    const publication = parseReportPublishedEvent(decoded.publication);
    sameInstance(event, publication.instanceId, decoded.instanceId);
    return { ...decoded, publication };
  }
  return fail('Usage engine event kind is unknown.');
};

export interface UsageEngineErrorResponse {
  readonly error: UsageEngineErrorPayload;
  readonly instanceId?: UsageEngineInstanceId;
  readonly ok: false;
  readonly protocolVersion: UsageEngineProtocolVersion;
}

const decodeErrorResponse = decoderOf(
  Schema.Struct({
    error: ErrorPayload,
    instanceId: Schema.optionalKey(InstanceId),
    ok: Schema.Literal(false),
    protocolVersion: Schema.Unknown,
  }),
  'Usage engine error response is invalid',
);

export const parseUsageEngineErrorResponse = (value: unknown): UsageEngineErrorResponse => {
  assertSerializedBound(value, usageEngineControlBounds.maxErrorResponseBytes, 'Usage engine error response');
  assertProtocolVersionFirst(value);
  const { error, instanceId, protocolVersion } = decodeErrorResponse(value);
  return {
    error,
    ...(instanceId === undefined ? {} : { instanceId }),
    ok: false,
    protocolVersion: parseUsageEngineProtocolVersion(protocolVersion),
  };
};

export type UsageEngineRetryOperation = 'command' | 'events' | 'status';
export type UsageEngineRetryDisposition = 'never' | 'reconnect' | 'safe-request' | 'same-command-id';

export const classifyUsageEngineRetry = (
  code: UsageEngineErrorCode,
  operation: UsageEngineRetryOperation,
): UsageEngineRetryDisposition => {
  if (
    code === 'aborted' ||
    code === 'authentication-failed' ||
    code === 'command-failed' ||
    code === 'command-rejected' ||
    code === 'invalid-response' ||
    code === 'merge-invalid-input' ||
    code === 'merge-invalid-json' ||
    code === 'merge-self-merge' ||
    code === 'merge-store-failed' ||
    code === 'preview-stale' ||
    code === 'project-groups-stale' ||
    code === 'protocol-mismatch' ||
    code === 'request-too-large' ||
    code === 'response-too-large'
  ) {
    return 'never';
  }
  if (operation === 'command') {
    return 'same-command-id';
  }
  return operation === 'events' ? 'reconnect' : 'safe-request';
};
