// biome-ignore-all lint/style/noExcessiveLinesPerFile: legacy, plan 127
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import { isRecord } from './datasets';
import type {
  DelegationAppliedRule,
  DelegationCheckoutFacts,
  DelegationConfig,
  DelegationConfigIssue,
  DelegationDefaults,
  DelegationFact,
  DelegationModelEntry,
  DelegationPreferences,
  DelegationRequirements,
  DelegationRouteAnnotation,
  DelegationRouteRequirements,
  DelegationRouteSelector,
  DelegationRule,
  DelegationRuleMatch,
} from './delegation-contracts';
import { acceptedBy, BoundedList, BoundedText, canonicalJson, sha256Hex } from './delegation-request';
import {
  DELEGATION_CONTEXTS,
  DELEGATION_EXECUTOR_HARNESSES,
  DELEGATION_IDENTITY_EVIDENCE,
  DELEGATION_PROVIDERS,
  DELEGATION_RULE_EFFECTS,
  DELEGATION_TASK_CATEGORIES,
  type DelegationContext,
  type DelegationExecutorHarness,
  type DelegationIdentityEvidence,
  type DelegationProvider,
  type DelegationRouteBlocker,
} from './delegation-vocabulary';
import { normalizeIsoTimestamp } from './provider-status';
import { decodeOwned } from './schema-boundary';
import { normalizeCheckoutPath } from './work-attempts';

/**
 * The operator's delegation policy: the home `delegation` config section parsed tolerantly (one
 * bad entry never hides its neighbours), the rules evaluated against a checkout's facts, and the
 * policy applied to one route. Rules fail closed: a condition whose fact is unknown is assumed to
 * hold and reported as an assumption. Preferences order and annotate; they never re-admit.
 */

export const DELEGATION_CONFIG_BOUNDS = {
  maxListEntries: 16,
  /** `description`, `note`. */
  maxLongText: 500,
  maxModels: 64,
  /** Largest reset horizon a preference may name, in minutes (one week). */
  maxNearResetMinutes: 7 * 24 * 60,
  maxRoutes: 64,
  maxRules: 64,
  /** `accountScope`, `machineId`, `label`, `nativeId`, `alias`, `resolvedVersion`, match values. */
  maxText: 256,
  range: {
    maxAttempts: { max: 5, min: 1 },
    maxConcurrent: { max: 8, min: 1 },
    qualificationTtlSeconds: { max: 3600, min: 60 },
    reservePercent: { max: 90, min: 0 },
  },
} as const;

export const DELEGATION_RULE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u;

export const DEFAULT_DELEGATION_DEFAULTS: DelegationDefaults = {
  identityEvidence: 'declared',
  maxAttempts: 2,
  maxConcurrentPerPool: 1,
  qualificationTtlSeconds: 600,
  reservePercent: 20,
};

export const EMPTY_DELEGATION_PREFERENCES: DelegationPreferences = {
  harnesses: [],
  models: [],
  nearResetMinutes: null,
};

/** What an absent `delegation` section means: every default, no route, no rule, no catalog. */
export const DEFAULT_DELEGATION_CONFIG: DelegationConfig = {
  defaults: DEFAULT_DELEGATION_DEFAULTS,
  models: [],
  preferences: EMPTY_DELEGATION_PREFERENCES,
  routes: [],
  rules: [],
};

export interface ParseDelegationConfigOptions {
  /** This machine's identity; `null` when none is known, in which case a route's `machineId` is required. */
  readonly defaultMachineId: string | null;
  readonly path?: string;
}

export interface DelegationConfigParseResult {
  readonly config: DelegationConfig;
  readonly issues: readonly DelegationConfigIssue[];
}

const DEFAULTS_KEYS: ReadonlySet<string> = new Set([
  'identityEvidence',
  'maxAttempts',
  'maxConcurrentPerPool',
  'qualificationTtlSeconds',
  'reservePercent',
]);
const ROUTE_KEYS: ReadonlySet<string> = new Set([
  'accountScope',
  'context',
  'harness',
  'label',
  'machineId',
  'maxConcurrent',
  'reservePercent',
]);
const RULE_KEYS: ReadonlySet<string> = new Set(['description', 'effect', 'id', 'match', 'require', 'routes']);
const MATCH_KEYS: ReadonlySet<string> = new Set([
  'checkoutPath',
  'gitAuthorEmail',
  'githubAccount',
  'githubOwner',
  'repository',
]);
const SELECTOR_KEYS: ReadonlySet<string> = new Set(['accountScopes', 'contexts', 'harnesses', 'providers']);
const REQUIRE_KEYS: ReadonlySet<string> = new Set([
  'identityEvidence',
  'maxAttempts',
  'maxConcurrent',
  'reservePercent',
]);
const PREFERENCES_KEYS: ReadonlySet<string> = new Set(['harnesses', 'models', 'nearResetMinutes']);
const MODEL_KEYS: ReadonlySet<string> = new Set([
  'alias',
  'declaredAt',
  'discouragedFor',
  'harnesses',
  'id',
  'nativeId',
  'note',
  'provider',
  'recommendedFor',
  'resolvedVersion',
]);
/** `owner/name`: two non-blank segments without whitespace or further slashes. */
const REPOSITORY_PATTERN = /^[^\s/]+\/[^\s/]+$/u;
const DATE_TIME_PREFIX_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/u;

const isOneOf = <const Values extends readonly string[]>(values: Values, value: unknown): value is Values[number] =>
  typeof value === 'string' && (values as readonly string[]).includes(value);

const textReason = (maximum: number): string => `must be a non-empty string of at most ${maximum} characters`;

const unknownKeys = (record: Record<string, unknown>, keys: ReadonlySet<string>): string[] =>
  Object.keys(record).filter((key) => !keys.has(key));

const quoted = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

/** Any object that is not an array, whatever its prototype: a section or an entry before its keys are read. */
const ObjectValue = Schema.declare(isRecord);

/**
 * The section's shape, decoded with unknown keys refused: the known sections only, arrays where lists are
 * expected and objects where maps are. Entries are checked later by `parseDelegationConfig`.
 */
const DelegationConfigShapeSchema = Schema.Struct({
  defaults: Schema.optional(ObjectValue),
  models: Schema.optional(Schema.Array(Schema.Unknown)),
  preferences: Schema.optional(ObjectValue),
  routes: Schema.optional(Schema.Array(Schema.Unknown)),
  rules: Schema.optional(Schema.Array(Schema.Unknown)),
});
const isConfigShape = acceptedBy(DelegationConfigShapeSchema);

/**
 * The section's shape: an object whose keys are the known sections, with arrays where lists are
 * expected and objects where maps are. Entries are checked later by `parseDelegationConfig`.
 */
export const isDelegationConfigShape = (value: unknown): boolean => isConfigShape(value);

type Issues = DelegationConfigIssue[];

const ShortText = BoundedText(DELEGATION_CONFIG_BOUNDS.maxText);
const isShortText = acceptedBy(ShortText);
const LongText = BoundedText(DELEGATION_CONFIG_BOUNDS.maxLongText);
/** Absent and `null` both mean "not given". */
const OptionalText = (text: typeof ShortText) => Schema.optional(Schema.NullOr(text));

const Integer = (range: { readonly max: number; readonly min: number }) =>
  Schema.Number.check(Schema.isInt(), Schema.isBetween({ maximum: range.max, minimum: range.min }));
const RANGES = DELEGATION_CONFIG_BOUNDS.range;
const MaxAttempts = Integer(RANGES.maxAttempts);
const MaxConcurrent = Integer(RANGES.maxConcurrent);
const QualificationTtlSeconds = Integer(RANGES.qualificationTtlSeconds);
const Percent = Schema.Finite.check(
  Schema.isBetween({ maximum: RANGES.reservePercent.max, minimum: RANGES.reservePercent.min }),
);
const isPercent = acceptedBy(Percent);
const NearResetMinutes = Schema.Finite.check(
  Schema.isBetween({ exclusiveMinimum: true, maximum: DELEGATION_CONFIG_BOUNDS.maxNearResetMinutes, minimum: 0 }),
);
const isNearResetMinutes = acceptedBy(NearResetMinutes);
const IdentityEvidence = Schema.Literals(DELEGATION_IDENTITY_EVIDENCE);
const isIdentityEvidence = acceptedBy(IdentityEvidence);
const RuleId = Schema.String.check(Schema.isPattern(DELEGATION_RULE_ID_PATTERN));
const isRuleId = acceptedBy(RuleId);

const Harness = Schema.Literals(DELEGATION_EXECUTOR_HARNESSES);
const Context = Schema.Literals(DELEGATION_CONTEXTS);
const Provider = Schema.Literals(DELEGATION_PROVIDERS);
const Category = Schema.Literals(DELEGATION_TASK_CATEGORIES);
const isHarness = acceptedBy(Harness);
const isContext = acceptedBy(Context);
const isProvider = acceptedBy(Provider);
const isCategory = acceptedBy(Category);

/** A canonical checkout path prefix: absolute, without `.` or `..` segments (normalized when read). */
const CheckoutPrefix = Schema.String.check(Schema.makeFilter((value: string) => normalizeCheckoutPath(value) !== null));
const isCheckoutPrefix = acceptedBy(CheckoutPrefix);
const Repository = ShortText.check(Schema.isPattern(REPOSITORY_PATTERN));
const isRepository = acceptedBy(Repository);
const parseDeclaredAt = (value: unknown): string | null =>
  typeof value === 'string' && DATE_TIME_PREFIX_PATTERN.test(value) ? normalizeIsoTimestamp(value) : null;

/** A date-time from its first minute on, read as a canonical instant. */
const DeclaredAt = Schema.String.check(Schema.makeFilter((value: string) => parseDeclaredAt(value) !== null));

/** A list of at most `maxListEntries`, judged before any entry; repeated entries are kept once, in order. */
const List = <Entry extends Schema.Top>(entry: Entry) => BoundedList(entry, DELEGATION_CONFIG_BOUNDS.maxListEntries);

const distinct = <Value>(values: readonly Value[] | undefined): Value[] => [...new Set(values ?? [])];

const checkInteger = (
  value: unknown,
  path: string,
  range: { readonly max: number; readonly min: number },
  isValid: (value: unknown) => boolean,
  issues: Issues,
): void => {
  if (value !== undefined && !isValid(value)) {
    issues.push({ path, reason: `must be an integer between ${range.min} and ${range.max}` });
  }
};
const isMaxAttempts = acceptedBy(MaxAttempts);
const isMaxConcurrent = acceptedBy(MaxConcurrent);
const isQualificationTtlSeconds = acceptedBy(QualificationTtlSeconds);

const checkPercent = (value: unknown, path: string, issues: Issues): void => {
  if (value !== undefined && !isPercent(value)) {
    const { max, min } = RANGES.reservePercent;
    issues.push({ path, reason: `must be a number between ${min} and ${max}` });
  }
};

const checkIdentityEvidence = (value: unknown, path: string, issues: Issues): void => {
  if (value !== undefined && !isIdentityEvidence(value)) {
    issues.push({ path, reason: `must be ${quoted(DELEGATION_IDENTITY_EVIDENCE)}` });
  }
};

const isLongText = acceptedBy(LongText);

/** Absent and `null` are fine; anything else must be a bounded text (`maxText`, or `maxLongText` when `long`). */
const checkOptionalText = (value: unknown, path: string, long: boolean, issues: Issues): void => {
  if (value !== undefined && value !== null && !(long ? isLongText(value) : isShortText(value))) {
    issues.push({
      path,
      reason: textReason(long ? DELEGATION_CONFIG_BOUNDS.maxLongText : DELEGATION_CONFIG_BOUNDS.maxText),
    });
  }
};

/** A bounded list; the length is judged before any element, and only the first refused one is located. */
const checkList = (
  value: unknown,
  path: string,
  issues: Issues,
  accept: (entry: unknown) => boolean,
  reason: string,
): boolean => {
  if (value === undefined) {
    return true;
  }
  if (!Array.isArray(value)) {
    issues.push({ path, reason: 'must be an array' });
    return false;
  }
  if (value.length > DELEGATION_CONFIG_BOUNDS.maxListEntries) {
    issues.push({ path, reason: `must list at most ${DELEGATION_CONFIG_BOUNDS.maxListEntries} entries` });
    return false;
  }
  for (const [index, entry] of value.entries()) {
    if (!accept(entry)) {
      issues.push({ path: `${path}[${index}]`, reason });
      return false;
    }
  }
  return true;
};

const HARNESS_REASON = `must be ${quoted(DELEGATION_EXECUTOR_HARNESSES)}`;
const CONTEXT_REASON = `must be ${quoted(DELEGATION_CONTEXTS)}`;
const PROVIDER_REASON = `must be ${quoted(DELEGATION_PROVIDERS)}`;
const CATEGORY_REASON = `must be ${quoted(DELEGATION_TASK_CATEGORIES)}`;
const SHORT_TEXT_REASON = textReason(DELEGATION_CONFIG_BOUNDS.maxText);
const RULE_ID_REASON = 'must match ^[a-z0-9][a-z0-9-]{0,63}$';

/** Each default field on its own: an invalid one is reported and keeps its default. */
const parseDefaults = (value: unknown, path: string, issues: Issues): DelegationDefaults => {
  if (value === undefined) {
    return DEFAULT_DELEGATION_DEFAULTS;
  }
  if (!isRecord(value)) {
    issues.push({ path, reason: 'must be an object' });
    return DEFAULT_DELEGATION_DEFAULTS;
  }
  const extra = unknownKeys(value, DEFAULTS_KEYS);
  if (extra.length > 0) {
    issues.push({ path, reason: `unknown field(s): ${extra.join(', ')}` });
  }
  checkIdentityEvidence(value.identityEvidence, `${path}.identityEvidence`, issues);
  checkInteger(value.maxAttempts, `${path}.maxAttempts`, RANGES.maxAttempts, isMaxAttempts, issues);
  checkInteger(
    value.maxConcurrentPerPool,
    `${path}.maxConcurrentPerPool`,
    RANGES.maxConcurrent,
    isMaxConcurrent,
    issues,
  );
  checkInteger(
    value.qualificationTtlSeconds,
    `${path}.qualificationTtlSeconds`,
    RANGES.qualificationTtlSeconds,
    isQualificationTtlSeconds,
    issues,
  );
  checkPercent(value.reservePercent, `${path}.reservePercent`, issues);
  const { identityEvidence, maxAttempts, maxConcurrentPerPool, qualificationTtlSeconds, reservePercent } = value;
  return {
    identityEvidence: isIdentityEvidence(identityEvidence)
      ? identityEvidence
      : DEFAULT_DELEGATION_DEFAULTS.identityEvidence,
    maxAttempts: isMaxAttempts(maxAttempts) ? maxAttempts : DEFAULT_DELEGATION_DEFAULTS.maxAttempts,
    maxConcurrentPerPool: isMaxConcurrent(maxConcurrentPerPool)
      ? maxConcurrentPerPool
      : DEFAULT_DELEGATION_DEFAULTS.maxConcurrentPerPool,
    qualificationTtlSeconds: isQualificationTtlSeconds(qualificationTtlSeconds)
      ? qualificationTtlSeconds
      : DEFAULT_DELEGATION_DEFAULTS.qualificationTtlSeconds,
    reservePercent: isPercent(reservePercent) ? reservePercent : DEFAULT_DELEGATION_DEFAULTS.reservePercent,
  };
};

/** One route annotation, decoded with unknown keys refused; its machine id may default to this machine's. */
const RouteEntrySchema = Schema.Struct({
  accountScope: ShortText,
  context: Context,
  harness: Harness,
  label: OptionalText(ShortText),
  machineId: Schema.optional(ShortText),
  maxConcurrent: Schema.optional(MaxConcurrent),
  reservePercent: Schema.optional(Percent),
});
const decodeRouteEntry = decodeOwned(RouteEntrySchema);

const parseRoute = (
  value: unknown,
  path: string,
  defaultMachineId: string | null,
  issues: Issues,
): DelegationRouteAnnotation | null => {
  if (!isRecord(value)) {
    issues.push({ path, reason: 'must be an object' });
    return null;
  }
  const before = issues.length;
  const extra = unknownKeys(value, ROUTE_KEYS);
  if (extra.length > 0) {
    issues.push({ path, reason: `unknown field(s): ${extra.join(', ')}` });
  }
  if (!isHarness(value.harness)) {
    issues.push({ path: `${path}.harness`, reason: HARNESS_REASON });
  }
  if (!isShortText(value.accountScope)) {
    issues.push({ path: `${path}.accountScope`, reason: SHORT_TEXT_REASON });
  }
  if (!isContext(value.context)) {
    issues.push({ path: `${path}.context`, reason: CONTEXT_REASON });
  }
  if (value.machineId === undefined) {
    if (defaultMachineId === null) {
      issues.push({ path: `${path}.machineId`, reason: 'is required because no local machine identity is known' });
    }
  } else if (!isShortText(value.machineId)) {
    issues.push({ path: `${path}.machineId`, reason: SHORT_TEXT_REASON });
  }
  checkOptionalText(value.label, `${path}.label`, false, issues);
  checkPercent(value.reservePercent, `${path}.reservePercent`, issues);
  checkInteger(value.maxConcurrent, `${path}.maxConcurrent`, RANGES.maxConcurrent, isMaxConcurrent, issues);
  const decoded = decodeRouteEntry(value);
  const machineId = Result.isSuccess(decoded) ? (decoded.success.machineId ?? defaultMachineId) : null;
  if (issues.length > before || Result.isFailure(decoded) || machineId === null) {
    return null;
  }
  const route = decoded.success;
  return {
    accountScope: route.accountScope,
    context: route.context,
    harness: route.harness,
    ...(route.label === undefined || route.label === null ? {} : { label: route.label }),
    machineId,
    ...(route.maxConcurrent === undefined ? {} : { maxConcurrent: route.maxConcurrent }),
    ...(route.reservePercent === undefined ? {} : { reservePercent: route.reservePercent }),
  };
};

const MatchSchema = Schema.Struct({
  checkoutPath: Schema.optional(CheckoutPrefix),
  gitAuthorEmail: Schema.optional(ShortText),
  githubAccount: Schema.optional(ShortText),
  githubOwner: Schema.optional(ShortText),
  repository: Schema.optional(Repository),
});

const checkMatch = (value: unknown, path: string, issues: Issues): void => {
  if (value === undefined) {
    return;
  }
  if (!isRecord(value)) {
    issues.push({ path, reason: 'must be an object of match conditions' });
    return;
  }
  const extra = unknownKeys(value, MATCH_KEYS);
  if (extra.length > 0) {
    issues.push({ path, reason: `unknown field(s): ${extra.join(', ')}` });
    return;
  }
  if (value.checkoutPath !== undefined && !isCheckoutPrefix(value.checkoutPath)) {
    issues.push({ path: `${path}.checkoutPath`, reason: 'must be an absolute path without . or .. segments' });
  }
  if (value.repository !== undefined && !isRepository(value.repository)) {
    issues.push({ path: `${path}.repository`, reason: "must be 'owner/name'" });
  }
  for (const key of ['gitAuthorEmail', 'githubAccount', 'githubOwner'] as const) {
    if (value[key] !== undefined && !isShortText(value[key])) {
      issues.push({ path: `${path}.${key}`, reason: SHORT_TEXT_REASON });
    }
  }
};

/** The match conditions given, in a fixed order; the checkout path prefix normalized. */
const matchOf = (match: typeof MatchSchema.Type | undefined): DelegationRuleMatch => {
  if (match === undefined) {
    return {};
  }
  const kept: { -readonly [Key in keyof DelegationRuleMatch]?: string } = {};
  const checkoutPath = match.checkoutPath === undefined ? null : normalizeCheckoutPath(match.checkoutPath);
  if (checkoutPath !== null) {
    kept.checkoutPath = checkoutPath;
  }
  if (match.repository !== undefined) {
    kept.repository = match.repository;
  }
  for (const key of ['gitAuthorEmail', 'githubAccount', 'githubOwner'] as const) {
    const condition = match[key];
    if (condition !== undefined) {
      kept[key] = condition;
    }
  }
  return kept;
};

const SelectorSchema = Schema.Struct({
  accountScopes: Schema.optional(List(ShortText)),
  contexts: Schema.optional(List(Context)),
  harnesses: Schema.optional(List(Harness)),
  providers: Schema.optional(List(Provider)),
});

const checkSelector = (value: unknown, path: string, issues: Issues): void => {
  if (value === undefined) {
    return;
  }
  if (!isRecord(value)) {
    issues.push({ path, reason: 'must be an object of route selectors' });
    return;
  }
  const extra = unknownKeys(value, SELECTOR_KEYS);
  if (extra.length > 0) {
    issues.push({ path, reason: `unknown field(s): ${extra.join(', ')}` });
    return;
  }
  checkList(value.contexts, `${path}.contexts`, issues, isContext, CONTEXT_REASON);
  checkList(value.harnesses, `${path}.harnesses`, issues, isHarness, HARNESS_REASON);
  checkList(value.accountScopes, `${path}.accountScopes`, issues, isShortText, SHORT_TEXT_REASON);
  checkList(value.providers, `${path}.providers`, issues, isProvider, PROVIDER_REASON);
};

/** The selector dimensions given, in a fixed order, each list without repeats. */
const selectorOf = (selector: typeof SelectorSchema.Type): DelegationRouteSelector => ({
  ...(selector.accountScopes === undefined ? {} : { accountScopes: distinct(selector.accountScopes) }),
  ...(selector.contexts === undefined ? {} : { contexts: distinct(selector.contexts) }),
  ...(selector.harnesses === undefined ? {} : { harnesses: distinct(selector.harnesses) }),
  ...(selector.providers === undefined ? {} : { providers: distinct(selector.providers) }),
});

/** Requirements of a `require` rule: at least one of them given. */
const RequirementsSchema = Schema.Struct({
  identityEvidence: Schema.optional(IdentityEvidence),
  maxAttempts: Schema.optional(MaxAttempts),
  maxConcurrent: Schema.optional(MaxConcurrent),
  reservePercent: Schema.optional(Percent),
}).check(
  Schema.makeFilter(
    (requirements) =>
      requirements.identityEvidence !== undefined ||
      requirements.maxAttempts !== undefined ||
      requirements.maxConcurrent !== undefined ||
      requirements.reservePercent !== undefined,
  ),
);

/** Whether the requirements are given (absent: `false`); every issue is located on the way. */
const checkRequirements = (value: unknown, path: string, issues: Issues): boolean => {
  if (value === undefined) {
    return false;
  }
  if (!isRecord(value)) {
    issues.push({ path, reason: 'must be an object of requirements' });
    return true;
  }
  const extra = unknownKeys(value, REQUIRE_KEYS);
  if (extra.length > 0) {
    issues.push({ path, reason: `unknown field(s): ${extra.join(', ')}` });
    return true;
  }
  const before = issues.length;
  checkIdentityEvidence(value.identityEvidence, `${path}.identityEvidence`, issues);
  checkPercent(value.reservePercent, `${path}.reservePercent`, issues);
  checkInteger(value.maxConcurrent, `${path}.maxConcurrent`, RANGES.maxConcurrent, isMaxConcurrent, issues);
  checkInteger(value.maxAttempts, `${path}.maxAttempts`, RANGES.maxAttempts, isMaxAttempts, issues);
  if (
    issues.length === before &&
    value.identityEvidence === undefined &&
    value.reservePercent === undefined &&
    value.maxConcurrent === undefined &&
    value.maxAttempts === undefined
  ) {
    issues.push({
      path,
      reason: 'must require at least one of identityEvidence, reservePercent, maxConcurrent, maxAttempts',
    });
  }
  return true;
};

/** The requirements given, in the order the policy applies them. */
const requirementsOf = (requirements: typeof RequirementsSchema.Type): DelegationRequirements => ({
  ...(requirements.identityEvidence === undefined ? {} : { identityEvidence: requirements.identityEvidence }),
  ...(requirements.reservePercent === undefined ? {} : { reservePercent: requirements.reservePercent }),
  ...(requirements.maxConcurrent === undefined ? {} : { maxConcurrent: requirements.maxConcurrent }),
  ...(requirements.maxAttempts === undefined ? {} : { maxAttempts: requirements.maxAttempts }),
});

/** One rule, decoded with unknown keys refused: requirements exactly on a `require` rule. */
const RuleEntrySchema = Schema.Struct({
  description: OptionalText(LongText),
  effect: Schema.Literals(DELEGATION_RULE_EFFECTS),
  id: RuleId,
  match: Schema.optional(MatchSchema),
  require: Schema.optional(RequirementsSchema),
  routes: Schema.optional(SelectorSchema),
}).check(Schema.makeFilter((rule) => (rule.effect === 'require') === (rule.require !== undefined)));
const decodeRuleEntry = decodeOwned(RuleEntrySchema);

const parseRule = (value: unknown, path: string, issues: Issues): DelegationRule | null => {
  if (!isRecord(value)) {
    issues.push({ path, reason: 'must be an object' });
    return null;
  }
  const before = issues.length;
  const extra = unknownKeys(value, RULE_KEYS);
  if (extra.length > 0) {
    issues.push({ path, reason: `unknown field(s): ${extra.join(', ')}` });
  }
  if (!isRuleId(value.id)) {
    issues.push({ path: `${path}.id`, reason: RULE_ID_REASON });
  }
  if (!isOneOf(DELEGATION_RULE_EFFECTS, value.effect)) {
    issues.push({ path: `${path}.effect`, reason: `must be ${quoted(DELEGATION_RULE_EFFECTS)}` });
  }
  checkOptionalText(value.description, `${path}.description`, true, issues);
  checkMatch(value.match, `${path}.match`, issues);
  checkSelector(value.routes, `${path}.routes`, issues);
  const required = checkRequirements(value.require, `${path}.require`, issues);
  if (value.effect === 'require' && !required) {
    issues.push({ path: `${path}.require`, reason: "is required for a 'require' rule" });
  } else if (value.effect !== 'require' && isOneOf(DELEGATION_RULE_EFFECTS, value.effect) && required) {
    issues.push({ path: `${path}.require`, reason: "is only read on a 'require' rule" });
  }
  const decoded = decodeRuleEntry(value);
  if (issues.length > before || Result.isFailure(decoded)) {
    return null;
  }
  const rule = decoded.success;
  return {
    ...(rule.description === undefined || rule.description === null ? {} : { description: rule.description }),
    effect: rule.effect,
    id: rule.id,
    match: matchOf(rule.match),
    ...(rule.require === undefined ? {} : { require: requirementsOf(rule.require) }),
    ...(rule.routes === undefined ? {} : { routes: selectorOf(rule.routes) }),
  };
};

const ModelsPreference = List(ShortText);
const HarnessesPreference = List(Harness);
const isModelsPreference = acceptedBy(ModelsPreference);
const isHarnessesPreference = acceptedBy(HarnessesPreference);

/** Each preference on its own: an invalid one is reported and stays empty. */
const parsePreferences = (value: unknown, path: string, issues: Issues): DelegationPreferences => {
  if (value === undefined) {
    return EMPTY_DELEGATION_PREFERENCES;
  }
  if (!isRecord(value)) {
    issues.push({ path, reason: 'must be an object' });
    return EMPTY_DELEGATION_PREFERENCES;
  }
  const extra = unknownKeys(value, PREFERENCES_KEYS);
  if (extra.length > 0) {
    issues.push({ path, reason: `unknown field(s): ${extra.join(', ')}` });
  }
  checkList(value.models, `${path}.models`, issues, isShortText, SHORT_TEXT_REASON);
  checkList(value.harnesses, `${path}.harnesses`, issues, isHarness, HARNESS_REASON);
  const { harnesses, models, nearResetMinutes } = value;
  const nearReset = nearResetMinutes === undefined || nearResetMinutes === null ? null : nearResetMinutes;
  if (nearReset !== null && !isNearResetMinutes(nearReset)) {
    issues.push({
      path: `${path}.nearResetMinutes`,
      reason: `must be null or a number of minutes between 0 (exclusive) and ${DELEGATION_CONFIG_BOUNDS.maxNearResetMinutes}`,
    });
  }
  return {
    harnesses: isHarnessesPreference(harnesses) ? distinct(harnesses) : [],
    models: isModelsPreference(models) ? distinct(models) : [],
    nearResetMinutes: isNearResetMinutes(nearReset) ? nearReset : null,
  };
};

/** One catalog entry, decoded with unknown keys refused: no category both recommended and discouraged. */
const ModelEntrySchema = Schema.Struct({
  alias: OptionalText(ShortText),
  declaredAt: DeclaredAt,
  discouragedFor: Schema.optional(List(Category)),
  harnesses: Schema.optional(List(Harness)),
  id: RuleId,
  nativeId: ShortText,
  note: OptionalText(LongText),
  provider: Provider,
  recommendedFor: Schema.optional(List(Category)),
  resolvedVersion: OptionalText(ShortText),
}).check(
  Schema.makeFilter(
    (model) => !(model.recommendedFor ?? []).some((category) => (model.discouragedFor ?? []).includes(category)),
  ),
);
const decodeModelEntry = decodeOwned(ModelEntrySchema);
const isCategoryList = acceptedBy(List(Category));

const parseModel = (value: unknown, path: string, issues: Issues): DelegationModelEntry | null => {
  if (!isRecord(value)) {
    issues.push({ path, reason: 'must be an object' });
    return null;
  }
  const before = issues.length;
  const extra = unknownKeys(value, MODEL_KEYS);
  if (extra.length > 0) {
    issues.push({ path, reason: `unknown field(s): ${extra.join(', ')}` });
  }
  if (!isRuleId(value.id)) {
    issues.push({ path: `${path}.id`, reason: RULE_ID_REASON });
  }
  if (!isProvider(value.provider)) {
    issues.push({ path: `${path}.provider`, reason: PROVIDER_REASON });
  }
  if (!isShortText(value.nativeId)) {
    issues.push({ path: `${path}.nativeId`, reason: SHORT_TEXT_REASON });
  }
  checkOptionalText(value.alias, `${path}.alias`, false, issues);
  checkOptionalText(value.resolvedVersion, `${path}.resolvedVersion`, false, issues);
  checkOptionalText(value.note, `${path}.note`, true, issues);
  checkList(value.harnesses, `${path}.harnesses`, issues, isHarness, HARNESS_REASON);
  const recommendedOk = checkList(value.recommendedFor, `${path}.recommendedFor`, issues, isCategory, CATEGORY_REASON);
  const discouragedOk = checkList(value.discouragedFor, `${path}.discouragedFor`, issues, isCategory, CATEGORY_REASON);
  if (recommendedOk && discouragedOk) {
    const recommended = isCategoryList(value.recommendedFor) ? distinct(value.recommendedFor) : [];
    const discouraged = isCategoryList(value.discouragedFor) ? value.discouragedFor : [];
    const both = recommended.filter((category) => discouraged.includes(category));
    if (both.length > 0) {
      issues.push({ path: `${path}.discouragedFor`, reason: `repeats recommendedFor: ${both.join(', ')}` });
    }
  }
  const declaredAt = parseDeclaredAt(value.declaredAt);
  if (declaredAt === null) {
    issues.push({ path: `${path}.declaredAt`, reason: 'is required and must be an RFC 3339 date-time' });
  }
  const decoded = decodeModelEntry(value);
  if (issues.length > before || Result.isFailure(decoded) || declaredAt === null) {
    return null;
  }
  const model = decoded.success;
  return {
    alias: model.alias ?? null,
    declaredAt,
    discouragedFor: distinct(model.discouragedFor),
    harnesses: distinct(model.harnesses),
    id: model.id,
    nativeId: model.nativeId,
    note: model.note ?? null,
    provider: model.provider,
    recommendedFor: distinct(model.recommendedFor),
    resolvedVersion: model.resolvedVersion ?? null,
  };
};

const routeAnnotationKey = (route: Pick<DelegationRouteAnnotation, 'accountScope' | 'harness' | 'machineId'>): string =>
  JSON.stringify([route.machineId ?? null, route.harness, route.accountScope]);

/** Walks a bounded list of entries, keeping valid, non-duplicate ones and locating every other. */
const parseEntries = <Entry>(
  value: unknown,
  path: string,
  maximum: number,
  issues: Issues,
  parse: (entry: unknown, entryPath: string) => Entry | null,
  keyOf: (entry: Entry) => string,
  duplicateReason: string,
): Entry[] => {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    issues.push({ path, reason: 'must be an array' });
    return [];
  }
  const entries: Entry[] = [];
  const seen = new Map<string, number>();
  for (const [index, raw] of value.entries()) {
    const entryPath = `${path}[${index}]`;
    if (index >= maximum) {
      issues.push({ path: entryPath, reason: `exceeds the ${maximum}-entry bound; ignored` });
      continue;
    }
    const entry = parse(raw, entryPath);
    if (entry === null) {
      continue;
    }
    const key = keyOf(entry);
    const previous = seen.get(key);
    if (previous !== undefined) {
      issues.push({
        path: entryPath,
        reason: `duplicates ${path.slice(path.lastIndexOf('.') + 1)}[${previous}] ${duplicateReason}; ignored`,
      });
      continue;
    }
    seen.set(key, index);
    entries.push(entry);
  }
  return entries;
};

/**
 * Tolerant per-entry parsing of the home `delegation` section. Absent means the defaults. An
 * invalid entry is located by config path and reason (never echoed) and does not hide its
 * neighbours; an invalid default field keeps its default value; duplicates keep the first entry.
 */
export const parseDelegationConfig = (
  value: unknown,
  options: ParseDelegationConfigOptions,
): DelegationConfigParseResult => {
  const path = options.path ?? 'delegation';
  if (value === undefined) {
    return { config: DEFAULT_DELEGATION_CONFIG, issues: [] };
  }
  if (!(isDelegationConfigShape(value) && isRecord(value))) {
    return {
      config: DEFAULT_DELEGATION_CONFIG,
      issues: [
        {
          path,
          reason:
            'must be an object with optional defaults and preferences objects and optional routes, rules and models arrays',
        },
      ],
    };
  }
  const issues: Issues = [];
  const defaults = parseDefaults(value.defaults, `${path}.defaults`, issues);
  const routes = parseEntries(
    value.routes,
    `${path}.routes`,
    DELEGATION_CONFIG_BOUNDS.maxRoutes,
    issues,
    (entry, entryPath) => parseRoute(entry, entryPath, options.defaultMachineId, issues),
    routeAnnotationKey,
    '(same machineId, harness and accountScope)',
  );
  const rules = parseEntries(
    value.rules,
    `${path}.rules`,
    DELEGATION_CONFIG_BOUNDS.maxRules,
    issues,
    (entry, entryPath) => parseRule(entry, entryPath, issues),
    (rule) => rule.id,
    '(same id)',
  );
  const preferences = parsePreferences(value.preferences, `${path}.preferences`, issues);
  const models = parseEntries(
    value.models,
    `${path}.models`,
    DELEGATION_CONFIG_BOUNDS.maxModels,
    issues,
    (entry, entryPath) => parseModel(entry, entryPath, issues),
    (model) => model.id,
    '(same id)',
  );
  return { config: { defaults, models, preferences, routes, rules }, issues };
};

// ---------------------------------------------------------------------------------------------
// Revisions
// ---------------------------------------------------------------------------------------------

const REVISION_HEX_LENGTH = 16;

const shortDigest = async (value: unknown): Promise<string> =>
  (await sha256Hex(canonicalJson(value))).slice(0, REVISION_HEX_LENGTH);

/** The policy a qualification was decided under: the three config sections it reads, canonically. */
export const delegationPolicyRevision = (input: {
  readonly delegation: unknown;
  readonly github: unknown;
  readonly routing: unknown;
}): Promise<string> =>
  shortDigest({
    delegation: input.delegation ?? null,
    github: input.github ?? null,
    routing: input.routing ?? null,
  });

/** The operator's model catalog as declared; changes to it never invalidate a qualification. */
export const delegationCatalogRevision = (models: unknown): Promise<string> => shortDigest(models ?? null);

// ---------------------------------------------------------------------------------------------
// Rules against a checkout's facts
// ---------------------------------------------------------------------------------------------

export interface EvaluateDelegationRulesInput {
  /** Canonical checkout path, as the engine resolved it (always known). */
  readonly checkoutPath: string;
  readonly facts: DelegationCheckoutFacts;
  readonly rules: readonly DelegationRule[];
}

export interface EvaluatedDelegationRules {
  readonly applied: readonly DelegationAppliedRule[];
  /** One sentence per rule that applies only because a fact it needs is unknown. */
  readonly assumptions: readonly string[];
}

/** `partial`: the identified values do not match, but the fact lists only part of what exists. */
type ConditionOutcome = 'no' | 'partial' | 'unknown' | 'yes';

interface ConditionResult {
  readonly condition: string;
  readonly outcome: ConditionOutcome;
  readonly source: string | null;
}

const sameText = (left: string, right: string): boolean => left.toLowerCase() === right.toLowerCase();

const checkoutPathUnder = (checkoutPath: string, prefix: string): boolean =>
  checkoutPath === prefix || checkoutPath.startsWith(prefix === '/' ? '/' : `${prefix}/`);

/**
 * A match among the known values holds; no match is `no` only when the fact is complete. A `partial`
 * fact that does not match stays open (an unidentified source might match) and an unreadable fact
 * stays `unknown`: both fail closed in `evaluateDelegationRules`.
 */
const factCondition = <Value>(
  condition: string,
  fact: DelegationFact<Value>,
  holds: (value: Value) => boolean,
): ConditionResult => {
  let outcome: ConditionOutcome = 'unknown';
  if (fact.value !== null) {
    if (holds(fact.value)) {
      outcome = 'yes';
    } else {
      outcome = fact.provenance === 'partial' ? 'partial' : 'no';
    }
  }
  return { condition, outcome, source: fact.source };
};

const ruleConditions = (rule: DelegationRule, input: EvaluateDelegationRulesInput): ConditionResult[] => {
  const { match } = rule;
  const results: ConditionResult[] = [];
  if (match.checkoutPath !== undefined) {
    results.push({
      condition: `checkoutPath under ${match.checkoutPath}`,
      outcome: checkoutPathUnder(input.checkoutPath, match.checkoutPath) ? 'yes' : 'no',
      source: null,
    });
  }
  if (match.repository !== undefined) {
    const repository = match.repository;
    results.push(
      factCondition(`repository ${repository}`, input.facts.repositories, (values) =>
        values.some((value) => sameText(value, repository)),
      ),
    );
  }
  if (match.githubOwner !== undefined) {
    const owner = match.githubOwner;
    results.push(
      factCondition(`githubOwner ${owner}`, input.facts.githubOwners, (values) =>
        values.some((value) => sameText(value, owner)),
      ),
    );
  }
  if (match.githubAccount !== undefined) {
    const account = match.githubAccount;
    results.push(
      factCondition(`githubAccount ${account}`, input.facts.githubAccount, (value) => sameText(value, account)),
    );
  }
  if (match.gitAuthorEmail !== undefined) {
    const email = match.gitAuthorEmail;
    results.push(
      factCondition(`gitAuthorEmail ${email}`, input.facts.gitAuthorEmail, (value) => sameText(value, email)),
    );
  }
  return results;
};

/**
 * Which rules apply to this checkout. Every given condition must hold; a rule without conditions
 * applies everywhere. A condition whose fact is unknown does not defeat the rule: the rule is
 * assumed to apply (fail closed) and the assumption is reported in words.
 */
export const evaluateDelegationRules = (input: EvaluateDelegationRulesInput): EvaluatedDelegationRules => {
  const applied: DelegationAppliedRule[] = [];
  const assumptions: string[] = [];
  for (const rule of input.rules) {
    const conditions = ruleConditions(rule, input);
    if (conditions.some((condition) => condition.outcome === 'no')) {
      continue;
    }
    const unknown = conditions.filter(
      (condition) => condition.outcome === 'unknown' || condition.outcome === 'partial',
    );
    if (conditions.length === 0) {
      applied.push({
        applies: 'yes',
        effect: rule.effect,
        id: rule.id,
        reason: 'applies everywhere (no match condition)',
      });
      continue;
    }
    if (unknown.length === 0) {
      applied.push({
        applies: 'yes',
        effect: rule.effect,
        id: rule.id,
        reason: `matches ${conditions.map((condition) => condition.condition).join(', ')}`,
      });
      continue;
    }
    const named = unknown.map((condition) => ({
      name: `${condition.condition.split(' ')[0]} (${condition.source ?? 'no source'})`,
      partial: condition.outcome === 'partial',
    }));
    applied.push({
      applies: 'assumed',
      effect: rule.effect,
      id: rule.id,
      reason: `assumed to apply: ${named.map((fact) => `${fact.name} ${fact.partial ? 'partly identified' : 'unknown'}`).join(', ')}`,
    });
    assumptions.push(
      `Rule ${rule.id} (${rule.effect}) is assumed to apply because ${named
        .map((fact) => `${fact.name} is ${fact.partial ? 'only partly identified' : 'unknown'}`)
        .join(' and ')}; a known fact that contradicts it would lift the rule.`,
    );
  }
  return { applied, assumptions };
};

// ---------------------------------------------------------------------------------------------
// Policy for one route
// ---------------------------------------------------------------------------------------------

export interface DelegationPolicyRoute {
  readonly accountScope: string | null;
  readonly context: DelegationContext | null;
  readonly harness: DelegationExecutorHarness;
  readonly provider: DelegationProvider;
}

export interface EvaluateRoutePolicyInput {
  readonly annotation: DelegationRouteAnnotation | null;
  readonly applied: readonly DelegationAppliedRule[];
  readonly defaults: DelegationDefaults;
  readonly route: DelegationPolicyRoute;
  readonly rules: readonly DelegationRule[];
}

export interface RoutePolicyEvaluation {
  readonly blockers: readonly DelegationRouteBlocker[];
  readonly exclusions: readonly string[];
  readonly requirements: DelegationRouteRequirements;
}

export const CONTEXT_UNDECLARED_EXCLUSION =
  'Declare the context (professional or personal) of this route in Delegation › Routes';

/** A selector absent selects every route; a dimension absent accepts any value on that dimension. */
export const routeMatchesSelector = (
  selector: DelegationRouteSelector | undefined,
  route: DelegationPolicyRoute,
): boolean => {
  if (selector === undefined) {
    return true;
  }
  if (selector.contexts !== undefined && (route.context === null || !selector.contexts.includes(route.context))) {
    return false;
  }
  if (selector.harnesses !== undefined && !selector.harnesses.includes(route.harness)) {
    return false;
  }
  if (selector.providers !== undefined && !selector.providers.includes(route.provider)) {
    return false;
  }
  if (
    selector.accountScopes !== undefined &&
    (route.accountScope === null || !selector.accountScopes.includes(route.accountScope))
  ) {
    return false;
  }
  return true;
};

const SELECTOR_DIMENSIONS = ['accountScopes', 'contexts', 'harnesses', 'providers'] as const;

/** Two selectors that leave no route on some dimension: no route can satisfy both restrictions. */
const selectorsDisjoint = (
  left: DelegationRouteSelector | undefined,
  right: DelegationRouteSelector | undefined,
): boolean => {
  if (left === undefined || right === undefined) {
    return false;
  }
  return SELECTOR_DIMENSIONS.some((dimension) => {
    const leftValues = left[dimension] as readonly string[] | undefined;
    const rightValues = right[dimension] as readonly string[] | undefined;
    return (
      leftValues !== undefined && rightValues !== undefined && !leftValues.some((value) => rightValues.includes(value))
    );
  });
};

const strictestIdentity = (
  left: DelegationIdentityEvidence,
  right: DelegationIdentityEvidence | undefined,
): DelegationIdentityEvidence => (left === 'observed' || right === 'observed' ? 'observed' : 'declared');

const ruleLabel = (rule: DelegationRule): string =>
  rule.description === undefined ? rule.id : `${rule.id} (${rule.description})`;

/**
 * The policy applied to one route, in priority order: an undeclared context excludes; an applying
 * `forbid` that selects the route excludes; every applying `restrict` must select it (two restricts
 * that cannot both hold exclude every route); requirements combine the strictest of the defaults,
 * the route's annotation and the applying `require` rules that select it. Preferences play no part.
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
export const evaluateRoutePolicy = (input: EvaluateRoutePolicyInput): RoutePolicyEvaluation => {
  const blockers: DelegationRouteBlocker[] = [];
  const exclusions: string[] = [];
  const rulesById = new Map(input.rules.map((rule) => [rule.id, rule] as const));
  const applying = input.applied.flatMap((entry) => {
    const rule = rulesById.get(entry.id);
    return rule === undefined ? [] : [rule];
  });
  if (input.annotation === null || input.route.context === null) {
    blockers.push('context-undeclared');
    exclusions.push(CONTEXT_UNDECLARED_EXCLUSION);
  }
  const forbidding = applying.filter(
    (rule) => rule.effect === 'forbid' && routeMatchesSelector(rule.routes, input.route),
  );
  if (forbidding.length > 0) {
    blockers.push('forbidden-by-rule');
    exclusions.push(`Forbidden by rule ${forbidding.map(ruleLabel).join(', ')}`);
  }
  const restricting = applying.filter((rule) => rule.effect === 'restrict');
  let incompatible: readonly [DelegationRule, DelegationRule] | null = null;
  for (const [index, left] of restricting.entries()) {
    for (const right of restricting.slice(index + 1)) {
      if (incompatible === null && selectorsDisjoint(left.routes, right.routes)) {
        incompatible = [left, right];
      }
    }
  }
  if (incompatible === null) {
    const outside = restricting.filter((rule) => !routeMatchesSelector(rule.routes, input.route));
    if (outside.length > 0) {
      blockers.push('outside-restriction');
      exclusions.push(`Outside the restriction of rule ${outside.map(ruleLabel).join(', ')}`);
    }
  } else {
    blockers.push('incompatible-rules');
    exclusions.push(
      `Incompatible rules ${incompatible[0].id}, ${incompatible[1].id}: no route satisfies both restrictions`,
    );
  }
  let requirements: DelegationRouteRequirements = {
    identityEvidence: input.defaults.identityEvidence,
    maxAttempts: input.defaults.maxAttempts,
    maxConcurrent: Math.min(
      input.defaults.maxConcurrentPerPool,
      input.annotation?.maxConcurrent ?? Number.POSITIVE_INFINITY,
    ),
    reservePercent: Math.max(input.defaults.reservePercent, input.annotation?.reservePercent ?? 0),
  };
  for (const rule of applying) {
    if (rule.effect !== 'require' || rule.require === undefined || !routeMatchesSelector(rule.routes, input.route)) {
      continue;
    }
    requirements = {
      identityEvidence: strictestIdentity(requirements.identityEvidence, rule.require.identityEvidence),
      maxAttempts: Math.min(requirements.maxAttempts, rule.require.maxAttempts ?? Number.POSITIVE_INFINITY),
      maxConcurrent: Math.min(requirements.maxConcurrent, rule.require.maxConcurrent ?? Number.POSITIVE_INFINITY),
      reservePercent: Math.max(requirements.reservePercent, rule.require.reservePercent ?? 0),
    };
  }
  return { blockers, exclusions, requirements };
};
