// biome-ignore-all lint/style/noExcessiveLinesPerFile: legacy, plan 127
import {
  type CampaignLabelOverrideMutation,
  MAX_CAMPAIGN_KEY_BYTES,
  parseCampaignLabelOverrideMutation,
} from '@ai-usage/report-core/campaign-label';
import { parseCanonicalInstant } from '@ai-usage/report-core/canonical-instant';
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
  type DelegationJobState,
  type DelegationQualificationOutcome,
  type DelegationQualificationPurpose,
  type DelegationRefusalReason,
} from '@ai-usage/report-core/delegation-vocabulary';
import { type HarnessKey, isHarnessKey } from '@ai-usage/report-core/harness-metadata';
import {
  isMergeConfirmationToken,
  isMergeDocumentDigest,
  type MergePreviewProof,
  parseMergePreviewProof,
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
  collectionSourceIds,
  isCollectionSourceId,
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
// no longer matches this contract.
export const USAGE_ENGINE_PROTOCOL_VERSION = 4 as UsageEngineProtocolVersion;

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

const hasExactKeys = (record: Record<string, unknown>, expected: readonly string[]): boolean => {
  const actual = Object.keys(record).sort();
  const sortedExpected = [...expected].sort();
  return actual.length === sortedExpected.length && actual.every((key, index) => key === sortedExpected[index]);
};

const hasOnlyKeys = (record: Record<string, unknown>, allowed: readonly string[]): boolean => {
  const allowedKeys = new Set(allowed);
  return Object.keys(record).every((key) => allowedKeys.has(key));
};

const isOneOf = <const Values extends readonly string[]>(values: Values, value: unknown): value is Values[number] =>
  typeof value === 'string' && (values as readonly string[]).includes(value);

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

const isBoundedString = (value: unknown, maximumBytes: number, allowEmpty = false): value is string =>
  typeof value === 'string' && (allowEmpty || value.length > 0) && encoder.encode(value).byteLength <= maximumBytes;

const parseBoundedString = (value: unknown, maximumBytes: number, label: string, allowEmpty = false): string => {
  if (!isBoundedString(value, maximumBytes, allowEmpty)) {
    return fail(`${label} is invalid or exceeds its byte limit.`);
  }
  return value;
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

const parseNonNegativeSafeInteger = (value: unknown, maximum: number, label: string): number => {
  if (!(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= maximum)) {
    return fail(`${label} is invalid.`);
  }
  return value;
};

const parseIsoTimestamp = (value: unknown, label: string): string => {
  try {
    return parseCanonicalInstant(value, label);
  } catch {
    return fail(`${label} is invalid.`);
  }
};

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
const SourceId = Schema.declare(isCollectionSourceId, { expected: 'a collection source ID' });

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

const projectGroupReferenceFields = new Set(['id', 'name', 'sources']);

/** The editor-facing text of the first issue of a refused reference command. */
const projectGroupReferenceText = (command: Record<string, unknown>, issue: BoundaryIssue): string => {
  if (
    issue.message === projectGroupReferenceMessages.uniqueIds ||
    issue.message === projectGroupReferenceMessages.uniqueSources
  ) {
    return issue.message;
  }
  const [key = '', index, field, ...rest] = issue.path.split('.');
  if (!((key === 'projectGroups' || key === 'revision') && Object.hasOwn(command, key))) {
    return projectGroupReferenceMessages.keys;
  }
  if (key === 'revision') {
    return projectGroupReferenceMessages.revision;
  }
  if (index === undefined) {
    return projectGroupReferenceMessages.groups;
  }
  const group = (command.projectGroups as readonly Record<string, unknown>[])[Number(index)] ?? {};
  if (field === undefined || !(projectGroupReferenceFields.has(field) && Object.hasOwn(group, field))) {
    return projectGroupReferenceMessages.group;
  }
  if (field === 'sources') {
    return rest.length === 0 ? projectGroupReferenceMessages.sources : projectGroupReferenceMessages.source;
  }
  return field === 'id' ? projectGroupReferenceMessages.id : projectGroupReferenceMessages.name;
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
const parseDelegationJobId = (value: unknown): string =>
  parseBoundedString(value, maxReviewIdentityBytes, 'Usage engine delegation job id');
const parseDelegationRevision = (value: unknown, label: string): string =>
  parseBoundedString(value, maxDelegationRevisionBytes, label);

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
    confirmationToken: Schema.declare(isMergeConfirmationToken, { expected: 'a merge confirmation token' }),
    documentDigest: Schema.declare(isMergeDocumentDigest, { expected: 'a merge document digest' }),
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
    const [first] = decoded.failure;
    throw new UsageEngineContractError(
      'invalid-contract',
      first === undefined
        ? projectGroupReferenceMessages.keys
        : projectGroupReferenceText(value as Record<string, unknown>, first),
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

const parseErrorPayload = decoderOf(ErrorPayload, 'Usage engine error payload is invalid');

export type UsageEngineCommandName = UsageEngineCommand['command'];

export interface UsageEngineMergeImportResult {
  readonly deleted: number;
  readonly fleetChanged: boolean;
  readonly inserted: number;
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

const usageEngineCommandNames = new Set<UsageEngineCommandName>([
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
]);

const parseUsageEngineCommandName = (value: unknown): UsageEngineCommandName => {
  if (!(typeof value === 'string' && usageEngineCommandNames.has(value as UsageEngineCommandName))) {
    return fail('Usage engine completion command kind is unknown.');
  }
  return value as UsageEngineCommandName;
};

const parseMergeCount = (value: unknown, label: string): number =>
  parseNonNegativeSafeInteger(value, MAX_PORTABLE_USAGE_ROWS, label);

const parseMergeWarningCount = (value: unknown, label: string): number =>
  parseNonNegativeSafeInteger(value, Number.MAX_SAFE_INTEGER, label);

const parseMergeImportResult = (value: unknown): UsageEngineMergeImportResult => {
  if (
    !(
      isRecord(value) &&
      hasExactKeys(value, ['deleted', 'fleetChanged', 'inserted', 'superseded', 'unchanged', 'updated', 'warnings']) &&
      typeof value.fleetChanged === 'boolean'
    )
  ) {
    return fail('Usage engine merge result contains unknown or missing fields.');
  }
  return {
    deleted: parseMergeCount(value.deleted, 'Usage engine merge deleted count'),
    fleetChanged: value.fleetChanged,
    inserted: parseMergeCount(value.inserted, 'Usage engine merge inserted count'),
    superseded: parseMergeCount(value.superseded, 'Usage engine merge superseded count'),
    unchanged: parseMergeCount(value.unchanged, 'Usage engine merge unchanged count'),
    updated: parseMergeCount(value.updated, 'Usage engine merge updated count'),
    warnings: parseMergeWarningCount(value.warnings, 'Usage engine merge warning count'),
  };
};

const assertMergeResultRows = (result: UsageEngineMergeImportResult, rows: number): void => {
  const classifiedRows = result.deleted + result.inserted + result.superseded + result.unchanged + result.updated;
  if (classifiedRows !== rows) {
    fail('Usage engine merge result counts do not match its row count.');
  }
};

// The merge service truncates preview warnings before they cross this boundary
// (MAX_MANUAL_MERGE_PREVIEW_WARNINGS / MAX_PREVIEW_WARNING_CHARACTERS in @ai-usage/usage-merge).
// Both truncations count UTF-16 code units, so these ceilings do too: a byte bound would reject a
// legitimately truncated multi-byte warning.
const MAX_MERGE_PREVIEW_WARNING_ITEMS = 20;
const MAX_MERGE_PREVIEW_WARNING_ITEM_CHARACTERS = 512;

const parseMergePreviewBundle = (value: unknown): UsageEngineMergePreviewOutput['bundle'] => {
  if (!(isRecord(value) && hasExactKeys(value, ['generatedAt', 'machineId', 'machineLabel']))) {
    return fail('Usage engine merge preview bundle contains unknown or missing fields.');
  }
  return {
    generatedAt: parseIsoTimestamp(value.generatedAt, 'Usage engine merge preview bundle timestamp'),
    machineId: parseBoundedString(value.machineId, maxOpaqueIdBytes, 'Usage engine merge preview bundle machine ID'),
    // Machine labels are one domain value across rename, export, and preview. Use the same UTF-8 byte
    // bound as the engine command instead of a second character-based cap that rejects valid exports.
    machineLabel: parseBoundedString(
      value.machineLabel,
      usageEngineControlBounds.maxMessageBytes,
      'Usage engine merge preview bundle machine label',
    ),
  };
};

const parseMergePreviewWarningItems = (value: unknown): readonly string[] => {
  if (!(Array.isArray(value) && value.length <= MAX_MERGE_PREVIEW_WARNING_ITEMS)) {
    return fail('Usage engine merge preview warning items are invalid.');
  }
  return Object.freeze(
    value.map((item) => {
      if (!(typeof item === 'string' && item.length <= MAX_MERGE_PREVIEW_WARNING_ITEM_CHARACTERS)) {
        return fail('Usage engine merge preview warning item is invalid or exceeds its length limit.');
      }
      return item;
    }),
  );
};

export const parseUsageEngineMergePreviewOutput = (value: unknown): UsageEngineMergePreviewOutput => {
  if (
    !(
      isRecord(value) &&
      hasExactKeys(value, [
        'bundle',
        'bytes',
        'confirmationToken',
        'documentDigest',
        'kind',
        'result',
        'rows',
        'warningCount',
        'warningItems',
      ]) &&
      value.kind === 'merge-preview'
    )
  ) {
    return fail('Usage engine merge preview output contains unknown or missing fields.');
  }
  let proof: MergePreviewProof;
  try {
    proof = parseMergePreviewProof({
      confirmationToken: value.confirmationToken,
      documentDigest: value.documentDigest,
    });
  } catch {
    return fail('Usage engine merge document digest is invalid.');
  }
  const result = parseMergeImportResult(value.result);
  const rows = parseMergeCount(value.rows, 'Usage engine merge row count');
  assertMergeResultRows(result, rows);
  const warningCount = parseMergeWarningCount(value.warningCount, 'Usage engine merge preview warning count');
  const warningItems = parseMergePreviewWarningItems(value.warningItems);
  // The items are an excerpt of the counted warnings, so more excerpts than warnings is incoherent:
  // the panel would list rows its own summary denies exist.
  if (warningItems.length > warningCount) {
    fail('Usage engine merge preview warning items exceed its warning count.');
  }
  return {
    ...proof,
    bundle: parseMergePreviewBundle(value.bundle),
    bytes: parseNonNegativeSafeInteger(value.bytes, MAX_PORTABLE_USAGE_BYTES, 'Usage engine merge byte count'),
    kind: 'merge-preview',
    result,
    rows,
    warningCount,
    warningItems,
  };
};

export const parseUsageEngineCursorImportOutput = (value: unknown): UsageEngineCursorImportOutput => {
  if (
    !(
      isRecord(value) &&
      hasExactKeys(value, ['alreadyImported', 'artifactName', 'kind']) &&
      value.kind === 'cursor-import' &&
      typeof value.alreadyImported === 'boolean'
    )
  ) {
    return fail('Usage engine Cursor import output is invalid.');
  }
  const artifactName = parseBoundedString(
    value.artifactName,
    usageEngineControlBounds.maxFilePathBytes,
    'Usage engine Cursor artifact name',
  );
  if (artifactName === '.' || artifactName === '..' || artifactName.includes('/') || artifactName.includes('\\')) {
    return fail('Usage engine Cursor artifact name is invalid.');
  }
  return { alreadyImported: value.alreadyImported, artifactName, kind: 'cursor-import' };
};

const parseRequiredPublication = (value: unknown): UsageEngineCurrentPublication => {
  if (!(isRecord(value) && hasExactKeys(value, ['publishedAt', 'revision']))) {
    return fail('Usage engine publication contains unknown or missing fields.');
  }
  return {
    publishedAt: parseIsoTimestamp(value.publishedAt, 'Usage engine publication timestamp'),
    revision: parseUsageEnginePublicationRevision(value.revision),
  };
};

export const parseUsageEngineCollectionOutput = (value: unknown): UsageEngineCollectionOutput => {
  if (
    !(
      isRecord(value) &&
      hasExactKeys(value, ['kind', 'publication', 'sources']) &&
      value.kind === 'collection' &&
      Array.isArray(value.sources)
    ) ||
    value.sources.length > collectionSourceIds.length
  ) {
    return fail('Usage engine collection output is invalid.');
  }
  const sources = value.sources.map(parseSourceControlEntryView);
  if (new Set(sources.map(({ id }) => id)).size !== sources.length) {
    return fail('Usage engine collection output contains duplicate sources.');
  }
  return { kind: 'collection', publication: parseRequiredPublication(value.publication), sources };
};

export const parseUsageEngineMachineOutput = (value: unknown): UsageEngineMachineOutput => {
  if (
    !(
      isRecord(value) &&
      hasExactKeys(value, ['kind', 'machine']) &&
      value.kind === 'machine' &&
      isRecord(value.machine) &&
      hasExactKeys(value.machine, ['id', 'label'])
    )
  ) {
    return fail('Usage engine machine output is invalid.');
  }
  return {
    kind: 'machine',
    machine: {
      id: parseBoundedString(value.machine.id, maxOpaqueIdBytes, 'Usage engine machine ID'),
      label: parseBoundedString(
        value.machine.label,
        usageEngineControlBounds.maxMessageBytes,
        'Usage engine machine label',
      ),
    },
  };
};

export const parseUsageEnginePublicationOutput = (value: unknown): UsageEnginePublicationOutput => {
  if (!(isRecord(value) && hasExactKeys(value, ['kind', 'publication']) && value.kind === 'publication')) {
    return fail('Usage engine publication output is invalid.');
  }
  return { kind: 'publication', publication: parseRequiredPublication(value.publication) };
};

export const parseUsageEngineReviewAttemptOutput = (value: unknown): UsageEngineReviewAttemptOutput => {
  if (
    !(
      isRecord(value) &&
      hasExactKeys(value, ['attempt', 'kind', 'refusal']) &&
      value.kind === 'review-attempt' &&
      isRecord(value.attempt) &&
      hasExactKeys(value.attempt, ['attemptId', 'reused', 'state']) &&
      typeof value.attempt.reused === 'boolean' &&
      typeof value.attempt.state === 'string' &&
      (REVIEW_ATTEMPT_STATES as readonly string[]).includes(value.attempt.state)
    )
  ) {
    return fail('Usage engine review attempt output is invalid.');
  }
  let refusal: UsageEngineReviewAttemptOutput['refusal'] = null;
  if (value.refusal !== null) {
    if (
      !(
        isRecord(value.refusal) &&
        hasExactKeys(value.refusal, ['message', 'reason']) &&
        typeof value.refusal.reason === 'string' &&
        (REVIEW_LAUNCH_REFUSAL_REASONS as readonly string[]).includes(value.refusal.reason)
      )
    ) {
      return fail('Usage engine review attempt refusal is invalid.');
    }
    refusal = {
      message: parseBoundedString(value.refusal.message, maxReviewMessageBytes, 'Usage engine review refusal message'),
      reason: value.refusal.reason as ReviewLaunchRefusalReason,
    };
  }
  return {
    attempt: {
      attemptId: parseBoundedString(value.attempt.attemptId, maxReviewIdentityBytes, 'Usage engine review attempt id'),
      reused: value.attempt.reused,
      state: value.attempt.state as ReviewAttemptState,
    },
    kind: 'review-attempt',
    refusal,
  };
};

export const parseUsageEngineRoutingQualificationOutput = (value: unknown): UsageEngineRoutingQualificationOutput => {
  if (!(isRecord(value) && hasExactKeys(value, ['kind', 'qualification']) && value.kind === 'routing-qualification')) {
    return fail('Usage engine routing qualification output is invalid.');
  }
  const qualification = parseRoutingQualification(value.qualification);
  if (qualification === null) {
    return fail('Usage engine routing qualification is invalid or exceeds its bounds.');
  }
  return { kind: 'routing-qualification', qualification };
};

const RESERVATION_RELEASE_RESULTS = ['not-held', 'process-found', 'released'] as const;
const RESERVATION_RELEASE_EVIDENCE = ['operator-declared-ended', 'process-absent'] as const;
const MAX_RELEASE_PIDS = 16;

export const parseUsageEngineReviewAttemptStopOutput = (value: unknown): UsageEngineReviewAttemptStopOutput => {
  if (
    !(isRecord(value) && hasExactKeys(value, ['attemptId', 'kind', 'result'])) ||
    value.kind !== 'review-attempt-stop' ||
    !(value.result === 'requested' || value.result === 'not-owned' || value.result === 'already-ended')
  ) {
    return fail('Usage engine review stop output is invalid.');
  }
  return {
    attemptId: parseBoundedString(value.attemptId, maxReviewIdentityBytes, 'Usage engine review attempt id'),
    kind: 'review-attempt-stop',
    result: value.result,
  };
};

export const parseUsageEngineReviewReservationReleaseOutput = (
  value: unknown,
): UsageEngineReviewReservationReleaseOutput => {
  if (
    !(
      isRecord(value) &&
      hasExactKeys(value, ['attemptId', 'evidence', 'kind', 'pids', 'releasedAt', 'result']) &&
      value.kind === 'review-reservation-release' &&
      typeof value.result === 'string' &&
      (RESERVATION_RELEASE_RESULTS as readonly string[]).includes(value.result) &&
      (value.evidence === null ||
        (typeof value.evidence === 'string' &&
          (RESERVATION_RELEASE_EVIDENCE as readonly string[]).includes(value.evidence))) &&
      Array.isArray(value.pids) &&
      value.pids.length <= MAX_RELEASE_PIDS &&
      value.pids.every((pid) => Number.isSafeInteger(pid) && (pid as number) > 0) &&
      (value.releasedAt === null || typeof value.releasedAt === 'string')
    )
  ) {
    return fail('Usage engine review reservation release output is invalid.');
  }
  return {
    attemptId: parseBoundedString(value.attemptId, maxReviewIdentityBytes, 'Usage engine review attempt id'),
    evidence: value.evidence as UsageEngineReviewReservationReleaseOutput['evidence'],
    kind: 'review-reservation-release',
    pids: value.pids as number[],
    releasedAt: value.releasedAt === null ? null : parseIsoTimestamp(value.releasedAt, 'Usage engine release time'),
    result: value.result as UsageEngineReviewReservationReleaseOutput['result'],
  };
};

export const parseUsageEngineDelegationQualificationOutput = (
  value: unknown,
): UsageEngineDelegationQualificationOutput => {
  if (
    !(isRecord(value) && hasExactKeys(value, ['kind', 'qualification']) && value.kind === 'delegation-qualification')
  ) {
    return fail('Usage engine delegation qualification output is invalid.');
  }
  const qualification = value.qualification;
  if (
    !(
      isRecord(qualification) &&
      qualification.schemaVersion === 1 &&
      isBoundedString(qualification.qualificationId, maxReviewIdentityBytes) &&
      isOneOf(DELEGATION_QUALIFICATION_OUTCOMES, qualification.outcome)
    )
  ) {
    return fail('Usage engine delegation qualification is invalid.');
  }
  assertSerializedBound(
    qualification,
    DELEGATION_BOUNDS.maxQualificationBytes,
    'Usage engine delegation qualification',
  );
  return {
    kind: 'delegation-qualification',
    qualification: {
      ...qualification,
      outcome: qualification.outcome,
      qualificationId: qualification.qualificationId,
      schemaVersion: 1,
    },
  };
};

const parseDelegationRefusal = (
  value: unknown,
): { readonly message: string; readonly reason: DelegationRefusalReason } | null => {
  if (value === null) {
    return null;
  }
  if (
    !(
      isRecord(value) &&
      hasExactKeys(value, ['message', 'reason']) &&
      isOneOf(DELEGATION_REFUSAL_REASONS, value.reason)
    )
  ) {
    return fail('Usage engine delegation refusal is invalid.');
  }
  return {
    message: parseBoundedString(value.message, maxReviewMessageBytes, 'Usage engine delegation refusal message'),
    reason: value.reason,
  };
};

export const parseUsageEngineDelegationStartOutput = (value: unknown): UsageEngineDelegationStartOutput => {
  if (!(isRecord(value) && hasExactKeys(value, ['job', 'kind', 'refusal']) && value.kind === 'delegation-start')) {
    return fail('Usage engine delegation start output is invalid.');
  }
  let job: UsageEngineDelegationStartOutput['job'] = null;
  if (value.job !== null) {
    if (
      !(
        isRecord(value.job) &&
        hasExactKeys(value.job, ['jobId', 'reused', 'state']) &&
        typeof value.job.reused === 'boolean' &&
        isOneOf(DELEGATION_JOB_STATES, value.job.state)
      )
    ) {
      return fail('Usage engine delegation job is invalid.');
    }
    job = { jobId: parseDelegationJobId(value.job.jobId), reused: value.job.reused, state: value.job.state };
  }
  const refusal = parseDelegationRefusal(value.refusal);
  if (job === null && refusal === null) {
    return fail('Usage engine delegation start output names neither a job nor a refusal.');
  }
  return { job, kind: 'delegation-start', refusal };
};

export const parseUsageEngineDelegationCancelOutput = (value: unknown): UsageEngineDelegationCancelOutput => {
  if (
    !(
      isRecord(value) &&
      hasExactKeys(value, ['jobId', 'kind', 'result', 'state']) &&
      value.kind === 'delegation-cancel' &&
      isOneOf(DELEGATION_CANCEL_RESULTS, value.result) &&
      (value.state === null || isOneOf(DELEGATION_JOB_STATES, value.state))
    )
  ) {
    return fail('Usage engine delegation cancel output is invalid.');
  }
  const state: DelegationJobState | null = value.state;
  return { jobId: parseDelegationJobId(value.jobId), kind: 'delegation-cancel', result: value.result, state };
};

export const parseUsageEngineDelegationEvaluationOutput = (value: unknown): UsageEngineDelegationEvaluationOutput => {
  if (
    !(
      isRecord(value) &&
      hasExactKeys(value, ['evaluationId', 'kind', 'refusal']) &&
      value.kind === 'delegation-evaluation' &&
      (value.evaluationId === null) !== (value.refusal === null)
    )
  ) {
    return fail('Usage engine delegation evaluation output is invalid.');
  }
  if (value.refusal === null) {
    return { evaluationId: parseDelegationJobId(value.evaluationId), kind: 'delegation-evaluation', refusal: null };
  }
  if (
    !(
      isRecord(value.refusal) &&
      hasExactKeys(value.refusal, ['message', 'reason']) &&
      isOneOf(DELEGATION_EVALUATION_REFUSAL_REASONS, value.refusal.reason)
    )
  ) {
    return fail('Usage engine delegation evaluation refusal is invalid.');
  }
  return {
    evaluationId: null,
    kind: 'delegation-evaluation',
    refusal: {
      message: parseBoundedString(
        value.refusal.message,
        maxReviewMessageBytes,
        'Usage engine delegation evaluation refusal message',
      ),
      reason: value.refusal.reason,
    },
  };
};

export const parseUsageEngineDelegationConfigOutput = (value: unknown): UsageEngineDelegationConfigOutput => {
  if (
    !(
      isRecord(value) &&
      hasExactKeys(value, ['issues', 'kind', 'result', 'revision']) &&
      value.kind === 'delegation-config' &&
      isOneOf(DELEGATION_CONFIG_WRITE_RESULTS, value.result) &&
      Array.isArray(value.issues) &&
      value.issues.length <= maxDelegationConfigIssues &&
      (value.result === 'invalid') === value.issues.length > 0
    )
  ) {
    return fail('Usage engine delegation config output is invalid.');
  }
  const issues = value.issues.map((issue: unknown) => {
    if (!(isRecord(issue) && hasExactKeys(issue, ['path', 'reason']))) {
      return fail('Usage engine delegation config issue is invalid.');
    }
    return {
      path: parseBoundedString(issue.path, maxReviewMessageBytes, 'Usage engine delegation config issue path'),
      reason: parseBoundedString(issue.reason, maxReviewMessageBytes, 'Usage engine delegation config issue reason'),
    };
  });
  return {
    issues,
    kind: 'delegation-config',
    result: value.result,
    revision: parseDelegationRevision(value.revision, 'Usage engine delegation policy revision'),
  };
};

const isWorkThreadRevision = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;

export const parseUsageEngineWorkThreadOutput = (value: unknown): UsageEngineWorkThreadOutput => {
  if (!(isRecord(value) && hasExactKeys(value, ['kind', 'result']) && value.kind === 'work-thread')) {
    return fail('Usage engine work-thread output is invalid.');
  }
  const result = value.result;
  if (!isRecord(result)) {
    return fail('Usage engine work-thread result is invalid.');
  }
  if (result.ok === true) {
    if (
      !(
        hasExactKeys(result, ['applied', 'followRevision', 'ok', 'threadId']) &&
        typeof result.applied === 'boolean' &&
        isWorkThreadRevision(result.followRevision) &&
        (result.threadId === null || isWorkThreadId(result.threadId))
      )
    ) {
      return fail('Usage engine work-thread success is invalid.');
    }
    return {
      kind: 'work-thread',
      result: isWorkThreadId(result.threadId)
        ? { applied: result.applied, followRevision: result.followRevision, ok: true, threadId: result.threadId }
        : { applied: result.applied, followRevision: result.followRevision, ok: true, threadId: null },
    };
  }
  const failure = WORK_THREAD_COMMAND_FAILURES.find((candidate) => candidate === result.failure);
  if (
    !(
      result.ok === false &&
      hasExactKeys(result, ['currentRevision', 'failure', 'message', 'ok']) &&
      failure !== undefined &&
      (result.currentRevision === null || isWorkThreadRevision(result.currentRevision))
    )
  ) {
    return fail('Usage engine work-thread failure is invalid.');
  }
  return {
    kind: 'work-thread',
    result: {
      currentRevision: result.currentRevision,
      failure,
      message: parseBoundedString(
        result.message,
        usageEngineControlBounds.maxMessageBytes,
        'Work thread failure message',
      ),
      ok: false,
    },
  };
};

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
export const parseUsageEngineCommandCompletion = (value: unknown): UsageEngineCommandCompletion => {
  assertSerializedBound(
    value,
    usageEngineControlBounds.maxCommandCompletionEventBytes,
    'Usage engine command completion',
  );
  if (!(isRecord(value) && typeof value.state === 'string')) {
    return fail('Usage engine command completion is invalid.');
  }
  const command = parseUsageEngineCommandName(value.command);
  const base = {
    commandId: parseUsageEngineCommandId(value.commandId),
    completedAt: parseIsoTimestamp(value.completedAt, 'Usage engine command completion timestamp'),
  };
  if (value.state === 'failed') {
    if (!hasExactKeys(value, ['command', 'commandId', 'completedAt', 'error', 'state'])) {
      return fail('Usage engine failed command completion contains unknown or missing fields.');
    }
    return { ...base, command, error: parseErrorPayload(value.error), state: 'failed' };
  }
  if (value.state !== 'succeeded') {
    return fail('Usage engine command completion state is invalid.');
  }
  if (!hasExactKeys(value, ['command', 'commandId', 'completedAt', 'output', 'state'])) {
    return fail('Usage engine successful command completion contains unknown or missing fields.');
  }
  if (command === 'work-thread') {
    return { ...base, command, output: parseUsageEngineWorkThreadOutput(value.output), state: 'succeeded' };
  }
  if (command === 'preview-merge') {
    return { ...base, command, output: parseUsageEngineMergePreviewOutput(value.output), state: 'succeeded' };
  }
  if (command === 'import-cursor') {
    return { ...base, command, output: parseUsageEngineCursorImportOutput(value.output), state: 'succeeded' };
  }
  if (command === 'collect-fresh-report' || command === 'collect-fresh-quota') {
    return { ...base, command, output: parseUsageEngineCollectionOutput(value.output), state: 'succeeded' };
  }
  if (command === 'set-machine-label') {
    return { ...base, command, output: parseUsageEngineMachineOutput(value.output), state: 'succeeded' };
  }
  if (command === 'start-review-attempt') {
    return { ...base, command, output: parseUsageEngineReviewAttemptOutput(value.output), state: 'succeeded' };
  }
  if (command === 'qualify-review-routing') {
    return {
      ...base,
      command,
      output: parseUsageEngineRoutingQualificationOutput(value.output),
      state: 'succeeded',
    };
  }
  if (command === 'release-review-reservation') {
    return {
      ...base,
      command,
      output: parseUsageEngineReviewReservationReleaseOutput(value.output),
      state: 'succeeded',
    };
  }
  if (command === 'qualify-delegation') {
    return {
      ...base,
      command,
      output: parseUsageEngineDelegationQualificationOutput(value.output),
      state: 'succeeded',
    };
  }
  if (command === 'start-delegation') {
    return { ...base, command, output: parseUsageEngineDelegationStartOutput(value.output), state: 'succeeded' };
  }
  if (command === 'cancel-delegation') {
    return { ...base, command, output: parseUsageEngineDelegationCancelOutput(value.output), state: 'succeeded' };
  }
  if (command === 'record-delegation-evaluation') {
    return {
      ...base,
      command,
      output: parseUsageEngineDelegationEvaluationOutput(value.output),
      state: 'succeeded',
    };
  }
  if (command === 'update-delegation-config') {
    return { ...base, command, output: parseUsageEngineDelegationConfigOutput(value.output), state: 'succeeded' };
  }
  if (command === 'stop-review-attempt') {
    return {
      ...base,
      command,
      output: parseUsageEngineReviewAttemptStopOutput(value.output),
      state: 'succeeded',
    };
  }
  if (command === 'publish') {
    return { ...base, command, output: parseUsageEnginePublicationOutput(value.output), state: 'succeeded' };
  }
  if (!(isRecord(value.output) && hasExactKeys(value.output, ['kind']) && value.output.kind === 'none')) {
    return fail('Only a preview command may carry merge preview output.');
  }
  return { ...base, command, output: { kind: 'none' }, state: 'succeeded' };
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

export const parseUsageEngineForegroundOutcome = (value: unknown): UsageEngineForegroundOutcome => {
  assertSerializedBound(value, usageEngineControlBounds.maxForegroundOutcomeBytes, 'Usage engine foreground outcome');
  if (!(isRecord(value) && typeof value.kind === 'string')) {
    return fail('Usage engine foreground outcome is invalid.');
  }
  if (value.kind === 'command-completed') {
    if (!hasExactKeys(value, ['completion', 'instanceId', 'kind', 'protocolVersion', 'status'])) {
      return fail('Usage engine completed foreground outcome contains unknown or missing fields.');
    }
    const instanceId = parseUsageEngineInstanceId(value.instanceId);
    const status = parseUsageEngineStatus(value.status);
    if (status.instanceId !== instanceId) {
      return fail('Usage engine foreground outcome has inconsistent instance identities.');
    }
    return {
      completion: parseUsageEngineCommandCompletion(value.completion),
      instanceId,
      kind: 'command-completed',
      protocolVersion: parseUsageEngineProtocolVersion(value.protocolVersion),
      status,
    };
  }
  if (value.kind === 'admission-rejected') {
    if (!hasExactKeys(value, ['kind', 'result'])) {
      return fail('Usage engine rejected foreground outcome contains unknown or missing fields.');
    }
    const result = parseUsageEngineCommandResult(value.result);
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

const readinessValues = new Set<UsageEngineReadiness>(['starting', 'ready', 'degraded', 'stopping']);

const parseDegradedReason = (value: unknown): UsageEngineDegradedReason | null => {
  if (value === null) {
    return null;
  }
  if (!(isRecord(value) && hasOnlyKeys(value, ['code', 'message']) && Object.hasOwn(value, 'code'))) {
    return fail('Usage engine degraded reason contains unknown or missing fields.');
  }
  if (!(typeof value.code === 'string' && boundedCodePattern.test(value.code))) {
    return fail('Usage engine degraded reason code is invalid.');
  }
  return {
    code: value.code,
    ...(value.message === undefined
      ? {}
      : {
          message: parseBoundedString(
            value.message,
            usageEngineControlBounds.maxMessageBytes,
            'Usage engine degraded reason message',
          ),
        }),
  };
};

const parseCurrentPublication = (value: unknown): UsageEngineCurrentPublication | null => {
  if (value === null) {
    return null;
  }
  return parseRequiredPublication(value);
};

export const parseUsageEngineStatus = (value: unknown): UsageEngineStatus => {
  assertSerializedBound(value, usageEngineControlBounds.maxStatusBytes, 'Usage engine status');
  if (
    !(
      isRecord(value) &&
      hasExactKeys(value, [
        'currentPublication',
        'degradedReason',
        'generatedAt',
        'generation',
        'instanceId',
        'protocolVersion',
        'readiness',
        'sourceControl',
        'storeSchemaVersion',
      ])
    )
  ) {
    return fail('Usage engine status contains unknown or missing fields.');
  }
  if (!readinessValues.has(value.readiness as UsageEngineReadiness)) {
    return fail('Usage engine readiness is invalid.');
  }
  const instanceId = parseUsageEngineInstanceId(value.instanceId);
  const sourceControl = parseSourceControlSnapshot(value.sourceControl);
  if (sourceControl.instanceId !== instanceId) {
    return fail('Usage engine status has inconsistent instance identities.');
  }
  const readiness = value.readiness as UsageEngineReadiness;
  const degradedReason = parseDegradedReason(value.degradedReason);
  if ((readiness === 'degraded') !== (degradedReason !== null)) {
    return fail('Usage engine degraded readiness and reason are inconsistent.');
  }
  const storeSchemaVersion =
    value.storeSchemaVersion === null
      ? null
      : parseNonNegativeSafeInteger(
          value.storeSchemaVersion,
          Number.MAX_SAFE_INTEGER,
          'Usage engine store schema version',
        );
  if (readiness === 'ready' && (storeSchemaVersion === null || storeSchemaVersion === 0)) {
    return fail('A ready usage engine requires a compatible store schema.');
  }
  const currentPublication = parseCurrentPublication(value.currentPublication);
  const sourceRevision = sourceControl.publication.revision;
  if ((currentPublication?.revision ?? undefined) !== sourceRevision) {
    return fail('Usage engine status has inconsistent publication revisions.');
  }
  if (currentPublication !== null && currentPublication.publishedAt !== sourceControl.publication.lastPublishedAt) {
    return fail('Usage engine status has inconsistent publication timestamps.');
  }
  return {
    currentPublication,
    degradedReason,
    generatedAt: parseIsoTimestamp(value.generatedAt, 'Usage engine status timestamp'),
    generation: parseNonNegativeSafeInteger(
      value.generation,
      sourceControlBounds.maxGeneration,
      'Usage engine status generation',
    ),
    instanceId,
    protocolVersion: parseUsageEngineProtocolVersion(value.protocolVersion),
    readiness,
    sourceControl,
    storeSchemaVersion,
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

const maximumEventBytes = (event: string): number => {
  if (event === 'command-completed') {
    return usageEngineControlBounds.maxCommandCompletionEventBytes;
  }
  if (event === 'report-published') {
    return usageEngineControlBounds.maxEventBytes;
  }
  if (event === 'status') {
    return usageEngineControlBounds.maxStatusEventBytes;
  }
  return usageEngineControlBounds.maxSnapshotEventBytes;
};

export const parseUsageEngineEvent = (value: unknown): UsageEngineEvent => {
  if (!(isRecord(value) && typeof value.event === 'string')) {
    return fail('Usage engine event is invalid.');
  }
  assertSerializedBound(value, maximumEventBytes(value.event), 'Usage engine event');
  const instanceId = parseUsageEngineInstanceId(value.instanceId);
  const eventId = parseUsageEngineEventId(value.eventId);
  const sequence = parseUsageEngineEventSequence(value.sequence);
  if (value.event === 'command-completed') {
    if (!hasExactKeys(value, ['completion', 'event', 'eventId', 'instanceId', 'sequence'])) {
      return fail('Usage engine command completion event contains unknown or missing fields.');
    }
    return {
      completion: parseUsageEngineCommandCompletion(value.completion),
      event: 'command-completed',
      eventId,
      instanceId,
      sequence,
    };
  }
  if (value.event === 'status') {
    if (!hasExactKeys(value, ['event', 'eventId', 'instanceId', 'sequence', 'status'])) {
      return fail('Usage engine status event contains unknown or missing fields.');
    }
    const status = parseUsageEngineStatus(value.status);
    if (status.instanceId !== instanceId) {
      return fail('Usage engine status event has inconsistent instance identities.');
    }
    return { event: 'status', eventId, instanceId, sequence, status };
  }
  if (value.event === 'source-control') {
    if (!hasExactKeys(value, ['event', 'eventId', 'instanceId', 'sequence', 'snapshot'])) {
      return fail('Usage engine source-control event contains unknown or missing fields.');
    }
    const snapshot = parseSourceControlSnapshot(value.snapshot);
    if (snapshot.instanceId !== instanceId) {
      return fail('Usage engine source-control event has inconsistent instance identities.');
    }
    return { event: 'source-control', eventId, instanceId, sequence, snapshot };
  }
  if (value.event === 'report-published') {
    if (!hasExactKeys(value, ['event', 'eventId', 'instanceId', 'publication', 'sequence'])) {
      return fail('Usage engine publication event contains unknown or missing fields.');
    }
    const publication = parseReportPublishedEvent(value.publication);
    if (publication.instanceId !== instanceId) {
      return fail('Usage engine publication event has inconsistent instance identities.');
    }
    return { event: 'report-published', eventId, instanceId, publication, sequence };
  }
  return fail('Usage engine event kind is unknown.');
};

export interface UsageEngineErrorResponse {
  readonly error: UsageEngineErrorPayload;
  readonly instanceId?: UsageEngineInstanceId;
  readonly ok: false;
  readonly protocolVersion: UsageEngineProtocolVersion;
}

export const parseUsageEngineErrorResponse = (value: unknown): UsageEngineErrorResponse => {
  assertSerializedBound(value, usageEngineControlBounds.maxErrorResponseBytes, 'Usage engine error response');
  if (
    !(
      isRecord(value) &&
      hasOnlyKeys(value, ['error', 'instanceId', 'ok', 'protocolVersion']) &&
      hasExactKeys(
        value,
        value.instanceId === undefined
          ? ['error', 'ok', 'protocolVersion']
          : ['error', 'instanceId', 'ok', 'protocolVersion'],
      ) &&
      value.ok === false
    )
  ) {
    return fail('Usage engine error response contains unknown or missing fields.');
  }
  return {
    error: parseErrorPayload(value.error),
    ...(value.instanceId === undefined ? {} : { instanceId: parseUsageEngineInstanceId(value.instanceId) }),
    ok: false,
    protocolVersion: parseUsageEngineProtocolVersion(value.protocolVersion),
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
