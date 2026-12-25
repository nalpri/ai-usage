/**
 * What the TypeScript application reads of a request, of a choice and of the settings of delegations, and what its rules
 * leave of a route, for `../delegation_rules.rs`. `docs/development.md` has the commands.
 *
 * - `bun make-delegation-rules.js` writes `delegation-rules.json`: each member of a sound document replaced by each of a
 *   list of values, then documents with random ones.
 * - `bun make-delegation-rules.js <seed> <documents>` prints random ones only.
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
  { delegationRequestDigest, delegationSelectionDigest, parseDelegationRequest, parseDelegationSelection },
  {
    delegationCatalogRevision,
    delegationPolicyRevision,
    evaluateDelegationRules,
    evaluateRoutePolicy,
    parseDelegationConfig,
  },
] = await Promise.all([load('delegation-request.ts'), load('delegation-policy.ts')]);

const [seed, count = '60'] = process.argv.slice(2);
let state = seed ?? '1';
const random = () => {
  state = createHash('sha256').update(state).digest('hex');
  return Number.parseInt(state.slice(0, 12), 16) / 2 ** 48;
};
const pick = (values) => values[Math.floor(random() * values.length)];

const UUID = '10000000-0000-4000-8000-00000000000a';
const MACHINE = 'machine-one';
const long = (units) => 'é'.repeat(units);
/** What stands in the place of a member, whatever it is. `undefined` leaves it out. */
const ODD = [undefined, null, 'a\u0007b', 2.5, [], {}];
const MORE_ODD = ['', ' \ufeff', 'a\u0085b', 1, 0, -1, true, [null], ['one', 1], { one: 1 }];
const LISTS = [
  ['one', 'one', ' two '],
  Array.from({ length: 13 }, () => 'one'),
  Array.from({ length: 17 }, () => 'one'),
];
const PATHS = ['/', '//work///a/', 'work', '/work/../a', '/work/./a', '/work/..a', `/${long(4095)}`, `/${long(4096)}`];
const REVISIONS = ['HEAD', '-n', 'a b', 'main~1^{}', 'a@{1}', 'a'.repeat(256), 'a'.repeat(257), 'é', 'a\n'];
const TEXTS = [
  long(64),
  long(65),
  long(128),
  long(129),
  long(256),
  long(257),
  long(300),
  long(301),
  long(500),
  long(501),
  'a\nb',
  '😀 "quoted"',
];

const REQUEST = {
  action: 'read-only-review',
  checkout: { path: '/work/checkout/' },
  client: { correlationId: 'one', name: 'A client', sessionRef: 'session' },
  constraints: ['Say nothing else.'],
  criteria: ['It holds.', 'It is short.'],
  objective: 'Look at the change.',
  retryOf: UUID,
  schemaVersion: 1,
  scope: { commit: 'HEAD', kind: 'commit' },
  taskCategory: 'security',
};
const RANGE = { ...REQUEST, scope: { base: 'main', head: 'HEAD', kind: 'range' } };
const REQUEST_VALUES = {
  action: ['code-change', 'commit', 'publish', 'review'],
  'checkout.path': PATHS,
  'checkout.more': [1],
  'client.correlationId': TEXTS,
  'client.more': [1],
  'client.name': TEXTS,
  'client.sessionRef': TEXTS,
  constraints: [...MORE_ODD, ...LISTS, [long(500)], [long(501)]],
  criteria: [...LISTS, ['one', long(501)]],
  more: [1, null],
  objective: [...MORE_ODD, long(2000), long(2001), 'a\nb'],
  retryOf: [UUID.toUpperCase(), `${UUID}a`, UUID.slice(1), 'one'],
  schemaVersion: ['1', 2],
  'scope.base': REVISIONS,
  'scope.commit': REVISIONS,
  'scope.head': REVISIONS,
  'scope.kind': ['working-tree', 'range', 'commit', 'branch'],
  taskCategory: ['tests', 'Security', 'everything'],
  2: [1],
};

const CHOICE = {
  confidence: 0.5,
  kind: 'choice',
  qualificationId: UUID,
  rationale: ['It is free.'],
  routeId: 'codex:one',
  selectorVersion: 'by-hand/1',
};
const ABSTENTION = {
  kind: 'abstain',
  note: 'Not today.',
  qualificationId: UUID,
  reason: 'keep-with-caller',
  selectorVersion: 'by-hand/1',
};
const SELECTION_VALUES = {
  confidence: [0, 1, 1.000_001, -0, '0.5'],
  kind: ['choice', 'abstain', 'none'],
  more: [1],
  note: TEXTS,
  qualificationId: [UUID.toUpperCase()],
  rationale: [...LISTS, ['one', long(300)], ['one', long(301)], ['1', '2', '3', '4'], ['1', '2', '3', '4', '5']],
  reason: ['no-suitable-route', 'insufficient-confidence', 'task-unsuitable', 'bored'],
  routeId: [long(512), long(513)],
  selectorVersion: TEXTS,
};

const SETTINGS = {
  defaults: {
    identityEvidence: 'observed',
    maxAttempts: 3,
    maxConcurrentPerPool: 2,
    qualificationTtlSeconds: 60,
    reservePercent: 12.5,
  },
  models: [
    {
      alias: 'small',
      declaredAt: '2026-07-01T10:00:00+02:00',
      discouragedFor: ['security'],
      harnesses: ['codex', 'codex'],
      id: 'small-model',
      nativeId: 'gpt-small',
      note: 'Quick.',
      provider: 'openai',
      recommendedFor: ['tests', 'documentation', 'tests'],
      resolvedVersion: null,
    },
  ],
  preferences: { harnesses: ['codex', 'claude-code'], models: ['small-model', 'small-model'], nearResetMinutes: 90 },
  routes: [
    { accountScope: 'work', context: 'professional', harness: 'claude-code', label: 'Work', maxConcurrent: 2 },
    { accountScope: 'work', context: 'personal', harness: 'codex', machineId: 'machine-two', reservePercent: 30 },
  ],
  rules: [
    {
      description: 'Work stays at work',
      effect: 'restrict',
      id: 'work',
      match: { checkoutPath: '/work//checkout/', githubOwner: 'garden', repository: 'garden/plot' },
      routes: { accountScopes: ['work'], contexts: ['professional'], harnesses: ['codex'], providers: ['openai'] },
    },
    {
      effect: 'require',
      id: 'careful',
      match: { gitAuthorEmail: 'person@example.test', githubAccount: 'person' },
      require: { identityEvidence: 'observed', maxAttempts: 1, maxConcurrent: 1, reservePercent: 40 },
    },
    { effect: 'forbid', id: 'never', routes: { harnesses: ['claude-code'] } },
  ],
};
const IDS = ['a', '-a', 'A', 'a_b', 'a'.repeat(64), 'a'.repeat(65), '0-', 'work', 'careful'];
const WORDS = [
  ['codex', 'codex'],
  ['claude-code'],
  ['cursor'],
  ['personal', 'professional'],
  ['anthropic'],
  ['tests', 'security'],
  LISTS[2],
];
const NUMBERS = [1, 2, 5, 6, 8, 9, 59, 60, 90, 90.5, 91, 3600, 3601, 10_080, 10_081, 0.5, '1'];
const MOMENTS = [
  '2026-07-01',
  '2026-07-01T10:00',
  '2026-07-01T10:00:00.1234Z',
  '2026-07-01T10:00-0500',
  '2026-13-01T10:00Z',
  '2026-07-01 10:00Z',
  'yesterday',
  '2026-03-29T02:30',
];
const ENTRY = { effect: 'forbid', id: 'many' };
const SETTINGS_VALUES = {
  'defaults.identityEvidence': ['declared', 'seen'],
  'defaults.maxAttempts': NUMBERS,
  'defaults.maxConcurrentPerPool': NUMBERS,
  'defaults.more': [1],
  'defaults.qualificationTtlSeconds': NUMBERS,
  'defaults.reservePercent': NUMBERS,
  'models.0.alias': TEXTS,
  'models.0.declaredAt': MOMENTS,
  'models.0.discouragedFor': [...WORDS, ['tests', 'documentation']],
  'models.0.harnesses': WORDS,
  'models.0.id': IDS,
  'models.0.more': [1],
  'models.0.nativeId': TEXTS,
  'models.0.note': TEXTS,
  'models.0.provider': ['anthropic', 'other'],
  'models.0.recommendedFor': WORDS,
  'models.0.resolvedVersion': ['1'],
  'models.1': [SETTINGS.models[0], 1],
  more: [1],
  'preferences.harnesses': WORDS,
  'preferences.models': [...LISTS, ['one', long(257)]],
  'preferences.more': [1],
  'preferences.nearResetMinutes': NUMBERS,
  'routes.0.accountScope': TEXTS,
  'routes.0.context': ['personal', 'both'],
  'routes.0.harness': ['codex', 'cursor'],
  'routes.0.label': TEXTS,
  'routes.0.machineId': [MACHINE, 'machine-two', long(257)],
  'routes.0.maxConcurrent': NUMBERS,
  'routes.0.more': [1],
  'routes.0.reservePercent': NUMBERS,
  'routes.1': [SETTINGS.routes[0], { ...SETTINGS.routes[0], label: 'Again', machineId: MACHINE }],
  rules: [
    Array.from({ length: 65 }, (_, index) => ({ ...ENTRY, id: `rule-${index}` })),
    [{ ...ENTRY, id: 'A' }, ENTRY, ENTRY],
  ],
  'rules.0.description': TEXTS,
  'rules.0.effect': ['forbid', 'require', 'allow'],
  'rules.0.id': IDS,
  'rules.0.match.checkoutPath': PATHS,
  'rules.0.match.githubOwner': TEXTS,
  'rules.0.match.more': [1],
  'rules.0.match.repository': ['a/b/c', 'a/', '/b', 'a b/c', 'a/b\ufeff', 'a', long(257)],
  'rules.0.more': [1],
  'rules.0.require': [{ maxAttempts: 1 }],
  'rules.0.routes.accountScopes': LISTS,
  'rules.0.routes.contexts': WORDS,
  'rules.0.routes.harnesses': WORDS,
  'rules.0.routes.more': [1],
  'rules.0.routes.providers': WORDS,
  'rules.1.match.gitAuthorEmail': TEXTS,
  'rules.1.match.githubAccount': TEXTS,
  'rules.1.require.identityEvidence': ['declared', 'seen'],
  'rules.1.require.maxAttempts': NUMBERS,
  'rules.1.require.maxConcurrent': NUMBERS,
  'rules.1.require.more': [1],
  'rules.1.require.reservePercent': NUMBERS,
};

/** The document with a value at a place, or without the member when there is none. */
const altered = (document, place, value) => {
  const copy = structuredClone(document);
  const names = place.split('.');
  const last = names.pop();
  let holder = copy;
  for (const name of names) {
    holder = holder?.[name];
  }
  if (typeof holder !== 'object' || holder === null) {
    return copy;
  }
  if (value === undefined && !Array.isArray(holder)) {
    delete holder[last];
  } else {
    holder[last] = value === undefined ? null : structuredClone(value);
  }
  return copy;
};
/** Every place of a document, the ones that hold others included. */
const placesOf = (document) =>
  Object.entries(document).flatMap(([name, value]) =>
    typeof value === 'object' && value !== null
      ? [name, ...placesOf(value).map((place) => `${name}.${place}`)]
      : [name],
  );
const alterations = (document, values, odd = ODD) =>
  [...new Set([...placesOf(document), ...Object.keys(values)])].flatMap((place) =>
    [...odd, ...(values[place] ?? [])].map((value) => [place, value]),
  );
const eachAltered = (document, values) => [
  document,
  ...alterations(document, values).map(([place, value]) => altered(document, place, value)),
];
const randomlyAltered = (choices, values) => {
  const document = pick(choices);
  const places = alterations(document, values, [...ODD, ...MORE_ODD]);
  return Array.from({ length: 1 + Math.floor(random() * 3) }).reduce(
    (copy) => altered(copy, ...pick(places)),
    document,
  );
};

const FACTS = {
  gitAuthorEmail: ['person@example.test', 'PERSON@example.test', 'other@example.test'],
  githubAccount: ['person', 'Person', 'other'],
  githubOwners: [['garden'], ['Garden', 'other'], ['other'], []],
  repositories: [['garden/plot'], ['Garden/Plot', 'garden/shed'], ['garden/shed'], []],
};
const randomFacts = () =>
  Object.fromEntries(
    Object.entries(FACTS).map(([name, values]) => {
      const provenance = pick(['observed', 'declared', 'partial', 'unknown']);
      return [name, { provenance, source: `from ${name}`, value: provenance === 'unknown' ? null : pick(values) }];
    }),
  );
const some = (values) => (random() < 0.5 ? undefined : values.filter(() => random() < 0.5));
const randomRule = (index) => {
  const effect = pick(['forbid', 'restrict', 'restrict', 'require']);
  const of = (values) => (random() < 0.7 ? undefined : pick(values));
  return JSON.parse(
    JSON.stringify({
      description: of(['Because', 'For work']),
      effect,
      id: `rule-${index}`,
      match: {
        checkoutPath: of(['/', '/work', '/work/checkout', '/work/check', '/other']),
        gitAuthorEmail: of(FACTS.gitAuthorEmail),
        githubAccount: of(FACTS.githubAccount),
        githubOwner: of(['garden', 'GARDEN', 'other']),
        repository: of(['garden/plot', 'garden/PLOT', 'other/plot']),
      },
      require:
        effect === 'require'
          ? {
              identityEvidence: pick(['observed', 'declared']),
              maxAttempts: of([1, 5]),
              maxConcurrent: of([1, 8]),
              reservePercent: of([0, 12.5, 90]),
            }
          : undefined,
      routes: of([1])
        ? {
            accountScopes: some(['work', 'home']),
            contexts: some(['professional', 'personal']),
            harnesses: some(['codex', 'claude-code']),
            providers: some(['openai', 'anthropic']),
          }
        : undefined,
    }),
  );
};
const randomPolicy = () => {
  const facts = randomFacts();
  const settings = {
    defaults: { maxAttempts: pick([1, 2, 5]), maxConcurrentPerPool: pick([1, 4]), reservePercent: pick([0, 20]) },
    routes:
      random() < 0.2
        ? []
        : [
            {
              accountScope: 'work',
              context: 'professional',
              harness: 'codex',
              ...(random() < 0.5 ? { maxConcurrent: pick([1, 8]) } : {}),
              ...(random() < 0.5 ? { reservePercent: pick([0, 50]) } : {}),
            },
          ],
    rules: Array.from({ length: Math.floor(random() * 6) }, (_, index) => randomRule(index)),
  };
  const route = {
    accountScope: pick(['work', 'work', 'home', null]),
    context: pick(['professional', 'professional', 'personal', null]),
    harness: pick(['codex', 'claude-code']),
    provider: pick(['openai', 'anthropic']),
  };
  return { checkoutPath: '/work/checkout', facts, route, settings };
};

const read = {
  policy: ({ checkoutPath, facts, route, settings }) => {
    const { config, issues } = parseDelegationConfig(settings, { defaultMachineId: MACHINE });
    if (issues.length > 0) {
      throw new Error(`These settings are not sound: ${JSON.stringify(issues)}`);
    }
    const holding = evaluateDelegationRules({ checkoutPath, facts, rules: config.rules });
    const judged = evaluateRoutePolicy({
      annotation: config.routes[0] ?? null,
      applied: holding.applied,
      defaults: config.defaults,
      route,
      rules: config.rules,
    });
    return { ...holding, ...judged };
  },
  request: async (value) => {
    const parsed = parseDelegationRequest(value);
    return parsed.kind === 'ok' ? { ...parsed, digest: await delegationRequestDigest(parsed.request) } : parsed;
  },
  selection: async (value) => {
    const parsed = parseDelegationSelection(value);
    return parsed.kind === 'ok' ? { ...parsed, digest: await delegationSelectionDigest(parsed.selection) } : parsed;
  },
  settings: async (value) => ({
    ...parseDelegationConfig(value, { defaultMachineId: MACHINE }),
    catalog: await delegationCatalogRevision(value?.models),
    policy: await delegationPolicyRevision({ delegation: value, github: undefined, routing: { one: 1 } }),
  }),
};

const documents = Object.fromEntries(Object.keys(read).map((kind) => [kind, []]));
if (seed === undefined) {
  documents.request.push(null, [], 'one', ...eachAltered(REQUEST, REQUEST_VALUES));
  documents.request.push(...eachAltered(RANGE, { 'scope.base': REVISIONS, 'scope.head': REVISIONS }).slice(-60));
  documents.selection.push(
    null,
    [],
    ...eachAltered(CHOICE, SELECTION_VALUES),
    ...eachAltered(ABSTENTION, SELECTION_VALUES),
  );
  documents.settings.push(null, [], {}, SETTINGS, { more: 1 });
  // Each part by itself, since a part is read the same whatever the others hold.
  for (const [part, value] of Object.entries(SETTINGS)) {
    const values = Object.entries(SETTINGS_VALUES).filter(([place]) => place.split('.')[0] === part);
    documents.settings.push(...eachAltered({ [part]: value }, Object.fromEntries(values)));
  }
}
for (let made = 0; made < Number(count); made += 1) {
  documents.policy.push(randomPolicy());
  documents.request.push(randomlyAltered([REQUEST, RANGE], REQUEST_VALUES));
  documents.selection.push(randomlyAltered([CHOICE, ABSTENTION], SELECTION_VALUES));
  documents.settings.push(randomlyAltered([SETTINGS], SETTINGS_VALUES));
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
  await Bun.write(path.join(import.meta.dir, 'delegation-rules.json'), text);
} else {
  await Bun.write(Bun.stdout, text);
}
