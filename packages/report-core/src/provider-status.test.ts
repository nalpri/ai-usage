import { describe, expect, test } from 'bun:test';
import {
  clampPercent,
  createProviderStatusDataset,
  limitWindowRemainingPercent,
  limitWindowSeverity,
  limitWindowUsedPercent,
  mergeProviderStatusDatasets,
  normalizeCodexRateLimitStatus,
  normalizeProviderResetCredits,
  type ProviderLimitWindow,
  type ProviderResetCredit,
  type ProviderStatus,
  parseProviderStatusDataset,
  providerFamilyLabel,
  providerStatusWithFeedFreshness,
  providerStatusWithFreshness,
  QUOTA_WARNING_USED_PERCENT,
} from './provider-status';

const FIXTURE_GENERATED_AT = '2026-01-01T00:00:00.000Z';

const providerStatusFixture = (overrides: Partial<ProviderStatus> = {}): ProviderStatus => ({
  generatedAt: FIXTURE_GENERATED_AT,
  key: 'codex',
  label: 'Codex',
  source: 'live-api',
  state: 'ok',
  windows: [],
  ...overrides,
});

const providerWindowFixture = (overrides: Partial<ProviderLimitWindow> = {}): ProviderLimitWindow => ({
  blocked: false,
  group: '5h',
  id: 'primary',
  label: '5h',
  limitSeconds: 18_000,
  remainingPercent: 75,
  resetsAt: '2026-01-01T05:00:00.000Z',
  scope: 'global',
  usedPercent: 25,
  ...overrides,
});

const providerResetCreditFixture = (overrides: Partial<ProviderResetCredit> = {}): ProviderResetCredit => ({
  daysLeft: 1,
  expiresAt: '2026-01-02T00:00:00.000Z',
  grantedAt: FIXTURE_GENERATED_AT,
  status: 'available',
  title: 'Reset',
  ...overrides,
});

const providerStatusDatasetFixture = (provider = providerStatusFixture()) =>
  createProviderStatusDataset([provider], new Date(FIXTURE_GENERATED_AT));

describe('provider status', () => {
  test('shared feed freshness ages history and live observations after fifteen minutes without replacing terminal reasons', () => {
    const now = new Date('2026-01-01T00:15:00.000Z');
    for (const source of ['live-api', 'local-history'] as const) {
      const provider = providerStatusFixture({ source });
      expect(providerStatusWithFeedFreshness(provider, now)).toBe(provider);
      expect(providerStatusWithFeedFreshness(provider, new Date(now.getTime() + 1)).state).toBe('stale');
      for (const state of ['auth-required', 'error', 'stale', 'unsupported'] as const) {
        const terminal = { ...provider, state };
        expect(providerStatusWithFeedFreshness(terminal, new Date(now.getTime() + 1))).toBe(terminal);
      }
    }
    const history = providerStatusFixture({ source: 'local-history' });
    expect(providerStatusWithFreshness(history, new Date(now.getTime() + 1))).toBe(history);
    for (const source of ['manual', 'unsupported'] as const) {
      const provider = providerStatusFixture({ source });
      expect(providerStatusWithFeedFreshness(provider, new Date(now.getTime() + 1))).toBe(provider);
    }
  });

  test('reads one consumed share, its mirror, and one severity rule from either published direction', () => {
    const unmeasured = providerWindowFixture({ remainingPercent: null, usedPercent: null });
    const remainingOnly = providerWindowFixture({ remainingPercent: 25, usedPercent: null });
    const usedOnly = providerWindowFixture({ remainingPercent: null, usedPercent: 30 });

    expect(limitWindowUsedPercent(unmeasured)).toBeNull();
    expect(limitWindowRemainingPercent(unmeasured)).toBeNull();
    expect(limitWindowSeverity(unmeasured)).toBe('unknown');
    expect(limitWindowUsedPercent(remainingOnly)).toBe(75);
    expect(limitWindowRemainingPercent(remainingOnly)).toBe(25);
    expect(limitWindowUsedPercent(usedOnly)).toBe(30);
    expect(limitWindowRemainingPercent(usedOnly)).toBe(70);
    expect(limitWindowSeverity(usedOnly)).toBe('ok');
    expect(limitWindowSeverity(providerWindowFixture({ remainingPercent: 21, usedPercent: null }))).toBe('ok');
    expect(limitWindowSeverity(providerWindowFixture({ remainingPercent: 20, usedPercent: null }))).toBe('warning');
    expect(limitWindowSeverity(providerWindowFixture({ usedPercent: QUOTA_WARNING_USED_PERCENT - 1 }))).toBe('ok');
    expect(limitWindowSeverity(providerWindowFixture({ usedPercent: QUOTA_WARNING_USED_PERCENT }))).toBe('warning');
    expect(limitWindowSeverity(providerWindowFixture({ usedPercent: 99 }))).toBe('warning');
    expect(limitWindowSeverity({ ...unmeasured, blocked: true })).toBe('danger');
  });

  test('names a provider family from one table, never the harness label', () => {
    expect(['claude', 'codex', 'cursor', 'gemini', 'opencode', 'rtk'].map((key) => providerFamilyLabel(key))).toEqual([
      'Claude',
      'Codex',
      'Cursor',
      'Gemini',
      'OpenCode',
      'RTK',
    ]);
    expect(providerFamilyLabel('acme')).toBe('acme');
    expect(providerFamilyLabel('acme', 'Acme sub')).toBe('Acme sub');
    expect(providerFamilyLabel('constructor')).toBe('constructor');
  });

  test('normalizes Codex usage payload windows', () => {
    const status = normalizeCodexRateLimitStatus({
      generatedAt: '2026-01-01T00:00:00.000Z',
      source: 'live-api',
      accountId: 'acct_123',
      rateLimits: {
        plan_type: 'plus',
        rate_limit: {
          credits: 2,
          primary_window: {
            used_percent: 25,
            limit_window_seconds: 18_000,
            reset_at: '2026-01-01T05:00:00.000Z',
          },
          secondary_window: {
            used_percent: 110,
            limit_window_seconds: 604_800,
            reset_at: 'not a date',
            allowed: false,
          },
        },
        additional_rate_limits: [
          {
            limit_name: 'gpt-5-codex',
            rate_limit: {
              primary_window: {
                used_percent: -5,
                limit_window_seconds: 18_000,
                reset_at: '2026-01-01T01:00:00.000Z',
              },
            },
          },
        ],
      },
    });

    expect(status?.key).toBe('codex:acct_123');
    expect(status?.plan).toBe('plus');
    expect(status?.resetCreditsAvailable).toBe(2);
    expect(status?.state).toBe('partial');
    expect(
      status?.windows.map((window) => [window.id, window.label, window.usedPercent, window.group, window.blocked]),
    ).toEqual([
      ['primary', '5h', 25, '5h', false],
      ['secondary', 'Weekly', 100, 'weekly', true],
      ['gpt-5-codex:primary', '5h', 0, 'gpt-5-codex', false],
    ]);
  });

  test('interprets WHAM reset_at epochs as Unix seconds and preserves ISO timestamps', () => {
    const status = normalizeCodexRateLimitStatus({
      generatedAt: '2026-01-01T00:00:00.000Z',
      source: 'live-api',
      rateLimits: {
        primary_window: {
          used_percent: 25,
          limit_window_seconds: 18_000,
          reset_at: 1_767_243_600,
        },
        secondary_window: {
          used_percent: 50,
          limit_window_seconds: 604_800,
          reset_at: '1767247200',
        },
        additional_rate_limits: [
          {
            limit_name: 'gpt-5-codex',
            rate_limit: {
              primary_window: {
                used_percent: 10,
                limit_window_seconds: 18_000,
                reset_at: '2026-01-01T07:00:00.000Z',
              },
            },
          },
        ],
      },
    });

    expect(status?.windows.map((window) => window.resetsAt)).toEqual([
      '2026-01-01T05:00:00.000Z',
      '2026-01-01T06:00:00.000Z',
      '2026-01-01T07:00:00.000Z',
    ]);
  });

  test('drops a Codex field no number or date can be read from instead of throwing', () => {
    // Valid JSON whose objects have no callable valueOf/toString: `Number()` or `String()` on them throws.
    const unreadable = JSON.parse('{"valueOf":1,"toString":1}');
    const nullToString = JSON.parse('{"toString":null}');
    const read = () =>
      normalizeCodexRateLimitStatus({
        generatedAt: '2026-01-01T00:00:00.000Z',
        source: 'local-history',
        rateLimits: {
          credits: unreadable,
          primary: { used_percent: nullToString, window_minutes: unreadable, resets_at: unreadable },
          secondary: { used_percent: 40, limit_window_seconds: nullToString, reset_at: nullToString },
        },
      });

    expect(read).not.toThrow();
    const status = read();
    expect(status?.resetCreditsAvailable).toBeUndefined();
    expect(
      status?.windows.map((window) => [window.id, window.usedPercent, window.limitSeconds, window.resetsAt]),
    ).toEqual([
      ['primary', null, null, null],
      ['secondary', 40, null, null],
    ]);
  });

  test('leaves out a Codex value the status validator would refuse, never reading it as 0', () => {
    const read = (rateLimits: unknown) =>
      normalizeCodexRateLimitStatus({ generatedAt: '2026-01-01T00:00:00.000Z', source: 'local-history', rateLimits });
    const status = read({
      credits: -5,
      primary: { used_percent: '   ', window_minutes: 1e308, resets_at: '+275760-09-13T00:00:00Z' },
      secondary: { used_percent: '\t', window_minutes: '1e400', reset_at: 300_000_000_000 },
    });

    expect(status).not.toBeNull();
    expect(parseProviderStatusDataset(createProviderStatusDataset(status ? [status] : []))).not.toBeNull();
    expect(status).not.toHaveProperty('resetCreditsAvailable');
    expect(status).not.toHaveProperty('creditsBalance');
    expect(
      status?.windows.map((window) => [window.id, window.usedPercent, window.limitSeconds, window.resetsAt]),
    ).toEqual([
      ['primary', null, null, null],
      ['secondary', null, null, null],
    ]);
    for (const credits of ['', '   ', '\t', 'Infinity', '1e400']) {
      expect(read({ credits })).not.toHaveProperty('resetCreditsAvailable');
    }
    expect(read({ credits: ' 3 ' })).toMatchObject({ creditsBalance: '3', resetCreditsAvailable: 3 });
    expect(read({ credits: 0 })).toMatchObject({ creditsBalance: '0', resetCreditsAvailable: 0 });
  });

  test('reads a blank percentage as absent and a numeric one as before', () => {
    expect([' ', '\t', '', '\n'].map(clampPercent)).toEqual([null, null, null, null]);
    expect([' 30 ', '0', 0, -5, 150, '1e400'].map(clampPercent)).toEqual([30, 0, 0, 0, 100, null]);
  });

  // The reading order is the top-level primary and secondary windows, then each additional limit under the
  // record the windows come from (index order, primary before secondary), then the additional limits at the
  // payload root when that record is nested under `rate_limit`. The first window that claims an id is kept.
  const repeatedWindowIds: ReadonlyArray<{ id: string; name: string; rateLimits: Record<string, unknown> }> = [
    {
      name: 'a limit name and a model name that are the same (the named item, index 0, is first)',
      id: 'm:primary',
      rateLimits: {
        additional_rate_limits: [
          { limit_name: 'm', primary: { used_percent: 11, window_minutes: 300 } },
          { model: 'm', primary: { used_percent: 22, window_minutes: 300 } },
        ],
      },
    },
    {
      name: 'two items with the same limit name (index 0 is first)',
      id: 'm:primary',
      rateLimits: {
        additional_rate_limits: [
          { limit_name: 'm', primary: { used_percent: 11, window_minutes: 300 } },
          { limit_name: 'm', primary: { used_percent: 22, window_minutes: 300 } },
        ],
      },
    },
    {
      name: 'a limit named like the fallback of an unnamed item (the named item, index 0, is first)',
      id: 'additional-2:primary',
      rateLimits: {
        additional_rate_limits: [
          { limit_name: 'additional-2', primary: { used_percent: 11, window_minutes: 300 } },
          { primary: { used_percent: 22, window_minutes: 300 } },
        ],
      },
    },
    {
      name: 'one limit under the nested rate_limit and at the payload root (the nested one is first)',
      id: 'm:primary',
      rateLimits: {
        rate_limit: {
          additional_rate_limits: [{ limit_name: 'm', primary: { used_percent: 11, window_minutes: 300 } }],
        },
        additional_rate_limits: [{ limit_name: 'm', primary: { used_percent: 22, window_minutes: 300 } }],
      },
    },
    // The store writes a lone UTF-16 surrogate as U+FFFD, so these ids are one key there: the emitted id is
    // already in that form, and only the first window is kept.
    {
      name: 'two different lone surrogates as limit names (index 0 is first)',
      id: '�:primary',
      rateLimits: {
        additional_rate_limits: [
          { limit_name: '\ud800', primary: { used_percent: 11, window_minutes: 300 } },
          { limit_name: '\udbff', primary: { used_percent: 22, window_minutes: 300 } },
        ],
      },
    },
    {
      name: 'a lone surrogate beside U+FFFD itself (index 0 is first)',
      id: '�:primary',
      rateLimits: {
        additional_rate_limits: [
          { limit_name: '\ud800', primary: { used_percent: 11, window_minutes: 300 } },
          { limit_name: '�', primary: { used_percent: 22, window_minutes: 300 } },
        ],
      },
    },
    {
      name: 'two different lone surrogates as model names (index 0 is first)',
      id: '�:primary',
      rateLimits: {
        additional_rate_limits: [
          { model: '\ud800', primary: { used_percent: 11, window_minutes: 300 } },
          { model: '\udc00', primary: { used_percent: 22, window_minutes: 300 } },
        ],
      },
    },
  ];

  test.each(repeatedWindowIds)('keeps the first Codex window that claims an id: $name', ({ id, rateLimits }) => {
    const status = normalizeCodexRateLimitStatus({
      generatedAt: '2026-01-01T00:00:00.000Z',
      source: 'local-history',
      rateLimits,
    });

    // Exactly one window holds the id, and it is the first one read (used 11), not the later one (used 22).
    expect(status?.windows.map((window) => [window.id, window.usedPercent])).toEqual([[id, 11]]);
    expect(status?.windows.every((window) => window.id.isWellFormed())).toBe(true);
  });

  test('normalizes nested reset credit payloads', () => {
    const credits = normalizeProviderResetCredits(
      {
        rate_limit_reset_credits: {
          available_count: 1,
          credits: [
            {
              title: 'Reset 1',
              status: 'available',
              granted_at: '2026-01-01T00:00:00.000Z',
              expires_at: '2026-01-03T00:00:00.000Z',
            },
            { title: 'Redeemed', status: 'redeemed', expires_at: 'invalid' },
          ],
        },
      },
      new Date('2026-01-01T00:00:00.000Z'),
    );

    expect(credits).toEqual([
      {
        title: 'Reset 1',
        status: 'available',
        grantedAt: '2026-01-01T00:00:00.000Z',
        expiresAt: '2026-01-03T00:00:00.000Z',
        daysLeft: 2,
      },
      { title: 'Redeemed', status: 'redeemed', grantedAt: null, expiresAt: null, daysLeft: null },
    ]);
  });

  test('parses and merges valid provider status datasets only', () => {
    const olderProvider = providerStatusFixture({ source: 'local-history' });
    const older = providerStatusDatasetFixture(olderProvider);
    const newer = createProviderStatusDataset(
      [{ ...olderProvider, generatedAt: '2026-01-02T00:00:00.000Z', state: 'stale' }],
      new Date('2026-01-02T00:00:00.000Z'),
    );

    expect(parseProviderStatusDataset({ schemaVersion: 1, providers: [] })).toBeNull();
    expect(mergeProviderStatusDatasets([older, newer])?.providers[0]?.state).toBe('stale');
  });

  test('rejects malformed reset-credit collections', () => {
    const provider = providerStatusFixture({ resetCredits: [] });
    const dataset = providerStatusDatasetFixture(provider);

    expect(
      parseProviderStatusDataset({
        ...dataset,
        providers: [{ ...provider, resetCredits: {} }],
      }),
    ).toBeNull();
  });

  test('rejects provider states inherited from Object.prototype', () => {
    const provider = providerStatusFixture();
    const dataset = providerStatusDatasetFixture(provider);

    expect(
      parseProviderStatusDataset({
        ...dataset,
        providers: [{ ...provider, state: '__proto__' }],
      }),
    ).toBeNull();
  });

  test('requires a recognized provider-status source', () => {
    const provider = providerStatusFixture();
    const dataset = providerStatusDatasetFixture(provider);
    const { source: _, ...providerWithoutSource } = provider;

    expect(
      parseProviderStatusDataset({
        ...dataset,
        providers: [providerWithoutSource],
      }),
    ).toBeNull();
  });

  test('requires a recognized scope for every quota window', () => {
    const window = providerWindowFixture();
    const provider = providerStatusFixture({ windows: [window] });
    const dataset = providerStatusDatasetFixture(provider);
    const { scope: _, ...windowWithoutScope } = window;

    expect(
      parseProviderStatusDataset({
        ...dataset,
        providers: [{ ...provider, windows: [windowWithoutScope] }],
      }),
    ).toBeNull();
  });

  test('rejects invalid timestamps throughout the serialized dataset', () => {
    const resetCredit = providerResetCreditFixture();
    const window = providerWindowFixture();
    const provider = providerStatusFixture({ resetCredits: [resetCredit], windows: [window] });
    const dataset = providerStatusDatasetFixture(provider);
    const invalidDatasets = [
      { ...dataset, generatedAt: 'invalid' },
      { ...dataset, providers: [{ ...provider, generatedAt: 'invalid' }] },
      {
        ...dataset,
        providers: [{ ...provider, windows: [{ ...window, resetsAt: 'invalid' }] }],
      },
      {
        ...dataset,
        providers: [{ ...provider, resetCredits: [{ ...resetCredit, grantedAt: 'invalid' }] }],
      },
      {
        ...dataset,
        providers: [{ ...provider, resetCredits: [{ ...resetCredit, expiresAt: 'invalid' }] }],
      },
    ];

    expect(invalidDatasets.map(parseProviderStatusDataset)).toEqual([null, null, null, null, null]);
  });

  test('accepts complete RFC3339 timestamps and rejects ambiguous or calendar-normalized dates', () => {
    const offsetTimestamp = '2026-01-01T01:00:00+01:00';
    const provider = providerStatusFixture({ generatedAt: offsetTimestamp });
    const validDataset = {
      ...providerStatusDatasetFixture(provider),
      generatedAt: offsetTimestamp,
    };

    expect(parseProviderStatusDataset(validDataset)).not.toBeNull();

    const invalidTimestamps = ['0', '2026-01-01', '2026-02-31T00:00:00.000Z'];
    expect(
      invalidTimestamps.map((generatedAt) =>
        parseProviderStatusDataset({
          ...validDataset,
          generatedAt,
          providers: [{ ...provider, generatedAt }],
        }),
      ),
    ).toEqual([null, null, null]);
  });

  test('rejects non-finite and out-of-range serialized numbers', () => {
    const resetCredit = providerResetCreditFixture();
    const window = providerWindowFixture();
    const provider = providerStatusFixture({
      resetCredits: [resetCredit],
      resetCreditsAvailable: 1,
      windows: [window],
    });
    const dataset = providerStatusDatasetFixture(provider);
    const withWindowNumber = (field: string, value: number) => ({
      ...dataset,
      providers: [{ ...provider, windows: [{ ...window, [field]: value }] }],
    });
    const invalidDatasets = [
      withWindowNumber('usedPercent', Number.NaN),
      withWindowNumber('usedPercent', -1),
      withWindowNumber('usedPercent', 101),
      withWindowNumber('remainingPercent', Number.POSITIVE_INFINITY),
      withWindowNumber('remainingPercent', -1),
      withWindowNumber('remainingPercent', 101),
      withWindowNumber('limitSeconds', Number.POSITIVE_INFINITY),
      withWindowNumber('limitSeconds', 0),
      {
        ...dataset,
        providers: [{ ...provider, resetCreditsAvailable: -1 }],
      },
      {
        ...dataset,
        providers: [{ ...provider, resetCredits: [{ ...resetCredit, daysLeft: Number.POSITIVE_INFINITY }] }],
      },
    ];

    expect(invalidDatasets.every((value) => parseProviderStatusDataset(value) === null)).toBe(true);
  });

  test('rejects incorrectly typed optional provider fields', () => {
    const resetCredit = providerResetCreditFixture();
    const provider = providerStatusFixture({ resetCredits: [resetCredit] });
    const dataset = providerStatusDatasetFixture(provider);
    const withProviderField = (field: string, value: unknown) => ({
      ...dataset,
      providers: [{ ...provider, [field]: value }],
    });
    const invalidDatasets = [
      withProviderField('accountLabel', 1),
      withProviderField('creditsBalance', 1),
      withProviderField('plan', []),
      withProviderField('machineId', null),
      withProviderField('machineLabel', {}),
      withProviderField('warnings', 'collection failed'),
      withProviderField('warnings', ['safe warning', 1]),
      {
        ...dataset,
        providers: [{ ...provider, resetCredits: [{ ...resetCredit, title: null }] }],
      },
      {
        ...dataset,
        providers: [{ ...provider, resetCredits: [{ ...resetCredit, status: 1 }] }],
      },
    ];

    expect(invalidDatasets.every((value) => parseProviderStatusDataset(value) === null)).toBe(true);
  });

  test('rejects empty provider and machine identity strings before multi-machine merge', () => {
    const provider = providerStatusFixture();
    const dataset = providerStatusDatasetFixture(provider);
    const invalidDatasets = [
      { ...dataset, providers: [{ ...provider, key: '' }] },
      { ...dataset, providers: [{ ...provider, label: '   ' }] },
      { ...dataset, providers: [{ ...provider, machineId: '' }] },
      { ...dataset, providers: [{ ...provider, machineLabel: '   ' }] },
    ];

    expect(invalidDatasets.every((value) => parseProviderStatusDataset(value) === null)).toBe(true);

    const machineA = providerStatusDatasetFixture(providerStatusFixture({ machineId: 'machine-a' }));
    const machineB = providerStatusDatasetFixture(providerStatusFixture({ machineId: 'machine-b' }));
    expect(mergeProviderStatusDatasets([machineA, machineB])?.providers.map((entry) => entry.machineId)).toEqual([
      'machine-a',
      'machine-b',
    ]);
  });

  test('rejects empty quota-window identity and warning strings', () => {
    const window = providerWindowFixture();
    const provider = providerStatusFixture({ warnings: ['Collection delayed'], windows: [window] });
    const dataset = providerStatusDatasetFixture(provider);
    const invalidDatasets = [
      { ...dataset, providers: [{ ...provider, windows: [{ ...window, id: '' }] }] },
      { ...dataset, providers: [{ ...provider, windows: [{ ...window, label: '   ' }] }] },
      { ...dataset, providers: [{ ...provider, windows: [{ ...window, group: '' }] }] },
      { ...dataset, providers: [{ ...provider, warnings: ['Collection delayed', '   '] }] },
    ];

    expect(invalidDatasets.every((value) => parseProviderStatusDataset(value) === null)).toBe(true);
  });
});
