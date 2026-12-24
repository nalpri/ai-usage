/** Supports of a report, as a seed decides: what a publication keeps beside its rows, and the bootstrap is made of. */
import { placesOf } from './questions.js';

const list = (length, make) => Array.from({ length }, (_, number) => make(number));

/** Numbers that `JSON.stringify` does not write, and the texts that stand for them. */
const UNWRITABLE = [
  ['1e400', '\u0000infinite'],
  ['9007199254740993', '\u0000large'],
];
export const written = (support) =>
  UNWRITABLE.reduce((json, [number, mark]) => json.replaceAll(JSON.stringify(mark), number), JSON.stringify(support));

export const supportsOf = ({ below, chance, pick, text }, generatedAt) => {
  const small = () => 1 + below(40);
  /** Lists of these do not all fit in an answer. */
  const large = () => 1 + below(pick([200, 4000, 12_000, 60_000]));
  const maybe = (percent, members) => (chance(percent) ? members() : {});
  const instant = () =>
    pick([generatedAt, '2026-07-01T00:00:00.000Z', '+010000-01-01T00:00:00.000Z', '0001-01-01T00:00:00.000Z']);
  const timestamp = () =>
    pick([generatedAt, '2026-07-01T00:00:00Z', '2026-07-01T00:00:00.123456789+02:00', '2024-02-29T23:59:59-23:59']);
  const whole = () => pick([0, 3, 120, Number.MAX_SAFE_INTEGER]);
  const cost = () => pick([0, 0.1 + 0.2, 12.5, 1e-7, 1e21]);

  const group = (key) => ({
    ambiguous: whole(),
    cache: whole(),
    cacheHitPct: pick([0, 100 / 3, 100]),
    costPer100Lines: pick([null, cost()]),
    costPercent: 12.5,
    costPerSession: pick([null, cost()]),
    costSum: cost(),
    fresh: whole(),
    harness: 'Codex',
    inp: whole(),
    key,
    lineCount: whole(),
    linesA: whole(),
    linesD: whole(),
    medianCost: pick([null, cost()]),
    priced: whole(),
    provider: 'OpenAI',
    sessions: whole(),
    tools: whole(),
    turns: whole(),
    unpriced: 1,
    unpricedFreshTokens: whole(),
    usageUnavailable: whole(),
  });
  const groups = (name) => list(below(3), (number) => group(`${name}${number}`));
  const analytics = () => ({
    averageDurationMs: pick([null, 0.5, 90_000]),
    byHarness: groups('harness'),
    byModel: groups('model'),
    byProvider: groups('provider'),
    costPer100Lines: pick([null, cost()]),
    durationMs: whole(),
    durationRows: whole(),
    lineCount: whole(),
    linesA: whole(),
    linesD: whole(),
    meanCost: cost(),
    medianCost: cost(),
    pricedCount: whole(),
    recentSessions: whole(),
    sessionCount: whole(),
    tools: whole(),
    totalCost: cost(),
    turns: whole(),
    unpricedCount: whole(),
  });

  const quotaWindow = (number) => ({
    blocked: chance(30),
    group: pick([null, 'week']),
    id: `w${number}`,
    label: `Window ${number}`,
    limitSeconds: pick([null, 18_000, 0.5]),
    remainingPercent: pick([null, 0, 100, 12.5]),
    resetsAt: pick([null, timestamp()]),
    scope: pick(['global', 'model', 'provider', 'unknown']),
    usedPercent: pick([null, 0, 87.5]),
  });
  const resetCredit = () => ({
    daysLeft: pick([null, 1.5]),
    expiresAt: pick([null, timestamp()]),
    grantedAt: pick([null, timestamp()]),
    status: 'available',
    title: 'A reset',
  });
  const provider = (size) => (number) => ({
    ...maybe(50, () => ({ accountLabel: pick([null, 'account']) })),
    ...maybe(50, () => ({ creditsBalance: pick([null, '12.5']) })),
    generatedAt: timestamp(),
    key: `provider:${number}`,
    label: text(size()),
    ...maybe(50, () => ({ machineId: 'machine-a' })),
    ...maybe(50, () => ({ machineLabel: 'Machine A' })),
    ...maybe(70, () => ({ plan: pick([null, 'pro']) })),
    ...maybe(30, () => ({ resetCredits: list(below(3), resetCredit) })),
    ...maybe(30, () => ({ resetCreditsAvailable: pick([null, 2, 0.5]) })),
    source: pick(['local-history', 'live-api', 'manual', 'unsupported']),
    state: pick(['ok', 'partial', 'auth-required', 'unsupported', 'stale', 'error']),
    ...maybe(30, () => ({ warnings: list(below(3), (warning) => `warning ${warning}`) })),
    windows: list(below(3), quotaWindow),
  });
  const statuses = (length, size) => ({
    generatedAt: timestamp(),
    providers: list(length, provider(size)),
    schemaVersion: 1,
  });

  const selector = (project) => ({
    ...maybe(50, () => ({ gitRemote: `git@${project}` })),
    ...maybe(50, () => ({ machineId: 'machine-a' })),
    project,
    ...maybe(50, () => ({ sourcePath: `/work/${project}` })),
  });
  const warnings = (length, size) =>
    list(length, () => ({
      ...maybe(30, () => ({ groupId: 'group' })),
      ...maybe(30, () => ({ groupName: 'Group' })),
      ...maybe(30, () => ({ harness: 'codex' })),
      message: chance(3) ? '' : text(size()),
      ...maybe(30, () => ({ operation: 'projectGrouping' })),
      ...maybe(30, () => ({ path: '/work/a' })),
      ...maybe(30, () => ({ reason: pick(['broad-selector', 'legacy-alias', 'partial-group', 'unmatched-group']) })),
      ...maybe(30, () => ({ selectors: list(below(3), (number) => selector(`s${number}`)) })),
      ...maybe(10, () => ({ sql: 'SELECT 1' })),
    }));
  const machines = (length, size) =>
    list(length, (number) => ({ id: `machine-${number}`, label: text(size()), lastSeenAt: instant() }));
  const freshness = (length, size) => {
    const counts = { omittedMachines: pick([0, 1, 9, 90, 99]), skippedRows: pick([0, 12]) };
    return chance(80)
      ? { kind: 'available', machines: machines(Math.min(100, length), size), observedAt: generatedAt, ...counts }
      : { kind: 'unavailable', observedAt: generatedAt, reason: pick(['bootstrap-budget', 'not-captured']), ...counts };
  };
  const projectGroup = (number) => ({
    cache: 0,
    cost: 1.5,
    fresh: 0,
    grouped: chance(50),
    id: `g${number}`,
    linesAdded: 1,
    linesDeleted: 2,
    name: 'G',
    priced: 1,
    sessions: 1,
    sources: [
      {
        gitRemote: '',
        id: 's',
        machineId: 'machine-a',
        machineLabel: 'A',
        project: 'p',
        sessions: 1,
        sourcePath: '',
        tokens: 3,
      },
    ],
    tokens: 1,
    tools: 0,
    turns: 0,
  });

  /** Without what may be missing. */
  const plain = () => ({
    analytics: analytics(),
    filters: { limit: null, minTokens: 0, project: null, since: null, sort: 'date' },
    generatedAt,
    omittedRows: 0,
    timeZone: 'UTC',
  });
  const varied = (size = small, length = () => below(6)) => ({
    ...plain(),
    ...maybe(60, () => ({
      datasets: {
        ...maybe(80, () => ({ providerStatus: statuses(length(), size) })),
        ...maybe(20, () => ({ cursorCommitAttribution: { a: [1, null] } })),
      },
    })),
    ...maybe(40, () => ({
      facets: {
        ...maybe(60, () => ({ providerStatus: statuses(length(), size) })),
        ...maybe(40, () => ({ other: [{ a: 1.5 }] })),
      },
    })),
    filters: {
      limit: pick([null, 20]),
      minTokens: pick([0, 1000]),
      project: pick([null, '', 'alpha', text(4000), 'a'.repeat(4096), 'a'.repeat(4097), 'é'.repeat(2049)]),
      since: pick([null, instant()]),
      sort: pick(['cost', 'date', 'tokens']),
    },
    ...maybe(80, () => ({ machineFreshness: freshness(length(), size) })),
    omittedRows: pick([0, 12]),
    ...maybe(40, () => ({
      projectGroupConfigs: list(below(4), (number) => ({
        id: `g${number}`,
        name: `Group ${number}`,
        sources: [selector(`p${number}`), selector(`q${number}`)],
      })),
    })),
    ...maybe(40, () => ({ projectGroups: list(below(3), projectGroup) })),
    timeZone: pick(['America/New_York', 'UTC', 'Europe/Paris']),
    ...maybe(80, () => ({ warnings: warnings(length(), size) })),
  });

  /** Changes one place of a support into something else, and says which. */
  const damage = (support) => {
    const wrong = [
      ...[null, -1, -0.5, 1.5, 0, 1, 101, '', ' ', 'x', [], {}, [null], true, false],
      ...UNWRITABLE.map(([, mark]) => mark),
      ...['2026-07-01T00:00:00Z', '2026-02-30T00:00:00.000Z', generatedAt],
    ];
    const at = pick(placesOf(support).filter((place) => place.length > 0));
    const name = at.at(-1);
    let holder = support;
    for (const parent of at.slice(0, -1)) {
      holder = holder[parent];
    }
    const change = below(10);
    if (change === 0 && !Array.isArray(holder)) {
      delete holder[name];
      return `without ${at.join('.')}`;
    }
    if (change === 1 && !Array.isArray(holder)) {
      holder.surprise = 1;
      return `with a member beside ${at.join('.')}`;
    }
    if (change === 2 && Array.isArray(holder)) {
      holder.push(structuredClone(holder[0]));
      return `with the first beside ${at.join('.')} twice`;
    }
    holder[name] = structuredClone(pick(wrong));
    return `with ${JSON.stringify(holder[name])} at ${at.join('.')}`;
  };

  return {
    around: () => varied(large, () => pick([0, 1, 3, 12, 60, 99, 100, 101, 130])),
    damage,
    machines,
    plain,
    small,
    statuses,
    varied,
    warnings,
  };
};
