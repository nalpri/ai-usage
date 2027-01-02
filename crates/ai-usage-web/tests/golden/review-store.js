/**
 * The store that `work-routing.js` asks about, as the TypeScript application writes it: the Sessions of three clients,
 * reviews and delegations of each state, what was seen of the clients, and their limits. Synthetic data only.
 */
import path from 'node:path';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const [store, writer, { parseClaudeDesktopSessionObservation }, { assembleReport }, { runPromise }] = await Promise.all(
  [
    load('packages/usage-store/src/testing.ts'),
    load('packages/usage-store/src/writer.ts'),
    load('packages/report-core/src/work-attention.ts'),
    load('packages/report-data/src/report-assembly.ts'),
    load('node_modules/effect/dist/Effect.js'),
  ],
);

export const NOW = Date.UTC(2026, 6, 15, 12);
/** So many minutes from then. */
export const at = (minutes) => new Date(NOW + minutes * 60_000).toISOString();

export const HERE = { id: 'desk', label: 'The desk' };
const ELSEWHERE = 'laptop';
const CHECKOUT = '/fixture/shop';
const ACTION = 'read-only-review';
export const FINGERPRINTS = ['0123456789abcdef', 'fedcba9876543210'];
const sha = (digit) => digit.repeat(40);
/** An identity by its number. */
export const uuid = (number) => `10000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const long = (units) => 'é'.repeat(units);

/** An account that its owner lets review, with another model beside its first one. */
export const declaration = (change = {}) => ({
  accountFingerprint: FINGERPRINTS[0],
  accountScope: 'work',
  alternateModels: ['claude-small'],
  authorization: 'allowed',
  capabilities: [ACTION],
  declaredAt: at(-600),
  effort: 'high',
  harness: 'claude-code',
  machineId: HERE.id,
  model: 'claude-large',
  quality: 'review-capable',
  subscription: 'verified',
  targets: [{ kind: 'any-local-session' }],
  ...change,
});
const CANDIDATE = 'declared:["desk","claude-code","work"]';

/** The registry of Claude Desktop. One transcript is in two of its sessions. */
const DESKTOP = [
  { cliSessionId: 'cwd', cwd: CHECKOUT },
  { cliSessionId: 'worktree', cwd: '/elsewhere', worktreePath: `${CHECKOUT}/.worktrees/one` },
  { cliSessionId: 'twice', cwd: '/elsewhere/older', desktopSessionId: 'local_older', lastActivityAt: at(-90) },
  { cliSessionId: 'twice', cwd: `${CHECKOUT}/newer`, desktopSessionId: 'local_newer', lastActivityAt: at(-30) },
  { cliSessionId: 'beside', cwd: `${CHECKOUT}-beside` },
  // No checkout can be told from where this one worked.
  { cliSessionId: 'nowhere', cwd: 'shop' },
].map((session) => ({
  accountDirectory: 'account',
  archived: false,
  createdAt: at(-120),
  desktopSessionId: `local_${session.cliSessionId}`,
  fileModifiedAt: at(-30),
  filePath: `fixture/${session.desktopSessionId ?? session.cliSessionId}.json`,
  format: 'claude-desktop-session-v1',
  lastActivityAt: at(-30),
  machineId: HERE.id,
  observedAt: at(-1),
  organizationDirectory: 'organization',
  title: `Session ${session.cliSessionId}`,
  titleSource: 'auto',
  turnSummary: null,
  ...session,
}));

/** A Session of the report: what a client recorded, by its identity there. */
const served = (id, harnessKey, sourcePath) => ({
  calls: 1,
  costActual: 0,
  costApprox: 0,
  costKnown: true,
  date: new Date(at(-120)),
  durationMs: 600_000,
  endDate: new Date(at(-60)),
  harness: harnessKey,
  linesAdded: null,
  linesDeleted: null,
  model: 'fixture',
  name: `Session ${id}`,
  origin: 'human',
  project: 'shop',
  provider: 'fixture',
  source: { harnessKey, machineId: HERE.id, machineLabel: HERE.label, sourcePath, sourceSessionId: id },
  subagent: false,
  titleSource: 'first-prompt',
  tokCr: 0,
  tokCw: 0,
  tokIn: 10,
  tokOut: 5,
  tools: 0,
  turns: 1,
});
const SERVED = [
  served('cwd', 'claude', '/elsewhere/served'),
  served('served', 'codex', `${CHECKOUT}/served`),
  served('relative', 'codex', 'shop'),
  served('review-of-claude', 'claude', CHECKOUT),
  served('review-of-codex', 'codex', CHECKOUT),
];

const publishSessions = async (dbPath) => {
  const observations = DESKTOP.map(parseClaudeDesktopSessionObservation);
  if (observations.includes(null)) {
    throw new Error('A session of the registry is not one that the application reads.');
  }
  await runPromise(
    store.importClaudeDesktopSessions({
      collectedAt: new Date(at(-1)),
      completeness: {
        filesParsed: observations.length,
        filesSeen: observations.length,
        rejected: 0,
        truncated: false,
        unsupported: 0,
      },
      dbPath,
      machineId: HERE.id,
      observations,
    }),
  );
  const { payload } = assembleReport({
    configuredProjectGroups: [],
    generatedAt: new Date(at(-1)),
    options: { limit: null, minTokens: 0, project: null, since: null, sort: 'date' },
    projectGroups: [],
    rows: SERVED,
    timeZone: 'America/New_York',
    warnings: [],
  });
  const { rows, tableRows: _table, ...support } = payload;
  await runPromise(
    store.publishServedReportRevision({
      assemble: () => ({
        configFingerprint: 'c'.repeat(64),
        generatedAt: at(-1),
        projectAliases: [],
        projectGroupConfigs: [],
        rows,
        sourceAuthorities: rows.map(() => 'local-observed'),
        support,
      }),
      dbPath,
      now: NOW,
      revision: uuid(1),
      ttlMs: 300_000,
    }),
  );
};

const FILES = [
  { additions: 3, coverage: 'complete', deletions: 1, path: 'src/total.ts', previousPath: null, status: 'modified' },
  {
    additions: 0,
    coverage: 'partial',
    deletions: 0,
    path: 'src/new.ts',
    previousPath: 'src/old.ts',
    status: 'renamed',
  },
];
const SCOPE = {
  base: 'first-parent',
  baseSha: sha('a'),
  fileCount: 2,
  files: FILES,
  headSha: sha('b'),
  includedBytes: 100,
  includedLines: 10,
  kind: 'commit',
  parentCount: 1,
  patchBytes: 200,
  patchLines: 20,
  patchSha256: 'c'.repeat(64),
  repositoryPrefix: 'packages/shop/',
  subject: 'Count the total',
  truncated: true,
  workingTreeDirty: true,
};
const OF_CLAUDE = {
  cliVersion: '2.1.303 (Claude Code)',
  effort: null,
  managedSettings: 'absent',
  model: 'claude-small',
  safeMode: true,
  settingSources: [],
  tools: ['Read', 'Grep', 'Glob'],
};
const OF_CODEX = {
  accountFingerprint: FINGERPRINTS[1],
  approvalPolicy: 'never',
  cliVersion: '0.99.0',
  effort: 'high',
  externalTools: 'disabled',
  kind: 'codex-app-server',
  managedPolicy: 'inherited',
  model: 'gpt-large',
  networkAccess: false,
  sandbox: 'read-only',
};

const TARGET = {
  checkoutOrigin: 'desktop-cwd',
  checkoutPath: CHECKOUT,
  desktopSessionId: 'local_cwd',
  harness: 'claude',
  projectLabel: 'shop',
  sessionTitle: 'Session cwd',
  sourceSessionId: 'cwd',
};
/** So that each review has a change of its own to look at. */
let reviewed = 0;
const attempt = (attemptId, minutes, change = {}) => {
  reviewed += 1;
  return {
    attemptId,
    candidateId: `${CANDIDATE}:model:1:claude-small`,
    declaration: declaration(),
    executorHarness: 'claude-code',
    idempotencyKey: `key-of-${attemptId}`,
    launchSessionId: uuid(100 + reviewed),
    machineId: HERE.id,
    requestedAt: at(minutes),
    reservation: {
      baseSha: sha('a'),
      headSha: String(reviewed).padStart(40, '0'),
      maxConcurrent: 8,
      poolId: `pool-${reviewed}`,
    },
    state: 'requested',
    target: TARGET,
    ...change,
  };
};
const REFUSED = {
  candidateId: 'declared:nobody',
  declaration: null,
  failureReason: 'No declared account may review this Session.',
  launchSessionId: null,
  reservation: undefined,
  state: 'refused',
  target: {
    checkoutOrigin: null,
    checkoutPath: null,
    desktopSessionId: null,
    harness: 'codex',
    projectLabel: null,
    sessionTitle: null,
    sourceSessionId: 'nowhere',
  },
};
const ENDED = {
  durationMs: 61_000,
  exitCode: 0,
  guarantee: OF_CLAUDE,
  nativeSessionId: 'review-of-claude',
  numTurns: 3,
  pid: 4242,
  resultExcerpt: 'Two findings:\n\t1. It adds twice.\n\t2. « Été » is not counted.',
  resultKind: 'review',
  scope: SCOPE,
  state: 'finished',
  validations: ['bun test src/total.test.ts'],
};

/** The reviews that each engine leaves, and what became of them. The first two were lost by the one before. */
const reviews = async (dbPath) => {
  const request = (asked) => runPromise(writer.requestReviewAttempt({ attempt: asked, dbPath }));
  const change = (attemptId, minutes, patch) =>
    runPromise(writer.transitionReviewAttempt({ at: at(minutes), attemptId, dbPath, patch }));
  await request(attempt('lost-and-held', -50));
  await request(attempt('lost-and-released', -49));
  await change('lost-and-released', -48, { pid: 41, startedAt: at(-48), state: 'running' });
  await runPromise(
    writer.markReviewAttemptsLost({
      at: at(-47),
      dbPath,
      machineId: HERE.id,
      reason: () => 'The engine that started it is gone.',
    }),
  );
  await runPromise(
    writer.releaseReviewAttemptReservation({
      at: at(-46),
      attemptId: 'lost-and-released',
      dbPath,
      evidence: 'process-absent',
    }),
  );
  await request(attempt('finished', -45, { candidateId: CANDIDATE }));
  await change('finished', -44, { startedAt: at(-44), state: 'starting' });
  await change('finished', -43, { ...ENDED, endedAt: at(-43) });
  await request(
    attempt('finished-by-codex', -42, {
      candidateId: 'declared:["desk","codex","work"]',
      declaration: declaration({
        accountFingerprint: FINGERPRINTS[1],
        harness: 'codex',
        model: null,
        alternateModels: [],
      }),
      executorHarness: 'codex',
      target: { ...TARGET, checkoutOrigin: 'served-session', harness: 'codex', sourceSessionId: 'served' },
    }),
  );
  await change('finished-by-codex', -41, {
    ...ENDED,
    endedAt: at(-40),
    guarantee: OF_CODEX,
    nativeSessionId: 'review-of-codex',
    nativeTurnId: 'turn-1',
    scope: { ...SCOPE, base: 'range-base', kind: 'range', repositoryPrefix: '', subject: null },
    startedAt: at(-41),
  });
  await request(attempt('failed', -39, { declaration: declaration({ accountScope: 'another' }) }));
  await change('failed', -38, {
    endedAt: at(-28),
    failureReason: 'It took longer than ten minutes.',
    resultKind: 'timeout',
    startedAt: at(-38),
    state: 'failed',
    stopConfirmedAt: at(-28),
    stopRequestedAt: at(-29),
  });
  await request(attempt('refused', -27, REFUSED));
  await request(attempt('on-the-laptop', -26, { machineId: ELSEWHERE }));
  await request(attempt('requested', -5));
  await request(attempt('starting', -4));
  await change('starting', -3, { guarantee: OF_CLAUDE, scope: { ...SCOPE, files: [] }, state: 'starting' });
  await request(attempt('running', -2));
  await change('running', -1, {
    guarantee: OF_CLAUDE,
    nativeSessionId: 'not-collected-yet',
    pid: 42,
    scope: SCOPE,
    startedAt: at(-1),
    state: 'running',
  });
  for (let index = 0; index < 48; index += 1) {
    const target = { ...REFUSED.target, sourceSessionId: 'often' };
    await request(attempt(`refused-${index}`, -300 - index, { ...REFUSED, target }));
  }
};

const QUALIFICATION = {
  admissibleRouteIds: ['work-claude'],
  qualificationId: uuid(2),
  routes: [{ admissible: false, blockers: ['quota'], routeId: 'work-codex' }],
  schemaVersion: 1,
  versions: { catalogRevision: 'catalog', policyRevision: 'policy' },
};
const RESULT = {
  excerpt: 'It holds.',
  kind: 'review',
  review: {
    checks: ['read the patch'],
    coverage: { notReviewed: ['the tests'], reviewed: 'src/total.ts' },
    findings: [
      {
        detail: 'The first one is counted twice.',
        evidence: [{ line: 7, path: 'src/total.ts' }],
        severity: 'major',
        title: 'Counts twice',
      },
    ],
    limits: ['read only'],
    summary: 'One finding.',
  },
};
let handedOver = 0;
const job = (name, minutes, change = {}) => {
  handedOver += 1;
  const request = {
    action: ACTION,
    checkout: { path: CHECKOUT },
    constraints: ['Say nothing else.'],
    criteria: ['The total is right.'],
    objective: 'Look at the last commit.',
    schemaVersion: 1,
    scope: { commit: 'HEAD', kind: 'commit' },
    taskCategory: 'correctness',
  };
  return {
    accountScope: 'work',
    action: ACTION,
    checkoutPath: CHECKOUT,
    context: 'professional',
    effort: 'high',
    executorHarness: 'claude-code',
    idempotencyKey: `key-of-${name}`,
    jobId: JOBS[name],
    launchMarker: uuid(1000 + handedOver),
    machineId: HERE.id,
    modelRequested: 'claude-large',
    poolId: `delegated-${handedOver}`,
    qualification: QUALIFICATION,
    qualificationId: QUALIFICATION.qualificationId,
    request,
    requestDigest: 'd'.repeat(64),
    requestedAt: at(minutes),
    retryOf: null,
    routeId: 'work-claude',
    scope: {
      base: 'first-parent',
      baseRef: null,
      baseSha: sha('a'),
      commitCount: 1,
      headRef: 'HEAD',
      headSha: `d${String(handedOver).padStart(39, '0')}`,
      kind: 'commit',
    },
    selection: {
      kind: 'choice',
      qualificationId: QUALIFICATION.qualificationId,
      routeId: 'work-claude',
      selectorVersion: 'by-hand/1',
    },
    selectionDigest: 's'.repeat(64),
    state: 'requested',
    taskCategory: 'correctness',
    ...change,
  };
};
/** The delegations by what became of them, the ones of the last days first. */
export const JOBS = {
  finished: uuid(201),
  'by-codex': uuid(202),
  refused: uuid(203),
  running: uuid(204),
  requested: uuid(205),
  ...Object.fromEntries(Array.from({ length: 51 }, (_, index) => [`refused-${index}`, uuid(300 + index)])),
};
const NOT_LAUNCHED = {
  failureReason: 'No route may do this.',
  launchMarker: null,
  refusalReason: 'no-admissible-route',
  selection: null,
  selectionDigest: null,
  state: 'refused',
};

const delegations = async (dbPath) => {
  const limits = { maxAttempts: 5, maxConcurrent: 8 };
  const request = (asked) => runPromise(writer.requestDelegationJob({ dbPath, job: asked, limits }));
  const change = (name, minutes, patch) =>
    runPromise(writer.transitionDelegationJob({ at: at(minutes), dbPath, jobId: JOBS[name], patch }));
  const judge = (name, minutes, evaluation) =>
    runPromise(
      writer.recordDelegationEvaluation({
        dbPath,
        evaluation: {
          authorLabel: null,
          checks: [],
          evaluationId: uuid(400 - minutes),
          jobId: JOBS[name],
          note: null,
          recordedAt: at(minutes),
          ...evaluation,
        },
      }),
    );
  await request(job('finished', -30));
  await change('finished', -29, {
    guarantee: {
      cliVersion: OF_CLAUDE.cliVersion,
      controls: ['tools Read Grep Glob'],
      effort: 'high',
      harness: 'claude-code',
      limits: [],
      model: 'claude-large',
    },
    harnessVersion: OF_CLAUDE.cliVersion,
    nativeSessionId: 'review-of-claude',
    pid: 77,
    startedAt: at(-29),
    state: 'running',
  });
  await change('finished', -28, {
    endedAt: at(-28),
    exitCode: 0,
    modelResolved: 'claude-large-20260701',
    result: RESULT,
    state: 'finished',
    usage: { cachedInputTokens: 20, inputTokens: 100, outputTokens: 30, source: 'harness-reported' },
  });
  await judge('finished', -27, { author: 'automated-check', kind: 'verification', verdict: 'confirmed' });
  await judge('finished', -26, {
    author: 'calling-model',
    authorLabel: 'A client',
    checks: ['read the finding'],
    kind: 'verification',
    verdict: 'partially-confirmed',
  });
  await judge('finished', -25, {
    author: 'operator',
    authorLabel: 'web',
    kind: 'acceptance',
    note: 'Not wanted',
    verdict: 'rejected',
  });
  await request(job('by-codex', -24, { executorHarness: 'codex', modelRequested: 'gpt-large' }));
  await change('by-codex', -23, { nativeSessionId: 'review-of-codex', startedAt: at(-23), state: 'running' });
  await change('by-codex', -22, {
    endedAt: at(-22),
    failureReason: 'The client answered nothing.',
    modelResolved: 'gpt-large',
    result: { excerpt: null, kind: 'error', review: null },
    state: 'failed',
  });
  await request(job('refused', -21, NOT_LAUNCHED));
  await request(job('running', -3, { checkoutPath: `${CHECKOUT}/running` }));
  await change('running', -1, { nativeSessionId: 'review-of-claude', startedAt: at(-2), state: 'running' });
  await request(job('requested', -1, { checkoutPath: `${CHECKOUT}/requested`, machineId: ELSEWHERE }));
  // Older than each of the others, and asked for with as many models as an answer has, and two more.
  for (let index = 0; index < 51; index += 1) {
    const modelRequested = `model-${String(index).padStart(2, '0')}`;
    await request(job(`refused-${index}`, -300 - index, { ...NOT_LAUNCHED, modelRequested }));
  }
};

const seen = (harness, minutes, change = {}) => ({
  accountFingerprint: FINGERPRINTS[harness === 'codex' ? 1 : 0],
  authEvidence: 'the client says so',
  authMethod: 'claude.ai',
  authState: 'logged-in',
  binaryPath: `/fixture/bin/${harness}`,
  harness,
  machineId: HERE.id,
  observedAt: at(minutes),
  outcome: 'observed',
  version: '1.2.3',
  ...change,
});
const window = (id, usedPercent, change = {}) => ({
  blocked: usedPercent === 100,
  group: '5h',
  id,
  label: '5 hours',
  limitSeconds: 18_000,
  remainingPercent: 100 - usedPercent,
  resetsAt: at(90),
  scope: 'global',
  usedPercent,
  ...change,
});
const reading = (providerKey, minutes, windows, change = {}) => ({
  observation: {
    accountScope: 'work',
    machineId: HERE.id,
    machineLabel: HERE.label,
    observedAt: at(minutes),
    plan: 'pro',
    providerGeneratedAt: null,
    providerKey,
    providerLabel: providerKey,
    source: { confidence: 'authoritative', key: `${providerKey}-status`, mode: 'poll' },
    state: 'ok',
    windows,
    ...change,
  },
});

/** Writes all of it to a new store. */
export const writeReviewStore = async (dbPath) => {
  await runPromise(store.initializeUsageStore({ dbPath }));
  await runPromise(store.updateUsageMachineLabel({ dbPath, machine: HERE, updatedAt: new Date(at(-60)) }));
  await publishSessions(dbPath);
  await reviews(dbPath);
  await delegations(dbPath);
  await runPromise(
    writer.importExecutorObservations({
      dbPath,
      observations: [
        seen('claude-code', -300, { version: '1.2.2' }),
        seen('codex', -20, { accountFingerprint: null, authMethod: null, authState: 'unknown', outcome: 'timeout' }),
        seen('claude-code', -10),
        seen('codex', -6, { binaryPath: null, machineId: ELSEWHERE, version: long(256) }),
      ],
    }),
  );
  await runPromise(
    store.importProviderQuotaBatch({
      checkpointUpdates: [],
      dbPath,
      importedAt: new Date(NOW),
      items: [
        reading('claude', -5, [
          window('primary', 40.5),
          window('weekly', 81, { group: 'weekly', label: 'Weekly', limitSeconds: 604_800, resetsAt: at(3000) }),
          window('model:claude-large', 100, { label: 'claude-large', resetsAt: null, scope: 'model' }),
          window('model:other', 64, { label: 'other', scope: 'model' }),
        ]),
        reading('codex', -200, [window('primary', 10)]),
        reading('codex', -4, [window('primary', 99)], { machineId: ELSEWHERE, machineLabel: 'The laptop' }),
      ],
    }),
  );
};
