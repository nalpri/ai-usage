/**
 * Writes `quota.json` from the TypeScript application: `bun crates/ai-usage-domain/tests/golden/make-quota.js`.
 * Synthetic answers of the provider clients, and what the reference reads in them.
 */
import path from 'node:path';

// An instant without an offset is one of the zone of the process.
process.env.TZ = 'Europe/Paris';
const root = path.resolve(import.meta.dir, '../../../..');
const {
  normalizeClaudeAgentSdkQuotaObservation,
  normalizeCodexAppServerQuotaObservation,
  normalizeOpenCodeUsageLimitsObservation,
  isCodexQuotaAvailabilityWindow,
  codexQuotaWindowModel,
  projectLatestProviderQuotaObservation,
  withoutSupersededUnscopedQuotaHeads,
} = await import(path.join(root, 'packages/report-core/src/provider-quota.ts'));

/** As the engine gives it. Its fraction is lost. */
const OBSERVED_AT = new Date('2026-07-15T10:00:00.250Z');
const RESETS_AT = 1_784_120_400; // 2026-07-15T13:00:00Z
const LOCAL = '2026-07-15T13:00:00';
const reader = { machineId: 'machine-one', machineLabel: 'Machine one', observedAt: OBSERVED_AT };

const window = (change) => ({ resetsAt: RESETS_AT, usedPercent: 20, windowDurationMins: 300, ...change });
/** A snapshot of an older client, which says nothing of models and spending. */
const older = (change) => ({
  limitId: 'codex',
  limitName: null,
  planType: 'pro',
  primary: window(),
  secondary: null,
  ...change,
});
const current = (change) =>
  older({
    individualLimit: null,
    normalModelSlug: null,
    rateLimitReachedType: null,
    spendControlReached: false,
    ...change,
  });
const durations = [1, 90, 60, 300, 1439, 1440, 2880, 10_080, 40_320, 43_200, 44_640, 44_641, 1e308, 0, -5, 0.5, 1e25];
const values = [
  null,
  true,
  '',
  '  ',
  ' 42 ',
  '1e1',
  '0x10',
  '1_0',
  'Infinity',
  '1e999',
  -5,
  100,
  150,
  0,
  33.333,
  1e-9,
  {},
  [],
  [5],
];
const credit = (change) => ({ expiresAt: RESETS_AT, grantedAt: null, status: 'available', title: 'Reset', ...change });
const credits = (rateLimitResetCredits) => ({ rateLimitResetCredits, rateLimits: older() });

const codex = {
  'no limits': {},
  'limits of another type': { rateLimits: [] },
  'an answer of another type': [],
  'empty limits': { rateLimits: {} },
  'one window of an older client': { rateLimits: older() },
  'two windows': { rateLimits: older({ secondary: window({ usedPercent: 81.5, windowDurationMins: 10_080 }) }) },
  'a window that begins again within the second': {
    rateLimits: current({ primary: window({ resetsAt: 1_784_109_600.1 }) }),
  },
  'a window that is used up': { rateLimits: older({ primary: window({ usedPercent: 100 }) }) },
  'a limit that was reached': { rateLimits: older({ rateLimitReachedType: 'rate_limit_reached' }) },
  'a current client': { rateLimits: current() },
  'a current client past its spending': { rateLimits: current({ spendControlReached: true }) },
  'a current client without a window': { rateLimits: current({ primary: null }) },
  'a current client that forgets a window': { rateLimits: { ...current(), secondary: undefined } },
  'a current client with a window that started again': { rateLimits: current({ primary: window({ resetsAt: 1 }) }) },
  'a current client that says no duration': { rateLimits: current({ primary: window({ windowDurationMins: null }) }) },
  'a current client that is used up': { rateLimits: current({ secondary: window({ usedPercent: 120 }) }) },
  'an individual limit with room': {
    rateLimits: current({ individualLimit: { remainingPercent: 40, resetsAt: RESETS_AT } }),
  },
  'an individual limit without room': {
    rateLimits: current({ individualLimit: { remainingPercent: 0, resetsAt: RESETS_AT } }),
  },
  'an individual limit of another type': { rateLimits: current({ individualLimit: 'none' }) },
  'a scope that is not known': { rateLimits: current({ limitId: 'other', limitName: ' Other ' }) },
  'a model that is not trimmed': { rateLimits: current({ normalModelSlug: ' gpt ' }) },
  'an identity with signs': { rateLimits: older({ limitId: " a:b/c é'()*~! ", limitName: 'Named' }) },
  'an identity that looks like an availability': { rateLimits: older({ limitId: 'availability:codex:x' }) },
  'several limits': {
    rateLimits: current(),
    rateLimitsByLimitId: {
      zeta: current({ limitId: 'zeta', limitName: 'Zeta', normalModelSlug: 'gpt/ä b' }),
      12: current({ limitId: '12', limitName: 'Twelve', normalModelSlug: 'gpt-12', spendControlReached: true }),
      3: current({ limitId: '3', limitName: 'Codex', normalModelSlug: 'gpt-3', primary: null }),
      alpha: 'nothing',
      codex: current({ primary: window({ usedPercent: 50 }) }),
    },
  },
  'a limit that is blocked the second time': {
    rateLimits: older(),
    rateLimitsByLimitId: { codex: older({ primary: window({ usedPercent: 100 }) }) },
  },
  'a refusal, then a doubt': {
    rateLimits: current({ spendControlReached: true }),
    rateLimitsByLimitId: { codex: current({ primary: null }) },
  },
  ...Object.fromEntries(
    durations.map((windowDurationMins) => [
      `a window of ${windowDurationMins} minutes`,
      {
        rateLimits: older({
          primary: window({ windowDurationMins }),
          secondary: window({ windowDurationMins: String(windowDurationMins) }),
        }),
      },
    ]),
  ),
  ...Object.fromEntries(
    values.map((value) => [
      `a window with ${JSON.stringify(value)} everywhere`,
      {
        rateLimits: older({
          primary: window({ usedPercent: value }),
          secondary: { resetsAt: value, usedPercent: value, windowDurationMins: value },
        }),
      },
    ]),
  ),
  'an instant without an offset': { rateLimits: older({ primary: window({ resetsAt: LOCAL }) }) },
  'instants as texts': {
    rateLimits: older({
      primary: window({ resetsAt: '2026-07-15T13:00:00+02:00' }),
      secondary: window({ resetsAt: String(RESETS_AT) }),
    }),
  },
  'instants past every date': {
    rateLimits: older({ primary: window({ resetsAt: 1e15 }), secondary: window({ resetsAt: 253_402_300_800 }) }),
  },
  'a fraction of a second': {
    rateLimits: older({ primary: window({ resetsAt: 1.9999 }), secondary: window({ resetsAt: -1.9999 }) }),
  },
  'a blank plan and names': { rateLimits: older({ limitId: ' ', limitName: ' ', planType: ' ' }) },
  'no saved reset': credits({ availableCount: 0, credits: [] }),
  'the count of the saved resets alone': credits({ availableCount: 3 }),
  'saved resets': credits({
    availableCount: 2,
    credits: [
      credit(),
      credit({ status: 'redeemed', grantedAt: RESETS_AT, expiresAt: '2026' }),
      credit({ expiresAt: 253_402_300_800, grantedAt: 1.5, status: 'unknown' }),
      credit({ status: 'lost' }),
      credit({ status: null }),
      'credit',
    ],
  }),
  'too many saved resets': credits({ availableCount: 65, credits: Array.from({ length: 65 }, () => credit()) }),
  'as many saved resets as are kept': credits({
    availableCount: 64,
    credits: Array.from({ length: 64 }, () => credit()),
  }),
  ...Object.fromEntries(
    [-1, 1.5, '2', null, 9_007_199_254_740_992, 9_007_199_254_740_991].map((availableCount) => [
      `${JSON.stringify(availableCount)} saved resets`,
      credits({ availableCount, credits: null }),
    ]),
  ),
};

const limit = (change) => ({
  group: 'session',
  kind: 'session',
  percent: 12,
  resets_at: '2026-07-15T13:00:00Z',
  ...change,
});
const usage = (rate_limits, change) => ({
  rate_limits,
  rate_limits_available: true,
  subscription_type: 'max',
  ...change,
});
const signedOut = { apiProvider: 'firstParty', tokenSource: 'none' };
const nothing = { rate_limits: null, rate_limits_available: false, subscription_type: null };

const claude = {
  'an empty usage': [{}],
  'a usage of another type': ['usage'],
  'a subscription': [
    usage({
      limits: [
        limit(),
        limit({ group: 'weekly', kind: 'weekly_all', percent: 82, severity: 'warning' }),
        limit({ group: 'weekly', kind: 'weekly_opus', percent: '100', scope: 'opus' }),
        limit({ group: 'weekly', kind: 'weekly_sonnet', percent: null }),
        limit({ group: 'monthly', kind: 'monthly_extra_use' }),
        limit({ group: null, kind: 'éclair' }),
        limit({ group: 'other', kind: '_blank', resets_at: null }),
        limit({ kind: ' session ', percent: 99 }),
        limit({ kind: 'nothing', percent: null, resets_at: 'soon' }),
        limit({ kind: 5 }),
        'limit',
      ],
      five_hour: { resets_at: null, utilization: 77 },
      model_scoped: [
        { display_name: 'Opus', resets_at: '2026-07-20T00:00:00.123456+00:00', utilization: 3.5 },
        { display_name: ' Opus ', resets_at: null, utilization: 9 },
        { display_name: '', utilization: 9 },
        { display_name: 'Fable', utilization: null },
        null,
      ],
    }),
  ],
  'the named members alone': [
    usage({
      five_hour: { resets_at: 1_784_120_400_000, utilization: 100 },
      limits: [],
      seven_day: { resets_at: '2026-07-20', utilization: 5 },
    }),
  ],
  'an instant without an offset': [
    usage({
      limits: [limit({ percent: null, resets_at: LOCAL }), limit({ kind: 'other', resets_at: '2026-10-25 02:30' })],
      model_scoped: [{ display_name: 'Opus', resets_at: '2026-03-29T02:30:00' }],
    }),
  ],
  'the last second of four digits': [usage({ limits: [limit({ percent: null, resets_at: '9999-12-31T23:59:59' })] })],
  'a moment after the end of a day': [
    usage({ limits: [limit({ percent: null, resets_at: '2026-07-15T24:00:00.0001Z' })] }),
  ],
  'the named members beside an unreadable list': [
    usage({ five_hour: { utilization: 1 }, limits: [{}], seven_day: 'none' }),
  ],
  'windows that are not available': [usage({ limits: [limit()] }, { rate_limits_available: false })],
  'windows of somebody signed out': [usage({ limits: [limit()] }), signedOut],
  'no window and nobody known': [nothing],
  'no window and nobody signed in': [nothing, signedOut],
  'no window and nobody signed in, said twice': [nothing, { ...signedOut, apiKeySource: 'none' }],
  'no window and no provider named': [nothing, { tokenSource: 'none' }],
  'no window and a key': [nothing, { ...signedOut, apiKeySource: 'ANTHROPIC_API_KEY' }],
  'no window and a key that is null': [nothing, { ...signedOut, apiKeySource: null }],
  'no window and another provider': [nothing, { apiProvider: 'bedrock', tokenSource: 'none' }],
  'no window and a subscription': [nothing, { ...signedOut, subscriptionType: null }],
  'no window and a token': [nothing, { ...signedOut, tokenSource: 'claude.ai' }],
  'no window and an account of another type': [nothing, 'account'],
  ...Object.fromEntries(
    values.map((value) => [
      `${JSON.stringify(value)} everywhere`,
      // JavaScript guesses a day in `42`, in the zone of the process. The port reads no instant there.
      [
        usage({
          limits: [
            limit({ group: value, percent: value }),
            limit({ kind: 'other', percent: value, resets_at: typeof value === 'string' ? 'soon' : value }),
          ],
        }),
      ],
    ]),
  ),
};

const meter = (change) => ({ limited: false, percent: 25, resetsAt: RESETS_AT * 1000, ...change });
const opencode = {
  'an answer of another type': 'data',
  'a list': [],
  'no subscription': { budgets: [{ limit: 5 }], workspace: { id: 'workspace' } },
  'a subscription of another type': { go: true },
  'an empty subscription': { go: {} },
  'three meters': { go: { monthly: meter({ percent: 2.25 }), rolling: meter(), weekly: meter({ percent: 90 }) } },
  'a meter that refuses': { go: { rolling: meter({ limited: true }), weekly: meter({ limited: 'yes' }) } },
  'a meter that is used up': { go: { rolling: meter({ percent: 100 }) } },
  'a meter that starts again at a text': {
    go: { rolling: meter({ resetsAt: '2026-07-15T13:00:00Z' }), weekly: { resetsAt: '1' } },
  },
  ...Object.fromEntries(
    values.map((value) => [
      `${JSON.stringify(value)} everywhere`,
      { go: { rolling: meter({ percent: value }), weekly: { percent: value, resetsAt: value } } },
    ]),
  ),
};

/** As a client sends it: what JSON cannot say is not in it. */
const sent = (value) => JSON.parse(JSON.stringify(value));
const observations = [
  ...Object.entries(codex).map(([name, given]) => {
    const result = sent(given);
    return {
      provider: 'codex',
      name,
      answer: result,
      expected: normalizeCodexAppServerQuotaObservation({ ...reader, accountScope: 'account', result }),
    };
  }),
  ...Object.entries(claude).map(([name, given]) => {
    const [result, account] = sent(given);
    return {
      provider: 'claude',
      name,
      answer: result,
      account,
      expected: normalizeClaudeAgentSdkQuotaObservation({ ...reader, account, result }),
    };
  }),
  ...Object.entries(opencode).map(([name, given]) => {
    const result = sent(given);
    return {
      provider: 'opencode',
      name,
      answer: result,
      expected: normalizeOpenCodeUsageLimitsObservation({ ...reader, result }),
    };
  }),
];

/** Numbers past the range of a double, which JavaScript reads as infinities and cannot write. */
const readers = {
  codex: (result) => normalizeCodexAppServerQuotaObservation({ ...reader, accountScope: 'account', result }),
  claude: (result) => normalizeClaudeAgentSdkQuotaObservation({ ...reader, result }),
  opencode: (result) => normalizeOpenCodeUsageLimitsObservation({ ...reader, result }),
};
const available = JSON.stringify({ rateLimits: current({ planType: null }) });
const allowance = JSON.stringify({ go: { rolling: meter() } });
const limited = JSON.stringify({ rate_limits: { limits: [limit({ scope: null })] } });
const outOfRange = [
  ['codex', '1e400'],
  ['codex', '{"rateLimits":1e400}'],
  ['codex', available.replace('"rateLimitReachedType":null', '"rateLimitReachedType":1e400')],
  ['codex', available.replace('"spendControlReached":false', '"spendControlReached":1e400')],
  ['codex', available.replace('"individualLimit":null', '"individualLimit":1e400')],
  ['codex', available.replace('"normalModelSlug":null', '"normalModelSlug":1e400')],
  ['codex', available.replace('"primary":{', '"primary":1e400,"other":{')],
  ['codex', available.replace('"secondary":null', '"secondary":1e400')],
  ['codex', available.replace('"usedPercent":20', '"usedPercent":1e400')],
  ['codex', available.replace('"usedPercent":20', '"usedPercent":-1e400')],
  ['codex', available.replace('"windowDurationMins":300', '"windowDurationMins":1e400')],
  ['codex', available.replace(String(RESETS_AT), '1e400')],
  ['codex', available.replace('{', '{"rateLimitsByLimitId":1e400,"rateLimitResetCredits":1e400,')],
  ['codex', available.replace('{', '{"rateLimitResetCredits":{"availableCount":1e400},')],
  ['codex', available.replace('{', '{"rateLimitResetCredits":{"availableCount":1,"credits":[1e400]},')],
  ['claude', '1e400'],
  ['claude', '{"rate_limits":1e400}'],
  ['claude', limited.replace('"percent":12', '"percent":1e400')],
  ['claude', limited.replace('"scope":null', '"scope":1e400')],
  ['claude', limited.replace('[{', '[1e400,{')],
  ['opencode', '1e400'],
  ['opencode', '{"go":1e400}'],
  ['opencode', '{"go":{"rolling":1e400}}'],
  ['opencode', allowance.replace(/"percent":[\d.]+/, '"percent":1e400')],
  ['opencode', allowance.replace(/"resetsAt":\d+/, '"resetsAt":1e400')],
].map(([provider, text]) => {
  if (!text.includes('1e400')) {
    throw new Error(`${provider}: ${text}`);
  }
  return { provider, text, expected: readers[provider](JSON.parse(text)) };
});

/** The status of some of the observations above, confirmed at another instant. */
const CONFIRMATIONS = ['2026-07-15T10:20:00.000Z', '2026-07-15T09:00:00.000Z', 'never'];
const SHOWN = [
  'two windows',
  'a limit that was reached',
  'saved resets',
  'the count of the saved resets alone',
  'no window and nobody signed in',
  'three meters',
];
const statuses = SHOWN.flatMap((name) => {
  const { expected: observation, provider } = observations.find((observed) => observed.name === name);
  return CONFIRMATIONS.map((lastObservedAt) => ({
    provider,
    name,
    lastObservedAt,
    expected: projectLatestProviderQuotaObservation({ lastObservedAt, observation }),
  }));
});

const windowIds = [
  'availability:codex:codex',
  'model:codex:gpt%2F5:codex:availability',
  'model:codex:gpt%2:codex:availability',
  'model:codex:%FF:codex:availability',
  'model:codex:gpt%C3%A9:codex:primary',
  'model:codex::codex:availability',
  'model:codex:gpt',
  'codex:availability',
  'codex:primary',
  '',
];

const head = (accountScope, lastObservedAt, change) => ({
  accountScope,
  lastObservedAt,
  machineId: 'one',
  providerKey: 'codex',
  ...change,
});
const at = (minute) => `2026-07-15T10:${minute}:00.000Z`;
const headLists = [
  [],
  [head(null, at(10))],
  [head(null, at(10)), head('a', at(10))],
  [head(null, at(11)), head('a', at(10))],
  [head('', at(10)), head('a', at(11)), head('b', at(12)), head(null, at(12))],
  [head(null, at(10)), head('a', at(11), { machineId: 'two' }), head('a', at(11), { providerKey: 'claude' })],
  [head(null, 'never'), head('a', at(11))],
  [head(null, at(10)), head('a', 'never')],
];

const golden = {
  observedAt: OBSERVED_AT,
  timeZone: process.env.TZ,
  observations,
  outOfRange,
  statuses,
  windowIds: windowIds.map((id) => ({
    id,
    isAvailability: isCodexQuotaAvailabilityWindow(id),
    model: codexQuotaWindowModel(id),
  })),
  heads: headLists.map((heads) => ({
    heads,
    kept: withoutSupersededUnscopedQuotaHeads(heads, (one) => one).map((one) => heads.indexOf(one)),
  })),
};
const lines = (value) =>
  Array.isArray(value) ? `[\n${value.map((item) => JSON.stringify(item)).join(',\n')}\n]` : JSON.stringify(value);
const members = Object.entries(golden).map(([key, value]) => `${JSON.stringify(key)}: ${lines(value)}`);
await Bun.write(path.join(import.meta.dir, 'quota.json'), `{\n${members.join(',\n')}\n}\n`);
