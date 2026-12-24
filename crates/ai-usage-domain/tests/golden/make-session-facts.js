/**
 * Writes `session-facts.json` from the TypeScript application: what it makes of synthetic Sessions.
 * `bun crates/ai-usage-domain/tests/golden/make-session-facts.js [seed] [Sessions] [file]`, where the last three are for
 * other Sessions than the ones that are kept.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';

/** The present of a Session without a date. */
const NOW = '2026-12-24T03:00:00.000Z';
const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...parts) {
    super(...(parts.length === 0 ? [NOW] : parts));
  }

  static now() {
    return RealDate.parse(NOW);
  }
};
const root = path.resolve(import.meta.dir, '../../../..');
const reference = async (name) => await import(path.join(root, 'packages', name));
const [seed = '163', count = '40', file = path.join(import.meta.dir, 'session-facts.json')] = process.argv.slice(2);
const size = Number(count);
const isWide = size > 1000;

const {
  normalizeUsageRow,
  usageRowApiPriceMeasurement,
  usageRowModelApiPriceMeasurements,
  usageRowModelContributions,
  withClaudeDesktopTitles,
  claudeDesktopTitleKey,
} = await reference('report-core/src/usage-row.ts');
const { deserializeMergeRow, isSerializedMergeRow, toSerializedMergeRow, usageContentHash } = await reference(
  'report-core/src/merge-bundle.ts',
);
const { modelGroupKey, parseModelIdentity } = await reference('report-core/src/model-identity.ts');
const { priceFor } = await reference('report-core/src/pricing.ts');
const {
  matchesProjectSourceSelector,
  normalizeProjectIdentity,
  projectLabelWithMachine,
  projectSourceId,
  projectSourceSelectorLabel,
} = await reference('report-core/src/project-group.ts');
const { providerStatusKeyForUsage, providerStatusScopeKey } = await reference('report-core/src/provider-status.ts');
const { serializeUsageRow } = await reference('report-core/src/report-data.ts');
const { normalizeSessionLineage } = await reference('report-core/src/session-lineage.ts');
const { buildSessionCampaignViews } = await reference('report-core/src/session-campaigns.ts');
const { compactSessionVcsBranchObservations, normalizeSessionVcsRepository, sessionVcsCommitUrl } = await reference(
  'report-core/src/session-vcs.ts',
);
const { buildCampaignChronology } = await reference('report-core/src/campaign-chronology.ts');
const { enrichSessionPresentationRow, sessionModelKeys, sessionSortFields, sortValueForSessionColumn } =
  await reference('report-core/src/session-presentation.ts');
const { parseReportTimeZone, zonedWeekdayHourForTimestamp } = await reference('report-core/src/time-zone.ts');
const { buildProjectProjection } = await reference('report-data/src/project-projection.ts');
const { prepareMergeRow } = await reference('usage-store/src/local-rows.ts');

/** The same numbers for the same seed. */
let state = Number(seed);
const random = () => {
  state = (state + 0x6d_2b_79_f5) % 0x1_00_00_00_00;
  const digest = createHash('sha256').update(String(state)).digest();
  return digest.readUIntBE(0, 6) / 2 ** 48;
};
const below = (limit) => Math.floor(random() * limit);
const pick = (values) => values[below(values.length)];
const chance = (likelihood) => random() < likelihood;
const maybe = (likelihood, make) => (chance(likelihood) ? make() : undefined);
const several = (limit, make) => Array.from({ length: below(limit + 1) }, make);
/** Without the members that have no value, as a collector writes them. */
const present = (value) => Object.fromEntries(Object.entries(value).filter(([, member]) => member !== undefined));

const pricingText = await Bun.file(path.join(root, 'packages/report-core/src/pricing.ts')).text();
/** Every name of the tables, whatever table it is in. */
const TABLE_NAMES = [...new Set([...pricingText.matchAll(/^ {2}'?([a-z][a-z0-9.-]+)'?: /gm)].map(([, name]) => name))];
const PREFIXES = ['openai/', 'opencode/', 'opencode-go/', 'openrouter/anthropic/', '/', ''];
const SUFFIXES = [
  '',
  '-fast',
  '-high',
  '-thinking',
  '-high-thinking',
  '-thinking-xhigh',
  '-preview',
  '-preview-06-05',
  '-2026-01-31',
  '-20260131',
  '-20260131-2026-01-31',
  '-free',
  '-max-medium',
  '-19990101',
];
const ODD_NAMES = [
  '',
  ' ',
  '/',
  'a/',
  '-fast',
  '-high-thinking',
  '-thinking-high',
  '-preview-06-05',
  'x-preview-6-05',
  'constructor',
  '__proto__',
  'toString',
  '(multi-model, unsegmented)',
  'İstanbul-FAST',
  '\u{FEFF}GPT-5.5\u{85}',
  'deepseek-chat',
  'deepseek/deepseek-reasoner-thinking',
  'unknown-model',
  '<synthetic>',
];
const modelName = () =>
  chance(0.1)
    ? pick(ODD_NAMES)
    : `${chance(0.3) ? pick(PREFIXES) : ''}${pick(TABLE_NAMES)}${chance(0.3) ? pick(SUFFIXES) : ''}`;
/** Around the days on which a price changes. */
const PRICE_DATES = [
  '2025-01-01T00:00:00.000Z',
  '2026-07-24T15:58:59.999Z',
  '2026-07-24T15:59:00.000Z',
  '2026-07-29T23:59:59.999Z',
  '2026-07-30T00:00:00.000Z',
  '2026-08-16T15:59:59.999Z',
  '2026-08-17T00:59:59.999Z',
  '2026-08-17T01:00:00.000Z',
  '2026-08-20T23:59:59.999Z',
  '2026-08-21T03:59:59.999Z',
  '2026-08-21T04:00:00.000Z',
  '2026-08-21T06:00:00.000Z',
  '2026-08-21T10:00:00.000Z',
  '2026-08-22T06:00:00.000Z',
  '2026-09-10T03:59:59.999Z',
  '2026-09-10T04:00:00.000Z',
  '2026-09-13T07:00:00.000Z',
  '2026-09-14T07:00:00.000Z',
  '2026-11-30T23:59:59.999Z',
  '2026-12-01T00:00:00.000Z',
  '2026-12-31T23:59:59.999Z',
  '2027-01-01T00:00:00.000Z',
  '2027-01-11T23:59:59.999Z',
  '2027-01-12T00:00:00.000Z',
];
const moment = () => {
  const base = Date.parse(pick(PRICE_DATES));
  // The years 1970, 5, -1 and 10000.
  const odd = [0, -62_000_000_000_000, -62_170_000_000_000, 253_402_300_800_000];
  return new Date(chance(0.02) ? pick(odd) : base + below(200_000_000) - 100_000_000);
};

const ODD_TEXTS = [
  '',
  ' ',
  'a "quoted" \\ name\n\t\u{1}\u{7F}',
  'ΣΑΣ ΟΔΟΣ',
  'e\u{301}te\u{301} — ＦＵＬＬ　ＷＩＤＴＨ',
  '😀 𐐀𐐨 \u{2028}\u{2029}',
  '\u{FEFF}İI\u{85}',
  '</script>',
  '1e21',
  '(unknown)',
  '⟨x⟩_y-z.w/ａ',
  'Machine one',
  'work Machine-One',
  'ß ŉ ǰ ﬁ',
];
const WORDS = ['Fix', 'the', 'parser', 'Été', 'ai-usage', 'review', 'PR', '#12', 'naïve', '東京', 'v2.0'];
const text = () => (chance(0.2) ? pick(ODD_TEXTS) : Array.from({ length: 1 + below(4) }, () => pick(WORDS)).join(' '));
const counter = () => (chance(0.3) ? 0 : below(10 ** (1 + below(12))));
const tokens = () => ({ in: counter(), out: counter(), cr: counter(), cw: counter() });
const amount = () => pick([0, 0.1, 1e-7, 12.345_678_9, 1 / 3, 1e21, random() * 100]);
const segment = () => {
  const counts = chance(0.2) ? { in: 0, out: 0, cr: 0, cw: 0 } : tokens();
  return {
    costApprox: amount(),
    costKnown: chance(0.7),
    model: modelName().trim() || 'unnamed',
    tokCr: counts.cr,
    tokCw: counts.cw,
    tokIn: counts.in,
    tokOut: counts.out,
  };
};
const segmentCount = () => (chance(0.04) ? pick([64, 65, 80]) : below(5));
const HARNESSES = [
  ['Codex', 'codex'],
  ['Claude Code', 'claude'],
  ['OpenCode', 'opencode'],
  ['Cursor', 'cursor'],
];
const PROVIDERS = [
  'OpenAI',
  'Anthropic',
  'zai (OC)',
  'x  (OC) \u{A0}',
  '(OC)',
  'a (OC) b',
  'Codex',
  'ΣΑΣ',
  'opencode-go (OC)',
];
const PATHS = ['/work/a', '/work/b c', '/work/É', '', '/work/a/.claude/worktrees/x'];
const REMOTES = ['https://github.com/owner/name.git', 'git@gitlab.com:group/part/name.git', 'https://git.test/a/Näme'];
const vcs = () => {
  const provenance = pick(['harness-recorded', 'local-derived']);
  const observedAt = '2026-09-10T04:00:00.000Z';
  const repository = maybe(0.8, () => normalizeSessionVcsRepository(pick(REMOTES), provenance)) ?? null;
  const names = several(3, () => ({ name: pick(['main', 'feat/x', 'été #1']), observedAt }));
  const { spans } = compactSessionVcsBranchObservations(names, provenance, repository);
  const hash = pick(['ab12', '0123456789abcdef0123456789abcdef01234567']);
  const commit = () => ({
    hash,
    observedAt: chance(0.5) ? observedAt : null,
    provenance,
    webUrl: repository ? sessionVcsCommitUrl(repository, hash) : null,
  });
  const number = 1 + below(400);
  const url = `https://github.com/owner/name/pull/${number}`;
  return {
    branches: spans,
    headCommit: maybe(0.6, commit) ?? null,
    partial: chance(0.3),
    pullRequests: maybe(0.4, () => [{ number, observedAt, repository: 'owner/name', url }]) ?? [],
    repository,
  };
};
const MACHINES = [
  { id: 'machine-1', label: 'Machine one' },
  { id: 'machine-2', label: 'ΣΑΣ' },
];
/** Some Sessions share an id, and some name a parent that is not there. */
const sessionId = () => `s${below(Math.ceil(Math.min(size, 200) * 1.2))}`;

const caseOf = () => {
  const [harness, harnessKey] = pick(HARNESSES);
  const start = maybe(0.9, moment) ?? null;
  const end =
    start && chance(0.9) ? new Date(start.getTime() + below(9_000_000) - 100_000) : (maybe(0.2, moment) ?? null);
  const model = modelName();
  const origin = maybe(0.6, () => pick(['human', 'subagent', 'classifier']));
  const id = maybe(0.85, sessionId) ?? null;
  const input = present({
    ambiguous: maybe(0.1, () => chance(0.5)),
    calls: counter(),
    cost: chance(0.5) ? { _tag: 'ApproximateApiCost' } : { _tag: 'ActualCost', amount: chance(0.5) ? null : amount() },
    costApprox: maybe(0.2, amount),
    costKnown: maybe(0.2, () => chance(0.5)),
    costQuota: maybe(0.2, () => (chance(0.5) ? null : amount())),
    date: start,
    durationMs: maybe(0.4, () => pick([null, -1, 0, 1234, 0.5, 86_400_000])),
    endDate: end,
    harness,
    linesAdded: maybe(0.5, () => pick([null, 0, 12])),
    linesDeleted: maybe(0.5, () => pick([null, 0, 7])),
    model,
    modelSegments: maybe(0.5, () => Array.from({ length: segmentCount() }, segment)),
    models: maybe(0.4, () => [...several(2, () => model), ...several(3, modelName)]),
    name: text(),
    origin,
    originProvenance:
      origin === undefined ? pick(['origin-unsupported', 'origin-absent', 'origin-degraded', undefined]) : undefined,
    partial: maybe(0.1, () => chance(0.5)),
    pricingModel: maybe(0.1, modelName),
    project: maybe(0.9, text),
    provider: pick(PROVIDERS),
    subagent: maybe(0.2, () => chance(0.5)),
    titleSource: maybe(0.7, () => pick(['ai', 'first-prompt', 'agent-role', 'id'])),
    tokens: tokens(),
    tools: maybe(0.7, counter),
    turns: maybe(0.7, counter),
    usageUnavailable: maybe(0.1, () => chance(0.5)),
  });
  const source = present({
    harnessKey,
    launchMode: maybe(0.2, () => pick(['exec', 'interactive'])),
    sourceSessionId: id,
    delegatedSessions: maybe(0.1, () => several(2, () => ({ harness: 'codex', sourceSessionId: sessionId() }))),
    parentSourceSessionId: maybe(0.5, () => (chance(0.3) ? null : sessionId())),
    rootSourceSessionId: maybe(0.3, () => (chance(0.3) ? null : sessionId())),
    sourcePath: maybe(0.7, () => (chance(0.1) ? null : pick(PATHS))),
    artifactPath: maybe(0.3, () => (chance(0.1) ? null : pick(PATHS))),
    vcs: maybe(0.2, vcs),
  });
  const saved = maybe(0.2, () => ({
    rtkCommandCount: counter(),
    rtkInputTokens: counter(),
    rtkOutputTokens: counter(),
    rtkSavedTokens: counter(),
  }));
  return {
    input,
    source,
    machine: pick(MACHINES),
    status: pick(['active', 'active', 'superseded', 'deleted']),
    rtk: saved,
    desktopTitle: maybe(0.3, () => (chance(0.3) ? ` ${'😀'.repeat(200)}` : text())),
    project: {
      name: chance(0.1) ? '' : text(),
      groupId: `group:${below(9)}`,
      sourceId: `machine-1|${pick(PATHS)}`,
      raw: text(),
    },
  };
};

const digest = (value) => createHash('sha256').update(value).digest('hex');
const storedCase = (made) => {
  const row = { ...normalizeUsageRow(made.input), source: made.source };
  const stored = prepareMergeRow(toSerializedMergeRow(row, made.machine, made.status)).row;
  return isSerializedMergeRow(stored) ? { ...made, stored } : null;
};
/** Two variants of one model of which one has no price, so that only a part of its tokens is unpriced. */
const variants = () => {
  const { input, ...made } = caseOf();
  const variant = (model, costKnown, tokIn) => ({
    costApprox: 1.5,
    costKnown,
    model,
    tokCr: 1,
    tokCw: 2,
    tokIn,
    tokOut: 4,
  });
  const modelSegments = [
    variant('gpt-5.5-high', false, 10),
    variant('openai/gpt-5.5', true, 1000),
    variant('o3', true, 7),
  ];
  return { ...made, input: { ...input, modelSegments } };
};
/** More models than a row holds, and most of the work is the last one's. Some of it was not told apart to begin with. */
const crowd = () => {
  const { input, ...made } = caseOf();
  const modelSegments = Array.from({ length: 66 }, (_, index) => ({
    ...segment(),
    model: index === 3 ? '(multi-model, unsegmented)' : `m${index}`,
  }));
  return { ...made, input: { ...input, model: 'm65', modelSegments } };
};
/** A Session during which the price of its model changes, from a provider whose name ends with what is no blank. */
const crossing = () => {
  const { input, ...made } = caseOf();
  const { costApprox: _costApprox, costKnown: _costKnown, modelSegments: _modelSegments, ...rest } = input;
  const [date, endDate] = [new Date('2026-07-29T23:00:00.000Z'), new Date('2026-07-30T01:00:00.000Z')];
  const counts = { in: 1_000_000, out: 1_000_000, cr: 0, cw: 0 };
  const prices = (name) => [date, endDate].map((at) => JSON.stringify(priceFor(name, { at })));
  const model = TABLE_NAMES.find((name) => new Set(prices(name)).size === 2);
  if (!model) {
    throw new Error('No price changes on that day');
  }
  const cost = { _tag: 'ApproximateApiCost' };
  return {
    ...made,
    input: { ...rest, cost, date, endDate, model, pricingModel: model, provider: 'x (OC)\u{85}', tokens: counts },
  };
};
/** The Desktop application knows a Session by its id, so it has no title for one without. */
const nameless = () => {
  const { input, source, ...made } = caseOf();
  return {
    ...made,
    desktopTitle: 'A title',
    input: { ...input, titleSource: 'id' },
    source: { ...source, harnessKey: 'claude', sourceSessionId: null },
  };
};
const FIRST = [variants, crowd, crossing, nameless];
const cases = [];
while (cases.length < size) {
  const made = storedCase((FIRST[cases.length] ?? caseOf)());
  if (made) {
    cases.push(made);
  }
}

if (!cases.some(({ stored }) => stored.source.vcs)) {
  throw new Error('No Session has a source control context');
}

/** What `updateUsageMachineLabel` and `retireDeclaredRows` of the store make of a row. */
const rewritten = (stored, change) => {
  const { contentHash: _contentHash, ...content } = { ...stored, ...change };
  return JSON.stringify({ ...content, contentHash: usageContentHash(content) });
};
const relabeled = (stored, machineLabel = 'Machine “two”') => {
  const { contentHash: _contentHash, ...content } = stored;
  const change = { source: { ...stored.source, machineLabel } };
  return {
    digest: digest(rewritten(stored, change)),
    activeBefore: usageContentHash({ ...content, status: 'active' }),
    activeAfter: usageContentHash({ ...content, ...change, status: 'active' }),
    deletedToo: digest(rewritten(JSON.parse(rewritten(stored, change)), { status: 'deleted' })),
  };
};

const served = normalizeSessionLineage(
  cases.map(({ desktopTitle, project, rtk, stored }) => {
    const { machineId, sourceSessionId } = stored.source;
    const titles = new Map(desktopTitle ? [[claudeDesktopTitleKey(machineId, sourceSessionId), desktopTitle]] : []);
    const [titled] = withClaudeDesktopTitles([{ ...deserializeMergeRow(stored), ...rtk }], titles);
    return {
      ...titled,
      project: project.name,
      projectGroupId: project.groupId,
      projectSourceId: project.sourceId,
      rawProject: project.raw,
    };
  }),
).map(serializeUsageRow);
const presented = served.map(enrichSessionPresentationRow);
const price = ({ knownCost, state: priceState, unpricedFreshTokens }) => [knownCost, priceState, unpricedFreshTokens];
/** What the row has at least before it is presented. */
const start = (row, whole) => {
  const before = JSON.stringify(row);
  if (!whole.startsWith(before.slice(0, -1))) {
    throw new Error('A presented row does not begin with the served one');
  }
  return before.length;
};
const sessions = cases.map(({ stored, ...made }, index) => {
  const row = JSON.stringify(presented[index]);
  return {
    ...made,
    stored: JSON.stringify(stored),
    relabeled: relabeled(stored),
    presented: row,
    servedUnits: start(served[index], row),
    apiPrice: price(usageRowApiPriceMeasurement(served[index])),
    contributions: usageRowModelContributions(served[index]).map(
      ({ key, model, costApprox, costKnown, tokIn, tokOut, tokCr, tokCw }) => [
        key,
        price(usageRowModelApiPriceMeasurements(served[index]).get(key)),
        { costApprox, costKnown, model, tokCr, tokCw, tokIn, tokOut },
      ],
    ),
    modelKeys: sessionModelKeys(served[index]),
    sorts: sessionSortFields.map((field) => {
      const value = sortValueForSessionColumn(presented[index], field);
      return value === Number.NEGATIVE_INFINITY ? null : value;
    }),
  };
});

/** Campaigns as they are grouped, whatever says the roots. */
const campaignsOf = (rows) => {
  try {
    return buildSessionCampaignViews(rows, rows).map(({ allRows, campaignKey, root: head }) => ({
      key: campaignKey,
      root: rows.indexOf(head),
      members: allRows.map((row) => rows.indexOf(row)),
      chronology: buildCampaignChronology(allRows),
    }));
  } catch (error) {
    return error.message;
  }
};
const familyOf = () =>
  Array.from({ length: 1 + below(6) }, (_, index) => ({
    ...presented[0],
    ...present({ origin: maybe(0.2, () => 'classifier') }),
    date: maybe(0.8, () => moment().toISOString()) ?? null,
    endDate: maybe(0.8, () => moment().toISOString()) ?? null,
    rowId: `row-${index}`,
    source: {
      harnessKey: pick(['codex', 'codex', 'claude']),
      ...present({ machineId: maybe(0.8, () => 'machine-1') }),
      sourceSessionId: chance(0.1) ? '' : (maybe(0.8, () => `s${below(4)}`) ?? null),
      rootSourceSessionId: maybe(0.8, () => pick(['s0', 's1', 'row-0', 'gone'])) ?? null,
    },
  }));
/** A Session of no length counts as one that is dated. */
const instantFamily = () => {
  const at = '2026-09-10T04:00:00.000Z';
  const [alone] = familyOf();
  const source = { harnessKey: 'codex', sourceSessionId: 's0', rootSourceSessionId: 's0' };
  return [{ ...alone, date: at, endDate: at, source }];
};
/** The root has an empty id, so that only its row says that it is the one. */
const namelessRoot = () => {
  const [one] = familyOf();
  const source = { harnessKey: 'codex', rootSourceSessionId: 'row-1' };
  return ['s0', ''].map((sourceSessionId, index) => ({
    ...one,
    origin: 'human',
    rowId: `row-${index}`,
    source: { ...source, sourceSessionId },
  }));
};
const families = [instantFamily(), namelessRoot(), ...Array.from({ length: isWide ? 3000 : 40 }, familyOf)].map(
  (rows) => ({
    rows: rows.map(({ date, endDate, origin, rowId, source }) => ({
      date,
      endDate,
      rowId,
      ...source,
      isClassifier: origin === 'classifier',
    })),
    expected: campaignsOf(rows),
  }),
);

/** Sessions that name each other, themselves or nobody. */
const rooted = (sources) => {
  const roots = normalizeSessionLineage(sources.map((source) => ({ source }))).map(
    ({ source }) => source.rootSourceSessionId,
  );
  return [sources, roots];
};
/** A parent that is an empty text hides the root that is declared beside it. */
const emptyParent = [
  { harnessKey: 'codex', sourceSessionId: 's0', parentSourceSessionId: '', rootSourceSessionId: 's1' },
  { harnessKey: 'codex', sourceSessionId: 's1' },
];
const familyTree = () => {
  const relative = () => maybe(0.6, () => pick(['s0', 's1', 's2', 's3', 'gone', '', null]));
  const sources = Array.from({ length: 2 + below(5) }, () => {
    const id = pick(['s0', 's1', 's2', 's3', '', null]);
    return present({
      harnessKey: chance(0.9) ? 'codex' : 'claude',
      sourceSessionId: id,
      parentSourceSessionId: relative(),
      rootSourceSessionId: chance(0.4) ? id : relative(),
      machineId: chance(0.9) ? 'machine-1' : 'machine-2',
    });
  });
  return rooted(sources);
};
const lineages = [rooted(emptyParent), ...Array.from({ length: isWide ? 5000 : 60 }, familyTree)];

const names = [...ODD_NAMES, ...TABLE_NAMES, ...Array.from({ length: isWide ? 3000 : 60 }, modelName)];
const models = names.map((name) => {
  const { baseId, canonicalId, providerPrefix } = parseModelIdentity(name);
  if (modelGroupKey(name) !== baseId) {
    throw new Error(name);
  }
  const prices = PRICE_DATES.map((at) => {
    const { known, rates } = priceFor(name, { at: new Date(at) });
    return known ? [rates.in, rates.out, rates.cr, rates.cw] : null;
  });
  // The first date at which each price holds.
  const changes = prices.flatMap((rates, index) =>
    index > 0 && JSON.stringify(rates) === JSON.stringify(prices[index - 1]) ? [] : [[index, rates]],
  );
  return [name, baseId, canonicalId, providerPrefix, changes];
});

const projectName = () =>
  chance(0.5)
    ? text()
    : `${text()}${pick([' ', '-', ' — ', ''])}${pick(['Machine one', 'machine_ONE', 'one', 'ＭＡＣＨＩＮＥ one'])}`;
const labels = Array.from({ length: isWide ? 3000 : 60 }, () => {
  const [project, machine, sourcePath] = [
    projectName(),
    pick(['Machine one', ' ', '', '—', 'ONE', text()]),
    pick(PATHS),
  ];
  return {
    project,
    machine,
    sourcePath,
    identity: normalizeProjectIdentity(project),
    label: projectLabelWithMachine(project, machine),
    sourceId: projectSourceId({ machineId: machine, project, sourcePath }),
  };
});
/** Every character that is no plain letter to a project name. */
const characters = isWide
  ? Array.from({ length: 0x11_00_00 }, (_, code) => code)
      .filter((code) => code < 0xd8_00 || code > 0xdf_ff)
      .map((code) => normalizeProjectIdentity(`a${String.fromCodePoint(code)}b`))
  : [];

const selectorMember = (values) => maybe(0.4, () => pick(values));
const selectors = Array.from({ length: isWide ? 3000 : 40 }, () => {
  const source = {
    gitRemote: pick(['', 'owner/name']),
    machineId: pick(['machine-1', 'machine-2']),
    project: pick(['App', 'ΣΑΣ', 'İ', '']),
    sourcePath: pick(PATHS),
  };
  const selector = present({
    gitRemote: selectorMember(['', 'owner/name', 'Owner/name']),
    machineId: selectorMember(['machine-1', 'MACHINE-1']),
    project: selectorMember(['app', 'σας', 'i\u{307}', '']),
    sourcePath: selectorMember(PATHS),
  });
  return {
    source,
    selector,
    matches: matchesProjectSourceSelector(source, selector),
    label: projectSourceSelectorLabel(selector),
  };
});

const PIECES = [
  '*',
  '*',
  'a',
  'B',
  '/',
  '//',
  '.',
  '..',
  '/./',
  'É',
  'ß',
  'ſ',
  's',
  'K',
  'K',
  '𐐀',
  '𐐨',
  'ǆ',
  'ǅ',
  '\n',
  '?',
  '+',
  '(',
  'σ',
  'ς',
  'ŉ',
  ' ',
];
const pieces = (limit) => several(limit, () => pick(PIECES)).join('');
/** What an alias takes in, asked of a report with one Session. */
const aliasTakes = (pattern, project) => {
  const row = {
    ...deserializeMergeRow(cases[0].stored),
    project,
    source: { harnessKey: 'codex', machineId: 'machine-1', sourceSessionId: 's' },
  };
  const projection = buildProjectProjection(
    [{ authority: 'portable-opaque', row }],
    [],
    [{ match: [pattern], name: 'alias' }],
  );
  return projection.rows[0].project === 'alias';
};
const aliasOf = () => {
  const pattern = pieces(5);
  // Half of them are made to fit, with another case.
  const made = pattern.replaceAll('*', () => pieces(2).replaceAll('*', 'x'));
  const inOtherCase = chance(0.5) ? made.toUpperCase() : made.toLowerCase();
  const project = chance(0.6) ? inOtherCase : pieces(5).replaceAll('*', 'y');
  return project === '' ? null : [pattern, project, aliasTakes(pattern, project)];
};
const aliases = [
  ['/work/*', '/work/a/b', aliasTakes('/work/*', '/work/a/b')],
  ['/work/*', '/work/', aliasTakes('/work/*', '/work/')],
  ['/Work/../work//a/', '/work/a/', aliasTakes('/Work/../work//a/', '/work/a/')],
  ...Array.from({ length: isWide ? 20_000 : 120 }, aliasOf).filter((alias) => alias !== null),
];

/** Bun has its own time zone database, and the host may have a later one. These are zones whose rules last. */
const ZONES = [
  'UTC',
  'utc',
  'Etc/UTC',
  'GMT',
  'Europe/Paris',
  'europe/paris',
  'America/New_York',
  'US/Eastern',
  'Asia/Kolkata',
  'Asia/Calcutta',
  'Asia/Kathmandu',
  'Australia/Lord_Howe',
  'Pacific/Apia',
  'Pacific/Kiritimati',
  'America/St_Johns',
  'EST5EDT',
  'Etc/GMT+12',
  '+01',
  '+0100',
  '-01:30',
  '-00:00',
  '+23:59',
  '+24:00',
  '+1',
  '+01:0',
  '+01:60',
  '+01:00:00',
  '',
  ' UTC',
  'UTC\n',
  'Z',
  'PST',
  'Nowhere/City',
  'Etc/Unknown',
  'Factory',
  'posixrules',
  'localtime',
  '../UTC',
  'Europe',
  'posix/UTC',
  'right/UTC',
];
const INSTANTS = [
  0,
  -1,
  Date.parse('2026-03-29T00:59:59.999Z'),
  Date.parse('2026-03-29T01:00:00.000Z'),
  Date.parse('2026-10-25T01:00:00.000Z'),
  Date.parse('2026-12-24T23:30:00.000Z'),
  Date.parse('1900-01-01T00:00:00.000Z'),
  Date.parse('2600-07-01T12:34:56.789Z'),
  8.64e15,
  -8.64e15,
];
const zoneNames = isWide ? [...ZONES, ...Intl.supportedValuesOf('timeZone')] : ZONES;
/** The years that no later database changes. What came before is still corrected: Tehran in 1979, for one. */
const [PAST_START, PAST_END] = [Date.parse('2000-01-01T00:00:00.000Z'), Date.parse('2025-01-01T00:00:00.000Z')];
const past = () => PAST_START + below(PAST_END - PAST_START);
const instants = isWide ? [...INSTANTS, ...Array.from({ length: 200 }, past)] : INSTANTS;
const zones = zoneNames.map((name) => {
  try {
    const zone = parseReportTimeZone(name);
    const hourOfWeek = (at) => {
      const { hour, weekday } = zonedWeekdayHourForTimestamp(at, name);
      return weekday * 24 + hour;
    };
    const isKnown = (at) => ZONES.includes(name) || (at >= PAST_START && at < PAST_END);
    return [name, zone, instants.map((at) => (isKnown(at) ? hourOfWeek(at) : null))];
  } catch (error) {
    return [name, null, error.message];
  }
});

const golden = {
  now: NOW,
  priceDates: PRICE_DATES,
  sortFields: sessionSortFields,
  sessions,
  campaigns: campaignsOf(presented),
  families,
  lineages,
  models,
  labels,
  characters,
  selectors,
  aliases,
  instants,
  zones,
  providers: HARNESSES.flatMap(([harness]) => [harness, 'Other'])
    .flatMap((harness) => [...PROVIDERS, 'Gemini', 'my RTK', ' ', 'İ'].map((provider) => [harness, provider]))
    .map(([harness, provider]) => {
      const key = providerStatusKeyForUsage(harness, provider);
      return [
        harness,
        provider,
        key,
        providerStatusScopeKey(`${key}:account`, 'machine-1'),
        JSON.stringify([harness, provider]),
      ];
    }),
  // A name that was cut inside a character, which only a digest of the exact text finds again.
  cut: (() => {
    const row = deserializeMergeRow(cases[0].stored);
    const cut = { ...row, name: 'cut \u{D83D}', source: { ...row.source, sourceSessionId: null } };
    const stored = prepareMergeRow(toSerializedMergeRow(cut, MACHINES[0], 'active')).row;
    const project = { project: 'p', projectGroupId: 'g', projectSourceId: 's', rawProject: 'r' };
    return {
      stored: JSON.stringify(stored),
      rowId: enrichSessionPresentationRow(serializeUsageRow({ ...deserializeMergeRow(stored), ...project })).rowId,
      rowKey: stored.rowKey,
      sourceFingerprint: stored.sourceFingerprint,
      relabeled: relabeled(stored),
      // The first character that a reader marks a cut text with.
      relabeledAsMark: relabeled(stored, 'a\u{FDD0}b'),
    };
  })(),
};
const lines = (value) =>
  Array.isArray(value) ? `[\n${value.map((item) => JSON.stringify(item)).join(',\n')}\n]` : JSON.stringify(value);
const members = Object.entries(golden).map(([key, value]) => `${JSON.stringify(key)}: ${lines(value)}`);
await Bun.write(file, `{\n${members.join(',\n')}\n}\n`);
