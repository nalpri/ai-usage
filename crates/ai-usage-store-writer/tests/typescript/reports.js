/**
 * The served report on the TypeScript side: stores with Sessions of every kind, and the publication of what they hold.
 * Whatever is random here is the same again for the same seed.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const run = async (effect) => {
  const { runPromise } = await load('node_modules/effect/dist/Effect.js');
  return await runPromise(effect);
};

const LOCAL = { id: 'machine-one', label: 'Machine one' };
const PEER = { id: 'machine-two', label: 'ΣΑΣ, the other one' };
const HARNESSES = [
  ['Codex', 'codex', 'OpenAI'],
  ['Claude Code', 'claude', 'Anthropic'],
  ['OpenCode', 'opencode', 'zai (OC)'],
  ['OpenCode', 'opencode', '(OC)'],
  ['Cursor', 'cursor', 'Cursor'],
];
/** With a price and without one, in several forms that a report takes for one model. */
const MODELS = ['gpt-5.5', 'openai/gpt-5.5-high', 'claude-opus-4-8', 'claude-opus-4.8-thinking', 'o3', 'unknown', ''];
/** Texts that an order, a search or an escape can take for something else. */
const TEXTS = [
  '',
  ' ',
  'a "quoted" \\ name\n\t\u{1}\u{7F}',
  'ΣΑΣ ΟΔΟΣ',
  'e\u{301}te\u{301} — ＦＵＬＬ　ＷＩＤＴＨ',
  'été — FULL WIDTH',
  '😀 𐐀𐐨 \u{2028}\u{2029}',
  '\u{FEFF}İI\u{85}',
  'straße',
  'STRASSE',
  '100%_done',
  '(unknown)',
  'Machine one',
];
const WORDS = ['Fix', 'the', 'parser', 'Été', 'ai-usage', 'review', 'PR', '#12', 'naïve', '東京', 'v2.0'];
const FIRST_AT = Date.parse('2026-06-05T00:00:00.000Z');

const randomFrom = (seed) => {
  let state = seed;
  const random = () => {
    state += 1;
    return createHash('sha256').update(String(state)).digest().readUIntBE(0, 6) / 2 ** 48;
  };
  const below = (limit) => Math.floor(random() * limit);
  const pick = (values) => values[below(values.length)];
  const maybe = (likelihood, make) => (random() < likelihood ? make() : undefined);
  const several = (limit, make) => Array.from({ length: below(limit + 1) }, make);
  return { below, maybe, pick, random, several };
};

/** Without the members that have no value, as a collector writes them. */
const present = (value) => Object.fromEntries(Object.entries(value).filter(([, member]) => member !== undefined));

const sessionsOf = async ({ change, count, durations, origins, seed, trees }) => {
  const { normalizeUsageRow } = await load('packages/report-core/src/usage-row.ts');
  const { below, maybe, pick, random, several } = randomFrom(seed);
  const counter = () => (random() < 0.2 ? 0 : below(10 ** (1 + below(9))));
  const tokens = () => ({ cr: counter(), cw: counter(), in: counter(), out: counter() });
  const text = () => (random() < 0.2 ? pick(TEXTS) : Array.from({ length: 1 + below(4) }, () => pick(WORDS)).join(' '));
  const segment = () => {
    const used = tokens();
    return {
      costApprox: pick([0, 0.1, 1e-7, 12.345_678_9, 1 / 3, random() * 100]),
      costKnown: random() < 0.7,
      model: pick(MODELS) || 'unnamed',
      tokCr: used.cr,
      tokCw: used.cw,
      tokIn: used.in,
      tokOut: used.out,
    };
  };
  // Some Sessions name a parent that is not there, and some are started by one of another harness.
  const sessionId = () => `session-${below(Math.ceil(count * 1.1))}`;
  const paths = [...trees, '/work/É', '/work/a/.claude/worktrees/x', '/work/a', '', null];
  return Array.from({ length: count }, (_, index) => {
    const [harness, harnessKey, provider] = pick(HARNESSES);
    const start = maybe(0.95, () => new Date(FIRST_AT + below(150 * 24 * 60) * 60_000 + below(3) * 500)) ?? null;
    const origin = maybe(0.6, () => pick(origins));
    const hasNothing = random() < 0.05;
    const row = normalizeUsageRow(
      present({
        ambiguous: maybe(0.1, () => random() < 0.5),
        calls: counter(),
        cost:
          random() < 0.5
            ? { _tag: 'ApproximateApiCost' }
            : { _tag: 'ActualCost', amount: pick([null, 0, 0.1, random() * 10]) },
        costQuota: maybe(0.2, () => pick([null, 0, random()])),
        date: start,
        durationMs: maybe(0.4, () => pick(durations)),
        endDate: start && random() < 0.8 ? new Date(start.getTime() + below(9_000_000)) : null,
        harness,
        linesAdded: maybe(0.5, () => pick([null, 0, below(500)])),
        linesDeleted: maybe(0.5, () => pick([null, 0, below(500)])),
        model: pick(MODELS),
        modelSegments: hasNothing ? undefined : maybe(0.4, () => Array.from({ length: 1 + below(4) }, segment)),
        models: maybe(0.4, () => several(3, () => pick(MODELS))),
        name: text(),
        origin,
        originProvenance:
          origin === undefined ? pick(['origin-unsupported', 'origin-absent', 'origin-degraded']) : undefined,
        partial: maybe(0.1, () => random() < 0.5),
        project: maybe(0.9, () => pick([...TEXTS, 'a', 'b', 'main', 'tree'])),
        provider,
        subagent: maybe(0.2, () => random() < 0.5),
        titleSource: maybe(0.7, () => pick(['ai', 'first-prompt', 'agent-role', 'id'])),
        tokens: hasNothing ? { cr: 0, cw: 0, in: 0, out: 0 } : tokens(),
        tools: maybe(0.7, counter),
        turns: maybe(0.7, counter),
        usageUnavailable: maybe(hasNothing ? 0.5 : 0.02, () => random() < 0.8),
        ...change,
      }),
    );
    const source = present({
      artifactPath: maybe(0.3, () => pick(paths)),
      delegatedSessions: maybe(0.1, () => [{ harness: 'codex', sourceSessionId: sessionId() }]),
      harnessKey,
      launchMode: maybe(0.2, () => pick(['exec', 'interactive'])),
      parentSourceSessionId: maybe(0.4, () => pick([null, sessionId(), sessionId()])),
      rootSourceSessionId: maybe(0.2, () => pick([null, sessionId()])),
      sourcePath: maybe(0.8, () => pick(paths)),
      sourceSessionId: random() < 0.95 ? `session-${index}` : null,
      vcs: maybe(0.2, () => ({ branch: pick(['main', 'feat/x']), repositories: ['owner/name'] })),
    });
    const saved = maybe(0.2, () => ({
      rtkCommandCount: 1 + below(9),
      rtkInputTokens: 1000 + below(9000),
      rtkOutputTokens: below(900),
      rtkSavedTokens: 1 + below(900),
    }));
    return { ...row, ...saved, source };
  });
};

const desktopSession = (index, change) => ({
  accountDirectory: 'account-a',
  archived: false,
  branch: 'main',
  cliSessionId: `session-${index}`,
  completedTurns: 3,
  createdAt: '2026-10-19T08:00:00.000Z',
  cwd: '/work/a',
  declaredPullRequests: [],
  desktopSessionId: `local_${index}`,
  effort: 'high',
  fileModifiedAt: '2026-10-20T09:00:00.000Z',
  filePath: `.config/Claude/claude-code-sessions/account-a/org-a/local_${index}.json`,
  format: 'claude-desktop-session-v1',
  lastActivityAt: '2026-10-20T09:00:00.000Z',
  lastTurnReport: null,
  machineId: LOCAL.id,
  model: 'claude-fixture',
  observedAt: '2026-10-20T09:05:00.000Z',
  openSuggestions: [],
  organizationDirectory: 'org-a',
  originCwd: '/work/a',
  priorCliSessionIds: [],
  resolvedSuggestions: {},
  sideSessionNotes: [],
  sourceBranch: 'main',
  spawnedFrom: null,
  title: `Desktop title ${index}`,
  titleSource: 'auto',
  turnSummary: null,
  unsupportedReason: null,
  worktreePath: null,
  wrapUpDescription: null,
  writtenBranches: [],
  ...change,
});

/**
 * Fills a store: the Sessions of this machine and of another one, their titles, and readings of quotas. A store without
 * the Session that one of a `classifier` belongs to cannot be published, so a large one is better filled without them.
 * Every Session has the members of `change`.
 */
export const fill = async ({
  change = {},
  count,
  dbPath,
  durations = [null, 0, 1234, 86_400_000],
  origins = ['human', 'subagent', 'classifier'],
  readings,
  seed,
  trees,
}) => {
  const store = await load('packages/usage-store/src/testing.ts');
  const { createUsageMergeBundle, isSerializedMergeRow, toSerializedMergeRow } = await load(
    'packages/report-core/src/merge-bundle.ts',
  );
  const importedAt = new Date('2026-11-02T10:00:00.000Z');
  await run(store.initializeUsageStore({ dbPath }));
  await run(store.updateUsageMachineLabel({ dbPath, machine: LOCAL, updatedAt: importedAt }));
  const isStorable = (row) => isSerializedMergeRow(toSerializedMergeRow(row, LOCAL, 'active'));
  const local = (await sessionsOf({ change, count, durations, origins, seed, trees })).filter(isStorable);
  for (let start = 0; start < local.length; start += 1000) {
    const rows = local.slice(start, start + 1000);
    await run(store.importLocalRows({ dbPath, importedAt, machine: LOCAL, rows }));
  }
  const peerRows = (
    await sessionsOf({ change, count: Math.ceil(count / 4), durations, origins, seed: seed + 1_000_000_000, trees })
  ).filter(isStorable);
  const bundle = createUsageMergeBundle({ generatedAt: importedAt, machine: PEER, rows: peerRows });
  await run(store.importPeerMergeBundle({ bundle, dbPath, importedAt, localMachineId: LOCAL.id }));
  const observations = Array.from({ length: Math.ceil(Math.min(count, 1000) / 3) }, (_, index) =>
    desktopSession(index * 2, {
      cliSessionId: index % 11 === 0 ? null : `session-${index * 2}`,
      lastActivityAt: index % 13 === 0 ? null : `2026-10-20T0${index % 9}:00:00.000Z`,
      priorCliSessionIds: [`session-${index * 2 + 1}`, `session-${index}`],
      title: index % 7 === 0 ? ` ${'😀'.repeat(140)}` : `Desktop title ${index % 5}`,
    }),
  );
  const completeness = {
    filesParsed: observations.length,
    filesSeen: observations.length,
    rejected: 0,
    truncated: false,
    unsupported: 0,
  };
  await run(
    store.importClaudeDesktopSessions({
      collectedAt: importedAt,
      completeness,
      dbPath,
      machineId: LOCAL.id,
      observations,
    }),
  );
  await run(store.importProviderQuotaBatch({ checkpointUpdates: [], dbPath, importedAt, items: readings }));
  return { desktop: observations.length, local: local.length, peer: peerRows.length };
};

/** Publishes what a store holds, as the engine does. */
export const publish = async ({ dbPath, home, installation }) => {
  let retention = null;
  const { createDurableReportPublisher } = await load('packages/usage-engine-runtime/src/live.ts');
  const { createLocalHistoryStorage } = await load('packages/local-machine/src/local-history.ts');
  const publisher = createDurableReportPublisher({
    configCwd: installation,
    dbPath,
    machine: LOCAL,
    reportRetentionFailure: (cause) => {
      retention = cause.message;
    },
    storage: createLocalHistoryStorage(home),
  });
  const started = performance.now();
  let publication;
  try {
    publication = await publisher.publish();
  } catch (error) {
    return { failure: error.message };
  }
  return { ...publication, retention, elapsedMs: performance.now() - started, maxRss: process.resourceUsage().maxRSS };
};
