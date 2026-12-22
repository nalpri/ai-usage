// biome-ignore-all lint/style/noExcessiveLinesPerFile: legacy, plan 127
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as SchemaTransformation from 'effect/SchemaTransformation';
import { isRecord } from './datasets';
import {
  clampPercent,
  labelForLimitWindow,
  normalizeIsoTimestamp,
  normalizeUnixSecondsTimestamp,
  type ProviderLimitWindow,
  type ProviderStatus,
  type ProviderStatusState,
  parseProviderLimitWindow,
  parseProviderStatusDataset,
  remainingPercentFromUsed,
  windowGroupForLimitSeconds,
} from './provider-status';
import { quotaWindowDurationFromMinutes } from './quota-window-duration';
import { decodeOwned, storedGuard } from './schema-boundary';

export const PROVIDER_QUOTA_DEFAULT_MAXIMUM_POINTS = 1000;
export const PROVIDER_QUOTA_MAXIMUM_POINTS = 5000;
export const PROVIDER_QUOTA_LIVE_GAP_MS = 10 * 60 * 1000;
/** Retention thins readings older than this, by default to one per hour. */
export const PROVIDER_QUOTA_FULL_RESOLUTION_MS = 30 * 24 * 60 * 60 * 1000;

export interface ProviderQuotaObservationSource {
  confidence: 'authoritative' | 'historical' | 'derived';
  key: string;
  mode: 'poll' | 'push' | 'backfill';
}

export interface ProviderQuotaObservation {
  accountScope: string | null;
  machineId: string;
  machineLabel: string | null;
  observedAt: string;
  plan: string | null;
  providerGeneratedAt: string | null;
  providerKey: string;
  providerLabel: string;
  resetCreditSummary?: typeof ResetCreditSummary.Type;
  source: ProviderQuotaObservationSource;
  state: ProviderStatusState;
  windows: ProviderLimitWindow[];
}

export interface ProviderQuotaHistoryRequest {
  from: string;
  machineId?: string;
  maximumPoints?: number;
  providerKey?: string;
  to: string;
}

export interface ProviderQuotaHistoryPoint {
  accountScope: string | null;
  blocked: boolean;
  firstObservedAt: string;
  group: string | null;
  lastObservedAt: string;
  limitSeconds: number | null;
  machineId: string;
  machineLabel: string | null;
  plan?: string | null;
  providerKey: string;
  providerLabel: string;
  resetAt: string | null;
  /** First measurement after a windowless observation in this account and source. */
  resumed?: true;
  source: ProviderQuotaObservationSource;
  usedPercent: number | null;
  windowId: string;
  windowLabel: string;
}

export interface ProviderQuotaCoverage {
  accountScope: string | null;
  firstObservedAt: string;
  largestGapMs: number;
  lastObservedAt: string;
  machineId: string;
  pointCount: number;
  providerKey: string;
  sourceConfidence: ProviderQuotaObservationSource['confidence'];
  sourceKey: string;
  windowId: string;
}

export interface ProviderQuotaHistoryResult {
  coverage: ProviderQuotaCoverage[];
  generatedAt: string;
  latest: ProviderStatus[];
  points: ProviderQuotaHistoryPoint[];
  skipped: number;
  truncated: boolean;
}

export interface ProviderQuotaSegment {
  breakReason: 'gap' | 'reset' | null;
  points: ProviderQuotaHistoryPoint[];
}

export interface NormalizeCodexAppServerQuotaInput {
  accountScope?: string | null;
  machineId: string;
  machineLabel?: string | null;
  observedAt: Date | string;
  result: unknown;
}

const nonEmptyString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

const isTimestamp = (value: unknown): value is string =>
  typeof value === 'string' && normalizeIsoTimestamp(value) === value;

/** An instant in the canonical spelling `normalizeIsoTimestamp` writes. */
const CanonicalTimestamp = Schema.String.check(
  Schema.makeFilter((value: string) => isTimestamp(value), { expected: 'a canonical instant' }),
);

// The count is authoritative even when the provider omits or caps the list. If the list
// exceeds the store budget, keep the count alone rather than reporting a partial expiry.
const MAX_RESET_CREDIT_DETAILS = 64;
const ResetCreditStatus = Schema.Literals(['available', 'redeeming', 'redeemed', 'unknown']);
const isResetCreditStatus = Schema.is(ResetCreditStatus);
const ResetCreditInstant = Schema.NullOr(CanonicalTimestamp.check(Schema.isMaxLength(24)));
const ResetCreditDetail = Schema.Struct({
  expiresAt: ResetCreditInstant,
  grantedAt: ResetCreditInstant,
  status: ResetCreditStatus,
});
const ResetCreditSummary = Schema.Struct({
  availableCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  credits: Schema.NullOr(Schema.Array(ResetCreditDetail).check(Schema.isMaxLength(MAX_RESET_CREDIT_DETAILS))),
});

const resetCreditInstant = (value: unknown): string | null => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    return null;
  }
  // ProviderStatus timestamps require a four-digit year.
  const instant = normalizeUnixSecondsTimestamp(value);
  return instant?.length === 24 ? instant : null;
};

const resetCreditDetails = (values: unknown): (typeof ResetCreditDetail.Type)[] | null => {
  if (!Array.isArray(values) || values.length > MAX_RESET_CREDIT_DETAILS) {
    return null;
  }
  const details: (typeof ResetCreditDetail.Type)[] = [];
  for (const credit of values) {
    if (isRecord(credit) && isResetCreditStatus(credit.status)) {
      details.push({
        expiresAt: resetCreditInstant(credit.expiresAt),
        grantedAt: resetCreditInstant(credit.grantedAt),
        status: credit.status,
      });
    }
  }
  return details;
};

const codexResetCreditSummary = (value: unknown): typeof ResetCreditSummary.Type | null => {
  if (!isRecord(value)) {
    return null;
  }
  const { availableCount, credits } = value;
  if (typeof availableCount !== 'number' || !Number.isSafeInteger(availableCount) || availableCount < 0) {
    return null;
  }
  return { availableCount, credits: resetCreditDetails(credits) };
};

const CODEX_MODEL_WINDOW_PREFIX = 'model:codex:';
const CODEX_AVAILABILITY_PREFIX = 'availability:codex:';

/** Exact native model identity, never a display-name or shared-word match. */
export const codexQuotaWindowModel = (id: string): string | null => {
  if (!id.startsWith(CODEX_MODEL_WINDOW_PREFIX)) {
    return null;
  }
  const separator = id.indexOf(':', CODEX_MODEL_WINDOW_PREFIX.length);
  if (separator <= CODEX_MODEL_WINDOW_PREFIX.length) {
    return null;
  }
  try {
    return decodeURIComponent(id.slice(CODEX_MODEL_WINDOW_PREFIX.length, separator));
  } catch {
    return null;
  }
};

export const isCodexQuotaAvailabilityWindow = (id: string): boolean =>
  id.startsWith(CODEX_AVAILABILITY_PREFIX) || (codexQuotaWindowModel(id) !== null && id.endsWith(':availability'));

type CodexQuotaScope = { readonly kind: 'global' | 'unknown' } | { readonly kind: 'model'; readonly model: string };
const codexQuotaScope = (snapshot: Record<string, unknown>): CodexQuotaScope => {
  const model = snapshot.normalModelSlug;
  if (typeof model === 'string' && model.length > 0 && model === model.trim()) {
    return { kind: 'model', model };
  }
  if (model === null && snapshot.limitId === 'codex') {
    return { kind: 'global' };
  }
  return { kind: 'unknown' };
};

type CodexCapacityRefusal = 'credits' | 'included-usage' | 'unknown-alias' | 'denied' | 'unknown-capacity';
export type CodexReviewCapacity =
  | { readonly kind: 'available' }
  | { readonly kind: 'unavailable'; readonly reason: CodexCapacityRefusal };

const futureCodexReset = (value: unknown, now: number): boolean =>
  typeof value === 'number' && normalizeUnixSecondsTimestamp(value) !== null && value * 1000 > now;

const knownAvailableCodexWindow = (value: unknown, now: number): boolean =>
  isRecord(value) &&
  typeof value.usedPercent === 'number' &&
  Number.isFinite(value.usedPercent) &&
  value.usedPercent >= 0 &&
  value.usedPercent < 100 &&
  typeof value.windowDurationMins === 'number' &&
  Number.isFinite(value.windowDurationMins * 60) &&
  value.windowDurationMins > 0 &&
  futureCodexReset(value.resetsAt, now);

const codexSnapshotCapacityRefusal = (snapshot: Record<string, unknown>, now: number): CodexCapacityRefusal | null => {
  if (snapshot.spendControlReached === true || snapshot.rateLimitReachedType != null) {
    return 'denied';
  }
  if (snapshot.spendControlReached !== false || snapshot.rateLimitReachedType !== null) {
    return 'unknown-capacity';
  }
  const windows = [snapshot.primary, snapshot.secondary];
  if (
    windows.some((window) => isRecord(window) && typeof window.usedPercent === 'number' && window.usedPercent >= 100)
  ) {
    return 'denied';
  }
  if (
    windows.every((window) => window === null) ||
    windows.some((window) => window !== null && !knownAvailableCodexWindow(window, now))
  ) {
    return 'unknown-capacity';
  }
  if (snapshot.individualLimit != null) {
    const individual = snapshot.individualLimit;
    if (
      !(
        isRecord(individual) &&
        typeof individual.remainingPercent === 'number' &&
        Number.isFinite(individual.remainingPercent) &&
        individual.remainingPercent > 0 &&
        individual.remainingPercent <= 100 &&
        futureCodexReset(individual.resetsAt, now)
      )
    ) {
      return 'unknown-capacity';
    }
  }
  return null;
};

/**
 * Launch authority uses complete native snapshots, before display projection loses null windows.
 * The mandatory global capacity and each exact selected-model bucket must independently be known.
 * A different native model is irrelevant; an unknown alias cannot be silently skipped.
 */
export const assessCodexReviewCapacity = (input: {
  readonly result: unknown;
  readonly model: string;
  readonly now: number;
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
}): CodexReviewCapacity => {
  const unavailable = (reason: CodexCapacityRefusal): CodexReviewCapacity => ({ kind: 'unavailable', reason });
  if (
    !(isRecord(input.result) && isRecord(input.result.rateLimits) && Number.isFinite(input.now)) ||
    nonEmptyString(input.model) === null
  ) {
    return unavailable('unknown-capacity');
  }
  const root = input.result.rateLimits;
  if (!(isRecord(root.credits) && root.credits.hasCredits === false && root.credits.unlimited === false)) {
    return unavailable('credits');
  }
  if (input.result.ordinaryUsageAllowed !== true) {
    return unavailable('included-usage');
  }
  const byId = input.result.rateLimitsByLimitId;
  if (!(byId === null || isRecord(byId))) {
    return unavailable('unknown-capacity');
  }
  const snapshots: unknown[] = [root, ...(isRecord(byId) ? Object.values(byId) : [])];
  let hasGlobal = false;
  for (const snapshot of snapshots) {
    if (!isRecord(snapshot)) {
      return unavailable('unknown-capacity');
    }
    if (
      snapshot.credits != null &&
      !(isRecord(snapshot.credits) && snapshot.credits.hasCredits === false && snapshot.credits.unlimited === false)
    ) {
      return unavailable('credits');
    }
    const scope = codexQuotaScope(snapshot);
    if (scope.kind === 'unknown') {
      return unavailable('unknown-alias');
    }
    if (scope.kind === 'model' && scope.model !== input.model) {
      continue;
    }
    hasGlobal ||= scope.kind === 'global';
    const refusal = codexSnapshotCapacityRefusal(snapshot, input.now);
    if (refusal !== null) {
      return unavailable(refusal);
    }
  }
  return hasGlobal ? { kind: 'available' } : unavailable('unknown-capacity');
};

const codexWindowId = (snapshot: Record<string, unknown>, slot: string): string => {
  const limitId = nonEmptyString(snapshot.limitId) ?? 'root';
  const scope = codexQuotaScope(snapshot);
  if (scope.kind === 'model') {
    return `${CODEX_MODEL_WINDOW_PREFIX}${encodeURIComponent(scope.model)}:${encodeURIComponent(limitId)}:${slot}`;
  }
  return slot === 'availability' ? `${CODEX_AVAILABILITY_PREFIX}${encodeURIComponent(limitId)}` : `${limitId}:${slot}`;
};

const appServerWindow = (
  raw: unknown,
  snapshot: Record<string, unknown>,
  slot: 'primary' | 'secondary',
): ProviderLimitWindow | null => {
  if (!isRecord(raw)) {
    return null;
  }
  const limitSeconds = quotaWindowDurationFromMinutes(raw.windowDurationMins);
  const usedPercent = clampPercent(raw.usedPercent);
  if (usedPercent === null && limitSeconds === null && raw.resetsAt == null) {
    return null;
  }
  const limitName = nonEmptyString(snapshot.limitName);
  const durationLabel = labelForLimitWindow(limitSeconds, slot === 'primary' ? 'Primary' : 'Secondary');
  const label = limitName && limitName !== 'Codex' ? `${limitName} · ${durationLabel}` : durationLabel;
  const blocked = snapshot.spendControlReached === true || snapshot.rateLimitReachedType != null || usedPercent === 100;
  const model = nonEmptyString(snapshot.normalModelSlug);
  return {
    blocked,
    group: windowGroupForLimitSeconds(limitSeconds),
    id: codexWindowId(snapshot, slot),
    label,
    limitSeconds,
    remainingPercent: remainingPercentFromUsed(usedPercent),
    resetsAt: normalizeUnixSecondsTimestamp(raw.resetsAt),
    scope: model === null ? 'provider' : 'model',
    usedPercent,
  };
};

const appendSnapshotWindows = (windows: Map<string, ProviderLimitWindow>, value: unknown, now: number): void => {
  if (!isRecord(value)) {
    return;
  }
  for (const slot of ['primary', 'secondary'] as const) {
    const window = appServerWindow(value[slot], value, slot);
    if (window && (!windows.has(window.id) || window.blocked)) {
      windows.set(window.id, window);
    }
  }
  // Historical snapshots remain readable. Current native snapshots must retain denials and
  // unknown availability even when no numeric window can be displayed.
  if (!('normalModelSlug' in value || 'spendControlReached' in value)) {
    return;
  }
  const scope = codexQuotaScope(value);
  const refusal = scope.kind === 'unknown' ? 'unknown-alias' : codexSnapshotCapacityRefusal(value, now);
  if (refusal === null) {
    return;
  }
  const id = codexWindowId(value, 'availability');
  const previous = windows.get(id);
  windows.set(id, {
    blocked: refusal === 'denied' || previous?.blocked === true,
    group: null,
    id,
    label: `${nonEmptyString(value.limitName) ?? nonEmptyString(value.normalModelSlug) ?? 'Codex'} · ${refusal === 'denied' ? 'unavailable' : 'availability unknown'}`,
    limitSeconds: null,
    remainingPercent: null,
    resetsAt: null,
    scope: scope.kind === 'global' ? 'provider' : scope.kind,
    usedPercent: null,
  });
};

export const normalizeCodexAppServerQuotaObservation = (
  input: NormalizeCodexAppServerQuotaInput,
): ProviderQuotaObservation | null => {
  if (!isRecord(input.result)) {
    return null;
  }
  const observedAt = normalizeIsoTimestamp(input.observedAt);
  if (!(observedAt && nonEmptyString(input.machineId))) {
    return null;
  }
  const root = input.result.rateLimits;
  if (!isRecord(root)) {
    return null;
  }
  const windows = new Map<string, ProviderLimitWindow>();
  appendSnapshotWindows(windows, root, Date.parse(observedAt));
  if (isRecord(input.result.rateLimitsByLimitId)) {
    for (const value of Object.values(input.result.rateLimitsByLimitId)) {
      appendSnapshotWindows(windows, value, Date.parse(observedAt));
    }
  }
  const normalizedWindows = [...windows.values()];
  const resetCreditSummary = codexResetCreditSummary(input.result.rateLimitResetCredits);
  return {
    accountScope: input.accountScope ?? null,
    machineId: input.machineId,
    machineLabel: input.machineLabel ?? null,
    observedAt,
    plan: nonEmptyString(root.planType),
    providerGeneratedAt: null,
    providerKey: 'codex',
    providerLabel: 'Codex',
    ...(resetCreditSummary ? { resetCreditSummary } : {}),
    source: { confidence: 'authoritative', key: 'codex-app-server', mode: 'poll' },
    state:
      normalizedWindows.length === 0 ||
      normalizedWindows.some((window) => window.blocked || isCodexQuotaAvailabilityWindow(window.id))
        ? 'partial'
        : 'ok',
    windows: normalizedWindows,
  };
};

export interface NormalizeClaudeAgentSdkQuotaInput {
  /**
   * The session handshake's account description, as untrusted as `result`. It only ever explains why
   * a reading has no windows; absent or unrecognised, the reading is classified as before.
   */
  account?: unknown;
  accountScope?: string | null;
  machineId: string;
  machineLabel?: string | null;
  observedAt: Date | string;
  result: unknown;
}

/**
 * The `limits[]` entries the SDK returns are named by `kind`. These are display names only — `kind`
 * is what identifies a window, so an unknown kind still produces a usable window rather than being
 * dropped.
 */
const CLAUDE_WINDOW_LABELS: Readonly<Record<string, string>> = {
  session: '5h',
  weekly_all: 'Weekly',
  weekly_opus: 'Weekly · Opus',
  weekly_sonnet: 'Weekly · Sonnet',
};

const CLAUDE_WINDOW_GROUPS: Readonly<Record<string, string>> = {
  monthly: 'monthly',
  session: '5h',
  weekly: 'weekly',
};

const FIRST_CHARACTER_PATTERN = /^./;

const humanizeWindowKind = (kind: string): string =>
  kind.replaceAll('_', ' ').replace(FIRST_CHARACTER_PATTERN, (character) => character.toUpperCase());

/**
 * The SDK never reports a window duration, so `limitSeconds` stays null rather than being guessed
 * from the group — an invented duration would flow into labels and history bucketing as if measured.
 */
const claudeWindow = (raw: unknown): ProviderLimitWindow | null => {
  if (!isRecord(raw)) {
    return null;
  }
  const kind = nonEmptyString(raw.kind);
  if (!kind) {
    return null;
  }
  const usedPercent = clampPercent(raw.percent);
  const resetsAt = normalizeIsoTimestamp(raw.resets_at);
  if (usedPercent === null && resetsAt === null) {
    return null;
  }
  const group = nonEmptyString(raw.group);
  const scope = nonEmptyString(raw.scope);
  return {
    // `severity` is graded, not binary — it already reads `warning` around 75% — so it must not drive
    // `blocked`, which the UI renders as critical. Exhaustion is the only unambiguous signal, and on
    // an API this unstable an unrecognised future severity would over-report rather than under-report.
    // The percentage still carries the pressure; the report's own warning band starts at 80%.
    blocked: usedPercent === 100,
    group: group === null ? null : (CLAUDE_WINDOW_GROUPS[group] ?? group),
    id: kind,
    label: CLAUDE_WINDOW_LABELS[kind] ?? humanizeWindowKind(kind),
    limitSeconds: null,
    remainingPercent: remainingPercentFromUsed(usedPercent),
    resetsAt,
    scope: scope === null ? 'global' : 'model',
    usedPercent,
  };
};

/** Repli quand `limits[]` est absent : les membres nommés portent la même donnée, en moins riche. */
const claudeNamedWindow = (raw: unknown, id: string, label: string, group: string): ProviderLimitWindow | null => {
  if (!isRecord(raw)) {
    return null;
  }
  const usedPercent = clampPercent(raw.utilization);
  const resetsAt = normalizeIsoTimestamp(raw.resets_at);
  if (usedPercent === null && resetsAt === null) {
    return null;
  }
  return {
    blocked: usedPercent === 100,
    group,
    id,
    label,
    limitSeconds: null,
    remainingPercent: remainingPercentFromUsed(usedPercent),
    resetsAt,
    scope: 'global',
    usedPercent,
  };
};

const claudeModelScopedWindows = (raw: unknown): ProviderLimitWindow[] => {
  if (!Array.isArray(raw)) {
    return [];
  }
  const windows: ProviderLimitWindow[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) {
      continue;
    }
    const displayName = nonEmptyString(entry.display_name);
    const usedPercent = clampPercent(entry.utilization);
    const resetsAt = normalizeIsoTimestamp(entry.resets_at);
    if (!displayName || (usedPercent === null && resetsAt === null)) {
      continue;
    }
    windows.push({
      blocked: usedPercent === 100,
      group: 'weekly',
      id: `model:${displayName}`,
      label: `${displayName} · Weekly`,
      limitSeconds: null,
      remainingPercent: remainingPercentFromUsed(usedPercent),
      resetsAt,
      scope: 'model',
      usedPercent,
    });
  }
  return windows;
};

/** Every window the SDK's `rate_limits` member describes, first sighting of an id winning. */
const claudeRateLimitWindows = (root: unknown): ProviderLimitWindow[] => {
  if (!isRecord(root)) {
    return [];
  }
  const windows = new Map<string, ProviderLimitWindow>();
  // `limits[]` is preferred: it is the flat, extensible shape, and it alone carries severity.
  for (const entry of Array.isArray(root.limits) ? root.limits : []) {
    const window = claudeWindow(entry);
    if (window && !windows.has(window.id)) {
      windows.set(window.id, window);
    }
  }
  if (windows.size === 0) {
    const named = [
      claudeNamedWindow(root.five_hour, 'session', '5h', '5h'),
      claudeNamedWindow(root.seven_day, 'weekly_all', 'Weekly', 'weekly'),
    ];
    for (const window of named) {
      if (window) {
        windows.set(window.id, window);
      }
    }
  }
  for (const window of claudeModelScopedWindows(root.model_scoped)) {
    if (!windows.has(window.id)) {
      windows.set(window.id, window);
    }
  }
  return [...windows.values()];
};

/**
 * Whether the handshake account positively describes a first-party session with no credential at all.
 * A signed-out session and an API-key or third-party one return the same empty usage payload; only the
 * account tells them apart. Anything short of that evidence — no account, an API key in use, another
 * provider, a subscription — is not signed out, so an unknown shape never asks the operator to sign in.
 *
 * Known limit: the quota session opens with `settingSources: []`, so a credential configured only in a
 * Claude settings file (`env.ANTHROPIC_API_KEY`, `apiKeyHelper`, a Bedrock or Vertex switch) is
 * invisible to it, and such a machine reads as signed out.
 */
const isSignedOutClaudeAccount = (account: unknown): boolean => {
  if (!isRecord(account) || account.tokenSource !== 'none') {
    return false;
  }
  const withoutApiKey = account.apiKeySource === undefined || account.apiKeySource === 'none';
  const firstParty = account.apiProvider === undefined || account.apiProvider === 'firstParty';
  return withoutApiKey && firstParty && account.subscriptionType === undefined;
};

/** Without windows there is nothing to measure: the account says whether signing in would change that. */
const claudeWindowlessState = (account: unknown): ProviderStatusState =>
  isSignedOutClaudeAccount(account) ? 'auth-required' : 'unsupported';

/**
 * Normalises the Agent SDK's experimental usage payload. Everything is treated as untrusted: the API
 * is explicitly unstable, so a renamed or removed field must degrade to a window-less `unsupported`
 * observation rather than throw and take the whole refresh down with it. A window-less reading from a
 * session the handshake account shows to be signed out is `auth-required` instead; measured windows
 * always win over the account.
 */
export const normalizeClaudeAgentSdkQuotaObservation = (
  input: NormalizeClaudeAgentSdkQuotaInput,
): ProviderQuotaObservation | null => {
  const observedAt = normalizeIsoTimestamp(input.observedAt);
  if (!(observedAt && nonEmptyString(input.machineId))) {
    return null;
  }
  const result = isRecord(input.result) ? input.result : {};
  const normalizedWindows = claudeRateLimitWindows(result.rate_limits);
  const measuredState: ProviderStatusState = normalizedWindows.some((window) => window.blocked) ? 'partial' : 'ok';
  let state: ProviderStatusState = measuredState;
  if (normalizedWindows.length === 0) {
    state = claudeWindowlessState(input.account);
  } else if (result.rate_limits_available === false) {
    state = 'unsupported';
  }
  return {
    accountScope: input.accountScope ?? null,
    machineId: input.machineId,
    machineLabel: input.machineLabel ?? null,
    observedAt,
    plan: nonEmptyString(result.subscription_type),
    providerGeneratedAt: null,
    providerKey: 'claude',
    providerLabel: 'Claude',
    source: { confidence: 'authoritative', key: 'claude-agent-sdk', mode: 'poll' },
    state,
    windows: normalizedWindows,
  };
};

export interface NormalizeOpenCodeUsageLimitsInput {
  accountScope?: string | null;
  machineId: string;
  machineLabel?: string | null;
  observedAt: Date | string;
  /** The `data` member of `experimental.usage.limits`, already known to be non-null. */
  result: unknown;
}

/**
 * The three OpenCode Go meters, in the order the console shows them. OpenCode documents them as a
 * 5-hour, a weekly and a monthly allowance, but the server never reports a duration, so — as for
 * Claude — `limitSeconds` stays null rather than being invented from the documentation.
 */
const OPENCODE_GO_METERS = [
  { group: '5h', key: 'rolling', label: '5h' },
  { group: 'weekly', key: 'weekly', label: 'Weekly' },
  { group: 'monthly', key: 'monthly', label: 'Monthly' },
] as const;

const openCodeGoWindow = (raw: unknown, meter: (typeof OPENCODE_GO_METERS)[number]): ProviderLimitWindow | null => {
  if (!isRecord(raw)) {
    return null;
  }
  const usedPercent = clampPercent(raw.percent);
  // `resetsAt` is milliseconds since the epoch, which `normalizeIsoTimestamp` reads as such.
  const resetsAt = typeof raw.resetsAt === 'number' ? normalizeIsoTimestamp(raw.resetsAt) : null;
  if (usedPercent === null && resetsAt === null) {
    return null;
  }
  return {
    // `limited` is OpenCode's own binary "Go refuses requests until the window resets".
    blocked: raw.limited === true || usedPercent === 100,
    group: meter.group,
    id: `go:${meter.key}`,
    label: meter.label,
    limitSeconds: null,
    remainingPercent: remainingPercentFromUsed(usedPercent),
    resetsAt,
    scope: 'global',
    usedPercent,
  };
};

/**
 * Normalises the OpenCode server's experimental usage-limits payload. Only the Go allowance becomes
 * windows: Console budgets are monthly spend caps, a different metric kind that must not be drawn as
 * a subscription quota. A signed-in workspace without Go is a normal outcome, recorded as a
 * window-less `unsupported` observation so the UI can say "no quota window" rather than "never read".
 */
export const normalizeOpenCodeUsageLimitsObservation = (
  input: NormalizeOpenCodeUsageLimitsInput,
): ProviderQuotaObservation | null => {
  const observedAt = normalizeIsoTimestamp(input.observedAt);
  if (!(observedAt && nonEmptyString(input.machineId) && isRecord(input.result))) {
    return null;
  }
  const go = input.result.go;
  const windows = isRecord(go)
    ? OPENCODE_GO_METERS.flatMap((meter) => openCodeGoWindow(go[meter.key], meter) ?? [])
    : [];
  const measuredState: ProviderStatusState = windows.some((window) => window.blocked) ? 'partial' : 'ok';
  return {
    accountScope: input.accountScope ?? null,
    machineId: input.machineId,
    machineLabel: input.machineLabel ?? null,
    observedAt,
    plan: isRecord(go) ? 'go' : null,
    providerGeneratedAt: null,
    providerKey: 'opencode',
    providerLabel: 'OpenCode',
    source: { confidence: 'authoritative', key: 'opencode-usage-limits', mode: 'poll' },
    state: windows.length > 0 ? measuredState : 'unsupported',
    windows,
  };
};

// The stored-fact schema of a quota observation (plan 148 packet E2, decision 6): a yes/no guard (`storedGuard`:
// unknown keys refused) that accepts exactly what the hand guard it replaced accepted, pinned by
// `quota-executor-context-characterization.test.ts`; the parser then builds its result from the original values,
// as before. The guard read its object with `Object.keys`, so a symbol key is let through by a symbol rest record;
// its vocabularies were read through `String(value)`, which the vocabulary filters keep.

const SOURCE_CONFIDENCES: ReadonlySet<string> = new Set(['authoritative', 'historical', 'derived']);
const SOURCE_MODES: ReadonlySet<string> = new Set(['poll', 'push', 'backfill']);
const STATUS_STATES: ReadonlySet<string> = new Set(['ok', 'partial', 'auth-required', 'unsupported', 'stale', 'error']);

/** An object read through `Object.keys`: an own symbol key is not one of its keys. */
const KeyedStruct = <const Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.StructWithRest(Schema.Struct(fields), [Schema.Record(Schema.Symbol, Schema.Unknown)]);

/** A string that is not blank once trimmed, kept as written. */
const NonBlankText = Schema.String.check(
  Schema.makeFilter((value: string) => value.trim().length > 0, { expected: 'a non-blank string' }),
);

/**
 * The text `String(value)` reads, or `null` when it throws: an object whose `toString` is not callable (JSON
 * can write `{"toString": null}`) has no text. The hand guards threw there; a value without text is refused here
 * like any other malformed value, so a filter never throws out of a decode.
 */
const textOf = (value: unknown): string | null => {
  try {
    return String(value);
  } catch {
    return null;
  }
};

/** A member of `values` as `String(value)` reads it: the store writes these columns as text. */
const Vocabulary = (values: ReadonlySet<string>, expected: string) =>
  Schema.Unknown.check(
    Schema.makeFilter(
      (value: unknown) => {
        const text = textOf(value);
        return text !== null && values.has(text);
      },
      { expected },
    ),
  );

const ObservationSourceSchema = KeyedStruct({
  confidence: Vocabulary(SOURCE_CONFIDENCES, 'a source confidence'),
  key: NonBlankText,
  mode: Vocabulary(SOURCE_MODES, 'a source mode'),
});

/**
 * A window list as the hand guard read it: each present window valid (a hole is skipped and kept), and no two
 * ids that are one store key. The store keys a window by its observation and its id, writing a lone UTF-16
 * surrogate as U+FFFD: two ids are the same here when they are one key there, so what this accepts, that key
 * accepts. An ill-formed id alone is not refused; a hole counts as one id (`undefined`), as it always did.
 */
const isStoredWindowList = (windows: readonly unknown[]): boolean => {
  const parsed = windows.map(parseProviderLimitWindow);
  return (
    !parsed.some((window) => window === null) &&
    new Set(parsed.map((window) => window?.id.toWellFormed())).size === parsed.length
  );
};

/** The windows of an observation: anything but a list reads as no window, as it always did. */
const StoredWindowsSchema = Schema.declare(
  (value: unknown): value is unknown => !Array.isArray(value) || isStoredWindowList(value),
  { expected: 'valid windows with distinct ids' },
);

const ProviderQuotaObservationSchema = KeyedStruct({
  accountScope: Schema.NullOr(Schema.String),
  machineId: NonBlankText,
  machineLabel: Schema.NullOr(Schema.String),
  observedAt: CanonicalTimestamp,
  plan: Schema.NullOr(Schema.String),
  providerGeneratedAt: Schema.NullOr(CanonicalTimestamp),
  providerKey: NonBlankText,
  providerLabel: NonBlankText,
  resetCreditSummary: Schema.optionalKey(ResetCreditSummary),
  source: ObservationSourceSchema,
  state: Vocabulary(STATUS_STATES, 'a provider status state'),
  windows: Schema.optional(StoredWindowsSchema),
});

const isStoredProviderQuotaObservation = storedGuard(ProviderQuotaObservationSchema);

export const parseProviderQuotaObservation = (value: unknown): ProviderQuotaObservation | null => {
  if (!(isStoredProviderQuotaObservation(value) && isRecord(value))) {
    return null;
  }
  const windows = Array.isArray(value.windows) ? value.windows.map((window: unknown) => window) : [];
  return { ...value, source: value.source, windows } as ProviderQuotaObservation;
};

// The usage store keeps the sha256 of `providerQuotaObservationFingerprintInput` as the dedup key of
// each quota observation, so this text must not change (`provider-quota.test.ts` freezes it). It is not
// merged with `canonicalJson` in `delegation-request.ts`: the browser imports this module, and that one
// would pull the delegation request validation into the browser bundle for one small function.
const canonicalize = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonicalize(value[key])]),
    );
  }
  return value;
};

export const providerQuotaObservationFingerprintInput = (observation: ProviderQuotaObservation): string =>
  JSON.stringify(
    canonicalize({
      plan: observation.plan,
      providerKey: observation.providerKey,
      resetCreditSummary: observation.resetCreditSummary,
      source: observation.source,
      state: observation.state,
      windows: [...observation.windows].sort((left, right) => left.id.localeCompare(right.id)),
    }),
  );

const projectProviderQuotaObservation = (observation: ProviderQuotaObservation): ProviderStatus => ({
  generatedAt: observation.observedAt,
  key: observation.accountScope ? `${observation.providerKey}:${observation.accountScope}` : observation.providerKey,
  label: observation.providerLabel,
  machineId: observation.machineId,
  ...(observation.machineLabel === null ? {} : { machineLabel: observation.machineLabel }),
  plan: observation.plan,
  ...(observation.resetCreditSummary ? { resetCreditsAvailable: observation.resetCreditSummary.availableCount } : {}),
  ...(observation.resetCreditSummary?.credits
    ? {
        resetCredits: observation.resetCreditSummary.credits.map((credit) => ({
          ...credit,
          daysLeft: null,
          title: 'Saved reset',
        })),
      }
    : {}),
  source: observation.source.confidence === 'authoritative' ? 'live-api' : 'local-history',
  state: observation.state,
  windows: observation.windows,
});

/** A stored latest reading: the first sighting plus the most recent time an identical reading confirmed it. */
export interface LatestProviderQuotaObservation {
  readonly lastObservedAt: string;
  readonly observation: ProviderQuotaObservation;
}

/**
 * Dates a latest reading by its most recent confirmation, not its first sighting. The store merges
 * identical consecutive readings into one row and only advances the last observation time, so a steady
 * provider re-confirmed every few minutes must not look as old as the moment it was first seen.
 */
export const projectLatestProviderQuotaObservation = ({
  lastObservedAt,
  observation,
}: LatestProviderQuotaObservation): ProviderStatus => {
  const provider = projectProviderQuotaObservation(observation);
  const confirmedAt = normalizeIsoTimestamp(lastObservedAt);
  return confirmedAt !== null && Date.parse(confirmedAt) > Date.parse(observation.observedAt)
    ? { ...provider, generatedAt: confirmedAt }
    : provider;
};

/** What the supersession rule reads from a stored latest head; the store maps its rows onto it. */
export interface ProviderQuotaHeadFacts {
  readonly accountScope: string | null;
  /** The most recent confirmation of the head's reading, as the latest read returns `lastObservedAt`. */
  readonly lastObservedAt: string;
  readonly machineId: string;
  readonly providerKey: string;
}

const quotaHeadGroupKey = ({ machineId, providerKey }: ProviderQuotaHeadFacts): string =>
  JSON.stringify([providerKey, machineId]);

/** The store keys the unscoped head by `accountScope ?? ''`, so an empty scope is unscoped too. */
const isUnscopedQuotaHead = ({ accountScope }: ProviderQuotaHeadFacts): boolean => (accountScope ?? '') === '';

/**
 * Drops a superseded unscoped head: for one provider and machine, the head without an account scope
 * is omitted when a scoped head of that provider and machine was confirmed at or after it.
 *
 * A collector that starts attributing its readings to an account (Codex app-server since its
 * fingerprint) leaves its earlier unscoped head behind, and the rollout backfill keeps writing
 * unscoped rows because rollouts carry no account identity, so the unscoped head cannot be deleted:
 * it would come back. Readers therefore apply this rule at the latest-heads read. An unscoped head
 * newer than every scoped head stays, since it may carry a fresher unattributed reading or an
 * auth-required state; a provider with only unscoped heads, and every scoped head, are untouched.
 * The order of `heads` is preserved. A confirmation that does not parse never supersedes and is
 * never superseded.
 */
export const withoutSupersededUnscopedQuotaHeads = <Head>(
  heads: readonly Head[],
  facts: (head: Head) => ProviderQuotaHeadFacts,
): Head[] => {
  const newestScopedConfirmation = new Map<string, number>();
  for (const head of heads) {
    const fact = facts(head);
    const confirmedAt = Date.parse(fact.lastObservedAt);
    if (isUnscopedQuotaHead(fact) || Number.isNaN(confirmedAt)) {
      continue;
    }
    const key = quotaHeadGroupKey(fact);
    newestScopedConfirmation.set(key, Math.max(confirmedAt, newestScopedConfirmation.get(key) ?? confirmedAt));
  }
  return heads.filter((head) => {
    const fact = facts(head);
    if (!isUnscopedQuotaHead(fact)) {
      return true;
    }
    const scopedConfirmedAt = newestScopedConfirmation.get(quotaHeadGroupKey(fact));
    const confirmedAt = Date.parse(fact.lastObservedAt);
    return scopedConfirmedAt === undefined || Number.isNaN(confirmedAt) || scopedConfirmedAt < confirmedAt;
  });
};

export class ProviderQuotaValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderQuotaValidationError';
  }
}

// The quota history wire schemas (plan 148 packet E2). They give the answers the hand parsers gave, pinned by
// `quota-executor-context-characterization.test.ts` and, at the contract seam, by the web contract's provider
// quota characterization; each parser still builds its result from the original values.

const HISTORY_REQUEST_KEYS: ReadonlySet<string> = new Set(['from', 'machineId', 'maximumPoints', 'providerKey', 'to']);

const hasOnlyKeys = (value: Record<string, unknown>, keys: ReadonlySet<string>): boolean =>
  Object.keys(value).every((key) => keys.has(key));

const ProviderQuotaHistoryRequestInputSchema = KeyedStruct({
  from: CanonicalTimestamp,
  machineId: Schema.optional(NonBlankText),
  // `null` reads as absent: the default applies.
  maximumPoints: Schema.optional(
    Schema.NullOr(
      Schema.Number.check(Schema.isInt(), Schema.isBetween({ maximum: PROVIDER_QUOTA_MAXIMUM_POINTS, minimum: 2 })),
    ),
  ),
  providerKey: Schema.optional(NonBlankText),
  to: CanonicalTimestamp,
}).check(
  Schema.makeFilter((request) => Date.parse(request.from) <= Date.parse(request.to), {
    expected: 'a range whose from is not after its to',
  }),
);

type ProviderQuotaHistoryRequestInput = typeof ProviderQuotaHistoryRequestInputSchema.Type;

/** The request a valid input stands for: the default point budget applied, the filters trimmed. */
const buildProviderQuotaHistoryRequest = (request: ProviderQuotaHistoryRequestInput): ProviderQuotaHistoryRequest => {
  const machineId = request.machineId === undefined ? undefined : request.machineId.trim();
  const providerKey = request.providerKey === undefined ? undefined : request.providerKey.trim();
  return {
    from: request.from,
    to: request.to,
    maximumPoints: Number(request.maximumPoints ?? PROVIDER_QUOTA_DEFAULT_MAXIMUM_POINTS),
    ...(machineId ? { machineId } : {}),
    ...(providerKey ? { providerKey } : {}),
  };
};

const decodeProviderQuotaHistoryRequest = decodeOwned(ProviderQuotaHistoryRequestInputSchema);

/**
 * The decoded side of a wire schema below: the value its transformation builds from an input the input schema
 * accepted. A plain record guard, so a read decodes its input once and not the built value a second time.
 */
const BuiltRecord = <T>(expected: string) =>
  Schema.declare((value: unknown): value is T => isRecord(value), { expected });

/** A quota history request as `parseProviderQuotaHistoryRequest` returns it. Exported for the web contract. */
export const ProviderQuotaHistoryRequestSchema = ProviderQuotaHistoryRequestInputSchema.pipe(
  Schema.decodeTo(
    BuiltRecord<ProviderQuotaHistoryRequest>('a normalized quota history request'),
    SchemaTransformation.transform<ProviderQuotaHistoryRequest, ProviderQuotaHistoryRequestInput>({
      decode: buildProviderQuotaHistoryRequest,
      // Never run by a decode; a plain copy, since an interface carries no symbol index.
      encode: (request) => ({ ...request }),
    }),
  ),
);

/**
 * Throws the message of a refused request: the first fault in the order the request has always been read
 * (object, keys and range, order, point budget, filters). It only picks the message; the schema has already
 * refused the value.
 */
const refuseProviderQuotaHistoryRequest = (value: unknown): never => {
  if (
    !(isRecord(value) && hasOnlyKeys(value, HISTORY_REQUEST_KEYS) && isTimestamp(value.from) && isTimestamp(value.to))
  ) {
    throw new ProviderQuotaValidationError('Quota history requires valid from and to timestamps');
  }
  if (Date.parse(value.from) > Date.parse(value.to)) {
    throw new ProviderQuotaValidationError('Quota history from must not be after to');
  }
  const maximumPoints = value.maximumPoints ?? PROVIDER_QUOTA_DEFAULT_MAXIMUM_POINTS;
  if (
    !Number.isSafeInteger(maximumPoints) ||
    Number(maximumPoints) < 2 ||
    Number(maximumPoints) > PROVIDER_QUOTA_MAXIMUM_POINTS
  ) {
    throw new ProviderQuotaValidationError(
      `Quota history maximumPoints must be between 2 and ${PROVIDER_QUOTA_MAXIMUM_POINTS}`,
    );
  }
  throw new ProviderQuotaValidationError('Quota history filters must be non-empty strings');
};

export const parseProviderQuotaHistoryRequest = (value: unknown): ProviderQuotaHistoryRequest => {
  const decoded = decodeProviderQuotaHistoryRequest(value);
  if (Result.isFailure(decoded)) {
    return refuseProviderQuotaHistoryRequest(value);
  }
  return buildProviderQuotaHistoryRequest(value as ProviderQuotaHistoryRequestInput);
};

/** A list whose present entries `decode` accepts; a hole is skipped and kept, where `Schema.Array` refuses it. */
const HoleTolerantList = <S extends Schema.ConstraintDecoder<unknown>>(entry: S, expected: string) => {
  const decode = decodeOwned(entry);
  return Schema.declare(
    (value: unknown): value is readonly (S['Type'] | undefined)[] =>
      Array.isArray(value) && value.every((item) => Result.isSuccess(decode(item))),
    { expected },
  );
};

const HistoryPointSchema = KeyedStruct({
  accountScope: Schema.NullOr(Schema.String),
  blocked: Schema.Boolean,
  firstObservedAt: CanonicalTimestamp,
  group: Schema.NullOr(NonBlankText),
  lastObservedAt: CanonicalTimestamp,
  limitSeconds: Schema.NullOr(Schema.Number.check(Schema.isGreaterThan(0))),
  machineId: NonBlankText,
  machineLabel: Schema.NullOr(Schema.String),
  plan: Schema.optionalKey(Schema.NullOr(Schema.String)),
  providerKey: NonBlankText,
  providerLabel: NonBlankText,
  resetAt: Schema.NullOr(CanonicalTimestamp),
  resumed: Schema.optionalKey(Schema.Literal(true)),
  source: ObservationSourceSchema,
  usedPercent: Schema.NullOr(Schema.Number.check(Schema.isBetween({ maximum: 100, minimum: 0 }))),
  windowId: NonBlankText,
  windowLabel: NonBlankText,
});

const HistoryCoverageSchema = KeyedStruct({
  accountScope: Schema.NullOr(Schema.String),
  firstObservedAt: CanonicalTimestamp,
  largestGapMs: Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0)),
  lastObservedAt: CanonicalTimestamp,
  machineId: NonBlankText,
  pointCount: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  providerKey: NonBlankText,
  sourceConfidence: Vocabulary(SOURCE_CONFIDENCES, 'a source confidence'),
  sourceKey: NonBlankText,
  windowId: NonBlankText,
});

const ProviderQuotaHistoryResultInputSchema = KeyedStruct({
  coverage: HoleTolerantList(HistoryCoverageSchema, 'quota coverage rows'),
  generatedAt: CanonicalTimestamp,
  // The providers are read with `generatedAt` as one provider status dataset (the filter below).
  latest: Schema.declare((value: unknown): value is readonly unknown[] => Array.isArray(value), {
    expected: 'a list of provider statuses',
  }),
  points: HoleTolerantList(HistoryPointSchema, 'quota history points'),
  skipped: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  truncated: Schema.Boolean,
}).check(
  Schema.makeFilter(
    (result) =>
      parseProviderStatusDataset({ generatedAt: result.generatedAt, providers: result.latest, schemaVersion: 1 }) !==
      null,
    { expected: 'latest provider statuses' },
  ),
);

type ProviderQuotaHistoryResultInput = typeof ProviderQuotaHistoryResultInputSchema.Type;

/** The result a valid input stands for: copies of its lists (holes kept), the statuses as given. */
const buildProviderQuotaHistoryResult = (result: ProviderQuotaHistoryResultInput): ProviderQuotaHistoryResult => ({
  coverage: result.coverage.map((row) => row) as ProviderQuotaCoverage[],
  generatedAt: result.generatedAt,
  latest: result.latest as ProviderStatus[],
  points: result.points.map((point) => ({ ...point, source: point?.source })) as ProviderQuotaHistoryPoint[],
  skipped: Number(result.skipped),
  truncated: result.truncated,
});

const decodeProviderQuotaHistoryResult = decodeOwned(ProviderQuotaHistoryResultInputSchema);

/** A quota history result as `parseProviderQuotaHistoryResult` returns it. Exported for the web contract. */
export const ProviderQuotaHistoryResultSchema = ProviderQuotaHistoryResultInputSchema.pipe(
  Schema.decodeTo(
    BuiltRecord<ProviderQuotaHistoryResult>('a quota history result'),
    SchemaTransformation.transform<ProviderQuotaHistoryResult, ProviderQuotaHistoryResultInput>({
      decode: buildProviderQuotaHistoryResult,
      // Never run by a decode; plain copies, since an interface carries no symbol index.
      encode: ({ coverage, points, ...result }) => ({
        ...result,
        coverage: coverage.map((row) => ({ ...row })),
        points: points.map((point) => ({ ...point, source: { ...point.source } })),
      }),
    }),
  ),
);

export const parseProviderQuotaHistoryResult = (value: unknown): ProviderQuotaHistoryResult => {
  if (Result.isFailure(decodeProviderQuotaHistoryResult(value))) {
    throw new ProviderQuotaValidationError('Invalid quota history result');
  }
  return buildProviderQuotaHistoryResult(value as ProviderQuotaHistoryResultInput);
};

const pointTime = (point: ProviderQuotaHistoryPoint): number => Date.parse(point.firstObservedAt);

// A missing percentage breaks the line without implying a gap or a reset.
// A deadline can be revised every poll. Only a measured drop shows a new usage run.
const quotaBoundary = (
  previous: ProviderQuotaHistoryPoint,
  point: ProviderQuotaHistoryPoint,
  maximumGapMs: number,
): ProviderQuotaSegment['breakReason'] | undefined => {
  if (point.resumed || (previous.plan ?? null) !== (point.plan ?? null)) {
    return null;
  }
  if (pointTime(point) - Date.parse(previous.lastObservedAt) > maximumGapMs) {
    return 'gap';
  }
  if (point.usedPercent === null || previous.usedPercent === null) {
    if (point.usedPercent !== previous.usedPercent) {
      return null;
    }
    return undefined;
  }
  if (point.usedPercent < previous.usedPercent) {
    return 'reset';
  }
  return undefined;
};

const chronological = (left: ProviderQuotaHistoryPoint, right: ProviderQuotaHistoryPoint): number =>
  pointTime(left) - pointTime(right);

export const segmentProviderQuotaHistoryPoints = (
  points: ProviderQuotaHistoryPoint[],
  maximumGapMs = PROVIDER_QUOTA_LIVE_GAP_MS,
): ProviderQuotaSegment[] => {
  // Readers can reconcile several sources into one window before segmenting it.
  const series = Map.groupBy(points.toSorted(chronological), (point) =>
    JSON.stringify([point.providerKey, point.machineId, point.accountScope, point.windowId]),
  );
  const segments: ProviderQuotaSegment[] = [];
  for (const rows of series.values()) {
    let current: ProviderQuotaSegment | undefined;
    for (const point of rows) {
      const previous = current?.points.at(-1);
      const boundary = previous && quotaBoundary(previous, point, maximumGapMs);
      if (current && boundary === undefined) {
        current.points.push(point);
      } else {
        current = { breakReason: boundary ?? null, points: [point] };
        segments.push(current);
      }
    }
  }
  return segments;
};

const samplingPriorities = (points: ProviderQuotaHistoryPoint[], maximumGapMs: number): Iterable<number>[] => {
  const blocked: number[] = [];
  const unknown: number[] = [];
  const boundaries = new Set<number>();
  let lowest = 0;
  let highest = 0;
  for (const [index, point] of points.entries()) {
    const previous = points[index - 1];
    const next = points[index + 1];
    if ((point.usedPercent ?? Number.POSITIVE_INFINITY) < (points[lowest]?.usedPercent ?? Number.POSITIVE_INFINITY)) {
      lowest = index;
    }
    if ((point.usedPercent ?? Number.NEGATIVE_INFINITY) > (points[highest]?.usedPercent ?? Number.NEGATIVE_INFINITY)) {
      highest = index;
    }
    if (point.blocked && !(previous?.blocked && next?.blocked)) {
      blocked.push(index);
    }
    if (point.usedPercent === null && (previous?.usedPercent !== null || next?.usedPercent !== null)) {
      unknown.push(index);
    }
    if (previous && quotaBoundary(previous, point, maximumGapMs) !== undefined) {
      boundaries.add(index - 1);
      boundaries.add(index);
    }
  }

  return [[0], [highest], blocked, [lowest], unknown, boundaries, points.keys()];
};

// Split each priority level equally. Short streams give their unused slots to longer ones.
const samplePriority = (streams: { available: number[]; selected: Set<number> }[], budget: number): number => {
  let remaining = budget;
  streams.sort((left, right) => left.available.length - right.available.length);
  for (const [index, { available, selected }] of streams.entries()) {
    const share = Math.floor(remaining / (streams.length - index));
    const count = Math.min(share, available.length);
    // When even the boundaries exceed the budget, spread the slots over the entire run.
    for (let slot = 0; slot < count; slot++) {
      selected.add(available[Math.floor(((slot + 0.5) * available.length) / count)]!);
    }
    remaining -= count;
  }
  return remaining;
};

export const downsampleProviderQuotaHistoryPoints = (
  input: ProviderQuotaHistoryPoint[],
  maximumPoints: number,
  maximumGapMs = PROVIDER_QUOTA_LIVE_GAP_MS,
): { points: ProviderQuotaHistoryPoint[]; truncated: boolean } => {
  const points = input.toSorted(chronological);
  if (points.length <= maximumPoints) {
    return { points, truncated: false };
  }
  const streams = Map.groupBy(points, (point) =>
    JSON.stringify([point.providerKey, point.machineId, point.accountScope, point.source.key, point.windowId]),
  );
  if (streams.size >= maximumPoints) {
    const latest = [...streams.values()].map((rows) => rows.at(-1)!);
    return { points: latest.sort(chronological).slice(streams.size - maximumPoints), truncated: true };
  }

  // Keep every latest reading, then the starts, peaks and blocked periods of every stream
  // before spending any remaining slots on less informative readings.
  const samples = [...streams.values()].map((rows) => ({
    rows,
    priorities: samplingPriorities(rows, maximumGapMs),
    selected: new Set([rows.length - 1]),
  }));
  let remaining = maximumPoints - samples.length;
  for (const level of samples[0]!.priorities.keys()) {
    if (remaining === 0) {
      break;
    }
    const choices = samples.map(({ priorities, selected }) => ({
      available: [...priorities[level]!].filter((index) => !selected.has(index)),
      selected,
    }));
    remaining = samplePriority(choices, remaining);
  }
  const sampled = samples.flatMap(({ rows, selected }) => rows.filter((_, index) => selected.has(index)));
  return { points: sampled.sort(chronological), truncated: true };
};
