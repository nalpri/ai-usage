import { type CanonicalInstant, isCanonicalInstant } from '@ai-usage/report-core/canonical-instant';
import { type ApiPriceMeasurement, parseApiPriceMeasurement } from '@ai-usage/report-core/provenance';
import {
  parseCheckoutStatusObservation,
  parseJiraIssueObservation,
  parsePullRequestObservation,
} from '@ai-usage/report-core/work-attention';
import {
  isWorkThreadId,
  parseWorkThread,
  parseWorkThreadCommand,
  parseWorkThreadEvent,
  parseWorkThreadLink,
  WORK_THREAD_BOUNDS,
  WORK_THREAD_COMMAND_FAILURES,
  WORK_THREAD_ORIGINS,
  type WorkIntakeCommandResult,
  type WorkThreadCommand,
  type WorkThreadCommandResult,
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
import {
  array,
  boolean,
  custom,
  finite,
  type InferOutput,
  literal,
  maxLength,
  maxValue,
  minLength,
  minValue,
  nullable,
  number,
  parse,
  picklist,
  pipe,
  safeInteger,
  safeParse,
  strictObject,
  string,
  transform,
  variant,
} from 'valibot';
import { publicErrorMap } from './errors';
import { rpcProcedure } from './rpc-procedure';
import { isJsonWireValue, publicMessageSchema } from './schema-conventions';

/** Frozen domain parsers remain the authority; normalize their accepted wire values once. */
const frozenSchema = <T>(parser: (value: unknown) => T | null) =>
  pipe(
    custom<T>((value) => parser(value) !== null, 'Invalid Work thread value.'),
    transform((value) => {
      const result = parser(value);
      if (result === null) {
        throw new Error('Invalid Work thread value.');
      }
      return result;
    }),
  );
const instant = custom<CanonicalInstant>(isCanonicalInstant, 'Expected a canonical ISO timestamp.');
const id = custom<string>(isWorkThreadId, 'Expected a UUID.');
const text = pipe(string(), minLength(1), maxLength(WORK_THREAD_BOUNDS.maxKey));
const count = pipe(number(), safeInteger(), minValue(0));
// Stored session durations may be fractional milliseconds; reads only widen (ADR 0075).
const duration = pipe(number(), finite(), minValue(0));
const revision = pipe(number(), safeInteger(), minValue(1));
const thread = frozenSchema(parseWorkThread);
const link = frozenSchema(parseWorkThreadLink);
const event = frozenSchema(parseWorkThreadEvent);
const source = strictObject({
  lastRunAt: nullable(instant),
  message: nullable(publicMessageSchema),
  source: picklist(['checkouts', 'github', 'jira', 'sessions']),
  state: picklist(WORK_THREAD_SOURCE_STATES),
});
const checkout = frozenSchema(parseCheckoutStatusObservation);
const pr = frozenSchema(parsePullRequestObservation);
const jira = frozenSchema(parseJiraIssueObservation);
const markers = strictObject({
  local: pipe(
    array(
      strictObject({
        checkoutPath: nullable(pipe(string(), minLength(1), maxLength(4096))),
        key: text,
        lastSessionActivityAt: nullable(instant),
        latest: nullable(checkout),
        latestSuccessful: nullable(checkout),
        via: picklist(['branch-link', 'session-checkout']),
      }),
    ),
    maxLength(WORK_THREAD_BOUNDS.maxLinksPerThread),
  ),
  pullRequests: pipe(
    array(
      strictObject({
        key: text,
        latest: nullable(pr),
        latestSuccessful: nullable(pr),
        mergeable: nullable(picklist(['mergeable', 'conflicting', 'unknown'])),
        mergeStateStatus: nullable(text),
        role: nullable(picklist(['author', 'review-requested', 'team-review-requested'])),
      }),
    ),
    maxLength(WORK_THREAD_BOUNDS.maxLinksPerThread),
  ),
  jiraIssues: pipe(
    array(strictObject({ key: text, latest: nullable(jira), latestSuccessful: nullable(jira) })),
    maxLength(WORK_THREAD_BOUNDS.maxLinksPerThread),
  ),
});
const nativeRequest = strictObject({
  key: pipe(string(), minLength(1), maxLength(4096)),
  sessionKey: text,
  machineId: text,
  harness: text,
  sourceSessionId: text,
  callId: nullable(text),
  questionId: nullable(text),
  askedAt: nullable(instant),
  answeredAt: nullable(instant),
  observedAt: instant,
  text: pipe(string(), maxLength(WORK_THREAD_VIEW_BOUNDS.maxEpisodeText)),
  state: picklist(['open', 'answered', 'uncertain', 'withdrawn']),
  evidence: picklist(['codex-request-user-input', 'codex-request-user-input-async', 'claude-desktop-declaration']),
  detail: publicMessageSchema,
});
const nativeRequests = pipe(array(nativeRequest), maxLength(WORK_THREAD_VIEW_BOUNDS.maxNativeRequests));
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
  key: pipe(string(), minLength(1), maxLength(4096)),
  observedAt: nullable(instant),
  source: picklist(WORK_THREAD_REMAINDER_SOURCES),
} as const;
const remainder = variant('kind', [
  strictObject({ ...remainderEvidence, kind: literal('native-request'), request: nativeRequest }),
  strictObject({
    ...remainderEvidence,
    kind: literal('local-files'),
    modified: nullable(count),
    staged: nullable(count),
    untracked: nullable(count),
  }),
  strictObject({ ...remainderEvidence, kind: picklist(WORK_THREAD_COUNTED_REMAINDER_KINDS), count }),
  strictObject({
    ...remainderEvidence,
    kind: picklist(WORK_THREAD_BASE_REMAINDER_KINDS),
    baseRef: nullable(pipe(string(), maxLength(WORK_THREAD_BOUNDS.maxKey))),
  }),
  strictObject({ ...remainderEvidence, kind: literal('source-unavailable'), outcome: text }),
  strictObject({ ...remainderEvidence, kind: picklist(WORK_THREAD_PLAIN_REMAINDER_KINDS) }),
]);
/** A task's reading, computed per read by report-core; the browser words it and never derives it. */
const reading = strictObject({
  band: picklist(WORK_THREAD_BANDS),
  situation: strictObject({
    action: picklist(WORK_THREAD_SITUATION_ACTIONS),
    hint: picklist(WORK_THREAD_SITUATION_HINTS),
    reason: picklist(WORK_THREAD_SITUATION_REASONS),
    remainders: pipe(array(remainder), maxLength(MAX_REMAINDERS_PER_ROW)),
  }),
  waitSince: strictObject({ at: instant, basis: picklist(WORK_THREAD_WAIT_BASES) }),
});
const reference = strictObject({
  threadId: id,
  title: pipe(string(), minLength(1), maxLength(WORK_THREAD_BOUNDS.maxTitle)),
});
export const workThreadRowSchema = strictObject({
  nativeRequests,
  nativeRequestCoverage: picklist(['complete', 'partial']),
  afterDone: nullable(strictObject({ count, latestAt: instant })),
  combinedThreads: pipe(array(reference), maxLength(WORK_THREAD_BOUNDS.maxCombinedThreads)),
  delegatedSessionCount: count,
  firstActivityAt: instant,
  lastActivityAt: instant,
  links: pipe(array(link), maxLength(WORK_THREAD_BOUNDS.maxLinksPerThread)),
  markers,
  marks: pipe(
    array(
      strictObject({
        at: instant,
        fact: nullable(picklist(WORK_THREAD_FACT_EVENT_KINDS)),
        harness: nullable(text),
        kind: picklist(['session', 'event']),
        label: nullable(pipe(string(), minLength(1), maxLength(WORK_THREAD_VIEW_BOUNDS.maxEpisodeText))),
        source: nullable(strictObject({ key: text, label: text })),
      }),
    ),
    maxLength(WORK_THREAD_VIEW_BOUNDS.maxMarksPerRow),
  ),
  reading,
  runningSessions: count,
  sessionCount: count,
  thread,
  volume: strictObject({
    apiValue: frozenSchema(apiValue),
    coverage: picklist(['complete', 'partial']),
    measuredSessions: count,
    rootOwnedSessions: count,
    unmeasuredSessions: count,
  }),
});
export const workThreadsListInputSchema = strictObject({
  cursor: nullable(pipe(string(), minLength(1), maxLength(4096))),
  limit: pipe(number(), safeInteger(), minValue(1), maxValue(WORK_THREAD_VIEW_BOUNDS.maxPageSize)),
  project: nullable(pipe(string(), minLength(1), maxLength(WORK_THREAD_BOUNDS.maxTitle))),
  search: nullable(pipe(string(), maxLength(WORK_THREAD_VIEW_BOUNDS.maxSearch))),
  tab: picklist(WORK_THREAD_TABS),
});
export const workThreadsDetailInputSchema = strictObject({ threadId: id });
const jiraIntakeItem = strictObject({ firstSeenAt: instant, issue: nullable(jira), key: text });
const combineSuggestion = strictObject({
  blockers: pipe(array(publicMessageSchema), maxLength(WORK_THREAD_VIEW_BOUNDS.maxCombineBlockers)),
  issue: nullable(jira),
  keptThreadId: id,
  participants: pipe(
    array(
      strictObject({
        followRevision: revision,
        origin: picklist(WORK_THREAD_ORIGINS),
        pullRequestKeys: pipe(array(text), maxLength(WORK_THREAD_BOUNDS.maxLinksPerThread)),
        sessionCount: count,
        threadId: id,
        title: pipe(string(), minLength(1), maxLength(WORK_THREAD_BOUNDS.maxTitle)),
      }),
    ),
    minLength(2),
    maxLength(WORK_THREAD_VIEW_BOUNDS.maxCombineParticipants),
  ),
  ticketKey: text,
});
export const workThreadsListDataSchema = strictObject({
  combineSuggestions: strictObject({
    items: pipe(array(combineSuggestion), maxLength(WORK_THREAD_VIEW_BOUNDS.maxCombineSuggestions)),
    truncated: boolean(),
  }),
  counts: strictObject({ done: count, open: count }),
  generatedAt: instant,
  jiraIntake: strictObject({
    items: pipe(array(jiraIntakeItem), maxLength(WORK_THREAD_VIEW_BOUNDS.maxJiraIntake)),
    truncated: boolean(),
  }),
  machineId: text,
  nextCursor: nullable(pipe(string(), minLength(1), maxLength(4096))),
  projects: pipe(array(text), maxLength(WORK_THREAD_VIEW_BOUNDS.maxProjects)),
  rows: pipe(array(workThreadRowSchema), maxLength(WORK_THREAD_VIEW_BOUNDS.maxPageSize)),
  skippedEvents: count,
  sources: pipe(array(source), maxLength(4)),
});
const episodeText = nullable(pipe(string(), maxLength(WORK_THREAD_VIEW_BOUNDS.maxEpisodeText)));
const episodeFields = {
  nativeRequests,
  activeMs: nullable(duration),
  endedAt: nullable(instant),
  firstPrompt: episodeText,
  harness: text,
  lastInstruction: episodeText,
  launchedBy: nullable(strictObject({ harness: text, title: episodeText })),
  linkKey: text,
  machineId: text,
  origin: nullable(picklist(['human', 'delegated', 'automated-review'])),
  projectLabel: nullable(text),
  question: episodeText,
  result: episodeText,
  resume: variant('kind', [
    strictObject({
      kind: literal('cli-resume'),
      command: pipe(string(), minLength(1), maxLength(4096)),
      cwd: nullable(pipe(string(), minLength(1), maxLength(4096))),
    }),
    strictObject({ kind: literal('none'), reason: publicMessageSchema }),
  ]),
  running: nullable(boolean()),
  sourceSessionId: text,
  spanMs: nullable(duration),
  startedAt: instant,
  title: episodeText,
} as const;
// Validate nested delegations iteratively, bounded independently of JavaScript stack depth.
const episodeFieldsSchema = strictObject(episodeFields);
export const workThreadEpisodeSchema = custom<WorkThreadEpisode>((value) => {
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
      !safeParse(episodeFieldsSchema, fields).success
    ) {
      return false;
    }
    pending.push(...children);
  }
  return true;
}, 'Invalid task session episode.');
export const workThreadsDetailDataSchema = strictObject({
  combinedInto: nullable(reference),
  detachedLinks: pipe(array(link), maxLength(WORK_THREAD_BOUNDS.maxLinksPerThread)),
  episodes: pipe(array(workThreadEpisodeSchema), maxLength(WORK_THREAD_VIEW_BOUNDS.maxEpisodes)),
  events: pipe(array(event), maxLength(WORK_THREAD_BOUNDS.maxEventsPerThread)),
  factEvents: pipe(
    array(
      strictObject({
        actor: nullable(text),
        at: instant,
        key: text,
        kind: picklist(WORK_THREAD_FACT_EVENT_KINDS),
        label: text,
        title: nullable(pipe(string(), maxLength(WORK_THREAD_VIEW_BOUNDS.maxEpisodeText))),
      }),
    ),
    maxLength(WORK_THREAD_VIEW_BOUNDS.maxFactEvents),
  ),
  generatedAt: instant,
  row: workThreadRowSchema,
  skippedEvents: count,
  sources: pipe(array(source), maxLength(4)),
});
// A read answers its data only; a failure travels as the procedure's declared `Unavailable` error
// (ADR 0076). An unknown task is an answer, not a failure: its detail is `null`.
export const workThreadsListOutputSchema = pipe(
  custom<unknown>(isJsonWireValue, 'Expected a finite JSON value.'),
  workThreadsListDataSchema,
);
export const workThreadsDetailOutputSchema = pipe(
  custom<unknown>(isJsonWireValue, 'Expected a finite JSON value.'),
  nullable(workThreadsDetailDataSchema),
);
export const workThreadsCommandInputSchema = frozenSchema(parseWorkThreadCommand);
export const workThreadsCommandOutputSchema = pipe(
  custom<unknown>(isJsonWireValue, 'Expected a finite JSON value.'),
  variant('ok', [
    strictObject({ ok: literal(true), applied: boolean(), followRevision: revision, threadId: nullable(id) }),
    strictObject({
      ok: literal(false),
      currentRevision: nullable(revision),
      failure: picklist(WORK_THREAD_COMMAND_FAILURES),
      message: publicMessageSchema,
    }),
  ]),
);
export type WorkThreadsListInput = WorkThreadListQuery;
export type WorkThreadsDetailInput = InferOutput<typeof workThreadsDetailInputSchema>;
export type WorkThreadsListOutput = InferOutput<typeof workThreadsListOutputSchema>;
export type WorkThreadsDetailOutput = InferOutput<typeof workThreadsDetailOutputSchema>;
export type WorkThreadsCommandInput = WorkThreadCommand;
export type WorkThreadsCommandOutput = WorkThreadCommandResult | WorkIntakeCommandResult;
export const parseWorkThreadsListOutput = (value: unknown): WorkThreadsListOutput =>
  parse(workThreadsListOutputSchema, value);
export const parseWorkThreadsDetailOutput = (value: unknown): WorkThreadsDetailOutput =>
  parse(workThreadsDetailOutputSchema, value);
export const parseWorkThreadsCommandOutput = (value: unknown): WorkThreadsCommandOutput =>
  parse(workThreadsCommandOutputSchema, value);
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
