/**
 * Writes `review-decisions.json`: whether the TypeScript application lets a review begin and what it says otherwise, for
 * the tests of `src/reviews/decision.rs`. Run it with `bun make-review-decisions.js`.
 *
 * `asked` has every route with every observation, every reading of the limits and every other account, in this order. A
 * route is a declaration and what the id of another of its models ends with. Few answers are different, so each one is the
 * place of its text in `told`. `single` has what is asked once.
 *
 * Synthetic data only.
 */
import path from 'node:path';

const root = path.resolve(import.meta.dir, '../../../..');
const reference = (file) => import(path.join(root, 'packages/report-core/src', file));
const { parseExecutorDeclarations } = await reference('work-executors.ts');
const {
  decideReviewLaunch,
  isCheckoutPathAdmitted,
  parseReviewTargetDeclarations,
  resolveReviewCheckoutPath,
  reviewAttemptIdempotencyKey,
} = await reference('work-attempts.ts');

const NOW = '2026-10-21T12:00:00.000Z';
const at = (minutes) => new Date(Date.parse(NOW) + minutes * 60_000).toISOString();
const MACHINE = 'machine-one';
const ELSEWHERE = 'machine-two';
const PINS = ['0123456789abcdef', 'fedcba9876543210'];
const CHECKOUT = { checkoutPath: '/work/checkout', origin: 'desktop-cwd' };
const TARGET = {
  harness: 'claude',
  kind: 'session',
  machineId: MACHINE,
  projectLabel: 'widgets',
  sourceSessionId: 'cli-1',
};

const DECLARED = {
  accountScope: 'work',
  authorization: 'allowed',
  capabilities: ['read-only-review'],
  declaredAt: at(-60),
  harness: 'claude-code',
  quality: 'review-capable',
  subscription: 'verified',
  targets: [{ kind: 'any-local-session' }],
};
const CODEX = { ...DECLARED, accountFingerprint: PINS[0], harness: 'codex', model: 'Middle' };
const PINNED = {
  ...DECLARED,
  accountFingerprint: PINS[0],
  alternateModels: ['Small'],
  effort: 'high',
  model: 'Middle',
};
const SMALL = ':model:1:Small';
const routes = [
  DECLARED,
  PINNED,
  { ...DECLARED, authorization: 'forbidden' },
  { ...DECLARED, capabilities: [] },
  { ...DECLARED, subscription: 'api' },
  { ...DECLARED, targets: [{ kind: 'project', projectLabel: 'gadgets' }] },
  { ...DECLARED, targets: [{ kind: 'project', projectLabel: 'widgets' }] },
  { ...DECLARED, declaredAt: at(1) },
  CODEX,
  { ...CODEX, model: undefined },
  { ...CODEX, accountFingerprint: undefined },
  { ...DECLARED, machineId: ELSEWHERE },
  { ...DECLARED, harness: 'cursor' },
  [PINNED, SMALL],
  [{ ...CODEX, alternateModels: ['Small'] }, SMALL],
].map((route) => (Array.isArray(route) ? route : [route, '']));

const SEEN = {
  accountFingerprint: PINS[0],
  authEvidence: 'status',
  authMethod: 'claude.ai',
  authState: 'logged-in',
  binaryPath: '/bin/client',
  machineId: MACHINE,
  observedAt: at(-1),
  outcome: 'observed',
  version: '1.0.0',
};
const observations = [
  SEEN,
  null,
  { ...SEEN, accountFingerprint: PINS[1] },
  { ...SEEN, accountFingerprint: null },
  { ...SEEN, authMethod: 'api-key' },
  { ...SEEN, authState: 'logged-out' },
  { ...SEEN, authState: 'unknown' },
  { ...SEEN, observedAt: at(-31) },
  { ...SEEN, authState: 'unknown', binaryPath: null, outcome: 'unavailable' },
];

const WINDOW = {
  blocked: false,
  group: '5h',
  id: 'five_hour',
  label: '5h',
  limitSeconds: 18_000,
  remainingPercent: 70,
  resetsAt: at(119),
  scope: 'global',
  usedPercent: 30,
};
const STATUS = {
  generatedAt: at(-1),
  label: 'Limits',
  machineId: MACHINE,
  machineLabel: 'One',
  plan: 'max',
  source: 'live-api',
  state: 'ok',
  windows: [WINDOW],
};
const USED = { ...WINDOW, group: 'weekly', id: 'model:Middle', label: 'Middle · Weekly', scope: 'model' };
const limits = [
  STATUS,
  null,
  { ...STATUS, generatedAt: at(-16) },
  { ...STATUS, state: 'error', windows: [] },
  { ...STATUS, windows: [{ ...WINDOW, remainingPercent: null, usedPercent: null }] },
  { ...STATUS, windows: [{ ...WINDOW, blocked: true, remainingPercent: 0, usedPercent: 100 }] },
  { ...STATUS, windows: [WINDOW, { ...USED, blocked: true, remainingPercent: 0, usedPercent: 100 }] },
  { ...STATUS, windows: [{ ...WINDOW, resetsAt: null }] },
];

/** Another account of the machine, which could be asked, could be once something is known, or cannot. */
const others = [
  null,
  { accountScope: 'home', isSeen: true, limits: STATUS },
  { accountScope: 'home', isSeen: true, limits: null },
  { accountScope: 'home', authorization: 'forbidden', isSeen: true, limits: STATUS },
];

const providerOf = { 'claude-code': 'claude', codex: 'codex', cursor: 'cursor' };
const told = [];
/** The place of the text that says how a request ends. */
const ends = (input) => {
  const decision = decideReviewLaunch(input);
  const text =
    decision.kind === 'refused'
      ? `${decision.reason}: ${decision.message}`
      : `allowed ${JSON.stringify([decision.candidate.model, decision.checkout.checkoutPath, decision.declaration])}`;
  const place = told.indexOf(text);
  return place < 0 ? told.push(text) - 1 : place;
};
const declared = (executors) => parseExecutorDeclarations({ executors }, { defaultMachineId: MACHINE }).declarations;
const routeOf = ({ accountScope, harness, machineId = MACHINE }) =>
  `declared:${JSON.stringify([machineId, harness, accountScope])}`;

/** Everything that a request rests on, with what is asked of `route` when nothing else is said. */
const question = ({ limits: known, observation, other, route: [declaration, model], ...rest }) => {
  const { harness } = declaration;
  const besides = other === null ? [] : [{ ...DECLARED, accountScope: other.accountScope, harness }];
  if (other?.authorization) {
    besides[0].authorization = other.authorization;
  }
  const status = (accountScope, reading) => ({ ...reading, key: `${providerOf[harness]}:${accountScope}` });
  return {
    candidateId: `${routeOf(declaration)}${model}`,
    checkout: CHECKOUT,
    declarations: declared([declaration, ...besides]),
    executorObservations: observation === null ? [] : [{ ...observation, harness }],
    now: NOW,
    otherLiveAttempt: null,
    providers: [
      ...(known === null ? [] : [status('work', known)]),
      ...(other?.limits ? [status(other.accountScope, other.limits)] : []),
    ],
    reviewTargets: [{ checkoutPath: '/work', label: null }],
    target: TARGET,
    unresolvedAttempt: null,
    ...rest,
  };
};

const asked = routes.flatMap((route) =>
  observations.flatMap((observation) =>
    limits.flatMap((reading) => others.map((other) => ends(question({ limits: reading, observation, other, route })))),
  ),
);

const LOST = {
  attemptId: 'attempt-one',
  evidence: 'process-running',
  launchSessionId: '10000000-0000-4000-8000-000000000001',
  lostAt: at(-5),
  pids: [41, 42, 43, 44, 45],
};
const NOWHERE = { ...LOST, evidence: 'process-evidence-unavailable', pids: [] };
/** What is changed of a request that would be allowed. */
const single = [
  {},
  { otherLiveAttempt: { attemptId: 'attempt-two' } },
  ...[LOST, NOWHERE].flatMap((lost) => [
    { unresolvedAttempt: lost },
    { unresolvedAttempt: { ...lost, launchSessionId: null } },
    { unresolvedAttempt: { ...lost, launchSessionId: null, lostAt: null, pids: lost.pids.slice(0, 1) } },
    { unresolvedAttempt: { ...lost, attemptId: 'é'.repeat(500) } },
  ]),
  { otherLiveAttempt: { attemptId: 'attempt-two' }, unresolvedAttempt: LOST },
  { checkout: null },
  { candidateId: 'unknown' },
  { candidateId: `${routeOf(DECLARED)}${SMALL}` },
  { candidateId: `${routeOf(DECLARED)}:model:2:Small` },
  { candidateId: routeOf({ ...DECLARED, accountScope: 'home' }) },
  { candidateId: routeOf(CODEX) },
  { checkout: { ...CHECKOUT, checkoutPath: '/elsewhere' } },
  { reviewTargets: [] },
  { target: { ...TARGET, projectLabel: null } },
].map((changes) => {
  const base = { limits: STATUS, observation: SEEN, other: null, route: [PINNED, ''] };
  return [changes, ends(question({ ...base, ...changes }))];
});

/** What a place of a session or of the settings can say. */
const PLACES = [
  '/work/checkout',
  '/work/checkout/',
  '//work///checkout',
  '/work/checkout/part',
  '/work/check',
  '/work/checkout-two',
  '/work/./checkout',
  '/work/../work/checkout',
  '/work/..checkout',
  '/',
  '',
  ' ',
  'work/checkout',
  ' /work/checkout',
  '/work/check\u0007out',
  '/work/check\u0085out',
  `/${'é'.repeat(4095)}`,
  `/${'é'.repeat(4096)}`,
  null,
];
/** Each place in each member of a session, and what comes after it. */
const sessions = PLACES.flatMap((place) => [
  { desktop: { cwd: '/second', worktreePath: place }, session: { sourcePath: '/third' } },
  { desktop: { cwd: place, worktreePath: null }, session: { sourcePath: '/third' } },
  { desktop: null, session: { sourcePath: place } },
]);
const keyOf = (checkoutPath) =>
  reviewAttemptIdempotencyKey({
    action: 'read-only-review',
    checkoutPath,
    harness: 'claude',
    machineId: MACHINE,
    sourceSessionId: 'cli-1',
  });
const places = await Promise.all(
  [...sessions, { desktop: null, session: null }].map(async (session) => {
    const checkout = resolveReviewCheckoutPath(session);
    return [session, checkout, await keyOf(checkout?.checkoutPath ?? null)];
  }),
);

/** Entries of `routing.reviewTargets`, and which of these checkouts they let be reviewed. */
const REVIEWED = ['/work', '/work/checkout', '/work/checkout/part', '/work/checkout-two', '/late', '/'];
const entries = [
  ...PLACES.map((checkoutPath) => [{ checkoutPath }]),
  [{ checkoutPath: '/work/checkout', label: 'Checkout' }],
  ...['', ' ', 'a\u0007', 'é'.repeat(256), 'é'.repeat(257), 1, null].map((label) => [
    { checkoutPath: '/work/checkout', label },
  ]),
  [{ checkoutPath: '/work/checkout', later: 1 }],
  [{ label: 'Checkout' }],
  [{ checkoutPath: 1 }],
  ['/work/checkout', null, { checkoutPath: '/work/checkout-two' }],
  // Only so many entries count, whatever they say.
  ...[31, 32].map((before) => [...Array.from({ length: before }, () => 1), { checkoutPath: '/late' }]),
];
const admitted = entries.map((list) => {
  const { targets } = parseReviewTargetDeclarations(list);
  return [list, REVIEWED.filter((checkout) => isCheckoutPathAdmitted(checkout, targets))];
});

const written = {
  now: NOW,
  target: TARGET,
  routes,
  observations,
  limits,
  others,
  told,
  asked,
  single,
  places,
  reviewed: REVIEWED,
  admitted,
};
const lines = Object.entries(written).map(([name, value]) => `${JSON.stringify(name)}: ${JSON.stringify(value)}`);
await Bun.write(path.join(import.meta.dir, 'review-decisions.json'), `{\n${lines.join(',\n')}\n}\n`);
