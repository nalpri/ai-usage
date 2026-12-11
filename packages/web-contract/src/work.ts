import { isCanonicalInstant } from '@ai-usage/report-core/canonical-instant';
import { CODEX_WORK_BOUNDS } from '@ai-usage/report-core/codex-work-observation';
import { ApiPriceMeasurementSchema } from '@ai-usage/report-core/provenance';
import { contractSchema } from '@ai-usage/report-core/schema-boundary';
import {
  CHECKOUT_STATUS_OUTCOMES,
  CLAUDE_DESKTOP_SUGGESTION_RESOLUTIONS,
  CLAUDE_DESKTOP_TITLE_SOURCES,
  CLAUDE_DESKTOP_TURN_STATUSES,
  JIRA_ISSUE_KEY_PATTERN,
  JIRA_ISSUE_OBSERVATION_OUTCOMES,
  JIRA_STATUS_CATEGORIES,
  PULL_REQUEST_CHECK_ROLLUPS,
  PULL_REQUEST_OBSERVATION_OUTCOMES,
  PULL_REQUEST_STATES,
  WORK_ATTENTION_BOUNDS,
  WORK_ATTENTION_KINDS,
  WORK_FACT_SOURCES,
  WORK_INTERPRETATION_KINDS,
} from '@ai-usage/report-core/work-attention';
import {
  WORK_JOURNAL_BOUNDS,
  WORK_JOURNAL_CLI_SESSION_ID_PATTERN,
  WORK_JOURNAL_LAST_WRITE_SOURCES,
  WORK_JOURNAL_SKIP_REASONS,
  WORK_JOURNAL_SOURCE_KEYS,
} from '@ai-usage/report-core/work-journal';
import {
  WORK_JOURNAL_SESSION_BOUNDS,
  WORK_JOURNAL_SESSION_CHECKS,
  WORK_JOURNAL_SESSION_PULL_REQUEST_STATES,
  WORK_JOURNAL_SESSION_PULL_REQUEST_TIES,
  WORK_JOURNAL_SESSION_REVIEW_DECISIONS,
} from '@ai-usage/report-core/work-journal-session';
import type { ContractRouterClient } from '@orpc/contract';
import * as Schema from 'effect/Schema';
import { publicErrorMap } from './errors';
import { rpcProcedure } from './rpc-procedure';
import {
  boundedArray,
  boundedText,
  EmptyInput,
  jsonWire,
  NonNegativeSafeInteger,
  ownedParser,
  taggedUnion,
} from './schema-conventions';

/**
 * The Work attention procedure (ADR 0050). The output mirrors `WorkAttentionDataset` from
 * `@ai-usage/report-core/work-attention` field for field, under the same bounds, so a root the
 * read model built is exactly a root the browser receives. Failures travel inside the envelope,
 * tagged with an existing public error family, so the page can render "unavailable" and
 * "read-only in demo" without a second contract.
 */

const {
  maxChildrenTitles,
  maxDetailText,
  maxFacts,
  maxId,
  maxInterpretations,
  maxPath,
  maxReportText,
  maxRoots,
  maxShortText,
} = WORK_ATTENTION_BOUNDS;

const MAX_INTERPRETATION_TEXT = 1024;
const MAX_REVISION_LENGTH = 256;

const instantSchema = Schema.String.check(
  Schema.makeFilter((value: string) => isCanonicalInstant(value), { message: 'Expected a canonical ISO timestamp.' }),
);
const identifierSchema = boundedText(1, maxId);
const shortTextSchema = boundedText(0, maxShortText);
const detailTextSchema = boundedText(0, maxDetailText);
const reportTextSchema = boundedText(0, maxReportText);
const pathTextSchema = boundedText(0, maxPath);
const countSchema = NonNegativeSafeInteger;
const jiraKeySchema = boundedText(0, maxShortText).check(Schema.isPattern(JIRA_ISSUE_KEY_PATTERN));
const positiveIntegerSchema = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1));
/**
 * A text that names something, so is never blank. Each field it guards is non-blank by construction or by
 * the stored guard its value is read through, so the server never answers a blank one; the browser
 * refused one before these rules joined the contract (plan 148).
 */
const nonBlank = Schema.makeFilter((value: string) => value.trim().length > 0, {
  message: 'Expected a non-blank text.',
});
const nameSchema = identifierSchema.check(nonBlank);
const shortNameSchema = shortTextSchema.check(nonBlank);

const provenanceSchema = Schema.Struct({
  coverage: Schema.Literals(['complete', 'partial']),
  machineId: nameSchema,
  observedAt: instantSchema,
  source: Schema.Literals(WORK_FACT_SOURCES),
});

const factBase = { id: nameSchema, provenance: provenanceSchema } as const;

const codexTextSchema = boundedText(1, CODEX_WORK_BOUNDS.maxText);
const codexIdSchema = boundedText(1, CODEX_WORK_BOUNDS.maxId);
const codexNameSchema = codexIdSchema.check(nonBlank);
/**
 * The order of a Codex request's moments, as its stored guard holds it: nothing before it was asked, never
 * both acknowledged and rejected, an answer only to a question with an id.
 */
const codexRequestSchema = Schema.Struct({
  callId: codexNameSchema,
  tool: Schema.Literals(['request_user_input', 'request_user_input_async']),
  askedAt: instantSchema,
  acknowledgedAt: Schema.NullOr(instantSchema),
  rejectedAt: Schema.NullOr(instantSchema),
  questions: Schema.Array(
    Schema.Struct({
      id: Schema.NullOr(codexIdSchema),
      text: codexTextSchema.check(nonBlank),
      textTruncated: Schema.Boolean,
      answeredAt: Schema.NullOr(instantSchema),
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(CODEX_WORK_BOUNDS.maxQuestions)),
}).check(
  Schema.makeFilter(
    (request) =>
      (request.acknowledgedAt === null || request.acknowledgedAt >= request.askedAt) &&
      (request.rejectedAt === null || (request.rejectedAt >= request.askedAt && request.acknowledgedAt === null)) &&
      request.questions.every(
        (question) => question.answeredAt === null || (question.id !== null && question.answeredAt >= request.askedAt),
      ),
    { message: 'A Codex request keeps the order of its moments.' },
  ),
);

export const workFactSchema = taggedUnion('kind', [
  Schema.Struct({
    ...factBase,
    kind: Schema.Literal('codex-user-request'),
    sourceSessionId: codexNameSchema,
    request: codexRequestSchema,
  }),
  Schema.Struct({
    ...factBase,
    kind: Schema.Literal('codex-session-context'),
    sourceSessionId: codexNameSchema,
    originator: Schema.NullOr(codexIdSchema),
    executionSource: Schema.NullOr(codexIdSchema),
    threadSource: Schema.NullOr(codexIdSchema),
    forkedFromId: Schema.NullOr(codexIdSchema),
  }),
  Schema.Struct({
    ...factBase,
    declaredAt: instantSchema,
    desktopSessionId: nameSchema,
    detail: detailTextSchema,
    kind: Schema.Literal('declared-turn'),
    needsAction: Schema.NullOr(detailTextSchema),
    status: Schema.Literals(CLAUDE_DESKTOP_TURN_STATUSES),
  }),
  Schema.Struct({
    ...factBase,
    branch: Schema.NullOr(shortTextSchema),
    declaredBy: Schema.Literals(['root', 'child']),
    host: shortNameSchema,
    kind: Schema.Literal('declared-pull-request'),
    lastActivityAt: instantSchema,
    number: positiveIntegerSchema,
    repository: shortNameSchema,
    state: shortNameSchema,
    url: Schema.NullOr(pathTextSchema),
  }),
  Schema.Struct({
    ...factBase,
    accountLabel: Schema.NullOr(shortTextSchema),
    checksRollup: Schema.NullOr(Schema.Literals(PULL_REQUEST_CHECK_ROLLUPS)),
    draft: Schema.NullOr(Schema.Boolean),
    host: shortNameSchema,
    kind: Schema.Literal('pull-request'),
    mergedAt: Schema.NullOr(instantSchema),
    number: positiveIntegerSchema,
    outcome: Schema.Literals(PULL_REQUEST_OBSERVATION_OUTCOMES),
    repository: shortNameSchema,
    reviewDecision: Schema.NullOr(shortTextSchema),
    state: Schema.NullOr(Schema.Literals(PULL_REQUEST_STATES)),
    updatedAt: Schema.NullOr(instantSchema),
    url: Schema.NullOr(pathTextSchema),
  }),
  Schema.Struct({
    ...factBase,
    ahead: Schema.NullOr(countSchema),
    behind: Schema.NullOr(countSchema),
    branch: Schema.NullOr(shortTextSchema),
    checkoutPath: pathTextSchema.check(nonBlank),
    dirty: Schema.NullOr(Schema.Boolean),
    kind: Schema.Literal('checkout-status'),
    lastCommitAt: Schema.NullOr(instantSchema),
    modifiedCount: Schema.NullOr(countSchema),
    outcome: Schema.Literals(CHECKOUT_STATUS_OUTCOMES),
    stagedCount: Schema.NullOr(countSchema),
    untrackedCount: Schema.NullOr(countSchema),
  }),
  Schema.Struct({
    ...factBase,
    commentCount: Schema.NullOr(countSchema),
    key: jiraKeySchema,
    kind: Schema.Literal('jira-issue'),
    newCommentsSince: Schema.NullOr(countSchema),
    newestCommentAt: Schema.NullOr(instantSchema),
    outcome: Schema.Literals(JIRA_ISSUE_OBSERVATION_OUTCOMES),
    status: Schema.NullOr(shortTextSchema),
    statusCategory: Schema.NullOr(Schema.Literals(JIRA_STATUS_CATEGORIES)),
    updatedAt: Schema.NullOr(instantSchema),
    url: Schema.Null,
  }),
  Schema.Struct({
    ...factBase,
    createdAt: Schema.NullOr(instantSchema),
    kind: Schema.Literal('proposal'),
    resolution: Schema.Literals(['open', ...CLAUDE_DESKTOP_SUGGESTION_RESOLUTIONS]),
    // A resolved proposal's id, and so its title, may be blank: the registry key's guard admits any
    // non-empty id. Never empty, though.
    suggestionId: identifierSchema,
    title: boundedText(1, maxShortText),
    tldr: Schema.NullOr(detailTextSchema),
  }),
  Schema.Struct({ ...factBase, at: instantSchema, kind: Schema.Literal('wrap-up'), text: reportTextSchema }),
  Schema.Struct({ ...factBase, at: instantSchema, kind: Schema.Literal('turn-report'), text: reportTextSchema }),
  Schema.Struct({ ...factBase, branch: shortNameSchema, kind: Schema.Literal('written-branch') }),
  Schema.Struct({
    ...factBase,
    desktopSessionId: nameSchema,
    kind: Schema.Literal('spawned-from'),
    taskId: Schema.NullOr(identifierSchema),
    title: Schema.NullOr(shortTextSchema),
  }),
  Schema.Struct({
    ...factBase,
    at: instantSchema,
    kind: Schema.Literal('side-session-note'),
    report: reportTextSchema,
    sessionId: nameSchema,
    title: shortTextSchema,
  }),
]);

export const workInterpretationSchema = Schema.Struct({
  evidence: boundedArray(nameSchema, maxFacts),
  kind: Schema.Literals(WORK_INTERPRETATION_KINDS),
  text: boundedText(1, MAX_INTERPRETATION_TEXT),
  uncertainty: boundedText(1, maxDetailText),
});

export const workRootSchema = Schema.Struct({
  age: Schema.Struct({
    createdAt: Schema.NullOr(instantSchema),
    declaredAt: Schema.NullOr(instantSchema),
    lastActivityAt: Schema.NullOr(instantSchema),
    lastObservedAt: Schema.NullOr(instantSchema),
  }),
  archived: Schema.Boolean,
  attention: Schema.Literals(WORK_ATTENTION_KINDS),
  children: Schema.Struct({
    blocked: countSchema,
    completed: countSchema,
    count: countSchema,
    reviewReady: countSchema,
    titles: boundedArray(shortTextSchema, maxChildrenTitles),
  }),
  declared: Schema.NullOr(
    Schema.Struct({
      at: instantSchema,
      detail: detailTextSchema,
      needsAction: Schema.NullOr(detailTextSchema),
      status: Schema.Literals(CLAUDE_DESKTOP_TURN_STATUSES),
    }),
  ),
  desktopSessionId: Schema.NullOr(identifierSchema),
  facts: boundedArray(workFactSchema, maxFacts),
  interpretations: boundedArray(workInterpretationSchema, maxInterpretations),
  key: Schema.Struct({ harness: shortNameSchema, machineId: nameSchema, sourceSessionId: nameSchema }),
  project: Schema.Struct({
    branch: Schema.NullOr(shortTextSchema),
    checkoutPath: Schema.NullOr(pathTextSchema),
    // Labels are a directory name or the report's free text; both are bounded like a path.
    label: pathTextSchema,
    servedLabel: Schema.NullOr(pathTextSchema),
    worktreeName: Schema.NullOr(shortTextSchema),
  }),
  reconsidered: Schema.Boolean,
  session: Schema.NullOr(Schema.Struct({ campaignKey: Schema.NullOr(identifierSchema), rowId: identifierSchema })),
  title: shortTextSchema,
  titleSource: Schema.Literals(CLAUDE_DESKTOP_TITLE_SOURCES),
});

export const workAttentionCoverageSchema = Schema.Struct({
  checkouts: Schema.Struct({ failed: countSchema, lastRunAt: Schema.NullOr(instantSchema), observed: countSchema }),
  codexSessions: Schema.Struct({ campaignsInWindow: countSchema, campaignsRead: countSchema }),
  desktopSessions: Schema.Struct({
    collectedAt: Schema.NullOr(instantSchema),
    filesParsed: countSchema,
    filesSeen: countSchema,
    refusedRows: countSchema,
    sessionsRead: countSchema,
    sessionsStored: countSchema,
    truncated: Schema.Boolean,
    unsupported: countSchema,
  }),
  jira: Schema.Struct({
    disabled: Schema.Boolean,
    failed: countSchema,
    lastRunAt: Schema.NullOr(instantSchema),
    observed: countSchema,
    reason: Schema.NullOr(detailTextSchema),
  }),
  pullRequests: Schema.Struct({
    disabled: Schema.Boolean,
    failed: countSchema,
    lastRunAt: Schema.NullOr(instantSchema),
    observed: countSchema,
  }),
  sessions: Schema.Struct({
    joined: countSchema,
    revision: Schema.NullOr(boundedText(1, MAX_REVISION_LENGTH)),
    unmatched: countSchema,
  }),
  window: Schema.Struct({ excludedRoots: countSchema, sinceDays: positiveIntegerSchema }),
});

export const workAttentionDatasetSchema = Schema.Struct({
  coverage: workAttentionCoverageSchema,
  generatedAt: instantSchema,
  machineId: Schema.NullOr(identifierSchema),
  roots: boundedArray(workRootSchema, maxRoots),
  totalRoots: countSchema,
  truncated: Schema.Boolean,
}).check(
  Schema.makeFilter((dataset) => dataset.totalRoots >= dataset.roots.length, {
    message: 'The served roots never outnumber the total.',
  }),
);

export const workAttentionErrorTags = ['ForbiddenDemo', 'IncompatibleStore', 'Unavailable'] as const;
export type WorkAttentionErrorTag = (typeof workAttentionErrorTags)[number];

const workAttentionScopeSchema = taggedUnion('kind', [
  Schema.Struct({
    kind: Schema.Literal('checkouts'),
    checkoutPaths: Schema.Array(
      boundedText(1, maxPath).check(
        Schema.makeFilter((value: string) => value.startsWith('/'), {
          message: 'An absolute checkout path is required.',
        }),
      ),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(10)),
  }),
  Schema.Struct({
    kind: Schema.Literal('project-label'),
    projectLabel: boundedText(1, maxPath).check(
      Schema.makeFilter((value: string) => !value.includes('/') && value !== '.' && value !== '..', {
        message: 'Use an exact project label.',
      }),
    ),
  }),
]);

export const workAttentionInputSchema = contractSchema(
  Schema.Struct({
    scope: Schema.optional(workAttentionScopeSchema),
    sinceDays: Schema.optional(
      Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(3650)),
    ),
    limit: Schema.optional(
      Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(maxRoots)),
    ),
    machineId: Schema.optional(Schema.NullOr(identifierSchema)),
  }),
);

// The dataset only; a failure travels as one of the procedure's declared errors (ADR 0076).
export const workAttentionOutputSchema = contractSchema(jsonWire(workAttentionDatasetSchema));

export type WorkAttentionInput = typeof workAttentionInputSchema.Type;
export type WorkAttentionOutput = typeof workAttentionOutputSchema.Type;
export type WorkAttentionDatasetWire = typeof workAttentionDatasetSchema.Type;
export type WorkRootWire = typeof workRootSchema.Type;
export type WorkFactWire = typeof workFactSchema.Type;

export const parseWorkAttentionOutput: (value: unknown) => WorkAttentionOutput = ownedParser(
  workAttentionOutputSchema,
  'Work attention',
);

/**
 * The Work Journal (ADR 0120): the harnesses' own session lists, read live by the web server on
 * each request and stored nowhere. The output mirrors `WorkJournal` from
 * `@ai-usage/report-core/work-journal` under the same bounds. A source that could not be read
 * travels inside the answer, beside the sources that were; only a failure of the whole read is
 * the procedure's declared error.
 */
const journalTextSchema = boundedText(1, WORK_JOURNAL_BOUNDS.maxText);
const journalTitleSchema = boundedText(1, WORK_JOURNAL_BOUNDS.maxTitle);
const journalSourceKeySchema = Schema.Literals(WORK_JOURNAL_SOURCE_KEYS);
const journalSourceLabelSchema = boundedText(1, maxShortText);
const journalMessageSchema = boundedText(1, WORK_JOURNAL_BOUNDS.maxMessage);

const journalCliSessionIdSchema = Schema.String.check(Schema.isPattern(WORK_JOURNAL_CLI_SESSION_ID_PATTERN));

const workJournalPullRequestLinkSchema = Schema.Struct({
  number: positiveIntegerSchema,
  url: Schema.NullOr(boundedText(1, WORK_JOURNAL_BOUNDS.maxUrl)),
});

const workJournalEntrySchema = Schema.Struct({
  harness: Schema.Literal('claude'),
  id: boundedText(1, WORK_JOURNAL_BOUNDS.maxId),
  lastWriteAt: instantSchema,
  lastWriteSource: Schema.Literals(WORK_JOURNAL_LAST_WRITE_SOURCES),
  project: Schema.NullOr(boundedText(1, WORK_JOURNAL_BOUNDS.maxProject)),
  pullRequests: Schema.Struct({
    merged: boundedArray(workJournalPullRequestLinkSchema, WORK_JOURNAL_BOUNDS.maxPullRequests),
    open: boundedArray(workJournalPullRequestLinkSchema, WORK_JOURNAL_BOUNDS.maxPullRequests),
    other: countSchema,
  }),
  resume: Schema.NullOr(
    Schema.Struct({
      cliSessionId: journalCliSessionIdSchema,
      command: boundedText(1, WORK_JOURNAL_BOUNDS.maxCommand),
      directory: Schema.NullOr(boundedText(1, WORK_JOURNAL_BOUNDS.maxDirectory)),
    }),
  ),
  status: Schema.NullOr(
    taggedUnion('kind', [
      Schema.Struct({ kind: Schema.Literal('your-move'), text: journalTextSchema }),
      Schema.Struct({ kind: Schema.Literal('detail'), text: journalTextSchema }),
    ]),
  ),
  subAgents: boundedArray(
    Schema.Struct({
      agentType: Schema.NullOr(journalTitleSchema),
      description: journalTitleSchema,
      writtenAt: instantSchema,
    }),
    WORK_JOURNAL_BOUNDS.maxSubAgents,
  ),
  surface: Schema.Literals(['desktop', 'terminal']),
  title: journalTitleSchema,
  writtenNow: Schema.Boolean,
});

const workJournalSourceSchema = taggedUnion('outcome', [
  Schema.Struct({
    key: journalSourceKeySchema,
    label: journalSourceLabelSchema,
    filesRead: countSchema,
    outcome: Schema.Literal('read'),
    sessions: countSchema,
    skipped: boundedArray(
      Schema.Struct({ count: positiveIntegerSchema, reason: Schema.Literals(WORK_JOURNAL_SKIP_REASONS) }),
      WORK_JOURNAL_BOUNDS.maxSkipReasons,
    ),
    windowDays: positiveIntegerSchema,
  }),
  Schema.Struct({
    key: journalSourceKeySchema,
    label: journalSourceLabelSchema,
    message: journalMessageSchema,
    outcome: Schema.Literal('failed'),
  }),
  Schema.Struct({
    key: journalSourceKeySchema,
    label: journalSourceLabelSchema,
    message: journalMessageSchema,
    outcome: Schema.Literal('not-read'),
  }),
]);

export const workJournalOutputSchema = contractSchema(
  jsonWire(
    Schema.Struct({
      entries: boundedArray(workJournalEntrySchema, WORK_JOURNAL_BOUNDS.maxEntries),
      generatedAt: instantSchema,
      nowWindowSeconds: positiveIntegerSchema,
      omittedEntries: countSchema,
      sources: boundedArray(workJournalSourceSchema, WORK_JOURNAL_SOURCE_KEYS.length),
      windowDays: positiveIntegerSchema,
      workers: boundedArray(workJournalEntrySchema, WORK_JOURNAL_BOUNDS.maxEntries),
    }).check(
      Schema.makeFilter(
        (journal) => journal.entries.length + journal.workers.length <= WORK_JOURNAL_BOUNDS.maxEntries,
        {
          message: 'The Journal never lists more entries than its bound.',
        },
      ),
    ),
  ),
);

export type WorkJournalOutput = typeof workJournalOutputSchema.Type;
export type WorkJournalEntryWire = typeof workJournalEntrySchema.Type;
export type WorkJournalSourceWire = typeof workJournalSourceSchema.Type;

export const parseWorkJournalOutput: (value: unknown) => WorkJournalOutput = ownedParser(
  workJournalOutputSchema,
  'Work Journal',
);

/**
 * `work.journalSession` (ADR 0120): what the usage store holds about one session of the Journal,
 * read when its entry is opened. The output mirrors `WorkJournalSessionCard` from
 * `@ai-usage/report-core/work-journal-session` under the same bounds.
 */
export const workJournalSessionInputSchema = contractSchema(Schema.Struct({ cliSessionId: journalCliSessionIdSchema }));
export type WorkJournalSessionInput = typeof workJournalSessionInputSchema.Type;

const sessionTitleSchema = Schema.NullOr(boundedText(0, WORK_JOURNAL_SESSION_BOUNDS.maxTitle));
const sessionInstantSchema = Schema.NullOr(instantSchema);

const workJournalSessionVolumeSchema = Schema.Struct({
  apiValue: ApiPriceMeasurementSchema,
  calls: countSchema,
  tokens: Schema.Struct({
    cacheRead: countSchema,
    cacheWrite: countSchema,
    input: countSchema,
    output: countSchema,
  }),
});

const workJournalSessionPullRequestSchema = Schema.Struct({
  checks: Schema.NullOr(Schema.Literals(WORK_JOURNAL_SESSION_CHECKS)),
  draft: Schema.NullOr(Schema.Boolean),
  number: positiveIntegerSchema,
  observedAt: sessionInstantSchema,
  repository: boundedText(1, WORK_JOURNAL_SESSION_BOUNDS.maxName),
  reviewDecision: Schema.NullOr(Schema.Literals(WORK_JOURNAL_SESSION_REVIEW_DECISIONS)),
  state: Schema.NullOr(Schema.Literals(WORK_JOURNAL_SESSION_PULL_REQUEST_STATES)),
  tie: Schema.Literals(WORK_JOURNAL_SESSION_PULL_REQUEST_TIES),
  title: sessionTitleSchema,
  unresolvedReviewThreads: Schema.NullOr(countSchema),
  url: Schema.NullOr(boundedText(1, WORK_JOURNAL_SESSION_BOUNDS.maxUrl)),
});

const workJournalSessionLaunchSchema = Schema.Struct({
  cliSessionId: Schema.NullOr(boundedText(1, WORK_JOURNAL_SESSION_BOUNDS.maxName)),
  createdAt: sessionInstantSchema,
  lastActivityAt: sessionInstantSchema,
  title: sessionTitleSchema,
});

const workJournalSessionBranchSchema = Schema.Struct({
  directory: Schema.NullOr(boundedText(1, WORK_JOURNAL_SESSION_BOUNDS.maxDirectory)),
  firstSeenAt: sessionInstantSchema,
  lastSeenAt: sessionInstantSchema,
  name: boundedText(1, WORK_JOURNAL_SESSION_BOUNDS.maxName),
  peerCount: countSchema,
  peers: boundedArray(
    Schema.Struct({
      harness: boundedText(1, WORK_JOURNAL_SESSION_BOUNDS.maxName),
      rowId: Schema.NullOr(boundedText(1, WORK_JOURNAL_SESSION_BOUNDS.maxName)),
      startedAt: sessionInstantSchema,
      title: sessionTitleSchema,
    }),
    WORK_JOURNAL_SESSION_BOUNDS.maxPeersPerBranch,
  ),
  pullRequests: boundedArray(workJournalSessionPullRequestSchema, WORK_JOURNAL_SESSION_BOUNDS.maxPullRequests),
  shared: Schema.Boolean,
});

export const workJournalSessionOutputSchema = contractSchema(
  Schema.Struct({
    branches: boundedArray(workJournalSessionBranchSchema, WORK_JOURNAL_SESSION_BOUNDS.maxBranches),
    branchesPartial: Schema.Boolean,
    desktopRefused: countSchema,
    cliSessionId: journalCliSessionIdSchema,
    launched: boundedArray(workJournalSessionLaunchSchema, WORK_JOURNAL_SESSION_BOUNDS.maxLaunched),
    launchedCount: countSchema,
    launchedFrom: Schema.NullOr(workJournalSessionLaunchSchema),
    omittedBranches: countSchema,
    pullRequests: boundedArray(workJournalSessionPullRequestSchema, WORK_JOURNAL_SESSION_BOUNDS.maxPullRequests),
    repository: Schema.NullOr(boundedText(1, WORK_JOURNAL_SESSION_BOUNDS.maxName)),
    report: Schema.NullOr(
      Schema.Struct({
        endedAt: sessionInstantSchema,
        own: workJournalSessionVolumeSchema,
        rowId: boundedText(1, WORK_JOURNAL_SESSION_BOUNDS.maxName),
        startedAt: sessionInstantSchema,
        subAgents: Schema.Struct({
          count: countSchema,
          measured: countSchema,
          volume: workJournalSessionVolumeSchema,
        }),
        turns: Schema.NullOr(countSchema),
      }),
    ),
    reportGeneratedAt: sessionInstantSchema,
  }),
);

export type WorkJournalSessionOutput = typeof workJournalSessionOutputSchema.Type;
export type WorkJournalSessionBranchWire = typeof workJournalSessionBranchSchema.Type;
export type WorkJournalSessionPullRequestWire = typeof workJournalSessionPullRequestSchema.Type;
export type WorkJournalSessionVolumeWire = typeof workJournalSessionVolumeSchema.Type;

export const parseWorkJournalSessionOutput: (value: unknown) => WorkJournalSessionOutput = ownedParser(
  workJournalSessionOutputSchema,
  'Work Journal session',
);

export const workContract = {
  attention: rpcProcedure({
    errors: {
      ForbiddenDemo: publicErrorMap.ForbiddenDemo,
      IncompatibleStore: publicErrorMap.IncompatibleStore,
      Unavailable: publicErrorMap.Unavailable,
    },
    method: 'POST',
    path: '/work/attention',
    requestSize: 'bounded-rpc-json',
    responseSize: 'bounded-json',
    transport: 'query',
  })
    .input(workAttentionInputSchema)
    .output(workAttentionOutputSchema),
  // The isolated demo answers an empty Journal whose sources say why they were not read.
  journal: rpcProcedure({
    demo: 'synthetic-only',
    errors: { Unavailable: publicErrorMap.Unavailable },
    method: 'GET',
    path: '/work/journal',
    requestSize: 'none',
    responseSize: 'bounded-json',
    transport: 'query',
  })
    .input(EmptyInput)
    .output(workJournalOutputSchema),
  // The card of one Journal session, read from the usage store; the demo has no store to read.
  journalSession: rpcProcedure({
    errors: {
      ForbiddenDemo: publicErrorMap.ForbiddenDemo,
      IncompatibleStore: publicErrorMap.IncompatibleStore,
      Unavailable: publicErrorMap.Unavailable,
    },
    method: 'POST',
    path: '/work/journal/session',
    requestSize: 'bounded-rpc-json',
    responseSize: 'bounded-json',
    transport: 'query',
  })
    .input(workJournalSessionInputSchema)
    .output(workJournalSessionOutputSchema),
} as const;

export type WorkContractClient = ContractRouterClient<typeof workContract>;
