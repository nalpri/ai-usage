/**
 * Which routes the TypeScript application finds for a review and for a delegation, what it decides of a choice, what it
 * tells a reviewer and what it reads of the answer, for `../delegation_routes.rs`. `docs/development.md` has the commands.
 *
 * - `bun make-delegation-routes.js` writes `delegation-routes.json`: each member of a sound document replaced by each of
 *   a list of values, then documents with random ones.
 * - `bun make-delegation-routes.js <seed> <documents>` prints random ones only.
 *
 * Synthetic data only.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';

// A moment that is written without an offset is read on the clocks of the machine.
const ZONE = 'Europe/Paris';
if (process.env.TZ !== ZONE) {
  const env = { ...process.env, TZ: ZONE };
  const stdio = ['ignore', 'inherit', 'inherit'];
  process.exit(Bun.spawnSync([process.execPath, ...process.argv.slice(1)], { env, stdio }).exitCode);
}

const source = path.resolve(import.meta.dir, '../../../../packages/report-core/src');
const load = (file) => import(path.join(source, file));
const [
  { delegationRequestDigest, parseDelegationRequest, parseDelegationSelection },
  { parseDelegationConfig },
  { decideDelegationLaunch, qualifyDelegation },
  { buildDelegationPrompt, DELEGATION_OUTPUT_JSON_SCHEMA, parseDelegationWorkerOutput },
  { parseExecutorDeclarations },
  { buildRoutingQualification, qualifyReviewRouting },
] = await Promise.all(
  [
    'delegation-request.ts',
    'delegation-policy.ts',
    'delegation-qualification.ts',
    'delegation-result.ts',
    'work-executors.ts',
    'work-routing.ts',
  ].map(load),
);

const [seed, count = '45'] = process.argv.slice(2);
let state = seed ?? '1';
const random = () => {
  state = createHash('sha256').update(state).digest('hex');
  return Number.parseInt(state.slice(0, 12), 16) / 2 ** 48;
};
const pick = (values) => values[Math.floor(random() * values.length)];
const often = (value, ...others) => (random() < 0.8 ? value : pick(others));
const some = (values) => values.filter(() => random() < 0.5);
const times = (most, make) => Array.from({ length: Math.floor(random() * (most + 1)) }, (_, index) => make(index));

const UUID = '10000000-0000-4000-8000-00000000000a';
const OTHER_UUID = '20000000-0000-4000-8000-00000000000b';
const MACHINE = 'machine-one';
const NOW = Date.parse('2026-10-21T12:00:00.000Z');
const at = (minutes) => new Date(NOW + minutes * 60_000).toISOString();
const FINGERPRINTS = ['0123456789abcdef', 'fedcba9876543210'];
const long = (units) => 'é'.repeat(units);

/** What stands in the place of a member, whatever it is. `undefined` leaves it out. */
const ODD = [undefined, null, 'a\u0007b', 2.5, 0, true, [], {}, '', ' \ufeff', ['one', 1]];
/** The document with one member at a time replaced. A place is its path with points. */
const eachAltered = (document, values) => {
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
    altered.push(...[...ODD, ...others].map((other) => replace(document, place.split('.'), other)));
  }
  return altered;
};

const DECLARATION = {
  accountFingerprint: FINGERPRINTS[0],
  accountScope: 'work',
  alternateModels: ['Small', 'Large'],
  authorization: 'allowed',
  capabilities: ['read-only-review'],
  declaredAt: '2026-10-01T00:00:00Z',
  effort: 'high',
  harness: 'claude-code',
  machineId: MACHINE,
  model: 'Middle',
  quality: 'review-capable',
  subscription: 'verified',
  targets: [{ kind: 'any-local-session' }, { kind: 'project', projectLabel: 'checkout' }],
};
const DECLARATION_VALUES = {
  accountFingerprint: ['0123', FINGERPRINTS[0].toUpperCase()],
  accountScope: [long(256), long(257), 'a\nb'],
  alternateModels: [
    ['Middle'],
    [' middle '],
    ['Small', 'SMALL'],
    Array.from({ length: 8 }, (_, index) => `${index}`),
    Array.from({ length: 9 }, (_, index) => `${index}`),
    [long(257)],
  ],
  authorization: ['forbidden', 'Allowed'],
  capabilities: [['write'], ['read-only-review', 'write'], ['read-only-review', 'read-only-review']],
  declaredAt: ['2026-10-01', '2026-10-01T00:00', '2026-10-01T00:00:00+02:00', '2026-02-30T00:00:00Z', 'yesterday'],
  effort: [long(257)],
  harness: ['codex', 'opencode'],
  machineId: ['machine-two', long(257)],
  model: [long(257)],
  more: [1],
  quality: ['good'],
  subscription: ['api', 'monthly'],
  targets: [
    [{ kind: 'project' }],
    [{ kind: 'project', more: 1, projectLabel: 'one' }],
    [{ kind: 'project', projectLabel: long(257) }],
    [{ kind: 'any-local-session', projectLabel: 'one' }],
    [{ kind: 'branch' }],
    ['one', { kind: 'one' }],
    Array.from({ length: 33 }, () => ({ kind: 'any-local-session' })),
  ],
};

const SCOPES = ['work', 'home'];
const HARNESSES = ['claude-code', 'codex'];
const QUOTA_KEYS = { 'claude-code': 'claude', codex: 'codex' };
const MODELS = ['Middle', 'Small', 'claude-large', null];

const randomDeclaration = () => {
  const model = pick(MODELS);
  return {
    ...(random() < 0.6 ? { accountFingerprint: often(...FINGERPRINTS) } : {}),
    accountScope: pick(SCOPES),
    ...(model !== null && random() < 0.4 ? { alternateModels: some(['Large', 'gpt-fast', 'Tiny']) } : {}),
    authorization: often('allowed', 'forbidden'),
    capabilities: often(['read-only-review'], []),
    declaredAt: pick([at(-60), at(-60 * 24 * 40), '2026-10-01T00:00:00', at(60)]),
    effort: pick([null, 'high']),
    harness: pick(HARNESSES),
    ...(random() < 0.3 ? { machineId: often(MACHINE, 'machine-two') } : {}),
    model,
    quality: 'review-capable',
    subscription: often('verified', 'api'),
    targets: often(
      [{ kind: 'any-local-session' }],
      [{ kind: 'project', projectLabel: 'checkout' }],
      [{ kind: 'project', projectLabel: 'Elsewhere' }],
    ),
  };
};
const randomObservation = () => ({
  accountFingerprint: pick([FINGERPRINTS[0], FINGERPRINTS[0], FINGERPRINTS[1], null]),
  authEvidence: 'status',
  authMethod: 'subscription',
  authState: often('logged-in', 'logged-out', 'unknown'),
  binaryPath: '/bin/client',
  harness: pick(HARNESSES),
  machineId: often(MACHINE, 'machine-two'),
  observedAt: at(-pick([0, 1, 5, 12, 29, 30, 31, 90])),
  outcome: often('observed', 'unavailable', 'timeout', 'invalid'),
  version: '1.0.0',
});
const randomWindow = (index) => {
  const [used, remaining] = pick([
    [10, 90],
    [81, 19],
    [100, 0],
    [40.5, 59.5],
    [null, null],
    [null, 35],
    [62, null],
    [99.99, 0.01],
  ]);
  return {
    blocked: random() < 0.05,
    group: pick(['5h', 'weekly', null]),
    id: `window-${index}`,
    label: pick(['5 hours', 'Weekly', 'Weekly Small', 'Large', 'Weekly Middle']),
    limitSeconds: pick([18_000, 604_800, null]),
    remainingPercent: remaining,
    resetsAt: pick([null, at(-10), at(0), at(20), at(119), at(121), at(3000)]),
    scope: often('global', 'model', 'provider', 'unknown'),
    usedPercent: used,
  };
};
const randomStatus = () => {
  const key = QUOTA_KEYS[pick(HARNESSES)];
  return {
    generatedAt: at(-pick([0, 1, 4, 9, 14, 15, 16, 200])),
    key: often(`${key}:${pick(SCOPES)}`, key, `${key}:`, `${key}:third`, 'cursor:work'),
    label: 'Limits',
    machineId: often(MACHINE, 'machine-two'),
    plan: null,
    source: often('live-api', 'local-history', 'manual', 'unsupported'),
    state: often('ok', 'stale', 'partial', 'auth-required', 'error', 'unsupported'),
    windows: times(3, randomWindow),
  };
};
const randomKnown = () => ({
  declarations: times(5, randomDeclaration),
  executors: times(12, randomObservation),
  providers: times(6, randomStatus),
});

const randomTarget = () => {
  const project = pick(['checkout', 'Checkout', null, undefined]);
  const machineId = often(MACHINE, 'machine-two', '', ' ');
  return random() < 0.5
    ? { checkoutPath: '/work/checkout', kind: 'checkout', machineId, projectLabel: project }
    : {
        harness: often('codex', '', long(513)),
        kind: 'session',
        machineId,
        projectLabel: project,
        sourceSessionId: often('one', ''),
      };
};
const randomRouting = () => ({
  ...randomKnown(),
  outcome: { outcome: pick(['success', 'failed', 'not-run']), refreshed: random() < 0.5 },
  target: randomTarget(),
});
/** So many routes, with so much to say of each, that some are left out. */
const manyRoutes = (entries, units) => ({
  declarations: Array.from({ length: entries }, (_, index) => ({
    ...DECLARATION,
    accountScope: `${long(units)}${index}`,
    alternateModels: Array.from({ length: 2 }, (__, model) => `${long(units)}${model}`),
  })),
  executors: [randomObservation()],
  outcome: { outcome: 'success', refreshed: true },
  providers: [],
  target: { checkoutPath: '/work/checkout', kind: 'checkout', machineId: MACHINE, projectLabel: 'checkout' },
});

const REQUEST = {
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
const SCOPE = {
  base: 'first-parent',
  baseRef: null,
  baseSha: 'b'.repeat(40),
  commitCount: 1,
  headRef: 'HEAD',
  headSha: 'a'.repeat(40),
  kind: 'commit',
};
const RANGE = { ...SCOPE, base: 'range-base', baseRef: 'main', commitCount: 3, kind: 'range' };
const CHECKOUT = { admittedBy: '/work', path: '/work/checkout', projectLabel: 'checkout' };
const CONTROLS = {
  'claude-code': { controls: ['tools Read Grep Glob', 'no settings'], limits: ['Files outside can be read'] },
  codex: { controls: ['sandbox read-only'], limits: [] },
};
const FACTS = {
  gitAuthorEmail: { provenance: 'observed', source: 'git config user.email', value: 'one@example.test' },
  githubAccount: { provenance: 'unknown', source: 'gh auth status', value: null },
  githubOwners: { provenance: 'observed', source: 'git remotes', value: ['acme'] },
  repositories: { provenance: 'observed', source: 'git remotes', value: ['acme/one'] },
};
const MODEL = {
  declaredAt: '2026-10-01T00:00:00Z',
  discouragedFor: ['tests'],
  id: 'middle',
  nativeId: 'claude-middle',
  provider: 'anthropic',
  recommendedFor: ['security'],
};
const RULES = [
  { effect: 'forbid', routes: { harnesses: ['codex'] } },
  { effect: 'forbid', match: { githubOwner: 'other' } },
  { effect: 'restrict', routes: { accountScopes: ['work'] } },
  { effect: 'restrict', match: { githubOwner: 'acme' }, routes: { contexts: ['personal'] } },
  { effect: 'require', match: { githubAccount: 'one' }, require: { reservePercent: 60 } },
  { effect: 'require', require: { identityEvidence: 'observed', maxAttempts: 1, maxConcurrent: 1 } },
];
const randomRule = (index) => ({ id: `rule-${index}`, ...pick(RULES) });
const randomSettings = () => ({
  defaults: {
    identityEvidence: often('declared', 'observed'),
    maxAttempts: pick([1, 2, 5]),
    maxConcurrentPerPool: pick([1, 2, 8]),
    qualificationTtlSeconds: pick([60, 600, 3600]),
    reservePercent: pick([0, 12.5, 20]),
  },
  models: some([
    MODEL,
    { ...MODEL, alias: 'SMALL', id: 'small', nativeId: 'claude-small', resolvedVersion: '4.1' },
    {
      ...MODEL,
      discouragedFor: ['security'],
      id: 'fast',
      nativeId: 'GPT-FAST',
      provider: 'openai',
      recommendedFor: [],
    },
  ]),
  preferences: {
    harnesses: pick([[], ['codex'], ['codex', 'claude-code']]),
    models: pick([[], ['small', 'MIDDLE'], ['gpt-fast']]),
    nearResetMinutes: pick([null, 20, 120, 60 * 24 * 7]),
  },
  routes: some(SCOPES).flatMap((accountScope) =>
    some(HARNESSES).map((harness) => ({
      accountScope,
      context: pick(['professional', 'personal']),
      harness,
      ...(random() < 0.3 ? { machineId: pick([MACHINE, 'machine-two']) } : {}),
      ...(random() < 0.3 ? { maxConcurrent: pick([1, 2]) } : {}),
    })),
  ),
  rules: random() < 0.6 ? [] : times(3, randomRule),
});
/** By what the reviews of an account are counted. */
const POOLS = HARNESSES.flatMap((harness) =>
  SCOPES.map((scope) => `declared:${JSON.stringify([MACHINE, harness, scope])}`),
);
const randomQuestion = () => ({
  ...randomKnown(),
  // The store keeps one for each client of a machine.
  accountChanges: some(HARNESSES).map((harness) => ({
    changedAt: pick([null, at(-3), at(-20), at(-300)]),
    harness,
    machineId: often(MACHINE, 'machine-two'),
  })),
  catalogRevision: 'c'.repeat(16),
  checkout: often(
    CHECKOUT,
    { ...CHECKOUT, admittedBy: null },
    { ...CHECKOUT, path: '/work//checkout' },
    {
      failure: 'checkout-unavailable',
      message: 'Nothing is there.',
    },
  ),
  facts: FACTS,
  policyRevision: often('a'.repeat(16), 'b'.repeat(16)),
  purpose: often('delegation', 'simulation'),
  qualificationId: often(UUID, OTHER_UUID),
  request: { ...REQUEST, ...(random() < 0.4 ? { retryOf: UUID } : {}), taskCategory: often('security', 'tests') },
  reservations: {
    attemptsInChain: pick([0, 1, 2, 5]),
    liveJobsByPool: Object.fromEntries(some(POOLS).map((pool) => [pool, pick([0, 1, 1, 3])])),
    target: often(
      null,
      { family: 'delegation', message: 'Job one is at it' },
      { family: 'review-attempt', message: 'One' },
    ),
  },
  scope: often(
    SCOPE,
    RANGE,
    { failure: 'scope-unavailable', message: 'No such commit.' },
    { failure: 'scope-unsupported', message: 'Not this.' },
  ),
  settings: randomSettings(),
});
/** Some of what keeps every route from being taken is left out, so that some are taken. */
const promising = {
  declarations: () => [
    { ...DECLARATION, declaredAt: at(-60) },
    {
      ...DECLARATION,
      accountFingerprint: undefined,
      accountScope: 'home',
      alternateModels: undefined,
      harness: 'codex',
      model: pick(['gpt-fast', null]),
    },
  ],
  executors: () =>
    HARNESSES.map((harness, index) => ({
      ...randomObservation(),
      accountFingerprint: index === 0 ? FINGERPRINTS[0] : null,
      authState: 'logged-in',
      harness,
      machineId: MACHINE,
      observedAt: at(-pick([1, 5, 12])),
      outcome: 'observed',
    })),
  providers: () =>
    ['claude:work', 'codex:home'].map((key) => {
      const window = { ...randomWindow(0), blocked: false, scope: 'global' };
      const reading = { ...randomStatus(), key, machineId: MACHINE, source: 'live-api', state: 'ok' };
      const resetsAt = () => pick([at(20), at(119), at(121), at(3000)]);
      return {
        ...reading,
        generatedAt: at(-pick([0, 1, 4])),
        windows: [
          { ...window, label: '5 hours', remainingPercent: 90, resetsAt: resetsAt(), usedPercent: 10 },
          {
            ...window,
            id: 'window-1',
            label: 'Weekly',
            remainingPercent: 59.5,
            resetsAt: resetsAt(),
            usedPercent: 40.5,
          },
          ...some([
            { ...window, id: 'window-2', label: 'Large', remainingPercent: 15, scope: 'model', usedPercent: 85 },
          ]),
        ].map((made) => ({ ...made, resetsAt: made.resetsAt ?? resetsAt() })),
      };
    }),
};
const soundlyKnown = () => Object.fromEntries(Object.entries(promising).map(([name, make]) => [name, make()]));
const randomDelegation = () => {
  const question = randomQuestion();
  if (random() < 0.3) {
    return question;
  }
  const routes = HARNESSES.flatMap((harness) =>
    SCOPES.map((accountScope) => ({ accountScope, context: pick(['professional', 'personal']), harness })),
  );
  return {
    ...question,
    ...soundlyKnown(),
    checkout: CHECKOUT,
    reservations: { ...question.reservations, target: null },
    scope: SCOPE,
    settings: { ...question.settings, routes },
  };
};

const known = ({ declarations, executors, providers }) => {
  const read = parseExecutorDeclarations({ executors: declarations }, { defaultMachineId: MACHINE });
  return { declarations: read.declarations, executorObservations: executors, now: at(0), providers };
};
const qualify = async (question, now = at(0)) => {
  const { config, issues } = parseDelegationConfig(question.settings, { defaultMachineId: MACHINE });
  const parsed = parseDelegationRequest(question.request);
  if (issues.length > 0 || parsed.kind !== 'ok') {
    throw new Error(`This question is not sound: ${JSON.stringify({ issues, parsed })}`);
  }
  const { attemptsInChain, liveJobsByPool, target } = question.reservations;
  return qualifyDelegation({
    ...known(question),
    accountChanges: question.accountChanges,
    checkout: question.checkout,
    checkoutFacts: question.facts,
    config,
    harnessControls: CONTROLS,
    machineId: MACHINE,
    now,
    purpose: question.purpose,
    qualificationId: question.qualificationId,
    request: parsed.request,
    requestDigest: await delegationRequestDigest(parsed.request),
    reservations: {
      attemptsInChain,
      liveJobsByPool: new Map(Object.entries(liveJobsByPool)),
      targetReservation: target ?? undefined,
      targetReservedBy: target === null ? null : 'one',
    },
    scope: question.scope,
    versions: { catalogRevision: question.catalogRevision, policyRevision: question.policyRevision },
  });
};

const randomDecision = async () => {
  const cited =
    random() < 0.05 ? null : { ...randomDelegation(), purpose: random() < 0.95 ? 'delegation' : 'simulation' };
  const changed = {
    checkout: often(CHECKOUT, { ...CHECKOUT, admittedBy: null }),
    executors: often(
      undefined,
      [],
      cited?.executors.map((one) => ({ ...one, accountFingerprint: FINGERPRINTS[1] })),
    ),
    policyRevision: often(undefined, 'd'.repeat(16)),
    purpose: 'delegation',
    qualificationId: OTHER_UUID,
    request: random() < 0.05 ? { ...REQUEST, objective: 'Something else.' } : undefined,
    reservations: often(
      undefined,
      { attemptsInChain: 5, liveJobsByPool: {}, target: null },
      {
        attemptsInChain: 0,
        liveJobsByPool: Object.fromEntries(POOLS.map((pool) => [pool, 9])),
        target: null,
      },
    ),
    scope: often(SCOPE, { ...SCOPE, headSha: 'c'.repeat(40) }, { failure: 'scope-unavailable', message: 'Gone.' }),
  };
  const kept = Object.entries(changed).filter(([, value]) => value !== undefined);
  const fresh = { ...(cited ?? randomDelegation()), ...Object.fromEntries(kept) };
  const offered = cited === null ? null : await qualify(cited);
  const route = offered?.routes.length > 0 ? pick(offered.routes).routeId : 'none';
  return {
    cited,
    fresh,
    laterMs: pick([0, 0, 0, 30_000, 24_000_000]),
    selection:
      random() < 0.05
        ? { kind: 'abstain', qualificationId: UUID, reason: 'keep-with-caller', selectorVersion: 'by-hand/1' }
        : {
            kind: 'choice',
            qualificationId:
              random() < 0.95 ? (cited?.qualificationId ?? UUID) : '30000000-0000-4000-8000-00000000000c',
            rationale: ['It is free.'],
            routeId: often(offered?.admissibleRouteIds[0] ?? route, route, 'none'),
            selectorVersion: 'by-hand/1',
          },
  };
};

const EXECUTED = {
  fileCount: 2,
  files: [
    { coverage: 'complete', path: 'one.rs' },
    { coverage: 'partial', path: 'two.rs' },
  ],
  includedBytes: 12,
  patchBytes: 40,
  patchSha256: 'd'.repeat(64),
  truncated: true,
  workingTreeDirty: true,
};
const PROMPT = {
  executed: EXECUTED,
  patch: 'diff --git a/one.rs b/one.rs\n+one\n',
  request: REQUEST,
  scope: SCOPE,
  subject: 'Say one',
};
const LINES = ['a\u0007b\tc', 'a \u00a0\r\n b', '😀'.repeat(251), `a${'😀'.repeat(251)}`, long(500)];
const prompts = [
  PROMPT,
  { ...PROMPT, scope: { ...SCOPE, base: 'empty-tree' } },
  { ...PROMPT, scope: RANGE },
  { ...PROMPT, scope: { ...RANGE, baseRef: null, commitCount: 1 } },
  { ...PROMPT, executed: { ...EXECUTED, truncated: false } },
  { ...PROMPT, executed: { ...EXECUTED, fileCount: 1, files: EXECUTED.files.slice(0, 1), truncated: false } },
  { ...PROMPT, executed: { ...EXECUTED, workingTreeDirty: false } },
  { ...PROMPT, executed: { ...EXECUTED, fileCount: 9 } },
  { ...PROMPT, executed: { ...EXECUTED, fileCount: 0, files: [] } },
  {
    ...PROMPT,
    executed: {
      ...EXECUTED,
      fileCount: 256,
      files: Array.from({ length: 200 }, (_, index) => ({ coverage: 'omitted', path: `${long(40)}/${index}` })),
    },
  },
  ...[null, '', ' \n', ...LINES, `${long(500)}a`].map((subject) => ({ ...PROMPT, subject })),
  ...[' one\r\n\ttwo\u0085 ', '\u0085', ...LINES].map((objective) => ({
    ...PROMPT,
    request: { ...REQUEST, objective },
  })),
  ...[undefined, [], ['a \u00a0 b', long(500)]].map((criteria) => ({ ...PROMPT, request: { ...REQUEST, criteria } })),
  { ...PROMPT, request: { ...REQUEST, constraints: [] } },
  { ...PROMPT, patch: '' },
].filter(({ request }) => parseDelegationRequest(request).kind === 'ok');

const FINDING = {
  detail: 'It is wrong.',
  evidence: [{ line: 3, path: 'one.rs' }],
  severity: 'major',
  title: 'Wrong',
};
const REVIEW = {
  checks: ['Read one.rs'],
  coverage: { notReviewed: ['two.rs'], reviewed: 'one.rs' },
  findings: [FINDING],
  limits: ['Nothing ran.'],
  summary: 'One is wrong.\nTwo was not read.',
};
const TEXTS = [1, 'a\nb', 'a\tb', 'a\r\nb', 'a\u0085b'];
const around = (most) => [long(most), long(most + 1)];
const listsAround = (most, entry) => [most, most + 1].map((length) => Array.from({ length }, () => entry));
const REVIEW_VALUES = {
  checks: [...listsAround(20, 'one'), [long(300)], [long(301)]],
  coverage: [{ notReviewed: [], reviewed: '' }, { reviewed: 'one' }],
  'coverage.more': [1],
  'coverage.notReviewed': [...listsAround(50, 'one'), [long(512)], [long(513)]],
  'coverage.reviewed': [...TEXTS, ...around(2000)],
  findings: listsAround(50, FINDING),
  'findings.0': [],
  'findings.0.detail': [...TEXTS, ...around(2000)],
  'findings.0.evidence': listsAround(8, FINDING.evidence[0]),
  'findings.0.evidence.0.line': [1, -1, 2 ** 53 - 1, 2 ** 53, 1e300, '3'],
  'findings.0.evidence.0.more': [1],
  'findings.0.evidence.0.path': [...TEXTS, ...around(512)],
  'findings.0.more': [1],
  'findings.0.severity': ['blocker', 'minor', 'note', 'Major'],
  'findings.0.title': [...TEXTS, ...around(200)],
  limits: [...listsAround(20, 'one'), [long(300)], [long(301)]],
  more: [1],
  summary: [...TEXTS, ...around(4000)],
};
const REVIEWED = JSON.stringify(REVIEW);
const outputs = [
  null,
  '',
  ' \ufeff\n',
  'Nothing is wrong.',
  '[]',
  '{',
  'null',
  '```json\n[]\n```',
  '```json\n{}\n```',
  `\n ${REVIEWED} \n`,
  `${REVIEWED} And that is all.`,
  `{"one": 1}\n\`\`\`json\n${REVIEWED}\n\`\`\``,
  `{ no\n\`\`\`json\n${REVIEWED}\n\`\`\``,
  ...['json', 'JSON', 'json \t', 'jsonc', ''].map((word) => `Here:\n\`\`\`${word}\n${REVIEWED}\n\`\`\`\nDone.`),
  `\`\`\`json\r\n${REVIEWED}\r\n  \`\`\``,
  `\`\`\`json\n{}\n\`\`\`\n\`\`\`json\n${REVIEWED}\n\`\`\``,
  `\`\`\`json\n${REVIEWED}\n\`\`\`\n\`\`\`json\n{}\n\`\`\``,
  `\`\`\`json\n${REVIEWED}\n\`\`\`\n\`\`\`json\nnever closed`,
  `\`\`\`json${REVIEWED}\n\`\`\``,
  `\`\`\`json\n${REVIEWED}\`\`\``,
  `a\u0007\u0085\tb\r\n${long(4000)}`,
  `${'a'.repeat(3999)}😀`,
  '😀'.repeat(5000),
  '\u0007',
  ...eachAltered(REVIEW, REVIEW_VALUES).map((review) => JSON.stringify(review)),
];

const read = {
  declaration: (entry) => {
    const { declarations, issues } = parseExecutorDeclarations({ executors: [entry] }, { defaultMachineId: MACHINE });
    return { declarations, issues };
  },
  decision: async ({ cited, fresh, laterMs, selection }) => {
    const { selection: chosen } = parseDelegationSelection(selection);
    const now = at(laterMs / 60_000);
    const qualified = await qualify(fresh, now);
    return decideDelegationLaunch({
      cited: cited === null ? null : await qualify(cited),
      fresh: qualified,
      now,
      requestDigest: qualified.request.digest,
      selection: chosen,
    });
  },
  output: parseDelegationWorkerOutput,
  prompt: ({ request, ...rest }) =>
    buildDelegationPrompt({ ...rest, request: parseDelegationRequest(request).request }),
  qualification: (question) => qualify(question),
  routing: ({ outcome, target, ...rest }) =>
    buildRoutingQualification({ ...qualifyReviewRouting({ ...known(rest), target }), executors: outcome }),
  schema: () => DELEGATION_OUTPUT_JSON_SCHEMA,
};

const documents = Object.fromEntries(Object.keys(read).map((kind) => [kind, []]));
if (seed === undefined) {
  documents.declaration.push(null, [], 'one', ...eachAltered(DECLARATION, DECLARATION_VALUES));
  documents.output.push(...outputs);
  documents.prompt.push(...prompts);
  documents.routing.push(manyRoutes(20, 200), manyRoutes(42, 1), manyRoutes(43, 1));
  documents.schema.push(null);
}
for (let made = 0; made < Number(count); made += 1) {
  documents.decision.push(await randomDecision());
  documents.qualification.push(randomDelegation());
  documents.routing.push(random() < 0.5 ? randomRouting() : { ...randomRouting(), ...soundlyKnown() });
}
/** Each document once, as a program that reads JSON sees it. */
const distinct = (values) => [...new Set(values.map((value) => JSON.stringify(value)))].map((json) => JSON.parse(json));
const lines = [];
for (const [kind, values] of Object.entries(documents)) {
  for (const value of distinct(values)) {
    lines.push(JSON.stringify([kind, value, await read[kind](value)]));
  }
}
const text = `[\n${lines.join(',\n')}\n]\n`;
if (seed === undefined) {
  await Bun.write(path.join(import.meta.dir, 'delegation-routes.json'), text);
} else {
  await Bun.write(Bun.stdout, text);
}
