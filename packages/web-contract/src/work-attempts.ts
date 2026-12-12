import { contractSchema } from '@ai-usage/report-core/schema-boundary';
import {
  REVIEW_ATTEMPT_ACCEPTANCES,
  REVIEW_ATTEMPT_BOUNDS,
  REVIEW_ATTEMPT_RESULT_KINDS,
  REVIEW_ATTEMPT_STATES,
  REVIEW_CHECKOUT_ORIGINS,
  REVIEW_LAUNCH_REFUSAL_REASONS,
  REVIEW_READ_ONLY_TOOLS,
  REVIEW_RESERVATION_RELEASE_EVIDENCE,
  REVIEW_SCOPE_FILE_COVERAGES,
  REVIEW_SCOPE_FILE_STATUSES,
  REVIEW_SETTING_SOURCES,
} from '@ai-usage/report-core/work-attempts';
import type { ContractRouterClient } from '@orpc/contract';
import * as Schema from 'effect/Schema';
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

/**
 * Review attempts (ADR 0053): the executions the engine launched for the operator, read back and
 * started from the Work view. Each procedure answers its data; a start refusal ("add
 * routing.reviewTargets for …") is the engine's decision, an answer the page renders beside the
 * button. A demo or availability failure is one of the procedure's declared errors (plan 137 D2).
 * Nothing in this contract carries a transcript, a declaration snapshot, a pid or an idempotency
 * key; the result excerpt is bounded and the native session id is the only link to the harness's
 * own session.
 */
const isStrictIsoTimestamp = (value: unknown): value is string => {
  if (typeof value !== 'string') {
    return false;
  }
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
};

const timestampSchema = Schema.declare(isStrictIsoTimestamp, { message: 'Expected a canonical ISO timestamp.' });
const idSchema = boundedText(1, REVIEW_ATTEMPT_BOUNDS.maxId);
const harnessSchema = boundedText(1, REVIEW_ATTEMPT_BOUNDS.maxText);
const shortTextSchema = boundedText(1, REVIEW_ATTEMPT_BOUNDS.maxText);
const pathSchema = boundedText(1, REVIEW_ATTEMPT_BOUNDS.maxPath);
const countSchema = NonNegativeSafeInteger;
/** A safe integer of either sign: `isInt` accepts only `Number.isSafeInteger` values. */
const safeIntegerSchema = Schema.Number.check(Schema.isInt());

export const workAttemptTargetSchema = Schema.Struct({
  checkoutOrigin: Schema.NullOr(Schema.Literals(REVIEW_CHECKOUT_ORIGINS)),
  checkoutPath: Schema.NullOr(pathSchema),
  desktopSessionId: Schema.NullOr(idSchema),
  harness: harnessSchema,
  projectLabel: Schema.NullOr(shortTextSchema),
  sessionTitle: Schema.NullOr(shortTextSchema),
  sourceSessionId: idSchema,
});

const objectIdSchema = Schema.String.check(
  Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u, { message: 'Expected a git object id.' }),
);
const scopePathSchema = boundedText(1, REVIEW_ATTEMPT_BOUNDS.maxScopePath);

/**
 * The commit (or range, since the delegation scopes widened report-core) a review was given and
 * how much of its patch it received (ADR 0055). Widened reads only: a review attempt still cuts a
 * single commit; the range values let a stored row from the shared scope type re-validate.
 */
export const workAttemptScopeSchema = Schema.Struct({
  base: Schema.Literals(['empty-tree', 'first-parent', 'range-base']),
  baseSha: objectIdSchema,
  fileCount: countSchema,
  files: boundedArray(
    Schema.Struct({
      additions: countSchema,
      coverage: Schema.Literals(REVIEW_SCOPE_FILE_COVERAGES),
      deletions: countSchema,
      path: scopePathSchema,
      previousPath: Schema.NullOr(scopePathSchema),
      status: Schema.Literals(REVIEW_SCOPE_FILE_STATUSES),
    }),
    REVIEW_ATTEMPT_BOUNDS.maxScopeFiles,
  ),
  headSha: objectIdSchema,
  includedBytes: countSchema,
  includedLines: countSchema,
  kind: Schema.Literals(['commit', 'range']),
  parentCount: countSchema,
  patchBytes: countSchema,
  patchLines: countSchema,
  patchSha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u, { message: 'Expected a SHA-256 digest.' })),
  repositoryPrefix: boundedText(0, REVIEW_ATTEMPT_BOUNDS.maxPath),
  subject: Schema.NullOr(shortTextSchema),
  truncated: Schema.Boolean,
  workingTreeDirty: Schema.Boolean,
});

/** What the launched harness was configured with: the guarantee "read-only" rests on (ADR 0055). */
const claudeWorkAttemptGuaranteeSchema = Schema.Struct({
  cliVersion: shortTextSchema,
  effort: Schema.NullOr(shortTextSchema),
  managedSettings: Schema.Literals(['absent', 'present']),
  /** The model the launch passed (the launched candidate's); `null` when the CLI default applied. */
  model: Schema.NullOr(shortTextSchema),
  safeMode: Schema.Boolean,
  settingSources: boundedArray(Schema.Literals(REVIEW_SETTING_SOURCES), REVIEW_SETTING_SOURCES.length),
  tools: boundedArray(Schema.Literals(REVIEW_READ_ONLY_TOOLS), REVIEW_READ_ONLY_TOOLS.length).check(
    Schema.isMinLength(1),
  ),
});

const codexWorkAttemptGuaranteeSchema = Schema.Struct({
  kind: Schema.Literal('codex-app-server'),
  cliVersion: shortTextSchema,
  model: shortTextSchema,
  effort: Schema.NullOr(shortTextSchema),
  sandbox: Schema.Literal('read-only'),
  approvalPolicy: Schema.Literal('never'),
  networkAccess: Schema.Literal(false),
  accountFingerprint: Schema.String.check(
    Schema.isPattern(/^[0-9a-f]{16}$/u, { message: 'Expected an account fingerprint.' }),
  ),
  externalTools: Schema.Literal('disabled'),
  managedPolicy: Schema.Literal('inherited'),
});

export const workAttemptGuaranteeSchema = Schema.Union([
  claudeWorkAttemptGuaranteeSchema,
  codexWorkAttemptGuaranteeSchema,
]);

export const workAttemptSchema = Schema.Struct({
  /** Human acceptance, distinct from the result; always `pending` in this version (no mutation exists). */
  acceptance: Schema.Literals(REVIEW_ATTEMPT_ACCEPTANCES),
  attemptId: idSchema,
  candidateId: idSchema,
  /** The declared account, model and effort the launch rested on; `null` for a refusal. */
  declared: Schema.NullOr(
    Schema.Struct({
      accountScope: shortTextSchema,
      effort: Schema.NullOr(shortTextSchema),
      model: Schema.NullOr(shortTextSchema),
    }),
  ),
  durationMs: Schema.NullOr(countSchema),
  endedAt: Schema.NullOr(timestampSchema),
  executorHarness: Schema.Literals(['claude-code', 'codex']),
  exitCode: Schema.NullOr(safeIntegerSchema),
  failureReason: Schema.NullOr(boundedText(1, REVIEW_ATTEMPT_BOUNDS.maxFailureReason)),
  /** The harness configuration the launch rested on; `null` before a launch and for a refusal. */
  guarantee: Schema.NullOr(workAttemptGuaranteeSchema),
  machineId: shortTextSchema,
  nativeSessionId: Schema.NullOr(idSchema),
  nativeTurnId: Schema.optionalKey(Schema.NullOr(idSchema)),
  /** The served Session row for the native session once the report collected it; the link target of "Open session detail". */
  nativeSessionRowId: Schema.NullOr(idSchema),
  numTurns: Schema.NullOr(countSchema),
  requestedAt: timestampSchema,
  /**
   * Whether the attempt still blocks a new launch on its identity: a live attempt, or a lost one
   * the engine has not released with evidence. A release names its evidence; age never releases.
   */
  reservation: Schema.Struct({
    held: Schema.Boolean,
    releaseEvidence: Schema.NullOr(Schema.Literals(REVIEW_RESERVATION_RELEASE_EVIDENCE)),
    releasedAt: Schema.NullOr(timestampSchema),
  }),
  resultExcerpt: Schema.NullOr(boundedText(1, REVIEW_ATTEMPT_BOUNDS.maxExcerpt)),
  resultKind: Schema.NullOr(Schema.Literals(REVIEW_ATTEMPT_RESULT_KINDS)),
  /** The commit the review was given; `null` when no scope was prepared (refusal, failure before the launch). */
  scope: Schema.NullOr(workAttemptScopeSchema),
  startedAt: Schema.NullOr(timestampSchema),
  stopRequestedAt: Schema.optionalKey(Schema.NullOr(timestampSchema)),
  stopConfirmedAt: Schema.optionalKey(Schema.NullOr(timestampSchema)),
  state: Schema.Literals(REVIEW_ATTEMPT_STATES),
  target: workAttemptTargetSchema,
  updatedAt: timestampSchema,
  /** Verification commands the review actually ran: empty for a read-only review, never invented. */
  validations: boundedArray(
    boundedText(1, REVIEW_ATTEMPT_BOUNDS.maxValidationText),
    REVIEW_ATTEMPT_BOUNDS.maxValidations,
  ),
});

const targetSelectorSchema = Schema.Struct({ harness: harnessSchema, sourceSessionId: idSchema });

export const workAttemptsListInputSchema = contractSchema(
  Schema.Struct({
    limit: Schema.optional(
      Schema.Number.check(
        Schema.isInt(),
        Schema.isGreaterThanOrEqualTo(1),
        Schema.isLessThanOrEqualTo(REVIEW_ATTEMPT_BOUNDS.maxListLimit),
      ),
    ),
    target: Schema.optional(targetSelectorSchema),
  }),
);

/** What the server could resolve about the requested target, so the page can say why no launch is possible. */
export const workAttemptsResolvedTargetSchema = Schema.Struct({
  /** Whether the resolved checkout is inside a declared `routing.reviewTargets[]` entry; the engine re-decides. */
  admitted: Schema.Boolean,
  checkoutOrigin: Schema.NullOr(Schema.Literals(REVIEW_CHECKOUT_ORIGINS)),
  checkoutPath: Schema.NullOr(pathSchema),
  harness: harnessSchema,
  sourceSessionId: idSchema,
});

/**
 * A stored attempt the reader refused on re-validation whose reservation the operator can still
 * release from the Work view: its id, state, the instant contact was lost, and whether it still
 * holds its reservation. Nothing else of the row is served.
 */
const workAttemptUnreadableSchema = Schema.Struct({
  attemptId: idSchema,
  endedAt: Schema.NullOr(timestampSchema),
  reservationHeld: Schema.Boolean,
  state: Schema.Literals(REVIEW_ATTEMPT_STATES),
});

export const workAttemptsListDataSchema = Schema.Struct({
  attempts: boundedArray(workAttemptSchema, REVIEW_ATTEMPT_BOUNDS.maxListLimit),
  generatedAt: timestampSchema,
  /** Stored rows the reader refused on re-validation; never silently omitted. */
  skipped: countSchema,
  target: Schema.NullOr(workAttemptsResolvedTargetSchema),
  truncated: Schema.Boolean,
  /** The skipped rows the operator can still release, counted in `skipped` too. */
  unreadable: boundedArray(workAttemptUnreadableSchema, REVIEW_ATTEMPT_BOUNDS.maxListLimit),
});

/** The declared error codes a failed list read travels as (plan 137 D2): never an answer. */
export const workAttemptsListErrorTags = ['ForbiddenDemo', 'IncompatibleStore', 'Unavailable'] as const;

export const workAttemptsListOutputSchema = contractSchema(jsonWire(workAttemptsListDataSchema));

export const workAttemptsStartInputSchema = contractSchema(
  Schema.Struct({
    action: Schema.Literal('read-only-review'),
    candidateId: idSchema,
    target: Schema.Struct({
      desktopSessionId: Schema.optional(Schema.NullOr(idSchema)),
      harness: harnessSchema,
      sourceSessionId: idSchema,
    }),
  }),
);

export const workAttemptsStartOutputSchema = contractSchema(
  jsonWire(
    taggedUnion('ok', [
      Schema.Struct({
        data: Schema.Struct({
          attemptId: idSchema,
          reused: Schema.Boolean,
          state: Schema.Literals(REVIEW_ATTEMPT_STATES),
        }),
        ok: Schema.Literal(true),
      }),
      Schema.Struct({
        error: Schema.Struct({
          message: PublicMessage,
          /** The engine's typed refusal: a decision, so it stays an answer (ADR 0055). */
          reason: Schema.Literals(REVIEW_LAUNCH_REFUSAL_REASONS),
          tag: Schema.Literal('Refused'),
        }),
        ok: Schema.Literal(false),
      }),
    ]),
  ),
);

/** The operator's release of a held reservation (ADR 0055): the attempt, nothing else. */
export const workAttemptsReleaseInputSchema = contractSchema(Schema.Struct({ attemptId: idSchema }));

export const workAttemptsStopInputSchema = contractSchema(Schema.Struct({ attemptId: idSchema }));
export const workAttemptsStopOutputSchema = contractSchema(
  jsonWire(
    Schema.Struct({
      attemptId: idSchema,
      result: Schema.Literals(['requested', 'not-owned', 'already-ended']),
    }),
  ),
);

/**
 * `released` with the evidence the engine recorded, `process-found` when a process still carries
 * the attempt's launch marker (nothing is released, stopped or adopted), or `not-held`.
 */
export const workAttemptsReleaseOutputSchema = contractSchema(
  jsonWire(
    Schema.Struct({
      attemptId: idSchema,
      evidence: Schema.NullOr(Schema.Literals(['operator-declared-ended', 'process-absent'])),
      pids: boundedArray(Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1)), 16),
      releasedAt: Schema.NullOr(timestampSchema),
      result: Schema.Literals(['not-held', 'process-found', 'released']),
    }),
  ),
);

export type WorkAttemptWire = typeof workAttemptSchema.Type;
export type WorkAttemptScopeWire = typeof workAttemptScopeSchema.Type;
export type WorkAttemptGuaranteeWire = typeof workAttemptGuaranteeSchema.Type;
export type WorkAttemptsListInput = typeof workAttemptsListInputSchema.Type;
export type WorkAttemptsListData = typeof workAttemptsListDataSchema.Type;
export type WorkAttemptsListOutput = typeof workAttemptsListOutputSchema.Type;
export type WorkAttemptsListErrorTag = (typeof workAttemptsListErrorTags)[number];
export type WorkAttemptsResolvedTarget = typeof workAttemptsResolvedTargetSchema.Type;
export type WorkAttemptsStartInput = typeof workAttemptsStartInputSchema.Type;
export type WorkAttemptsStartOutput = typeof workAttemptsStartOutputSchema.Type;
export type WorkAttemptsReleaseInput = typeof workAttemptsReleaseInputSchema.Type;
export type WorkAttemptsReleaseOutput = typeof workAttemptsReleaseOutputSchema.Type;
export type WorkAttemptsStopInput = typeof workAttemptsStopInputSchema.Type;
export type WorkAttemptsStopOutput = typeof workAttemptsStopOutputSchema.Type;

export const parseWorkAttemptsListOutput: (value: unknown) => WorkAttemptsListOutput = ownedParser(
  workAttemptsListOutputSchema,
  'Work attempts list output',
);
export const parseWorkAttemptsStartOutput: (value: unknown) => WorkAttemptsStartOutput = ownedParser(
  workAttemptsStartOutputSchema,
  'Work attempts start output',
);
export const parseWorkAttemptsReleaseOutput: (value: unknown) => WorkAttemptsReleaseOutput = ownedParser(
  workAttemptsReleaseOutputSchema,
  'Work attempts release output',
);
export const parseWorkAttemptsStopOutput: (value: unknown) => WorkAttemptsStopOutput = ownedParser(
  workAttemptsStopOutputSchema,
  'Work attempts stop output',
);

export const workAttemptsContract = {
  list: rpcProcedure({
    errors: {
      ForbiddenDemo: publicErrorMap.ForbiddenDemo,
      IncompatibleStore: publicErrorMap.IncompatibleStore,
      Unavailable: publicErrorMap.Unavailable,
    },
    method: 'POST',
    path: '/work/attempts',
    requestSize: 'bounded-rpc-json',
    responseSize: 'bounded-json',
    transport: 'query',
  })
    .input(workAttemptsListInputSchema)
    .output(workAttemptsListOutputSchema),
  start: rpcProcedure({
    errors: {
      EngineUnavailable: publicErrorMap.EngineUnavailable,
      Forbidden: publicErrorMap.Forbidden,
      ForbiddenDemo: publicErrorMap.ForbiddenDemo,
      InvalidInput: publicErrorMap.InvalidInput,
    },
    method: 'POST',
    path: '/work/attempts/start',
    requestSize: 'bounded-rpc-json',
    responseSize: 'bounded-json',
    transport: 'mutation',
  })
    .input(workAttemptsStartInputSchema)
    .output(workAttemptsStartOutputSchema),
  release: rpcProcedure({
    errors: {
      EngineUnavailable: publicErrorMap.EngineUnavailable,
      Forbidden: publicErrorMap.Forbidden,
      ForbiddenDemo: publicErrorMap.ForbiddenDemo,
      InvalidInput: publicErrorMap.InvalidInput,
    },
    method: 'POST',
    path: '/work/attempts/release',
    requestSize: 'bounded-rpc-json',
    responseSize: 'bounded-json',
    transport: 'mutation',
  })
    .input(workAttemptsReleaseInputSchema)
    .output(workAttemptsReleaseOutputSchema),
  stop: rpcProcedure({
    errors: {
      EngineUnavailable: publicErrorMap.EngineUnavailable,
      Forbidden: publicErrorMap.Forbidden,
      ForbiddenDemo: publicErrorMap.ForbiddenDemo,
      InvalidInput: publicErrorMap.InvalidInput,
    },
    method: 'POST',
    path: '/work/attempts/stop',
    requestSize: 'bounded-rpc-json',
    responseSize: 'bounded-json',
    transport: 'mutation',
  })
    .input(workAttemptsStopInputSchema)
    .output(workAttemptsStopOutputSchema),
} as const;

export type WorkAttemptsContractClient = ContractRouterClient<typeof workAttemptsContract>;
