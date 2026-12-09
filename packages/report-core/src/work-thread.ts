import * as Exit from 'effect/Exit';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as SchemaIssue from 'effect/SchemaIssue';
import type { CanonicalInstant } from './canonical-instant';
import { isRecord } from './datasets';
import { normalizeIsoTimestamp } from './provider-status';
import { decodeOwned, storedGuard } from './schema-boundary';

/**
 * Work thread: the durable unit of the Work view (CONTEXT.md "Work thread", plan 123). A thread
 * keeps one identity from a first exploration to the end of the operator's follow-up, whatever
 * appears around it: sessions, a branch, a pull request, a Jira issue.
 *
 * Three families stay apart on purpose:
 *
 * - The **thread** and its **follow state** are the operator's: written only by explicit commands,
 *   stored durably, never recomputed from sources by a collection.
 * - A **link** is a sourced association between a thread and one qualified external key. A link is
 *   detached, never deleted, so a correction keeps its history.
 * - **Facts** (pull requests, checkouts, Jira issues, sessions) stay in their own stores. Ending a
 *   follow-up changes none of them, and none of them ends a follow-up.
 *
 * This module is import-light on purpose (Effect Schema and the schema boundary aside): the
 * usage-engine control contract validates the commands below and sits in the browser's first-load
 * closure.
 */

export const WORK_THREAD_FOLLOW_STATES = ['following', 'waiting', 'done'] as const;
export type WorkThreadFollowState = (typeof WORK_THREAD_FOLLOW_STATES)[number];

/** What the operator means to do; it decides which ends are plausible, never a universal rule. */
export const WORK_THREAD_INTENTS = ['analysis', 'change', 'review'] as const;
export type WorkThreadIntent = (typeof WORK_THREAD_INTENTS)[number];

/** How the thread came to exist. Only `user` threads are created without a qualified key. */
export const WORK_THREAD_ORIGINS = ['user', 'pull-request', 'jira-issue', 'session'] as const;
export type WorkThreadOrigin = (typeof WORK_THREAD_ORIGINS)[number];

export const WORK_THREAD_LINK_KINDS = ['pull-request', 'jira-issue', 'session', 'branch'] as const;
export type WorkThreadLinkKind = (typeof WORK_THREAD_LINK_KINDS)[number];

/**
 * Why a link exists:
 * - `user`: the operator associated it explicitly.
 * - `origin`: the thread was created from this key (discovery or "track this session").
 * - `declared`: a source named the key explicitly (a session recorded the pull request, a branch
 *   carries the Jira key as a whole segment, ADR 0054). Never proximity, a shared checkout or lineage.
 * - `launched`: an action started from the thread produced it.
 */
export const WORK_THREAD_LINK_PROVENANCES = ['user', 'origin', 'declared', 'launched'] as const;
export type WorkThreadLinkProvenance = (typeof WORK_THREAD_LINK_PROVENANCES)[number];

/** An identified expectation a matching observation may satisfy once (mandate §3). */
export const WORK_THREAD_WAIT_KINDS = ['pull-request-review', 'jira-update'] as const;
export type WorkThreadWaitKind = (typeof WORK_THREAD_WAIT_KINDS)[number];

export const WORK_THREAD_EVENT_KINDS = [
  'created',
  'follow-state',
  'link-added',
  'link-detached',
  'note',
  'renamed',
  'wait-satisfied',
  // ADR 0080: recorded on the kept task and on each task combined into it, then on separation.
  'combined',
  'separated',
] as const;
export type WorkThreadEventKind = (typeof WORK_THREAD_EVENT_KINDS)[number];

export const WORK_THREAD_COMMAND_FAILURES = [
  'not-found',
  'revision-conflict',
  'invalid-transition',
  'invalid-link',
  /** The task was combined into another; commands go to the kept task (ADR 0080). */
  'task-combined',
  /** The tasks following the ticket changed since the combination was previewed. */
  'stale-preview',
] as const;
export type WorkThreadCommandFailure = (typeof WORK_THREAD_COMMAND_FAILURES)[number];

export const WORK_THREAD_BOUNDS = {
  maxAcknowledgedRemainders: 16,
  /** Tasks one combination may join, the kept task included. */
  maxCombinedThreads: 8,
  maxEventsPerThread: 500,
  maxKey: 640,
  maxLinksPerThread: 64,
  maxNote: 2000,
  maxObjective: 512,
  maxReason: 512,
  maxTitle: 200,
  maxWaitingFor: 256,
} as const;

export interface WorkThreadWait {
  readonly kind: WorkThreadWaitKind;
  /** The qualified key of the link the expectation is about. */
  readonly linkKey: string;
  readonly since: CanonicalInstant;
}

export interface WorkThread {
  readonly createdAt: CanonicalInstant;
  readonly doneAt: CanonicalInstant | null;
  readonly doneReason: string | null;
  readonly followRevision: number;
  readonly followState: WorkThreadFollowState;
  readonly intent: WorkThreadIntent | null;
  readonly machineId: string;
  readonly note: string | null;
  readonly objective: string | null;
  readonly origin: WorkThreadOrigin;
  /** The qualified key the thread was created from; unique, so a repeated discovery is a no-op. */
  readonly originKey: string | null;
  readonly projectLabel: string | null;
  readonly threadId: string;
  readonly title: string;
  readonly updatedAt: CanonicalInstant;
  /** A short label of what the operator waits for, present only while `waiting`. */
  readonly waitingFor: string | null;
  readonly waitingOn: WorkThreadWait | null;
}

export interface WorkThreadLink {
  readonly createdAt: CanonicalInstant;
  readonly detachedAt: CanonicalInstant | null;
  readonly key: string;
  readonly kind: WorkThreadLinkKind;
  readonly linkId: string;
  readonly provenance: WorkThreadLinkProvenance;
  readonly threadId: string;
}

export interface WorkThreadEvent {
  /** Remainders the operator saw and accepted when ending the follow-up despite them. */
  readonly acknowledgedRemainders: readonly string[];
  readonly at: CanonicalInstant;
  readonly eventId: string;
  readonly fromState: WorkThreadFollowState | null;
  readonly kind: WorkThreadEventKind;
  readonly linkKey: string | null;
  readonly reason: string | null;
  readonly threadId: string;
  readonly toState: WorkThreadFollowState | null;
}

export interface WorkThreadLinkInput {
  readonly key: string;
  readonly kind: WorkThreadLinkKind;
}

/**
 * Operator commands. Every command carries a client-generated `commandId`: replaying the same id
 * returns the recorded result without a second effect (refresh, double click, two tabs). Commands
 * that change the follow state name the revision they were decided on; a stale revision is a
 * typed `revision-conflict`, never a silent overwrite.
 */
export type WorkThreadCommand =
  | {
      readonly commandId: string;
      readonly intent: WorkThreadIntent | null;
      readonly links: readonly WorkThreadLinkInput[];
      readonly objective: string | null;
      readonly op: 'create';
      readonly projectLabel: string | null;
      readonly title: string;
    }
  | {
      readonly acknowledgedRemainders: readonly string[];
      readonly commandId: string;
      readonly expectedRevision: number;
      readonly op: 'set-follow-state';
      readonly reason: string | null;
      readonly threadId: string;
      readonly to: WorkThreadFollowState;
      readonly waitingFor: string | null;
      readonly waitingOn: WorkThreadWait | null;
    }
  | {
      readonly commandId: string;
      readonly key: string;
      readonly kind: WorkThreadLinkKind;
      readonly op: 'link';
      readonly threadId: string;
    }
  | { readonly commandId: string; readonly linkId: string; readonly op: 'detach-link'; readonly threadId: string }
  /**
   * Detach a session by key, including one the task reads through its branch with no stored link
   * (ADR 0081): the detached link recorded either way is the operator's veto.
   */
  | { readonly commandId: string; readonly key: string; readonly op: 'detach-session'; readonly threadId: string }
  | { readonly commandId: string; readonly note: string | null; readonly op: 'set-note'; readonly threadId: string }
  | { readonly commandId: string; readonly op: 'rename'; readonly threadId: string; readonly title: string }
  /**
   * Combine every task following one ticket into the kept task (ADR 0080). The exact participant set
   * and their revisions are what the operator previewed; any drift is refused, never adjusted.
   */
  | {
      readonly commandId: string;
      readonly op: 'combine';
      readonly participants: readonly { readonly expectedRevision: number; readonly threadId: string }[];
      readonly threadId: string;
      readonly ticketKey: string;
    }
  /** End the combination kept by `threadId`; each task returns with the state it kept. */
  | {
      readonly commandId: string;
      readonly expectedRevision: number;
      readonly op: 'separate';
      readonly threadId: string;
    }
  /** Hide (or restore) an assigned Jira issue in the intake; it concerns no task. */
  | { readonly commandId: string; readonly dismissed: boolean; readonly key: string; readonly op: 'dismiss-intake' };

export type WorkThreadCommandResult =
  | {
      readonly ok: true;
      /** False when the command id was already applied: the recorded outcome is returned. */
      readonly applied: boolean;
      readonly followRevision: number;
      readonly threadId: string;
    }
  | {
      readonly ok: false;
      readonly currentRevision: number | null;
      readonly failure: WorkThreadCommandFailure;
      readonly message: string;
    };

/** Commands addressed to one task; their result always names it. */
export type WorkThreadTaskCommand = Exclude<WorkThreadCommand, { readonly op: 'dismiss-intake' }>;

/** An intake decision changes no task, so its result names none (and a fixed revision of 1). */
export type WorkIntakeCommandResult =
  | { readonly ok: true; readonly applied: boolean; readonly followRevision: number; readonly threadId: null }
  | Extract<WorkThreadCommandResult, { readonly ok: false }>;

// ---------------------------------------------------------------------------------------------
// Qualified keys. A path or a common name is never an identity; each key names its authority.
// ---------------------------------------------------------------------------------------------

const OWNER_REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const HOST = /^[a-z0-9.-]+$/;
const JIRA_KEY = /^[A-Z][A-Z0-9]+-\d+$/;
const SEGMENT = /^[^\s/][^\s]*$/;
const PULL_REQUEST_KEY = /^([^/]+)\/([^#]+)#(\d+)$/;
const JIRA_LINK_KEY = /^jira:([^/]+)\/(.+)$/;
const SESSION_LINK_KEY = /^session:([^/]+)\/([^/]+)\/(.+)$/;
const BRANCH_LINK_KEY = /^branch:([^/]+)\/([^/]+\/[^@]+)@(.+)$/;

/** `github.com/owner/repo#123` */
export const pullRequestLinkKey = (input: {
  readonly host: string;
  readonly number: number;
  readonly repository: string;
}): string => `${input.host.toLowerCase()}/${input.repository}#${input.number}`;

/** `jira:<site>/<KEY-1>`; `site` is the configured site label, `default` for the CLI's own. */
export const jiraIssueLinkKey = (input: { readonly key: string; readonly site: string }): string =>
  `jira:${input.site}/${input.key}`;

/** `session:<machineId>/<harness>/<sessionId>` */
export const sessionLinkKey = (input: {
  readonly harness: string;
  readonly machineId: string;
  readonly sessionId: string;
}): string => `session:${input.machineId}/${input.harness}/${input.sessionId}`;

/** `branch:<host>/<owner>/<repo>@<ref>`, the repository as its remote names it. */
export const branchLinkKey = (input: {
  readonly host: string;
  readonly ref: string;
  readonly repository: string;
}): string => `branch:${input.host.toLowerCase()}/${input.repository}@${input.ref}`;

/** Branches everyone merges into: a session on one is no single task's work (ADR 0081). */
export const SHARED_BRANCH_NAMES: ReadonlySet<string> = new Set(['main', 'master', 'develop', 'development', 'trunk']);

const FORBIDDEN_REF_CHARACTERS = new Set(['~', '^', ':', '?', '*', '[', '\\']);
/** Controls, space, DEL and the characters git reserves for revision syntax. */
const hasInvalidRefCharacter = (ref: string): boolean =>
  [...ref].some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code <= 32 || code === 127 || FORBIDDEN_REF_CHARACTERS.has(character);
  });

/**
 * `git check-ref-format` for a branch: what a harness may record that is not one (`HEAD`, a
 * placeholder such as `.invalid`, an empty name) never stands for work on a branch.
 */
export const isBranchRefName = (ref: string): boolean =>
  ref.length > 0 &&
  ref.length <= 255 &&
  ref !== 'HEAD' &&
  ref !== '@' &&
  !hasInvalidRefCharacter(ref) &&
  !ref.includes('..') &&
  !ref.includes('@{') &&
  !ref.includes('//') &&
  !ref.startsWith('/') &&
  !ref.startsWith('-') &&
  !ref.endsWith('/') &&
  !ref.endsWith('.') &&
  ref.split('/').every((segment) => !(segment.startsWith('.') || segment.endsWith('.lock')));

export type ParsedWorkThreadLinkKey =
  | { readonly host: string; readonly kind: 'pull-request'; readonly number: number; readonly repository: string }
  | { readonly key: string; readonly kind: 'jira-issue'; readonly site: string }
  | { readonly harness: string; readonly kind: 'session'; readonly machineId: string; readonly sessionId: string }
  | { readonly host: string; readonly kind: 'branch'; readonly ref: string; readonly repository: string };

export const parseWorkThreadLinkKey = (kind: WorkThreadLinkKind, key: string): ParsedWorkThreadLinkKey | null => {
  if (key.length === 0 || key.length > WORK_THREAD_BOUNDS.maxKey) {
    return null;
  }
  switch (kind) {
    case 'pull-request': {
      const match = PULL_REQUEST_KEY.exec(key);
      const number = match ? Number(match[3]) : Number.NaN;
      if (!(match?.[1] && match[2] && HOST.test(match[1]) && OWNER_REPO.test(match[2]))) {
        return null;
      }
      return Number.isSafeInteger(number) && number > 0 ? { host: match[1], kind, number, repository: match[2] } : null;
    }
    case 'jira-issue': {
      const match = JIRA_LINK_KEY.exec(key);
      return match?.[1] && match[2] && SEGMENT.test(match[1]) && JIRA_KEY.test(match[2])
        ? { key: match[2], kind, site: match[1] }
        : null;
    }
    case 'session': {
      const match = SESSION_LINK_KEY.exec(key);
      return match?.[1] && match[2] && match[3] && SEGMENT.test(match[3])
        ? { harness: match[2], kind, machineId: match[1], sessionId: match[3] }
        : null;
    }
    case 'branch': {
      const match = BRANCH_LINK_KEY.exec(key);
      return match?.[1] && match[2] && match[3] && HOST.test(match[1]) && OWNER_REPO.test(match[2])
        ? { host: match[1], kind, ref: match[3], repository: match[2] }
        : null;
    }
    default:
      return null;
  }
};

// ---------------------------------------------------------------------------------------------
// Parsers. Stored rows and wire values are re-validated with these; a value that no longer
// parses is reported by the caller, never coerced.
// ---------------------------------------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const text = (value: unknown, maxLength: number): string | null =>
  typeof value === 'string' && value.length <= maxLength ? value : null;
const requiredText = (value: unknown, maxLength: number): string | null => {
  const parsed = text(value, maxLength);
  return parsed === null || parsed.trim().length === 0 ? null : parsed;
};
const optionalText = (value: unknown, maxLength: number): string | null | undefined => {
  if (value === null || value === undefined) {
    return null;
  }
  const parsed = requiredText(value, maxLength);
  return parsed === null ? undefined : parsed;
};
const instant = (value: unknown): CanonicalInstant | null =>
  typeof value === 'string' ? normalizeIsoTimestamp(value) : null;
const optionalInstant = (value: unknown): CanonicalInstant | null | undefined => {
  if (value === null || value === undefined) {
    return null;
  }
  return instant(value) ?? undefined;
};
const oneOf = <const Values extends readonly string[]>(values: Values, value: unknown): Values[number] | undefined =>
  typeof value === 'string' && (values as readonly string[]).includes(value) ? (value as Values[number]) : undefined;
const optionalOneOf = <const Values extends readonly string[]>(
  values: Values,
  value: unknown,
): Values[number] | null | undefined => (value === null || value === undefined ? null : oneOf(values, value));
const hasOnlyKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).every((key) => keys.includes(key));

export const isWorkThreadId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

// Field schemas shared by the stored rows below and the wire commands further down (plan 148).
const WorkThreadIdSchema = Schema.String.check(Schema.makeFilter((value: string) => isWorkThreadId(value)));
const nonBlank = Schema.makeFilter((value: string) => value.trim().length > 0);
const RequiredText = (maxLength: number) => Schema.String.check(Schema.isMaxLength(maxLength), nonBlank);
/** Absent, `undefined` or `null` all read as `null`. */
const OptionalText = (maxLength: number) => Schema.optional(Schema.NullOr(RequiredText(maxLength)));
const RevisionSchema = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1));

// The stored-row schemas (plan 148 packet E2, decision 6). Each one is a yes/no guard (`storedGuard`: unknown
// keys refused at every level) that accepts exactly what the hand guard it replaced accepted, pinned by
// `work-thread-stored-characterization.test.ts`; the parser then builds its result from the original values,
// with the normalization it always applied. An optional field may be absent, `undefined` or `null` (read as
// `null`).

/** An instant text `normalizeIsoTimestamp` reads; a number or a `Date` never was one here. */
const StoredInstant = Schema.String.check(
  Schema.makeFilter((value: string) => normalizeIsoTimestamp(value) !== null, { expected: 'an ISO instant' }),
);
const StoredOptionalInstant = Schema.optional(Schema.NullOr(StoredInstant));
const OptionalLiteral = <const Values extends readonly string[]>(values: Values) =>
  Schema.optional(Schema.NullOr(Schema.Literals(values)));

/** The normalized spelling of an instant the schema already accepted (a refusal there is a defect, not data). */
const storedInstant = (value: string): CanonicalInstant => {
  const normalized = normalizeIsoTimestamp(value);
  if (normalized === null) {
    throw new TypeError('A Work thread instant the stored guard accepted does not read');
  }
  return normalized;
};
const storedOptionalInstant = (value: string | null | undefined): CanonicalInstant | null =>
  value === null || value === undefined ? null : storedInstant(value);

const StoredWaitSchema = Schema.Struct({
  kind: Schema.Literals(WORK_THREAD_WAIT_KINDS),
  linkKey: RequiredText(WORK_THREAD_BOUNDS.maxKey),
  since: StoredInstant,
});
const isStoredWait = storedGuard(StoredWaitSchema);

const waitFrom = (wait: typeof StoredWaitSchema.Type): WorkThreadWait => ({
  kind: wait.kind,
  linkKey: wait.linkKey,
  since: storedInstant(wait.since),
});

/** Absent, `undefined` or `null` is no wait (`null`); a value that is not a wait is `undefined`. */
const parseWait = (value: unknown): WorkThreadWait | null | undefined => {
  if (value === null || value === undefined) {
    return null;
  }
  return isStoredWait(value) ? waitFrom(value) : undefined;
};

const WorkThreadSchema = Schema.Struct({
  createdAt: StoredInstant,
  doneAt: StoredOptionalInstant,
  doneReason: OptionalText(WORK_THREAD_BOUNDS.maxReason),
  followRevision: RevisionSchema,
  followState: Schema.Literals(WORK_THREAD_FOLLOW_STATES),
  intent: OptionalLiteral(WORK_THREAD_INTENTS),
  machineId: RequiredText(WORK_THREAD_BOUNDS.maxKey),
  note: OptionalText(WORK_THREAD_BOUNDS.maxNote),
  objective: OptionalText(WORK_THREAD_BOUNDS.maxObjective),
  origin: Schema.Literals(WORK_THREAD_ORIGINS),
  originKey: OptionalText(WORK_THREAD_BOUNDS.maxKey),
  projectLabel: OptionalText(WORK_THREAD_BOUNDS.maxTitle),
  threadId: WorkThreadIdSchema,
  title: RequiredText(WORK_THREAD_BOUNDS.maxTitle),
  updatedAt: StoredInstant,
  waitingFor: OptionalText(WORK_THREAD_BOUNDS.maxWaitingFor),
  waitingOn: Schema.optional(Schema.NullOr(StoredWaitSchema)),
}).check(
  // Only a user thread has no origin key; only a done thread is dated done or says why; only a waiting thread
  // says what it waits for.
  Schema.makeFilter(
    (thread) =>
      (thread.origin === 'user') === ((thread.originKey ?? null) === null) &&
      (thread.followState === 'done') === ((thread.doneAt ?? null) !== null) &&
      (thread.followState === 'done' || (thread.doneReason ?? null) === null) &&
      (thread.followState === 'waiting' ||
        ((thread.waitingFor ?? null) === null && (thread.waitingOn ?? null) === null)),
    { expected: 'the origin key, done and waiting fields the follow state allows' },
  ),
);
const isStoredWorkThread = storedGuard(WorkThreadSchema);

export const parseWorkThread = (value: unknown): WorkThread | null => {
  if (!isStoredWorkThread(value)) {
    return null;
  }
  return {
    createdAt: storedInstant(value.createdAt),
    doneAt: storedOptionalInstant(value.doneAt),
    doneReason: value.doneReason ?? null,
    followRevision: value.followRevision,
    followState: value.followState,
    intent: value.intent ?? null,
    machineId: value.machineId,
    note: value.note ?? null,
    objective: value.objective ?? null,
    origin: value.origin,
    originKey: value.originKey ?? null,
    projectLabel: value.projectLabel ?? null,
    threadId: value.threadId,
    title: value.title,
    updatedAt: storedInstant(value.updatedAt),
    waitingFor: value.waitingFor ?? null,
    waitingOn: value.waitingOn === null || value.waitingOn === undefined ? null : waitFrom(value.waitingOn),
  };
};

export const parseWorkThreadLink = (value: unknown): WorkThreadLink | null => {
  if (
    !(
      isRecord(value) &&
      hasOnlyKeys(value, ['createdAt', 'detachedAt', 'key', 'kind', 'linkId', 'provenance', 'threadId'])
    )
  ) {
    return null;
  }
  const kind = oneOf(WORK_THREAD_LINK_KINDS, value.kind);
  const key = requiredText(value.key, WORK_THREAD_BOUNDS.maxKey);
  const provenance = oneOf(WORK_THREAD_LINK_PROVENANCES, value.provenance);
  const createdAt = instant(value.createdAt);
  const detachedAt = optionalInstant(value.detachedAt);
  if (
    kind === undefined ||
    key === null ||
    parseWorkThreadLinkKey(kind, key) === null ||
    provenance === undefined ||
    createdAt === null ||
    detachedAt === undefined ||
    !isWorkThreadId(value.linkId) ||
    !isWorkThreadId(value.threadId)
  ) {
    return null;
  }
  return { createdAt, detachedAt, key, kind, linkId: value.linkId, provenance, threadId: value.threadId };
};

const textList = (value: unknown, maxLength: number, maxItems: number): readonly string[] | null => {
  if (value === null || value === undefined) {
    return [];
  }
  if (!Array.isArray(value) || value.length > maxItems) {
    return null;
  }
  const items = value.map((item) => requiredText(item, maxLength));
  return items.every((item): item is string => item !== null) ? items : null;
};

export const parseWorkThreadEvent = (value: unknown): WorkThreadEvent | null => {
  if (
    !(
      isRecord(value) &&
      hasOnlyKeys(value, [
        'acknowledgedRemainders',
        'at',
        'eventId',
        'fromState',
        'kind',
        'linkKey',
        'reason',
        'threadId',
        'toState',
      ])
    )
  ) {
    return null;
  }
  const kind = oneOf(WORK_THREAD_EVENT_KINDS, value.kind);
  const at = instant(value.at);
  const fromState = optionalOneOf(WORK_THREAD_FOLLOW_STATES, value.fromState);
  const toState = optionalOneOf(WORK_THREAD_FOLLOW_STATES, value.toState);
  const linkKey = optionalText(value.linkKey, WORK_THREAD_BOUNDS.maxKey);
  const reason = optionalText(value.reason, WORK_THREAD_BOUNDS.maxNote);
  const acknowledgedRemainders = textList(
    value.acknowledgedRemainders,
    WORK_THREAD_BOUNDS.maxReason,
    WORK_THREAD_BOUNDS.maxAcknowledgedRemainders,
  );
  if (
    kind === undefined ||
    at === null ||
    fromState === undefined ||
    toState === undefined ||
    linkKey === undefined ||
    reason === undefined ||
    acknowledgedRemainders === null ||
    !isWorkThreadId(value.eventId) ||
    !isWorkThreadId(value.threadId)
  ) {
    return null;
  }
  return {
    acknowledgedRemainders,
    at,
    eventId: value.eventId,
    fromState,
    kind,
    linkKey,
    reason,
    threadId: value.threadId,
    toState,
  };
};

// ---------------------------------------------------------------------------------------------
// Commands from the wire, as Effect Schema (plan 148). The stored wait (`parseWait`) and the key
// grammar (`parseWorkThreadLinkKey`), shared with the stored-row parsers, stay the authority, embedded below.
// ---------------------------------------------------------------------------------------------

const LinkKeyOf = (kind: WorkThreadLinkKind) =>
  RequiredText(WORK_THREAD_BOUNDS.maxKey).check(
    Schema.makeFilter((key: string) => parseWorkThreadLinkKey(kind, key) !== null, { expected: `a ${kind} key` }),
  );

/** `parseWait`, shared with the stored thread parser, decides and normalizes the expectation. */
const WaitSchema = Schema.declareConstructor<WorkThreadWait | null>()([], () => (input: unknown) => {
  const wait = parseWait(input);
  return wait === undefined
    ? Exit.fail(new SchemaIssue.InvalidValue({ message: 'Expected a Work thread wait.' }))
    : Exit.succeed(wait);
});

/**
 * A list read the way the hand parser read it, `Array.prototype.map` then `every`: the length bound
 * first, then each entry; a hole is skipped and kept, where `Schema.Array` would read it as
 * `undefined` and refuse it.
 */
const HoleTolerantList = <S extends Schema.ConstraintDecoder<unknown>>(
  item: S,
  bounds: { readonly maximum: number; readonly minimum: number },
) =>
  Schema.declareConstructor<readonly S['Type'][]>()([], () => (input, _self, options) => {
    if (!Array.isArray(input) || input.length < bounds.minimum || input.length > bounds.maximum) {
      return Exit.fail(
        new SchemaIssue.InvalidValue({
          message: `Expected a list of ${bounds.minimum} to ${bounds.maximum} entries.`,
        }),
      );
    }
    const decode = Schema.decodeUnknownResult(item, options);
    const entries: S['Type'][] = new Array(input.length);
    for (let index = 0; index < input.length; index += 1) {
      if (index in input) {
        const decoded = decode(input[index]);
        if (Result.isFailure(decoded)) {
          return Exit.fail(new SchemaIssue.Pointer([index], decoded.failure.issue));
        }
        entries[index] = decoded.success;
      }
    }
    return Exit.succeed(entries);
  });

const LinkInputSchema = Schema.Struct({
  key: RequiredText(WORK_THREAD_BOUNDS.maxKey),
  kind: Schema.Literals(WORK_THREAD_LINK_KINDS),
}).check(
  Schema.makeFilter((link) => parseWorkThreadLinkKey(link.kind, link.key) !== null, {
    expected: 'a key of the link kind',
  }),
);

const ParticipantSchema = Schema.Struct({ expectedRevision: RevisionSchema, threadId: WorkThreadIdSchema });

const commandId = WorkThreadIdSchema;
const threadId = WorkThreadIdSchema;

const CreateCommand = Schema.Struct({
  commandId,
  intent: Schema.optional(Schema.NullOr(Schema.Literals(WORK_THREAD_INTENTS))),
  links: Schema.optional(
    Schema.NullOr(HoleTolerantList(LinkInputSchema, { maximum: WORK_THREAD_BOUNDS.maxLinksPerThread, minimum: 0 })),
  ),
  objective: OptionalText(WORK_THREAD_BOUNDS.maxObjective),
  op: Schema.Literal('create'),
  projectLabel: OptionalText(WORK_THREAD_BOUNDS.maxTitle),
  title: RequiredText(WORK_THREAD_BOUNDS.maxTitle),
});

const SetFollowStateCommand = Schema.Struct({
  acknowledgedRemainders: Schema.optional(
    Schema.NullOr(
      HoleTolerantList(RequiredText(WORK_THREAD_BOUNDS.maxReason), {
        maximum: WORK_THREAD_BOUNDS.maxAcknowledgedRemainders,
        minimum: 0,
      }),
    ),
  ),
  commandId,
  expectedRevision: RevisionSchema,
  op: Schema.Literal('set-follow-state'),
  reason: OptionalText(WORK_THREAD_BOUNDS.maxReason),
  threadId,
  to: Schema.Literals(WORK_THREAD_FOLLOW_STATES),
  waitingFor: OptionalText(WORK_THREAD_BOUNDS.maxWaitingFor),
  waitingOn: Schema.optional(WaitSchema),
}).check(
  // Only a waiting thread says what it waits for.
  Schema.makeFilter(
    (command) =>
      command.to === 'waiting' || ((command.waitingFor ?? null) === null && (command.waitingOn ?? null) === null),
    { expected: 'no waitingFor or waitingOn unless the thread waits' },
  ),
);

const CombineCommand = Schema.Struct({
  commandId,
  op: Schema.Literal('combine'),
  participants: HoleTolerantList(ParticipantSchema, { maximum: WORK_THREAD_BOUNDS.maxCombinedThreads, minimum: 2 }),
  threadId,
  ticketKey: LinkKeyOf('jira-issue'),
}).check(
  // Distinct participants, the kept task among them (read as the hand parser read a holed list).
  Schema.makeFilter(
    (command) =>
      new Set(command.participants.map((item) => item.threadId)).size === command.participants.length &&
      command.participants.some((item) => item.threadId === command.threadId),
    { expected: 'distinct participants that include the kept task' },
  ),
);

const WorkThreadCommandWire = Schema.Union([
  CreateCommand,
  SetFollowStateCommand,
  Schema.Struct({
    commandId,
    key: RequiredText(WORK_THREAD_BOUNDS.maxKey),
    kind: Schema.Literals(WORK_THREAD_LINK_KINDS),
    op: Schema.Literal('link'),
    threadId,
  }).check(
    Schema.makeFilter((command) => parseWorkThreadLinkKey(command.kind, command.key) !== null, {
      expected: 'a key of the link kind',
    }),
  ),
  Schema.Struct({ commandId, linkId: WorkThreadIdSchema, op: Schema.Literal('detach-link'), threadId }),
  Schema.Struct({
    commandId,
    key: Schema.String.check(
      Schema.makeFilter((key: string) => parseWorkThreadLinkKey('session', key) !== null, {
        expected: 'a session key',
      }),
    ),
    op: Schema.Literal('detach-session'),
    threadId,
  }),
  Schema.Struct({
    commandId,
    note: OptionalText(WORK_THREAD_BOUNDS.maxNote),
    op: Schema.Literal('set-note'),
    threadId,
  }),
  Schema.Struct({
    commandId,
    op: Schema.Literal('rename'),
    threadId,
    title: RequiredText(WORK_THREAD_BOUNDS.maxTitle),
  }),
  CombineCommand,
  Schema.Struct({ commandId, expectedRevision: RevisionSchema, op: Schema.Literal('separate'), threadId }),
  Schema.Struct({
    commandId,
    dismissed: Schema.Boolean,
    key: LinkKeyOf('jira-issue'),
    op: Schema.Literal('dismiss-intake'),
  }),
]);

type WorkThreadCommandWire = typeof WorkThreadCommandWire.Type;

/** Fills what the wire may leave out: an absent optional value is `null`, an absent list is empty. */
const completedCommand = (command: WorkThreadCommandWire): WorkThreadCommand => {
  switch (command.op) {
    case 'create':
      return {
        commandId: command.commandId,
        intent: command.intent ?? null,
        links: command.links ?? [],
        objective: command.objective ?? null,
        op: command.op,
        projectLabel: command.projectLabel ?? null,
        title: command.title,
      };
    case 'set-follow-state':
      return {
        acknowledgedRemainders: command.acknowledgedRemainders ?? [],
        commandId: command.commandId,
        expectedRevision: command.expectedRevision,
        op: command.op,
        reason: command.reason ?? null,
        threadId: command.threadId,
        to: command.to,
        waitingFor: command.waitingFor ?? null,
        waitingOn: command.waitingOn ?? null,
      };
    case 'set-note':
      return { commandId: command.commandId, note: command.note ?? null, op: command.op, threadId: command.threadId };
    default:
      return command;
  }
};

/**
 * A Work thread command from the wire: each `op` its own strict structure, decoded to the complete
 * `WorkThreadCommand` (absent optional values filled, the wait instant normalized).
 */
export const WorkThreadCommandSchema = Schema.declareConstructor<WorkThreadCommand>()(
  [],
  () => (input, _self, options) => {
    const decoded = Schema.decodeUnknownResult(WorkThreadCommandWire, options)(input);
    return Result.isSuccess(decoded)
      ? Exit.succeed(completedCommand(decoded.success))
      : Exit.fail(decoded.failure.issue);
  },
);

const decodeWorkThreadCommand = decodeOwned(WorkThreadCommandSchema);

/** Validates a command from the wire. Returns `null` for any unknown field or invalid value. */
export const parseWorkThreadCommand = (value: unknown): WorkThreadCommand | null => {
  const decoded = decodeWorkThreadCommand(value);
  return Result.isSuccess(decoded) ? decoded.success : null;
};
