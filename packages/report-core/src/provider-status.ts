import { type CanonicalInstant, canonicalInstantFromDate } from './canonical-instant';
import { isRecord } from './datasets';
import {
  type QuotaWindowDuration,
  quotaWindowDurationFromMinutes,
  quotaWindowDurationFromSeconds,
  quotaWindowGroup,
  quotaWindowLabel,
} from './quota-window-duration';

const CODEX_PROVIDER_PATTERN = /codex/i;
const CLAUDE_PROVIDER_PATTERN = /claude/i;
const CURSOR_PROVIDER_PATTERN = /cursor/i;
const OPENCODE_PROVIDER_PATTERN = /opencode/i;
const RTK_PROVIDER_PATTERN = /rtk/i;
const GEMINI_PROVIDER_PATTERN = /gemini/i;
const PROVIDER_KEY_PATTERNS: { key: string; pattern: RegExp }[] = [
  { key: 'codex', pattern: CODEX_PROVIDER_PATTERN },
  { key: 'claude', pattern: CLAUDE_PROVIDER_PATTERN },
  { key: 'cursor', pattern: CURSOR_PROVIDER_PATTERN },
  { key: 'opencode', pattern: OPENCODE_PROVIDER_PATTERN },
  { key: 'rtk', pattern: RTK_PROVIDER_PATTERN },
  { key: 'gemini', pattern: GEMINI_PROVIDER_PATTERN },
];

export const providerStatusKeyForUsage = (harness: string, provider: string): string => {
  const text = `${harness} ${provider}`;
  return PROVIDER_KEY_PATTERNS.find(({ pattern }) => pattern.test(text))?.key ?? text.toLowerCase().trim();
};

/**
 * Provider-family labels. Quota and billing belong to the provider (`CONTEXT.md` **Provider**), so
 * Claude is "Claude" here, not the harness "Claude Code".
 */
const PROVIDER_FAMILY_LABELS = {
  claude: 'Claude',
  codex: 'Codex',
  cursor: 'Cursor',
  gemini: 'Gemini',
  opencode: 'OpenCode',
  rtk: 'RTK',
} as const;

const isProviderFamilyKey = (key: string): key is keyof typeof PROVIDER_FAMILY_LABELS =>
  Object.hasOwn(PROVIDER_FAMILY_LABELS, key);

/** The label of a provider family key; a family outside the table keeps `fallback`, its key by default. */
export const providerFamilyLabel = (key: string, fallback: string = key): string =>
  isProviderFamilyKey(key) ? PROVIDER_FAMILY_LABELS[key] : fallback;

export const providerStatusScopeKey = (providerKey: string, machineId?: string): string =>
  `${providerKey.split(':')[0] ?? providerKey}|${machineId ?? ''}`;

export type ProviderStatusState = 'ok' | 'partial' | 'auth-required' | 'unsupported' | 'stale' | 'error';

export type ProviderLimitWindowScope = 'global' | 'model' | 'provider' | 'unknown';

export interface ProviderLimitWindow {
  blocked: boolean;
  group: string | null;
  id: string;
  label: string;
  limitSeconds: number | null;
  remainingPercent: number | null;
  resetsAt: string | null;
  scope: ProviderLimitWindowScope;
  usedPercent: number | null;
}

export interface ProviderResetCredit {
  daysLeft: number | null;
  expiresAt: string | null;
  grantedAt: string | null;
  status: string;
  title: string;
}

export interface ProviderStatus {
  accountLabel?: string | null;
  creditsBalance?: string | null;
  generatedAt: string;
  key: string;
  label: string;
  machineId?: string;
  machineLabel?: string;
  plan?: string | null;
  resetCredits?: ProviderResetCredit[];
  resetCreditsAvailable?: number | null;
  source: 'local-history' | 'live-api' | 'manual' | 'unsupported';
  state: ProviderStatusState;
  warnings?: string[];
  windows: ProviderLimitWindow[];
}

export interface ProviderStatusDataset {
  generatedAt: string;
  providers: ProviderStatus[];
  schemaVersion: 1;
}

export type ProviderStatusFacet = ProviderStatusDataset;

export interface CodexRateLimitStatusInput {
  accountId?: string | null;
  generatedAt: Date | string;
  machineId?: string;
  machineLabel?: string;
  rateLimits: unknown;
  source: ProviderStatus['source'];
}

export const PROVIDER_STATUS_SCHEMA_VERSION = 1 as const;
export const LIVE_PROVIDER_STATUS_MAX_AGE_MS = 15 * 60 * 1000;

const STATE_RANK: Record<ProviderStatusState, number> = {
  error: 0,
  'auth-required': 1,
  stale: 2,
  partial: 3,
  unsupported: 4,
  ok: 5,
};

const PROVIDER_STATUS_SOURCES: Record<ProviderStatus['source'], true> = {
  'local-history': true,
  'live-api': true,
  manual: true,
  unsupported: true,
};

const PROVIDER_LIMIT_WINDOW_SCOPES: Record<ProviderLimitWindowScope, true> = {
  global: true,
  model: true,
  provider: true,
  unknown: true,
};

export const normalizeIsoTimestamp = (value: unknown): CanonicalInstant | null => {
  // An object other than a Date carries no instant, and `String()` of one may throw.
  if (
    value === null ||
    value === undefined ||
    value === '' ||
    (typeof value === 'object' && !(value instanceof Date))
  ) {
    return null;
  }
  const numericValue = typeof value === 'number' ? value : Number.NaN;
  const date = typeof value === 'number' ? new Date(numericValue) : new Date(String(value));
  return Number.isFinite(date.getTime()) ? canonicalInstantFromDate(date) : null;
};

export const normalizeUnixSecondsTimestamp = (value: unknown): CanonicalInstant | null => {
  const numericValue =
    typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : Number.NaN;
  return Number.isFinite(numericValue) ? normalizeIsoTimestamp(numericValue * 1000) : normalizeIsoTimestamp(value);
};

export const clampPercent = (value: unknown): number | null => {
  // `Number(null)` and `Number('')` are both 0, so a bare finiteness check silently turns a missing
  // percentage into "nothing used". Absent must stay absent — a provider that stopped reporting a
  // window is not a provider at zero.
  // Only a number or a numeric string is a percentage, and `Number()` of an object may throw. A blank
  // string is no number either, though `Number('  ')` is 0.
  if (!(typeof value === 'number' || (typeof value === 'string' && value.trim() !== ''))) {
    return null;
  }
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return null;
  }
  return Math.min(100, Math.max(0, numeric));
};

export const remainingPercentFromUsed = (usedPercent: number | null): number | null =>
  usedPercent === null ? null : Math.max(0, 100 - usedPercent);

/**
 * The consumed share at which a quota window warns, on every surface. There is no percentage
 * "danger": red means blocked, which a provider states rather than a threshold guesses.
 */
export const QUOTA_WARNING_USED_PERCENT = 80;

export type LimitWindowSeverity = 'danger' | 'warning' | 'ok' | 'unknown';

type LimitWindowPercents = Pick<ProviderLimitWindow, 'remainingPercent' | 'usedPercent'>;

/**
 * The consumed share of a window: its used figure, else the complement of a remaining-only
 * reading, else null. Unmeasured stays null; it is never a window at zero.
 */
export const limitWindowUsedPercent = (window: LimitWindowPercents): number | null => {
  if (window.usedPercent !== null) {
    return window.usedPercent;
  }
  return window.remainingPercent === null ? null : Math.max(0, 100 - window.remainingPercent);
};

/** The mirror of `limitWindowUsedPercent`: the remaining figure, else the complement of the used one. */
export const limitWindowRemainingPercent = (window: LimitWindowPercents): number | null =>
  window.remainingPercent ?? remainingPercentFromUsed(window.usedPercent);

/**
 * One window's own pressure: blocked is danger, an unmeasured window is unknown, and a measured
 * one warns from `QUOTA_WARNING_USED_PERCENT`.
 */
export const limitWindowSeverity = (
  window: LimitWindowPercents & Pick<ProviderLimitWindow, 'blocked'>,
): LimitWindowSeverity => {
  if (window.blocked) {
    return 'danger';
  }
  const usedPercent = limitWindowUsedPercent(window);
  if (usedPercent === null) {
    return 'unknown';
  }
  return usedPercent >= QUOTA_WARNING_USED_PERCENT ? 'warning' : 'ok';
};

export const labelForLimitWindow = (limitSeconds: number | null, fallback = 'Quota window'): string =>
  quotaWindowLabel(quotaWindowDurationFromSeconds(limitSeconds), fallback);

export const windowGroupForLimitSeconds = (limitSeconds: number | null): string | null =>
  quotaWindowGroup(quotaWindowDurationFromSeconds(limitSeconds));

const optionalString = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value : null);

const limitSecondsFromWindow = (record: Record<string, unknown>): QuotaWindowDuration | null => {
  if (record.limit_window_seconds !== undefined) {
    return quotaWindowDurationFromSeconds(record.limit_window_seconds);
  }
  if (record.window_seconds !== undefined) {
    return quotaWindowDurationFromSeconds(record.window_seconds);
  }
  return quotaWindowDurationFromMinutes(record.window_minutes);
};

/**
 * A window's reset instant, kept only when the window validator accepts it: an instant past year 9999
 * is a date `normalizeUnixSecondsTimestamp` reads but writes with an extended year no consumer takes.
 */
const limitWindowResetInstant = (value: unknown): string | null => {
  const instant = normalizeUnixSecondsTimestamp(value);
  return instant !== null && isValidTimestamp(instant) ? instant : null;
};

/** A credit count: a finite, non-negative number or numeric string. A blank string is absent, never 0. */
const creditCount = (value: unknown): number | null => {
  const count =
    typeof value === 'number' || (typeof value === 'string' && value.trim() !== '') ? Number(value) : Number.NaN;
  return Number.isFinite(count) && count >= 0 ? count : null;
};

const blockedFromWindow = (record: Record<string, unknown>): boolean =>
  record.limit_reached === true || record.allowed === false || record.blocked === true;

export const normalizeProviderLimitWindow = (input: {
  blocked?: boolean;
  fallbackLabel?: string;
  fallbackLimitSeconds?: number | null;
  id: string;
  raw: unknown;
  scope?: ProviderLimitWindowScope;
}): ProviderLimitWindow | null => {
  if (!isRecord(input.raw)) {
    return null;
  }
  const limitSeconds = limitSecondsFromWindow(input.raw) ?? quotaWindowDurationFromSeconds(input.fallbackLimitSeconds);
  const usedPercent = clampPercent(input.raw.used_percent);
  const resetsAt = limitWindowResetInstant(input.raw.reset_at) ?? limitWindowResetInstant(input.raw.resets_at);
  const explicitLabel = optionalString(input.raw.label) ?? optionalString(input.raw.title);
  const blocked = input.blocked === true || blockedFromWindow(input.raw) || usedPercent === 100;
  return {
    id: input.id,
    label: explicitLabel ?? labelForLimitWindow(limitSeconds, input.fallbackLabel ?? input.id),
    group: windowGroupForLimitSeconds(limitSeconds),
    limitSeconds,
    resetsAt,
    usedPercent,
    remainingPercent: remainingPercentFromUsed(usedPercent),
    blocked,
    scope: input.scope ?? 'unknown',
  };
};

const normalizeCodexWindow = (
  id: string,
  raw: unknown,
  fallbackLabel: string,
  scope: ProviderLimitWindowScope,
  blocked = false,
): ProviderLimitWindow | null => normalizeProviderLimitWindow({ id, raw, fallbackLabel, scope, blocked });

const additionalRateLimits = (rateLimits: Record<string, unknown>): ProviderLimitWindow[] => {
  const additional = rateLimits.additional_rate_limits;
  if (!Array.isArray(additional)) {
    return [];
  }
  const windows: ProviderLimitWindow[] = [];
  for (const [index, item] of additional.entries()) {
    if (!isRecord(item)) {
      continue;
    }
    // In the form the store holds: it writes a lone UTF-16 surrogate as U+FFFD, so the window id built
    // from this name is the id the store keeps, and two names the store would merge give one id here.
    const group = (
      optionalString(item.limit_name) ??
      optionalString(item.model) ??
      optionalString(item.group) ??
      optionalString(item.name) ??
      `additional-${index + 1}`
    ).toWellFormed();
    const rateLimit = isRecord(item.rate_limit) ? item.rate_limit : item;
    const blocked = blockedFromWindow(rateLimit);
    const primary = normalizeCodexWindow(
      `${group}:primary`,
      rateLimit.primary_window ?? rateLimit.primary,
      `${group} primary`,
      'model',
      blocked,
    );
    const secondary = normalizeCodexWindow(
      `${group}:secondary`,
      rateLimit.secondary_window ?? rateLimit.secondary,
      `${group} secondary`,
      'model',
      blocked,
    );
    for (const window of [primary, secondary]) {
      if (window) {
        windows.push({ ...window, group });
      }
    }
  }
  return windows;
};

const rootRateLimitRecord = (payload: unknown): Record<string, unknown> | null => {
  if (!isRecord(payload)) {
    return null;
  }
  return isRecord(payload.rate_limit) ? payload.rate_limit : payload;
};

/** The windows the quota store keeps per observation (`provider-quota-store.ts`); past it a line is left out. */
const MAX_CODEX_STATUS_WINDOWS = 256;

/**
 * The windows in reading order, each id once: the first window that claims an id is kept and later ones
 * are left out, because the quota store keys a window by its observation and its id.
 */
const firstWindowPerId = (windows: ReadonlyArray<ProviderLimitWindow | null>): ProviderLimitWindow[] => {
  const ids = new Set<string>();
  return windows.filter((window): window is ProviderLimitWindow => {
    if (window === null || ids.has(window.id)) {
      return false;
    }
    ids.add(window.id);
    return true;
  });
};

const deriveState = (windows: ProviderLimitWindow[], warnings: string[] = []): ProviderStatusState => {
  if (warnings.length && !windows.length) {
    return 'partial';
  }
  if (windows.some((window) => window.blocked)) {
    return 'partial';
  }
  return windows.length ? 'ok' : 'partial';
};

/**
 * The status one Codex rate-limit payload carries, for both Codex readers, or `null`. A field no valid
 * value can be read from is absent, and a status the status validator would refuse is never returned.
 */
export const normalizeCodexRateLimitStatus = (input: CodexRateLimitStatusInput): ProviderStatus | null => {
  const payload = isRecord(input.rateLimits) ? input.rateLimits : null;
  const rateLimits = rootRateLimitRecord(input.rateLimits);
  if (!rateLimits) {
    return null;
  }
  const generatedAt = normalizeIsoTimestamp(input.generatedAt) ?? new Date().toISOString();
  // Identity comes from the request, not the line: a blank value is carried as none, so it never makes the
  // status one the validator refuses, and the line is never dropped for it.
  const accountId = optionalString(input.accountId);
  const machineId = optionalString(input.machineId);
  const machineLabel = optionalString(input.machineLabel);
  const blocked = blockedFromWindow(rateLimits);
  const primary = normalizeCodexWindow(
    'primary',
    rateLimits.primary_window ?? rateLimits.primary,
    '5h',
    'global',
    blocked,
  );
  const secondary = normalizeCodexWindow(
    'secondary',
    rateLimits.secondary_window ?? rateLimits.secondary,
    'Weekly',
    'global',
    blocked,
  );
  const windows = firstWindowPerId([
    primary,
    secondary,
    ...additionalRateLimits(rateLimits),
    ...(payload && payload !== rateLimits ? additionalRateLimits(payload) : []),
  ]);
  // One bound for both readers: a line with more windows than the store keeps per observation is left out.
  if (windows.length > MAX_CODEX_STATUS_WINDOWS) {
    return null;
  }
  const creditsValue = creditCount(rateLimits.credits);
  const warnings = windows.length ? [] : ['No quota windows were present in the latest Codex rate limit payload.'];
  const status: ProviderStatus = {
    key: accountId ? `codex:${accountId}` : 'codex',
    label: 'Codex',
    generatedAt,
    source: input.source,
    state: deriveState(windows, warnings),
    plan: optionalString(rateLimits.plan_type) ?? optionalString(payload?.plan_type) ?? null,
    ...(accountId ? { accountLabel: accountId } : {}),
    ...(machineId === null ? {} : { machineId }),
    ...(machineLabel === null ? {} : { machineLabel }),
    ...(creditsValue === null ? {} : { creditsBalance: String(creditsValue), resetCreditsAvailable: creditsValue }),
    ...(warnings.length ? { warnings } : {}),
    windows,
  };
  return isProviderStatus(status) ? status : null;
};

export const daysLeftUntil = (expiresAt: string | null, now = new Date()): number | null => {
  if (!expiresAt) {
    return null;
  }
  const expiresTime = new Date(expiresAt).getTime();
  if (!Number.isFinite(expiresTime)) {
    return null;
  }
  return Math.max(0, Math.ceil((expiresTime - now.getTime()) / 86_400_000));
};

export const normalizeProviderResetCredit = (value: unknown, now = new Date()): ProviderResetCredit | null => {
  if (!isRecord(value)) {
    return null;
  }
  const expiresAt = normalizeIsoTimestamp(value.expires_at ?? value.expiresAt);
  return {
    title: optionalString(value.title) ?? 'Reset credit',
    status: optionalString(value.status) ?? 'unknown',
    grantedAt: normalizeIsoTimestamp(value.granted_at ?? value.grantedAt),
    expiresAt,
    daysLeft: daysLeftUntil(expiresAt, now),
  };
};

const resetCreditRowsFromPayload = (payload: unknown): unknown[] | null => {
  if (Array.isArray(payload)) {
    return payload;
  }
  if (!isRecord(payload)) {
    return null;
  }
  const nested = isRecord(payload) ? payload.rate_limit_reset_credits : null;
  if (Array.isArray(nested)) {
    return nested;
  }
  if (isRecord(nested) && Array.isArray(nested.credits)) {
    return nested.credits;
  }
  return Array.isArray(payload.credits) ? payload.credits : null;
};

export const normalizeProviderResetCredits = (payload: unknown, now = new Date()): ProviderResetCredit[] => {
  const rows = resetCreditRowsFromPayload(payload);
  if (!Array.isArray(rows)) {
    return [];
  }
  return rows.map((row) => normalizeProviderResetCredit(row, now)).filter((row) => row !== null);
};

export const earliestResetCreditExpiry = (credits: ProviderResetCredit[]): string | null => {
  let earliest: string | null = null;
  for (const credit of credits) {
    if (!credit.expiresAt) {
      continue;
    }
    if (!earliest || new Date(credit.expiresAt).getTime() < new Date(earliest).getTime()) {
      earliest = credit.expiresAt;
    }
  }
  return earliest;
};

export const createProviderStatusDataset = (
  providers: ProviderStatus[],
  generatedAt = new Date(),
): ProviderStatusDataset => ({
  schemaVersion: PROVIDER_STATUS_SCHEMA_VERSION,
  generatedAt: generatedAt.toISOString(),
  providers,
});

const isProviderStatusState = (value: unknown): value is ProviderStatusState =>
  typeof value === 'string' && Object.hasOwn(STATE_RANK, value);

const isProviderStatusSource = (value: unknown): value is ProviderStatus['source'] =>
  typeof value === 'string' && Object.hasOwn(PROVIDER_STATUS_SOURCES, value);

const isProviderLimitWindowScope = (value: unknown): value is ProviderLimitWindowScope =>
  typeof value === 'string' && Object.hasOwn(PROVIDER_LIMIT_WINDOW_SCOPES, value);

const rfc3339TimestampPattern =
  /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

const daysInMonth = (year: number, month: number): number => {
  if (month === 2) {
    const isLeapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return isLeapYear ? 29 : 28;
  }
  return new Set([4, 6, 9, 11]).has(month) ? 30 : 31;
};

const isValidTimestamp = (value: unknown): value is string => {
  if (typeof value !== 'string') {
    return false;
  }
  const match = value.match(rfc3339TimestampPattern);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return day >= 1 && day <= daysInMonth(year, month) && Number.isFinite(new Date(value).getTime());
};

const isNullableTimestamp = (value: unknown): value is string | null => value === null || isValidTimestamp(value);

const isFiniteNumberInRange = (value: unknown, minimum: number, maximum = Number.POSITIVE_INFINITY) =>
  typeof value === 'number' && Number.isFinite(value) && value >= minimum && value <= maximum;

const isNullablePercentage = (value: unknown): value is number | null =>
  value === null || isFiniteNumberInRange(value, 0, 100);

const isNullablePositiveNumber = (value: unknown): value is number | null =>
  value === null || isFiniteNumberInRange(value, Number.MIN_VALUE);

const isNullableNonNegativeNumber = (value: unknown): value is number | null =>
  value === null || isFiniteNumberInRange(value, 0);

const isOptionalNullableString = (value: unknown): value is string | null | undefined =>
  value === undefined || value === null || typeof value === 'string';

const isNonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

const isOptionalNonEmptyString = (value: unknown): value is string | undefined =>
  value === undefined || isNonEmptyString(value);

const isOptionalNonEmptyStringArray = (value: unknown): value is string[] | undefined =>
  value === undefined || (Array.isArray(value) && value.every(isNonEmptyString));

const PROVIDER_STATUS_DATASET_KEYS = new Set(['generatedAt', 'providers', 'schemaVersion']);
const PROVIDER_STATUS_KEYS = new Set([
  'accountLabel',
  'creditsBalance',
  'generatedAt',
  'key',
  'label',
  'machineId',
  'machineLabel',
  'plan',
  'resetCredits',
  'resetCreditsAvailable',
  'source',
  'state',
  'warnings',
  'windows',
]);
const PROVIDER_RESET_CREDIT_KEYS = new Set(['daysLeft', 'expiresAt', 'grantedAt', 'status', 'title']);
const PROVIDER_LIMIT_WINDOW_KEYS = new Set([
  'blocked',
  'group',
  'id',
  'label',
  'limitSeconds',
  'remainingPercent',
  'resetsAt',
  'scope',
  'usedPercent',
]);
const hasOnlyKeys = (value: Record<string, unknown>, keys: ReadonlySet<string>): boolean =>
  Object.keys(value).every((key) => keys.has(key));

const isProviderResetCredit = (value: unknown): value is ProviderResetCredit => {
  if (!isRecord(value)) {
    return false;
  }
  return (
    hasOnlyKeys(value, PROVIDER_RESET_CREDIT_KEYS) &&
    typeof value.title === 'string' &&
    typeof value.status === 'string' &&
    isNullableTimestamp(value.grantedAt) &&
    isNullableTimestamp(value.expiresAt) &&
    isNullableNonNegativeNumber(value.daysLeft)
  );
};

const isProviderLimitWindow = (value: unknown): value is ProviderLimitWindow => {
  if (!isRecord(value)) {
    return false;
  }
  return (
    hasOnlyKeys(value, PROVIDER_LIMIT_WINDOW_KEYS) &&
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.label) &&
    typeof value.blocked === 'boolean' &&
    isProviderLimitWindowScope(value.scope) &&
    isNullablePercentage(value.usedPercent) &&
    isNullablePercentage(value.remainingPercent) &&
    isNullableTimestamp(value.resetsAt) &&
    isNullablePositiveNumber(value.limitSeconds) &&
    (value.group === null || isNonEmptyString(value.group))
  );
};

export const parseProviderLimitWindow = (value: unknown): ProviderLimitWindow | null =>
  isProviderLimitWindow(value) ? value : null;

const isProviderStatus = (provider: unknown): provider is ProviderStatus => {
  if (!isRecord(provider)) {
    return false;
  }
  return (
    hasOnlyKeys(provider, PROVIDER_STATUS_KEYS) &&
    isNonEmptyString(provider.key) &&
    isNonEmptyString(provider.label) &&
    isValidTimestamp(provider.generatedAt) &&
    isProviderStatusSource(provider.source) &&
    isProviderStatusState(provider.state) &&
    isOptionalNullableString(provider.accountLabel) &&
    isOptionalNullableString(provider.creditsBalance) &&
    isOptionalNullableString(provider.plan) &&
    isOptionalNonEmptyString(provider.machineId) &&
    isOptionalNonEmptyString(provider.machineLabel) &&
    isOptionalNonEmptyStringArray(provider.warnings) &&
    (provider.resetCredits === undefined ||
      (Array.isArray(provider.resetCredits) && provider.resetCredits.every(isProviderResetCredit))) &&
    (provider.resetCreditsAvailable === undefined || isNullableNonNegativeNumber(provider.resetCreditsAvailable)) &&
    Array.isArray(provider.windows) &&
    provider.windows.every(isProviderLimitWindow)
  );
};

export const isProviderStatusDataset = (value: unknown): value is ProviderStatusDataset => {
  if (!isRecord(value)) {
    return false;
  }
  return (
    hasOnlyKeys(value, PROVIDER_STATUS_DATASET_KEYS) &&
    value.schemaVersion === PROVIDER_STATUS_SCHEMA_VERSION &&
    isValidTimestamp(value.generatedAt) &&
    Array.isArray(value.providers) &&
    value.providers.every(isProviderStatus)
  );
};

export const parseProviderStatusDataset = (value: unknown): ProviderStatusDataset | null =>
  isProviderStatusDataset(value) ? value : null;

export const mergeProviderStatusDatasets = (
  datasets: (ProviderStatusDataset | undefined)[],
): ProviderStatusDataset | undefined => {
  const providersByKey = new Map<string, ProviderStatus>();
  let generatedAt: string | null = null;
  for (const dataset of datasets) {
    if (!dataset) {
      continue;
    }
    generatedAt = latestIso(generatedAt, dataset.generatedAt);
    for (const provider of dataset.providers) {
      const key = `${provider.machineId ?? ''}|${provider.key}`;
      const current = providersByKey.get(key);
      if (!current || new Date(provider.generatedAt).getTime() >= new Date(current.generatedAt).getTime()) {
        providersByKey.set(key, provider);
      }
    }
  }
  if (!(providersByKey.size && generatedAt)) {
    return;
  }
  return { schemaVersion: PROVIDER_STATUS_SCHEMA_VERSION, generatedAt, providers: [...providersByKey.values()] };
};

const latestIso = (a: string | null, b: string) => {
  if (!a) {
    return b;
  }
  return new Date(b).getTime() >= new Date(a).getTime() ? b : a;
};

export const providerStatusWithFreshness = (
  provider: ProviderStatus,
  now: Date | string,
  maximumAgeMs = LIVE_PROVIDER_STATUS_MAX_AGE_MS,
): ProviderStatus => {
  if (
    provider.source !== 'live-api' ||
    provider.state === 'error' ||
    provider.state === 'auth-required' ||
    provider.state === 'stale'
  ) {
    return provider;
  }
  const ageMs = new Date(now).getTime() - new Date(provider.generatedAt).getTime();
  return Number.isFinite(ageMs) && ageMs > maximumAgeMs ? { ...provider, state: 'stale' } : provider;
};

const FEED_AGED_SOURCES: ReadonlySet<ProviderStatus['source']> = new Set(['live-api', 'local-history']);
const FEED_TERMINAL_STATES: ReadonlySet<ProviderStatusState> = new Set([
  'auth-required',
  'error',
  'stale',
  'unsupported',
]);

/**
 * A current quota feed ages session-log observations on the same budget as live
 * readings. Historical report presentation deliberately keeps its older rule.
 * Existing terminal reasons and manual/unsupported sources remain unchanged.
 */
export const providerStatusWithFeedFreshness = (provider: ProviderStatus, now: Date): ProviderStatus => {
  if (!FEED_AGED_SOURCES.has(provider.source) || FEED_TERMINAL_STATES.has(provider.state)) {
    return provider;
  }
  const ageMs = now.getTime() - Date.parse(provider.generatedAt);
  return Number.isFinite(ageMs) && ageMs > LIVE_PROVIDER_STATUS_MAX_AGE_MS ? { ...provider, state: 'stale' } : provider;
};

export const compareProviderStatusStates = (left: ProviderStatusState, right: ProviderStatusState): number =>
  STATE_RANK[left] - STATE_RANK[right];

export const providerStatusWorstState = (providers: ProviderStatus[]): ProviderStatusState =>
  providers.reduce<ProviderStatusState>(
    (worst, provider) => (compareProviderStatusStates(provider.state, worst) < 0 ? provider.state : worst),
    'ok',
  );
