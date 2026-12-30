/**
 * Questions about routes, for `make-delegation-routes.js`: one of each kind that nothing is wrong with, and what is
 * changed of it so that each rule keeps the route out by itself. `../delegation_routes.rs` has the list of the rules and
 * looks for each of them.
 *
 * Synthetic data only.
 */

export const UUID = '10000000-0000-4000-8000-00000000000a';
export const OTHER_UUID = '20000000-0000-4000-8000-00000000000b';
export const MACHINE = 'machine-one';
const OTHER_MACHINE = 'machine-two';
const NOW = Date.parse('2026-10-21T12:00:00.000Z');
export const at = (minutes) => new Date(NOW + minutes * 60_000).toISOString();
export const FINGERPRINTS = ['0123456789abcdef', 'fedcba9876543210'];
export const long = (units) => 'é'.repeat(units);

/** What a program leaves of a character that it cuts, and what others put there. Each with each. */
const HALVES = ['\ud800', '\udbff', '\udc00', '\udfff', '\ufffd'];
export const halves = HALVES.flatMap((one) => HALVES.map((other) => [one, other]));

/** What stands in the place of a member, whatever it is. `undefined` leaves it out. */
const ODD = [undefined, null, 'a\u0007b', 2.5, 0, true, [], {}, '', ' \ufeff', ['one', 1]];
/** The document with one member at a time replaced. A place is its path with points. */
export const eachAltered = (document, values, odd = ODD) => {
  const altered = [document];
  const replace = (value, [first, ...rest], other) => {
    const copy = structuredClone(value);
    if (rest.length > 0) {
      copy[first] = replace(copy[first], rest, other);
    } else if (other === undefined) {
      delete copy[first];
    } else {
      copy[first] = other;
    }
    return copy;
  };
  for (const [place, others] of Object.entries(values)) {
    altered.push(...[...odd, ...others].map((other) => replace(document, place.split('.'), other)));
  }
  return altered;
};

const DECLARED = {
  accountFingerprint: FINGERPRINTS[0],
  accountScope: 'work',
  authorization: 'allowed',
  capabilities: ['read-only-review'],
  declaredAt: at(-60),
  effort: 'high',
  harness: 'claude-code',
  machineId: MACHINE,
  model: 'Middle',
  quality: 'review-capable',
  subscription: 'verified',
  targets: [{ kind: 'any-local-session' }],
};
const SEEN = {
  accountFingerprint: FINGERPRINTS[0],
  authEvidence: 'status',
  authMethod: 'claude.ai',
  authState: 'logged-in',
  binaryPath: '/bin/client',
  harness: 'claude-code',
  machineId: MACHINE,
  observedAt: at(-1),
  outcome: 'observed',
  version: '1.0.0',
};
const WINDOW = {
  blocked: false,
  group: '5h',
  id: 'window-0',
  label: '5 hours',
  limitSeconds: 18_000,
  remainingPercent: 90,
  resetsAt: at(119),
  scope: 'global',
  usedPercent: 10,
};
export const STATUS = {
  generatedAt: at(-1),
  key: 'claude:work',
  label: 'Limits',
  machineId: MACHINE,
  machineLabel: 'One',
  plan: 'max',
  resetCredits: [
    { daysLeft: null, expiresAt: at(3000), grantedAt: at(-3000), status: 'available', title: 'Saved reset' },
  ],
  resetCreditsAvailable: 1,
  source: 'live-api',
  state: 'ok',
  windows: [WINDOW],
};
const windowsOf = (...changes) => changes.map((change, index) => ({ ...WINDOW, id: `window-${index}`, ...change }));

/** A moment as sources write it, and texts that are none for one of the readers. */
const MOMENTS = [
  '',
  'soon',
  '2026-10-21',
  '2026-10-21T11:59Z',
  '2026-10-21T11:59:00Z',
  '2026-10-21T11:59:00.5Z',
  '2026-10-21T11:59:00.000000001Z',
  '2026-10-21T13:59:00.000+02:00',
  '2026-10-21T11:59:00.000-00:00',
  '2026-10-21T11:59:00.000+24:00',
  '2026-10-21T11:59:00.000+0000',
  '2026-10-21T11:59:00.000',
  '2026-10-21t11:59:00.000z',
  '2026-10-21 11:59:00.000Z',
  '2026-10-21T11:59:00.Z',
  '2026-10-21T11:59:00,000Z',
  '2026-10-21T11:59:00.000Z\n',
  ' 2026-10-21T11:59:00.000Z',
  '2026-10-21T24:00:00.000Z',
  '2026-10-21T11:59:60.000Z',
  '2026-02-29T11:59:00.000Z',
  '2024-02-29T11:59:00.000Z',
  '2026-13-21T11:59:00.000Z',
  '0000-01-01T00:00:00.000Z',
  '9999-12-31T23:59:59.999Z',
  '+010000-01-01T00:00:00.000Z',
];
/** The last one is a character that only looks like a blank. */
const BLANKS = ['', ' \ufeff', '\u0085'];
const PERCENTAGES = [null, 0, 1e-7, 40.5, 99.9999, 100, -1, -1e-7, 100.0001, 1e300];
/** Of a reading of the limits. Its types are the same in both applications, so nothing else can stand there. */
export const STATUS_VALUES = {
  generatedAt: [...MOMENTS, at(0), at(5), at(-15), '2026-10-21T11:44:59.9999Z', '2026-10-21T11:45:00.0009Z'],
  key: [...BLANKS, 'claude', 'claude:', 'claude:home', 'claude:work:more', 'codex:work', 'cursor:work'],
  label: BLANKS,
  machineId: [...BLANKS, OTHER_MACHINE],
  machineLabel: [undefined, ...BLANKS],
  plan: [undefined, null, ''],
  resetCredits: [undefined, []],
  'resetCredits.0.expiresAt': [null, ...MOMENTS],
  'resetCredits.0.grantedAt': [null, 'soon'],
  resetCreditsAvailable: [undefined, 0],
  source: ['local-history', 'manual', 'unsupported'],
  state: ['partial', 'auth-required', 'unsupported', 'stale', 'error'],
  windows: [[]],
  'windows.0.blocked': [true],
  'windows.0.group': [null, ...BLANKS],
  'windows.0.id': BLANKS,
  'windows.0.label': BLANKS,
  'windows.0.limitSeconds': [null, 0, -1, 5e-324, 1e300],
  'windows.0.remainingPercent': PERCENTAGES,
  'windows.0.resetsAt': [null, ...MOMENTS],
  'windows.0.scope': ['model', 'provider', 'unknown'],
  'windows.0.usedPercent': PERCENTAGES,
};

const TARGET = { checkoutPath: '/work/checkout', kind: 'checkout', machineId: MACHINE, projectLabel: 'checkout' };
const SESSION = {
  harness: 'codex',
  kind: 'session',
  machineId: MACHINE,
  projectLabel: 'checkout',
  sourceSessionId: 'one',
};
/** Only the last three name one place in one way. */
export const PATHS = [
  '',
  'relative/path',
  '/trailing/',
  '/double//slash',
  '/with/../parent',
  '/with/./here',
  '/a\u0007b',
  `/${long(4096)}`,
  `/${long(4095)}`,
  '/',
  '/..a',
];

/**
 * The candidates that are made for `target`, asked for `asked`. What `altered` has of the one at an index replaces what
 * it had, so that rules can be broken that no way of making candidates breaks. `besides` has more declarations, which may
 * repeat an account.
 */
const EVALUATION = {
  altered: [],
  asked: TARGET,
  besides: [],
  declarations: [DECLARED],
  executors: [SEEN],
  now: at(0),
  providers: [STATUS],
  target: TARGET,
};
/** It with members replaced, those of its declaration, of its observation and of its reading among them. */
const evaluation = ({ declaration, observation, status, ...rest }) => ({
  ...EVALUATION,
  declarations: [{ ...DECLARED, ...declaration }],
  executors: [{ ...SEEN, ...observation }],
  providers: [{ ...STATUS, ...status }],
  ...rest,
});
const altered = (...changes) =>
  evaluation({
    altered: changes.map((change, index) => ({ index, ...change })),
    declaration: { alternateModels: ['Small'] },
  });
/**
 * Windows that limit one model and are used up: all that can name the model, and what looks as if it did. Each label has
 * the place of its window, and a number names no model.
 */
const NAMING = [
  ['weekly', 'Weekly'],
  ['5h-all-daily-day-five-hour-model-models', 'Monthly scoped session, seven week'],
  ['4', '\u2460'],
  ['weekly_middle', 'Weekly'],
  ['weekly_small', 'Weekly'],
  ['weekly-5', 'Weekly \u00b7 MIDDLE'],
  ['weekly-6', 'Weekly Mid\u200ddle'],
  ['weekly-7', 'Weekly Middle', 'Middle'],
  ['weekly-8', '\u00c9T\u00c9'],
  ['weekly-9', '\u03a3\u0391\u03a3 v4'],
  ['model:Middle', 'Weekly Small'],
  ['model:Small', 'Weekly Middle'],
  ['model:', 'Weekly Middle'],
  ['model:codex:Middle:primary', 'Weekly Small'],
  ['model:codex:middle:primary', 'Weekly Middle'],
  ['model:codex:Mid%64le:primary', 'Weekly Small'],
  ['model:codex:Mid%zzle:primary', 'Weekly Middle'],
  ['model:codex:Middle', 'Weekly Small'],
  ['model:codex::primary', 'Weekly Middle'],
].map(([id, label, group = null], index) => ({
  ...WINDOW,
  group,
  id,
  label: `${label} ${index}`,
  remainingPercent: 0,
  scope: 'model',
  usedPercent: 100,
}));
/** Its limits are given to it, whatever they are. */
const limited = (quota) => evaluation({ altered: [{ index: 0, quota }], providers: [] });
const windowed = (...changes) => evaluation({ status: { windows: windowsOf(...changes) } });
/** Neither the declaration nor the client names an account. */
const nameless = (observation) =>
  evaluation({
    declaration: { accountFingerprint: undefined },
    observation: { accountFingerprint: null, ...observation },
  });

export const evaluations = [
  EVALUATION,

  // The route.
  evaluation({ besides: [DECLARED] }),
  ...['', ' \ufeff', long(512), long(513), '\u0085'].map((id) => altered({ id })),
  evaluation({
    declaration: { machineId: OTHER_MACHINE },
    observation: { machineId: OTHER_MACHINE },
    status: { machineId: OTHER_MACHINE },
  }),
  altered({ machineId: '' }),
  altered({ machineId: long(513) }),
  evaluation({ declarations: [] }),
  // There is no date of what nobody declared when its limits have none, or contradict each other.
  evaluation({ declarations: [], status: { generatedAt: '2026-10-21T11:59:00Z' } }),
  evaluation({ declarations: [], providers: [STATUS, STATUS] }),
  evaluation({ declaration: { authorization: 'forbidden' } }),
  ...['Elsewhere', 'Checkout', 'checkout'].map((projectLabel) =>
    evaluation({ declaration: { targets: [{ kind: 'project', projectLabel }] } }),
  ),
  evaluation({ declaration: { subscription: 'api' } }),
  evaluation({ declaration: { capabilities: [] } }),
  evaluation({ declaration: { declaredAt: at(0) } }),
  evaluation({ declaration: { declaredAt: at(1) } }),
  // A date with so many digits makes the words about where all this comes from too long.
  evaluation({ status: { generatedAt: `2026-10-21T11:59:00.${'0'.repeat(500)}Z` } }),

  // What it was made for, and what it is asked for.
  ...[
    { ...TARGET, checkoutPath: '/work/other' },
    { ...TARGET, projectLabel: 'Elsewhere' },
    { ...TARGET, machineId: OTHER_MACHINE },
    { ...TARGET, machineId: ' ' },
    SESSION,
    ...PATHS.map((checkoutPath) => ({ ...TARGET, checkoutPath })),
  ].map((asked) => evaluation({ asked })),
  ...[
    SESSION,
    { ...SESSION, harness: 'claude-code' },
    { ...SESSION, sourceSessionId: 'two' },
    { ...SESSION, harness: '' },
    { ...SESSION, sourceSessionId: long(513) },
    TARGET,
  ].map((asked) => evaluation({ asked, target: SESSION })),

  // The client, and the account that it is signed in to.
  ...['api-key', 'APIKey', ' Console ', 'console login', 'by api', null].map((authMethod) =>
    evaluation({ observation: { authMethod } }),
  ),
  evaluation({ declaration: { subscription: 'api' }, observation: { authMethod: 'api-key' } }),
  // What a client said too long ago of how it is paid counts no more.
  evaluation({ observation: { authMethod: 'api-key', observedAt: at(-31) } }),
  ...[
    {},
    { authState: 'logged-out' },
    { binaryPath: null },
    { outcome: 'unavailable' },
    { authState: 'unknown' },
    { observedAt: at(-30) },
    { observedAt: at(-31) },
  ].map(nameless),
  evaluation({ observation: { accountFingerprint: FINGERPRINTS[1] } }),
  evaluation({ observation: { accountFingerprint: null } }),
  evaluation({ observation: { observedAt: at(-31) } }),
  evaluation({ declaration: { accountFingerprint: undefined } }),

  // Its limits.
  ...eachAltered(STATUS, STATUS_VALUES, []).map(limited),
  evaluation({ providers: [] }),
  evaluation({ providers: [STATUS, STATUS] }),
  altered({}, { resourceId: 'another' }),
  altered({ accountScope: 'home' }, {}),
  ...[null, '', 'home'].flatMap((accountScope) =>
    ['claude', 'claude:work'].map((key) => evaluation({ altered: [{ accountScope, index: 0 }], status: { key } })),
  ),
  // Nobody declared the account that it would be of.
  evaluation({ altered: [{ accountScope: 'work', index: 0 }], declarations: [], status: { key: 'claude' } }),
  evaluation({ status: { generatedAt: '2026-10-21T11:59:00Z' } }),
  windowed({}, { id: 'window-0' }),
  windowed({ remainingPercent: null, usedPercent: null }),
  windowed({ remainingPercent: 0, usedPercent: 100 }),
  windowed({ remainingPercent: 0, usedPercent: null }),
  windowed({ remainingPercent: null, usedPercent: 100 }),
  windowed({ remainingPercent: 89.998 }),
  windowed({ remainingPercent: 89.999 }),
  windowed({ resetsAt: at(0) }),
  windowed({ resetsAt: at(1) }),
  windowed({}, { label: 'Weekly Small', remainingPercent: 0, scope: 'model', usedPercent: 100 }),
  ...[undefined, 'Middle', 'dle 4', '\u00e9t\u00e9', '\u03c3\u03b1\u03c2', 'V4', 'codex'].map((model) =>
    evaluation({ declaration: { model }, status: { windows: NAMING } }),
  ),
  windowed(...Array.from({ length: 64 }, () => ({}))),
  windowed(...Array.from({ length: 65 }, () => ({}))),
  // A provider that is partly known is judged by its windows. Only one of Codex says that a model cannot be judged.
  ...['claude:work', 'codex:work'].flatMap((key) =>
    ['availability:codex:one', 'model:codex:Middle:one:availability', 'window-0'].map((id) =>
      limited({ ...STATUS, key, state: 'partial', windows: [{ ...WINDOW, id }] }),
    ),
  ),
  evaluation({
    status: {
      state: 'partial',
      windows: windowsOf({}, { blocked: true, label: 'Weekly Small', scope: 'model' }),
    },
  }),
  // The years of the answer are the ones that a reading can have.
  evaluation({
    declaration: { accountFingerprint: undefined },
    now: '+010000-01-01T00:00:00.000Z',
    observation: { accountFingerprint: null, observedAt: '9999-12-31T23:59:00.000Z' },
    status: { generatedAt: '9999-12-31T23:59:00.000Z', windows: [] },
  }),

  // As much as can be wrong at once, in the order in which it is told.
  evaluation({
    altered: [
      { accountScope: 'home', id: 'one', index: 0, machineId: OTHER_MACHINE },
      { accountScope: null, id: 'one', index: 1, resourceId: 'another' },
    ],
    asked: SESSION,
    declaration: {
      alternateModels: ['Small'],
      authorization: 'forbidden',
      capabilities: [],
      declaredAt: at(1),
      subscription: 'api',
    },
    observation: { accountFingerprint: FINGERPRINTS[1], authState: 'logged-out' },
    status: {
      generatedAt: at(5),
      source: 'manual',
      state: 'error',
      windows: windowsOf(
        { remainingPercent: 80, resetsAt: at(-1) },
        { blocked: true, id: 'window-0', resetsAt: null, scope: 'unknown' },
        { remainingPercent: null, scope: 'model', usedPercent: null },
        { label: 'Large', scope: 'model' },
      ),
    },
  }),
  evaluation({
    altered: [
      {
        accountScope: null,
        id: '',
        index: 0,
        machineId: '',
        quota: {
          ...STATUS,
          generatedAt: at(5),
          key: 'codex',
          machineId: OTHER_MACHINE,
          source: 'manual',
          state: 'partial',
          windows: [],
        },
      },
    ],
    declaration: {
      accountFingerprint: undefined,
      authorization: 'forbidden',
      capabilities: [],
      declaredAt: at(1),
      targets: [{ kind: 'project', projectLabel: 'Elsewhere' }],
    },
    observation: { authMethod: 'api-key', authState: 'logged-out' },
  }),
  evaluation({
    altered: [
      {
        id: '',
        index: 0,
        machineId: OTHER_MACHINE,
        quota: {
          ...STATUS,
          generatedAt: '2026-10-21T12:05:00Z',
          key: 'codex:home',
          source: 'unsupported',
          state: 'unsupported',
          windows: windowsOf(
            { blocked: true, remainingPercent: null, resetsAt: null, usedPercent: null },
            { id: 'window-0', remainingPercent: 80, resetsAt: at(-1) },
          ),
        },
      },
    ],
    asked: SESSION,
    declaration: { authorization: 'forbidden', capabilities: [], declaredAt: at(1) },
    observation: { accountFingerprint: null, authMethod: 'api-key', authState: 'logged-out' },
  }),
];

/** The declarations of so many routes, nine for an account at most. */
const declarationsOf = (routes) =>
  Array.from({ length: Math.ceil(routes / 9) }, (_, index) => ({
    ...DECLARED,
    accountScope: `work-${index}`,
    alternateModels: [...'abcdefgh'].slice(0, routes - 9 * index - 1),
  }));
/** `work` and `home`, two accounts of one client, with something of each replaced. */
const accounts = (...changes) =>
  changes.map((change, index) => ({ ...DECLARED, accountScope: ['work', 'home'][index], ...change }));
const limitsOf = (...keys) => keys.map((key) => ({ ...STATUS, key }));
export const routings = [
  // Two of one account, of which the settings would leave out the second one.
  { besides: [{ ...DECLARED, authorization: 'forbidden' }], declarations: [DECLARED], providers: [STATUS] },

  // As many routes as are judged, and one more.
  { declarations: declarationsOf(128) },
  { declarations: declarationsOf(129) },
  { declarations: declarationsOf(129), target: { ...TARGET, checkoutPath: 'relative/path' } },

  // Limits that name no account are the ones of whoever is signed in.
  ...[
    accounts({}),
    accounts({}, {}),
    accounts({}, { accountFingerprint: FINGERPRINTS[1] }),
    accounts({}, { accountFingerprint: undefined }),
    accounts({ accountFingerprint: undefined }, { accountFingerprint: undefined }),
  ].map((declarations) => ({ declarations, providers: limitsOf('claude') })),
  ...[accounts({}), accounts({}, {})].flatMap((declarations) => [
    { declarations, providers: limitsOf('claude:home') },
    { declarations, providers: limitsOf('claude', 'claude:home') },
    { declarations, providers: limitsOf('claude:home', 'claude:third') },
  ]),
].map((change) => ({
  executors: [SEEN],
  now: at(0),
  outcome: { outcome: 'success', refreshed: true },
  providers: [],
  target: TARGET,
  ...change,
}));

export const REQUEST = {
  action: 'read-only-review',
  checkout: { path: '/work/checkout' },
  client: { name: 'A client' },
  constraints: ['Say nothing else.'],
  criteria: ['It holds.', 'It  is \u00a0 short.'],
  objective: 'Look at the change.',
  schemaVersion: 1,
  scope: { commit: 'HEAD', kind: 'commit' },
  taskCategory: 'security',
};
export const SCOPE = {
  base: 'first-parent',
  baseRef: null,
  baseSha: 'b'.repeat(40),
  commitCount: 1,
  headRef: 'HEAD',
  headSha: 'a'.repeat(40),
  kind: 'commit',
};
export const CHECKOUT = { admittedBy: '/work', path: '/work/checkout', projectLabel: 'checkout' };
export const FACTS = {
  gitAuthorEmail: { provenance: 'observed', source: 'git config user.email', value: 'one@example.test' },
  githubAccount: { provenance: 'unknown', source: 'gh auth status', value: null },
  githubOwners: { provenance: 'observed', source: 'git remotes', value: ['acme'] },
  repositories: { provenance: 'observed', source: 'git remotes', value: ['acme/one'] },
};
const SETTINGS = {
  defaults: {
    identityEvidence: 'declared',
    maxAttempts: 2,
    maxConcurrentPerPool: 1,
    qualificationTtlSeconds: 600,
    reservePercent: 12.5,
  },
  models: [],
  preferences: { harnesses: [], models: [], nearResetMinutes: null },
  routes: [{ accountScope: 'work', context: 'professional', harness: 'claude-code' }],
  rules: [],
};
const QUESTION = {
  accountChanges: [],
  catalogRevision: 'c'.repeat(16),
  checkout: CHECKOUT,
  declarations: [DECLARED],
  executors: [SEEN],
  facts: FACTS,
  now: at(0),
  policyRevision: 'a'.repeat(16),
  providers: [STATUS],
  purpose: 'delegation',
  qualificationId: UUID,
  request: REQUEST,
  reservations: { attemptsInChain: 0, liveJobsByPool: {}, target: null },
  scope: SCOPE,
  settings: SETTINGS,
};
const RETRY = { ...REQUEST, retryOf: UUID };
const POOL = `declared:${JSON.stringify([MACHINE, 'claude-code', 'work'])}`;
/** What others do already. */
const TARGET_TAKEN = ['delegation', 'review-attempt'].map((family) => ({
  ...QUESTION.reservations,
  target: { family, message: 'Job one is at it' },
}));
const POOL_TAKEN = { ...QUESTION.reservations, liveJobsByPool: { [POOL]: 1 } };
const TRIED = { ...QUESTION.reservations, attemptsInChain: 2 };
const GONE = { failure: 'scope-unavailable', message: 'No such commit.' };
const SIGNED_IN_ELSEWHERE = [{ ...SEEN, accountFingerprint: FINGERPRINTS[1] }];

/** Each change with all that come after it. Only the first one of them is told, and it wins where two say something. */
const withLaterOnes = (changes) =>
  changes.map((_, first) => {
    const all = changes.slice(first).toReversed();
    const fresh = all.flatMap((change) => change.fresh ?? []);
    return Object.assign({}, ...all, fresh.length > 0 && { fresh: Object.assign({}, ...fresh) });
  });
const question = (change) => ({ ...QUESTION, ...change });
const ruled = (...rules) =>
  question({ settings: { ...SETTINGS, rules: rules.map((rule, index) => ({ id: `rule-${index}`, ...rule })) } });
const left = (remainingPercent, reservePercent) =>
  question({
    providers: [
      {
        ...STATUS,
        windows: windowsOf(
          { remainingPercent, usedPercent: null },
          { usedPercent: 100 - remainingPercent, remainingPercent: null },
        ),
      },
    ],
    settings: { ...SETTINGS, defaults: { ...SETTINGS.defaults, reservePercent } },
  });
const preferring = (nearResetMinutes) =>
  question({ settings: { ...SETTINGS, preferences: { ...SETTINGS.preferences, nearResetMinutes } } });
const FAR = '+010000-01-01T00:00:00.000Z';
const changedAt = (...moments) =>
  question({
    accountChanges: moments.map((moment) => ({ changedAt: moment, harness: 'claude-code', machineId: MACHINE })),
  });

export const questions = [
  QUESTION,

  // No route at all.
  question({ checkout: { ...CHECKOUT, admittedBy: null } }),
  question({ checkout: { ...CHECKOUT, path: '/work//checkout' } }),
  question({ scope: { failure: 'scope-unsupported', message: 'Not this.' } }),
  ...TARGET_TAKEN.map((reservations) => question({ reservations })),
  ...withLaterOnes([
    { checkout: { failure: 'checkout-unavailable', message: 'Nothing is there.' } },
    { checkout: { ...CHECKOUT, admittedBy: null, path: '/work//checkout' } },
    { checkout: { ...CHECKOUT, path: '/work//checkout' } },
    { scope: GONE },
    { reservations: TARGET_TAKEN[0] },
  ]).map(question),

  // The route, and what the settings say of it.
  question({ declarations: declarationsOf(129) }),
  question({ declarations: [DECLARED, { ...DECLARED, machineId: OTHER_MACHINE }] }),
  question({ besides: [{ ...DECLARED, authorization: 'forbidden' }] }),
  question({ declarations: [] }),
  question({ settings: { ...SETTINGS, routes: [] } }),
  ruled({ effect: 'forbid', routes: { harnesses: ['claude-code'] } }),
  ruled({ effect: 'restrict', routes: { harnesses: ['codex'] } }),
  // Two restrictions that no route satisfies, and two that another one does.
  ...[
    [{ accountScopes: ['work'] }, { accountScopes: ['home'] }],
    [{ contexts: ['professional'] }, { contexts: ['personal'] }],
    [{ harnesses: ['claude-code'] }, { harnesses: ['codex'] }],
    [{ providers: ['anthropic'] }, { providers: ['openai'] }],
    [{ harnesses: ['claude-code', 'codex'] }, { harnesses: ['codex'] }],
  ].map((pair) => ruled(...pair.map((routes) => ({ effect: 'restrict', routes })))),
  question({
    declarations: [{ ...DECLARED, accountFingerprint: undefined }],
    executors: [{ ...SEEN, accountFingerprint: null }],
    settings: { ...SETTINGS, defaults: { ...SETTINGS.defaults, identityEvidence: 'observed' } },
  }),
  // A reason against a review for each word that says of what kind it is.
  question({ declarations: [{ ...DECLARED, authorization: 'forbidden' }] }),
  question({ declarations: [{ ...DECLARED, subscription: 'api' }] }),
  question({ declarations: [{ ...DECLARED, capabilities: [] }] }),
  question({ declarations: [{ ...DECLARED, declaredAt: at(1) }] }),
  question({ declarations: [{ ...DECLARED, accountFingerprint: undefined }] }),
  question({ executors: SIGNED_IN_ELSEWHERE }),
  question({ executors: [{ ...SEEN, authState: 'logged-out' }] }),
  question({ executors: [] }),
  question({ providers: [] }),
  question({ providers: [{ ...STATUS, windows: windowsOf({ usedPercent: -1 }) }] }),

  // What is left, in numbers that are written with an exponent, and how soon there is more.
  left(12, 12.5),
  left(12.5, 12.5),
  left(1e-8, 1e-7),
  ...[null, 118, 119, 118.999_999_999_999_99, 118.999_999, 60 * 24].map(preferring),

  // The account changed after the limits were read. Of several moments the last one is believed.
  changedAt(at(-1)),
  changedAt(at(0)),
  changedAt(at(0), at(-60)),
  changedAt(at(-60), at(0)),
  changedAt(at(0), null),
  // The clients show one too, and the later one of both counts.
  ...[
    [at(0), null],
    [at(0), at(-60)],
    [at(-3), null],
    [at(-3), at(0)],
    [at(-3), FAR],
  ].map(([observedAt, changed]) => ({
    ...changedAt(changed),
    executors: [
      { ...SEEN, accountFingerprint: FINGERPRINTS[1], observedAt: at(-5) },
      { ...SEEN, observedAt },
    ],
  })),

  // The dates are compared as they are written. One after the year 9999 comes before the others.
  question({
    executors: [
      { ...SEEN, observedAt: at(-35) },
      { ...SEEN, observedAt: FAR },
    ],
  }),
  question({
    executors: [
      { ...SEEN, observedAt: FAR },
      { ...SEEN, observedAt: at(-25) },
    ],
  }),
  question({
    executors: [
      { ...SEEN, observedAt: at(-3) },
      { ...SEEN, accountFingerprint: FINGERPRINTS[1], observedAt: FAR },
    ],
  }),

  // What it rests on is old, or begins anew, before the time that the settings give.
  question({ executors: [{ ...SEEN, observedAt: at(-25) }] }),
  question({ providers: [{ ...STATUS, generatedAt: at(-12) }] }),
  question({ providers: [{ ...STATUS, windows: windowsOf({}, { resetsAt: at(3) }) }] }),

  // Who else is at it.
  question({ reservations: POOL_TAKEN }),
  question({ request: RETRY, reservations: TRIED }),
  question({ reservations: TRIED }),
  question({ request: RETRY, reservations: { ...TRIED, attemptsInChain: 1 } }),

  // The settings may name another account than the one that is there, where only half of a character tells them apart.
  ...halves.map(([one, other]) =>
    question({
      declarations: [{ ...DECLARED, accountScope: `work${one}` }],
      providers: [{ ...STATUS, key: `claude:work${one}` }],
      settings: {
        ...SETTINGS,
        routes: [{ ...SETTINGS.routes[0], accountScope: `work${other}` }],
        rules: [{ effect: 'restrict', id: 'work', routes: { accountScopes: [`work${other}`] } }],
      },
    }),
  ),

  // As much as can be wrong at once, in the order in which it is told.
  ...[['work'], ['home', 'work']].map((accountScopes) =>
    question({
      accountChanges: [{ changedAt: at(0), harness: 'claude-code', machineId: MACHINE }],
      declarations: [{ ...DECLARED, accountFingerprint: undefined }],
      executors: [{ ...SEEN, accountFingerprint: null }],
      providers: [{ ...STATUS, windows: windowsOf({ remainingPercent: 12, usedPercent: 88 }) }],
      request: RETRY,
      reservations: { ...POOL_TAKEN, attemptsInChain: 2 },
      settings: {
        ...SETTINGS,
        defaults: { ...SETTINGS.defaults, identityEvidence: 'observed' },
        routes: [],
        rules: [
          { effect: 'forbid', id: 'none', routes: { harnesses: ['claude-code'] } },
          { effect: 'restrict', id: 'home', routes: { accountScopes: ['home'] } },
          { effect: 'restrict', id: 'some', routes: { accountScopes } },
        ],
      },
    }),
  ),
];

const CHOICE = {
  kind: 'choice',
  qualificationId: UUID,
  rationale: ['It is free.'],
  routeId: POOL,
  selectorVersion: 'by-hand/1',
};
/**
 * A choice among the routes of `cited`, for `request` at `now`. What `fresh` says of its own request and of its own time
 * counts for nothing.
 */
const DECISION = {
  cited: QUESTION,
  fresh: question({ now: at(5), qualificationId: OTHER_UUID }),
  now: at(5),
  request: REQUEST,
  selection: CHOICE,
};
const decision = ({ fresh, ...rest }) => ({ ...DECISION, fresh: { ...DECISION.fresh, ...fresh }, ...rest });
const OTHER_REQUEST = { ...REQUEST, objective: 'Something else.' };
/** The last moment at which the cited qualification holds, and the first one at which it does not. */
const LAST = at(10);
const LATE = '2026-10-21T12:10:00.001Z';

export const decisions = [
  DECISION,
  decision({
    selection: { kind: 'abstain', qualificationId: UUID, reason: 'keep-with-caller', selectorVersion: 'by-hand/1' },
  }),
  decision({ cited: null }),
  decision({ cited: question({ purpose: 'simulation' }) }),
  decision({ selection: { ...CHOICE, qualificationId: OTHER_UUID } }),

  // The request that would begin, and not the one of the fresh qualification.
  decision({ request: OTHER_REQUEST }),
  decision({ fresh: { request: OTHER_REQUEST } }),
  decision({ fresh: { request: OTHER_REQUEST }, request: OTHER_REQUEST }),

  // The time at which it would begin, and not the one of the fresh qualification.
  decision({ now: LAST }),
  decision({ now: LATE }),
  decision({ fresh: { now: LATE } }),
  decision({ fresh: { now: LATE }, now: LATE }),
  // Its end is after the year 9999, and is compared as it is written.
  decision({ cited: question({ now: '9999-12-31T23:59:00.000Z' }), now: '9999-12-31T23:59:30.000Z' }),

  // What it was, and what it is by now.
  decision({ selection: { ...CHOICE, routeId: 'none' } }),
  decision({ cited: question({ reservations: POOL_TAKEN }) }),
  decision({ fresh: { checkout: { ...CHECKOUT, admittedBy: null } } }),
  decision({ fresh: { scope: GONE } }),
  decision({ fresh: { policyRevision: 'd'.repeat(16) } }),
  decision({ fresh: { scope: { ...SCOPE, headSha: 'c'.repeat(40) } } }),
  decision({ fresh: { scope: { ...SCOPE, baseSha: 'c'.repeat(40) } } }),
  decision({ fresh: { scope: { ...SCOPE, headRef: 'main' } } }),
  decision({ fresh: { declarations: [], providers: [] } }),
  decision({
    cited: question({ request: RETRY }),
    fresh: { request: RETRY, reservations: TRIED },
    request: RETRY,
  }),
  decision({ fresh: { executors: SIGNED_IN_ELSEWHERE } }),
  decision({ fresh: { reservations: POOL_TAKEN } }),
  decision({ fresh: { executors: SIGNED_IN_ELSEWHERE, reservations: POOL_TAKEN } }),
  decision({ fresh: { providers: [] } }),
  ...withLaterOnes([
    { cited: null },
    { cited: question({ purpose: 'simulation' }) },
    { request: OTHER_REQUEST },
    { now: LATE },
    { selection: { ...CHOICE, routeId: 'none' } },
    { fresh: { scope: GONE } },
    { fresh: { policyRevision: 'd'.repeat(16) } },
    { fresh: { scope: { ...SCOPE, headSha: 'c'.repeat(40) } } },
    { fresh: { declarations: [], providers: [] } },
  ]).map(decision),
];
