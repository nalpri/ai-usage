import { contractSchema } from '@ai-usage/report-core/schema-boundary';
import { REVIEW_ATTEMPT_BOUNDS } from '@ai-usage/report-core/work-attempts';
import { EXECUTOR_BOUNDS } from '@ai-usage/report-core/work-executors';
import {
  CANDIDATE_IDENTITY_STATES,
  isExecutorAccountFingerprint,
  ROUTING_QUALIFICATION_BOUNDS,
} from '@ai-usage/report-core/work-routing-vocabulary';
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
  PublicMessage,
} from './schema-conventions';

/**
 * The review-routing context the Work view qualifies candidates from: the operator's declarations
 * (read from the home config, with the entries that failed and why), and the engine's latest
 * executor observations. Quota is not restated here; it keeps its own feed (ADR 0045).
 *
 * Nothing in this contract authorizes or starts anything, and no field may carry a credential:
 * evidence strings are bounded classifications, issues name a config path and a reason, never a
 * value.
 */
const isStrictIsoTimestamp = (value: unknown): value is string => {
  if (typeof value !== 'string') {
    return false;
  }
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
};

const timestampSchema = Schema.declare(isStrictIsoTimestamp, { message: 'Expected a canonical ISO timestamp.' });
const scopeSchema = boundedText(1, EXECUTOR_BOUNDS.maxScope);
const textSchema = boundedText(1, EXECUTOR_BOUNDS.maxText);
const pathSchema = boundedText(1, EXECUTOR_BOUNDS.maxPath);
const issueTextSchema = boundedText(1, 512);

const executorHarnessSchema = Schema.Literals(['claude-code', 'codex']);
/** ADR 0057: the truncated hash the collector derives; never the account identifiers themselves. */
const accountFingerprintSchema = Schema.declare(
  (value: unknown): value is string => isExecutorAccountFingerprint(value),
  { message: 'Expected a lowercase hexadecimal account fingerprint.' },
);

export const executorDeclaredTargetSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literals(['any-local-session']) }),
  Schema.Struct({ kind: Schema.Literals(['project']), projectLabel: textSchema }),
]);

export const executorDeclarationSchema = Schema.Struct({
  accountFingerprint: Schema.optional(accountFingerprintSchema),
  accountScope: scopeSchema,
  alternateModels: Schema.optional(
    Schema.Array(textSchema).check(Schema.isMinLength(1), Schema.isMaxLength(EXECUTOR_BOUNDS.maxAlternateModels)),
  ),
  authorization: Schema.Literals(['allowed', 'forbidden']),
  capabilities: boundedArray(Schema.Literals(['read-only-review']), 1),
  declaredAt: timestampSchema,
  effort: Schema.NullOr(textSchema),
  harness: executorHarnessSchema,
  machineId: scopeSchema,
  model: Schema.NullOr(textSchema),
  quality: Schema.Literals(['review-capable']),
  subscription: Schema.Literals(['verified', 'api']),
  targets: Schema.Array(executorDeclaredTargetSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(EXECUTOR_BOUNDS.maxTargets),
  ),
});

export const executorObservationSchema = Schema.Struct({
  accountFingerprint: Schema.optional(accountFingerprintSchema),
  authEvidence: textSchema,
  authMethod: Schema.NullOr(boundedText(1, EXECUTOR_BOUNDS.maxAuthMethod)),
  authState: Schema.Literals(['logged-in', 'logged-out', 'unknown']),
  binaryPath: Schema.NullOr(pathSchema),
  harness: executorHarnessSchema,
  machineId: scopeSchema,
  observedAt: timestampSchema,
  outcome: Schema.Literals(['observed', 'unavailable', 'timeout', 'invalid']),
  version: Schema.NullOr(textSchema),
});

export const workRoutingContextSchema = contractSchema(
  jsonWire(
    Schema.Struct({
      /** Config path of the declarations file, so the operator knows what to edit; never its content. */
      configPath: Schema.NullOr(pathSchema),
      /** `routing.executors[<i>].<field>: <reason>` for each rejected entry; values are never echoed. */
      declarationErrors: boundedArray(issueTextSchema, EXECUTOR_BOUNDS.maxDeclarations + 1),
      declarations: boundedArray(executorDeclarationSchema, EXECUTOR_BOUNDS.maxDeclarations),
      executorObservations: boundedArray(executorObservationSchema, EXECUTOR_BOUNDS.maxObservations),
      generatedAt: timestampSchema,
      /** This machine's identity, the default `machineId` of a declaration; `null` before the engine created one. */
      machineId: Schema.NullOr(scopeSchema),
      /** Latest observations the reader refused on re-validation, and whether its bound was reached. */
      observationRead: Schema.optional(Schema.Struct({ skipped: NonNegativeSafeInteger, truncated: Schema.Boolean })),
      /** `routing.reviewTargets[<i>].<field>: <reason>` for each rejected checkout entry (ADR 0053). */
      reviewTargetErrors: Schema.optional(boundedArray(issueTextSchema, REVIEW_ATTEMPT_BOUNDS.maxReviewTargets + 1)),
      /** Checkouts a launched review may run in; a session outside all of them cannot be reviewed. */
      reviewTargets: Schema.optional(
        boundedArray(
          Schema.Struct({ checkoutPath: pathSchema, label: Schema.NullOr(textSchema) }),
          REVIEW_ATTEMPT_BOUNDS.maxReviewTargets,
        ),
      ),
    }),
  ),
);

export type ExecutorDeclarationWire = typeof executorDeclarationSchema.Type;
export type ExecutorObservationWire = typeof executorObservationSchema.Type;
export type WorkRoutingContext = typeof workRoutingContextSchema.Type;

export const parseWorkRoutingContext: (value: unknown) => WorkRoutingContext = ownedParser(
  workRoutingContextSchema,
  'Work routing context',
);

/**
 * `workRouting.qualify` (ADR 0057): asks the engine to observe the executors now and decide who may
 * review this target. The answer is the engine's decision with its reasons and limits; it starts
 * nothing, grants nothing and carries no quota window, only the verdicts drawn from them.
 */
const qualificationTextSchema = boundedText(1, ROUTING_QUALIFICATION_BOUNDS.maxText);
const qualificationListSchema = boundedArray(qualificationTextSchema, ROUTING_QUALIFICATION_BOUNDS.maxEntries);
const qualificationIdSchema = boundedText(1, ROUTING_QUALIFICATION_BOUNDS.maxId);
const targetIdentitySchema = boundedText(1, EXECUTOR_BOUNDS.maxScope);

export const workRoutingQualifyInputSchema = contractSchema(
  Schema.Struct({
    target: Schema.Struct({
      desktopSessionId: Schema.optional(Schema.NullOr(targetIdentitySchema)),
      harness: targetIdentitySchema,
      sourceSessionId: targetIdentitySchema,
    }),
  }),
);

export const workRoutingQualificationSchema = Schema.Struct({
  candidates: boundedArray(
    Schema.Struct({
      accountScope: Schema.NullOr(qualificationIdSchema),
      actions: qualificationListSchema,
      candidateId: qualificationIdSchema,
      eligible: Schema.Boolean,
      exclusionReasons: qualificationListSchema,
      harness: executorHarnessSchema,
      identity: Schema.NullOr(
        Schema.Struct({
          declared: Schema.NullOr(accountFingerprintSchema),
          observed: Schema.NullOr(accountFingerprintSchema),
          observedAt: Schema.NullOr(timestampSchema),
          state: Schema.Literals(CANDIDATE_IDENTITY_STATES),
        }),
      ),
      missingData: qualificationListSchema,
      model: Schema.NullOr(qualificationTextSchema),
    }),
    ROUTING_QUALIFICATION_BOUNDS.maxCandidates,
  ),
  chosenCandidateId: Schema.NullOr(qualificationIdSchema),
  executors: Schema.Struct({
    outcome: Schema.Literals([
      'disabled',
      'failed',
      'not-detected',
      'not-run',
      'skipped',
      'success',
      'timed-out',
      'warning',
    ]),
    refreshed: Schema.Boolean,
  }),
  omittedCandidates: NonNegativeSafeInteger,
  qualifiedAt: timestampSchema,
  reasons: qualificationListSchema,
  recommendation: Schema.Struct({
    candidateId: Schema.NullOr(qualificationIdSchema),
    kind: Schema.Literals(['real', 'conditional', 'none']),
    missing: Schema.NullOr(qualificationTextSchema),
  }),
});

export const workRoutingQualifyErrorTags = ['ForbiddenDemo', 'Unavailable'] as const;

export const workRoutingQualifyOutputSchema = contractSchema(
  jsonWire(
    Schema.Union([
      Schema.Struct({ data: workRoutingQualificationSchema, ok: Schema.Literal(true) }),
      Schema.Struct({
        error: Schema.Struct({ message: PublicMessage, tag: Schema.Literals(workRoutingQualifyErrorTags) }),
        ok: Schema.Literal(false),
      }),
    ]),
  ),
);

export type WorkRoutingQualifyInput = typeof workRoutingQualifyInputSchema.Type;
export type WorkRoutingQualification = typeof workRoutingQualificationSchema.Type;
export type WorkRoutingQualifyOutput = typeof workRoutingQualifyOutputSchema.Type;

export const parseWorkRoutingQualifyOutput: (value: unknown) => WorkRoutingQualifyOutput = ownedParser(
  workRoutingQualifyOutputSchema,
  'Work routing qualification',
);

const workRoutingErrors = {
  ForbiddenDemo: publicErrorMap.ForbiddenDemo,
  Unavailable: publicErrorMap.Unavailable,
} as const;

export const workRoutingContract = {
  context: rpcProcedure({
    errors: workRoutingErrors,
    method: 'GET',
    path: '/work/routing-context',
    requestSize: 'none',
    responseSize: 'bounded-json',
    transport: 'query',
  })
    .input(EmptyInput)
    .output(workRoutingContextSchema),
  qualify: rpcProcedure({
    errors: {
      EngineUnavailable: publicErrorMap.EngineUnavailable,
      Forbidden: publicErrorMap.Forbidden,
      ForbiddenDemo: publicErrorMap.ForbiddenDemo,
      InvalidInput: publicErrorMap.InvalidInput,
    },
    method: 'POST',
    path: '/work/routing-qualification',
    requestSize: 'bounded-rpc-json',
    responseSize: 'bounded-json',
    transport: 'mutation',
  })
    .input(workRoutingQualifyInputSchema)
    .output(workRoutingQualifyOutputSchema),
} as const;

export type WorkRoutingContractClient = ContractRouterClient<typeof workRoutingContract>;
