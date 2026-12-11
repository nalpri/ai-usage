import * as Schema from 'effect/Schema';
import { isRecord } from './datasets';
import type { DelegationProvider } from './delegation-vocabulary';
import { HARNESS_METADATA } from './harness-metadata';
import { normalizeIsoTimestamp } from './provider-status';
import { storedGuard } from './schema-boundary';
import { isPrintableSkillObservationText } from './skill-observation';
import { ACCOUNT_FINGERPRINT_LENGTH, isExecutorAccountFingerprint } from './work-routing-vocabulary';

// The fingerprint shape is shared with the transported qualification (ADR 0057).
export { isExecutorAccountFingerprint } from './work-routing-vocabulary';

/**
 * Review executors: the declared and observed facts that qualify a local harness for a read-only
 * review, kept apart on purpose (campaign contracts, "Routage"):
 *
 * - A **declaration** is what the operator wrote once in `~/.config/ai-usage/config.json` under
 *   `routing.executors[]`: which account on which machine may run which action, under which billing.
 *   It is dated by `declaredAt` and is the only source of authorization. A quota never authorizes.
 * - An **executor observation** is what the engine saw on a machine at a time: a binary on the
 *   PATH, its version, and the sign-in state a non-interactive CLI command reports. It never reads a
 *   credential file and never generates anything.
 * - Quota stays where it already is (provider-status, ADR 0045); this module does not restate it.
 * - An **account fingerprint** (ADR 0057) is the one identity signal on both sides: the collector
 *   hashes the non-secret account and organization identifiers the CLI's own status command
 *   reports, and the operator may pin that value in the declaration. The raw identifiers are never
 *   stored, and a declared fingerprint is never presented as an observed one.
 *
 * Both parsers are strict and re-run on the way out of storage, so a tightened bound hides rows
 * already persisted. Raising a bound is safe.
 */
export const EXECUTOR_HARNESSES = ['claude-code', 'codex'] as const;
export type ExecutorHarness = (typeof EXECUTOR_HARNESSES)[number];
export const EXECUTOR_AUTHORIZATIONS = ['allowed', 'forbidden'] as const;
export type ExecutorAuthorization = (typeof EXECUTOR_AUTHORIZATIONS)[number];
export const EXECUTOR_SUBSCRIPTIONS = ['verified', 'api'] as const;
export type ExecutorSubscription = (typeof EXECUTOR_SUBSCRIPTIONS)[number];
export const EXECUTOR_CAPABILITIES = ['read-only-review'] as const;
export type ExecutorCapability = (typeof EXECUTOR_CAPABILITIES)[number];
export const EXECUTOR_QUALITIES = ['review-capable'] as const;
export type ExecutorQuality = (typeof EXECUTOR_QUALITIES)[number];
export const EXECUTOR_AUTH_STATES = ['logged-in', 'logged-out', 'unknown'] as const;
export type ExecutorAuthState = (typeof EXECUTOR_AUTH_STATES)[number];
export const EXECUTOR_OBSERVATION_OUTCOMES = ['observed', 'unavailable', 'timeout', 'invalid'] as const;
export type ExecutorObservationOutcome = (typeof EXECUTOR_OBSERVATION_OUTCOMES)[number];

export const EXECUTOR_BOUNDS = {
  /** `accountFingerprint`: lowercase hexadecimal characters of the truncated SHA-256 (ADR 0057). */
  accountFingerprintLength: ACCOUNT_FINGERPRINT_LENGTH,
  /** `alternateModels` per entry: further models of the same account, in preference order. */
  maxAlternateModels: 8,
  /** `authMethod`: the sign-in method word a CLI reports ("claude.ai", "console", "api-key"). */
  maxAuthMethod: 64,
  /** Entries accepted from `routing.executors[]`; later entries are reported, not read. */
  maxDeclarations: 64,
  /** Latest observations a reader returns (one per machine and harness is the realistic ceiling). */
  maxObservations: 64,
  /** `binaryPath`. */
  maxPath: 4096,
  /** Observations retained per machine and harness. */
  maxRetainedPerExecutor: 10,
  /** `accountScope`, `machineId`. */
  maxScope: 256,
  /** Declared targets per entry. */
  maxTargets: 32,
  /** `model`, `effort`, `projectLabel`, `version`, `authEvidence`. */
  maxText: 256,
} as const;

/** The cadence of the `executors.capabilities` source; freshness is judged against it. */
export const EXECUTOR_CAPABILITIES_CADENCE_MS = 15 * 60_000;

export type ExecutorDeclaredTarget =
  | { readonly kind: 'any-local-session' }
  | { readonly kind: 'project'; readonly projectLabel: string };

export interface ExecutorDeclaration {
  /**
   * The account the operator pins this route to: the fingerprint the engine observes for the
   * signed-in CLI (ADR 0057). Absent means none is pinned; while the CLI reports an identity, such
   * a route cannot be a real recommendation, because nothing ties the signed-in account to it.
   */
  readonly accountFingerprint?: string | undefined;
  /** The account suffix of the quota key (`claude:<accountScope>`), or the operator's name for the account. */
  readonly accountScope: string;
  /**
   * Further models of the same account the review may run with, after `model`, in preference
   * order; absent means none. They share the account's quota: one resource, never extra reserves.
   */
  readonly alternateModels?: readonly string[] | undefined;
  readonly authorization: ExecutorAuthorization;
  readonly capabilities: readonly ExecutorCapability[];
  /** Canonical ISO instant; the declaration is a dated statement, never a current observation. */
  readonly declaredAt: string;
  readonly effort: string | null;
  readonly harness: ExecutorHarness;
  readonly machineId: string;
  readonly model: string | null;
  readonly quality: ExecutorQuality;
  readonly subscription: ExecutorSubscription;
  readonly targets: readonly ExecutorDeclaredTarget[];
}

/** The documented shape of one `routing.executors[]` entry as the operator writes it. */
export interface ExecutorDeclarationInput {
  /** The fingerprint the Work view shows for the signed-in CLI; pins the route to that account. */
  readonly accountFingerprint?: string | undefined;
  readonly accountScope: string;
  /** Requires `model`: further models of the same account, in preference order. */
  readonly alternateModels?: readonly string[] | undefined;
  readonly authorization: ExecutorAuthorization;
  readonly capabilities: readonly ExecutorCapability[];
  readonly declaredAt: string;
  readonly effort?: string | null;
  readonly harness: ExecutorHarness;
  /** Defaults to this machine (`~/.config/ai-usage/machine.json`). */
  readonly machineId?: string;
  readonly model?: string | null;
  readonly quality: ExecutorQuality;
  readonly subscription: ExecutorSubscription;
  readonly targets: readonly ExecutorDeclaredTarget[];
}

/**
 * The `routing` section of the home config. Entries are `unknown` on purpose: one invalid entry is
 * reported by `parseExecutorDeclarations` and must not make the whole configuration unreadable.
 */
export interface RoutingConfig {
  readonly executors: readonly unknown[];
  /** Checkouts a launched review may run in (ADR 0053); entries are parsed by `parseReviewTargetDeclarations`. */
  readonly reviewTargets?: readonly unknown[];
}

export interface ExecutorDeclarationIssue {
  /** Config path such as `routing.executors[2].targets[0].kind`; never the offending value. */
  readonly path: string;
  readonly reason: string;
}

export interface ExecutorDeclarationParseResult {
  readonly declarations: readonly ExecutorDeclaration[];
  readonly issues: readonly ExecutorDeclarationIssue[];
}

export interface ParseExecutorDeclarationsOptions {
  /** This machine's identity; `null` when none is known, in which case `machineId` becomes required. */
  readonly defaultMachineId: string | null;
  readonly path?: string;
}

export interface ExecutorObservation {
  /**
   * The truncated SHA-256 of the account and organization identifiers the CLI's status command
   * reported (ADR 0057). Absent when it reported none, and for a harness that exposes none outside
   * a credential file. Never the identifiers themselves.
   */
  readonly accountFingerprint?: string | undefined;
  /** How the sign-in state was established, bounded and credential-free (for example "codex login status exit 0"). */
  readonly authEvidence: string;
  /**
   * The sign-in method as the CLI names it ("claude.ai", "console", "api-key"), or `null` when it
   * named none. An API-key method contradicts a declared subscription; see `work-routing.ts`.
   */
  readonly authMethod: string | null;
  readonly authState: ExecutorAuthState;
  readonly binaryPath: string | null;
  readonly harness: ExecutorHarness;
  readonly machineId: string;
  readonly observedAt: string;
  readonly outcome: ExecutorObservationOutcome;
  readonly version: string | null;
}

const DECLARATION_KEYS: ReadonlySet<string> = new Set([
  'accountFingerprint',
  'accountScope',
  'alternateModels',
  'authorization',
  'capabilities',
  'declaredAt',
  'effort',
  'harness',
  'machineId',
  'model',
  'quality',
  'subscription',
  'targets',
]);
const isOneOf = <const Values extends readonly string[]>(values: Values, value: unknown): value is Values[number] =>
  typeof value === 'string' && (values as readonly string[]).includes(value);

/** Any RFC 3339 date-time prefix; the full value is then validated by `normalizeIsoTimestamp`. */
const DATE_TIME_PREFIX_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/u;

// Reuses the repository's one definition of "renderable as text" (no C0/C1 control characters).
const isBoundedText = (value: unknown, maximum: number): value is string =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.length <= maximum &&
  isPrintableSkillObservationText(value);

const hasOnlyKeys = (record: Record<string, unknown>, keys: ReadonlySet<string>): string[] =>
  Object.keys(record).filter((key) => !keys.has(key));

export const isExecutorHarness = (value: unknown): value is ExecutorHarness => isOneOf(EXECUTOR_HARNESSES, value);

/**
 * What an executor harness is called, which CLI runs it, which provider and quota family it bills
 * against and how its sign-in is checked. A call site reads this table and never chooses between
 * the harnesses itself: a binary choice silently gives the second answer to a third harness, while
 * a harness missing here is a compile error.
 */
export interface ExecutorHarnessProfile {
  /** The CLI subcommand that reports the sign-in state without prompting. */
  readonly authStatusCommand: string;
  /** The CLI binary that runs the harness. */
  readonly command: string;
  /** The provider family: the first segment of its quota key and the harness key its sessions are collected under. */
  readonly family: 'claude' | 'codex';
  /** The CLI subcommand a person runs to sign the harness in. */
  readonly loginCommand: string;
  readonly provider: DelegationProvider;
}

export const EXECUTOR_HARNESS_PROFILES: Readonly<Record<ExecutorHarness, ExecutorHarnessProfile>> = {
  'claude-code': {
    authStatusCommand: 'auth status',
    command: 'claude',
    family: 'claude',
    loginCommand: 'auth login',
    provider: 'anthropic',
  },
  codex: {
    authStatusCommand: 'login status',
    command: 'codex',
    family: 'codex',
    loginCommand: 'login',
    provider: 'openai',
  },
};

/** The name a person reads for an executor harness, from the one harness label table. */
export const executorHarnessLabel = (harness: ExecutorHarness): string =>
  HARNESS_METADATA[EXECUTOR_HARNESS_PROFILES[harness].family].label;

/** The provider family a harness bills against; the first segment of its quota key. */
export const executorHarnessFamily = (harness: ExecutorHarness): 'claude' | 'codex' =>
  EXECUTOR_HARNESS_PROFILES[harness].family;

export const executorHarnessForFamily = (family: string): ExecutorHarness | null =>
  EXECUTOR_HARNESSES.find((harness) => EXECUTOR_HARNESS_PROFILES[harness].family === family) ?? null;

export const executorDeclarationKey = (
  declaration: Pick<ExecutorDeclaration, 'accountScope' | 'harness' | 'machineId'>,
): string => JSON.stringify([declaration.machineId, declaration.harness, declaration.accountScope]);

/**
 * The config section must be an object with an `executors` array and, optionally, a `reviewTargets`
 * array; entries of both are checked later by their own parsers.
 */
export const isRoutingConfigShape = (value: unknown): value is RoutingConfig =>
  isRecord(value) &&
  hasOnlyKeys(value, new Set(['executors', 'reviewTargets'])).length === 0 &&
  Array.isArray(value.executors) &&
  (value.reviewTargets === undefined || Array.isArray(value.reviewTargets));

const parseDeclaredAt = (value: unknown): string | null => {
  // Operators write this by hand, so any RFC 3339 date-time is accepted and stored canonically;
  // a bare date, a number or a relative word is not a declaration time.
  if (typeof value !== 'string' || !DATE_TIME_PREFIX_PATTERN.test(value)) {
    return null;
  }
  return normalizeIsoTimestamp(value);
};

const parseTarget = (
  value: unknown,
  path: string,
  issues: ExecutorDeclarationIssue[],
): ExecutorDeclaredTarget | null => {
  if (!isRecord(value)) {
    issues.push({ path, reason: 'must be an object with a kind' });
    return null;
  }
  if (value.kind === 'any-local-session') {
    const extra = hasOnlyKeys(value, new Set(['kind']));
    if (extra.length > 0) {
      issues.push({ path, reason: `unknown field(s): ${extra.join(', ')}` });
      return null;
    }
    return { kind: 'any-local-session' };
  }
  if (value.kind === 'project') {
    const extra = hasOnlyKeys(value, new Set(['kind', 'projectLabel']));
    if (extra.length > 0) {
      issues.push({ path, reason: `unknown field(s): ${extra.join(', ')}` });
      return null;
    }
    if (!isBoundedText(value.projectLabel, EXECUTOR_BOUNDS.maxText)) {
      issues.push({
        path: `${path}.projectLabel`,
        reason: `must be a non-empty string of at most ${EXECUTOR_BOUNDS.maxText} characters`,
      });
      return null;
    }
    return { kind: 'project', projectLabel: value.projectLabel };
  }
  issues.push({ path: `${path}.kind`, reason: "must be 'any-local-session' or 'project'" });
  return null;
};

const parseTargets = (
  value: unknown,
  path: string,
  issues: ExecutorDeclarationIssue[],
): ExecutorDeclaredTarget[] | null => {
  if (!Array.isArray(value) || value.length === 0) {
    issues.push({ path, reason: 'must be a non-empty array of targets' });
    return null;
  }
  if (value.length > EXECUTOR_BOUNDS.maxTargets) {
    issues.push({ path, reason: `must declare at most ${EXECUTOR_BOUNDS.maxTargets} targets` });
    return null;
  }
  const targets: ExecutorDeclaredTarget[] = [];
  for (const [index, entry] of value.entries()) {
    const target = parseTarget(entry, `${path}[${index}]`, issues);
    if (target) {
      targets.push(target);
    }
  }
  return targets.length === value.length ? targets : null;
};

const parseCapabilities = (
  value: unknown,
  path: string,
  issues: ExecutorDeclarationIssue[],
): ExecutorCapability[] | null => {
  if (!Array.isArray(value)) {
    issues.push({ path, reason: "must be an array of capabilities ('read-only-review')" });
    return null;
  }
  const capabilities: ExecutorCapability[] = [];
  for (const [index, entry] of value.entries()) {
    if (!isOneOf(EXECUTOR_CAPABILITIES, entry)) {
      issues.push({ path: `${path}[${index}]`, reason: "must be 'read-only-review'" });
      return null;
    }
    if (!capabilities.includes(entry)) {
      capabilities.push(entry);
    }
  }
  return capabilities;
};

const parseOptionalText = (
  value: unknown,
  path: string,
  issues: ExecutorDeclarationIssue[],
): { readonly ok: boolean; readonly value: string | null } => {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }
  if (!isBoundedText(value, EXECUTOR_BOUNDS.maxText)) {
    issues.push({ path, reason: `must be a non-empty string of at most ${EXECUTOR_BOUNDS.maxText} characters` });
    return { ok: false, value: null };
  }
  return { ok: true, value };
};

const parseAlternateModels = (
  value: unknown,
  model: string | null,
  path: string,
  issues: ExecutorDeclarationIssue[],
): readonly string[] => {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value) || value.length > EXECUTOR_BOUNDS.maxAlternateModels) {
    issues.push({ path, reason: `must be an array of at most ${EXECUTOR_BOUNDS.maxAlternateModels} model names` });
    return [];
  }
  if (value.length > 0 && model === null) {
    issues.push({ path, reason: 'requires model: alternates follow the preferred model' });
    return [];
  }
  const seen = new Set(model === null ? [] : [model.trim().toLowerCase()]);
  const models: string[] = [];
  for (const [index, entry] of value.entries()) {
    if (!isBoundedText(entry, EXECUTOR_BOUNDS.maxText)) {
      issues.push({
        path: `${path}[${index}]`,
        reason: `must be a non-empty string of at most ${EXECUTOR_BOUNDS.maxText} characters`,
      });
      return [];
    }
    const normalized = entry.trim().toLowerCase();
    if (seen.has(normalized)) {
      issues.push({ path: `${path}[${index}]`, reason: 'repeats model or an earlier alternate' });
      return [];
    }
    seen.add(normalized);
    models.push(entry);
  }
  return models;
};

const parseDeclaration = (
  value: unknown,
  path: string,
  defaultMachineId: string | null,
  issues: ExecutorDeclarationIssue[],
): ExecutorDeclaration | null => {
  if (!isRecord(value)) {
    issues.push({ path, reason: 'must be an object' });
    return null;
  }
  const before = issues.length;
  const extra = hasOnlyKeys(value, DECLARATION_KEYS);
  if (extra.length > 0) {
    issues.push({ path, reason: `unknown field(s): ${extra.join(', ')}` });
  }
  if (!isExecutorHarness(value.harness)) {
    issues.push({ path: `${path}.harness`, reason: "must be 'claude-code' or 'codex'" });
  }
  if (!isBoundedText(value.accountScope, EXECUTOR_BOUNDS.maxScope)) {
    issues.push({
      path: `${path}.accountScope`,
      reason: `must be a non-empty string of at most ${EXECUTOR_BOUNDS.maxScope} characters`,
    });
  }
  let machineId: string | null = null;
  if (value.machineId === undefined) {
    machineId = defaultMachineId;
    if (machineId === null) {
      issues.push({ path: `${path}.machineId`, reason: 'is required because no local machine identity is known' });
    }
  } else if (isBoundedText(value.machineId, EXECUTOR_BOUNDS.maxScope)) {
    machineId = value.machineId;
  } else {
    issues.push({
      path: `${path}.machineId`,
      reason: `must be a non-empty string of at most ${EXECUTOR_BOUNDS.maxScope} characters`,
    });
  }
  if (!isOneOf(EXECUTOR_AUTHORIZATIONS, value.authorization)) {
    issues.push({ path: `${path}.authorization`, reason: "must be 'allowed' or 'forbidden'" });
  }
  const targets = parseTargets(value.targets, `${path}.targets`, issues);
  if (!isOneOf(EXECUTOR_SUBSCRIPTIONS, value.subscription)) {
    issues.push({ path: `${path}.subscription`, reason: "must be 'verified' or 'api'" });
  }
  const capabilities = parseCapabilities(value.capabilities, `${path}.capabilities`, issues);
  if (!isOneOf(EXECUTOR_QUALITIES, value.quality)) {
    issues.push({ path: `${path}.quality`, reason: "must be 'review-capable'" });
  }
  const model = parseOptionalText(value.model, `${path}.model`, issues);
  const alternateModels = parseAlternateModels(value.alternateModels, model.value, `${path}.alternateModels`, issues);
  const effort = parseOptionalText(value.effort, `${path}.effort`, issues);
  if (value.accountFingerprint !== undefined && !isExecutorAccountFingerprint(value.accountFingerprint)) {
    issues.push({
      path: `${path}.accountFingerprint`,
      reason: `must be the ${EXECUTOR_BOUNDS.accountFingerprintLength}-character lowercase hexadecimal fingerprint the Work view shows`,
    });
  }
  const declaredAt = parseDeclaredAt(value.declaredAt);
  if (declaredAt === null) {
    issues.push({ path: `${path}.declaredAt`, reason: 'is required and must be an RFC 3339 date-time' });
  }
  if (
    issues.length > before ||
    !isExecutorHarness(value.harness) ||
    typeof value.accountScope !== 'string' ||
    machineId === null ||
    !isOneOf(EXECUTOR_AUTHORIZATIONS, value.authorization) ||
    targets === null ||
    !isOneOf(EXECUTOR_SUBSCRIPTIONS, value.subscription) ||
    capabilities === null ||
    !isOneOf(EXECUTOR_QUALITIES, value.quality) ||
    declaredAt === null
  ) {
    return null;
  }
  return {
    ...(isExecutorAccountFingerprint(value.accountFingerprint) ? { accountFingerprint: value.accountFingerprint } : {}),
    accountScope: value.accountScope,
    ...(alternateModels.length > 0 ? { alternateModels } : {}),
    authorization: value.authorization,
    capabilities,
    declaredAt,
    effort: effort.value,
    harness: value.harness,
    machineId,
    model: model.value,
    quality: value.quality,
    subscription: value.subscription,
    targets,
  };
};

/**
 * Strict per-entry parsing of `routing.executors[]`. An invalid entry is reported with its config
 * path and reason and does not invalidate its neighbours; duplicates of one (machine, harness,
 * account) keep the first entry and report the rest.
 */
export const parseExecutorDeclarations = (
  value: unknown,
  options: ParseExecutorDeclarationsOptions,
): ExecutorDeclarationParseResult => {
  const path = options.path ?? 'routing';
  if (value === undefined) {
    return { declarations: [], issues: [] };
  }
  if (!isRoutingConfigShape(value)) {
    return {
      declarations: [],
      issues: [{ path, reason: 'must be an object with an executors array and an optional reviewTargets array' }],
    };
  }
  const issues: ExecutorDeclarationIssue[] = [];
  const declarations: ExecutorDeclaration[] = [];
  const seen = new Map<string, number>();
  for (const [index, entry] of value.executors.entries()) {
    const entryPath = `${path}.executors[${index}]`;
    if (index >= EXECUTOR_BOUNDS.maxDeclarations) {
      issues.push({ path: entryPath, reason: `exceeds the ${EXECUTOR_BOUNDS.maxDeclarations}-entry bound; ignored` });
      continue;
    }
    const declaration = parseDeclaration(entry, entryPath, options.defaultMachineId, issues);
    if (!declaration) {
      continue;
    }
    const key = executorDeclarationKey(declaration);
    const previous = seen.get(key);
    if (previous !== undefined) {
      issues.push({
        path: entryPath,
        reason: `duplicates executors[${previous}] (same machineId, harness and accountScope); ignored`,
      });
      continue;
    }
    seen.set(key, index);
    declarations.push(declaration);
  }
  return { declarations, issues };
};

const API_KEY_AUTH_METHODS: ReadonlySet<string> = new Set(['api-key', 'apikey', 'console']);

/**
 * Whether a sign-in method word means the CLI bills an API key rather than a subscription: the
 * known words, or any method naming the API. `null` (no method reported) means nothing.
 */
export const executorAuthMethodIndicatesApiKey = (authMethod: string | null): boolean => {
  if (typeof authMethod !== 'string') {
    return false;
  }
  const method = authMethod.trim().toLowerCase();
  return API_KEY_AUTH_METHODS.has(method) || method.includes('api');
};

// The stored-fact schema of an executor observation (plan 148 packet E2, decision 6): a yes/no guard
// (`storedGuard`: unknown keys refused) that accepts exactly what the hand guard it replaced accepted, pinned by
// `quota-executor-context-characterization.test.ts`; the parser then builds its result from the original values,
// with the instant normalization it always applied. The guard read its object with `Object.keys`, so a symbol
// key is let through by a symbol rest record.

const ExecutorText = (maximum: number) =>
  Schema.String.check(
    Schema.makeFilter((value: string) => isBoundedText(value, maximum), {
      expected: `a non-blank printable string of at most ${maximum} characters`,
    }),
  );

const ExecutorObservationSchema = Schema.StructWithRest(
  Schema.Struct({
    // Rows and collectors from before ADR 0057 carry no fingerprint; absent and null both mean none.
    accountFingerprint: Schema.optional(
      Schema.NullOr(
        Schema.String.check(Schema.makeFilter(isExecutorAccountFingerprint, { expected: 'an account fingerprint' })),
      ),
    ),
    authEvidence: ExecutorText(EXECUTOR_BOUNDS.maxText),
    // Rows and collectors from before the field carry no `authMethod`; absent reads as null.
    authMethod: Schema.optional(Schema.NullOr(ExecutorText(EXECUTOR_BOUNDS.maxAuthMethod))),
    authState: Schema.Literals(EXECUTOR_AUTH_STATES),
    binaryPath: Schema.NullOr(ExecutorText(EXECUTOR_BOUNDS.maxPath)),
    harness: Schema.Literals(EXECUTOR_HARNESSES),
    machineId: ExecutorText(EXECUTOR_BOUNDS.maxScope),
    observedAt: Schema.String.check(
      Schema.makeFilter((value: string) => normalizeIsoTimestamp(value) !== null, { expected: 'a readable instant' }),
    ),
    outcome: Schema.Literals(EXECUTOR_OBSERVATION_OUTCOMES),
    version: Schema.NullOr(ExecutorText(EXECUTOR_BOUNDS.maxText)),
  }),
  [Schema.Record(Schema.Symbol, Schema.Unknown)],
);

const isStoredExecutorObservation = storedGuard(ExecutorObservationSchema);

/** Strict re-validation of one stored or collected executor observation. */
export const parseExecutorObservation = (value: unknown): ExecutorObservation | null => {
  if (!isStoredExecutorObservation(value)) {
    return null;
  }
  const observedAt = normalizeIsoTimestamp(value.observedAt);
  if (observedAt === null) {
    throw new TypeError('An executor observation instant the schema accepted does not read');
  }
  const authMethod = value.authMethod ?? null;
  const accountFingerprint = value.accountFingerprint ?? null;
  return {
    ...(accountFingerprint === null ? {} : { accountFingerprint }),
    authEvidence: value.authEvidence,
    authMethod,
    authState: value.authState,
    binaryPath: value.binaryPath,
    harness: value.harness,
    machineId: value.machineId,
    observedAt,
    outcome: value.outcome,
    version: value.version,
  };
};
