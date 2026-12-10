import { DELEGATION_JOB_BOUNDS } from '@ai-usage/report-core/delegation-job';
import { DELEGATION_CONFIG_BOUNDS, DELEGATION_RULE_ID_PATTERN } from '@ai-usage/report-core/delegation-policy';
import { DELEGATION_QUALIFICATION_BOUNDS } from '@ai-usage/report-core/delegation-qualification';
import { DELEGATION_RESULT_BOUNDS } from '@ai-usage/report-core/delegation-result';
import {
  DELEGATION_ABSTENTION_REASONS,
  DELEGATION_ACCEPTANCE_VERDICTS,
  DELEGATION_BOUNDS,
  DELEGATION_CANCEL_RESULTS,
  DELEGATION_CATALOGED_HARNESSES,
  DELEGATION_CONTEXTS,
  DELEGATION_EVALUATION_AUTHORS,
  DELEGATION_EVALUATION_KINDS,
  DELEGATION_EXECUTOR_HARNESSES,
  DELEGATION_FINDING_SEVERITIES,
  DELEGATION_IDENTITY_EVIDENCE,
  DELEGATION_JOB_STATES,
  DELEGATION_PROVIDERS,
  DELEGATION_QUALIFICATION_OUTCOMES,
  DELEGATION_QUALIFICATION_PURPOSES,
  DELEGATION_REFUSAL_REASONS,
  DELEGATION_RELEASE_EVIDENCE,
  DELEGATION_RESULT_KINDS,
  DELEGATION_REVISION_PATTERN,
  DELEGATION_ROUTE_BLOCKERS,
  DELEGATION_RULE_EFFECTS,
  DELEGATION_SCOPE_KINDS,
  DELEGATION_TASK_CATEGORIES,
  DELEGATION_VERIFICATION_VERDICTS,
} from '@ai-usage/report-core/delegation-vocabulary';
import { contractSchema } from '@ai-usage/report-core/schema-boundary';
import { REVIEW_ATTEMPT_BOUNDS } from '@ai-usage/report-core/work-attempts';
import { EXECUTOR_BOUNDS } from '@ai-usage/report-core/work-executors';
import { CANDIDATE_IDENTITY_STATES } from '@ai-usage/report-core/work-routing-vocabulary';
import type { ContractRouterClient } from '@orpc/contract';
import * as Schema from 'effect/Schema';
import { publicErrorMap } from './errors';
import { rpcProcedure } from './rpc-procedure';
import {
  boundedArray,
  boundedText,
  EmptyInput,
  type JsonWireValue,
  JsonWireValue as JsonWireValueSchema,
  jsonWire,
  jsonWithinBytes,
  ownedParser,
  PublicReason,
} from './schema-conventions';
import { executorDeclarationSchema } from './work-routing';

/**
 * Delegation (ADR 0077): the Web edge of the bounded read-only reviews a calling MCP client hands
 * to AI Usage. The Web never starts a delegation; it reads the policy and the jobs, writes the
 * policy through the engine, simulates a qualification, cancels a live job and records the
 * operator's acceptance. Every shape here mirrors a report-core type (`delegation-contracts.ts`,
 * `delegation-job.ts`) with the same bounds, so a view the store or the engine produced validates
 * here unchanged and anything else is refused at the boundary.
 *
 * The bounds are imported from the report-core modules that own them rather than restated; only
 * the constants are reached for, the parsers behind them stay out of the browser closure.
 */

// ---------------------------------------------------------------------------------------------
// Shared primitives
// ---------------------------------------------------------------------------------------------

export const DELEGATION_WEB_BOUNDS = {
  /** Jobs the Work view asks for by default. */
  defaultListLimit: 20,
  /** Config issues one answer lists (read, or an `invalid` write). */
  maxIssues: 256,
  /** Serialized bytes of one `jobs` answer; the server drops trailing jobs beyond it and counts them in `omitted`. */
  maxJobsListBytes: 512 * 1024,
  /** Jobs one list read returns at most. */
  maxListLimit: 50,
  /** Notes the job view carries (two fixed sentences plus one per situation). */
  maxNotes: 8,
  maxNoteCharacters: 512,
  /** Serialized bytes of one `saveSettings` input: under the engine's command bound with room for the envelope. */
  maxSaveInputBytes: 48 * 1024,
  /** A policy or catalog revision (16 hexadecimal characters today; the bound leaves room for a later format). */
  maxRevisionCharacters: 64,
  /** A refusal or failure message relayed from the engine. */
  maxMessageCharacters: 2000,
} as const;

const isStrictIsoTimestamp = (value: unknown): value is string => {
  if (typeof value !== 'string') {
    return false;
  }
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
};

const timestampSchema = Schema.declare(isStrictIsoTimestamp, { message: 'Expected a canonical ISO timestamp.' });
const countSchema = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const positiveCountSchema = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1));
const percentSchema = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(100));
/** Lowercase RFC 4122 text, the form `crypto.randomUUID()` produces. */
const uuidSchema = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u, {
    message: 'Expected a lowercase UUID.',
  }),
);
const idSchema = boundedText(1, DELEGATION_JOB_BOUNDS.maxIdCharacters);
const textSchema = boundedText(1, DELEGATION_JOB_BOUNDS.maxTextCharacters);
const configTextSchema = boundedText(1, DELEGATION_CONFIG_BOUNDS.maxText);
const configLongTextSchema = boundedText(1, DELEGATION_CONFIG_BOUNDS.maxLongText);
const pathSchema = boundedText(1, DELEGATION_BOUNDS.maxCheckoutPathCharacters);
const absolutePathSchema = pathSchema.check(Schema.isPattern(/^\//u, { message: 'Expected an absolute path.' }));
const revisionSchema = boundedText(1, DELEGATION_WEB_BOUNDS.maxRevisionCharacters);
const messageSchema = boundedText(1, DELEGATION_WEB_BOUNDS.maxMessageCharacters);
const objectIdSchema = Schema.String.check(
  Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u, { message: 'Expected a git object id.' }),
);
const sha256Schema = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{64}$/u, { message: 'Expected a SHA-256 digest.' }),
);
/** A Git revision the engine resolves itself; never an option. */
const gitRevisionSchema = Schema.String.check(
  Schema.isPattern(DELEGATION_REVISION_PATTERN, { message: 'Expected a git revision.' }),
  Schema.makeFilter((value) => !value.startsWith('-'), { message: 'A revision must not start with a dash.' }),
);
const qualificationTextSchema = boundedText(1, DELEGATION_QUALIFICATION_BOUNDS.maxText);
const qualificationListSchema = boundedArray(qualificationTextSchema, DELEGATION_QUALIFICATION_BOUNDS.maxEntries);
const lineList = (maxEntries: number, maxCharacters: number) => boundedArray(boundedText(1, maxCharacters), maxEntries);
const rangeSchema = (bounds: { readonly max: number; readonly min: number }) =>
  Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(bounds.min),
    Schema.isLessThanOrEqualTo(bounds.max),
  );

const executorHarnessSchema = Schema.Literals(DELEGATION_EXECUTOR_HARNESSES);
const providerSchema = Schema.Literals(DELEGATION_PROVIDERS);
const contextSchema = Schema.Literals(DELEGATION_CONTEXTS);
const identityEvidenceSchema = Schema.Literals(DELEGATION_IDENTITY_EVIDENCE);
const taskCategorySchema = Schema.Literals(DELEGATION_TASK_CATEGORIES);
const provenanceSchema = Schema.Literals(['observed-now', 'stale', 'unknown']);

/** A config path and a reason, never the offending value. */
export const delegationIssueSchema = Schema.Struct({
  path: boundedText(1, 512),
  reason: boundedText(1, 512),
});
const issuesSchema = boundedArray(delegationIssueSchema, DELEGATION_WEB_BOUNDS.maxIssues);

export const delegationScopeRequestSchema = Schema.Union([
  Schema.Struct({ commit: gitRevisionSchema, kind: Schema.Literal('commit') }),
  Schema.Struct({ base: gitRevisionSchema, head: gitRevisionSchema, kind: Schema.Literal('range') }),
]);

// ---------------------------------------------------------------------------------------------
// Configuration (the parsed home `delegation` section, as `parseDelegationConfig` produces it)
// ---------------------------------------------------------------------------------------------

const configRange = DELEGATION_CONFIG_BOUNDS.range;

export const delegationDefaultsSchema = Schema.Struct({
  identityEvidence: identityEvidenceSchema,
  maxAttempts: rangeSchema(configRange.maxAttempts),
  maxConcurrentPerPool: rangeSchema(configRange.maxConcurrent),
  qualificationTtlSeconds: rangeSchema(configRange.qualificationTtlSeconds),
  reservePercent: rangeSchema(configRange.reservePercent),
});

export const delegationRouteAnnotationSchema = Schema.Struct({
  accountScope: configTextSchema,
  context: contextSchema,
  harness: executorHarnessSchema,
  label: Schema.optional(configTextSchema),
  machineId: Schema.optional(configTextSchema),
  maxConcurrent: Schema.optional(rangeSchema(configRange.maxConcurrent)),
  reservePercent: Schema.optional(rangeSchema(configRange.reservePercent)),
});

export const delegationRuleSchema = Schema.Struct({
  description: Schema.optional(configLongTextSchema),
  effect: Schema.Literals(DELEGATION_RULE_EFFECTS),
  id: Schema.String.check(Schema.isPattern(DELEGATION_RULE_ID_PATTERN, { message: 'Expected a rule id.' })),
  match: Schema.Struct({
    checkoutPath: Schema.optional(absolutePathSchema),
    gitAuthorEmail: Schema.optional(configTextSchema),
    githubAccount: Schema.optional(configTextSchema),
    githubOwner: Schema.optional(configTextSchema),
    repository: Schema.optional(configTextSchema),
  }),
  require: Schema.optional(
    Schema.Struct({
      identityEvidence: Schema.optional(identityEvidenceSchema),
      maxAttempts: Schema.optional(rangeSchema(configRange.maxAttempts)),
      maxConcurrent: Schema.optional(rangeSchema(configRange.maxConcurrent)),
      reservePercent: Schema.optional(rangeSchema(configRange.reservePercent)),
    }),
  ),
  routes: Schema.optional(
    Schema.Struct({
      accountScopes: Schema.optional(boundedArray(configTextSchema, DELEGATION_CONFIG_BOUNDS.maxListEntries)),
      contexts: Schema.optional(boundedArray(contextSchema, DELEGATION_CONTEXTS.length)),
      harnesses: Schema.optional(boundedArray(executorHarnessSchema, DELEGATION_EXECUTOR_HARNESSES.length)),
      providers: Schema.optional(boundedArray(providerSchema, DELEGATION_PROVIDERS.length)),
    }),
  ),
});

export const delegationPreferencesSchema = Schema.Struct({
  harnesses: boundedArray(executorHarnessSchema, DELEGATION_EXECUTOR_HARNESSES.length),
  models: boundedArray(configTextSchema, DELEGATION_CONFIG_BOUNDS.maxListEntries),
  nearResetMinutes: Schema.NullOr(
    Schema.Number.check(
      Schema.isGreaterThanOrEqualTo(0),
      Schema.isLessThanOrEqualTo(DELEGATION_CONFIG_BOUNDS.maxNearResetMinutes),
    ),
  ),
});

/** An operator's declaration about a model; never a measured performance. */
export const delegationModelEntrySchema = Schema.Struct({
  alias: Schema.NullOr(configTextSchema),
  declaredAt: timestampSchema,
  discouragedFor: boundedArray(taskCategorySchema, DELEGATION_TASK_CATEGORIES.length),
  harnesses: boundedArray(executorHarnessSchema, DELEGATION_EXECUTOR_HARNESSES.length),
  id: configTextSchema,
  nativeId: configTextSchema,
  note: Schema.NullOr(configLongTextSchema),
  provider: providerSchema,
  recommendedFor: boundedArray(taskCategorySchema, DELEGATION_TASK_CATEGORIES.length),
  resolvedVersion: Schema.NullOr(configTextSchema),
});

export const delegationConfigSchema = Schema.Struct({
  defaults: delegationDefaultsSchema,
  models: boundedArray(delegationModelEntrySchema, DELEGATION_CONFIG_BOUNDS.maxModels),
  preferences: delegationPreferencesSchema,
  routes: boundedArray(delegationRouteAnnotationSchema, DELEGATION_CONFIG_BOUNDS.maxRoutes),
  rules: boundedArray(delegationRuleSchema, DELEGATION_CONFIG_BOUNDS.maxRules),
});

// ---------------------------------------------------------------------------------------------
// Settings view (delegation.settings)
// ---------------------------------------------------------------------------------------------

/**
 * One declared executor × model as the policy sees it now: computed server-side with
 * `qualifyReviewCandidates` (no target) and annotated by `delegation.routes[]`. Nothing here is a
 * decision for a task; it is the standing of the route and what is missing to decide.
 */
export const delegationRouteStatusSchema = Schema.Struct({
  accountScope: textSchema,
  availability: Schema.Struct({
    authMethod: Schema.NullOr(boundedText(1, EXECUTOR_BOUNDS.maxAuthMethod)),
    authState: Schema.NullOr(Schema.Literals(['logged-in', 'logged-out', 'unknown'])),
    observedAt: Schema.NullOr(timestampSchema),
    provenance: provenanceSchema,
    state: Schema.Literals(['available', 'unavailable', 'unknown']),
    version: Schema.NullOr(textSchema),
  }),
  context: Schema.NullOr(contextSchema),
  effort: Schema.NullOr(textSchema),
  harness: executorHarnessSchema,
  identity: Schema.Struct({
    declared: Schema.NullOr(textSchema),
    observed: Schema.NullOr(textSchema),
    observedAt: Schema.NullOr(timestampSchema),
    state: Schema.Literals(CANDIDATE_IDENTITY_STATES),
  }),
  label: textSchema,
  /** Latest executor observation time for this route's harness; `null` when never observed. */
  lastCheckedAt: Schema.NullOr(timestampSchema),
  /** The candidate's qualification actions: precise steps that would supply what is missing. */
  missing: qualificationListSchema,
  model: Schema.NullOr(textSchema),
  poolId: idSchema,
  provider: providerSchema,
  quota: Schema.Struct({
    observedAt: Schema.NullOr(timestampSchema),
    provenance: provenanceSchema,
    windows: boundedArray(
      Schema.Struct({
        label: qualificationTextSchema,
        remainingPercent: Schema.NullOr(percentSchema),
        resetsAt: Schema.NullOr(timestampSchema),
        scope: Schema.Literals(['account', 'model', 'unknown']),
      }),
      DELEGATION_QUALIFICATION_BOUNDS.maxEntries,
    ),
  }),
  routeId: idSchema,
  /** Declared, or `api` when an observed API-key sign-in contradicts the declaration. */
  subscription: Schema.Literals(['verified', 'api', 'unverified']),
});

export const delegationHarnessSupportSchema = Schema.Struct({
  /** Any MCP client can describe and follow a delegation; the caller is never the executor. */
  caller: textSchema,
  executor: Schema.Literals(['supported', 'not-supported']),
  harness: Schema.Literals(DELEGATION_CATALOGED_HARNESSES),
  reason: boundedText(1, DELEGATION_WEB_BOUNDS.maxNoteCharacters),
});

const observedModelSchema = Schema.Struct({
  jobs: positiveCountSchema,
  lastSeenAt: timestampSchema,
  modelResolved: textSchema,
});

export const delegationSettingsViewSchema = contractSchema(
  Schema.Struct({
    catalogRevision: revisionSchema,
    /** The home config path, so the operator knows which file the engine writes; never its content. */
    configPath: pathSchema,
    delegation: Schema.Struct({ config: delegationConfigSchema, issues: issuesSchema }),
    executors: Schema.Struct({
      declarations: boundedArray(executorDeclarationSchema, EXECUTOR_BOUNDS.maxDeclarations),
      issues: issuesSchema,
    }),
    githubAccounts: boundedArray(
      Schema.Struct({ ghUser: configTextSchema, owner: configTextSchema }),
      DELEGATION_CONFIG_BOUNDS.maxListEntries,
    ),
    harnesses: boundedArray(delegationHarnessSupportSchema, DELEGATION_CATALOGED_HARNESSES.length),
    machineId: Schema.NullOr(textSchema),
    /** The declared catalog beside what jobs reported for each entry; `null` when no job ran it. */
    models: boundedArray(
      Schema.Struct({ entry: delegationModelEntrySchema, observed: Schema.NullOr(observedModelSchema) }),
      DELEGATION_CONFIG_BOUNDS.maxModels,
    ),
    /** Models jobs requested and what the harness reported running, counted; deterministic order, never a ranking. */
    observedModels: boundedArray(
      Schema.Struct({
        harness: executorHarnessSchema,
        jobs: positiveCountSchema,
        lastSeenAt: timestampSchema,
        modelRequested: textSchema,
        modelResolved: Schema.NullOr(textSchema),
      }),
      DELEGATION_WEB_BOUNDS.maxListLimit,
    ),
    /**
     * Observed model groups the store counted that `observedModels` does not list: past the store's group
     * bound, with a harness outside the executor vocabulary, or past the web list bound. Never dropped silently.
     */
    omittedObservedModels: countSchema,
    reviewTargets: Schema.Struct({
      issues: issuesSchema,
      targets: boundedArray(
        Schema.Struct({ checkoutPath: pathSchema, label: Schema.NullOr(textSchema) }),
        REVIEW_ATTEMPT_BOUNDS.maxReviewTargets,
      ),
    }),
    /** The policy revision; `expectedRevision` of the next save. */
    revision: revisionSchema,
    routes: boundedArray(delegationRouteStatusSchema, DELEGATION_QUALIFICATION_BOUNDS.maxRoutes),
  }),
);

// ---------------------------------------------------------------------------------------------
// Qualification (delegation.simulate)
// ---------------------------------------------------------------------------------------------

/** A scalar fact is declared, observed or unknown; only a list fact can be `partial` (the identified part of a longer list). */
const SCALAR_FACT_PROVENANCES = ['declared', 'observed', 'unknown'] as const;
const LIST_FACT_PROVENANCES = ['declared', 'observed', 'partial', 'unknown'] as const;

const factSchema = <Value extends Schema.Top>(
  value: Value,
  provenances: typeof LIST_FACT_PROVENANCES | typeof SCALAR_FACT_PROVENANCES,
) =>
  Schema.Struct({
    provenance: Schema.Literals(provenances),
    source: qualificationTextSchema,
    value: Schema.NullOr(value),
  });

export const delegationFrozenScopeSchema = Schema.Struct({
  base: Schema.Literals(['empty-tree', 'first-parent', 'range-base']),
  baseRef: Schema.NullOr(gitRevisionSchema),
  baseSha: objectIdSchema,
  commitCount: countSchema,
  headRef: gitRevisionSchema,
  headSha: objectIdSchema,
  kind: Schema.Literals(DELEGATION_SCOPE_KINDS),
});

export const delegationRouteRequirementsSchema = Schema.Struct({
  identityEvidence: identityEvidenceSchema,
  maxAttempts: rangeSchema(configRange.maxAttempts),
  maxConcurrent: rangeSchema(configRange.maxConcurrent),
  reservePercent: rangeSchema(configRange.reservePercent),
});

export const delegationQualifiedRouteSchema = Schema.Struct({
  accountScope: Schema.NullOr(textSchema),
  admissible: Schema.Boolean,
  advantages: qualificationListSchema,
  blockers: boundedArray(Schema.Literals(DELEGATION_ROUTE_BLOCKERS), DELEGATION_ROUTE_BLOCKERS.length),
  context: Schema.NullOr(contextSchema),
  effort: Schema.NullOr(textSchema),
  exclusions: qualificationListSchema,
  harness: executorHarnessSchema,
  identity: Schema.NullOr(
    Schema.Struct({
      declared: Schema.NullOr(textSchema),
      observed: Schema.NullOr(textSchema),
      state: qualificationTextSchema,
    }),
  ),
  label: qualificationTextSchema,
  limits: qualificationListSchema,
  liveJobsInPool: countSchema,
  missing: qualificationListSchema,
  model: Schema.NullOr(textSchema),
  /** Deterministic tie-break among admissible routes; `null` when excluded; never a judgment of the task. */
  orderHint: Schema.NullOr(countSchema),
  poolId: idSchema,
  provider: providerSchema,
  quota: boundedArray(
    Schema.Struct({
      label: qualificationTextSchema,
      observedAt: Schema.NullOr(timestampSchema),
      remainingPercent: Schema.NullOr(percentSchema),
      resetsAt: Schema.NullOr(timestampSchema),
      scope: Schema.Literals(['account', 'model', 'unknown']),
    }),
    DELEGATION_QUALIFICATION_BOUNDS.maxEntries,
  ),
  requirements: delegationRouteRequirementsSchema,
  routeId: idSchema,
});

export const delegationQualificationSchema = contractSchema(
  Schema.Struct({
    admissibleRouteIds: boundedArray(idSchema, DELEGATION_QUALIFICATION_BOUNDS.maxRoutes),
    appliedRules: boundedArray(
      Schema.Struct({
        applies: Schema.Literals(['assumed', 'yes']),
        effect: Schema.Literals(DELEGATION_RULE_EFFECTS),
        id: Schema.String.check(Schema.isPattern(DELEGATION_RULE_ID_PATTERN, { message: 'Expected a rule id.' })),
        reason: qualificationTextSchema,
      }),
      DELEGATION_QUALIFICATION_BOUNDS.maxAppliedRules,
    ),
    assumptions: boundedArray(qualificationTextSchema, DELEGATION_QUALIFICATION_BOUNDS.maxAssumptions),
    checkout: Schema.NullOr(
      Schema.Struct({ admittedBy: Schema.NullOr(pathSchema), path: absolutePathSchema, projectLabel: textSchema }),
    ),
    checkoutFacts: Schema.NullOr(
      Schema.Struct({
        gitAuthorEmail: factSchema(textSchema, SCALAR_FACT_PROVENANCES),
        githubAccount: factSchema(textSchema, SCALAR_FACT_PROVENANCES),
        githubOwners: factSchema(
          boundedArray(textSchema, DELEGATION_QUALIFICATION_BOUNDS.maxEntries),
          LIST_FACT_PROVENANCES,
        ),
        repositories: factSchema(
          boundedArray(textSchema, DELEGATION_QUALIFICATION_BOUNDS.maxEntries),
          LIST_FACT_PROVENANCES,
        ),
      }),
    ),
    omittedRoutes: countSchema,
    outcome: Schema.Literals(DELEGATION_QUALIFICATION_OUTCOMES),
    purpose: Schema.Literals(DELEGATION_QUALIFICATION_PURPOSES),
    qualificationId: uuidSchema,
    qualifiedAt: timestampSchema,
    refusal: Schema.NullOr(
      Schema.Struct({ message: messageSchema, reason: Schema.Literals(DELEGATION_REFUSAL_REASONS) }),
    ),
    request: Schema.Struct({ action: textSchema, digest: sha256Schema, taskCategory: textSchema }),
    routes: boundedArray(delegationQualifiedRouteSchema, DELEGATION_QUALIFICATION_BOUNDS.maxRoutes),
    schemaVersion: Schema.Literal(1),
    scope: Schema.NullOr(delegationFrozenScopeSchema),
    validUntil: timestampSchema,
    versions: Schema.Struct({
      catalogRevision: revisionSchema,
      policyRevision: revisionSchema,
      qualifier: textSchema,
      selectorContract: textSchema,
    }),
  }).check(jsonWithinBytes(DELEGATION_QUALIFICATION_BOUNDS.maxBytes, 'The qualification exceeds its byte bound.')),
);

// ---------------------------------------------------------------------------------------------
// Job view (delegation.jobs, delegation.job): the report-core `DelegationJobView`, field for field,
// plus the web-only `nativeSessionRowId`
// ---------------------------------------------------------------------------------------------

export const delegationEvaluationViewSchema = Schema.Struct({
  author: Schema.Literals(DELEGATION_EVALUATION_AUTHORS),
  authorLabel: Schema.NullOr(textSchema),
  checks: lineList(DELEGATION_BOUNDS.maxEvaluationChecks, DELEGATION_BOUNDS.maxEvaluationCheckCharacters),
  evaluationId: idSchema,
  kind: Schema.Literals(DELEGATION_EVALUATION_KINDS),
  note: Schema.NullOr(Schema.String.check(Schema.isMaxLength(DELEGATION_BOUNDS.maxEvaluationNoteCharacters))),
  recordedAt: timestampSchema,
  verdict: Schema.Literals([...DELEGATION_ACCEPTANCE_VERDICTS, ...DELEGATION_VERIFICATION_VERDICTS]),
});
const evaluationsSchema = boundedArray(delegationEvaluationViewSchema, DELEGATION_JOB_BOUNDS.maxEvaluationsInView);

export const delegationExecutedScopeSchema = Schema.Struct({
  fileCount: countSchema,
  files: boundedArray(
    Schema.Struct({
      coverage: Schema.Literals(['binary', 'complete', 'omitted', 'partial']),
      path: boundedText(1, DELEGATION_JOB_BOUNDS.maxScopePathCharacters),
    }),
    DELEGATION_JOB_BOUNDS.maxScopeFiles,
  ),
  includedBytes: countSchema,
  patchBytes: countSchema,
  patchSha256: sha256Schema,
  truncated: Schema.Boolean,
  workingTreeDirty: Schema.Boolean,
});

/** What the harness was allowed to do, as launched; "read-only" rests on these controls. */
export const delegationGuaranteeSchema = Schema.Struct({
  cliVersion: textSchema,
  controls: lineList(DELEGATION_JOB_BOUNDS.maxGuaranteeEntries, DELEGATION_JOB_BOUNDS.maxGuaranteeEntryCharacters),
  effort: Schema.NullOr(textSchema),
  harness: executorHarnessSchema,
  limits: lineList(DELEGATION_JOB_BOUNDS.maxGuaranteeEntries, DELEGATION_JOB_BOUNDS.maxGuaranteeEntryCharacters),
  model: Schema.NullOr(textSchema),
});

/** Tokens as the harness reported them; never converted to a budget. */
export const delegationUsageSchema = Schema.Struct({
  cachedInputTokens: Schema.NullOr(countSchema),
  inputTokens: Schema.NullOr(countSchema),
  outputTokens: Schema.NullOr(countSchema),
  source: Schema.Literal('harness-reported'),
});

export const delegationFindingSchema = Schema.Struct({
  detail: boundedText(1, DELEGATION_RESULT_BOUNDS.maxDetailCharacters),
  evidence: boundedArray(
    Schema.Struct({
      line: Schema.NullOr(positiveCountSchema),
      path: boundedText(1, DELEGATION_RESULT_BOUNDS.maxPathCharacters),
    }),
    DELEGATION_RESULT_BOUNDS.maxEvidencePerFinding,
  ),
  severity: Schema.Literals(DELEGATION_FINDING_SEVERITIES),
  title: boundedText(1, DELEGATION_RESULT_BOUNDS.maxTitleCharacters),
});

export const delegationResultViewSchema = Schema.Struct({
  checks: lineList(DELEGATION_RESULT_BOUNDS.maxChecks, DELEGATION_RESULT_BOUNDS.maxCheckCharacters),
  coverage: Schema.NullOr(
    Schema.Struct({
      notReviewed: lineList(
        DELEGATION_RESULT_BOUNDS.maxCoverageNotReviewed,
        DELEGATION_RESULT_BOUNDS.maxCoverageNotReviewedCharacters,
      ),
      reviewed: boundedText(1, DELEGATION_RESULT_BOUNDS.maxCoverageReviewedCharacters),
    }),
  ),
  /** The worker's final text when it did not satisfy the contract, bounded; else `null`. */
  excerpt: Schema.NullOr(boundedText(1, DELEGATION_RESULT_BOUNDS.maxExcerptCharacters)),
  findings: boundedArray(delegationFindingSchema, DELEGATION_RESULT_BOUNDS.maxFindings),
  kind: Schema.Literals(DELEGATION_RESULT_KINDS),
  limits: lineList(DELEGATION_RESULT_BOUNDS.maxLimits, DELEGATION_RESULT_BOUNDS.maxLimitCharacters),
  summary: Schema.NullOr(boundedText(1, DELEGATION_RESULT_BOUNDS.maxSummaryCharacters)),
});

const selectorVersionSchema = boundedText(1, DELEGATION_BOUNDS.maxSelectorVersionCharacters);

/** The selector's statement: a choice with its stated rationale and confidence, or an abstention. */
export const delegationSelectionSchema = Schema.Union([
  Schema.Struct({
    /** Self-reported by the selector; never a measured probability that the task succeeds. */
    confidence: Schema.optional(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(1))),
    kind: Schema.Literal('choice'),
    qualificationId: uuidSchema,
    rationale: Schema.optional(
      lineList(DELEGATION_BOUNDS.maxSelectionRationale, DELEGATION_BOUNDS.maxSelectionRationaleCharacters),
    ),
    routeId: idSchema,
    selectorVersion: selectorVersionSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal('abstain'),
    note: Schema.optional(boundedText(1, DELEGATION_JOB_BOUNDS.maxSelectionNoteCharacters)),
    qualificationId: uuidSchema,
    reason: Schema.Literals(DELEGATION_ABSTENTION_REASONS),
    selectorVersion: selectorVersionSchema,
  }),
]);

export const delegationExecutionStatuses = [
  'cancelled',
  'failed',
  'not-run',
  'running',
  'succeeded',
  'unknown',
] as const;

export const delegationJobViewSchema = contractSchema(
  Schema.Struct({
    attemptNumber: positiveCountSchema,
    cancelRequestedAt: Schema.NullOr(timestampSchema),
    endedAt: Schema.NullOr(timestampSchema),
    evaluations: Schema.Struct({
      /** The latest acceptance recorded by the operator; a model's acceptance is its statement, listed below. */
      acceptance: Schema.NullOr(delegationEvaluationViewSchema),
      acceptances: evaluationsSchema,
      automatedChecks: evaluationsSchema,
      verifications: evaluationsSchema,
    }),
    executedScope: Schema.NullOr(delegationExecutedScopeSchema),
    /** The failure recorded on a job that was not refused; a refusal's message is under `refusal`. */
    failure: Schema.NullOr(Schema.String.check(Schema.isMaxLength(DELEGATION_JOB_BOUNDS.maxFailureReasonCharacters))),
    /** The scope the engine froze when it admitted the job, as recorded; `null` when none was. Never re-resolved. */
    frozenScope: Schema.NullOr(delegationFrozenScopeSchema),
    guarantee: Schema.NullOr(delegationGuaranteeSchema),
    heartbeatAgeSeconds: Schema.NullOr(countSchema),
    jobId: uuidSchema,
    live: Schema.Boolean,
    machineId: textSchema,
    nativeSessionId: Schema.NullOr(idSchema),
    /** The served Session row for the native session once the report collected it; the link target of "Open session detail". */
    nativeSessionRowId: Schema.NullOr(idSchema),
    notes: lineList(DELEGATION_WEB_BOUNDS.maxNotes, DELEGATION_WEB_BOUNDS.maxNoteCharacters),
    qualification: Schema.NullOr(
      Schema.Struct({
        admissibleRoutes: countSchema,
        catalogRevision: Schema.NullOr(revisionSchema),
        excludedRoutes: boundedArray(
          Schema.Struct({
            blockers: boundedArray(Schema.Literals(DELEGATION_ROUTE_BLOCKERS), DELEGATION_ROUTE_BLOCKERS.length),
            routeId: idSchema,
          }),
          DELEGATION_JOB_BOUNDS.maxExcludedRoutesInView,
        ),
        omittedExcludedRoutes: countSchema,
        policyRevision: Schema.NullOr(revisionSchema),
        qualificationId: idSchema,
        qualifiedAt: Schema.NullOr(timestampSchema),
      }),
    ),
    refusal: Schema.NullOr(
      Schema.Struct({
        message: boundedText(1, DELEGATION_JOB_BOUNDS.maxFailureReasonCharacters),
        reason: Schema.Literals(DELEGATION_REFUSAL_REASONS),
      }),
    ),
    request: Schema.Struct({
      action: textSchema,
      checkoutPath: absolutePathSchema,
      constraints: lineList(DELEGATION_BOUNDS.maxConstraints, DELEGATION_BOUNDS.maxConstraintCharacters),
      criteria: lineList(DELEGATION_BOUNDS.maxCriteria, DELEGATION_BOUNDS.maxCriterionCharacters),
      objective: boundedText(1, DELEGATION_BOUNDS.maxObjectiveCharacters),
      scope: delegationScopeRequestSchema,
      taskCategory: textSchema,
    }),
    requestedAt: timestampSchema,
    reservation: Schema.Struct({
      evidence: Schema.NullOr(Schema.Literals(DELEGATION_RELEASE_EVIDENCE)),
      held: Schema.Boolean,
      releasedAt: Schema.NullOr(timestampSchema),
    }),
    result: Schema.NullOr(delegationResultViewSchema),
    retryOf: Schema.NullOr(idSchema),
    route: Schema.NullOr(
      Schema.Struct({
        accountScope: Schema.NullOr(textSchema),
        context: Schema.NullOr(contextSchema),
        effort: Schema.NullOr(textSchema),
        harness: Schema.NullOr(executorHarnessSchema),
        harnessVersion: Schema.NullOr(textSchema),
        modelRequested: Schema.NullOr(textSchema),
        /** `unknown` when the harness did not report the model it ran. */
        modelResolved: textSchema,
        poolId: Schema.NullOr(idSchema),
        routeId: idSchema,
      }),
    ),
    selection: Schema.NullOr(delegationSelectionSchema),
    startedAt: Schema.NullOr(timestampSchema),
    state: Schema.Literals(DELEGATION_JOB_STATES),
    /** Three different facts: what ran, what a verification found, what the operator recorded. */
    status: Schema.Struct({
      accepted: Schema.Literals(['pending', ...DELEGATION_ACCEPTANCE_VERDICTS]),
      executed: Schema.Literals(delegationExecutionStatuses),
      verified: Schema.Literals(['not-verified', ...DELEGATION_VERIFICATION_VERDICTS]),
    }),
    /** What the byte bound cut from this view, entry counts per list and free-text characters; the store keeps the whole record. */
    truncation: Schema.Struct({
      automatedChecks: countSchema,
      characters: countSchema,
      constraints: countSchema,
      criteria: countSchema,
      evaluationChecks: countSchema,
      evaluations: countSchema,
      evidence: countSchema,
      findings: countSchema,
      guaranteeControls: countSchema,
      guaranteeLimits: countSchema,
      notReviewed: countSchema,
      rationale: countSchema,
      resultChecks: countSchema,
      resultLimits: countSchema,
      scopeFiles: countSchema,
    }),
    updatedAt: timestampSchema,
    usage: Schema.NullOr(delegationUsageSchema),
  }).check(jsonWithinBytes(DELEGATION_BOUNDS.maxJobViewBytes, 'The job view exceeds its byte bound.')),
);

// ---------------------------------------------------------------------------------------------
// Inputs and outputs per procedure
// ---------------------------------------------------------------------------------------------

/** A JSON object the engine parses: a raw config section as the operator writes it. */
const jsonRecordSchema = jsonWire(Schema.Record(Schema.String, JsonWireValueSchema));

/**
 * The sections are the raw home-config sections (`routing.executors[]`, `routing.reviewTargets[]`,
 * `delegation`), bounded here and parsed strictly by the engine, which answers `invalid` with the
 * issues located by config path: the page shows why an entry was refused instead of a 400.
 */
export const delegationSaveSettingsInputSchema = contractSchema(
  Schema.Struct({
    delegation: Schema.optional(jsonRecordSchema),
    executors: Schema.optional(boundedArray(jsonRecordSchema, EXECUTOR_BOUNDS.maxDeclarations)),
    expectedRevision: revisionSchema,
    reviewTargets: Schema.optional(boundedArray(jsonRecordSchema, REVIEW_ATTEMPT_BOUNDS.maxReviewTargets)),
  }).check(
    Schema.makeFilter(
      (value) => value.delegation !== undefined || value.executors !== undefined || value.reviewTargets !== undefined,
      { message: 'A save names at least one section.' },
    ),
    jsonWithinBytes(DELEGATION_WEB_BOUNDS.maxSaveInputBytes, 'The settings exceed their byte bound.'),
  ),
);

export const delegationSaveSettingsOutputSchema = contractSchema(
  Schema.Struct({
    /** Always empty on a write; an `invalid` answer travels as `InvalidInput` with its issues. */
    issues: issuesSchema,
    result: Schema.Literal('written'),
    revision: revisionSchema,
  }),
);

export const delegationSimulateInputSchema = contractSchema(
  Schema.Struct({
    checkoutPath: absolutePathSchema,
    objective: Schema.optional(boundedText(1, DELEGATION_BOUNDS.maxObjectiveCharacters)),
    scope: delegationScopeRequestSchema,
    taskCategory: taskCategorySchema,
  }),
);

export const delegationJobsInputSchema = contractSchema(
  Schema.Struct({
    limit: Schema.optional(
      Schema.Number.check(
        Schema.isInt(),
        Schema.isGreaterThanOrEqualTo(1),
        Schema.isLessThanOrEqualTo(DELEGATION_WEB_BOUNDS.maxListLimit),
      ),
    ),
    liveOnly: Schema.optional(Schema.Boolean),
  }),
);

export const delegationJobsOutputSchema = contractSchema(
  Schema.Struct({
    jobs: boundedArray(delegationJobViewSchema, DELEGATION_WEB_BOUNDS.maxListLimit),
    /** Trailing (older) jobs the server dropped to keep the answer under `maxJobsListBytes`; counted, never silent. */
    omitted: countSchema,
    /** Stored rows the reader refused on re-validation; never silently omitted. */
    skipped: countSchema,
  }),
);

export const delegationJobInputSchema = contractSchema(Schema.Struct({ jobId: uuidSchema }));

export const delegationCancelInputSchema = contractSchema(Schema.Struct({ jobId: uuidSchema }));

export const delegationCancelOutputSchema = contractSchema(
  Schema.Struct({
    jobId: uuidSchema,
    result: Schema.Literals(DELEGATION_CANCEL_RESULTS),
    state: Schema.NullOr(Schema.Literals(DELEGATION_JOB_STATES)),
  }),
);

/** The operator's acceptance; the author is this edge's (`operator`), never part of the input. */
export const delegationRecordAcceptanceInputSchema = contractSchema(
  Schema.Struct({
    jobId: uuidSchema,
    note: Schema.optional(boundedText(1, DELEGATION_BOUNDS.maxEvaluationNoteCharacters)),
    verdict: Schema.Literals(DELEGATION_ACCEPTANCE_VERDICTS),
  }),
);

export const delegationRecordAcceptanceOutputSchema = contractSchema(Schema.Struct({ evaluationId: idSchema }));

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

/** A revision conflict carries the current revision so the page can re-read and retry. */
export const delegationConflictDataSchema = contractSchema(
  Schema.Struct({
    reason: Schema.optional(PublicReason),
    revision: Schema.optional(revisionSchema),
  }),
);

/** An invalid write carries the engine's issues by config path; a refused evaluation its reason. */
export const delegationInvalidInputDataSchema = contractSchema(
  Schema.Struct({
    issues: Schema.optional(issuesSchema),
    reason: Schema.optional(PublicReason),
  }),
);

const readErrors = {
  ForbiddenDemo: publicErrorMap.ForbiddenDemo,
  IncompatibleStore: publicErrorMap.IncompatibleStore,
  Unavailable: publicErrorMap.Unavailable,
} as const;

const saveSettingsErrors = {
  Conflict: { data: delegationConflictDataSchema },
  EngineUnavailable: publicErrorMap.EngineUnavailable,
  Forbidden: publicErrorMap.Forbidden,
  ForbiddenDemo: publicErrorMap.ForbiddenDemo,
  InvalidInput: { data: delegationInvalidInputDataSchema },
  Unavailable: publicErrorMap.Unavailable,
} as const;

const simulateErrors = {
  EngineUnavailable: publicErrorMap.EngineUnavailable,
  Forbidden: publicErrorMap.Forbidden,
  ForbiddenDemo: publicErrorMap.ForbiddenDemo,
  InvalidInput: { data: delegationInvalidInputDataSchema },
  Unavailable: publicErrorMap.Unavailable,
} as const;

const cancelErrors = {
  EngineUnavailable: publicErrorMap.EngineUnavailable,
  Forbidden: publicErrorMap.Forbidden,
  ForbiddenDemo: publicErrorMap.ForbiddenDemo,
  InvalidInput: { data: delegationInvalidInputDataSchema },
  Unavailable: publicErrorMap.Unavailable,
} as const;

const recordAcceptanceErrors = {
  Conflict: { data: delegationConflictDataSchema },
  EngineUnavailable: publicErrorMap.EngineUnavailable,
  Forbidden: publicErrorMap.Forbidden,
  ForbiddenDemo: publicErrorMap.ForbiddenDemo,
  InvalidInput: { data: delegationInvalidInputDataSchema },
  Unavailable: publicErrorMap.Unavailable,
} as const;

/** Reasons the `job` read answers `Unavailable` with when the entity is absent. */
export const DELEGATION_JOB_NOT_FOUND_REASON = 'job-not-found' as const;

// ---------------------------------------------------------------------------------------------
// Types, parsers, contract
// ---------------------------------------------------------------------------------------------

export type DelegationIssueWire = typeof delegationIssueSchema.Type;
export type DelegationScopeRequestWire = typeof delegationScopeRequestSchema.Type;
export type DelegationConfigWire = typeof delegationConfigSchema.Type;
export type DelegationModelEntryWire = typeof delegationModelEntrySchema.Type;
export type DelegationRuleWire = typeof delegationRuleSchema.Type;
export type DelegationRouteAnnotationWire = typeof delegationRouteAnnotationSchema.Type;
export type DelegationRouteStatus = typeof delegationRouteStatusSchema.Type;
export type DelegationHarnessSupport = typeof delegationHarnessSupportSchema.Type;
export type DelegationSettingsView = typeof delegationSettingsViewSchema.Type;
export type DelegationQualificationWire = typeof delegationQualificationSchema.Type;
export type DelegationQualifiedRouteWire = typeof delegationQualifiedRouteSchema.Type;
export type DelegationEvaluationViewWire = typeof delegationEvaluationViewSchema.Type;
export type DelegationResultViewWire = typeof delegationResultViewSchema.Type;
export type DelegationFindingWire = typeof delegationFindingSchema.Type;
export type DelegationGuaranteeWire = typeof delegationGuaranteeSchema.Type;
export type DelegationSelectionWire = typeof delegationSelectionSchema.Type;
export type DelegationJobViewWire = typeof delegationJobViewSchema.Type;
export type DelegationSaveSettingsInput = typeof delegationSaveSettingsInputSchema.Type;
export type DelegationSaveSettingsOutput = typeof delegationSaveSettingsOutputSchema.Type;
export type DelegationSimulateInput = typeof delegationSimulateInputSchema.Type;
export type DelegationJobsInput = typeof delegationJobsInputSchema.Type;
export type DelegationJobsOutput = typeof delegationJobsOutputSchema.Type;
export type DelegationJobInput = typeof delegationJobInputSchema.Type;
export type DelegationCancelInput = typeof delegationCancelInputSchema.Type;
export type DelegationCancelOutput = typeof delegationCancelOutputSchema.Type;
export type DelegationRecordAcceptanceInput = typeof delegationRecordAcceptanceInputSchema.Type;
export type DelegationRecordAcceptanceOutput = typeof delegationRecordAcceptanceOutputSchema.Type;
export type DelegationConflictData = typeof delegationConflictDataSchema.Type;
export type DelegationInvalidInputData = typeof delegationInvalidInputDataSchema.Type;
export type DelegationSaveSection = JsonWireValue;

export const parseDelegationSettingsView: (value: unknown) => DelegationSettingsView = ownedParser(
  delegationSettingsViewSchema,
  'Delegation settings view',
);
export const parseDelegationSaveSettingsOutput: (value: unknown) => DelegationSaveSettingsOutput = ownedParser(
  delegationSaveSettingsOutputSchema,
  'Delegation settings save',
);
export const parseDelegationQualificationWire: (value: unknown) => DelegationQualificationWire = ownedParser(
  delegationQualificationSchema,
  'Delegation qualification',
);
export const parseDelegationJobsOutput: (value: unknown) => DelegationJobsOutput = ownedParser(
  delegationJobsOutputSchema,
  'Delegation jobs',
);
export const parseDelegationJobView: (value: unknown) => DelegationJobViewWire = ownedParser(
  delegationJobViewSchema,
  'Delegation job view',
);
export const parseDelegationCancelOutput: (value: unknown) => DelegationCancelOutput = ownedParser(
  delegationCancelOutputSchema,
  'Delegation cancellation',
);
export const parseDelegationRecordAcceptanceOutput: (value: unknown) => DelegationRecordAcceptanceOutput = ownedParser(
  delegationRecordAcceptanceOutputSchema,
  'Delegation acceptance',
);

export const delegationContract = {
  settings: rpcProcedure({
    errors: readErrors,
    method: 'GET',
    path: '/delegation/settings',
    requestSize: 'none',
    responseSize: 'bounded-json',
    transport: 'query',
  })
    .input(EmptyInput)
    .output(delegationSettingsViewSchema),
  saveSettings: rpcProcedure({
    errors: saveSettingsErrors,
    method: 'POST',
    path: '/delegation/settings',
    requestSize: 'bounded-rpc-json',
    responseSize: 'bounded-json',
    transport: 'mutation',
  })
    .input(delegationSaveSettingsInputSchema)
    .output(delegationSaveSettingsOutputSchema),
  simulate: rpcProcedure({
    errors: simulateErrors,
    method: 'POST',
    path: '/delegation/simulate',
    requestSize: 'bounded-rpc-json',
    responseSize: 'bounded-json',
    transport: 'mutation',
  })
    .input(delegationSimulateInputSchema)
    .output(delegationQualificationSchema),
  jobs: rpcProcedure({
    errors: readErrors,
    method: 'GET',
    path: '/delegation/jobs',
    requestSize: 'bounded-url',
    responseSize: 'bounded-json',
    transport: 'query',
  })
    .input(delegationJobsInputSchema)
    .output(delegationJobsOutputSchema),
  job: rpcProcedure({
    errors: readErrors,
    method: 'GET',
    path: '/delegation/job',
    requestSize: 'bounded-url',
    responseSize: 'bounded-json',
    transport: 'query',
  })
    .input(delegationJobInputSchema)
    .output(delegationJobViewSchema),
  cancel: rpcProcedure({
    errors: cancelErrors,
    method: 'POST',
    path: '/delegation/cancel',
    requestSize: 'bounded-rpc-json',
    responseSize: 'bounded-json',
    transport: 'mutation',
  })
    .input(delegationCancelInputSchema)
    .output(delegationCancelOutputSchema),
  recordAcceptance: rpcProcedure({
    errors: recordAcceptanceErrors,
    method: 'POST',
    path: '/delegation/acceptance',
    requestSize: 'bounded-rpc-json',
    responseSize: 'bounded-json',
    transport: 'mutation',
  })
    .input(delegationRecordAcceptanceInputSchema)
    .output(delegationRecordAcceptanceOutputSchema),
} as const;

export type DelegationContractClient = ContractRouterClient<typeof delegationContract>;
