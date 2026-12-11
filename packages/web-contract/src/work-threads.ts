import { isCanonicalInstant } from '@ai-usage/report-core/canonical-instant';
import { type ApiPriceMeasurement, parseApiPriceMeasurement } from '@ai-usage/report-core/provenance';
import { contractSchema, decodeOwned, handParser } from '@ai-usage/report-core/schema-boundary';
import {
  CheckoutStatusObservationReadSchema,
  JiraIssueObservationReadSchema,
  PullRequestObservationReadSchema,
} from '@ai-usage/report-core/work-attention';
import {
  isWorkThreadId,
  WORK_THREAD_BOUNDS,
  WORK_THREAD_COMMAND_FAILURES,
  WORK_THREAD_ORIGINS,
  type WorkIntakeCommandResult,
  type WorkThreadCommand,
  type WorkThreadCommandResult,
  WorkThreadCommandSchema,
  WorkThreadEventReadSchema,
  WorkThreadLinkReadSchema,
  WorkThreadReadSchema,
} from '@ai-usage/report-core/work-thread';
import {
  WORK_THREAD_BANDS,
  WORK_THREAD_BASE_REMAINDER_KINDS,
  WORK_THREAD_COUNTED_REMAINDER_KINDS,
  WORK_THREAD_PLAIN_REMAINDER_KINDS,
  WORK_THREAD_REMAINDER_SOURCES,
  WORK_THREAD_SITUATION_ACTIONS,
  WORK_THREAD_SITUATION_HINTS,
  WORK_THREAD_SITUATION_REASONS,
  WORK_THREAD_WAIT_BASES,
} from '@ai-usage/report-core/work-thread-situation';
import {
  WORK_THREAD_FACT_EVENT_KINDS,
  WORK_THREAD_SOURCE_STATES,
  WORK_THREAD_TABS,
  WORK_THREAD_VIEW_BOUNDS,
  type WorkThreadEpisode,
  type WorkThreadListQuery,
} from '@ai-usage/report-core/work-thread-view';
import type { ContractRouterClient } from '@orpc/contract';
import * as Exit from 'effect/Exit';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as SchemaIssue from 'effect/SchemaIssue';
import { publicErrorMap } from './errors';
import { rpcProcedure } from './rpc-procedure';
import {
  boundedArray,
  boundedText,
  jsonWire,
  NonNegativeSafeInteger,
  ownedParser,
  PublicMessage,
  taggedUnion,
} from './schema-conventions';

const FROZEN_VALUE_MESSAGE = 'Invalid Work thread value.';
/**
 * A value report-core's schema decides and normalizes (a stored Work fact, a thread and its links and
 * events). The answer reports a refusal as one issue at the value's path, whatever field the schema
 * refused: the Work pages read only that the value is invalid, never which of its fields was.
 */
const workValue = <S extends Schema.Top & Schema.ConstraintDecoder<unknown>>(schema: S) => {
  const decode = decodeOwned(schema);
  return Schema.declareConstructor<S['Type'], S['Type']>()([], () => (input: unknown) => {
    const decoded = decode(input);
    return Result.isSuccess(decoded)
      ? Exit.succeed(decoded.success)
      : Exit.fail(new SchemaIssue.InvalidValue({ message: FROZEN_VALUE_MESSAGE }));
  });
};
/**
 * Frozen domain parsers remain the authority; normalize their accepted wire values once. A parser
 * answers `null` for a value it refuses, which `handParser` (a throw bridge) reads as a throw.
 */
const frozenSchema = <T>(parser: (value: unknown) => T | null) =>
  handParser((value: unknown): T => {
    const parsed = parser(value);
    if (parsed === null) {
      throw new Error(FROZEN_VALUE_MESSAGE);
    }
    return parsed;
  }, FROZEN_VALUE_MESSAGE);
const instant = Schema.declare(isCanonicalInstant, { message: 'Expected a canonical ISO timestamp.' });
const id = Schema.declare(isWorkThreadId, { message: 'Expected a UUID.' });
const text = boundedText(1, WORK_THREAD_BOUNDS.maxKey);
const count = NonNegativeSafeInteger;
// Stored session durations may be fractional milliseconds; reads only widen (ADR 0075).
const duration = Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0));
const revision = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1));
const thread = workValue(WorkThreadReadSchema);
const link = workValue(WorkThreadLinkReadSchema);
const event = workValue(WorkThreadEventReadSchema);
const source = Schema.Struct({
  lastRunAt: Schema.NullOr(instant),
  message: Schema.NullOr(PublicMessage),
  source: Schema.Literals(['checkouts', 'github', 'jira', 'sessions']),
  state: Schema.Literals(WORK_THREAD_SOURCE_STATES),
});
const checkout = workValue(CheckoutStatusObservationReadSchema);
const pr = workValue(PullRequestObservationReadSchema);
const jira = workValue(JiraIssueObservationReadSchema);
const markers = Schema.Struct({
  local: boundedArray(
    Schema.Struct({
      checkoutPath: Schema.NullOr(boundedText(1, 4096)),
      key: text,
      lastSessionActivityAt: Schema.NullOr(instant),
      latest: Schema.NullOr(checkout),
      latestSuccessful: Schema.NullOr(checkout),
      via: Schema.Literals(['branch-link', 'session-checkout']),
    }),
    WORK_THREAD_BOUNDS.maxLinksPerThread,
  ),
  pullRequests: boundedArray(
    Schema.Struct({
      key: text,
      latest: Schema.NullOr(pr),
      latestSuccessful: Schema.NullOr(pr),
      mergeable: Schema.NullOr(Schema.Literals(['mergeable', 'conflicting', 'unknown'])),
      mergeStateStatus: Schema.NullOr(text),
      role: Schema.NullOr(Schema.Literals(['author', 'review-requested', 'team-review-requested'])),
    }),
    WORK_THREAD_BOUNDS.maxLinksPerThread,
  ),
  jiraIssues: boundedArray(
    Schema.Struct({ key: text, latest: Schema.NullOr(jira), latestSuccessful: Schema.NullOr(jira) }),
    WORK_THREAD_BOUNDS.maxLinksPerThread,
  ),
});
const nativeRequest = Schema.Struct({
  key: boundedText(1, 4096),
  sessionKey: text,
  machineId: text,
  harness: text,
  sourceSessionId: text,
  callId: Schema.NullOr(text),
  questionId: Schema.NullOr(text),
  askedAt: Schema.NullOr(instant),
  answeredAt: Schema.NullOr(instant),
  observedAt: instant,
  text: boundedText(0, WORK_THREAD_VIEW_BOUNDS.maxEpisodeText),
  state: Schema.Literals(['open', 'answered', 'uncertain', 'withdrawn']),
  evidence: Schema.Literals([
    'codex-request-user-input',
    'codex-request-user-input-async',
    'claude-desktop-declaration',
  ]),
  detail: PublicMessage,
});
const nativeRequests = boundedArray(nativeRequest, WORK_THREAD_VIEW_BOUNDS.maxNativeRequests);
/** The domain parser stays the authority on a measurement; a refused one is `null` for `frozenSchema`. */
const apiValue = (value: unknown): ApiPriceMeasurement | null => {
  try {
    return parseApiPriceMeasurement(value);
  } catch {
    return null;
  }
};
/*
 * The most remainders one row can produce (`deriveWorkThreadSituation` plus the page's sessions
 * remainder): one per native request it serves; per linked or reached source, at most 5 for a
 * checkout (unread or failed, stale, files, commits, unknown counts), 9 for a pull request (unread
 * or failed, stale, then changes requested, checks, conflict, behind base, unresolved threads,
 * awaiting review, draft or ready to merge) and 3 for a ticket, each marker list bounded by the
 * link bound, plus one per link with no marker at all; and 4 for the task (partial native-request
 * coverage, sessions not all read, a running session, the page's sessions source).
 */
const MAX_REMAINDERS_PER_ROW =
  WORK_THREAD_VIEW_BOUNDS.maxNativeRequests + (5 + 9 + 3 + 1) * WORK_THREAD_BOUNDS.maxLinksPerThread + 4;
const remainderEvidence = {
  key: boundedText(1, 4096),
  observedAt: Schema.NullOr(instant),
  source: Schema.Literals(WORK_THREAD_REMAINDER_SOURCES),
} as const;
// One member per kind: `taggedUnion` reads the kind first, then only the member it names.
const remainder = taggedUnion('kind', [
  Schema.Struct({ ...remainderEvidence, kind: Schema.Literal('native-request'), request: nativeRequest }),
  Schema.Struct({
    ...remainderEvidence,
    kind: Schema.Literal('local-files'),
    modified: Schema.NullOr(count),
    staged: Schema.NullOr(count),
    untracked: Schema.NullOr(count),
  }),
  ...WORK_THREAD_COUNTED_REMAINDER_KINDS.map((kind) =>
    Schema.Struct({ ...remainderEvidence, kind: Schema.Literal(kind), count }),
  ),
  ...WORK_THREAD_BASE_REMAINDER_KINDS.map((kind) =>
    Schema.Struct({
      ...remainderEvidence,
      kind: Schema.Literal(kind),
      baseRef: Schema.NullOr(boundedText(0, WORK_THREAD_BOUNDS.maxKey)),
    }),
  ),
  Schema.Struct({ ...remainderEvidence, kind: Schema.Literal('source-unavailable'), outcome: text }),
  ...WORK_THREAD_PLAIN_REMAINDER_KINDS.map((kind) =>
    Schema.Struct({ ...remainderEvidence, kind: Schema.Literal(kind) }),
  ),
]);
/** A task's reading, computed per read by report-core; the browser words it and never derives it. */
const reading = Schema.Struct({
  band: Schema.Literals(WORK_THREAD_BANDS),
  situation: Schema.Struct({
    action: Schema.Literals(WORK_THREAD_SITUATION_ACTIONS),
    hint: Schema.Literals(WORK_THREAD_SITUATION_HINTS),
    reason: Schema.Literals(WORK_THREAD_SITUATION_REASONS),
    remainders: boundedArray(remainder, MAX_REMAINDERS_PER_ROW),
  }),
  waitSince: Schema.Struct({ at: instant, basis: Schema.Literals(WORK_THREAD_WAIT_BASES) }),
});
const reference = Schema.Struct({
  threadId: id,
  title: boundedText(1, WORK_THREAD_BOUNDS.maxTitle),
});
export const workThreadRowSchema = Schema.Struct({
  nativeRequests,
  nativeRequestCoverage: Schema.Literals(['complete', 'partial']),
  afterDone: Schema.NullOr(Schema.Struct({ count, latestAt: instant })),
  combinedThreads: boundedArray(reference, WORK_THREAD_BOUNDS.maxCombinedThreads),
  delegatedSessionCount: count,
  firstActivityAt: instant,
  lastActivityAt: instant,
  links: boundedArray(link, WORK_THREAD_BOUNDS.maxLinksPerThread),
  markers,
  marks: boundedArray(
    Schema.Struct({
      at: instant,
      fact: Schema.NullOr(Schema.Literals(WORK_THREAD_FACT_EVENT_KINDS)),
      harness: Schema.NullOr(text),
      kind: Schema.Literals(['session', 'event']),
      label: Schema.NullOr(boundedText(1, WORK_THREAD_VIEW_BOUNDS.maxEpisodeText)),
      source: Schema.NullOr(Schema.Struct({ key: text, label: text })),
    }),
    WORK_THREAD_VIEW_BOUNDS.maxMarksPerRow,
  ),
  reading,
  runningSessions: count,
  sessionCount: count,
  thread,
  volume: Schema.Struct({
    apiValue: frozenSchema(apiValue),
    coverage: Schema.Literals(['complete', 'partial']),
    incomplete: Schema.Boolean,
    measuredSessions: count,
    partialSessions: count,
    rootOwnedSessions: count,
    unmeasuredSessions: count,
  }),
});
export const workThreadsListInputSchema = contractSchema(
  Schema.Struct({
    cursor: Schema.NullOr(boundedText(1, 4096)),
    limit: Schema.Number.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(WORK_THREAD_VIEW_BOUNDS.maxPageSize),
    ),
    project: Schema.NullOr(boundedText(1, WORK_THREAD_BOUNDS.maxTitle)),
    search: Schema.NullOr(boundedText(0, WORK_THREAD_VIEW_BOUNDS.maxSearch)),
    tab: Schema.Literals(WORK_THREAD_TABS),
  }),
);
export const workThreadsDetailInputSchema = contractSchema(Schema.Struct({ threadId: id }));
const jiraIntakeItem = Schema.Struct({ firstSeenAt: instant, issue: Schema.NullOr(jira), key: text });
const combineSuggestion = Schema.Struct({
  blockers: boundedArray(PublicMessage, WORK_THREAD_VIEW_BOUNDS.maxCombineBlockers),
  issue: Schema.NullOr(jira),
  keptThreadId: id,
  participants: Schema.Array(
    Schema.Struct({
      followRevision: revision,
      origin: Schema.Literals(WORK_THREAD_ORIGINS),
      pullRequestKeys: boundedArray(text, WORK_THREAD_BOUNDS.maxLinksPerThread),
      sessionCount: count,
      threadId: id,
      title: boundedText(1, WORK_THREAD_BOUNDS.maxTitle),
    }),
  ).check(Schema.isMinLength(2), Schema.isMaxLength(WORK_THREAD_VIEW_BOUNDS.maxCombineParticipants)),
  ticketKey: text,
});
export const workThreadsListDataSchema = Schema.Struct({
  combineSuggestions: Schema.Struct({
    items: boundedArray(combineSuggestion, WORK_THREAD_VIEW_BOUNDS.maxCombineSuggestions),
    truncated: Schema.Boolean,
  }),
  counts: Schema.Struct({ done: count, open: count }),
  generatedAt: instant,
  jiraIntake: Schema.Struct({
    items: boundedArray(jiraIntakeItem, WORK_THREAD_VIEW_BOUNDS.maxJiraIntake),
    truncated: Schema.Boolean,
  }),
  machineId: text,
  nextCursor: Schema.NullOr(boundedText(1, 4096)),
  projects: boundedArray(text, WORK_THREAD_VIEW_BOUNDS.maxProjects),
  rows: boundedArray(workThreadRowSchema, WORK_THREAD_VIEW_BOUNDS.maxPageSize),
  skippedEvents: count,
  sources: boundedArray(source, 4),
});
const episodeText = Schema.NullOr(boundedText(0, WORK_THREAD_VIEW_BOUNDS.maxEpisodeText));
const episodeFields = {
  nativeRequests,
  activeMs: Schema.NullOr(duration),
  endedAt: Schema.NullOr(instant),
  firstPrompt: episodeText,
  harness: text,
  lastInstruction: episodeText,
  launchedBy: Schema.NullOr(Schema.Struct({ harness: text, title: episodeText })),
  linkKey: text,
  machineId: text,
  origin: Schema.NullOr(Schema.Literals(['human', 'delegated', 'automated-review'])),
  projectLabel: Schema.NullOr(text),
  question: episodeText,
  result: episodeText,
  resume: taggedUnion('kind', [
    Schema.Struct({
      kind: Schema.Literal('cli-resume'),
      command: boundedText(1, 4096),
      cwd: Schema.NullOr(boundedText(1, 4096)),
    }),
    Schema.Struct({ kind: Schema.Literal('none'), reason: PublicMessage }),
  ]),
  running: Schema.NullOr(Schema.Boolean),
  sourceSessionId: text,
  spanMs: Schema.NullOr(duration),
  startedAt: instant,
  title: episodeText,
} as const;
// Validate nested delegations iteratively, bounded independently of JavaScript stack depth.
const decodeEpisodeFields = decodeOwned(Schema.Struct(episodeFields));
const isEpisodeTree = (value: unknown): value is WorkThreadEpisode => {
  const pending: unknown[] = [value];
  let visited = 0;
  while (pending.length > 0) {
    const item = pending.pop();
    if (
      ++visited > WORK_THREAD_VIEW_BOUNDS.maxEpisodes ||
      typeof item !== 'object' ||
      item === null ||
      Array.isArray(item)
    ) {
      return false;
    }
    const { children, ...fields } = item as Record<string, unknown>;
    if (
      !Array.isArray(children) ||
      children.length > WORK_THREAD_VIEW_BOUNDS.maxEpisodeChildren ||
      Result.isFailure(decodeEpisodeFields(fields))
    ) {
      return false;
    }
    pending.push(...children);
  }
  return true;
};
export const workThreadEpisodeSchema = Schema.declare(isEpisodeTree, { message: 'Invalid task session episode.' });
export const workThreadsDetailDataSchema = Schema.Struct({
  combinedInto: Schema.NullOr(reference),
  detachedLinks: boundedArray(link, WORK_THREAD_BOUNDS.maxLinksPerThread),
  episodes: boundedArray(workThreadEpisodeSchema, WORK_THREAD_VIEW_BOUNDS.maxEpisodes),
  events: boundedArray(event, WORK_THREAD_BOUNDS.maxEventsPerThread),
  factEvents: boundedArray(
    Schema.Struct({
      actor: Schema.NullOr(text),
      at: instant,
      key: text,
      kind: Schema.Literals(WORK_THREAD_FACT_EVENT_KINDS),
      label: text,
      title: Schema.NullOr(boundedText(0, WORK_THREAD_VIEW_BOUNDS.maxEpisodeText)),
    }),
    WORK_THREAD_VIEW_BOUNDS.maxFactEvents,
  ),
  generatedAt: instant,
  row: workThreadRowSchema,
  skippedEvents: count,
  sources: boundedArray(source, 4),
});
// A read answers its data only; a failure travels as the procedure's declared `Unavailable` error
// (ADR 0076). An unknown task is an answer, not a failure: its detail is `null`.
export const workThreadsListOutputSchema = contractSchema(jsonWire(workThreadsListDataSchema));
export const workThreadsDetailOutputSchema = contractSchema(jsonWire(Schema.NullOr(workThreadsDetailDataSchema)));
// A copy, so the one `contractSchema` call writes its Standard Schema interface onto this constant only.
export const workThreadsCommandInputSchema = contractSchema(WorkThreadCommandSchema.annotate({}));
export const workThreadsCommandOutputSchema = contractSchema(
  jsonWire(
    taggedUnion('ok', [
      Schema.Struct({
        ok: Schema.Literal(true),
        applied: Schema.Boolean,
        followRevision: revision,
        threadId: Schema.NullOr(id),
      }),
      Schema.Struct({
        ok: Schema.Literal(false),
        currentRevision: Schema.NullOr(revision),
        failure: Schema.Literals(WORK_THREAD_COMMAND_FAILURES),
        message: PublicMessage,
      }),
    ]),
  ),
);
export type WorkThreadsListInput = WorkThreadListQuery;
export type WorkThreadsDetailInput = typeof workThreadsDetailInputSchema.Type;
export type WorkThreadsListOutput = typeof workThreadsListOutputSchema.Type;
export type WorkThreadsDetailOutput = typeof workThreadsDetailOutputSchema.Type;
export type WorkThreadsCommandInput = WorkThreadCommand;
export type WorkThreadsCommandOutput = WorkThreadCommandResult | WorkIntakeCommandResult;
export const parseWorkThreadsListOutput: (value: unknown) => WorkThreadsListOutput = ownedParser(
  workThreadsListOutputSchema,
  'Work threads list',
);
export const parseWorkThreadsDetailOutput: (value: unknown) => WorkThreadsDetailOutput = ownedParser(
  workThreadsDetailOutputSchema,
  'Work thread detail',
);
export const parseWorkThreadsCommandOutput: (value: unknown) => WorkThreadsCommandOutput = ownedParser(
  workThreadsCommandOutputSchema,
  'Work thread command',
);
export const workThreadsContract = {
  list: rpcProcedure({
    demo: 'synthetic-only',
    errors: { Unavailable: publicErrorMap.Unavailable },
    method: 'POST',
    path: '/work/threads',
    requestSize: 'bounded-rpc-json',
    responseSize: 'bounded-json',
    transport: 'query',
  })
    .input(workThreadsListInputSchema)
    .output(workThreadsListOutputSchema),
  detail: rpcProcedure({
    demo: 'synthetic-only',
    errors: { Unavailable: publicErrorMap.Unavailable },
    method: 'POST',
    path: '/work/threads/detail',
    requestSize: 'bounded-rpc-json',
    responseSize: 'bounded-json',
    transport: 'query',
  })
    .input(workThreadsDetailInputSchema)
    .output(workThreadsDetailOutputSchema),
  command: rpcProcedure({
    demo: 'synthetic-only',
    errors: {
      Forbidden: publicErrorMap.Forbidden,
      InvalidInput: publicErrorMap.InvalidInput,
      Unavailable: { message: 'The task command could not be recorded.', status: 503 },
    },
    method: 'POST',
    path: '/work/threads/command',
    requestSize: 'bounded-rpc-json',
    responseSize: 'bounded-json',
    transport: 'mutation',
  })
    .input(workThreadsCommandInputSchema)
    .output(workThreadsCommandOutputSchema),
} as const;
export type WorkThreadsContractClient = ContractRouterClient<typeof workThreadsContract>;
