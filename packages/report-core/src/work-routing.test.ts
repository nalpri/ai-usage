import { describe, expect, test } from 'bun:test';
import {
  normalizeClaudeAgentSdkQuotaObservation,
  normalizeCodexAppServerQuotaObservation,
  projectLatestProviderQuotaObservation,
} from './provider-quota';
import type { ProviderLimitWindow, ProviderStatus } from './provider-status';
import type { ExecutorDeclaration, ExecutorObservation } from './work-executors';
import {
  assessReviewRecommendation,
  buildRoutingQualification,
  type CandidateProvenanceMap,
  type CheckoutRoutingTarget,
  declarationForReviewCandidate,
  evaluateReviewCandidates,
  MAX_REVIEW_ROUTING_CANDIDATES,
  parseRoutingQualification,
  type QualifyReviewCandidatesInput,
  qualifyReviewCandidates,
  qualifyReviewRouting,
  type ReviewCandidate,
  type ReviewRoutingInput,
  type ReviewRoutingPolicy,
  type ReviewTarget,
  ROUTING_QUALIFICATION_BOUNDS,
  type RoutingTarget,
  simulateWorkReviewRouting,
  unsettledReviewFacts,
} from './work-routing';

const NOW = '2026-10-21T12:00:00.000Z';
const RECENT = '2026-10-21T11:59:00.000Z';
const TARGET: ReviewTarget = {
  kind: 'session',
  machineId: 'machine-a',
  harness: 'claude',
  sourceSessionId: 'session-a',
};
const POLICY: ReviewRoutingPolicy = {
  preferredHarness: 'claude-code',
  preferNearReset: false,
  nearResetMinutes: 30,
  forcedCandidateId: null,
};

const windowFixture = (overrides: Partial<ProviderLimitWindow> = {}): ProviderLimitWindow => ({
  blocked: false,
  group: '5h',
  id: 'primary',
  label: '5h',
  limitSeconds: 18_000,
  remainingPercent: 50,
  resetsAt: '2026-10-21T16:00:00.000Z',
  scope: 'global',
  usedPercent: 50,
  ...overrides,
});

const quotaFixture = (
  harness: ReviewCandidate['harness'],
  overrides: Partial<ProviderStatus> = {},
): ProviderStatus => ({
  generatedAt: RECENT,
  key: `${harness === 'claude-code' ? 'claude' : 'codex'}:${harness}-account`,
  label: harness,
  machineId: TARGET.machineId,
  machineLabel: 'Fixture machine',
  plan: 'Fixture subscription',
  source: 'live-api',
  state: 'ok',
  windows: [windowFixture()],
  ...overrides,
});

const DECLARED_PROVENANCE: CandidateProvenanceMap = {
  accountScope: 'declared',
  authorization: 'declared',
  subscription: 'declared',
  availability: 'observed-now',
  capabilities: 'declared',
  quality: 'declared',
  quota: 'observed-now',
  model: 'unknown',
  effort: 'unknown',
};

const candidate = (harness: ReviewCandidate['harness'], overrides: Partial<ReviewCandidate> = {}): ReviewCandidate => ({
  id: harness,
  provenance: DECLARED_PROVENANCE,
  qualificationActions: [],
  machineId: TARGET.machineId,
  machineLabel: 'Fixture machine',
  accountScope: `${harness}-account`,
  harness,
  model: null,
  effort: null,
  authorization: 'allowed',
  authorizedTarget: TARGET,
  subscription: 'verified',
  availability: 'available',
  capabilities: ['read-only-review'],
  quality: 'review-capable',
  quota: quotaFixture(harness),
  evidence: { source: 'Synthetic qualification fixture', observedAt: RECENT },
  ...overrides,
});

const simulate = (candidates: readonly ReviewCandidate[], overrides: Partial<ReviewRoutingInput> = {}) =>
  simulateWorkReviewRouting({
    candidates,
    policy: POLICY,
    referenceTime: NOW,
    request: {
      action: 'read-only-review',
      target: TARGET,
      requiredCapabilities: ['read-only-review'],
      minimumQuality: 'review-capable',
    },
    ...overrides,
  });

const excluded = (result: ReturnType<typeof simulate>, id: string) =>
  result.evaluations.find((entry) => entry.candidateId === id)?.exclusionReasons.join(' ');

describe('unsupported candidate harness', () => {
  test('is excluded as unsupported and is never matched to a quota family it does not have', () => {
    const unsupported = candidate('codex', { harness: 'cursor' as ReviewCandidate['harness'], id: 'cursor' });
    const result = simulate([unsupported]);
    expect(result.chosenCandidateId).toBeNull();
    expect(excluded(result, 'cursor')).toContain('Candidate harness is unsupported.');
    expect(excluded(result, 'cursor')).toContain('Quota provider does not match the candidate harness.');
  });
});

describe('native Codex quota applicability in routing', () => {
  const nativeQuota = (model: string | null, overrides: Record<string, unknown> = {}) => {
    const root = {
      limitId: 'codex',
      normalModelSlug: null,
      spendControlReached: false,
      rateLimitReachedType: null,
      primary: { usedPercent: 20, windowDurationMins: 300, resetsAt: Date.parse(NOW) / 1000 + 3600 },
      secondary: null,
    };
    const observation = normalizeCodexAppServerQuotaObservation({
      accountScope: 'codex-account',
      machineId: TARGET.machineId,
      observedAt: RECENT,
      result: {
        rateLimits: root,
        rateLimitsByLimitId: {
          alias: {
            ...root,
            limitId: 'quota-alias',
            normalModelSlug: model,
            limitName: 'gpt-6-mini',
            primary: null,
            rateLimitReachedType: 'rate_limit_reached',
            ...overrides,
          },
        },
      },
    });
    if (!observation) {
      throw new Error('Synthetic native quota did not normalize');
    }
    return projectLatestProviderQuotaObservation({ observation, lastObservedAt: RECENT });
  };
  test('gpt-6 does not match gpt-6-mini through shared words or a display label', () => {
    const quota = nativeQuota('gpt-6-mini');
    const result = simulate([candidate('codex', { model: 'gpt-6', quota })]);
    expect(result.chosenCandidateId).toBe('codex');
    expect(simulate([candidate('codex', { model: 'gpt-6-mini', quota })]).chosenCandidateId).toBeNull();
    expect(simulate([candidate('codex', { model: 'gpt-6', quota: nativeQuota(null) })]).chosenCandidateId).toBeNull();
  });
  test('unknown capacity is scoped to its exact native model, while selected and global capacity remain mandatory', () => {
    const quota = nativeQuota('gpt-6-mini', { rateLimitReachedType: null });
    expect(simulate([candidate('codex', { model: 'gpt-6', quota })]).chosenCandidateId).toBe('codex');
    expect(simulate([candidate('codex', { model: 'gpt-6-mini', quota })]).chosenCandidateId).toBeNull();
    expect(
      simulate([
        candidate('codex', {
          model: 'gpt-6',
          quota: nativeQuota(null, { limitId: 'codex', spendControlReached: null, rateLimitReachedType: null }),
        }),
      ]).chosenCandidateId,
    ).toBeNull();
  });
  test('a reset crossed after observation cannot grant capacity', () => {
    const quota = nativeQuota('gpt-6', {
      rateLimitReachedType: null,
      primary: { usedPercent: 20, windowDurationMins: 300, resetsAt: Date.parse(NOW) / 1000 },
    });
    expect(simulate([candidate('codex', { model: 'gpt-6', quota })]).chosenCandidateId).toBeNull();
  });
});

describe('read-only review routing simulation', () => {
  test('applies a configurable harness preference only after constraints and does not compare offer percentages', () => {
    const claude = candidate('claude-code', {
      quota: quotaFixture('claude-code', { windows: [windowFixture({ usedPercent: 95, remainingPercent: 5 })] }),
    });
    const codex = candidate('codex', {
      quota: quotaFixture('codex', { windows: [windowFixture({ usedPercent: 5, remainingPercent: 95 })] }),
    });
    expect(simulate([codex, claude]).chosenCandidateId).toBe('claude-code');
    expect(simulate([claude, codex], { policy: { ...POLICY, preferredHarness: 'codex' } }).chosenCandidateId).toBe(
      'codex',
    );
    expect(simulate([claude, codex]).reasons.join(' ')).toContain('never compared by percentage');
  });

  test('selects eligible Codex when the preferred Claude candidate is forbidden', () => {
    const result = simulate([candidate('claude-code', { authorization: 'forbidden' }), candidate('codex')]);
    expect(result.chosenCandidateId).toBe('codex');
    expect(excluded(result, 'claude-code')).toContain('forbidden');
  });

  test('an explicit override can select eligible Codex but cannot authorize a forbidden or absent candidate', () => {
    const policy = { ...POLICY, forcedCandidateId: 'codex' };
    expect(simulate([candidate('claude-code'), candidate('codex')], { policy }).chosenCandidateId).toBe('codex');
    expect(
      simulate([candidate('claude-code'), candidate('codex', { authorization: 'forbidden' })], { policy })
        .chosenCandidateId,
    ).toBeNull();
    expect(
      simulate([candidate('claude-code'), candidate('codex')], { policy: { ...POLICY, forcedCandidateId: 'absent' } })
        .chosenCandidateId,
    ).toBeNull();
  });

  test('returns no choice when all candidates are forbidden and explains missing observations', () => {
    const result = simulate([
      candidate('claude-code', { authorization: 'forbidden', quota: null }),
      candidate('codex', { authorization: 'forbidden' }),
    ]);
    expect(result.chosenCandidateId).toBeNull();
    expect(result.evaluations.every((entry) => !entry.eligible)).toBe(true);
    expect(result.evaluations.find((entry) => entry.candidateId === 'claude-code')?.missingData).toContain(
      'Quota observation',
    );
    expect(simulate([]).reasons.join(' ')).toContain('No observed candidates');
  });

  test.each(['live-api', 'local-history'] as const)('reuses feed freshness for stale %s observations', (source) => {
    const stale = candidate('claude-code', {
      quota: quotaFixture('claude-code', { source, generatedAt: '2026-10-21T11:44:59.000Z' }),
    });
    const result = simulate([stale, candidate('codex')]);
    expect(result.chosenCandidateId).toBe('codex');
    expect(excluded(result, 'claude-code')).toContain('stale');
  });

  test('a current session-log observation can qualify when every other condition is explicitly known', () => {
    expect(
      simulate([
        candidate('claude-code', { quota: quotaFixture('claude-code', { source: 'local-history' }) }),
        candidate('codex'),
      ]).chosenCandidateId,
    ).toBe('claude-code');
  });

  test.each(['partial', 'unsupported', 'stale', 'error', 'auth-required'] as const)(
    'excludes %s quota without manufacturing capacity',
    (state) => {
      const result = simulate([
        candidate('claude-code', { quota: quotaFixture('claude-code', { state }) }),
        candidate('codex'),
      ]);
      expect(result.chosenCandidateId).toBe('codex');
      expect(excluded(result, 'claude-code')).toContain(state);
    },
  );

  test('prefers an eligible near-reset Codex window before the harness preference, without granting authorization', () => {
    const codex = candidate('codex', {
      quota: quotaFixture('codex', { windows: [windowFixture({ resetsAt: '2026-10-21T12:10:00.000Z' })] }),
    });
    const policy = { ...POLICY, preferNearReset: true };
    expect(simulate([candidate('claude-code'), codex], { policy }).chosenCandidateId).toBe('codex');
    expect(
      simulate([candidate('claude-code'), { ...codex, authorization: 'forbidden' }], { policy }).chosenCandidateId,
    ).toBe('claude-code');
    expect(
      simulate([candidate('claude-code'), codex], { policy: { ...policy, nearResetMinutes: 5 } }).chosenCandidateId,
    ).toBe('claude-code');
  });

  test('does not restore an exhausted or crossed-reset window', () => {
    for (const window of [
      windowFixture({ blocked: true, usedPercent: 100, remainingPercent: 0, resetsAt: '2026-10-21T12:01:00.000Z' }),
      windowFixture({ resetsAt: NOW }),
      windowFixture({ resetsAt: '2026-10-21T11:59:30.000Z' }),
    ]) {
      const result = simulate(
        [candidate('claude-code', { quota: quotaFixture('claude-code', { windows: [window] }) }), candidate('codex')],
        { policy: { ...POLICY, preferNearReset: true } },
      );
      expect(result.chosenCandidateId).toBe('codex');
      expect(result.evaluations.find((entry) => entry.candidateId === 'claude-code')?.eligible).toBe(false);
    }
  });

  test.each([
    { quota: quotaFixture('claude-code', { machineId: 'another-machine' }) },
    { quota: quotaFixture('claude-code', { key: 'claude:another-account' }) },
    { quota: quotaFixture('claude-code', { key: 'codex:claude-code-account' }) },
    { accountScope: null },
    { machineId: 'another-machine' },
    { machineId: null },
    { authorizedTarget: { ...TARGET, sourceSessionId: 'another-session' } },
    { authorizedTarget: null },
    { authorization: 'unknown' as const },
    { subscription: 'api' as const },
    { subscription: 'unverified' as const },
    { availability: 'unavailable' as const },
    { availability: 'unknown' as const },
    { quality: 'unknown' as const },
    { capabilities: [] },
  ])('enforces target, execution qualification and quota attribution: %j', (override) => {
    const result = simulate([candidate('claude-code', override), candidate('codex')]);
    expect(result.chosenCandidateId).toBe('codex');
    expect(result.evaluations.find((entry) => entry.candidateId === 'claude-code')?.eligible).toBe(false);
  });

  test.each(['invalid', '2026-10-21T12:01:00.000Z', '2026-02-30T12:00:00.000Z'])(
    'rejects invalid or future timestamps: %s',
    (observedAt) => {
      for (const override of [
        { quota: quotaFixture('claude-code', { generatedAt: observedAt }) },
        { evidence: { source: 'Fixture', observedAt } },
      ]) {
        expect(simulate([candidate('claude-code', override), candidate('codex')]).chosenCandidateId).toBe('codex');
      }
    },
  );

  test.each(
    [
      [],
      [windowFixture({ usedPercent: null, remainingPercent: null })],
      [windowFixture({ remainingPercent: 90 })],
      [windowFixture({ resetsAt: null })],
      [windowFixture({ resetsAt: 'invalid' })],
      [windowFixture({ scope: 'unknown' })],
      [windowFixture(), windowFixture()],
      [windowFixture({ scope: 'model', group: 'specific-model' })],
    ].map((windows) => ({ windows })),
  )('rejects absent, ambiguous, contradictory or unqualified windows: %j', ({ windows }) => {
    expect(
      simulate([candidate('claude-code', { quota: quotaFixture('claude-code', { windows }) }), candidate('codex')])
        .chosenCandidateId,
    ).toBe('codex');
  });

  test('does not duplicate a quota scope across invented candidates or accounts', () => {
    const claude = candidate('claude-code');
    const result = simulate([
      claude,
      { ...claude, id: 'invented', accountScope: 'invented-account' },
      candidate('codex'),
    ]);
    expect(result.chosenCandidateId).toBe('codex');
    expect(excluded(result, 'claude-code')).toContain('multiple candidates');
    expect(excluded(result, 'invented')).toContain('does not match');
    const duplicate = simulate([claude, { ...candidate('codex'), id: claude.id }]);
    expect(duplicate.chosenCandidateId).toBeNull();
    expect(
      duplicate.evaluations.every((entry) => entry.exclusionReasons.some((reason) => reason.includes('duplicated'))),
    ).toBe(true);
  });

  test('is deterministic under candidate reordering and leaves its input untouched', () => {
    const candidates = [candidate('claude-code'), candidate('codex')];
    const before = JSON.stringify(candidates);
    const result = simulate(candidates, { policy: { ...POLICY, preferredHarness: null } });
    expect(simulate([...candidates].reverse(), { policy: { ...POLICY, preferredHarness: null } })).toEqual(result);
    expect(JSON.stringify(candidates)).toBe(before);
    expect(result.chosenCandidateId).toBe('claude-code');
  });

  test('reports invalid reference time, policy, request and candidate bounds as explicit no choice', () => {
    const candidates = [candidate('claude-code'), candidate('codex')];
    expect(simulate(candidates, { referenceTime: 'invalid' }).chosenCandidateId).toBeNull();
    expect(simulate(candidates, { policy: { ...POLICY, nearResetMinutes: -1 } }).chosenCandidateId).toBeNull();
    expect(simulate(candidates, { policy: { ...POLICY, nearResetMinutes: Number.NaN } }).chosenCandidateId).toBeNull();
    const invalidRequest = {
      action: 'read-only-review' as const,
      target: TARGET,
      requiredCapabilities: [],
      minimumQuality: 'review-capable' as const,
    };
    expect(simulate(candidates, { request: invalidRequest }).chosenCandidateId).toBeNull();
    const oversized = simulate(
      Array.from({ length: MAX_REVIEW_ROUTING_CANDIDATES + 1 }, (_, index) =>
        candidate('codex', { id: String(index) }),
      ),
    );
    expect(oversized.chosenCandidateId).toBeNull();
    expect(oversized.reasons.join(' ')).toContain('no subset was silently selected');
  });
});

describe('observed review candidates', () => {
  // Quota observations alone, with no declaration or executor observation: candidates to inspect,
  // never permission or execution qualification.
  const observedCandidates = (providers: QualifyReviewCandidatesInput['providers']) =>
    qualifyReviewCandidates({
      declarations: [],
      executorObservations: [],
      now: new Date().toISOString(),
      providers,
      target: null,
    });

  test('preserves real scopes including colons and leaves every execution qualification unknown', () => {
    const providers = [
      quotaFixture('claude-code', { key: 'claude', accountLabel: 'display label is not an identity' }),
      quotaFixture('codex', { key: 'codex:scope:with:colons' }),
      { ...quotaFixture('codex'), key: 'cursor:irrelevant' },
    ];
    const observed = observedCandidates(providers);
    expect(observed).toHaveLength(2);
    expect(observed.find((entry) => entry.harness === 'claude-code')?.accountScope).toBeNull();
    expect(observed.find((entry) => entry.harness === 'codex')?.accountScope).toBe('scope:with:colons');
    expect(
      observed.every(
        (entry) =>
          entry.authorization === 'unknown' &&
          entry.subscription === 'unverified' &&
          entry.availability === 'unknown' &&
          entry.quality === 'unknown' &&
          entry.capabilities.length === 0,
      ),
    ).toBe(true);
    expect(simulate(observed).chosenCandidateId).toBeNull();
    expect(observedCandidates([...providers].reverse())).toEqual(observed);
    expect(observedCandidates([])).toEqual([]);
  });

  test('does not invent a machine or account and marks duplicate observed scopes ambiguous', () => {
    const provider = quotaFixture('codex');
    const { machineId: _machineId, ...withoutMachine } = provider;
    expect(observedCandidates([withoutMachine])[0]?.machineId).toBeNull();
    const ambiguous = observedCandidates([provider, { ...provider, generatedAt: NOW }]);
    expect(ambiguous).toHaveLength(1);
    expect(ambiguous[0]?.quota).toBeNull();
    expect(ambiguous[0]?.evidence.source).toContain('Ambiguous');
    expect(observedCandidates([{ ...provider, generatedAt: NOW }, provider])).toEqual(ambiguous);
  });
});

describe('qualifyReviewCandidates', () => {
  const MACHINE = TARGET.machineId;
  const declaration = (overrides: Partial<ExecutorDeclaration> = {}): ExecutorDeclaration => ({
    accountScope: 'personal',
    authorization: 'allowed',
    capabilities: ['read-only-review'],
    declaredAt: '2026-10-20T08:00:00.000Z',
    effort: null,
    harness: 'claude-code',
    machineId: MACHINE,
    model: null,
    quality: 'review-capable',
    subscription: 'verified',
    targets: [{ kind: 'any-local-session' }],
    ...overrides,
  });
  const observation = (overrides: Partial<ExecutorObservation> = {}): ExecutorObservation => ({
    authEvidence: 'claude auth status exit 0 loggedIn=true',
    authMethod: null,
    authState: 'logged-in',
    binaryPath: '/usr/bin/claude',
    harness: 'claude-code',
    machineId: MACHINE,
    observedAt: '2026-10-21T11:50:00.000Z',
    outcome: 'observed',
    version: '2.1.303 (Claude Code)',
    ...overrides,
  });
  /** A real stored key is bare (`claude`): the live collectors never record an account suffix. */
  const bareQuota = (family: 'claude' | 'codex', overrides: Partial<ProviderStatus> = {}): ProviderStatus =>
    quotaFixture(family === 'claude' ? 'claude-code' : 'codex', { key: family, plan: 'max', ...overrides });
  const codexObservation = (overrides: Partial<ExecutorObservation> = {}): ExecutorObservation =>
    observation({
      authEvidence: 'codex login status exit 0 (output mentions "Logged in")',
      binaryPath: '/usr/bin/codex',
      harness: 'codex',
      version: 'codex-cli 0.163.0',
      ...overrides,
    });
  const qualify = (overrides: Partial<QualifyReviewCandidatesInput> = {}) =>
    qualifyReviewCandidates({
      declarations: [declaration()],
      executorObservations: [observation()],
      now: NOW,
      providers: [bareQuota('claude')],
      target: TARGET,
      ...overrides,
    });
  const run = (candidates: readonly ReviewCandidate[], policy: Partial<ReviewRoutingPolicy> = {}) => {
    const result = simulate(candidates, { policy: { ...POLICY, ...policy } });
    return { recommendation: assessReviewRecommendation(result, candidates), result };
  };
  const only = (candidates: readonly ReviewCandidate[]): ReviewCandidate => {
    const [single] = candidates;
    if (!single || candidates.length !== 1) {
      throw new Error(`expected one candidate, got ${candidates.length}`);
    }
    return single;
  };

  test('a declared, observed and quota-backed Claude route is a real recommendation with per-field provenance', () => {
    const candidates = qualify();
    const claude = only(candidates);
    expect(claude).toMatchObject({
      accountScope: 'personal',
      authorization: 'allowed',
      authorizedTarget: TARGET,
      availability: 'available',
      capabilities: ['read-only-review'],
      harness: 'claude-code',
      id: `declared:${JSON.stringify([MACHINE, 'claude-code', 'personal'])}`,
      machineId: MACHINE,
      qualificationActions: [],
      quality: 'review-capable',
      subscription: 'verified',
    });
    expect(claude.quota?.key).toBe('claude');
    expect(claude.quota?.plan).toBe('max');
    expect(claude.provenance).toEqual({
      accountScope: 'declared',
      authorization: 'declared',
      subscription: 'declared',
      availability: 'observed-now',
      capabilities: 'declared',
      quality: 'declared',
      quota: 'observed-now',
      model: 'unknown',
      effort: 'unknown',
    });
    const { recommendation, result } = run(candidates);
    expect(result.chosenCandidateId).toBe(claude.id);
    expect(recommendation).toEqual({ candidateId: claude.id, kind: 'real', missing: null });
    expect(assessReviewRecommendation(result, candidates).kind).toBe('real');
  });

  test('is deterministic for identical inputs regardless of input order', () => {
    const input: QualifyReviewCandidatesInput = {
      declarations: [declaration({ harness: 'codex', accountScope: 'work' }), declaration()],
      executorObservations: [
        codexObservation(),
        observation(),
        observation({ observedAt: '2026-10-21T11:00:00.000Z' }),
      ],
      now: NOW,
      providers: [bareQuota('codex'), bareQuota('claude')],
      target: TARGET,
    };
    const first = qualifyReviewCandidates(input);
    const second = qualifyReviewCandidates({
      ...input,
      declarations: [...input.declarations].reverse(),
      executorObservations: [...input.executorObservations].reverse(),
      providers: [...input.providers].reverse(),
    });
    expect(second).toEqual(first);
    expect(first.map((entry) => entry.harness)).toEqual(['claude-code', 'codex']);
    expect(first.every((entry) => entry.availability === 'available')).toBe(true);
  });

  test('prefers Claude between two real candidates and Codex when the preference says so', () => {
    const candidates = qualify({
      declarations: [declaration(), declaration({ harness: 'codex', accountScope: 'work' })],
      executorObservations: [observation(), codexObservation()],
      providers: [bareQuota('claude'), bareQuota('codex')],
    });
    expect(run(candidates).result.chosenCandidateId).toContain('claude-code');
    expect(run(candidates, { preferredHarness: 'codex' }).result.chosenCandidateId).toContain('"codex"');
    expect(run(candidates).recommendation.kind).toBe('real');
  });

  test('an observed Codex without a declaration is excluded with the exact declaration to add', () => {
    const candidates = qualify({
      executorObservations: [observation(), codexObservation()],
      providers: [bareQuota('claude'), bareQuota('codex')],
    });
    const codex = candidates.find((entry) => entry.harness === 'codex');
    expect(codex).toMatchObject({
      accountScope: null,
      authorization: 'unknown',
      availability: 'available',
      id: `observed:${JSON.stringify([MACHINE, 'codex', null])}`,
      subscription: 'unverified',
    });
    expect(codex?.provenance).toMatchObject({
      accountScope: 'unknown',
      authorization: 'unknown',
      availability: 'observed-now',
    });
    expect(codex?.qualificationActions).toEqual([
      "Add routing.executors[] for codex:<accountScope> with authorization 'allowed', targets [{kind:'any-local-session'}], subscription 'verified', declaredAt",
    ]);
    const { recommendation, result } = run(candidates);
    expect(result.chosenCandidateId).toContain('claude-code');
    expect(recommendation.kind).toBe('real');
    expect(excluded(result, codex?.id ?? '')).toContain('Review authorization is not established');
  });

  test('a declaration without any quota observation is conditional on exactly that observation', () => {
    const candidates = qualify({ providers: [] });
    const claude = only(candidates);
    expect(claude.quota).toBeNull();
    expect(claude.provenance.quota).toBe('unknown');
    expect(claude.qualificationActions).toEqual([
      'Refresh quota observations (ai-usage quota --json or wait for the 5-minute source)',
    ]);
    const { recommendation, result } = run(candidates);
    expect(result.chosenCandidateId).toBeNull();
    expect(recommendation).toEqual({ candidateId: claude.id, kind: 'conditional', missing: 'quota observation' });
  });

  test('a stale executor observation leaves availability unknown and the recommendation conditional', () => {
    const candidates = qualify({ executorObservations: [observation({ observedAt: '2026-10-21T10:00:00.000Z' })] });
    const claude = only(candidates);
    expect(claude.availability).toBe('unknown');
    expect(claude.provenance.availability).toBe('stale');
    expect(claude.qualificationActions.join(' ')).toContain('Refresh executor observations');
    expect(claude.qualificationActions.join(' ')).toContain('last observed 2026-10-21T10:00:00.000Z');
    expect(run(candidates).recommendation).toEqual({
      candidateId: claude.id,
      kind: 'conditional',
      missing: 'executor availability observation',
    });
    const missing = only(qualify({ executorObservations: [] }));
    expect(missing.provenance.availability).toBe('unknown');
    expect(run([missing]).recommendation.kind).toBe('conditional');
  });

  test('a signed-out or absent CLI is unavailable now, with the sign-in or install action', () => {
    const loggedOut = only(qualify({ executorObservations: [observation({ authState: 'logged-out' })] }));
    expect(loggedOut).toMatchObject({ availability: 'unavailable', provenance: { availability: 'observed-now' } });
    expect(loggedOut.qualificationActions).toEqual(['Sign in the Claude Code CLI (claude auth login)']);
    const absent = only(
      qualify({ executorObservations: [observation({ binaryPath: null, outcome: 'unavailable', version: null })] }),
    );
    expect(absent.qualificationActions).toEqual([`Install the Claude Code CLI (claude) on machine ${MACHINE}`]);
    const codexOut = only(
      qualify({
        declarations: [declaration({ harness: 'codex' })],
        executorObservations: [codexObservation({ authState: 'logged-out' })],
        providers: [bareQuota('codex')],
      }),
    );
    expect(codexOut.qualificationActions).toEqual(['Sign in the Codex CLI (codex login)']);
    for (const entry of [loggedOut, absent, codexOut]) {
      expect(run([entry]).recommendation.kind).toBe('none');
    }
  });

  test('an unreadable sign-in state names the status command of each CLI', () => {
    const claudeUnknown = only(
      qualify({ executorObservations: [observation({ authEvidence: 'exit 2 (unparsed)', authState: 'unknown' })] }),
    );
    expect(claudeUnknown).toMatchObject({ availability: 'unknown', provenance: { availability: 'unknown' } });
    expect(claudeUnknown.qualificationActions).toEqual([
      `Check \`claude auth status\` on machine ${MACHINE}: the collector could not read the sign-in state (exit 2 (unparsed))`,
    ]);
    const codexUnknown = only(
      qualify({
        declarations: [declaration({ harness: 'codex' })],
        executorObservations: [codexObservation({ authEvidence: 'exit 2 (unparsed)', authState: 'unknown' })],
        providers: [bareQuota('codex')],
      }),
    );
    expect(codexUnknown.qualificationActions).toEqual([
      `Check \`codex login status\` on machine ${MACHINE}: the collector could not read the sign-in state (exit 2 (unparsed))`,
    ]);
  });

  test('a stale or crossed-reset quota is named precisely and never restored', () => {
    const stale = only(qualify({ providers: [bareQuota('claude', { generatedAt: '2026-10-21T11:40:00.000Z' })] }));
    expect(stale.provenance.quota).toBe('stale');
    expect(stale.qualificationActions).toEqual([
      'Refresh quota observations (ai-usage quota --json or wait for the 5-minute source); last observed 2026-10-21T11:40:00.000Z',
    ]);
    expect(run([stale]).recommendation).toEqual({
      candidateId: stale.id,
      kind: 'conditional',
      missing: 'quota observation',
    });

    const crossed = only(
      qualify({
        providers: [bareQuota('claude', { windows: [windowFixture({ resetsAt: '2026-10-21T11:30:00.000Z' })] })],
      }),
    );
    expect(crossed.qualificationActions).toEqual(['Quota window 5h crossed its reset: a new observation is required']);
    const crossedRun = run([crossed]);
    expect(crossedRun.result.chosenCandidateId).toBeNull();
    expect(excluded(crossedRun.result, crossed.id)).toContain('crossed its observed reset');
  });

  test('an exhausted window excludes the route and the five-hour and weekly windows are never summed', () => {
    const windows = [
      windowFixture({ id: 'primary', label: '5h', usedPercent: 10, remainingPercent: 90 }),
      windowFixture({
        blocked: true,
        group: '7d',
        id: 'secondary',
        label: 'Weekly',
        remainingPercent: 0,
        resetsAt: '2026-10-25T00:00:00.000Z',
        usedPercent: 100,
      }),
    ];
    const exhausted = only(qualify({ providers: [bareQuota('claude', { windows })] }));
    expect(exhausted.qualificationActions).toEqual([
      'Quota window Weekly is exhausted; wait for its reset at 2026-10-25T00:00:00.000Z',
    ]);
    const exhaustedRun = run([exhausted]);
    expect(exhaustedRun.result.chosenCandidateId).toBeNull();
    expect(excluded(exhaustedRun.result, exhausted.id)).toContain('Weekly is exhausted');
    expect(exhaustedRun.recommendation.kind).toBe('none');

    const lopsided = only(
      qualify({
        providers: [
          bareQuota('claude', {
            windows: [
              windowFixture({ id: 'primary', label: '5h', usedPercent: 95, remainingPercent: 5 }),
              windowFixture({ group: '7d', id: 'secondary', label: 'Weekly', usedPercent: 5, remainingPercent: 95 }),
            ],
          }),
        ],
      }),
    );
    expect(run([lopsided]).recommendation.kind).toBe('real');
  });

  test("several models on one account are one resource; another model's window is not counted, an undeclared model is", () => {
    const windows = [
      windowFixture({ id: 'five_hour', label: '5h' }),
      windowFixture({ group: 'weekly', id: 'seven_day', label: 'Weekly', resetsAt: '2026-10-25T00:00:00.000Z' }),
      windowFixture({ group: 'weekly', id: 'model:Opus', label: 'Opus · Weekly', scope: 'model' }),
      windowFixture({
        blocked: true,
        group: 'weekly',
        id: 'model:Sonnet',
        label: 'Sonnet · Weekly',
        remainingPercent: 0,
        scope: 'model',
        usedPercent: 100,
      }),
    ];
    const opus = qualify({
      declarations: [declaration({ model: 'Opus' })],
      providers: [bareQuota('claude', { windows })],
    });
    expect(opus).toHaveLength(1);
    const opusRun = run(opus);
    expect(opusRun.result.chosenCandidateId).toBe(opus[0]?.id ?? null);
    expect(opusRun.result.evaluations[0]?.missingData).toContain(
      'Quota window Sonnet · Weekly applies to another model than Opus; not counted.',
    );
    const sonnet = run(
      qualify({ declarations: [declaration({ model: 'Sonnet' })], providers: [bareQuota('claude', { windows })] }),
    );
    expect(sonnet.result.chosenCandidateId).toBeNull();
    const undeclared = only(qualify({ providers: [bareQuota('claude', { windows })] }));
    expect(undeclared.qualificationActions).toEqual([
      'Declare routing.executors[].model for claude:personal: the quota reports model-scoped windows (model:Opus, model:Sonnet) that cannot be attributed without it',
    ]);
    expect(run([undeclared]).result.chosenCandidateId).toBeNull();
  });

  test('a declaration for another account does not bind a scoped quota stream, which stays an observed candidate', () => {
    const candidates = qualify({
      declarations: [declaration({ accountScope: 'other' })],
      providers: [bareQuota('claude', { key: 'claude:personal' })],
    });
    expect(candidates.map((entry) => entry.id.split(':')[0])).toEqual(['declared', 'observed']);
    const declared = candidates.find((entry) => entry.id.startsWith('declared:'));
    const observed = candidates.find((entry) => entry.id.startsWith('observed:'));
    expect(declared?.quota).toBeNull();
    expect(declared?.qualificationActions).toEqual([
      `Quota streams for claude on machine ${MACHINE} are account-scoped (personal); set routing.executors[].accountScope to one of them`,
    ]);
    expect(observed).toMatchObject({ accountScope: 'personal', authorization: 'unknown' });
    expect(observed?.qualificationActions[0]).toBe(
      "Add routing.executors[] for claude:personal with authorization 'allowed', targets [{kind:'any-local-session'}], subscription 'verified', declaredAt",
    );
    expect(run(candidates).result.chosenCandidateId).toBeNull();
  });

  test('two declarations for one family on one machine cannot share an unscoped quota stream', () => {
    const candidates = qualify({
      declarations: [declaration(), declaration({ accountScope: 'work' })],
    });
    const declared = candidates.filter((entry) => entry.id.startsWith('declared:'));
    expect(declared).toHaveLength(2);
    expect(declared.every((entry) => entry.quota === null)).toBe(true);
    expect(
      declared.every((entry) =>
        entry.qualificationActions.some((action) =>
          action.startsWith('Quota attribution is ambiguous: 2 routing.executors[] entries'),
        ),
      ),
    ).toBe(true);
    // The unbound stream stays visible as an observed-only candidate rather than disappearing.
    expect(candidates.filter((entry) => entry.id.startsWith('observed:'))).toHaveLength(1);
    expect(run(candidates).result.chosenCandidateId).toBeNull();
  });

  test('a declaration bound to another project does not authorize this session', () => {
    const forbiddenTarget = only(
      qualify({
        declarations: [declaration({ targets: [{ kind: 'project', projectLabel: 'alpha' }] })],
        target: { ...TARGET, projectLabel: 'beta' },
      }),
    );
    expect(forbiddenTarget.authorizedTarget).toBeNull();
    expect(forbiddenTarget.qualificationActions).toEqual([
      "Declared targets do not admit this session (project 'beta'): add {kind:'project', projectLabel:'beta'} or {kind:'any-local-session'} to routing.executors[] for claude:personal",
    ]);
    const forbiddenRun = run([forbiddenTarget]);
    expect(forbiddenRun.result.chosenCandidateId).toBeNull();
    expect(forbiddenRun.recommendation.kind).toBe('none');

    const admitted = only(
      qualify({
        declarations: [declaration({ targets: [{ kind: 'project', projectLabel: 'alpha' }] })],
        target: { ...TARGET, projectLabel: 'alpha' },
      }),
    );
    expect(admitted.authorizedTarget).toEqual({ ...TARGET, projectLabel: 'alpha' });
    expect(run([admitted]).recommendation.kind).toBe('real');

    const unselected = only(qualify({ target: null }));
    expect(unselected.authorizedTarget).toBeNull();
    expect(unselected.qualificationActions).toEqual([
      'Select a session with a machine and native identity to bind the authorization to a target',
    ]);
  });

  test('declared API billing, a forbidden declaration and a forced forbidden candidate never qualify', () => {
    const api = only(qualify({ declarations: [declaration({ subscription: 'api' })] }));
    expect(api.qualificationActions[0]).toContain("Declared subscription 'api'");
    expect(excluded(run([api]).result, api.id)).toContain('API billing');

    const forbidden = only(qualify({ declarations: [declaration({ authorization: 'forbidden' })] }));
    expect(forbidden.qualificationActions).toEqual([]);
    const forced = run([forbidden], { forcedCandidateId: forbidden.id });
    expect(forced.result.chosenCandidateId).toBeNull();
    expect(forced.result.reasons.join(' ')).toContain('cannot bypass constraints');
    expect(forced.recommendation.kind).toBe('none');
  });

  test('a fresh API-key sign-in contradicts a declared verified subscription and excludes the candidate', () => {
    for (const authMethod of ['api-key', 'console', 'apiKey']) {
      const contradicted = only(qualify({ executorObservations: [observation({ authMethod })] }));
      expect(contradicted.subscription).toBe('api');
      expect(contradicted.provenance.subscription).toBe('observed-now');
      expect(contradicted.availability).toBe('available');
      expect(contradicted.qualificationActions).toEqual([
        `subscription: declared verified, but the CLI reports API-key authentication (authMethod ${authMethod} observed 2026-10-21T11:50:00.000Z); sign claude in with the subscription account or declare 'api'`,
      ]);
      const { recommendation, result } = run([contradicted]);
      expect(result.chosenCandidateId).toBeNull();
      expect(excluded(result, contradicted.id)).toContain('API billing observed from the CLI sign-in');
      expect(recommendation.kind).toBe('none');
    }
    // A subscription sign-in, no named method, or a stale API-key observation leaves the declaration as written.
    for (const observed of [
      observation({ authMethod: 'claude.ai' }),
      observation(),
      observation({ authMethod: 'api-key', observedAt: '2026-10-21T10:00:00.000Z' }),
    ]) {
      const kept = only(qualify({ executorObservations: [observed] }));
      expect(kept.subscription).toBe('verified');
      expect(kept.provenance.subscription).toBe('declared');
    }
    // A declaration that already says 'api' keeps its own, declared, reason.
    const declaredApi = only(
      qualify({
        declarations: [declaration({ subscription: 'api' })],
        executorObservations: [observation({ authMethod: 'api-key' })],
      }),
    );
    expect(declaredApi.provenance.subscription).toBe('declared');
    expect(excluded(run([declaredApi]).result, declaredApi.id)).toContain('API billing is outside');
  });

  test("a declaration for another machine cannot review this machine's session", () => {
    const elsewhere = only(
      qualify({
        declarations: [declaration({ machineId: 'machine-b' })],
        executorObservations: [observation({ machineId: 'machine-b' })],
        providers: [bareQuota('claude', { machineId: 'machine-b' })],
      }),
    );
    expect(elsewhere.availability).toBe('available');
    const result = run([elsewhere]).result;
    expect(result.chosenCandidateId).toBeNull();
    expect(excluded(result, elsewhere.id)).toContain('cannot access this machine-scoped session');
  });

  test('the observed plan is carried as evidence beside the declaration, never as verification', () => {
    const candidates = qualify({
      declarations: [],
      executorObservations: [],
      providers: [bareQuota('claude', { plan: 'max' })],
    });
    const observed = only(candidates);
    expect(observed.quota?.plan).toBe('max');
    expect(observed.subscription).toBe('unverified');
    expect(observed.provenance.subscription).toBe('unknown');
  });

  test('rejects a non-canonical reference time instead of guessing freshness', () => {
    expect(() => qualify({ now: 'now' })).toThrow(RangeError);
  });

  describe('the case of the day: the Fable limit is exhausted, the all-models limit is not, Opus is declared', () => {
    /** The stored reading exactly as the Agent SDK collector writes it and every reader projects it. */
    const sdkQuota = (overrides: { readonly fable?: number; readonly weeklyAll?: number } = {}): ProviderStatus => {
      const reading = normalizeClaudeAgentSdkQuotaObservation({
        machineId: MACHINE,
        observedAt: RECENT,
        result: {
          rate_limits: {
            limits: [
              { group: 'session', kind: 'session', percent: 12, resets_at: '2026-10-21T15:00:00.000Z', scope: null },
              {
                group: 'weekly',
                kind: 'weekly_all',
                percent: overrides.weeklyAll ?? 40,
                resets_at: '2026-10-25T05:00:00.000Z',
                scope: null,
              },
            ],
            model_scoped: [
              { display_name: 'Fable', resets_at: '2026-10-24T05:00:00.000Z', utilization: overrides.fable ?? 100 },
            ],
          },
          rate_limits_available: true,
          subscription_type: 'max',
        },
      });
      if (!reading) {
        throw new Error('fixture payload did not normalize');
      }
      return projectLatestProviderQuotaObservation({ lastObservedAt: RECENT, observation: reading });
    };
    const fableThenOpus = declaration({ alternateModels: ['Opus'], model: 'Fable' });

    test('the collector reads the account as partial because one model window is blocked', () => {
      const quota = sdkQuota();
      expect(quota.key).toBe('claude');
      expect(quota.state).toBe('partial');
      expect(quota.windows.map((window) => [window.id, window.scope, window.blocked])).toEqual([
        ['session', 'global', false],
        ['weekly_all', 'global', false],
        ['model:Fable', 'model', true],
      ]);
    });

    test('Fable alone is excluded by its own window, not by the partial state of the whole account', () => {
      const fable = only(qualify({ declarations: [declaration({ model: 'Fable' })], providers: [sdkQuota()] }));
      expect(fable.qualificationActions).toEqual([
        'Quota window Fable · Weekly is exhausted; wait for its reset at 2026-10-24T05:00:00.000Z',
      ]);
      const { recommendation, result } = run([fable]);
      expect(result.chosenCandidateId).toBeNull();
      expect(excluded(result, fable.id)).toContain('Quota window Fable · Weekly is exhausted or blocked.');
      expect(excluded(result, fable.id)).not.toContain('Quota observation is partial');
      expect(recommendation.kind).toBe('none');
    });

    test('Opus declared alone runs on the all-models windows; the Fable window is not counted', () => {
      const opus = only(qualify({ declarations: [declaration({ model: 'Opus' })], providers: [sdkQuota()] }));
      const { recommendation, result } = run([opus]);
      expect(result.chosenCandidateId).toBe(opus.id);
      expect(recommendation).toEqual({ candidateId: opus.id, kind: 'real', missing: null });
      expect(result.evaluations[0]?.missingData).toContain(
        'Quota window Fable · Weekly applies to another model than Opus; not counted.',
      );
    });

    test('one declaration with Fable then Opus yields two models of one account, and Opus is chosen', () => {
      const candidates = qualify({ declarations: [fableThenOpus], providers: [sdkQuota()] });
      const key = JSON.stringify([MACHINE, 'claude-code', 'personal']);
      expect(candidates.map((entry) => [entry.id, entry.model, entry.resourceId])).toEqual([
        [`declared:${key}`, 'Fable', `declared:${key}`],
        [`declared:${key}:model:1:Opus`, 'Opus', `declared:${key}`],
      ]);
      // One stored reading, the same object: never two reserves.
      expect(candidates[0]?.quota).toBe(candidates[1]?.quota ?? null);
      const { recommendation, result } = run(candidates);
      const opusId = `declared:${key}:model:1:Opus`;
      expect(result.chosenCandidateId).toBe(opusId);
      expect(recommendation).toEqual({ candidateId: opusId, kind: 'real', missing: null });
      expect(excluded(result, `declared:${key}`)).toContain('Fable · Weekly is exhausted');
      expect(excluded(result, opusId)).toBe('');
      expect(result.evaluations.flatMap((entry) => entry.exclusionReasons)).not.toContain(
        'Quota scope is attributed to multiple candidates; attribution is ambiguous.',
      );
      expect(result.reasons.join(' ')).toContain(
        'Fable, Opus are models of one account (personal): one quota resource, not separate reserves. The account-wide windows (5h, Weekly) bound every model whichever runs',
      );
      expect(declarationForReviewCandidate([fableThenOpus], opusId)).toEqual({
        declaration: fableThenOpus,
        model: 'Opus',
      });
      expect(declarationForReviewCandidate([fableThenOpus], `declared:${key}`)?.model).toBe('Fable');
      expect(declarationForReviewCandidate([fableThenOpus], `declared:${key}:model:2:Sonnet`)).toBeNull();
    });

    test('the declared order decides between two eligible models; the shared limits still bind both', () => {
      const candidates = qualify({ declarations: [fableThenOpus], providers: [sdkQuota({ fable: 30 })] });
      expect(run(candidates).result.chosenCandidateId).toBe(candidates[0]?.id ?? null);
      expect(candidates[0]?.model).toBe('Fable');
    });

    test('an exhausted all-models window excludes every model of the account: no model is a spare reserve', () => {
      const candidates = qualify({ declarations: [fableThenOpus], providers: [sdkQuota({ weeklyAll: 100 })] });
      const { recommendation, result } = run(candidates);
      expect(result.chosenCandidateId).toBeNull();
      for (const entry of candidates) {
        expect(excluded(result, entry.id)).toContain('Quota window Weekly is exhausted or blocked.');
        expect(entry.qualificationActions).toContain(
          'Quota window Weekly is exhausted; wait for its reset at 2026-10-25T05:00:00.000Z',
        );
      }
      expect(recommendation.kind).toBe('none');
    });

    test('a provider partial for want of windows is still excluded', () => {
      const empty = only(qualify({ providers: [bareQuota('claude', { state: 'partial', windows: [] })] }));
      expect(excluded(run([empty]).result, empty.id)).toContain('Quota observation is partial');
    });
  });

  test('a model window named by a limits[] kind applies to the model it names, never through a period word', () => {
    const windows = [
      windowFixture({ id: 'session', label: '5h' }),
      windowFixture({
        blocked: true,
        group: 'weekly',
        id: 'weekly_opus',
        label: 'Weekly · Opus',
        remainingPercent: 0,
        scope: 'model',
        usedPercent: 100,
      }),
    ];
    for (const model of ['Opus', 'claude-opus-4-1', 'opus']) {
      const chosen = only(
        qualify({ declarations: [declaration({ model })], providers: [bareQuota('claude', { windows })] }),
      );
      expect(excluded(run([chosen]).result, chosen.id)).toContain('Quota window Weekly · Opus is exhausted');
    }
    for (const model of ['Sonnet', 'weekly', 'model']) {
      const chosen = only(
        qualify({ declarations: [declaration({ model })], providers: [bareQuota('claude', { windows })] }),
      );
      expect(run([chosen]).result.chosenCandidateId).toBe(chosen.id);
    }
    // A model-scoped window that names no model cannot be attributed and blocks every model.
    const anonymous = [windowFixture({ group: 'weekly', id: 'weekly', label: 'Weekly', scope: 'model' })];
    const unattributed = only(
      qualify({
        declarations: [declaration({ model: 'Opus' })],
        providers: [bareQuota('claude', { windows: anonymous })],
      }),
    );
    expect(excluded(run([unattributed]).result, unattributed.id)).toContain(
      'Quota window Weekly applicability to this model is not established.',
    );
  });

  describe('account identity (ADR 0057)', () => {
    const SIGNED_IN = '0123456789abcdef';
    const OTHER = 'fedcba9876543210';
    const signedIn = (overrides: Partial<ExecutorObservation> = {}) =>
      observation({ accountFingerprint: SIGNED_IN, authMethod: 'claude.ai', ...overrides });

    test('an observed identity the declaration does not pin is conditional on the pin, with the exact value', () => {
      const unpinned = only(qualify({ executorObservations: [signedIn()] }));
      expect(unpinned.identity).toEqual({
        declared: null,
        observed: SIGNED_IN,
        observedAt: '2026-10-21T11:50:00.000Z',
        observedProvenance: 'observed-now',
        state: 'unpinned',
      });
      expect(unpinned.qualificationActions).toEqual([
        `Pin the signed-in account: add "accountFingerprint": "${SIGNED_IN}" to routing.executors[] for claude:personal (observed 2026-10-21T11:50:00.000Z); a later change of account then invalidates this route instead of passing unnoticed`,
      ]);
      const { recommendation, result } = run([unpinned]);
      expect(result.chosenCandidateId).toBeNull();
      expect(excluded(result, unpinned.id)).toContain('is observed but not pinned by the declaration');
      expect(recommendation).toEqual({
        candidateId: unpinned.id,
        kind: 'conditional',
        missing: 'account identity pin (routing.executors[].accountFingerprint)',
      });
    });

    test('a pinned identity the signed-in CLI confirms is a real recommendation', () => {
      const confirmed = only(
        qualify({
          declarations: [declaration({ accountFingerprint: SIGNED_IN })],
          executorObservations: [signedIn()],
        }),
      );
      expect(confirmed.identity?.state).toBe('confirmed');
      expect(confirmed.identity?.declared).toBe(SIGNED_IN);
      expect(confirmed.qualificationActions).toEqual([]);
      expect(run([confirmed]).recommendation).toEqual({ candidateId: confirmed.id, kind: 'real', missing: null });
    });

    test('a change of account invalidates the route: the pinned and observed identities disagree', () => {
      const contradicted = only(
        qualify({
          declarations: [declaration({ accountFingerprint: OTHER })],
          executorObservations: [signedIn()],
        }),
      );
      expect(contradicted.identity?.state).toBe('contradicted');
      expect(contradicted.qualificationActions).toEqual([
        `Claude Code is signed in to another account (fingerprint ${SIGNED_IN} observed 2026-10-21T11:50:00.000Z) than claude:personal pins (${OTHER}): sign claude back in to that account, or re-declare routing.executors[].accountFingerprint and declaredAt for the new one`,
      ]);
      const { recommendation, result } = run([contradicted]);
      expect(excluded(result, contradicted.id)).toContain(
        `Account identity contradicts the declaration: the CLI reports account ${SIGNED_IN}`,
      );
      expect(recommendation.kind).toBe('none');
    });

    test('a pin without a current identity observation is conditional on that observation', () => {
      const silent = only(
        qualify({
          declarations: [declaration({ accountFingerprint: SIGNED_IN })],
          executorObservations: [observation()],
        }),
      );
      expect(silent.identity).toMatchObject({ observed: null, observedProvenance: 'unknown', state: 'unobserved' });
      expect(run([silent]).recommendation).toEqual({
        candidateId: silent.id,
        kind: 'conditional',
        missing: 'account identity observation',
      });
      // A stale observation names only the executor observation: identity waits on the same refresh.
      const stale = only(
        qualify({
          declarations: [declaration({ accountFingerprint: SIGNED_IN })],
          executorObservations: [signedIn({ observedAt: '2026-10-21T10:00:00.000Z' })],
        }),
      );
      expect(stale.identity).toMatchObject({ observed: SIGNED_IN, observedProvenance: 'stale', state: 'unobserved' });
      const staleRun = run([stale]);
      expect(staleRun.recommendation).toEqual({
        candidateId: stale.id,
        kind: 'conditional',
        missing: 'executor availability observation',
      });
      expect(staleRun.result.evaluations[0]?.missingData).toContain(
        'Account identity awaits a current executor observation.',
      );
    });

    test('a harness that exposes no identity keeps the single-declaration binding and says so', () => {
      const codex = only(
        qualify({
          declarations: [declaration({ harness: 'codex' })],
          executorObservations: [codexObservation()],
          providers: [bareQuota('codex')],
        }),
      );
      expect(codex.identity?.state).toBe('not-observable');
      const { recommendation, result } = run([codex]);
      expect(recommendation.kind).toBe('real');
      expect(result.evaluations[0]?.missingData).toContain(
        'Account identity is not observable for this harness; the binding rests on the single declaration.',
      );
    });

    test('the signed-in account selects its pinned entry among two that share the bare stream', () => {
      const candidates = qualify({
        declarations: [
          declaration({ accountFingerprint: SIGNED_IN }),
          declaration({ accountFingerprint: OTHER, accountScope: 'work' }),
        ],
        executorObservations: [signedIn()],
      });
      expect(candidates.map((entry) => entry.id.split(':')[0])).toEqual(['declared', 'declared']);
      const personal = candidates.find((entry) => entry.accountScope === 'personal');
      const work = candidates.find((entry) => entry.accountScope === 'work');
      expect(personal?.quota?.key).toBe('claude');
      expect(work?.quota).toBeNull();
      expect(work?.qualificationActions).toContain(
        `The quota stream for claude on machine ${MACHINE} belongs to the signed-in account, which another routing.executors[] entry pins; this entry pins another account`,
      );
      const { recommendation, result } = run(candidates);
      expect(result.chosenCandidateId).toBe(personal?.id ?? null);
      expect(recommendation.kind).toBe('real');
      // Two entries pinned to the same account are still ambiguous.
      const twins = qualify({
        declarations: [
          declaration({ accountFingerprint: SIGNED_IN }),
          declaration({ accountFingerprint: SIGNED_IN, accountScope: 'work' }),
        ],
        executorObservations: [signedIn()],
      });
      expect(twins.filter((entry) => entry.id.startsWith('declared:') && entry.quota !== null)).toEqual([]);
      // An unpinned peer is not called another account: it is told to pin or go.
      const unpinnedPeer = qualify({
        declarations: [declaration({ accountFingerprint: SIGNED_IN }), declaration({ accountScope: 'work' })],
        executorObservations: [signedIn()],
      }).find((entry) => entry.accountScope === 'work');
      expect(unpinnedPeer?.quota).toBeNull();
      expect(unpinnedPeer?.qualificationActions).toContain(
        `The quota stream for claude on machine ${MACHINE} belongs to the signed-in account, which another routing.executors[] entry pins; this entry pins no confirmed account: pin its accountFingerprint or remove it`,
      );
    });

    test('a confirmed identity never overrides an observed API-key sign-in', () => {
      const api = only(
        qualify({
          declarations: [declaration({ accountFingerprint: SIGNED_IN })],
          executorObservations: [signedIn({ authMethod: 'api-key' })],
        }),
      );
      expect(api.identity?.state).toBe('confirmed');
      expect(api.subscription).toBe('api');
      expect(run([api]).recommendation.kind).toBe('none');
    });

    test('an observed-only stream names the fingerprint to declare', () => {
      const observed = only(qualify({ declarations: [], executorObservations: [signedIn()] }));
      expect(observed.qualificationActions[0]).toBe(
        `Add routing.executors[] for claude:<accountScope> with authorization 'allowed', targets [{kind:'any-local-session'}], subscription 'verified', declaredAt, accountFingerprint "${SIGNED_IN}" (the signed-in account)`,
      );
    });
  });
});

describe('engine qualification (ADR 0057)', () => {
  const MACHINE = TARGET.machineId;
  const declared: ExecutorDeclaration = {
    accountFingerprint: '0123456789abcdef',
    accountScope: 'personal',
    alternateModels: ['Opus'],
    authorization: 'allowed',
    capabilities: ['read-only-review'],
    declaredAt: '2026-10-20T08:00:00.000Z',
    effort: null,
    harness: 'claude-code',
    machineId: MACHINE,
    model: 'Fable',
    quality: 'review-capable',
    subscription: 'verified',
    targets: [{ kind: 'any-local-session' }],
  };
  const signedIn: ExecutorObservation = {
    accountFingerprint: '0123456789abcdef',
    authEvidence: 'claude auth status exit 0 loggedIn=true authMethod=claude.ai',
    authMethod: 'claude.ai',
    authState: 'logged-in',
    binaryPath: '/usr/bin/claude',
    harness: 'claude-code',
    machineId: MACHINE,
    observedAt: '2026-10-21T11:59:30.000Z',
    outcome: 'observed',
    version: '2.1.306 (Claude Code)',
  };
  const fableExhausted = quotaFixture('claude-code', {
    key: 'claude',
    state: 'partial',
    windows: [
      windowFixture({ id: 'session', label: '5h', usedPercent: 12, remainingPercent: 88 }),
      windowFixture({ group: 'weekly', id: 'weekly_all', label: 'Weekly', usedPercent: 40, remainingPercent: 60 }),
      windowFixture({
        blocked: true,
        group: 'weekly',
        id: 'model:Fable',
        label: 'Fable · Weekly',
        remainingPercent: 0,
        scope: 'model',
        usedPercent: 100,
      }),
    ],
  });
  const routed = () =>
    qualifyReviewRouting({
      declarations: [declared],
      executorObservations: [signedIn],
      now: NOW,
      providers: [fableExhausted],
      target: TARGET,
    });

  test('decides under the launch policy and builds a bounded decision that survives the boundary', () => {
    const { candidates, recommendation, result } = routed();
    const opusId = `declared:${JSON.stringify([MACHINE, 'claude-code', 'personal'])}:model:1:Opus`;
    expect(recommendation).toEqual({ candidateId: opusId, kind: 'real', missing: null });
    const qualification = buildRoutingQualification({
      candidates,
      executors: { outcome: 'success', refreshed: true },
      recommendation,
      result,
    });
    expect(qualification.qualifiedAt).toBe(NOW);
    expect(qualification.chosenCandidateId).toBe(opusId);
    expect(qualification.candidates.map((entry) => [entry.model, entry.eligible])).toEqual([
      ['Opus', true],
      ['Fable', false],
    ]);
    expect(qualification.candidates[0]?.identity).toEqual({
      declared: '0123456789abcdef',
      observed: '0123456789abcdef',
      observedAt: '2026-10-21T11:59:30.000Z',
      state: 'confirmed',
    });
    expect(qualification.candidates[1]?.exclusionReasons).toContain(
      'Quota window Fable · Weekly is exhausted or blocked.',
    );
    expect(qualification.omittedCandidates).toBe(0);
    expect(parseRoutingQualification(JSON.parse(JSON.stringify(qualification)))).toEqual(qualification);
  });

  test('keeps the decision within its byte budget and counts what it leaves out', () => {
    const { result } = routed();
    const long = 'x'.repeat(2000);
    const many: ReviewCandidate[] = Array.from({ length: 20 }, (_, index) =>
      candidate('codex', { id: `observed:${index}`, qualificationActions: Array.from({ length: 30 }, () => long) }),
    );
    const evaluations = many.map((entry) => ({
      candidateId: entry.id,
      eligible: false,
      exclusionReasons: Array.from({ length: 30 }, () => long),
      missingData: Array.from({ length: 30 }, () => long),
    }));
    const qualification = buildRoutingQualification({
      candidates: many,
      executors: { outcome: 'failed', refreshed: false },
      recommendation: { candidateId: null, kind: 'none', missing: null },
      result: { ...result, chosenCandidateId: null, evaluations },
    });
    expect(qualification.candidates.length).toBeLessThanOrEqual(ROUTING_QUALIFICATION_BOUNDS.maxCandidates);
    expect(qualification.omittedCandidates).toBe(20 - qualification.candidates.length);
    expect(new TextEncoder().encode(JSON.stringify(qualification)).byteLength).toBeLessThanOrEqual(
      ROUTING_QUALIFICATION_BOUNDS.maxBytes,
    );
    expect(qualification.candidates[0]?.actions[0]?.endsWith('…')).toBe(true);
    expect(parseRoutingQualification(qualification)).toEqual(qualification);
  });

  test.each([
    ['an extra field', { leaked: true }],
    ['a non-canonical time', { qualifiedAt: '2026-10-21T12:00:00Z' }],
    ['an unknown executor outcome', { executors: { outcome: 'maybe', refreshed: true } }],
    ['an unknown recommendation', { recommendation: { candidateId: null, kind: 'probably', missing: null } }],
    ['an oversized reason', { reasons: ['x'.repeat(ROUTING_QUALIFICATION_BOUNDS.maxText + 1)] }],
    ['a negative omission count', { omittedCandidates: -1 }],
  ])('refuses %s', (_label, override) => {
    const { candidates, recommendation, result } = routed();
    const qualification = buildRoutingQualification({
      candidates,
      executors: { outcome: 'success', refreshed: true },
      recommendation,
      result,
    });
    expect(parseRoutingQualification({ ...qualification, ...override })).toBeNull();
    const [first] = qualification.candidates;
    expect(
      parseRoutingQualification({
        ...qualification,
        candidates: [{ ...first, identity: { ...first?.identity, state: 'trusted' } }],
      }),
    ).toBeNull();
    expect(
      parseRoutingQualification({
        ...qualification,
        candidates: [{ ...first, identity: { ...first?.identity, observed: 'operator@example.test' } }],
      }),
    ).toBeNull();
  });
});

describe('checkout routing targets (delegation)', () => {
  const MACHINE = TARGET.machineId;
  const CHECKOUT: CheckoutRoutingTarget = {
    kind: 'checkout',
    machineId: MACHINE,
    checkoutPath: '/home/operator/projects/alpha',
    projectLabel: 'alpha',
  };
  const declaration = (overrides: Partial<ExecutorDeclaration> = {}): ExecutorDeclaration => ({
    accountScope: 'personal',
    authorization: 'allowed',
    capabilities: ['read-only-review'],
    declaredAt: '2026-10-20T08:00:00.000Z',
    effort: null,
    harness: 'claude-code',
    machineId: MACHINE,
    model: null,
    quality: 'review-capable',
    subscription: 'verified',
    targets: [{ kind: 'any-local-session' }],
    ...overrides,
  });
  const observation: ExecutorObservation = {
    authEvidence: 'claude auth status exit 0 loggedIn=true',
    authMethod: null,
    authState: 'logged-in',
    binaryPath: '/usr/bin/claude',
    harness: 'claude-code',
    machineId: MACHINE,
    observedAt: '2026-10-21T11:50:00.000Z',
    outcome: 'observed',
    version: '2.1.303 (Claude Code)',
  };
  const quota = quotaFixture('claude-code', { key: 'claude', plan: 'max' });
  const qualify = (overrides: Partial<QualifyReviewCandidatesInput> = {}) =>
    qualifyReviewCandidates({
      declarations: [declaration()],
      executorObservations: [observation],
      now: NOW,
      providers: [quota],
      target: CHECKOUT,
      ...overrides,
    });
  const routingInput = (
    candidates: readonly ReviewCandidate[],
    target: RoutingTarget = CHECKOUT,
  ): ReviewRoutingInput => ({
    candidates,
    policy: POLICY,
    referenceTime: NOW,
    request: {
      action: 'read-only-review',
      minimumQuality: 'review-capable',
      requiredCapabilities: ['read-only-review'],
      target,
    },
  });

  test('a declared any-local-session target admits a checkout, a project target admits it by label only', () => {
    const [admitted] = qualify();
    expect(admitted?.authorizedTarget).toEqual(CHECKOUT);
    const [byProject] = qualify({
      declarations: [declaration({ targets: [{ kind: 'project', projectLabel: 'alpha' }] })],
    });
    expect(byProject?.authorizedTarget).toEqual(CHECKOUT);
    const [refused] = qualify({
      declarations: [declaration({ targets: [{ kind: 'project', projectLabel: 'beta' }] })],
    });
    expect(refused?.authorizedTarget).toBeNull();
    expect(refused?.qualificationActions).toEqual([
      "Declared targets do not admit this checkout (project 'alpha'): add {kind:'project', projectLabel:'alpha'} or {kind:'any-local-session'} to routing.executors[] for claude:personal",
    ]);
  });

  test('a checkout request is evaluated like a session request and a different checkout is another target', () => {
    const candidates = qualify();
    const result = simulateWorkReviewRouting(routingInput(candidates));
    expect(result.chosenCandidateId).toBe(candidates[0]?.id ?? null);
    expect(assessReviewRecommendation(result, candidates).kind).toBe('real');
    const elsewhere = simulateWorkReviewRouting(
      routingInput(candidates, { ...CHECKOUT, checkoutPath: '/home/operator/projects/beta' }),
    );
    expect(elsewhere.chosenCandidateId).toBeNull();
    expect(elsewhere.evaluations[0]?.exclusionReasons).toContain('Authorization belongs to a different target.');
    // A session authorization never admits a checkout and the reverse: the kinds differ.
    const sessionBound = simulateWorkReviewRouting(
      routingInput(candidates.map((entry) => ({ ...entry, authorizedTarget: TARGET }))),
    );
    expect(sessionBound.evaluations[0]?.exclusionReasons).toContain('Authorization belongs to a different target.');
  });

  test.each(['relative/path', '/trailing/', '/double//slash', '/with/../parent', ''])(
    'refuses a checkout target whose path is not absolute and normalized: %j',
    (checkoutPath) => {
      const result = simulateWorkReviewRouting(routingInput(qualify(), { ...CHECKOUT, checkoutPath }));
      expect(result.chosenCandidateId).toBeNull();
      expect(result.evaluations).toEqual([]);
      expect(result.reasons.join(' ')).toContain('exact session or checkout');
    },
  );

  test('evaluateReviewCandidates yields exactly the simulation evaluations and refuses an invalid input', () => {
    const candidates = [
      ...qualify(),
      ...qualify({ declarations: [declaration({ harness: 'codex', accountScope: 'work' })] }),
    ];
    const input = routingInput(candidates);
    expect(evaluateReviewCandidates(input)).toEqual(simulateWorkReviewRouting(input).evaluations);
    expect(() => evaluateReviewCandidates(routingInput(candidates, { ...CHECKOUT, checkoutPath: 'relative' }))).toThrow(
      RangeError,
    );
  });

  test('unsettledReviewFacts names what the recommendation would call missing, and nothing for a settled route', () => {
    const [settled] = qualify();
    expect(settled && unsettledReviewFacts(settled)).toEqual([]);
    const [staleQuota] = qualify({ providers: [{ ...quota, generatedAt: '2026-10-21T11:40:00.000Z' }] });
    expect(staleQuota && unsettledReviewFacts(staleQuota)).toEqual(['quota observation']);
    const staleResult = simulateWorkReviewRouting(routingInput(staleQuota ? [staleQuota] : []));
    expect(assessReviewRecommendation(staleResult, staleQuota ? [staleQuota] : []).missing).toBe('quota observation');
    const [unpinned] = qualify({ executorObservations: [{ ...observation, accountFingerprint: '0123456789abcdef' }] });
    expect(unpinned && unsettledReviewFacts(unpinned)).toEqual([
      'account identity pin (routing.executors[].accountFingerprint)',
    ]);
    const [unobserved] = qualify({ executorObservations: [] });
    expect(unobserved && unsettledReviewFacts(unobserved)).toEqual(['executor availability observation']);
  });
});
