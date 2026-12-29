/** Synthetic stored rows, proposed evaluations and qualifications for delegation/views.rs.
 * With a seed and count, print fresh cases instead of replacing the fixed answers. */
import assert from 'node:assert/strict';
import path from 'node:path';
import { at, OTHER_UUID, REQUEST, SCOPE, UUID } from './route-cases.js';
import { writeVectors } from './vectors.js';

const root = path.resolve(import.meta.dir, '../../../..');
const reference = (name) => import(path.join(root, 'packages/report-core/src', name));
const {
  DelegationJobViewBoundError,
  parseDelegationEvaluation,
  parseDelegationEvaluationInput,
  parseDelegationJob,
  projectDelegationJobView,
  summarizeDelegationJobView,
} = await reference('delegation-job.ts');
const { DELEGATION_QUALIFICATION_BOUNDS, parseDelegationQualification } =
  await reference('delegation-qualification.ts');
const { DELEGATION_BOUNDS, DELEGATION_ROUTE_BLOCKERS } = await reference('delegation-vocabulary.ts');

const [, , seed, count] = process.argv;
const max = DELEGATION_BOUNDS.maxJobViewBytes;
const bytes = (value) => Buffer.byteLength(JSON.stringify(value));
const many = (n, make) => Array.from({ length: n }, (_, i) => make(i));
const prose = '😀a"\\\t\n\r漢é'.repeat(42);
const line = (i) => String(i) + '😀"\\漢'.repeat(30);
const pair = many(2, line);
const choice = { selectorVersion: 'one', routeId: 'r', qualificationId: UUID, kind: 'choice', confidence: 0.000_001 };
const abstention = {
  selectorVersion: 'two',
  qualificationId: UUID,
  kind: 'abstain',
  reason: 'keep-with-caller',
  note: line(1),
};
const base = {
  accountScope: 'work',
  action: REQUEST.action,
  attemptNumber: 1,
  cancelRequestedAt: null,
  checkoutPath: REQUEST.checkout.path,
  context: 'professional',
  effort: 'high',
  endedAt: at(0),
  executedScope: null,
  executorHarness: 'claude-code',
  exitCode: 0,
  failureReason: null,
  guarantee: null,
  harnessVersion: '1',
  idempotencyKey: 'review:123',
  jobId: OTHER_UUID,
  launchMarker: 'marker',
  machineId: 'machine-one',
  modelRequested: 'Middle',
  modelResolved: null,
  nativeSessionId: 'session',
  pid: 42,
  poolId: 'pool',
  qualification: null,
  qualificationId: UUID,
  refusalReason: null,
  releasedAt: null,
  releaseEvidence: null,
  request: { ...REQUEST, criteria: [], constraints: [], scope: { kind: 'range', base: SCOPE.baseSha, head: 'main' } },
  requestDigest: 'digest',
  requestedAt: at(-5),
  result: null,
  retryOf: null,
  routeId: 'r',
  scope: SCOPE,
  selection: choice,
  startedAt: at(-4),
  state: 'finished',
  taskCategory: REQUEST.taskCategory,
  traceVersion: 1,
  updatedAt: at(0),
  usage: { source: 'harness-reported', outputTokens: 20, inputTokens: 30, cachedInputTokens: null },
};
const evaluation = (i, kind, author = 'calling-model') => ({
  evaluationId: `e${i}`,
  jobId: base.jobId,
  kind,
  author,
  authorLabel: null,
  checks: [],
  note: null,
  recordedAt: at(-i),
  verdict: kind === 'verification' ? 'refuted' : 'accepted',
});
const pinned = { ...evaluation(3, 'acceptance', 'operator'), verdict: 'taken-over' };
const excluded = (i) => ({ routeId: line(i), admissible: false, blockers: ['quota', 2, 'custom'] });
const finding = (i) => ({
  title: `note ${i}`,
  severity: 'minor',
  evidence: [{ path: line(i), line: 1 }],
  detail: prose,
});
const steps = [
  'scopeFiles',
  'criteria',
  'constraints',
  'excludedRoutes',
  'rationale',
  'verifications',
  'acceptances',
  'automatedChecks',
  'findings',
  'notReviewed',
  'resultChecks',
  'resultLimits',
  'guaranteeControls',
  'guaranteeLimits',
  'evaluationChecks',
  'characters',
];

function example(keys) {
  const has = (key) => keys.includes(key);
  const lines = (key) => (has(key) ? pair : []);
  const job = structuredClone(base);
  job.executedScope = {
    files: lines('scopeFiles').map((path) => ({ path, coverage: 'partial' })),
    fileCount: 4,
    includedBytes: 1,
    patchBytes: 2,
    patchSha256: 'c'.repeat(64),
    truncated: true,
    workingTreeDirty: false,
  };
  job.request.criteria = lines('criteria');
  job.request.constraints = lines('constraints');
  job.request.objective = prose;
  job.qualification = {
    schemaVersion: 1,
    qualificationId: UUID,
    admissibleRouteIds: ['r'],
    routes: has('excludedRoutes') ? many(2, excluded) : [],
    versions: { policyRevision: 'v', catalogRevision: 2 },
  };
  job.selection.rationale = lines('rationale');
  job.guarantee = {
    model: 'Middle',
    cliVersion: '1',
    controls: lines('guaranteeControls'),
    limits: lines('guaranteeLimits'),
    effort: null,
    harness: 'claude-code',
  };
  job.result = {
    kind: 'review',
    excerpt: prose,
    review: {
      summary: prose,
      coverage: { reviewed: prose, notReviewed: lines('notReviewed') },
      checks: lines('resultChecks'),
      limits: lines('resultLimits'),
      findings: has('findings') ? many(2, finding) : [],
    },
  };
  const evaluations = [{ ...pinned, checks: lines('evaluationChecks'), note: prose }];
  if (has('verifications')) {
    evaluations.push(evaluation(5, 'verification'), evaluation(1, 'verification'));
  }
  if (has('acceptances')) {
    evaluations.push(evaluation(2, 'acceptance'), evaluation(4, 'acceptance', 'operator'));
  }
  if (has('automatedChecks')) {
    evaluations.push(evaluation(6, 'verification', 'automated-check'), evaluation(7, 'acceptance', 'automated-check'));
  }
  return { job, evaluations };
}

function project({ job, evaluations, now = at(1) }, reservedBytes) {
  const row = parseDelegationJob(job);
  const judgments = evaluations.map(parseDelegationEvaluation);
  assert(row && judgments.every(Boolean));
  return projectDelegationJobView(row, judgments, { now, reservedBytes });
}
function cuts({ job, evaluations }, view) {
  const counts = { ...view.truncation };
  const own = evaluations.filter((e) => e.jobId === job.jobId && e.author !== 'automated-check');
  for (const kind of ['verification', 'acceptance']) {
    const key = `${kind}s`;
    counts[key] = own.filter((e) => e.kind === kind).length - view.evaluations[key].length;
  }
  counts.excludedRoutes = view.qualification?.omittedExcludedRoutes ?? 0;
  return steps.filter((key) => counts[key] > 0);
}
function answer(document) {
  try {
    const view = project(document, document.reserved);
    return {
      cuts: cuts(document, view),
      view: JSON.stringify(view),
      summary: JSON.stringify(summarizeDelegationJobView(view)),
    };
  } catch (error) {
    if (error instanceof DelegationJobViewBoundError || error instanceof RangeError) {
      return { error: error.message };
    }
    throw error;
  }
}

// Find the first reservation that reaches this step, letting the real projection price its own notes.
function reach(document, key) {
  let low = 0;
  let high = max;
  while (high - low > 1) {
    const reserved = Math.floor((high + low) / 2);
    const result = answer({ ...document, reserved });
    if (result.error || result.cuts.includes(key)) {
      high = reserved;
    } else {
      low = reserved;
    }
  }
  const found = { ...document, reserved: high };
  assert(answer(found).cuts?.includes(key), key);
  return found;
}
function minimum(document) {
  try {
    project(document, max);
  } catch (error) {
    if (error instanceof DelegationJobViewBoundError) {
      return max - error.bytes;
    }
    throw error;
  }
  throw new Error('Expected a bound error');
}
// Once the only criterion is gone, leave the view one to three bytes over budget.
// The generated refusal is longer than every source text, so even the initial cap cuts it.
function shortObjective() {
  const job = {
    ...base,
    state: 'refused',
    failureReason: null,
    refusalReason: 'qualification-mismatch',
    request: { ...base.request, criteria: [line(1)], objective: 'ab' },
  };
  const doc = { job, evaluations: [] };
  const trimmed = project(doc, max - bytes(project(doc, 0)) + 1);
  assert(trimmed.truncation.criteria === 1 && trimmed.truncation.characters === 0);
  const reserved = max - bytes(trimmed) + 1;
  for (const extra of [0, 1, 2]) {
    const view = project(doc, reserved + extra);
    assert(view.request.objective === 'ab' && view.refusal.message === 're');
    views.push({ ...doc, reserved: reserved + extra });
  }
  // An unrelated evaluation raises the initial cap without appearing in the view.
  const page = { job, evaluations: [{ ...evaluation(1, 'verification'), jobId: UUID, note: prose }] };
  assert(project(page, reserved).refusal.message === 'refu');
  views.push({ ...page, reserved });
}

const views = [];
function fixedViews() {
  const full = example(steps);
  for (const key of steps) {
    views.push(reach(example([key]), key), reach(full, key));
  }
  const split = example([]);
  split.job.failureReason = `${'f'.repeat(299)}😀`;
  split.job.result.review.summary = `${'s'.repeat(299)}😀`;
  views.push({ ...split, reserved: 0 });
  const smallest = minimum(full);
  for (const reserved of [0, smallest - 1, smallest, smallest + 1, max + 2, -1, Number.MAX_SAFE_INTEGER + 1]) {
    views.push({ ...full, reserved });
  }
  for (const change of [
    { state: 'running', endedAt: null, updatedAt: '2026-10-21T11:59:59.001Z' },
    { state: 'starting', updatedAt: at(2) },
    { state: 'requested', startedAt: null },
    { state: 'lost' },
    { state: 'lost', releasedAt: at(1), releaseEvidence: 'process-absent' },
    { state: 'cancelled', cancelRequestedAt: at(-1), result: { kind: 'cancelled', review: null, excerpt: null } },
    { state: 'abstained', selection: abstention },
    { state: 'failed', failureReason: prose, result: { kind: 'error', review: null, excerpt: prose } },
    {
      state: 'refused',
      routeId: null,
      refusalReason: 'action-unsupported',
      scope: null,
      selection: null,
      request: { ...REQUEST, action: 'publish', scope: { kind: 'working-tree' } },
    },
    { state: 'refused', refusalReason: 'pool-busy', failureReason: prose },
    {
      scope: null,
      nativeSessionId: null,
      modelResolved: 'known',
      request: { ...REQUEST, scope: { kind: 'commit', commit: 'a'.repeat(64) } },
      qualification: {
        schemaVersion: 1,
        qualificationId: UUID,
        qualifiedAt: 1,
        routes: [null, {}, { admissible: false, routeId: 'old' }, ...many(16, excluded)],
      },
    },
  ]) {
    const document = { job: { ...base, ...change }, evaluations: [] };
    views.push({ ...document, reserved: 0 });
    if (change.failureReason || change.selection === abstention) {
      views.push({ ...document, reserved: minimum(document) });
    }
  }
  const evaluations = many(24, (i) => [
    evaluation(i, 'acceptance'),
    evaluation(i + 30, 'verification'),
    evaluation(i + 60, 'verification', 'automated-check'),
  ]).flat();
  evaluations.push(
    { ...pinned, evaluationId: 'last', recordedAt: at(-100) },
    { ...pinned, jobId: 'other', recordedAt: at(3) },
  );
  views.push({ job: base, evaluations, reserved: 0 });
  views.push({
    job: base,
    evaluations: ['A', 'a', 'Z', 'é'].map((evaluationId) => ({ ...evaluation(1, 'verification'), evaluationId })),
    reserved: 0,
  });
  const large = example(['scopeFiles']);
  large.job.executedScope.files = many(180, (i) => ({ path: line(i), coverage: 'complete' }));
  large.job.executedScope.fileCount = 180;
  views.push({ ...large, reserved: 0 });
}

const valid = { kind: 'verification', verdict: 'confirmed' };
const proposals = [];
function fixedProposals() {
  for (const value of [
    null,
    2,
    [],
    {},
    valid,
    { ...valid, note: null, checks: [] },
    { kind: 'acceptance', verdict: 'taken-over' },
    { kind: 'acceptance', verdict: 'confirmed' },
    { ...valid, verdict: 'accepted' },
    { ...valid, note: '\t\n\r', checks: ['hi'] },
    { z: true, author: 'operator', authorLabel: 'me', 3: true, 1: true, kind: 'other', checks: null, note: 3 },
    { ...valid, note: '\u0000' },
    { ...valid, checks: [' '] },
    { ...valid, checks: ['x\n'] },
    { ...valid, checks: new Array(12).fill('😀'.repeat(150)), note: '😀'.repeat(1000) },
    { ...valid, checks: new Array(13).fill('a') },
    { ...valid, checks: ['a'.repeat(301)], note: 'a'.repeat(2001) },
  ]) {
    proposals.push({ value, edge: { author: 'calling-model', authorLabel: ' \ufeff A\t  B  ' } });
  }
  for (const authorLabel of [null, '  ', 'x'.repeat(257), `${'x'.repeat(255)}😀`]) {
    proposals.push({ value: valid, edge: { author: 'operator', authorLabel } });
  }
}

// Store each mutation as a set of JSON pointers so the full qualification occurs only once.
const questions = await Bun.file(`${import.meta.dir}/delegation-routes.json`).json();
const original = questions.find(([key]) => key === 'qualification')[2];
const route = original.routes[0];
const blocked = {
  ...structuredClone(route),
  admissible: false,
  orderHint: null,
  blockers: ['quota'],
  routeId: 'blocked',
};
const sound = {
  ...original,
  appliedRules: [{ id: 'one', applies: 'yes', effect: 'require', reason: 'all' }],
  routes: [{ ...route, missing: ['a'], exclusions: ['b'] }, blocked],
};
const refusal = { message: 'No checkout', reason: 'checkout-unavailable' };
const changes = [];
const replace = (path, value) => changes.push({ [path]: value });

const bounds = (path, value) => {
  const name = path.split('/').at(-1);
  if (Array.isArray(value)) {
    const limit =
      {
        appliedRules: 64,
        assumptions: 65,
        admissibleRouteIds: 32,
        routes: 32,
        value: 64,
        blockers: DELEGATION_ROUTE_BLOCKERS.length,
      }[name] ?? 12;
    return [[], [null], [1], ...[limit, limit + 1].map((n) => new Array(n).fill(value[0] ?? 'quota'))];
  }
  if (typeof value === 'number') {
    return [-1, 0, 1, 1.5, 100, 100.1, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1];
  }
  if (typeof value !== 'string') {
    return [!value];
  }
  if (['qualifiedAt', 'validUntil', 'observedAt', 'resetsAt'].includes(name)) {
    return [at(0).replace('.000', ''), '2026-02-29T12:00:00.000Z', '+275760-09-13T00:00:00.000Z'];
  }
  if (name === 'path') {
    return ['/', '/a//b', '/a/..', '/a/', '/a/.', '/a\t', `/${'x'.repeat(4095)}`, `/${'x'.repeat(4096)}`];
  }
  if (name === 'qualificationId') {
    return [UUID.toUpperCase(), UUID.slice(1), `${UUID}x`];
  }
  if (['declared', 'observed', 'policyRevision', 'catalogRevision', 'digest', 'baseSha', 'headSha'].includes(name)) {
    return [15, 16, 17, 39, 40, 41, 63, 64, 65].map((n) => 'b'.repeat(n)).concat('A'.repeat(value.length));
  }
  const size = ['accountScope', 'routeId', 'poolId'].includes(name) ? 512 : 300;
  return [
    '',
    ' ',
    '\u0000',
    'unknown',
    'x'.repeat(size),
    'x'.repeat(size + 1),
    '😀'.repeat(size / 2),
    `${'😀'.repeat(size / 2)}a`,
  ];
};
function mutate(obj, path = '', extra = {}) {
  changes.push({ ...extra, [`${path}/extra`]: true });
  for (const [key, value] of Object.entries(obj)) {
    const member = `${path}/${key}`;
    for (const replacement of [null, {}, 3, ...bounds(member, value)]) {
      changes.push({ ...extra, [member]: replacement });
    }
    changes.push({ ...extra, remove: member });
    if (Array.isArray(value)) {
      if (typeof value[0] === 'object') {
        mutate(value[0], `${member}/0`, extra);
      } else if (value.length) {
        for (const entry of ['', 'a'.repeat(300), 'a'.repeat(301)]) {
          replace(member, [entry]);
        }
      }
    } else if (value && typeof value === 'object') {
      mutate(value, member, extra);
    }
  }
}
function fixedQualifications() {
  sound.checkoutFacts.githubAccount.value = 'an-account';
  sound.scope.baseRef = 'main';
  mutate(sound);
  mutate(refusal, '/refusal', { '/outcome': 'refused', '/refusal': refusal });
  changes.push(
    {},
    { '/outcome': 'refused' },
    { '/outcome': 'simulation' },
    { '/purpose': 'simulation' },
    { '/outcome': 'refused', '/refusal': refusal },
    { '/outcome': 'no-admissible-route', '/routes': [blocked], '/admissibleRouteIds': [] },
  );
  replace('/refusal', refusal);
  replace('/outcome', 'no-admissible-route');
  replace('/routes/1/orderHint', 0);
  replace('/routes/1/blockers', []);
  replace('/routes/1/blockers', DELEGATION_ROUTE_BLOCKERS);
  replace('/routes/1/blockers', [...DELEGATION_ROUTE_BLOCKERS, 'other']);
  replace('/routes/1/routeId', 'x'.repeat(512));
  replace('/routes/1/routeId', 'x'.repeat(513));
  replace('/checkout/admittedBy', `/${'x'.repeat(299)}`);
  replace('/checkout/admittedBy', `/${'x'.repeat(300)}`);
  for (const n of [300, 301]) {
    const id = 'x'.repeat(n);
    changes.push({ '/admissibleRouteIds': [id], '/routes/0/routeId': id });
  }
  for (const n of [32, 33]) {
    changes.push({ '/routes': new Array(n).fill(route), '/admissibleRouteIds': new Array(n).fill(route.routeId) });
  }
  changes.push({
    '/routes': [route, { ...route, routeId: 'second' }],
    '/admissibleRouteIds': ['second', route.routeId],
  });
  const assumptions = [];
  const padded = { ...sound, assumptions };
  while (bytes(padded) + 905 < DELEGATION_QUALIFICATION_BOUNDS.maxBytes) {
    assumptions.push('漢'.repeat(300));
  }
  while (bytes(padded) + 305 < DELEGATION_QUALIFICATION_BOUNDS.maxBytes) {
    assumptions.push('"'.repeat(150));
  }
  assumptions.push('a'.repeat(DELEGATION_QUALIFICATION_BOUNDS.maxBytes - bytes(padded) - 3));
  assert(bytes(padded) === DELEGATION_QUALIFICATION_BOUNDS.maxBytes);
  assert(parseDelegationQualification(padded));
  replace('/assumptions', assumptions);
  replace('/assumptions', [...assumptions.slice(0, -1), `${assumptions.at(-1)}a`]);
}
function qualify(patch) {
  const q = structuredClone(sound);
  for (const [key, other] of Object.entries(structuredClone(patch))) {
    const parts = (key === 'remove' ? other : key).slice(1).split('/');
    const name = parts.pop();
    const parent = parts.reduce((v, k) => v[k], q);
    if (key === 'remove') {
      Reflect.deleteProperty(parent, name);
    } else {
      parent[name] = other;
    }
  }
  const parsed = parseDelegationQualification(q);
  return parsed === null ? null : new Bun.CryptoHasher('sha256').update(JSON.stringify(parsed)).digest('hex');
}

if (seed === undefined) {
  fixedViews();
  shortObjective();
  fixedProposals();
  fixedQualifications();
  const reached = new Set(views.flatMap((d) => answer(d).cuts ?? []));
  console.log('Cuts reached', [...reached].join(', '));
  console.log('Evidence remains zero because findings go first.');
} else {
  let state = Number(seed) % 2 ** 32;
  const random = () => {
    state = (state * 1_664_525 + 1_013_904_223) % 2 ** 32;
    return state / 2 ** 32;
  };
  const pick = (list) => list[Math.floor(random() * list.length)];
  for (let i = 0; i < Number(count); i++) {
    const doc = example(steps.filter(() => random() < 0.65));
    doc.job.request.objective = pick(['漢', '😀', '"', 'a', '\nX']).repeat(1 + Math.floor(random() * 900));
    doc.job.state = pick(['lost', 'starting', 'failed', 'finished', 'running']);
    if (random() < 0.5) {
      doc.job.selection = abstention;
    }
    doc.evaluations.push(
      ...many(Math.floor(random() * 28), (j) =>
        evaluation(
          j + 10,
          pick(['acceptance', 'verification']),
          pick(['automated-check', 'operator', 'calling-model']),
        ),
      ),
    );
    const smallest = minimum(doc);
    views.push({ ...doc, reserved: smallest + pick([0, -1, 1, -Math.floor(random() * 10_000)]) });
    proposals.push({
      edge: { author: 'operator', authorLabel: pick([null, line(i)]) },
      value: { ...valid, note: pick([null, i, prose]), checks: pick([pair, null, []]) },
    });
    replace(
      pick(['/omittedRoutes', '/routes/0/model', '/checkout/admittedBy', '/routes/0/quota/0/remainingPercent']),
      pick([null, i, random(), line(i), prose]),
    );
  }
}
await writeVectors(
  {
    base: [sound],
    qualification: changes,
    view: views.map((view) => ({ now: at(1), ...view })),
    evaluation: proposals,
  },
  {
    base: parseDelegationQualification,
    qualification: qualify,
    view: answer,
    evaluation: ({ value, edge }) => JSON.stringify(parseDelegationEvaluationInput(value, edge)),
  },
  seed === undefined ? 'delegation-views.json' : undefined,
);
