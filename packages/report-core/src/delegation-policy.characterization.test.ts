/**
 * Characterization of the delegation config parsers, recorded on the hand parsers before their conversion
 * to Effect Schema (plan 148, packet C3). `parseDelegationConfig` is tolerant (an invalid entry yields an
 * issue and never hides its neighbours, an invalid default keeps its default, duplicates keep the first), and
 * the Delegation settings screen shows its issues verbatim, by path and reason: every recorded outcome must
 * hold unchanged, the parsed config by the digest of its exact value, the issues as their exact list.
 * `isDelegationConfigShape` is recorded beside it: the home config reader embeds it.
 */
import { describe, expect, test } from 'bun:test';
import {
  type Fault,
  faultPairCases,
  integerRangeProbes,
  type JsonPath,
  listBoundProbes,
  listOf,
  outcomeDifferences,
  type Probe,
  probeCases,
  recordOutcomes,
  textBoundProbes,
  valueDigest,
} from './delegation-characterization.test-fixture';
import { DELEGATION_CONFIG_BOUNDS as C, isDelegationConfigShape, parseDelegationConfig } from './delegation-policy';

const MACHINE = 'machine-a';

const ROUTE = {
  accountScope: 'personal',
  context: 'personal',
  harness: 'claude-code',
  label: 'Personal Claude',
  machineId: MACHINE,
  maxConcurrent: 2,
  reservePercent: 30,
};
const SECOND_ROUTE = { accountScope: 'work', context: 'professional', harness: 'codex' };
const FORBID_RULE = {
  description: 'No personal account on work repositories',
  effect: 'forbid',
  id: 'no-personal-at-work',
  match: {
    checkoutPath: '/work',
    gitAuthorEmail: 'dev@example.test',
    githubAccount: 'dev-account',
    githubOwner: 'acme',
    repository: 'acme/alpha',
  },
  routes: { accountScopes: ['personal'], contexts: ['personal'], harnesses: ['claude-code'], providers: ['anthropic'] },
};
const REQUIRE_RULE = {
  effect: 'require',
  id: 'require-observed',
  require: { identityEvidence: 'observed', maxAttempts: 2, maxConcurrent: 1, reservePercent: 10 },
};
const RESTRICT_RULE = { effect: 'restrict', id: 'openai-only', routes: { providers: ['openai'] } };
const MODEL = {
  alias: 'g5',
  declaredAt: '2026-10-20T08:00:00Z',
  discouragedFor: ['design'],
  harnesses: ['codex'],
  id: 'gpt-5',
  nativeId: 'gpt-5-2026',
  note: 'Fast reviewer',
  provider: 'openai',
  recommendedFor: ['security'],
  resolvedVersion: '2026-08',
};
const CONFIG = {
  defaults: {
    identityEvidence: 'observed',
    maxAttempts: 3,
    maxConcurrentPerPool: 2,
    qualificationTtlSeconds: 900,
    reservePercent: 25,
  },
  models: [
    MODEL,
    { declaredAt: '2026-10-21T09:30:00.000Z', id: 'opus', nativeId: 'claude-opus', provider: 'anthropic' },
  ],
  preferences: { harnesses: ['codex'], models: ['gpt-5'], nearResetMinutes: 60 },
  routes: [ROUTE, SECOND_ROUTE],
  rules: [FORBID_RULE, REQUIRE_RULE, RESTRICT_RULE],
};

const objectProbes: readonly Probe[] = [
  ['unknown key', (current) => ({ ...(current as object), extra: 1 })],
  ['two unknown keys', (current) => ({ ...(current as object), extra: 1, other: undefined })],
  ['wrapped in an array', (current) => [current]],
];
const literalProbes = (values: readonly string[]): readonly Probe[] =>
  values.map((value) => [`literal ${value}`, () => value] as const);
const text = (maximum: number = C.maxText): readonly Probe[] => textBoundProbes(maximum);
const percentProbes: readonly Probe[] = [
  ['percent 90', () => 90],
  ['percent 90.5', () => 90.5],
  ['percent 0.5', () => 0.5],
  ['percent -0', () => -0],
];
const ruleIdProbes: readonly Probe[] = [
  ['id of 64 characters', () => `a${'b'.repeat(63)}`],
  ['id of 65 characters', () => `a${'b'.repeat(64)}`],
  ['id starting with a dash', () => '-rule'],
  ['upper-case id', () => 'Rule'],
];
const listOfProbes = (entry: string, values: readonly string[]): readonly Probe[] => [
  ...listBoundProbes(C.maxListEntries, entry),
  ...values.map((value) => [`list of ${value}`, () => [value]] as const),
];
const checkoutPathProbes: readonly Probe[] = [
  ['root path', () => '/'],
  ['path with doubled and trailing slashes', () => '//work//alpha/'],
  ['path with a dot-dot segment', () => '/work/../alpha'],
  ['relative path', () => 'work'],
];

const selectorPlaces = (at: JsonPath): readonly (readonly [JsonPath, (readonly Probe[])?])[] => [
  [at, objectProbes],
  [[...at, 'contexts'], listOfProbes('personal', ['professional', 'work'])],
  [[...at, 'harnesses'], listOfProbes('codex', ['claude-code', 'opencode'])],
  [
    [...at, 'accountScopes'],
    [...listOfProbes('work', ['  ']), ...text().map(([n, c]) => [`entry ${n}`, () => [c(null)]] as const)],
  ],
  [[...at, 'providers'], listOfProbes('openai', ['anthropic', 'google'])],
];

const routePlaces = (index: number): readonly (readonly [JsonPath, (readonly Probe[])?])[] => [
  [['routes', index], objectProbes],
  [['routes', index, 'harness'], literalProbes(['claude-code', 'codex', 'cursor'])],
  [['routes', index, 'accountScope'], text()],
  [['routes', index, 'context'], literalProbes(['professional', 'personal', 'work'])],
  [['routes', index, 'machineId'], text()],
  [['routes', index, 'label'], text()],
  [['routes', index, 'reservePercent'], percentProbes],
  [['routes', index, 'maxConcurrent'], integerRangeProbes(1, 8)],
];

const ruleRequirePlaces: readonly (readonly [JsonPath, (readonly Probe[])?])[] = [
  [['rules', 1, 'require'], objectProbes],
  [['rules', 1, 'require', 'identityEvidence'], literalProbes(['declared', 'none'])],
  [['rules', 1, 'require', 'reservePercent'], percentProbes],
  [['rules', 1, 'require', 'maxConcurrent'], integerRangeProbes(1, 8)],
  [['rules', 1, 'require', 'maxAttempts'], integerRangeProbes(1, 5)],
];

const configCases = [
  ...probeCases(CONFIG, [
    [[], [...objectProbes, ['every section absent', () => ({})]]],
    [['defaults'], objectProbes],
    [['defaults', 'identityEvidence'], literalProbes(['declared', 'none'])],
    [['defaults', 'maxAttempts'], integerRangeProbes(1, 5)],
    [['defaults', 'maxConcurrentPerPool'], integerRangeProbes(1, 8)],
    [['defaults', 'qualificationTtlSeconds'], integerRangeProbes(60, 3600)],
    [['defaults', 'reservePercent'], percentProbes],
    [
      ['routes'],
      [
        ...listBoundProbes(C.maxRoutes, SECOND_ROUTE),
        [
          '65 distinct routes',
          () => listOf(65, (index: number) => ({ ...SECOND_ROUTE, accountScope: `scope-${index}` })),
        ],
      ],
    ],
    ...routePlaces(0),
    ...routePlaces(1),
    [
      ['rules'],
      [
        ...listBoundProbes(C.maxRules, RESTRICT_RULE),
        ['65 distinct rules', () => listOf(65, (index: number) => ({ ...RESTRICT_RULE, id: `rule-${index}` }))],
      ],
    ],
    [['rules', 0], objectProbes],
    [['rules', 0, 'id'], ruleIdProbes],
    [['rules', 0, 'effect'], literalProbes(['forbid', 'restrict', 'require', 'allow'])],
    [['rules', 0, 'description'], text(C.maxLongText)],
    [['rules', 0, 'match'], objectProbes],
    [['rules', 0, 'match', 'checkoutPath'], checkoutPathProbes],
    [
      ['rules', 0, 'match', 'repository'],
      [
        ['owner only', () => 'acme'],
        ['three segments', () => 'a/b/c'],
        ['with a space', () => 'acme/al pha'],
        ['repository at the bound', () => `a/${'b'.repeat(254)}`],
        ['repository past the bound', () => `a/${'b'.repeat(255)}`],
      ],
    ],
    [['rules', 0, 'match', 'gitAuthorEmail'], text()],
    [['rules', 0, 'match', 'githubAccount'], text()],
    [['rules', 0, 'match', 'githubOwner'], text()],
    ...selectorPlaces(['rules', 0, 'routes']),
    ...ruleRequirePlaces,
    [['rules', 1, 'effect'], literalProbes(['forbid', 'restrict'])],
    [['rules', 2, 'require'], [['requirements on a restrict rule', () => ({ maxAttempts: 1 })]]],
    [['preferences'], objectProbes],
    [['preferences', 'models'], [...listOfProbes('gpt-5', ['  '])]],
    [['preferences', 'harnesses'], listOfProbes('codex', ['claude-code', 'cursor'])],
    [
      ['preferences', 'nearResetMinutes'],
      [
        ['minutes 10080', () => 10_080],
        ['minutes 10081', () => 10_081],
        ['minutes 0.5', () => 0.5],
      ],
    ],
    [
      ['models'],
      [
        ...listBoundProbes(C.maxModels, MODEL),
        ['65 distinct models', () => listOf(65, (index: number) => ({ ...MODEL, id: `model-${index}` }))],
      ],
    ],
    [['models', 0], objectProbes],
    [['models', 0, 'id'], ruleIdProbes],
    [['models', 0, 'provider'], literalProbes(['anthropic', 'openai', 'google'])],
    [['models', 0, 'nativeId'], text()],
    [['models', 0, 'alias'], text()],
    [['models', 0, 'resolvedVersion'], text()],
    [['models', 0, 'note'], text(C.maxLongText)],
    [['models', 0, 'harnesses'], listOfProbes('codex', ['claude-code', 'cursor'])],
    [['models', 0, 'recommendedFor'], listOfProbes('security', ['design', 'speed'])],
    [['models', 0, 'discouragedFor'], listOfProbes('design', ['security', 'tests'])],
    [
      ['models', 0, 'declaredAt'],
      [
        ['instant with milliseconds', () => '2026-10-20T08:00:00.000Z'],
        ['instant with an offset', () => '2026-10-20T10:00+02:00'],
        ['minutes only', () => '2026-10-20T08:00'],
        ['date only', () => '2026-10-20'],
        ['impossible date', () => '2026-13-45T99:99:00Z'],
        ['prefix then garbage', () => '2026-10-20T08:00 later'],
      ],
    ],
  ]),
  ['an empty section', {}],
  ['the defaults alone', { defaults: CONFIG.defaults }],
  ['duplicate routes keep the first', { routes: [ROUTE, { ...ROUTE, label: 'Copy' }, SECOND_ROUTE] }],
  ['a route keyed by the default machine twice', { routes: [{ ...ROUTE, machineId: undefined }, ROUTE] }],
  ['duplicate rule ids keep the first', { rules: [FORBID_RULE, { ...RESTRICT_RULE, id: FORBID_RULE.id }] }],
  ['duplicate model ids keep the first', { models: [MODEL, { ...MODEL, nativeId: 'other' }] }],
  ['an invalid route among valid ones', { routes: [ROUTE, { harness: 'cursor' }, SECOND_ROUTE] }],
  ['an invalid default among valid ones', { defaults: { ...CONFIG.defaults, maxAttempts: 9, reservePercent: -1 } }],
  ['an unknown section key', { ...CONFIG, routing: {} }],
  ['a require rule without requirements', { rules: [{ effect: 'require', id: 'needs' }] }],
  ['a require rule with empty requirements', { rules: [{ effect: 'require', id: 'needs', require: {} }] }],
  [
    'a model recommended and discouraged for the same categories',
    { models: [{ ...MODEL, discouragedFor: ['security', 'tests'], recommendedFor: ['tests', 'security'] }] },
  ],
  ['a list with a repeated entry', { preferences: { harnesses: ['codex', 'codex', 'claude-code'] } }],
  ['an object with an inherited member', Object.assign(Object.create({ inherited: 1 }), CONFIG)],
] as const;

const configFaults: readonly Fault[] = [
  ['defaults not an object', ['defaults'], () => 'all'],
  ['defaults unknown key', ['defaults'], (current) => ({ ...(current as object), extra: 1 })],
  ['defaults maxAttempts 9', ['defaults', 'maxAttempts'], () => 9],
  ['first route harness unknown', ['routes', 0, 'harness'], () => 'cursor'],
  ['first route unknown key', ['routes', 0], (current) => ({ ...(current as object), extra: 1 })],
  ['second route duplicates the first', ['routes', 1], () => ROUTE],
  ['first rule effect unknown', ['rules', 0, 'effect'], () => 'allow'],
  ['first rule match unknown key', ['rules', 0, 'match'], () => ({ branch: 'main' })],
  ['first rule selector bad context', ['rules', 0, 'routes', 'contexts'], () => ['work']],
  ['second rule requirements empty', ['rules', 1, 'require'], () => ({})],
  ['third rule id duplicated', ['rules', 2, 'id'], () => FORBID_RULE.id],
  ['preferences models not a list', ['preferences', 'models'], () => 'gpt-5'],
  ['preferences nearResetMinutes 0', ['preferences', 'nearResetMinutes'], () => 0],
  ['first model declaredAt absent', ['models', 0, 'declaredAt'], () => undefined],
  ['first model provider unknown', ['models', 0, 'provider'], () => 'google'],
  ['second model id duplicated', ['models', 1, 'id'], () => MODEL.id],
];

/**
 * Faults on the fields of one entry, one group per entry: every pair inside a group pins the order in which the
 * parser reports the issues of that one entry (the unknown key is set beside the fields, so it pairs with each).
 */
const entryFaultGroups: readonly (readonly Fault[])[] = [
  [
    ['defaults extra key', ['defaults', 'extra'], () => 1],
    ['defaults identityEvidence unknown', ['defaults', 'identityEvidence'], () => 'sworn'],
    ['defaults maxAttempts 9', ['defaults', 'maxAttempts'], () => 9],
    ['defaults maxConcurrentPerPool 0', ['defaults', 'maxConcurrentPerPool'], () => 0],
    ['defaults qualificationTtlSeconds 10', ['defaults', 'qualificationTtlSeconds'], () => 10],
    ['defaults reservePercent 101', ['defaults', 'reservePercent'], () => 101],
  ],
  [
    ['route extra key', ['routes', 0, 'extra'], () => 1],
    ['route harness unknown', ['routes', 0, 'harness'], () => 'cursor'],
    ['route accountScope empty', ['routes', 0, 'accountScope'], () => ''],
    ['route context unknown', ['routes', 0, 'context'], () => 'work'],
    ['route machineId empty', ['routes', 0, 'machineId'], () => ''],
    ['route label empty', ['routes', 0, 'label'], () => ''],
    ['route reservePercent 101', ['routes', 0, 'reservePercent'], () => 101],
    ['route maxConcurrent 0', ['routes', 0, 'maxConcurrent'], () => 0],
  ],
  [
    ['rule extra key', ['rules', 0, 'extra'], () => 1],
    ['rule id upper case', ['rules', 0, 'id'], () => 'Rule'],
    ['rule effect unknown', ['rules', 0, 'effect'], () => 'allow'],
    ['rule description empty', ['rules', 0, 'description'], () => ''],
    ['rule match extra key', ['rules', 0, 'match', 'extra'], () => 1],
    ['rule match checkoutPath relative', ['rules', 0, 'match', 'checkoutPath'], () => 'work'],
    ['rule match repository owner only', ['rules', 0, 'match', 'repository'], () => 'acme'],
    ['rule match gitAuthorEmail empty', ['rules', 0, 'match', 'gitAuthorEmail'], () => ''],
    ['rule match githubAccount empty', ['rules', 0, 'match', 'githubAccount'], () => ''],
    ['rule match githubOwner empty', ['rules', 0, 'match', 'githubOwner'], () => ''],
    ['rule selector extra key', ['rules', 0, 'routes', 'extra'], () => 1],
    ['rule selector context unknown', ['rules', 0, 'routes', 'contexts'], () => ['work']],
    ['rule selector harness unknown', ['rules', 0, 'routes', 'harnesses'], () => ['cursor']],
    ['rule selector accountScope empty', ['rules', 0, 'routes', 'accountScopes'], () => ['']],
    ['rule selector provider unknown', ['rules', 0, 'routes', 'providers'], () => ['google']],
    ['rule requirements on a forbid rule', ['rules', 0, 'require'], () => ({ maxAttempts: 1 })],
  ],
  [
    ['require extra key', ['rules', 1, 'require', 'extra'], () => 1],
    ['require identityEvidence unknown', ['rules', 1, 'require', 'identityEvidence'], () => 'sworn'],
    ['require reservePercent 101', ['rules', 1, 'require', 'reservePercent'], () => 101],
    ['require maxConcurrent 0', ['rules', 1, 'require', 'maxConcurrent'], () => 0],
    ['require maxAttempts 9', ['rules', 1, 'require', 'maxAttempts'], () => 9],
  ],
  [
    ['preferences extra key', ['preferences', 'extra'], () => 1],
    ['preferences models not a list', ['preferences', 'models'], () => 'gpt-5'],
    ['preferences harness unknown', ['preferences', 'harnesses'], () => ['cursor']],
    ['preferences nearResetMinutes 0', ['preferences', 'nearResetMinutes'], () => 0],
  ],
  [
    ['model extra key', ['models', 0, 'extra'], () => 1],
    ['model id upper case', ['models', 0, 'id'], () => 'Model'],
    ['model provider unknown', ['models', 0, 'provider'], () => 'google'],
    ['model nativeId empty', ['models', 0, 'nativeId'], () => ''],
    ['model alias empty', ['models', 0, 'alias'], () => ''],
    ['model resolvedVersion empty', ['models', 0, 'resolvedVersion'], () => ''],
    ['model note empty', ['models', 0, 'note'], () => ''],
    ['model harness unknown', ['models', 0, 'harnesses'], () => ['cursor']],
    ['model recommendedFor unknown', ['models', 0, 'recommendedFor'], () => ['speed']],
    ['model discouragedFor unknown', ['models', 0, 'discouragedFor'], () => ['speed']],
    ['model declaredAt absent', ['models', 0, 'declaredAt'], () => undefined],
  ],
];
const entryPairCases = entryFaultGroups.flatMap((group) => faultPairCases(CONFIG, group));

const configOutcome =
  (defaultMachineId: string | null, path?: string) =>
  (input: unknown): string => {
    const result = parseDelegationConfig(input, path === undefined ? { defaultMachineId } : { defaultMachineId, path });
    return `shape ${isDelegationConfigShape(input)} config ${valueDigest(result.config)} issues ${JSON.stringify(result.issues)}`;
  };

const machineCases = [
  ['a route without a machine id', { routes: [SECOND_ROUTE] }],
  ['a route with its own machine id', { routes: [ROUTE] }],
  ['a route without a machine id and other faults', { routes: [{ ...SECOND_ROUTE, extra: 1, harness: 'cursor' }] }],
  ['the whole config', CONFIG],
  ['a wrong shape', []],
] as const;

const CONFIG_OUTCOMES: Readonly<Record<string, string>> = {
  '(root) absent':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  '(root) undefined': 'shape false config 954101ab024c issues []',
  '(root) null':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  '(root) true':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  '(root) 0':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  '(root) -1':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  '(root) 1.5':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  '(root) NaN':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  '(root) Infinity':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  '(root) 2^53':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  '(root) empty string':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  '(root) blank string':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  '(root) text':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  '(root) text with a bell':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  '(root) text with a line break':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  '(root) empty array':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  '(root) array of text':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  '(root) empty object': 'shape true config 954101ab024c issues []',
  '(root) object with a key':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  '(root) unknown key':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  '(root) two unknown keys':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  '(root) wrapped in an array':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  '(root) every section absent': 'shape true config 954101ab024c issues []',
  'defaults absent': 'shape true config f0e61aad53dd issues []',
  'defaults undefined': 'shape true config f0e61aad53dd issues []',
  'defaults null':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults true':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults 0':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults -1':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults 1.5':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults NaN':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults Infinity':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults 2^53':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults empty string':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults blank string':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults text':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults text with a bell':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults text with a line break':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults empty array':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults array of text':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults empty object': 'shape true config f0e61aad53dd issues []',
  'defaults object with a key':
    'shape true config f0e61aad53dd issues [{"path":"delegation.defaults","reason":"unknown field(s): key"}]',
  'defaults unknown key':
    'shape true config a2e995fb4f20 issues [{"path":"delegation.defaults","reason":"unknown field(s): extra"}]',
  'defaults two unknown keys':
    'shape true config a2e995fb4f20 issues [{"path":"delegation.defaults","reason":"unknown field(s): extra, other"}]',
  'defaults wrapped in an array':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults.identityEvidence absent': 'shape true config 7a0e21ef1131 issues []',
  'defaults.identityEvidence undefined': 'shape true config 7a0e21ef1131 issues []',
  'defaults.identityEvidence null':
    'shape true config 7a0e21ef1131 issues [{"path":"delegation.defaults.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'defaults.identityEvidence true':
    'shape true config 7a0e21ef1131 issues [{"path":"delegation.defaults.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'defaults.identityEvidence 0':
    'shape true config 7a0e21ef1131 issues [{"path":"delegation.defaults.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'defaults.identityEvidence -1':
    'shape true config 7a0e21ef1131 issues [{"path":"delegation.defaults.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'defaults.identityEvidence 1.5':
    'shape true config 7a0e21ef1131 issues [{"path":"delegation.defaults.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'defaults.identityEvidence NaN':
    'shape true config 7a0e21ef1131 issues [{"path":"delegation.defaults.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'defaults.identityEvidence Infinity':
    'shape true config 7a0e21ef1131 issues [{"path":"delegation.defaults.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'defaults.identityEvidence 2^53':
    'shape true config 7a0e21ef1131 issues [{"path":"delegation.defaults.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'defaults.identityEvidence empty string':
    'shape true config 7a0e21ef1131 issues [{"path":"delegation.defaults.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'defaults.identityEvidence blank string':
    'shape true config 7a0e21ef1131 issues [{"path":"delegation.defaults.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'defaults.identityEvidence text':
    'shape true config 7a0e21ef1131 issues [{"path":"delegation.defaults.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'defaults.identityEvidence text with a bell':
    'shape true config 7a0e21ef1131 issues [{"path":"delegation.defaults.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'defaults.identityEvidence text with a line break':
    'shape true config 7a0e21ef1131 issues [{"path":"delegation.defaults.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'defaults.identityEvidence empty array':
    'shape true config 7a0e21ef1131 issues [{"path":"delegation.defaults.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'defaults.identityEvidence array of text':
    'shape true config 7a0e21ef1131 issues [{"path":"delegation.defaults.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'defaults.identityEvidence empty object':
    'shape true config 7a0e21ef1131 issues [{"path":"delegation.defaults.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'defaults.identityEvidence object with a key':
    'shape true config 7a0e21ef1131 issues [{"path":"delegation.defaults.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'defaults.identityEvidence literal declared': 'shape true config 7a0e21ef1131 issues []',
  'defaults.identityEvidence literal none':
    'shape true config 7a0e21ef1131 issues [{"path":"delegation.defaults.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'defaults.maxAttempts absent': 'shape true config 3f94048e4c3e issues []',
  'defaults.maxAttempts undefined': 'shape true config 3f94048e4c3e issues []',
  'defaults.maxAttempts null':
    'shape true config 3f94048e4c3e issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'defaults.maxAttempts true':
    'shape true config 3f94048e4c3e issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'defaults.maxAttempts 0':
    'shape true config 3f94048e4c3e issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'defaults.maxAttempts -1':
    'shape true config 3f94048e4c3e issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'defaults.maxAttempts 1.5':
    'shape true config 3f94048e4c3e issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'defaults.maxAttempts NaN':
    'shape true config 3f94048e4c3e issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'defaults.maxAttempts Infinity':
    'shape true config 3f94048e4c3e issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'defaults.maxAttempts 2^53':
    'shape true config 3f94048e4c3e issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'defaults.maxAttempts empty string':
    'shape true config 3f94048e4c3e issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'defaults.maxAttempts blank string':
    'shape true config 3f94048e4c3e issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'defaults.maxAttempts text':
    'shape true config 3f94048e4c3e issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'defaults.maxAttempts text with a bell':
    'shape true config 3f94048e4c3e issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'defaults.maxAttempts text with a line break':
    'shape true config 3f94048e4c3e issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'defaults.maxAttempts empty array':
    'shape true config 3f94048e4c3e issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'defaults.maxAttempts array of text':
    'shape true config 3f94048e4c3e issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'defaults.maxAttempts empty object':
    'shape true config 3f94048e4c3e issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'defaults.maxAttempts object with a key':
    'shape true config 3f94048e4c3e issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'defaults.maxAttempts range 0':
    'shape true config 3f94048e4c3e issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'defaults.maxAttempts range 1': 'shape true config 2b2af4031de5 issues []',
  'defaults.maxAttempts range 5': 'shape true config 4bd4a86b6ba1 issues []',
  'defaults.maxAttempts range 6':
    'shape true config 3f94048e4c3e issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'defaults.maxAttempts range 1.5':
    'shape true config 3f94048e4c3e issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'defaults.maxAttempts range -0':
    'shape true config 3f94048e4c3e issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'defaults.maxAttempts range MAX_SAFE_INTEGER':
    'shape true config 3f94048e4c3e issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'defaults.maxAttempts range MAX_SAFE_INTEGER + 2':
    'shape true config 3f94048e4c3e issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'defaults.maxAttempts range numeric text':
    'shape true config 3f94048e4c3e issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'defaults.maxConcurrentPerPool absent': 'shape true config 869257a1c0f4 issues []',
  'defaults.maxConcurrentPerPool undefined': 'shape true config 869257a1c0f4 issues []',
  'defaults.maxConcurrentPerPool null':
    'shape true config 869257a1c0f4 issues [{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"}]',
  'defaults.maxConcurrentPerPool true':
    'shape true config 869257a1c0f4 issues [{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"}]',
  'defaults.maxConcurrentPerPool 0':
    'shape true config 869257a1c0f4 issues [{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"}]',
  'defaults.maxConcurrentPerPool -1':
    'shape true config 869257a1c0f4 issues [{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"}]',
  'defaults.maxConcurrentPerPool 1.5':
    'shape true config 869257a1c0f4 issues [{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"}]',
  'defaults.maxConcurrentPerPool NaN':
    'shape true config 869257a1c0f4 issues [{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"}]',
  'defaults.maxConcurrentPerPool Infinity':
    'shape true config 869257a1c0f4 issues [{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"}]',
  'defaults.maxConcurrentPerPool 2^53':
    'shape true config 869257a1c0f4 issues [{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"}]',
  'defaults.maxConcurrentPerPool empty string':
    'shape true config 869257a1c0f4 issues [{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"}]',
  'defaults.maxConcurrentPerPool blank string':
    'shape true config 869257a1c0f4 issues [{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"}]',
  'defaults.maxConcurrentPerPool text':
    'shape true config 869257a1c0f4 issues [{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"}]',
  'defaults.maxConcurrentPerPool text with a bell':
    'shape true config 869257a1c0f4 issues [{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"}]',
  'defaults.maxConcurrentPerPool text with a line break':
    'shape true config 869257a1c0f4 issues [{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"}]',
  'defaults.maxConcurrentPerPool empty array':
    'shape true config 869257a1c0f4 issues [{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"}]',
  'defaults.maxConcurrentPerPool array of text':
    'shape true config 869257a1c0f4 issues [{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"}]',
  'defaults.maxConcurrentPerPool empty object':
    'shape true config 869257a1c0f4 issues [{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"}]',
  'defaults.maxConcurrentPerPool object with a key':
    'shape true config 869257a1c0f4 issues [{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"}]',
  'defaults.maxConcurrentPerPool range 0':
    'shape true config 869257a1c0f4 issues [{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"}]',
  'defaults.maxConcurrentPerPool range 1': 'shape true config 869257a1c0f4 issues []',
  'defaults.maxConcurrentPerPool range 8': 'shape true config e10e22f7c29f issues []',
  'defaults.maxConcurrentPerPool range 9':
    'shape true config 869257a1c0f4 issues [{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"}]',
  'defaults.maxConcurrentPerPool range 1.5':
    'shape true config 869257a1c0f4 issues [{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"}]',
  'defaults.maxConcurrentPerPool range -0':
    'shape true config 869257a1c0f4 issues [{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"}]',
  'defaults.maxConcurrentPerPool range MAX_SAFE_INTEGER':
    'shape true config 869257a1c0f4 issues [{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"}]',
  'defaults.maxConcurrentPerPool range MAX_SAFE_INTEGER + 2':
    'shape true config 869257a1c0f4 issues [{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"}]',
  'defaults.maxConcurrentPerPool range numeric text':
    'shape true config 869257a1c0f4 issues [{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"}]',
  'defaults.qualificationTtlSeconds absent': 'shape true config 65b67e8e37a6 issues []',
  'defaults.qualificationTtlSeconds undefined': 'shape true config 65b67e8e37a6 issues []',
  'defaults.qualificationTtlSeconds null':
    'shape true config 65b67e8e37a6 issues [{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults.qualificationTtlSeconds true':
    'shape true config 65b67e8e37a6 issues [{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults.qualificationTtlSeconds 0':
    'shape true config 65b67e8e37a6 issues [{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults.qualificationTtlSeconds -1':
    'shape true config 65b67e8e37a6 issues [{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults.qualificationTtlSeconds 1.5':
    'shape true config 65b67e8e37a6 issues [{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults.qualificationTtlSeconds NaN':
    'shape true config 65b67e8e37a6 issues [{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults.qualificationTtlSeconds Infinity':
    'shape true config 65b67e8e37a6 issues [{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults.qualificationTtlSeconds 2^53':
    'shape true config 65b67e8e37a6 issues [{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults.qualificationTtlSeconds empty string':
    'shape true config 65b67e8e37a6 issues [{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults.qualificationTtlSeconds blank string':
    'shape true config 65b67e8e37a6 issues [{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults.qualificationTtlSeconds text':
    'shape true config 65b67e8e37a6 issues [{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults.qualificationTtlSeconds text with a bell':
    'shape true config 65b67e8e37a6 issues [{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults.qualificationTtlSeconds text with a line break':
    'shape true config 65b67e8e37a6 issues [{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults.qualificationTtlSeconds empty array':
    'shape true config 65b67e8e37a6 issues [{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults.qualificationTtlSeconds array of text':
    'shape true config 65b67e8e37a6 issues [{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults.qualificationTtlSeconds empty object':
    'shape true config 65b67e8e37a6 issues [{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults.qualificationTtlSeconds object with a key':
    'shape true config 65b67e8e37a6 issues [{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults.qualificationTtlSeconds range 59':
    'shape true config 65b67e8e37a6 issues [{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults.qualificationTtlSeconds range 60': 'shape true config 36aad63afbdd issues []',
  'defaults.qualificationTtlSeconds range 3600': 'shape true config 5080061caf3b issues []',
  'defaults.qualificationTtlSeconds range 3601':
    'shape true config 65b67e8e37a6 issues [{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults.qualificationTtlSeconds range 60.5':
    'shape true config 65b67e8e37a6 issues [{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults.qualificationTtlSeconds range -0':
    'shape true config 65b67e8e37a6 issues [{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults.qualificationTtlSeconds range MAX_SAFE_INTEGER':
    'shape true config 65b67e8e37a6 issues [{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults.qualificationTtlSeconds range MAX_SAFE_INTEGER + 2':
    'shape true config 65b67e8e37a6 issues [{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults.qualificationTtlSeconds range numeric text':
    'shape true config 65b67e8e37a6 issues [{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults.reservePercent absent': 'shape true config 7b3fd630c2a0 issues []',
  'defaults.reservePercent undefined': 'shape true config 7b3fd630c2a0 issues []',
  'defaults.reservePercent null':
    'shape true config 7b3fd630c2a0 issues [{"path":"delegation.defaults.reservePercent","reason":"must be a number between 0 and 90"}]',
  'defaults.reservePercent true':
    'shape true config 7b3fd630c2a0 issues [{"path":"delegation.defaults.reservePercent","reason":"must be a number between 0 and 90"}]',
  'defaults.reservePercent 0': 'shape true config 606321dae264 issues []',
  'defaults.reservePercent -1':
    'shape true config 7b3fd630c2a0 issues [{"path":"delegation.defaults.reservePercent","reason":"must be a number between 0 and 90"}]',
  'defaults.reservePercent 1.5': 'shape true config d2602f3c5cdc issues []',
  'defaults.reservePercent NaN':
    'shape true config 7b3fd630c2a0 issues [{"path":"delegation.defaults.reservePercent","reason":"must be a number between 0 and 90"}]',
  'defaults.reservePercent Infinity':
    'shape true config 7b3fd630c2a0 issues [{"path":"delegation.defaults.reservePercent","reason":"must be a number between 0 and 90"}]',
  'defaults.reservePercent 2^53':
    'shape true config 7b3fd630c2a0 issues [{"path":"delegation.defaults.reservePercent","reason":"must be a number between 0 and 90"}]',
  'defaults.reservePercent empty string':
    'shape true config 7b3fd630c2a0 issues [{"path":"delegation.defaults.reservePercent","reason":"must be a number between 0 and 90"}]',
  'defaults.reservePercent blank string':
    'shape true config 7b3fd630c2a0 issues [{"path":"delegation.defaults.reservePercent","reason":"must be a number between 0 and 90"}]',
  'defaults.reservePercent text':
    'shape true config 7b3fd630c2a0 issues [{"path":"delegation.defaults.reservePercent","reason":"must be a number between 0 and 90"}]',
  'defaults.reservePercent text with a bell':
    'shape true config 7b3fd630c2a0 issues [{"path":"delegation.defaults.reservePercent","reason":"must be a number between 0 and 90"}]',
  'defaults.reservePercent text with a line break':
    'shape true config 7b3fd630c2a0 issues [{"path":"delegation.defaults.reservePercent","reason":"must be a number between 0 and 90"}]',
  'defaults.reservePercent empty array':
    'shape true config 7b3fd630c2a0 issues [{"path":"delegation.defaults.reservePercent","reason":"must be a number between 0 and 90"}]',
  'defaults.reservePercent array of text':
    'shape true config 7b3fd630c2a0 issues [{"path":"delegation.defaults.reservePercent","reason":"must be a number between 0 and 90"}]',
  'defaults.reservePercent empty object':
    'shape true config 7b3fd630c2a0 issues [{"path":"delegation.defaults.reservePercent","reason":"must be a number between 0 and 90"}]',
  'defaults.reservePercent object with a key':
    'shape true config 7b3fd630c2a0 issues [{"path":"delegation.defaults.reservePercent","reason":"must be a number between 0 and 90"}]',
  'defaults.reservePercent percent 90': 'shape true config 07c2ae631612 issues []',
  'defaults.reservePercent percent 90.5':
    'shape true config 7b3fd630c2a0 issues [{"path":"delegation.defaults.reservePercent","reason":"must be a number between 0 and 90"}]',
  'defaults.reservePercent percent 0.5': 'shape true config 9b9977eeba95 issues []',
  'defaults.reservePercent percent -0': 'shape true config fd615537e257 issues []',
  'routes absent': 'shape true config a3f9b8b8e18b issues []',
  'routes undefined': 'shape true config a3f9b8b8e18b issues []',
  'routes null':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'routes true':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'routes 0':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'routes -1':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'routes 1.5':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'routes NaN':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'routes Infinity':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'routes 2^53':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'routes empty string':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'routes blank string':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'routes text':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'routes text with a bell':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'routes text with a line break':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'routes empty array': 'shape true config a3f9b8b8e18b issues []',
  'routes array of text':
    'shape true config a3f9b8b8e18b issues [{"path":"delegation.routes[0]","reason":"must be an object"}]',
  'routes empty object':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'routes object with a key':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'routes 64 entries':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[1]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[2]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[3]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[4]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[5]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[6]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[7]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[8]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[9]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[10]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[11]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[12]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[13]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[14]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[15]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[16]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[17]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[18]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[19]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[20]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[21]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[22]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[23]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[24]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[25]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[26]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[27]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[28]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[29]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[30]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[31]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[32]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[33]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[34]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[35]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[36]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[37]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[38]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[39]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[40]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[41]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[42]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[43]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[44]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[45]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[46]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[47]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[48]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[49]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[50]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[51]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[52]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[53]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[54]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[55]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[56]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[57]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[58]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[59]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[60]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[61]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[62]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[63]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"}]',
  'routes 65 entries':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[1]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[2]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[3]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[4]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[5]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[6]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[7]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[8]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[9]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[10]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[11]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[12]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[13]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[14]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[15]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[16]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[17]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[18]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[19]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[20]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[21]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[22]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[23]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[24]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[25]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[26]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[27]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[28]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[29]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[30]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[31]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[32]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[33]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[34]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[35]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[36]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[37]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[38]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[39]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[40]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[41]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[42]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[43]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[44]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[45]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[46]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[47]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[48]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[49]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[50]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[51]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[52]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[53]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[54]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[55]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[56]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[57]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[58]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[59]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[60]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[61]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[62]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[63]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.routes[64]","reason":"exceeds the 64-entry bound; ignored"}]',
  'routes hole first':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"must be an object"}]',
  'routes undefined entry':
    'shape true config a2e995fb4f20 issues [{"path":"delegation.routes[2]","reason":"must be an object"}]',
  'routes first entry twice':
    'shape true config a2e995fb4f20 issues [{"path":"delegation.routes[1]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"}]',
  'routes 65 distinct routes':
    'shape true config da5b7df2e6d2 issues [{"path":"delegation.routes[64]","reason":"exceeds the 64-entry bound; ignored"}]',
  'routes.0 absent':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"must be an object"}]',
  'routes.0 undefined':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"must be an object"}]',
  'routes.0 null':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"must be an object"}]',
  'routes.0 true':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"must be an object"}]',
  'routes.0 0': 'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"must be an object"}]',
  'routes.0 -1': 'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"must be an object"}]',
  'routes.0 1.5':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"must be an object"}]',
  'routes.0 NaN':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"must be an object"}]',
  'routes.0 Infinity':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"must be an object"}]',
  'routes.0 2^53':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"must be an object"}]',
  'routes.0 empty string':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"must be an object"}]',
  'routes.0 blank string':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"must be an object"}]',
  'routes.0 text':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"must be an object"}]',
  'routes.0 text with a bell':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"must be an object"}]',
  'routes.0 text with a line break':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"must be an object"}]',
  'routes.0 empty array':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"must be an object"}]',
  'routes.0 array of text':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"must be an object"}]',
  'routes.0 empty object':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.0 object with a key':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"unknown field(s): key"},{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.0 unknown key':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"unknown field(s): extra"}]',
  'routes.0 two unknown keys':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"unknown field(s): extra, other"}]',
  'routes.0 wrapped in an array':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"must be an object"}]',
  'routes.0.harness absent':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.0.harness undefined':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.0.harness null':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.0.harness true':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.0.harness 0':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.0.harness -1':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.0.harness 1.5':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.0.harness NaN':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.0.harness Infinity':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.0.harness 2^53':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.0.harness empty string':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.0.harness blank string':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.0.harness text':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.0.harness text with a bell':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.0.harness text with a line break':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.0.harness empty array':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.0.harness array of text':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.0.harness empty object':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.0.harness object with a key':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.0.harness literal claude-code': 'shape true config a2e995fb4f20 issues []',
  'routes.0.harness literal codex': 'shape true config 1169b3437b3d issues []',
  'routes.0.harness literal cursor':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.0.accountScope absent':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.accountScope undefined':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.accountScope null':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.accountScope true':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.accountScope 0':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.accountScope -1':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.accountScope 1.5':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.accountScope NaN':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.accountScope Infinity':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.accountScope 2^53':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.accountScope empty string':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.accountScope blank string':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.accountScope text': 'shape true config d7e8b18430df issues []',
  'routes.0.accountScope text with a bell':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.accountScope text with a line break':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.accountScope empty array':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.accountScope array of text':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.accountScope empty object':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.accountScope object with a key':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.accountScope 256 characters': 'shape true config 0a7c7f34c560 issues []',
  'routes.0.accountScope 257 characters':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.accountScope 255 characters and a surrogate pair':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.accountScope text with a C1 control':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.accountScope text with a DEL':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.accountScope text with a tab':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.accountScope text with a carriage return':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.accountScope padded text': 'shape true config 8d49f94998ec issues []',
  'routes.0.context absent':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.0.context undefined':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.0.context null':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.0.context true':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.0.context 0':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.0.context -1':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.0.context 1.5':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.0.context NaN':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.0.context Infinity':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.0.context 2^53':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.0.context empty string':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.0.context blank string':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.0.context text':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.0.context text with a bell':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.0.context text with a line break':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.0.context empty array':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.0.context array of text':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.0.context empty object':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.0.context object with a key':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.0.context literal professional': 'shape true config 39e067da6ba8 issues []',
  'routes.0.context literal personal': 'shape true config a2e995fb4f20 issues []',
  'routes.0.context literal work':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.0.machineId absent': 'shape true config a2e995fb4f20 issues []',
  'routes.0.machineId undefined': 'shape true config a2e995fb4f20 issues []',
  'routes.0.machineId null':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.machineId true':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.machineId 0':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.machineId -1':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.machineId 1.5':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.machineId NaN':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.machineId Infinity':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.machineId 2^53':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.machineId empty string':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.machineId blank string':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.machineId text': 'shape true config 2d7fc1453af3 issues []',
  'routes.0.machineId text with a bell':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.machineId text with a line break':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.machineId empty array':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.machineId array of text':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.machineId empty object':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.machineId object with a key':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.machineId 256 characters': 'shape true config a483050478e9 issues []',
  'routes.0.machineId 257 characters':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.machineId 255 characters and a surrogate pair':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.machineId text with a C1 control':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.machineId text with a DEL':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.machineId text with a tab':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.machineId text with a carriage return':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.machineId padded text': 'shape true config 11b42e8dbfb8 issues []',
  'routes.0.label absent': 'shape true config 063ebfd36b9c issues []',
  'routes.0.label undefined': 'shape true config 063ebfd36b9c issues []',
  'routes.0.label null': 'shape true config 063ebfd36b9c issues []',
  'routes.0.label true':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.label 0':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.label -1':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.label 1.5':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.label NaN':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.label Infinity':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.label 2^53':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.label empty string':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.label blank string':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.label text': 'shape true config b837248b4b84 issues []',
  'routes.0.label text with a bell':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.label text with a line break':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.label empty array':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.label array of text':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.label empty object':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.label object with a key':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.label 256 characters': 'shape true config d90a8aede195 issues []',
  'routes.0.label 257 characters':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.label 255 characters and a surrogate pair':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.label text with a C1 control':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.label text with a DEL':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.label text with a tab':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.label text with a carriage return':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.0.label padded text': 'shape true config f47b9e3d3a8b issues []',
  'routes.0.reservePercent absent': 'shape true config 4921eb96d2d2 issues []',
  'routes.0.reservePercent undefined': 'shape true config 4921eb96d2d2 issues []',
  'routes.0.reservePercent null':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.0.reservePercent true':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.0.reservePercent 0': 'shape true config eab373f4d3f0 issues []',
  'routes.0.reservePercent -1':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.0.reservePercent 1.5': 'shape true config 05e54cd51a19 issues []',
  'routes.0.reservePercent NaN':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.0.reservePercent Infinity':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.0.reservePercent 2^53':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.0.reservePercent empty string':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.0.reservePercent blank string':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.0.reservePercent text':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.0.reservePercent text with a bell':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.0.reservePercent text with a line break':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.0.reservePercent empty array':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.0.reservePercent array of text':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.0.reservePercent empty object':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.0.reservePercent object with a key':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.0.reservePercent percent 90': 'shape true config 6c30b6db71c1 issues []',
  'routes.0.reservePercent percent 90.5':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.0.reservePercent percent 0.5': 'shape true config 65b30dc82d90 issues []',
  'routes.0.reservePercent percent -0': 'shape true config 8e5bf5a6633d issues []',
  'routes.0.maxConcurrent absent': 'shape true config a7688b2b1a9b issues []',
  'routes.0.maxConcurrent undefined': 'shape true config a7688b2b1a9b issues []',
  'routes.0.maxConcurrent null':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.0.maxConcurrent true':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.0.maxConcurrent 0':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.0.maxConcurrent -1':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.0.maxConcurrent 1.5':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.0.maxConcurrent NaN':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.0.maxConcurrent Infinity':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.0.maxConcurrent 2^53':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.0.maxConcurrent empty string':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.0.maxConcurrent blank string':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.0.maxConcurrent text':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.0.maxConcurrent text with a bell':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.0.maxConcurrent text with a line break':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.0.maxConcurrent empty array':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.0.maxConcurrent array of text':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.0.maxConcurrent empty object':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.0.maxConcurrent object with a key':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.0.maxConcurrent range 0':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.0.maxConcurrent range 1': 'shape true config 4e3c59f54f7e issues []',
  'routes.0.maxConcurrent range 8': 'shape true config d1f3ef01a1e1 issues []',
  'routes.0.maxConcurrent range 9':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.0.maxConcurrent range 1.5':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.0.maxConcurrent range -0':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.0.maxConcurrent range MAX_SAFE_INTEGER':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.0.maxConcurrent range MAX_SAFE_INTEGER + 2':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.0.maxConcurrent range numeric text':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.1 absent':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1]","reason":"must be an object"}]',
  'routes.1 undefined':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1]","reason":"must be an object"}]',
  'routes.1 null':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1]","reason":"must be an object"}]',
  'routes.1 true':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1]","reason":"must be an object"}]',
  'routes.1 0': 'shape true config ae374853e15f issues [{"path":"delegation.routes[1]","reason":"must be an object"}]',
  'routes.1 -1': 'shape true config ae374853e15f issues [{"path":"delegation.routes[1]","reason":"must be an object"}]',
  'routes.1 1.5':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1]","reason":"must be an object"}]',
  'routes.1 NaN':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1]","reason":"must be an object"}]',
  'routes.1 Infinity':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1]","reason":"must be an object"}]',
  'routes.1 2^53':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1]","reason":"must be an object"}]',
  'routes.1 empty string':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1]","reason":"must be an object"}]',
  'routes.1 blank string':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1]","reason":"must be an object"}]',
  'routes.1 text':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1]","reason":"must be an object"}]',
  'routes.1 text with a bell':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1]","reason":"must be an object"}]',
  'routes.1 text with a line break':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1]","reason":"must be an object"}]',
  'routes.1 empty array':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1]","reason":"must be an object"}]',
  'routes.1 array of text':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1]","reason":"must be an object"}]',
  'routes.1 empty object':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].harness","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.routes[1].accountScope","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.routes[1].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.1 object with a key':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1]","reason":"unknown field(s): key"},{"path":"delegation.routes[1].harness","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.routes[1].accountScope","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.routes[1].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.1 unknown key':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1]","reason":"unknown field(s): extra"}]',
  'routes.1 two unknown keys':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1]","reason":"unknown field(s): extra, other"}]',
  'routes.1 wrapped in an array':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1]","reason":"must be an object"}]',
  'routes.1.harness absent':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.1.harness undefined':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.1.harness null':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.1.harness true':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.1.harness 0':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.1.harness -1':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.1.harness 1.5':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.1.harness NaN':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.1.harness Infinity':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.1.harness 2^53':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.1.harness empty string':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.1.harness blank string':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.1.harness text':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.1.harness text with a bell':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.1.harness text with a line break':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.1.harness empty array':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.1.harness array of text':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.1.harness empty object':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.1.harness object with a key':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.1.harness literal claude-code': 'shape true config 9927b06d0222 issues []',
  'routes.1.harness literal codex': 'shape true config a2e995fb4f20 issues []',
  'routes.1.harness literal cursor':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'routes.1.accountScope absent':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.accountScope undefined':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.accountScope null':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.accountScope true':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.accountScope 0':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.accountScope -1':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.accountScope 1.5':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.accountScope NaN':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.accountScope Infinity':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.accountScope 2^53':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.accountScope empty string':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.accountScope blank string':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.accountScope text': 'shape true config 407cde21c04d issues []',
  'routes.1.accountScope text with a bell':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.accountScope text with a line break':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.accountScope empty array':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.accountScope array of text':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.accountScope empty object':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.accountScope object with a key':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.accountScope 256 characters': 'shape true config 6a052011543e issues []',
  'routes.1.accountScope 257 characters':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.accountScope 255 characters and a surrogate pair':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.accountScope text with a C1 control':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.accountScope text with a DEL':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.accountScope text with a tab':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.accountScope text with a carriage return':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.accountScope padded text': 'shape true config b55ac912d182 issues []',
  'routes.1.context absent':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.1.context undefined':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.1.context null':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.1.context true':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.1.context 0':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.1.context -1':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.1.context 1.5':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.1.context NaN':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.1.context Infinity':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.1.context 2^53':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.1.context empty string':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.1.context blank string':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.1.context text':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.1.context text with a bell':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.1.context text with a line break':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.1.context empty array':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.1.context array of text':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.1.context empty object':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.1.context object with a key':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.1.context literal professional': 'shape true config a2e995fb4f20 issues []',
  'routes.1.context literal personal': 'shape true config 8b7a2bfda178 issues []',
  'routes.1.context literal work':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].context","reason":"must be \'professional\', \'personal\'"}]',
  'routes.1.machineId absent': 'shape true config a2e995fb4f20 issues []',
  'routes.1.machineId undefined': 'shape true config a2e995fb4f20 issues []',
  'routes.1.machineId null':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.machineId true':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.machineId 0':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.machineId -1':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.machineId 1.5':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.machineId NaN':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.machineId Infinity':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.machineId 2^53':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.machineId empty string':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.machineId blank string':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.machineId text': 'shape true config a3a6a5dc9418 issues []',
  'routes.1.machineId text with a bell':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.machineId text with a line break':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.machineId empty array':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.machineId array of text':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.machineId empty object':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.machineId object with a key':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.machineId 256 characters': 'shape true config 2d218e6ba204 issues []',
  'routes.1.machineId 257 characters':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.machineId 255 characters and a surrogate pair':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.machineId text with a C1 control':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.machineId text with a DEL':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.machineId text with a tab':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.machineId text with a carriage return':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.machineId padded text': 'shape true config 7936b1d00547 issues []',
  'routes.1.label absent': 'shape true config a2e995fb4f20 issues []',
  'routes.1.label undefined': 'shape true config a2e995fb4f20 issues []',
  'routes.1.label null': 'shape true config a2e995fb4f20 issues []',
  'routes.1.label true':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.label 0':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.label -1':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.label 1.5':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.label NaN':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.label Infinity':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.label 2^53':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.label empty string':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.label blank string':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.label text': 'shape true config ffbd7b8a01d9 issues []',
  'routes.1.label text with a bell':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.label text with a line break':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.label empty array':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.label array of text':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.label empty object':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.label object with a key':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.label 256 characters': 'shape true config 63a4346c91da issues []',
  'routes.1.label 257 characters':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.label 255 characters and a surrogate pair':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.label text with a C1 control':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.label text with a DEL':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.label text with a tab':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.label text with a carriage return':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'routes.1.label padded text': 'shape true config 2fb0752c8f69 issues []',
  'routes.1.reservePercent absent': 'shape true config a2e995fb4f20 issues []',
  'routes.1.reservePercent undefined': 'shape true config a2e995fb4f20 issues []',
  'routes.1.reservePercent null':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.1.reservePercent true':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.1.reservePercent 0': 'shape true config 8db1139343a3 issues []',
  'routes.1.reservePercent -1':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.1.reservePercent 1.5': 'shape true config ffa3c2258226 issues []',
  'routes.1.reservePercent NaN':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.1.reservePercent Infinity':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.1.reservePercent 2^53':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.1.reservePercent empty string':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.1.reservePercent blank string':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.1.reservePercent text':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.1.reservePercent text with a bell':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.1.reservePercent text with a line break':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.1.reservePercent empty array':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.1.reservePercent array of text':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.1.reservePercent empty object':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.1.reservePercent object with a key':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.1.reservePercent percent 90': 'shape true config a837696f48ac issues []',
  'routes.1.reservePercent percent 90.5':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].reservePercent","reason":"must be a number between 0 and 90"}]',
  'routes.1.reservePercent percent 0.5': 'shape true config 24b6d219f48d issues []',
  'routes.1.reservePercent percent -0': 'shape true config 20492c4e17df issues []',
  'routes.1.maxConcurrent absent': 'shape true config a2e995fb4f20 issues []',
  'routes.1.maxConcurrent undefined': 'shape true config a2e995fb4f20 issues []',
  'routes.1.maxConcurrent null':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.1.maxConcurrent true':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.1.maxConcurrent 0':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.1.maxConcurrent -1':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.1.maxConcurrent 1.5':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.1.maxConcurrent NaN':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.1.maxConcurrent Infinity':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.1.maxConcurrent 2^53':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.1.maxConcurrent empty string':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.1.maxConcurrent blank string':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.1.maxConcurrent text':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.1.maxConcurrent text with a bell':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.1.maxConcurrent text with a line break':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.1.maxConcurrent empty array':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.1.maxConcurrent array of text':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.1.maxConcurrent empty object':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.1.maxConcurrent object with a key':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.1.maxConcurrent range 0':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.1.maxConcurrent range 1': 'shape true config eb2ec0401577 issues []',
  'routes.1.maxConcurrent range 8': 'shape true config 643d2a0cd7ab issues []',
  'routes.1.maxConcurrent range 9':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.1.maxConcurrent range 1.5':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.1.maxConcurrent range -0':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.1.maxConcurrent range MAX_SAFE_INTEGER':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.1.maxConcurrent range MAX_SAFE_INTEGER + 2':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'routes.1.maxConcurrent range numeric text':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'rules absent': 'shape true config 15dbe08f3e13 issues []',
  'rules undefined': 'shape true config 15dbe08f3e13 issues []',
  'rules null':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'rules true':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'rules 0':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'rules -1':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'rules 1.5':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'rules NaN':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'rules Infinity':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'rules 2^53':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'rules empty string':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'rules blank string':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'rules text':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'rules text with a bell':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'rules text with a line break':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'rules empty array': 'shape true config 15dbe08f3e13 issues []',
  'rules array of text':
    'shape true config 15dbe08f3e13 issues [{"path":"delegation.rules[0]","reason":"must be an object"}]',
  'rules empty object':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'rules object with a key':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'rules 64 entries':
    'shape true config fc09ab2075cf issues [{"path":"delegation.rules[1]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[2]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[3]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[4]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[5]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[6]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[7]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[8]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[9]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[10]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[11]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[12]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[13]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[14]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[15]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[16]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[17]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[18]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[19]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[20]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[21]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[22]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[23]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[24]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[25]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[26]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[27]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[28]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[29]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[30]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[31]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[32]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[33]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[34]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[35]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[36]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[37]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[38]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[39]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[40]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[41]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[42]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[43]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[44]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[45]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[46]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[47]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[48]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[49]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[50]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[51]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[52]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[53]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[54]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[55]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[56]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[57]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[58]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[59]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[60]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[61]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[62]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[63]","reason":"duplicates rules[0] (same id); ignored"}]',
  'rules 65 entries':
    'shape true config fc09ab2075cf issues [{"path":"delegation.rules[1]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[2]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[3]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[4]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[5]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[6]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[7]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[8]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[9]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[10]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[11]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[12]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[13]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[14]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[15]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[16]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[17]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[18]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[19]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[20]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[21]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[22]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[23]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[24]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[25]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[26]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[27]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[28]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[29]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[30]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[31]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[32]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[33]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[34]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[35]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[36]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[37]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[38]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[39]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[40]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[41]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[42]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[43]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[44]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[45]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[46]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[47]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[48]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[49]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[50]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[51]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[52]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[53]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[54]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[55]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[56]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[57]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[58]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[59]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[60]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[61]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[62]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[63]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.rules[64]","reason":"exceeds the 64-entry bound; ignored"}]',
  'rules hole first':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"must be an object"}]',
  'rules undefined entry':
    'shape true config a2e995fb4f20 issues [{"path":"delegation.rules[3]","reason":"must be an object"}]',
  'rules first entry twice':
    'shape true config a2e995fb4f20 issues [{"path":"delegation.rules[1]","reason":"duplicates rules[0] (same id); ignored"}]',
  'rules 65 distinct rules':
    'shape true config 752628db56bb issues [{"path":"delegation.rules[64]","reason":"exceeds the 64-entry bound; ignored"}]',
  'rules.0 absent':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"must be an object"}]',
  'rules.0 undefined':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"must be an object"}]',
  'rules.0 null': 'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"must be an object"}]',
  'rules.0 true': 'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"must be an object"}]',
  'rules.0 0': 'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"must be an object"}]',
  'rules.0 -1': 'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"must be an object"}]',
  'rules.0 1.5': 'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"must be an object"}]',
  'rules.0 NaN': 'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"must be an object"}]',
  'rules.0 Infinity':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"must be an object"}]',
  'rules.0 2^53': 'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"must be an object"}]',
  'rules.0 empty string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"must be an object"}]',
  'rules.0 blank string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"must be an object"}]',
  'rules.0 text': 'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"must be an object"}]',
  'rules.0 text with a bell':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"must be an object"}]',
  'rules.0 text with a line break':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"must be an object"}]',
  'rules.0 empty array':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"must be an object"}]',
  'rules.0 array of text':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"must be an object"}]',
  'rules.0 empty object':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"},{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.0 object with a key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"unknown field(s): key"},{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"},{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.0 unknown key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"unknown field(s): extra"}]',
  'rules.0 two unknown keys':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"unknown field(s): extra, other"}]',
  'rules.0 wrapped in an array':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"must be an object"}]',
  'rules.0.id absent':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'rules.0.id undefined':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'rules.0.id null':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'rules.0.id true':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'rules.0.id 0':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'rules.0.id -1':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'rules.0.id 1.5':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'rules.0.id NaN':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'rules.0.id Infinity':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'rules.0.id 2^53':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'rules.0.id empty string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'rules.0.id blank string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'rules.0.id text': 'shape true config 3209e911d92e issues []',
  'rules.0.id text with a bell':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'rules.0.id text with a line break':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'rules.0.id empty array':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'rules.0.id array of text':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'rules.0.id empty object':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'rules.0.id object with a key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'rules.0.id id of 64 characters': 'shape true config 7a8de678e98d issues []',
  'rules.0.id id of 65 characters':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'rules.0.id id starting with a dash':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'rules.0.id upper-case id':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'rules.0.effect absent':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.0.effect undefined':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.0.effect null':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.0.effect true':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.0.effect 0':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.0.effect -1':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.0.effect 1.5':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.0.effect NaN':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.0.effect Infinity':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.0.effect 2^53':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.0.effect empty string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.0.effect blank string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.0.effect text':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.0.effect text with a bell':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.0.effect text with a line break':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.0.effect empty array':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.0.effect array of text':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.0.effect empty object':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.0.effect object with a key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.0.effect literal forbid': 'shape true config a2e995fb4f20 issues []',
  'rules.0.effect literal restrict': 'shape true config c23f993d699a issues []',
  'rules.0.effect literal require':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].require","reason":"is required for a \'require\' rule"}]',
  'rules.0.effect literal allow':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.0.description absent': 'shape true config 35e79f81cd71 issues []',
  'rules.0.description undefined': 'shape true config 35e79f81cd71 issues []',
  'rules.0.description null': 'shape true config 35e79f81cd71 issues []',
  'rules.0.description true':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"}]',
  'rules.0.description 0':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"}]',
  'rules.0.description -1':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"}]',
  'rules.0.description 1.5':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"}]',
  'rules.0.description NaN':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"}]',
  'rules.0.description Infinity':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"}]',
  'rules.0.description 2^53':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"}]',
  'rules.0.description empty string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"}]',
  'rules.0.description blank string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"}]',
  'rules.0.description text': 'shape true config 9bc5b4fd6813 issues []',
  'rules.0.description text with a bell':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"}]',
  'rules.0.description text with a line break':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"}]',
  'rules.0.description empty array':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"}]',
  'rules.0.description array of text':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"}]',
  'rules.0.description empty object':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"}]',
  'rules.0.description object with a key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"}]',
  'rules.0.description 500 characters': 'shape true config 72f31d97deb7 issues []',
  'rules.0.description 501 characters':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"}]',
  'rules.0.description 499 characters and a surrogate pair':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"}]',
  'rules.0.description text with a C1 control':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"}]',
  'rules.0.description text with a DEL':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"}]',
  'rules.0.description text with a tab':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"}]',
  'rules.0.description text with a carriage return':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"}]',
  'rules.0.description padded text': 'shape true config 12f7a1e7a073 issues []',
  'rules.0.match absent': 'shape true config 465ec3de0404 issues []',
  'rules.0.match undefined': 'shape true config 465ec3de0404 issues []',
  'rules.0.match null':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"must be an object of match conditions"}]',
  'rules.0.match true':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"must be an object of match conditions"}]',
  'rules.0.match 0':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"must be an object of match conditions"}]',
  'rules.0.match -1':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"must be an object of match conditions"}]',
  'rules.0.match 1.5':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"must be an object of match conditions"}]',
  'rules.0.match NaN':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"must be an object of match conditions"}]',
  'rules.0.match Infinity':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"must be an object of match conditions"}]',
  'rules.0.match 2^53':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"must be an object of match conditions"}]',
  'rules.0.match empty string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"must be an object of match conditions"}]',
  'rules.0.match blank string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"must be an object of match conditions"}]',
  'rules.0.match text':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"must be an object of match conditions"}]',
  'rules.0.match text with a bell':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"must be an object of match conditions"}]',
  'rules.0.match text with a line break':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"must be an object of match conditions"}]',
  'rules.0.match empty array':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"must be an object of match conditions"}]',
  'rules.0.match array of text':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"must be an object of match conditions"}]',
  'rules.0.match empty object': 'shape true config 465ec3de0404 issues []',
  'rules.0.match object with a key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"unknown field(s): key"}]',
  'rules.0.match unknown key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"unknown field(s): extra"}]',
  'rules.0.match two unknown keys':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"unknown field(s): extra, other"}]',
  'rules.0.match wrapped in an array':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"must be an object of match conditions"}]',
  'rules.0.match.checkoutPath absent': 'shape true config bf5ebd916401 issues []',
  'rules.0.match.checkoutPath undefined': 'shape true config bf5ebd916401 issues []',
  'rules.0.match.checkoutPath null':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"}]',
  'rules.0.match.checkoutPath true':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"}]',
  'rules.0.match.checkoutPath 0':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"}]',
  'rules.0.match.checkoutPath -1':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"}]',
  'rules.0.match.checkoutPath 1.5':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"}]',
  'rules.0.match.checkoutPath NaN':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"}]',
  'rules.0.match.checkoutPath Infinity':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"}]',
  'rules.0.match.checkoutPath 2^53':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"}]',
  'rules.0.match.checkoutPath empty string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"}]',
  'rules.0.match.checkoutPath blank string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"}]',
  'rules.0.match.checkoutPath text':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"}]',
  'rules.0.match.checkoutPath text with a bell':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"}]',
  'rules.0.match.checkoutPath text with a line break':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"}]',
  'rules.0.match.checkoutPath empty array':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"}]',
  'rules.0.match.checkoutPath array of text':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"}]',
  'rules.0.match.checkoutPath empty object':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"}]',
  'rules.0.match.checkoutPath object with a key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"}]',
  'rules.0.match.checkoutPath root path': 'shape true config fd2711a2fa46 issues []',
  'rules.0.match.checkoutPath path with doubled and trailing slashes': 'shape true config 7f68e6896d42 issues []',
  'rules.0.match.checkoutPath path with a dot-dot segment':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"}]',
  'rules.0.match.checkoutPath relative path':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"}]',
  'rules.0.match.repository absent': 'shape true config ec46abec3fa5 issues []',
  'rules.0.match.repository undefined': 'shape true config ec46abec3fa5 issues []',
  'rules.0.match.repository null':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"}]',
  'rules.0.match.repository true':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"}]',
  'rules.0.match.repository 0':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"}]',
  'rules.0.match.repository -1':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"}]',
  'rules.0.match.repository 1.5':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"}]',
  'rules.0.match.repository NaN':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"}]',
  'rules.0.match.repository Infinity':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"}]',
  'rules.0.match.repository 2^53':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"}]',
  'rules.0.match.repository empty string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"}]',
  'rules.0.match.repository blank string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"}]',
  'rules.0.match.repository text':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"}]',
  'rules.0.match.repository text with a bell':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"}]',
  'rules.0.match.repository text with a line break':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"}]',
  'rules.0.match.repository empty array':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"}]',
  'rules.0.match.repository array of text':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"}]',
  'rules.0.match.repository empty object':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"}]',
  'rules.0.match.repository object with a key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"}]',
  'rules.0.match.repository owner only':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"}]',
  'rules.0.match.repository three segments':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"}]',
  'rules.0.match.repository with a space':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"}]',
  'rules.0.match.repository repository at the bound': 'shape true config 1aeea5d8c568 issues []',
  'rules.0.match.repository repository past the bound':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"}]',
  'rules.0.match.gitAuthorEmail absent': 'shape true config ad9ec39483c2 issues []',
  'rules.0.match.gitAuthorEmail undefined': 'shape true config ad9ec39483c2 issues []',
  'rules.0.match.gitAuthorEmail null':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.gitAuthorEmail true':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.gitAuthorEmail 0':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.gitAuthorEmail -1':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.gitAuthorEmail 1.5':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.gitAuthorEmail NaN':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.gitAuthorEmail Infinity':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.gitAuthorEmail 2^53':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.gitAuthorEmail empty string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.gitAuthorEmail blank string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.gitAuthorEmail text': 'shape true config f1d887768f50 issues []',
  'rules.0.match.gitAuthorEmail text with a bell':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.gitAuthorEmail text with a line break':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.gitAuthorEmail empty array':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.gitAuthorEmail array of text':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.gitAuthorEmail empty object':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.gitAuthorEmail object with a key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.gitAuthorEmail 256 characters': 'shape true config 8559ab280802 issues []',
  'rules.0.match.gitAuthorEmail 257 characters':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.gitAuthorEmail 255 characters and a surrogate pair':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.gitAuthorEmail text with a C1 control':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.gitAuthorEmail text with a DEL':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.gitAuthorEmail text with a tab':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.gitAuthorEmail text with a carriage return':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.gitAuthorEmail padded text': 'shape true config 0d7e51724cea issues []',
  'rules.0.match.githubAccount absent': 'shape true config 1b575f7a2b75 issues []',
  'rules.0.match.githubAccount undefined': 'shape true config 1b575f7a2b75 issues []',
  'rules.0.match.githubAccount null':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubAccount true':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubAccount 0':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubAccount -1':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubAccount 1.5':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubAccount NaN':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubAccount Infinity':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubAccount 2^53':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubAccount empty string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubAccount blank string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubAccount text': 'shape true config b68409475348 issues []',
  'rules.0.match.githubAccount text with a bell':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubAccount text with a line break':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubAccount empty array':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubAccount array of text':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubAccount empty object':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubAccount object with a key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubAccount 256 characters': 'shape true config 0ba5ab3a113d issues []',
  'rules.0.match.githubAccount 257 characters':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubAccount 255 characters and a surrogate pair':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubAccount text with a C1 control':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubAccount text with a DEL':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubAccount text with a tab':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubAccount text with a carriage return':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubAccount padded text': 'shape true config c063d684ffde issues []',
  'rules.0.match.githubOwner absent': 'shape true config 1f865963bce0 issues []',
  'rules.0.match.githubOwner undefined': 'shape true config 1f865963bce0 issues []',
  'rules.0.match.githubOwner null':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubOwner true':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubOwner 0':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubOwner -1':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubOwner 1.5':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubOwner NaN':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubOwner Infinity':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubOwner 2^53':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubOwner empty string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubOwner blank string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubOwner text': 'shape true config 849d45a3cfa7 issues []',
  'rules.0.match.githubOwner text with a bell':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubOwner text with a line break':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubOwner empty array':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubOwner array of text':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubOwner empty object':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubOwner object with a key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubOwner 256 characters': 'shape true config 8ab852e10bb5 issues []',
  'rules.0.match.githubOwner 257 characters':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubOwner 255 characters and a surrogate pair':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubOwner text with a C1 control':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubOwner text with a DEL':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubOwner text with a tab':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubOwner text with a carriage return':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.match.githubOwner padded text': 'shape true config 374822cc59ce issues []',
  'rules.0.routes absent': 'shape true config 7247b331c383 issues []',
  'rules.0.routes undefined': 'shape true config 7247b331c383 issues []',
  'rules.0.routes null':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes","reason":"must be an object of route selectors"}]',
  'rules.0.routes true':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes","reason":"must be an object of route selectors"}]',
  'rules.0.routes 0':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes","reason":"must be an object of route selectors"}]',
  'rules.0.routes -1':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes","reason":"must be an object of route selectors"}]',
  'rules.0.routes 1.5':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes","reason":"must be an object of route selectors"}]',
  'rules.0.routes NaN':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes","reason":"must be an object of route selectors"}]',
  'rules.0.routes Infinity':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes","reason":"must be an object of route selectors"}]',
  'rules.0.routes 2^53':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes","reason":"must be an object of route selectors"}]',
  'rules.0.routes empty string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes","reason":"must be an object of route selectors"}]',
  'rules.0.routes blank string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes","reason":"must be an object of route selectors"}]',
  'rules.0.routes text':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes","reason":"must be an object of route selectors"}]',
  'rules.0.routes text with a bell':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes","reason":"must be an object of route selectors"}]',
  'rules.0.routes text with a line break':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes","reason":"must be an object of route selectors"}]',
  'rules.0.routes empty array':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes","reason":"must be an object of route selectors"}]',
  'rules.0.routes array of text':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes","reason":"must be an object of route selectors"}]',
  'rules.0.routes empty object': 'shape true config 7b7d29119fcc issues []',
  'rules.0.routes object with a key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes","reason":"unknown field(s): key"}]',
  'rules.0.routes unknown key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes","reason":"unknown field(s): extra"}]',
  'rules.0.routes two unknown keys':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes","reason":"unknown field(s): extra, other"}]',
  'rules.0.routes wrapped in an array':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes","reason":"must be an object of route selectors"}]',
  'rules.0.routes.contexts absent': 'shape true config f6b8ada5823c issues []',
  'rules.0.routes.contexts undefined': 'shape true config f6b8ada5823c issues []',
  'rules.0.routes.contexts null':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.contexts","reason":"must be an array"}]',
  'rules.0.routes.contexts true':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.contexts","reason":"must be an array"}]',
  'rules.0.routes.contexts 0':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.contexts","reason":"must be an array"}]',
  'rules.0.routes.contexts -1':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.contexts","reason":"must be an array"}]',
  'rules.0.routes.contexts 1.5':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.contexts","reason":"must be an array"}]',
  'rules.0.routes.contexts NaN':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.contexts","reason":"must be an array"}]',
  'rules.0.routes.contexts Infinity':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.contexts","reason":"must be an array"}]',
  'rules.0.routes.contexts 2^53':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.contexts","reason":"must be an array"}]',
  'rules.0.routes.contexts empty string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.contexts","reason":"must be an array"}]',
  'rules.0.routes.contexts blank string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.contexts","reason":"must be an array"}]',
  'rules.0.routes.contexts text':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.contexts","reason":"must be an array"}]',
  'rules.0.routes.contexts text with a bell':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.contexts","reason":"must be an array"}]',
  'rules.0.routes.contexts text with a line break':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.contexts","reason":"must be an array"}]',
  'rules.0.routes.contexts empty array': 'shape true config fa0713912423 issues []',
  'rules.0.routes.contexts array of text':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"}]',
  'rules.0.routes.contexts empty object':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.contexts","reason":"must be an array"}]',
  'rules.0.routes.contexts object with a key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.contexts","reason":"must be an array"}]',
  'rules.0.routes.contexts 16 entries': 'shape true config a2e995fb4f20 issues []',
  'rules.0.routes.contexts 17 entries':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.contexts","reason":"must list at most 16 entries"}]',
  'rules.0.routes.contexts hole first':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"}]',
  'rules.0.routes.contexts undefined entry':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.contexts[1]","reason":"must be \'professional\', \'personal\'"}]',
  'rules.0.routes.contexts first entry twice': 'shape true config a2e995fb4f20 issues []',
  'rules.0.routes.contexts list of professional': 'shape true config 1ab356589314 issues []',
  'rules.0.routes.contexts list of work':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"}]',
  'rules.0.routes.harnesses absent': 'shape true config bfe0d8c107d2 issues []',
  'rules.0.routes.harnesses undefined': 'shape true config bfe0d8c107d2 issues []',
  'rules.0.routes.harnesses null':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.harnesses","reason":"must be an array"}]',
  'rules.0.routes.harnesses true':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.harnesses","reason":"must be an array"}]',
  'rules.0.routes.harnesses 0':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.harnesses","reason":"must be an array"}]',
  'rules.0.routes.harnesses -1':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.harnesses","reason":"must be an array"}]',
  'rules.0.routes.harnesses 1.5':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.harnesses","reason":"must be an array"}]',
  'rules.0.routes.harnesses NaN':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.harnesses","reason":"must be an array"}]',
  'rules.0.routes.harnesses Infinity':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.harnesses","reason":"must be an array"}]',
  'rules.0.routes.harnesses 2^53':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.harnesses","reason":"must be an array"}]',
  'rules.0.routes.harnesses empty string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.harnesses","reason":"must be an array"}]',
  'rules.0.routes.harnesses blank string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.harnesses","reason":"must be an array"}]',
  'rules.0.routes.harnesses text':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.harnesses","reason":"must be an array"}]',
  'rules.0.routes.harnesses text with a bell':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.harnesses","reason":"must be an array"}]',
  'rules.0.routes.harnesses text with a line break':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.harnesses","reason":"must be an array"}]',
  'rules.0.routes.harnesses empty array': 'shape true config e3397cf8a325 issues []',
  'rules.0.routes.harnesses array of text':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'rules.0.routes.harnesses empty object':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.harnesses","reason":"must be an array"}]',
  'rules.0.routes.harnesses object with a key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.harnesses","reason":"must be an array"}]',
  'rules.0.routes.harnesses 16 entries': 'shape true config aaba451dd3f4 issues []',
  'rules.0.routes.harnesses 17 entries':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.harnesses","reason":"must list at most 16 entries"}]',
  'rules.0.routes.harnesses hole first':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'rules.0.routes.harnesses undefined entry':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.harnesses[1]","reason":"must be \'claude-code\', \'codex\'"}]',
  'rules.0.routes.harnesses first entry twice': 'shape true config a2e995fb4f20 issues []',
  'rules.0.routes.harnesses list of claude-code': 'shape true config a2e995fb4f20 issues []',
  'rules.0.routes.harnesses list of opencode':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'rules.0.routes.accountScopes absent': 'shape true config 90d5e09a5f91 issues []',
  'rules.0.routes.accountScopes undefined': 'shape true config 90d5e09a5f91 issues []',
  'rules.0.routes.accountScopes null':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.accountScopes","reason":"must be an array"}]',
  'rules.0.routes.accountScopes true':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.accountScopes","reason":"must be an array"}]',
  'rules.0.routes.accountScopes 0':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.accountScopes","reason":"must be an array"}]',
  'rules.0.routes.accountScopes -1':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.accountScopes","reason":"must be an array"}]',
  'rules.0.routes.accountScopes 1.5':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.accountScopes","reason":"must be an array"}]',
  'rules.0.routes.accountScopes NaN':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.accountScopes","reason":"must be an array"}]',
  'rules.0.routes.accountScopes Infinity':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.accountScopes","reason":"must be an array"}]',
  'rules.0.routes.accountScopes 2^53':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.accountScopes","reason":"must be an array"}]',
  'rules.0.routes.accountScopes empty string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.accountScopes","reason":"must be an array"}]',
  'rules.0.routes.accountScopes blank string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.accountScopes","reason":"must be an array"}]',
  'rules.0.routes.accountScopes text':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.accountScopes","reason":"must be an array"}]',
  'rules.0.routes.accountScopes text with a bell':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.accountScopes","reason":"must be an array"}]',
  'rules.0.routes.accountScopes text with a line break':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.accountScopes","reason":"must be an array"}]',
  'rules.0.routes.accountScopes empty array': 'shape true config 13de41301b4c issues []',
  'rules.0.routes.accountScopes array of text': 'shape true config 9191131b655d issues []',
  'rules.0.routes.accountScopes empty object':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.accountScopes","reason":"must be an array"}]',
  'rules.0.routes.accountScopes object with a key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.accountScopes","reason":"must be an array"}]',
  'rules.0.routes.accountScopes 16 entries': 'shape true config af563d33b86f issues []',
  'rules.0.routes.accountScopes 17 entries':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.accountScopes","reason":"must list at most 16 entries"}]',
  'rules.0.routes.accountScopes hole first':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.accountScopes[0]","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.routes.accountScopes undefined entry':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.accountScopes[1]","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.routes.accountScopes first entry twice': 'shape true config a2e995fb4f20 issues []',
  'rules.0.routes.accountScopes list of   ':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.accountScopes[0]","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.routes.accountScopes entry 256 characters': 'shape true config 6cccf608b551 issues []',
  'rules.0.routes.accountScopes entry 257 characters':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.accountScopes[0]","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.routes.accountScopes entry 255 characters and a surrogate pair':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.accountScopes[0]","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.routes.accountScopes entry text with a C1 control':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.accountScopes[0]","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.routes.accountScopes entry text with a DEL':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.accountScopes[0]","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.routes.accountScopes entry text with a tab':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.accountScopes[0]","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.routes.accountScopes entry text with a carriage return':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.accountScopes[0]","reason":"must be a non-empty string of at most 256 characters"}]',
  'rules.0.routes.accountScopes entry padded text': 'shape true config e4b19d289e1b issues []',
  'rules.0.routes.providers absent': 'shape true config 91ef1ee56d53 issues []',
  'rules.0.routes.providers undefined': 'shape true config 91ef1ee56d53 issues []',
  'rules.0.routes.providers null':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.providers","reason":"must be an array"}]',
  'rules.0.routes.providers true':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.providers","reason":"must be an array"}]',
  'rules.0.routes.providers 0':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.providers","reason":"must be an array"}]',
  'rules.0.routes.providers -1':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.providers","reason":"must be an array"}]',
  'rules.0.routes.providers 1.5':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.providers","reason":"must be an array"}]',
  'rules.0.routes.providers NaN':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.providers","reason":"must be an array"}]',
  'rules.0.routes.providers Infinity':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.providers","reason":"must be an array"}]',
  'rules.0.routes.providers 2^53':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.providers","reason":"must be an array"}]',
  'rules.0.routes.providers empty string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.providers","reason":"must be an array"}]',
  'rules.0.routes.providers blank string':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.providers","reason":"must be an array"}]',
  'rules.0.routes.providers text':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.providers","reason":"must be an array"}]',
  'rules.0.routes.providers text with a bell':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.providers","reason":"must be an array"}]',
  'rules.0.routes.providers text with a line break':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.providers","reason":"must be an array"}]',
  'rules.0.routes.providers empty array': 'shape true config 735af4c57dad issues []',
  'rules.0.routes.providers array of text':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.providers[0]","reason":"must be \'anthropic\', \'openai\'"}]',
  'rules.0.routes.providers empty object':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.providers","reason":"must be an array"}]',
  'rules.0.routes.providers object with a key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.providers","reason":"must be an array"}]',
  'rules.0.routes.providers 16 entries': 'shape true config 9d61ad897f43 issues []',
  'rules.0.routes.providers 17 entries':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.providers","reason":"must list at most 16 entries"}]',
  'rules.0.routes.providers hole first':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.providers[0]","reason":"must be \'anthropic\', \'openai\'"}]',
  'rules.0.routes.providers undefined entry':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.providers[1]","reason":"must be \'anthropic\', \'openai\'"}]',
  'rules.0.routes.providers first entry twice': 'shape true config a2e995fb4f20 issues []',
  'rules.0.routes.providers list of anthropic': 'shape true config a2e995fb4f20 issues []',
  'rules.0.routes.providers list of google':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.providers[0]","reason":"must be \'anthropic\', \'openai\'"}]',
  'rules.1.require absent':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"is required for a \'require\' rule"}]',
  'rules.1.require undefined':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"is required for a \'require\' rule"}]',
  'rules.1.require null':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"must be an object of requirements"}]',
  'rules.1.require true':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"must be an object of requirements"}]',
  'rules.1.require 0':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"must be an object of requirements"}]',
  'rules.1.require -1':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"must be an object of requirements"}]',
  'rules.1.require 1.5':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"must be an object of requirements"}]',
  'rules.1.require NaN':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"must be an object of requirements"}]',
  'rules.1.require Infinity':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"must be an object of requirements"}]',
  'rules.1.require 2^53':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"must be an object of requirements"}]',
  'rules.1.require empty string':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"must be an object of requirements"}]',
  'rules.1.require blank string':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"must be an object of requirements"}]',
  'rules.1.require text':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"must be an object of requirements"}]',
  'rules.1.require text with a bell':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"must be an object of requirements"}]',
  'rules.1.require text with a line break':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"must be an object of requirements"}]',
  'rules.1.require empty array':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"must be an object of requirements"}]',
  'rules.1.require array of text':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"must be an object of requirements"}]',
  'rules.1.require empty object':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"must require at least one of identityEvidence, reservePercent, maxConcurrent, maxAttempts"}]',
  'rules.1.require object with a key':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"unknown field(s): key"}]',
  'rules.1.require unknown key':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"unknown field(s): extra"}]',
  'rules.1.require two unknown keys':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"unknown field(s): extra, other"}]',
  'rules.1.require wrapped in an array':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"must be an object of requirements"}]',
  'rules.1.require.identityEvidence absent': 'shape true config 52747b82639f issues []',
  'rules.1.require.identityEvidence undefined': 'shape true config 52747b82639f issues []',
  'rules.1.require.identityEvidence null':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'rules.1.require.identityEvidence true':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'rules.1.require.identityEvidence 0':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'rules.1.require.identityEvidence -1':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'rules.1.require.identityEvidence 1.5':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'rules.1.require.identityEvidence NaN':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'rules.1.require.identityEvidence Infinity':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'rules.1.require.identityEvidence 2^53':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'rules.1.require.identityEvidence empty string':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'rules.1.require.identityEvidence blank string':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'rules.1.require.identityEvidence text':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'rules.1.require.identityEvidence text with a bell':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'rules.1.require.identityEvidence text with a line break':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'rules.1.require.identityEvidence empty array':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'rules.1.require.identityEvidence array of text':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'rules.1.require.identityEvidence empty object':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'rules.1.require.identityEvidence object with a key':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'rules.1.require.identityEvidence literal declared': 'shape true config 0aeb8520a00c issues []',
  'rules.1.require.identityEvidence literal none':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'rules.1.require.reservePercent absent': 'shape true config 24fda36279e6 issues []',
  'rules.1.require.reservePercent undefined': 'shape true config 24fda36279e6 issues []',
  'rules.1.require.reservePercent null':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.reservePercent","reason":"must be a number between 0 and 90"}]',
  'rules.1.require.reservePercent true':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.reservePercent","reason":"must be a number between 0 and 90"}]',
  'rules.1.require.reservePercent 0': 'shape true config 67c4e87dc123 issues []',
  'rules.1.require.reservePercent -1':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.reservePercent","reason":"must be a number between 0 and 90"}]',
  'rules.1.require.reservePercent 1.5': 'shape true config cf2aa2566299 issues []',
  'rules.1.require.reservePercent NaN':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.reservePercent","reason":"must be a number between 0 and 90"}]',
  'rules.1.require.reservePercent Infinity':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.reservePercent","reason":"must be a number between 0 and 90"}]',
  'rules.1.require.reservePercent 2^53':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.reservePercent","reason":"must be a number between 0 and 90"}]',
  'rules.1.require.reservePercent empty string':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.reservePercent","reason":"must be a number between 0 and 90"}]',
  'rules.1.require.reservePercent blank string':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.reservePercent","reason":"must be a number between 0 and 90"}]',
  'rules.1.require.reservePercent text':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.reservePercent","reason":"must be a number between 0 and 90"}]',
  'rules.1.require.reservePercent text with a bell':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.reservePercent","reason":"must be a number between 0 and 90"}]',
  'rules.1.require.reservePercent text with a line break':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.reservePercent","reason":"must be a number between 0 and 90"}]',
  'rules.1.require.reservePercent empty array':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.reservePercent","reason":"must be a number between 0 and 90"}]',
  'rules.1.require.reservePercent array of text':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.reservePercent","reason":"must be a number between 0 and 90"}]',
  'rules.1.require.reservePercent empty object':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.reservePercent","reason":"must be a number between 0 and 90"}]',
  'rules.1.require.reservePercent object with a key':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.reservePercent","reason":"must be a number between 0 and 90"}]',
  'rules.1.require.reservePercent percent 90': 'shape true config 2d9a0856e7a6 issues []',
  'rules.1.require.reservePercent percent 90.5':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.reservePercent","reason":"must be a number between 0 and 90"}]',
  'rules.1.require.reservePercent percent 0.5': 'shape true config 820cef3141f5 issues []',
  'rules.1.require.reservePercent percent -0': 'shape true config 425261afa2ca issues []',
  'rules.1.require.maxConcurrent absent': 'shape true config 3ca719eb32cb issues []',
  'rules.1.require.maxConcurrent undefined': 'shape true config 3ca719eb32cb issues []',
  'rules.1.require.maxConcurrent null':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'rules.1.require.maxConcurrent true':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'rules.1.require.maxConcurrent 0':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'rules.1.require.maxConcurrent -1':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'rules.1.require.maxConcurrent 1.5':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'rules.1.require.maxConcurrent NaN':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'rules.1.require.maxConcurrent Infinity':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'rules.1.require.maxConcurrent 2^53':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'rules.1.require.maxConcurrent empty string':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'rules.1.require.maxConcurrent blank string':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'rules.1.require.maxConcurrent text':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'rules.1.require.maxConcurrent text with a bell':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'rules.1.require.maxConcurrent text with a line break':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'rules.1.require.maxConcurrent empty array':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'rules.1.require.maxConcurrent array of text':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'rules.1.require.maxConcurrent empty object':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'rules.1.require.maxConcurrent object with a key':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'rules.1.require.maxConcurrent range 0':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'rules.1.require.maxConcurrent range 1': 'shape true config a2e995fb4f20 issues []',
  'rules.1.require.maxConcurrent range 8': 'shape true config c4d7ea4a6fd2 issues []',
  'rules.1.require.maxConcurrent range 9':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'rules.1.require.maxConcurrent range 1.5':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'rules.1.require.maxConcurrent range -0':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'rules.1.require.maxConcurrent range MAX_SAFE_INTEGER':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'rules.1.require.maxConcurrent range MAX_SAFE_INTEGER + 2':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'rules.1.require.maxConcurrent range numeric text':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'rules.1.require.maxAttempts absent': 'shape true config b79fada125ee issues []',
  'rules.1.require.maxAttempts undefined': 'shape true config b79fada125ee issues []',
  'rules.1.require.maxAttempts null':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'rules.1.require.maxAttempts true':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'rules.1.require.maxAttempts 0':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'rules.1.require.maxAttempts -1':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'rules.1.require.maxAttempts 1.5':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'rules.1.require.maxAttempts NaN':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'rules.1.require.maxAttempts Infinity':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'rules.1.require.maxAttempts 2^53':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'rules.1.require.maxAttempts empty string':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'rules.1.require.maxAttempts blank string':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'rules.1.require.maxAttempts text':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'rules.1.require.maxAttempts text with a bell':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'rules.1.require.maxAttempts text with a line break':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'rules.1.require.maxAttempts empty array':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'rules.1.require.maxAttempts array of text':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'rules.1.require.maxAttempts empty object':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'rules.1.require.maxAttempts object with a key':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'rules.1.require.maxAttempts range 0':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'rules.1.require.maxAttempts range 1': 'shape true config bae3cd288768 issues []',
  'rules.1.require.maxAttempts range 5': 'shape true config 6f7842dc462b issues []',
  'rules.1.require.maxAttempts range 6':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'rules.1.require.maxAttempts range 1.5':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'rules.1.require.maxAttempts range -0':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'rules.1.require.maxAttempts range MAX_SAFE_INTEGER':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'rules.1.require.maxAttempts range MAX_SAFE_INTEGER + 2':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'rules.1.require.maxAttempts range numeric text':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'rules.1.effect absent':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.1.effect undefined':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.1.effect null':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.1.effect true':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.1.effect 0':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.1.effect -1':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.1.effect 1.5':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.1.effect NaN':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.1.effect Infinity':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.1.effect 2^53':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.1.effect empty string':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.1.effect blank string':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.1.effect text':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.1.effect text with a bell':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.1.effect text with a line break':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.1.effect empty array':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.1.effect array of text':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.1.effect empty object':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.1.effect object with a key':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rules.1.effect literal forbid':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"is only read on a \'require\' rule"}]',
  'rules.1.effect literal restrict':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"is only read on a \'require\' rule"}]',
  'rules.2.require absent': 'shape true config a2e995fb4f20 issues []',
  'rules.2.require undefined': 'shape true config a2e995fb4f20 issues []',
  'rules.2.require null':
    'shape true config b2687f04a148 issues [{"path":"delegation.rules[2].require","reason":"must be an object of requirements"},{"path":"delegation.rules[2].require","reason":"is only read on a \'require\' rule"}]',
  'rules.2.require true':
    'shape true config b2687f04a148 issues [{"path":"delegation.rules[2].require","reason":"must be an object of requirements"},{"path":"delegation.rules[2].require","reason":"is only read on a \'require\' rule"}]',
  'rules.2.require 0':
    'shape true config b2687f04a148 issues [{"path":"delegation.rules[2].require","reason":"must be an object of requirements"},{"path":"delegation.rules[2].require","reason":"is only read on a \'require\' rule"}]',
  'rules.2.require -1':
    'shape true config b2687f04a148 issues [{"path":"delegation.rules[2].require","reason":"must be an object of requirements"},{"path":"delegation.rules[2].require","reason":"is only read on a \'require\' rule"}]',
  'rules.2.require 1.5':
    'shape true config b2687f04a148 issues [{"path":"delegation.rules[2].require","reason":"must be an object of requirements"},{"path":"delegation.rules[2].require","reason":"is only read on a \'require\' rule"}]',
  'rules.2.require NaN':
    'shape true config b2687f04a148 issues [{"path":"delegation.rules[2].require","reason":"must be an object of requirements"},{"path":"delegation.rules[2].require","reason":"is only read on a \'require\' rule"}]',
  'rules.2.require Infinity':
    'shape true config b2687f04a148 issues [{"path":"delegation.rules[2].require","reason":"must be an object of requirements"},{"path":"delegation.rules[2].require","reason":"is only read on a \'require\' rule"}]',
  'rules.2.require 2^53':
    'shape true config b2687f04a148 issues [{"path":"delegation.rules[2].require","reason":"must be an object of requirements"},{"path":"delegation.rules[2].require","reason":"is only read on a \'require\' rule"}]',
  'rules.2.require empty string':
    'shape true config b2687f04a148 issues [{"path":"delegation.rules[2].require","reason":"must be an object of requirements"},{"path":"delegation.rules[2].require","reason":"is only read on a \'require\' rule"}]',
  'rules.2.require blank string':
    'shape true config b2687f04a148 issues [{"path":"delegation.rules[2].require","reason":"must be an object of requirements"},{"path":"delegation.rules[2].require","reason":"is only read on a \'require\' rule"}]',
  'rules.2.require text':
    'shape true config b2687f04a148 issues [{"path":"delegation.rules[2].require","reason":"must be an object of requirements"},{"path":"delegation.rules[2].require","reason":"is only read on a \'require\' rule"}]',
  'rules.2.require text with a bell':
    'shape true config b2687f04a148 issues [{"path":"delegation.rules[2].require","reason":"must be an object of requirements"},{"path":"delegation.rules[2].require","reason":"is only read on a \'require\' rule"}]',
  'rules.2.require text with a line break':
    'shape true config b2687f04a148 issues [{"path":"delegation.rules[2].require","reason":"must be an object of requirements"},{"path":"delegation.rules[2].require","reason":"is only read on a \'require\' rule"}]',
  'rules.2.require empty array':
    'shape true config b2687f04a148 issues [{"path":"delegation.rules[2].require","reason":"must be an object of requirements"},{"path":"delegation.rules[2].require","reason":"is only read on a \'require\' rule"}]',
  'rules.2.require array of text':
    'shape true config b2687f04a148 issues [{"path":"delegation.rules[2].require","reason":"must be an object of requirements"},{"path":"delegation.rules[2].require","reason":"is only read on a \'require\' rule"}]',
  'rules.2.require empty object':
    'shape true config b2687f04a148 issues [{"path":"delegation.rules[2].require","reason":"must require at least one of identityEvidence, reservePercent, maxConcurrent, maxAttempts"},{"path":"delegation.rules[2].require","reason":"is only read on a \'require\' rule"}]',
  'rules.2.require object with a key':
    'shape true config b2687f04a148 issues [{"path":"delegation.rules[2].require","reason":"unknown field(s): key"},{"path":"delegation.rules[2].require","reason":"is only read on a \'require\' rule"}]',
  'rules.2.require requirements on a restrict rule':
    'shape true config b2687f04a148 issues [{"path":"delegation.rules[2].require","reason":"is only read on a \'require\' rule"}]',
  'preferences absent': 'shape true config 7960af484ecb issues []',
  'preferences undefined': 'shape true config 7960af484ecb issues []',
  'preferences null':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'preferences true':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'preferences 0':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'preferences -1':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'preferences 1.5':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'preferences NaN':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'preferences Infinity':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'preferences 2^53':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'preferences empty string':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'preferences blank string':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'preferences text':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'preferences text with a bell':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'preferences text with a line break':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'preferences empty array':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'preferences array of text':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'preferences empty object': 'shape true config 7960af484ecb issues []',
  'preferences object with a key':
    'shape true config 7960af484ecb issues [{"path":"delegation.preferences","reason":"unknown field(s): key"}]',
  'preferences unknown key':
    'shape true config a2e995fb4f20 issues [{"path":"delegation.preferences","reason":"unknown field(s): extra"}]',
  'preferences two unknown keys':
    'shape true config a2e995fb4f20 issues [{"path":"delegation.preferences","reason":"unknown field(s): extra, other"}]',
  'preferences wrapped in an array':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'preferences.models absent': 'shape true config 9995e253e3af issues []',
  'preferences.models undefined': 'shape true config 9995e253e3af issues []',
  'preferences.models null':
    'shape true config 9995e253e3af issues [{"path":"delegation.preferences.models","reason":"must be an array"}]',
  'preferences.models true':
    'shape true config 9995e253e3af issues [{"path":"delegation.preferences.models","reason":"must be an array"}]',
  'preferences.models 0':
    'shape true config 9995e253e3af issues [{"path":"delegation.preferences.models","reason":"must be an array"}]',
  'preferences.models -1':
    'shape true config 9995e253e3af issues [{"path":"delegation.preferences.models","reason":"must be an array"}]',
  'preferences.models 1.5':
    'shape true config 9995e253e3af issues [{"path":"delegation.preferences.models","reason":"must be an array"}]',
  'preferences.models NaN':
    'shape true config 9995e253e3af issues [{"path":"delegation.preferences.models","reason":"must be an array"}]',
  'preferences.models Infinity':
    'shape true config 9995e253e3af issues [{"path":"delegation.preferences.models","reason":"must be an array"}]',
  'preferences.models 2^53':
    'shape true config 9995e253e3af issues [{"path":"delegation.preferences.models","reason":"must be an array"}]',
  'preferences.models empty string':
    'shape true config 9995e253e3af issues [{"path":"delegation.preferences.models","reason":"must be an array"}]',
  'preferences.models blank string':
    'shape true config 9995e253e3af issues [{"path":"delegation.preferences.models","reason":"must be an array"}]',
  'preferences.models text':
    'shape true config 9995e253e3af issues [{"path":"delegation.preferences.models","reason":"must be an array"}]',
  'preferences.models text with a bell':
    'shape true config 9995e253e3af issues [{"path":"delegation.preferences.models","reason":"must be an array"}]',
  'preferences.models text with a line break':
    'shape true config 9995e253e3af issues [{"path":"delegation.preferences.models","reason":"must be an array"}]',
  'preferences.models empty array': 'shape true config 9995e253e3af issues []',
  'preferences.models array of text': 'shape true config 8fd09fadd838 issues []',
  'preferences.models empty object':
    'shape true config 9995e253e3af issues [{"path":"delegation.preferences.models","reason":"must be an array"}]',
  'preferences.models object with a key':
    'shape true config 9995e253e3af issues [{"path":"delegation.preferences.models","reason":"must be an array"}]',
  'preferences.models 16 entries': 'shape true config a2e995fb4f20 issues []',
  'preferences.models 17 entries':
    'shape true config 9995e253e3af issues [{"path":"delegation.preferences.models","reason":"must list at most 16 entries"}]',
  'preferences.models hole first':
    'shape true config 9995e253e3af issues [{"path":"delegation.preferences.models[0]","reason":"must be a non-empty string of at most 256 characters"}]',
  'preferences.models undefined entry':
    'shape true config 9995e253e3af issues [{"path":"delegation.preferences.models[1]","reason":"must be a non-empty string of at most 256 characters"}]',
  'preferences.models first entry twice': 'shape true config a2e995fb4f20 issues []',
  'preferences.models list of   ':
    'shape true config 9995e253e3af issues [{"path":"delegation.preferences.models[0]","reason":"must be a non-empty string of at most 256 characters"}]',
  'preferences.harnesses absent': 'shape true config 9e9650708091 issues []',
  'preferences.harnesses undefined': 'shape true config 9e9650708091 issues []',
  'preferences.harnesses null':
    'shape true config 9e9650708091 issues [{"path":"delegation.preferences.harnesses","reason":"must be an array"}]',
  'preferences.harnesses true':
    'shape true config 9e9650708091 issues [{"path":"delegation.preferences.harnesses","reason":"must be an array"}]',
  'preferences.harnesses 0':
    'shape true config 9e9650708091 issues [{"path":"delegation.preferences.harnesses","reason":"must be an array"}]',
  'preferences.harnesses -1':
    'shape true config 9e9650708091 issues [{"path":"delegation.preferences.harnesses","reason":"must be an array"}]',
  'preferences.harnesses 1.5':
    'shape true config 9e9650708091 issues [{"path":"delegation.preferences.harnesses","reason":"must be an array"}]',
  'preferences.harnesses NaN':
    'shape true config 9e9650708091 issues [{"path":"delegation.preferences.harnesses","reason":"must be an array"}]',
  'preferences.harnesses Infinity':
    'shape true config 9e9650708091 issues [{"path":"delegation.preferences.harnesses","reason":"must be an array"}]',
  'preferences.harnesses 2^53':
    'shape true config 9e9650708091 issues [{"path":"delegation.preferences.harnesses","reason":"must be an array"}]',
  'preferences.harnesses empty string':
    'shape true config 9e9650708091 issues [{"path":"delegation.preferences.harnesses","reason":"must be an array"}]',
  'preferences.harnesses blank string':
    'shape true config 9e9650708091 issues [{"path":"delegation.preferences.harnesses","reason":"must be an array"}]',
  'preferences.harnesses text':
    'shape true config 9e9650708091 issues [{"path":"delegation.preferences.harnesses","reason":"must be an array"}]',
  'preferences.harnesses text with a bell':
    'shape true config 9e9650708091 issues [{"path":"delegation.preferences.harnesses","reason":"must be an array"}]',
  'preferences.harnesses text with a line break':
    'shape true config 9e9650708091 issues [{"path":"delegation.preferences.harnesses","reason":"must be an array"}]',
  'preferences.harnesses empty array': 'shape true config 9e9650708091 issues []',
  'preferences.harnesses array of text':
    'shape true config 9e9650708091 issues [{"path":"delegation.preferences.harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'preferences.harnesses empty object':
    'shape true config 9e9650708091 issues [{"path":"delegation.preferences.harnesses","reason":"must be an array"}]',
  'preferences.harnesses object with a key':
    'shape true config 9e9650708091 issues [{"path":"delegation.preferences.harnesses","reason":"must be an array"}]',
  'preferences.harnesses 16 entries': 'shape true config a2e995fb4f20 issues []',
  'preferences.harnesses 17 entries':
    'shape true config 9e9650708091 issues [{"path":"delegation.preferences.harnesses","reason":"must list at most 16 entries"}]',
  'preferences.harnesses hole first':
    'shape true config 9e9650708091 issues [{"path":"delegation.preferences.harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'preferences.harnesses undefined entry':
    'shape true config 9e9650708091 issues [{"path":"delegation.preferences.harnesses[1]","reason":"must be \'claude-code\', \'codex\'"}]',
  'preferences.harnesses first entry twice': 'shape true config a2e995fb4f20 issues []',
  'preferences.harnesses list of claude-code': 'shape true config dc61c800f3e3 issues []',
  'preferences.harnesses list of cursor':
    'shape true config 9e9650708091 issues [{"path":"delegation.preferences.harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'preferences.nearResetMinutes absent': 'shape true config 499de17fb54f issues []',
  'preferences.nearResetMinutes undefined': 'shape true config 499de17fb54f issues []',
  'preferences.nearResetMinutes null': 'shape true config 499de17fb54f issues []',
  'preferences.nearResetMinutes true':
    'shape true config 499de17fb54f issues [{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'preferences.nearResetMinutes 0':
    'shape true config 499de17fb54f issues [{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'preferences.nearResetMinutes -1':
    'shape true config 499de17fb54f issues [{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'preferences.nearResetMinutes 1.5': 'shape true config a2edce75c85f issues []',
  'preferences.nearResetMinutes NaN':
    'shape true config 499de17fb54f issues [{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'preferences.nearResetMinutes Infinity':
    'shape true config 499de17fb54f issues [{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'preferences.nearResetMinutes 2^53':
    'shape true config 499de17fb54f issues [{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'preferences.nearResetMinutes empty string':
    'shape true config 499de17fb54f issues [{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'preferences.nearResetMinutes blank string':
    'shape true config 499de17fb54f issues [{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'preferences.nearResetMinutes text':
    'shape true config 499de17fb54f issues [{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'preferences.nearResetMinutes text with a bell':
    'shape true config 499de17fb54f issues [{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'preferences.nearResetMinutes text with a line break':
    'shape true config 499de17fb54f issues [{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'preferences.nearResetMinutes empty array':
    'shape true config 499de17fb54f issues [{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'preferences.nearResetMinutes array of text':
    'shape true config 499de17fb54f issues [{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'preferences.nearResetMinutes empty object':
    'shape true config 499de17fb54f issues [{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'preferences.nearResetMinutes object with a key':
    'shape true config 499de17fb54f issues [{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'preferences.nearResetMinutes minutes 10080': 'shape true config 3d35f833faa5 issues []',
  'preferences.nearResetMinutes minutes 10081':
    'shape true config 499de17fb54f issues [{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'preferences.nearResetMinutes minutes 0.5': 'shape true config e9139c5e6882 issues []',
  'models absent': 'shape true config 90e5f97e8e96 issues []',
  'models undefined': 'shape true config 90e5f97e8e96 issues []',
  'models null':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'models true':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'models 0':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'models -1':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'models 1.5':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'models NaN':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'models Infinity':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'models 2^53':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'models empty string':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'models blank string':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'models text':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'models text with a bell':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'models text with a line break':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'models empty array': 'shape true config 90e5f97e8e96 issues []',
  'models array of text':
    'shape true config 90e5f97e8e96 issues [{"path":"delegation.models[0]","reason":"must be an object"}]',
  'models empty object':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'models object with a key':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'models 64 entries':
    'shape true config 04e363850a89 issues [{"path":"delegation.models[1]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[2]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[3]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[4]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[5]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[6]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[7]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[8]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[9]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[10]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[11]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[12]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[13]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[14]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[15]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[16]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[17]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[18]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[19]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[20]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[21]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[22]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[23]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[24]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[25]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[26]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[27]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[28]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[29]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[30]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[31]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[32]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[33]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[34]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[35]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[36]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[37]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[38]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[39]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[40]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[41]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[42]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[43]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[44]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[45]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[46]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[47]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[48]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[49]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[50]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[51]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[52]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[53]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[54]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[55]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[56]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[57]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[58]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[59]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[60]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[61]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[62]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[63]","reason":"duplicates models[0] (same id); ignored"}]',
  'models 65 entries':
    'shape true config 04e363850a89 issues [{"path":"delegation.models[1]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[2]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[3]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[4]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[5]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[6]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[7]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[8]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[9]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[10]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[11]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[12]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[13]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[14]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[15]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[16]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[17]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[18]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[19]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[20]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[21]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[22]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[23]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[24]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[25]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[26]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[27]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[28]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[29]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[30]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[31]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[32]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[33]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[34]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[35]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[36]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[37]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[38]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[39]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[40]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[41]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[42]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[43]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[44]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[45]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[46]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[47]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[48]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[49]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[50]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[51]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[52]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[53]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[54]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[55]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[56]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[57]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[58]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[59]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[60]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[61]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[62]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[63]","reason":"duplicates models[0] (same id); ignored"},{"path":"delegation.models[64]","reason":"exceeds the 64-entry bound; ignored"}]',
  'models hole first':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"must be an object"}]',
  'models undefined entry':
    'shape true config a2e995fb4f20 issues [{"path":"delegation.models[2]","reason":"must be an object"}]',
  'models first entry twice':
    'shape true config a2e995fb4f20 issues [{"path":"delegation.models[1]","reason":"duplicates models[0] (same id); ignored"}]',
  'models 65 distinct models':
    'shape true config 1c02596506d6 issues [{"path":"delegation.models[64]","reason":"exceeds the 64-entry bound; ignored"}]',
  'models.0 absent':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"must be an object"}]',
  'models.0 undefined':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"must be an object"}]',
  'models.0 null':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"must be an object"}]',
  'models.0 true':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"must be an object"}]',
  'models.0 0': 'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"must be an object"}]',
  'models.0 -1': 'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"must be an object"}]',
  'models.0 1.5':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"must be an object"}]',
  'models.0 NaN':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"must be an object"}]',
  'models.0 Infinity':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"must be an object"}]',
  'models.0 2^53':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"must be an object"}]',
  'models.0 empty string':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"must be an object"}]',
  'models.0 blank string':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"must be an object"}]',
  'models.0 text':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"must be an object"}]',
  'models.0 text with a bell':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"must be an object"}]',
  'models.0 text with a line break':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"must be an object"}]',
  'models.0 empty array':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"must be an object"}]',
  'models.0 array of text':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"must be an object"}]',
  'models.0 empty object':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"},{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"},{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'models.0 object with a key':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"unknown field(s): key"},{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"},{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"},{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'models.0 unknown key':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"unknown field(s): extra"}]',
  'models.0 two unknown keys':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"unknown field(s): extra, other"}]',
  'models.0 wrapped in an array':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"must be an object"}]',
  'models.0.id absent':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'models.0.id undefined':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'models.0.id null':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'models.0.id true':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'models.0.id 0':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'models.0.id -1':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'models.0.id 1.5':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'models.0.id NaN':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'models.0.id Infinity':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'models.0.id 2^53':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'models.0.id empty string':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'models.0.id blank string':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'models.0.id text': 'shape true config 3b5b939bd092 issues []',
  'models.0.id text with a bell':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'models.0.id text with a line break':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'models.0.id empty array':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'models.0.id array of text':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'models.0.id empty object':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'models.0.id object with a key':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'models.0.id id of 64 characters': 'shape true config 85b3cd6a4b9d issues []',
  'models.0.id id of 65 characters':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'models.0.id id starting with a dash':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'models.0.id upper-case id':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'models.0.provider absent':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'models.0.provider undefined':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'models.0.provider null':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'models.0.provider true':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'models.0.provider 0':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'models.0.provider -1':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'models.0.provider 1.5':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'models.0.provider NaN':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'models.0.provider Infinity':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'models.0.provider 2^53':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'models.0.provider empty string':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'models.0.provider blank string':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'models.0.provider text':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'models.0.provider text with a bell':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'models.0.provider text with a line break':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'models.0.provider empty array':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'models.0.provider array of text':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'models.0.provider empty object':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'models.0.provider object with a key':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'models.0.provider literal anthropic': 'shape true config 3970591f72d3 issues []',
  'models.0.provider literal openai': 'shape true config a2e995fb4f20 issues []',
  'models.0.provider literal google':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'models.0.nativeId absent':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.nativeId undefined':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.nativeId null':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.nativeId true':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.nativeId 0':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.nativeId -1':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.nativeId 1.5':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.nativeId NaN':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.nativeId Infinity':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.nativeId 2^53':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.nativeId empty string':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.nativeId blank string':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.nativeId text': 'shape true config f0d515a45fb6 issues []',
  'models.0.nativeId text with a bell':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.nativeId text with a line break':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.nativeId empty array':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.nativeId array of text':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.nativeId empty object':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.nativeId object with a key':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.nativeId 256 characters': 'shape true config 79ff49d43ae0 issues []',
  'models.0.nativeId 257 characters':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.nativeId 255 characters and a surrogate pair':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.nativeId text with a C1 control':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.nativeId text with a DEL':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.nativeId text with a tab':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.nativeId text with a carriage return':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.nativeId padded text': 'shape true config 27e9c02c6218 issues []',
  'models.0.alias absent': 'shape true config b98bdd083c40 issues []',
  'models.0.alias undefined': 'shape true config b98bdd083c40 issues []',
  'models.0.alias null': 'shape true config b98bdd083c40 issues []',
  'models.0.alias true':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.alias 0':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.alias -1':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.alias 1.5':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.alias NaN':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.alias Infinity':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.alias 2^53':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.alias empty string':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.alias blank string':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.alias text': 'shape true config 18b9baffdd5c issues []',
  'models.0.alias text with a bell':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.alias text with a line break':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.alias empty array':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.alias array of text':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.alias empty object':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.alias object with a key':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.alias 256 characters': 'shape true config c44802f2ff78 issues []',
  'models.0.alias 257 characters':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.alias 255 characters and a surrogate pair':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.alias text with a C1 control':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.alias text with a DEL':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.alias text with a tab':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.alias text with a carriage return':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.alias padded text': 'shape true config 73a830c3aa9e issues []',
  'models.0.resolvedVersion absent': 'shape true config ed0ba12b2786 issues []',
  'models.0.resolvedVersion undefined': 'shape true config ed0ba12b2786 issues []',
  'models.0.resolvedVersion null': 'shape true config ed0ba12b2786 issues []',
  'models.0.resolvedVersion true':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.resolvedVersion 0':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.resolvedVersion -1':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.resolvedVersion 1.5':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.resolvedVersion NaN':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.resolvedVersion Infinity':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.resolvedVersion 2^53':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.resolvedVersion empty string':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.resolvedVersion blank string':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.resolvedVersion text': 'shape true config db13bc46e780 issues []',
  'models.0.resolvedVersion text with a bell':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.resolvedVersion text with a line break':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.resolvedVersion empty array':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.resolvedVersion array of text':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.resolvedVersion empty object':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.resolvedVersion object with a key':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.resolvedVersion 256 characters': 'shape true config a2fb3909cbb1 issues []',
  'models.0.resolvedVersion 257 characters':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.resolvedVersion 255 characters and a surrogate pair':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.resolvedVersion text with a C1 control':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.resolvedVersion text with a DEL':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.resolvedVersion text with a tab':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.resolvedVersion text with a carriage return':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"}]',
  'models.0.resolvedVersion padded text': 'shape true config c67668d9e974 issues []',
  'models.0.note absent': 'shape true config 68b68b31fca2 issues []',
  'models.0.note undefined': 'shape true config 68b68b31fca2 issues []',
  'models.0.note null': 'shape true config 68b68b31fca2 issues []',
  'models.0.note true':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"}]',
  'models.0.note 0':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"}]',
  'models.0.note -1':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"}]',
  'models.0.note 1.5':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"}]',
  'models.0.note NaN':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"}]',
  'models.0.note Infinity':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"}]',
  'models.0.note 2^53':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"}]',
  'models.0.note empty string':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"}]',
  'models.0.note blank string':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"}]',
  'models.0.note text': 'shape true config 67af261c1118 issues []',
  'models.0.note text with a bell':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"}]',
  'models.0.note text with a line break':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"}]',
  'models.0.note empty array':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"}]',
  'models.0.note array of text':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"}]',
  'models.0.note empty object':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"}]',
  'models.0.note object with a key':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"}]',
  'models.0.note 500 characters': 'shape true config 7e9279623357 issues []',
  'models.0.note 501 characters':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"}]',
  'models.0.note 499 characters and a surrogate pair':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"}]',
  'models.0.note text with a C1 control':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"}]',
  'models.0.note text with a DEL':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"}]',
  'models.0.note text with a tab':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"}]',
  'models.0.note text with a carriage return':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"}]',
  'models.0.note padded text': 'shape true config a3489e3298c3 issues []',
  'models.0.harnesses absent': 'shape true config baf3a2359c01 issues []',
  'models.0.harnesses undefined': 'shape true config baf3a2359c01 issues []',
  'models.0.harnesses null':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].harnesses","reason":"must be an array"}]',
  'models.0.harnesses true':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].harnesses","reason":"must be an array"}]',
  'models.0.harnesses 0':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].harnesses","reason":"must be an array"}]',
  'models.0.harnesses -1':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].harnesses","reason":"must be an array"}]',
  'models.0.harnesses 1.5':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].harnesses","reason":"must be an array"}]',
  'models.0.harnesses NaN':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].harnesses","reason":"must be an array"}]',
  'models.0.harnesses Infinity':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].harnesses","reason":"must be an array"}]',
  'models.0.harnesses 2^53':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].harnesses","reason":"must be an array"}]',
  'models.0.harnesses empty string':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].harnesses","reason":"must be an array"}]',
  'models.0.harnesses blank string':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].harnesses","reason":"must be an array"}]',
  'models.0.harnesses text':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].harnesses","reason":"must be an array"}]',
  'models.0.harnesses text with a bell':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].harnesses","reason":"must be an array"}]',
  'models.0.harnesses text with a line break':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].harnesses","reason":"must be an array"}]',
  'models.0.harnesses empty array': 'shape true config baf3a2359c01 issues []',
  'models.0.harnesses array of text':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'models.0.harnesses empty object':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].harnesses","reason":"must be an array"}]',
  'models.0.harnesses object with a key':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].harnesses","reason":"must be an array"}]',
  'models.0.harnesses 16 entries': 'shape true config a2e995fb4f20 issues []',
  'models.0.harnesses 17 entries':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].harnesses","reason":"must list at most 16 entries"}]',
  'models.0.harnesses hole first':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'models.0.harnesses undefined entry':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].harnesses[1]","reason":"must be \'claude-code\', \'codex\'"}]',
  'models.0.harnesses first entry twice': 'shape true config a2e995fb4f20 issues []',
  'models.0.harnesses list of claude-code': 'shape true config 18935f3bb493 issues []',
  'models.0.harnesses list of cursor':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'models.0.recommendedFor absent': 'shape true config 8ee1438e6657 issues []',
  'models.0.recommendedFor undefined': 'shape true config 8ee1438e6657 issues []',
  'models.0.recommendedFor null':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].recommendedFor","reason":"must be an array"}]',
  'models.0.recommendedFor true':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].recommendedFor","reason":"must be an array"}]',
  'models.0.recommendedFor 0':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].recommendedFor","reason":"must be an array"}]',
  'models.0.recommendedFor -1':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].recommendedFor","reason":"must be an array"}]',
  'models.0.recommendedFor 1.5':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].recommendedFor","reason":"must be an array"}]',
  'models.0.recommendedFor NaN':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].recommendedFor","reason":"must be an array"}]',
  'models.0.recommendedFor Infinity':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].recommendedFor","reason":"must be an array"}]',
  'models.0.recommendedFor 2^53':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].recommendedFor","reason":"must be an array"}]',
  'models.0.recommendedFor empty string':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].recommendedFor","reason":"must be an array"}]',
  'models.0.recommendedFor blank string':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].recommendedFor","reason":"must be an array"}]',
  'models.0.recommendedFor text':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].recommendedFor","reason":"must be an array"}]',
  'models.0.recommendedFor text with a bell':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].recommendedFor","reason":"must be an array"}]',
  'models.0.recommendedFor text with a line break':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].recommendedFor","reason":"must be an array"}]',
  'models.0.recommendedFor empty array': 'shape true config 8ee1438e6657 issues []',
  'models.0.recommendedFor array of text':
    "shape true config a3219df6aae8 issues [{\"path\":\"delegation.models[0].recommendedFor[0]\",\"reason\":\"must be 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'models.0.recommendedFor empty object':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].recommendedFor","reason":"must be an array"}]',
  'models.0.recommendedFor object with a key':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].recommendedFor","reason":"must be an array"}]',
  'models.0.recommendedFor 16 entries': 'shape true config a2e995fb4f20 issues []',
  'models.0.recommendedFor 17 entries':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].recommendedFor","reason":"must list at most 16 entries"}]',
  'models.0.recommendedFor hole first':
    "shape true config a3219df6aae8 issues [{\"path\":\"delegation.models[0].recommendedFor[0]\",\"reason\":\"must be 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'models.0.recommendedFor undefined entry':
    "shape true config a3219df6aae8 issues [{\"path\":\"delegation.models[0].recommendedFor[1]\",\"reason\":\"must be 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'models.0.recommendedFor first entry twice': 'shape true config a2e995fb4f20 issues []',
  'models.0.recommendedFor list of design':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].discouragedFor","reason":"repeats recommendedFor: design"}]',
  'models.0.recommendedFor list of speed':
    "shape true config a3219df6aae8 issues [{\"path\":\"delegation.models[0].recommendedFor[0]\",\"reason\":\"must be 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'models.0.discouragedFor absent': 'shape true config 1ad5ddec44fa issues []',
  'models.0.discouragedFor undefined': 'shape true config 1ad5ddec44fa issues []',
  'models.0.discouragedFor null':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].discouragedFor","reason":"must be an array"}]',
  'models.0.discouragedFor true':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].discouragedFor","reason":"must be an array"}]',
  'models.0.discouragedFor 0':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].discouragedFor","reason":"must be an array"}]',
  'models.0.discouragedFor -1':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].discouragedFor","reason":"must be an array"}]',
  'models.0.discouragedFor 1.5':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].discouragedFor","reason":"must be an array"}]',
  'models.0.discouragedFor NaN':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].discouragedFor","reason":"must be an array"}]',
  'models.0.discouragedFor Infinity':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].discouragedFor","reason":"must be an array"}]',
  'models.0.discouragedFor 2^53':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].discouragedFor","reason":"must be an array"}]',
  'models.0.discouragedFor empty string':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].discouragedFor","reason":"must be an array"}]',
  'models.0.discouragedFor blank string':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].discouragedFor","reason":"must be an array"}]',
  'models.0.discouragedFor text':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].discouragedFor","reason":"must be an array"}]',
  'models.0.discouragedFor text with a bell':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].discouragedFor","reason":"must be an array"}]',
  'models.0.discouragedFor text with a line break':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].discouragedFor","reason":"must be an array"}]',
  'models.0.discouragedFor empty array': 'shape true config 1ad5ddec44fa issues []',
  'models.0.discouragedFor array of text':
    "shape true config a3219df6aae8 issues [{\"path\":\"delegation.models[0].discouragedFor[0]\",\"reason\":\"must be 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'models.0.discouragedFor empty object':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].discouragedFor","reason":"must be an array"}]',
  'models.0.discouragedFor object with a key':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].discouragedFor","reason":"must be an array"}]',
  'models.0.discouragedFor 16 entries': 'shape true config a2e995fb4f20 issues []',
  'models.0.discouragedFor 17 entries':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].discouragedFor","reason":"must list at most 16 entries"}]',
  'models.0.discouragedFor hole first':
    "shape true config a3219df6aae8 issues [{\"path\":\"delegation.models[0].discouragedFor[0]\",\"reason\":\"must be 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'models.0.discouragedFor undefined entry':
    "shape true config a3219df6aae8 issues [{\"path\":\"delegation.models[0].discouragedFor[1]\",\"reason\":\"must be 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'models.0.discouragedFor first entry twice': 'shape true config a2e995fb4f20 issues []',
  'models.0.discouragedFor list of security':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].discouragedFor","reason":"repeats recommendedFor: security"}]',
  'models.0.discouragedFor list of tests': 'shape true config 734c2b38d8b6 issues []',
  'models.0.declaredAt absent':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'models.0.declaredAt undefined':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'models.0.declaredAt null':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'models.0.declaredAt true':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'models.0.declaredAt 0':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'models.0.declaredAt -1':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'models.0.declaredAt 1.5':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'models.0.declaredAt NaN':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'models.0.declaredAt Infinity':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'models.0.declaredAt 2^53':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'models.0.declaredAt empty string':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'models.0.declaredAt blank string':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'models.0.declaredAt text':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'models.0.declaredAt text with a bell':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'models.0.declaredAt text with a line break':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'models.0.declaredAt empty array':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'models.0.declaredAt array of text':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'models.0.declaredAt empty object':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'models.0.declaredAt object with a key':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'models.0.declaredAt instant with milliseconds': 'shape true config a2e995fb4f20 issues []',
  'models.0.declaredAt instant with an offset': 'shape true config a2e995fb4f20 issues []',
  'models.0.declaredAt minutes only': 'shape true config a2e995fb4f20 issues []',
  'models.0.declaredAt date only':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'models.0.declaredAt impossible date':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'models.0.declaredAt prefix then garbage':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'an empty section': 'shape true config 954101ab024c issues []',
  'the defaults alone': 'shape true config 95c78d3289c1 issues []',
  'duplicate routes keep the first':
    'shape true config 92b663e0f3ac issues [{"path":"delegation.routes[1]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"}]',
  'a route keyed by the default machine twice':
    'shape true config 93310f64ec46 issues [{"path":"delegation.routes[1]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"}]',
  'duplicate rule ids keep the first':
    'shape true config 1e22274fda61 issues [{"path":"delegation.rules[1]","reason":"duplicates rules[0] (same id); ignored"}]',
  'duplicate model ids keep the first':
    'shape true config e0b457ff79b4 issues [{"path":"delegation.models[1]","reason":"duplicates models[0] (same id); ignored"}]',
  'an invalid route among valid ones':
    'shape true config 92b663e0f3ac issues [{"path":"delegation.routes[1].harness","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.routes[1].accountScope","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.routes[1].context","reason":"must be \'professional\', \'personal\'"}]',
  'an invalid default among valid ones':
    'shape true config e98a48f3e35d issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"},{"path":"delegation.defaults.reservePercent","reason":"must be a number between 0 and 90"}]',
  'an unknown section key':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'a require rule without requirements':
    'shape true config 954101ab024c issues [{"path":"delegation.rules[0].require","reason":"is required for a \'require\' rule"}]',
  'a require rule with empty requirements':
    'shape true config 954101ab024c issues [{"path":"delegation.rules[0].require","reason":"must require at least one of identityEvidence, reservePercent, maxConcurrent, maxAttempts"}]',
  'a model recommended and discouraged for the same categories':
    'shape true config 954101ab024c issues [{"path":"delegation.models[0].discouragedFor","reason":"repeats recommendedFor: tests, security"}]',
  'a list with a repeated entry': 'shape true config 1f393e07b72c issues []',
  'an object with an inherited member': 'shape true config a2e995fb4f20 issues []',
};
const CONFIG_PAIR_OUTCOMES: Readonly<Record<string, string>> = {
  'defaults not an object + first route harness unknown':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults not an object + first route unknown key':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults not an object + second route duplicates the first':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults not an object + first rule effect unknown':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults not an object + first rule match unknown key':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults not an object + first rule selector bad context':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults not an object + second rule requirements empty':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults not an object + third rule id duplicated':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults not an object + preferences models not a list':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults not an object + preferences nearResetMinutes 0':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults not an object + first model declaredAt absent':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults not an object + first model provider unknown':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults not an object + second model id duplicated':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
  'defaults unknown key + first route harness unknown':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.defaults","reason":"unknown field(s): extra"},{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'defaults unknown key + first route unknown key':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.defaults","reason":"unknown field(s): extra"},{"path":"delegation.routes[0]","reason":"unknown field(s): extra"}]',
  'defaults unknown key + second route duplicates the first':
    'shape true config ae374853e15f issues [{"path":"delegation.defaults","reason":"unknown field(s): extra"},{"path":"delegation.routes[1]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"}]',
  'defaults unknown key + first rule effect unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.defaults","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'defaults unknown key + first rule match unknown key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.defaults","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].match","reason":"unknown field(s): branch"}]',
  'defaults unknown key + first rule selector bad context':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.defaults","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"}]',
  'defaults unknown key + second rule requirements empty':
    'shape true config ff036cceada6 issues [{"path":"delegation.defaults","reason":"unknown field(s): extra"},{"path":"delegation.rules[1].require","reason":"must require at least one of identityEvidence, reservePercent, maxConcurrent, maxAttempts"}]',
  'defaults unknown key + third rule id duplicated':
    'shape true config b2687f04a148 issues [{"path":"delegation.defaults","reason":"unknown field(s): extra"},{"path":"delegation.rules[2]","reason":"duplicates rules[0] (same id); ignored"}]',
  'defaults unknown key + preferences models not a list':
    'shape true config 9995e253e3af issues [{"path":"delegation.defaults","reason":"unknown field(s): extra"},{"path":"delegation.preferences.models","reason":"must be an array"}]',
  'defaults unknown key + preferences nearResetMinutes 0':
    'shape true config 499de17fb54f issues [{"path":"delegation.defaults","reason":"unknown field(s): extra"},{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'defaults unknown key + first model declaredAt absent':
    'shape true config a3219df6aae8 issues [{"path":"delegation.defaults","reason":"unknown field(s): extra"},{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'defaults unknown key + first model provider unknown':
    'shape true config a3219df6aae8 issues [{"path":"delegation.defaults","reason":"unknown field(s): extra"},{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'defaults unknown key + second model id duplicated':
    'shape true config 04e363850a89 issues [{"path":"delegation.defaults","reason":"unknown field(s): extra"},{"path":"delegation.models[1]","reason":"duplicates models[0] (same id); ignored"}]',
  'defaults maxAttempts 9 + first route harness unknown':
    'shape true config ef6cdad497dc issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"},{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'defaults maxAttempts 9 + first route unknown key':
    'shape true config ef6cdad497dc issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"},{"path":"delegation.routes[0]","reason":"unknown field(s): extra"}]',
  'defaults maxAttempts 9 + second route duplicates the first':
    'shape true config 7a00e72600a7 issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"},{"path":"delegation.routes[1]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"}]',
  'defaults maxAttempts 9 + first rule effect unknown':
    'shape true config d5745f3dd760 issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"},{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'defaults maxAttempts 9 + first rule match unknown key':
    'shape true config d5745f3dd760 issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"},{"path":"delegation.rules[0].match","reason":"unknown field(s): branch"}]',
  'defaults maxAttempts 9 + first rule selector bad context':
    'shape true config d5745f3dd760 issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"},{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"}]',
  'defaults maxAttempts 9 + second rule requirements empty':
    'shape true config b7b2b905e7fe issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"},{"path":"delegation.rules[1].require","reason":"must require at least one of identityEvidence, reservePercent, maxConcurrent, maxAttempts"}]',
  'defaults maxAttempts 9 + third rule id duplicated':
    'shape true config a51c0d86ec61 issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"},{"path":"delegation.rules[2]","reason":"duplicates rules[0] (same id); ignored"}]',
  'defaults maxAttempts 9 + preferences models not a list':
    'shape true config bda4ba265541 issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"},{"path":"delegation.preferences.models","reason":"must be an array"}]',
  'defaults maxAttempts 9 + preferences nearResetMinutes 0':
    'shape true config bbfa91ab0ca7 issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"},{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'defaults maxAttempts 9 + first model declaredAt absent':
    'shape true config 6c55f8a77de0 issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"},{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'defaults maxAttempts 9 + first model provider unknown':
    'shape true config 6c55f8a77de0 issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"},{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'defaults maxAttempts 9 + second model id duplicated':
    'shape true config 8ea00d8552c8 issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"},{"path":"delegation.models[1]","reason":"duplicates models[0] (same id); ignored"}]',
  'first route harness unknown + second route duplicates the first':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'first route harness unknown + first rule effect unknown':
    'shape true config c48a18f6cd85 issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'first route harness unknown + first rule match unknown key':
    'shape true config c48a18f6cd85 issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.rules[0].match","reason":"unknown field(s): branch"}]',
  'first route harness unknown + first rule selector bad context':
    'shape true config c48a18f6cd85 issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"}]',
  'first route harness unknown + second rule requirements empty':
    'shape true config 837a7daf2ac0 issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.rules[1].require","reason":"must require at least one of identityEvidence, reservePercent, maxConcurrent, maxAttempts"}]',
  'first route harness unknown + third rule id duplicated':
    'shape true config 6af69907c511 issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.rules[2]","reason":"duplicates rules[0] (same id); ignored"}]',
  'first route harness unknown + preferences models not a list':
    'shape true config ed10d7b922e9 issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.preferences.models","reason":"must be an array"}]',
  'first route harness unknown + preferences nearResetMinutes 0':
    'shape true config ce2590b3f49d issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'first route harness unknown + first model declaredAt absent':
    'shape true config 62ac15a0f141 issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'first route harness unknown + first model provider unknown':
    'shape true config 62ac15a0f141 issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'first route harness unknown + second model id duplicated':
    'shape true config c11c6c2ca49d issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.models[1]","reason":"duplicates models[0] (same id); ignored"}]',
  'first route unknown key + second route duplicates the first':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[0]","reason":"unknown field(s): extra"}]',
  'first route unknown key + first rule effect unknown':
    'shape true config c48a18f6cd85 issues [{"path":"delegation.routes[0]","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'first route unknown key + first rule match unknown key':
    'shape true config c48a18f6cd85 issues [{"path":"delegation.routes[0]","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].match","reason":"unknown field(s): branch"}]',
  'first route unknown key + first rule selector bad context':
    'shape true config c48a18f6cd85 issues [{"path":"delegation.routes[0]","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"}]',
  'first route unknown key + second rule requirements empty':
    'shape true config 837a7daf2ac0 issues [{"path":"delegation.routes[0]","reason":"unknown field(s): extra"},{"path":"delegation.rules[1].require","reason":"must require at least one of identityEvidence, reservePercent, maxConcurrent, maxAttempts"}]',
  'first route unknown key + third rule id duplicated':
    'shape true config 6af69907c511 issues [{"path":"delegation.routes[0]","reason":"unknown field(s): extra"},{"path":"delegation.rules[2]","reason":"duplicates rules[0] (same id); ignored"}]',
  'first route unknown key + preferences models not a list':
    'shape true config ed10d7b922e9 issues [{"path":"delegation.routes[0]","reason":"unknown field(s): extra"},{"path":"delegation.preferences.models","reason":"must be an array"}]',
  'first route unknown key + preferences nearResetMinutes 0':
    'shape true config ce2590b3f49d issues [{"path":"delegation.routes[0]","reason":"unknown field(s): extra"},{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'first route unknown key + first model declaredAt absent':
    'shape true config 62ac15a0f141 issues [{"path":"delegation.routes[0]","reason":"unknown field(s): extra"},{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'first route unknown key + first model provider unknown':
    'shape true config 62ac15a0f141 issues [{"path":"delegation.routes[0]","reason":"unknown field(s): extra"},{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'first route unknown key + second model id duplicated':
    'shape true config c11c6c2ca49d issues [{"path":"delegation.routes[0]","reason":"unknown field(s): extra"},{"path":"delegation.models[1]","reason":"duplicates models[0] (same id); ignored"}]',
  'second route duplicates the first + first rule effect unknown':
    'shape true config fab695707bce issues [{"path":"delegation.routes[1]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'second route duplicates the first + first rule match unknown key':
    'shape true config fab695707bce issues [{"path":"delegation.routes[1]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.rules[0].match","reason":"unknown field(s): branch"}]',
  'second route duplicates the first + first rule selector bad context':
    'shape true config fab695707bce issues [{"path":"delegation.routes[1]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"}]',
  'second route duplicates the first + second rule requirements empty':
    'shape true config 98b669256c56 issues [{"path":"delegation.routes[1]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.rules[1].require","reason":"must require at least one of identityEvidence, reservePercent, maxConcurrent, maxAttempts"}]',
  'second route duplicates the first + third rule id duplicated':
    'shape true config 083d87ed1821 issues [{"path":"delegation.routes[1]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.rules[2]","reason":"duplicates rules[0] (same id); ignored"}]',
  'second route duplicates the first + preferences models not a list':
    'shape true config 8084ab10b744 issues [{"path":"delegation.routes[1]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.preferences.models","reason":"must be an array"}]',
  'second route duplicates the first + preferences nearResetMinutes 0':
    'shape true config 8bef8e3c619a issues [{"path":"delegation.routes[1]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'second route duplicates the first + first model declaredAt absent':
    'shape true config 62592444eb9e issues [{"path":"delegation.routes[1]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'second route duplicates the first + first model provider unknown':
    'shape true config 62592444eb9e issues [{"path":"delegation.routes[1]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'second route duplicates the first + second model id duplicated':
    'shape true config 58cca5ed3426 issues [{"path":"delegation.routes[1]","reason":"duplicates routes[0] (same machineId, harness and accountScope); ignored"},{"path":"delegation.models[1]","reason":"duplicates models[0] (same id); ignored"}]',
  'first rule effect unknown + first rule match unknown key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"},{"path":"delegation.rules[0].match","reason":"unknown field(s): branch"}]',
  'first rule effect unknown + first rule selector bad context':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"},{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"}]',
  'first rule effect unknown + second rule requirements empty':
    'shape true config fc09ab2075cf issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"},{"path":"delegation.rules[1].require","reason":"must require at least one of identityEvidence, reservePercent, maxConcurrent, maxAttempts"}]',
  'first rule effect unknown + third rule id duplicated':
    'shape true config 960304910ed2 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'first rule effect unknown + preferences models not a list':
    'shape true config a98b60ea4e6e issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"},{"path":"delegation.preferences.models","reason":"must be an array"}]',
  'first rule effect unknown + preferences nearResetMinutes 0':
    'shape true config 58356bb67fca issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"},{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'first rule effect unknown + first model declaredAt absent':
    'shape true config 7790f241fa8e issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"},{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'first rule effect unknown + first model provider unknown':
    'shape true config 7790f241fa8e issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"},{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'first rule effect unknown + second model id duplicated':
    'shape true config f0034cdc3b23 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"},{"path":"delegation.models[1]","reason":"duplicates models[0] (same id); ignored"}]',
  'first rule match unknown key + first rule selector bad context':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"unknown field(s): branch"},{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"}]',
  'first rule match unknown key + second rule requirements empty':
    'shape true config fc09ab2075cf issues [{"path":"delegation.rules[0].match","reason":"unknown field(s): branch"},{"path":"delegation.rules[1].require","reason":"must require at least one of identityEvidence, reservePercent, maxConcurrent, maxAttempts"}]',
  'first rule match unknown key + third rule id duplicated':
    'shape true config 960304910ed2 issues [{"path":"delegation.rules[0].match","reason":"unknown field(s): branch"}]',
  'first rule match unknown key + preferences models not a list':
    'shape true config a98b60ea4e6e issues [{"path":"delegation.rules[0].match","reason":"unknown field(s): branch"},{"path":"delegation.preferences.models","reason":"must be an array"}]',
  'first rule match unknown key + preferences nearResetMinutes 0':
    'shape true config 58356bb67fca issues [{"path":"delegation.rules[0].match","reason":"unknown field(s): branch"},{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'first rule match unknown key + first model declaredAt absent':
    'shape true config 7790f241fa8e issues [{"path":"delegation.rules[0].match","reason":"unknown field(s): branch"},{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'first rule match unknown key + first model provider unknown':
    'shape true config 7790f241fa8e issues [{"path":"delegation.rules[0].match","reason":"unknown field(s): branch"},{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'first rule match unknown key + second model id duplicated':
    'shape true config f0034cdc3b23 issues [{"path":"delegation.rules[0].match","reason":"unknown field(s): branch"},{"path":"delegation.models[1]","reason":"duplicates models[0] (same id); ignored"}]',
  'first rule selector bad context + second rule requirements empty':
    'shape true config fc09ab2075cf issues [{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"},{"path":"delegation.rules[1].require","reason":"must require at least one of identityEvidence, reservePercent, maxConcurrent, maxAttempts"}]',
  'first rule selector bad context + third rule id duplicated':
    'shape true config 960304910ed2 issues [{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"}]',
  'first rule selector bad context + preferences models not a list':
    'shape true config a98b60ea4e6e issues [{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"},{"path":"delegation.preferences.models","reason":"must be an array"}]',
  'first rule selector bad context + preferences nearResetMinutes 0':
    'shape true config 58356bb67fca issues [{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"},{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'first rule selector bad context + first model declaredAt absent':
    'shape true config 7790f241fa8e issues [{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"},{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'first rule selector bad context + first model provider unknown':
    'shape true config 7790f241fa8e issues [{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"},{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'first rule selector bad context + second model id duplicated':
    'shape true config f0034cdc3b23 issues [{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"},{"path":"delegation.models[1]","reason":"duplicates models[0] (same id); ignored"}]',
  'second rule requirements empty + third rule id duplicated':
    'shape true config e668c8fe8fd7 issues [{"path":"delegation.rules[1].require","reason":"must require at least one of identityEvidence, reservePercent, maxConcurrent, maxAttempts"},{"path":"delegation.rules[2]","reason":"duplicates rules[0] (same id); ignored"}]',
  'second rule requirements empty + preferences models not a list':
    'shape true config 00f79075dab2 issues [{"path":"delegation.rules[1].require","reason":"must require at least one of identityEvidence, reservePercent, maxConcurrent, maxAttempts"},{"path":"delegation.preferences.models","reason":"must be an array"}]',
  'second rule requirements empty + preferences nearResetMinutes 0':
    'shape true config 2f5fd5fec5df issues [{"path":"delegation.rules[1].require","reason":"must require at least one of identityEvidence, reservePercent, maxConcurrent, maxAttempts"},{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'second rule requirements empty + first model declaredAt absent':
    'shape true config 3948c5c66ade issues [{"path":"delegation.rules[1].require","reason":"must require at least one of identityEvidence, reservePercent, maxConcurrent, maxAttempts"},{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'second rule requirements empty + first model provider unknown':
    'shape true config 3948c5c66ade issues [{"path":"delegation.rules[1].require","reason":"must require at least one of identityEvidence, reservePercent, maxConcurrent, maxAttempts"},{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'second rule requirements empty + second model id duplicated':
    'shape true config 45de4e735d74 issues [{"path":"delegation.rules[1].require","reason":"must require at least one of identityEvidence, reservePercent, maxConcurrent, maxAttempts"},{"path":"delegation.models[1]","reason":"duplicates models[0] (same id); ignored"}]',
  'third rule id duplicated + preferences models not a list':
    'shape true config 8df1c3fd392f issues [{"path":"delegation.rules[2]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.preferences.models","reason":"must be an array"}]',
  'third rule id duplicated + preferences nearResetMinutes 0':
    'shape true config c5a696b76e77 issues [{"path":"delegation.rules[2]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'third rule id duplicated + first model declaredAt absent':
    'shape true config c578cfd9eb2a issues [{"path":"delegation.rules[2]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'third rule id duplicated + first model provider unknown':
    'shape true config c578cfd9eb2a issues [{"path":"delegation.rules[2]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'third rule id duplicated + second model id duplicated':
    'shape true config eb7d7bcc0227 issues [{"path":"delegation.rules[2]","reason":"duplicates rules[0] (same id); ignored"},{"path":"delegation.models[1]","reason":"duplicates models[0] (same id); ignored"}]',
  'preferences models not a list + preferences nearResetMinutes 0':
    'shape true config cc96b035d3b1 issues [{"path":"delegation.preferences.models","reason":"must be an array"},{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'preferences models not a list + first model declaredAt absent':
    'shape true config c68ec116a055 issues [{"path":"delegation.preferences.models","reason":"must be an array"},{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'preferences models not a list + first model provider unknown':
    'shape true config c68ec116a055 issues [{"path":"delegation.preferences.models","reason":"must be an array"},{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'preferences models not a list + second model id duplicated':
    'shape true config dbbe7779c169 issues [{"path":"delegation.preferences.models","reason":"must be an array"},{"path":"delegation.models[1]","reason":"duplicates models[0] (same id); ignored"}]',
  'preferences nearResetMinutes 0 + first model declaredAt absent':
    'shape true config 3fc3414dc381 issues [{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"},{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'preferences nearResetMinutes 0 + first model provider unknown':
    'shape true config 3fc3414dc381 issues [{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"},{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'preferences nearResetMinutes 0 + second model id duplicated':
    'shape true config 6b13538a9db4 issues [{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"},{"path":"delegation.models[1]","reason":"duplicates models[0] (same id); ignored"}]',
  'first model declaredAt absent + first model provider unknown':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"},{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'first model declaredAt absent + second model id duplicated':
    'shape true config 4557ee90cc2b issues [{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'first model provider unknown + second model id duplicated':
    'shape true config 4557ee90cc2b issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
};
const CONFIG_ENTRY_PAIR_OUTCOMES: Readonly<Record<string, string>> = {
  'defaults extra key + defaults identityEvidence unknown':
    'shape true config 7a0e21ef1131 issues [{"path":"delegation.defaults","reason":"unknown field(s): extra"},{"path":"delegation.defaults.identityEvidence","reason":"must be \'declared\', \'observed\'"}]',
  'defaults extra key + defaults maxAttempts 9':
    'shape true config 3f94048e4c3e issues [{"path":"delegation.defaults","reason":"unknown field(s): extra"},{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'defaults extra key + defaults maxConcurrentPerPool 0':
    'shape true config 869257a1c0f4 issues [{"path":"delegation.defaults","reason":"unknown field(s): extra"},{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"}]',
  'defaults extra key + defaults qualificationTtlSeconds 10':
    'shape true config 65b67e8e37a6 issues [{"path":"delegation.defaults","reason":"unknown field(s): extra"},{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults extra key + defaults reservePercent 101':
    'shape true config 7b3fd630c2a0 issues [{"path":"delegation.defaults","reason":"unknown field(s): extra"},{"path":"delegation.defaults.reservePercent","reason":"must be a number between 0 and 90"}]',
  'defaults identityEvidence unknown + defaults maxAttempts 9':
    'shape true config 12a943ca39d7 issues [{"path":"delegation.defaults.identityEvidence","reason":"must be \'declared\', \'observed\'"},{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'defaults identityEvidence unknown + defaults maxConcurrentPerPool 0':
    'shape true config 94a08c01b13c issues [{"path":"delegation.defaults.identityEvidence","reason":"must be \'declared\', \'observed\'"},{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"}]',
  'defaults identityEvidence unknown + defaults qualificationTtlSeconds 10':
    'shape true config 14b4c683683c issues [{"path":"delegation.defaults.identityEvidence","reason":"must be \'declared\', \'observed\'"},{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults identityEvidence unknown + defaults reservePercent 101':
    'shape true config 1bd4da0cb976 issues [{"path":"delegation.defaults.identityEvidence","reason":"must be \'declared\', \'observed\'"},{"path":"delegation.defaults.reservePercent","reason":"must be a number between 0 and 90"}]',
  'defaults maxAttempts 9 + defaults maxConcurrentPerPool 0':
    'shape true config c95aa08696be issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"},{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"}]',
  'defaults maxAttempts 9 + defaults qualificationTtlSeconds 10':
    'shape true config 164331a1288f issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"},{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults maxAttempts 9 + defaults reservePercent 101':
    'shape true config 8617e95138a8 issues [{"path":"delegation.defaults.maxAttempts","reason":"must be an integer between 1 and 5"},{"path":"delegation.defaults.reservePercent","reason":"must be a number between 0 and 90"}]',
  'defaults maxConcurrentPerPool 0 + defaults qualificationTtlSeconds 10':
    'shape true config cbeafa64f756 issues [{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"},{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"}]',
  'defaults maxConcurrentPerPool 0 + defaults reservePercent 101':
    'shape true config 93ef25ae560f issues [{"path":"delegation.defaults.maxConcurrentPerPool","reason":"must be an integer between 1 and 8"},{"path":"delegation.defaults.reservePercent","reason":"must be a number between 0 and 90"}]',
  'defaults qualificationTtlSeconds 10 + defaults reservePercent 101':
    'shape true config 3ff07b714fa0 issues [{"path":"delegation.defaults.qualificationTtlSeconds","reason":"must be an integer between 60 and 3600"},{"path":"delegation.defaults.reservePercent","reason":"must be a number between 0 and 90"}]',
  'route extra key + route harness unknown':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"unknown field(s): extra"},{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'route extra key + route accountScope empty':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"unknown field(s): extra"},{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'route extra key + route context unknown':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"unknown field(s): extra"},{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"}]',
  'route extra key + route machineId empty':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"unknown field(s): extra"},{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'route extra key + route label empty':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"unknown field(s): extra"},{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'route extra key + route reservePercent 101':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"unknown field(s): extra"},{"path":"delegation.routes[0].reservePercent","reason":"must be a number between 0 and 90"}]',
  'route extra key + route maxConcurrent 0':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0]","reason":"unknown field(s): extra"},{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'route harness unknown + route accountScope empty':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"}]',
  'route harness unknown + route context unknown':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"}]',
  'route harness unknown + route machineId empty':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'route harness unknown + route label empty':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'route harness unknown + route reservePercent 101':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.routes[0].reservePercent","reason":"must be a number between 0 and 90"}]',
  'route harness unknown + route maxConcurrent 0':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'route accountScope empty + route context unknown':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"}]',
  'route accountScope empty + route machineId empty':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'route accountScope empty + route label empty':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'route accountScope empty + route reservePercent 101':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.routes[0].reservePercent","reason":"must be a number between 0 and 90"}]',
  'route accountScope empty + route maxConcurrent 0':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].accountScope","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'route context unknown + route machineId empty':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"},{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"}]',
  'route context unknown + route label empty':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"},{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'route context unknown + route reservePercent 101':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"},{"path":"delegation.routes[0].reservePercent","reason":"must be a number between 0 and 90"}]',
  'route context unknown + route maxConcurrent 0':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].context","reason":"must be \'professional\', \'personal\'"},{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'route machineId empty + route label empty':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"}]',
  'route machineId empty + route reservePercent 101':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.routes[0].reservePercent","reason":"must be a number between 0 and 90"}]',
  'route machineId empty + route maxConcurrent 0':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].machineId","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'route label empty + route reservePercent 101':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.routes[0].reservePercent","reason":"must be a number between 0 and 90"}]',
  'route label empty + route maxConcurrent 0':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].label","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'route reservePercent 101 + route maxConcurrent 0':
    'shape true config 2e34fdf29d8a issues [{"path":"delegation.routes[0].reservePercent","reason":"must be a number between 0 and 90"},{"path":"delegation.routes[0].maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'rule extra key + rule id upper case':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'rule extra key + rule effect unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rule extra key + rule description empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"}]',
  'rule extra key + rule match extra key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].match","reason":"unknown field(s): extra"}]',
  'rule extra key + rule match checkoutPath relative':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"}]',
  'rule extra key + rule match repository owner only':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"}]',
  'rule extra key + rule match gitAuthorEmail empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule extra key + rule match githubAccount empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule extra key + rule match githubOwner empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule extra key + rule selector extra key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].routes","reason":"unknown field(s): extra"}]',
  'rule extra key + rule selector context unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"}]',
  'rule extra key + rule selector harness unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].routes.harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'rule extra key + rule selector accountScope empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].routes.accountScopes[0]","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule extra key + rule selector provider unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].routes.providers[0]","reason":"must be \'anthropic\', \'openai\'"}]',
  'rule extra key + rule requirements on a forbid rule':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0]","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].require","reason":"is only read on a \'require\' rule"}]',
  'rule id upper case + rule effect unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"},{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rule id upper case + rule description empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"},{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"}]',
  'rule id upper case + rule match extra key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"},{"path":"delegation.rules[0].match","reason":"unknown field(s): extra"}]',
  'rule id upper case + rule match checkoutPath relative':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"},{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"}]',
  'rule id upper case + rule match repository owner only':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"},{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"}]',
  'rule id upper case + rule match gitAuthorEmail empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"},{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule id upper case + rule match githubAccount empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"},{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule id upper case + rule match githubOwner empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"},{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule id upper case + rule selector extra key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"},{"path":"delegation.rules[0].routes","reason":"unknown field(s): extra"}]',
  'rule id upper case + rule selector context unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"},{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"}]',
  'rule id upper case + rule selector harness unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"},{"path":"delegation.rules[0].routes.harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'rule id upper case + rule selector accountScope empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"},{"path":"delegation.rules[0].routes.accountScopes[0]","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule id upper case + rule selector provider unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"},{"path":"delegation.rules[0].routes.providers[0]","reason":"must be \'anthropic\', \'openai\'"}]',
  'rule id upper case + rule requirements on a forbid rule':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"},{"path":"delegation.rules[0].require","reason":"is only read on a \'require\' rule"}]',
  'rule effect unknown + rule description empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"},{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"}]',
  'rule effect unknown + rule match extra key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"},{"path":"delegation.rules[0].match","reason":"unknown field(s): extra"}]',
  'rule effect unknown + rule match checkoutPath relative':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"},{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"}]',
  'rule effect unknown + rule match repository owner only':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"},{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"}]',
  'rule effect unknown + rule match gitAuthorEmail empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"},{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule effect unknown + rule match githubAccount empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"},{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule effect unknown + rule match githubOwner empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"},{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule effect unknown + rule selector extra key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"},{"path":"delegation.rules[0].routes","reason":"unknown field(s): extra"}]',
  'rule effect unknown + rule selector context unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"},{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"}]',
  'rule effect unknown + rule selector harness unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"},{"path":"delegation.rules[0].routes.harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'rule effect unknown + rule selector accountScope empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"},{"path":"delegation.rules[0].routes.accountScopes[0]","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule effect unknown + rule selector provider unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"},{"path":"delegation.rules[0].routes.providers[0]","reason":"must be \'anthropic\', \'openai\'"}]',
  'rule effect unknown + rule requirements on a forbid rule':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].effect","reason":"must be \'forbid\', \'restrict\', \'require\'"}]',
  'rule description empty + rule match extra key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"},{"path":"delegation.rules[0].match","reason":"unknown field(s): extra"}]',
  'rule description empty + rule match checkoutPath relative':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"},{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"}]',
  'rule description empty + rule match repository owner only':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"},{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"}]',
  'rule description empty + rule match gitAuthorEmail empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"},{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule description empty + rule match githubAccount empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"},{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule description empty + rule match githubOwner empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"},{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule description empty + rule selector extra key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"},{"path":"delegation.rules[0].routes","reason":"unknown field(s): extra"}]',
  'rule description empty + rule selector context unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"},{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"}]',
  'rule description empty + rule selector harness unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"},{"path":"delegation.rules[0].routes.harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'rule description empty + rule selector accountScope empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"},{"path":"delegation.rules[0].routes.accountScopes[0]","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule description empty + rule selector provider unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"},{"path":"delegation.rules[0].routes.providers[0]","reason":"must be \'anthropic\', \'openai\'"}]',
  'rule description empty + rule requirements on a forbid rule':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].description","reason":"must be a non-empty string of at most 500 characters"},{"path":"delegation.rules[0].require","reason":"is only read on a \'require\' rule"}]',
  'rule match extra key + rule match checkoutPath relative':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"unknown field(s): extra"}]',
  'rule match extra key + rule match repository owner only':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"unknown field(s): extra"}]',
  'rule match extra key + rule match gitAuthorEmail empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"unknown field(s): extra"}]',
  'rule match extra key + rule match githubAccount empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"unknown field(s): extra"}]',
  'rule match extra key + rule match githubOwner empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"unknown field(s): extra"}]',
  'rule match extra key + rule selector extra key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].routes","reason":"unknown field(s): extra"}]',
  'rule match extra key + rule selector context unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"}]',
  'rule match extra key + rule selector harness unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].routes.harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'rule match extra key + rule selector accountScope empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].routes.accountScopes[0]","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule match extra key + rule selector provider unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].routes.providers[0]","reason":"must be \'anthropic\', \'openai\'"}]',
  'rule match extra key + rule requirements on a forbid rule':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].require","reason":"is only read on a \'require\' rule"}]',
  'rule match checkoutPath relative + rule match repository owner only':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"},{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"}]',
  'rule match checkoutPath relative + rule match gitAuthorEmail empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"},{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule match checkoutPath relative + rule match githubAccount empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"},{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule match checkoutPath relative + rule match githubOwner empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"},{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule match checkoutPath relative + rule selector extra key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"},{"path":"delegation.rules[0].routes","reason":"unknown field(s): extra"}]',
  'rule match checkoutPath relative + rule selector context unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"},{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"}]',
  'rule match checkoutPath relative + rule selector harness unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"},{"path":"delegation.rules[0].routes.harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'rule match checkoutPath relative + rule selector accountScope empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"},{"path":"delegation.rules[0].routes.accountScopes[0]","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule match checkoutPath relative + rule selector provider unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"},{"path":"delegation.rules[0].routes.providers[0]","reason":"must be \'anthropic\', \'openai\'"}]',
  'rule match checkoutPath relative + rule requirements on a forbid rule':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.checkoutPath","reason":"must be an absolute path without . or .. segments"},{"path":"delegation.rules[0].require","reason":"is only read on a \'require\' rule"}]',
  'rule match repository owner only + rule match gitAuthorEmail empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"},{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule match repository owner only + rule match githubAccount empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"},{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule match repository owner only + rule match githubOwner empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"},{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule match repository owner only + rule selector extra key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"},{"path":"delegation.rules[0].routes","reason":"unknown field(s): extra"}]',
  'rule match repository owner only + rule selector context unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"},{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"}]',
  'rule match repository owner only + rule selector harness unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"},{"path":"delegation.rules[0].routes.harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'rule match repository owner only + rule selector accountScope empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"},{"path":"delegation.rules[0].routes.accountScopes[0]","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule match repository owner only + rule selector provider unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"},{"path":"delegation.rules[0].routes.providers[0]","reason":"must be \'anthropic\', \'openai\'"}]',
  'rule match repository owner only + rule requirements on a forbid rule':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.repository","reason":"must be \'owner/name\'"},{"path":"delegation.rules[0].require","reason":"is only read on a \'require\' rule"}]',
  'rule match gitAuthorEmail empty + rule match githubAccount empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule match gitAuthorEmail empty + rule match githubOwner empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule match gitAuthorEmail empty + rule selector extra key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.rules[0].routes","reason":"unknown field(s): extra"}]',
  'rule match gitAuthorEmail empty + rule selector context unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"}]',
  'rule match gitAuthorEmail empty + rule selector harness unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.rules[0].routes.harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'rule match gitAuthorEmail empty + rule selector accountScope empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.rules[0].routes.accountScopes[0]","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule match gitAuthorEmail empty + rule selector provider unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.rules[0].routes.providers[0]","reason":"must be \'anthropic\', \'openai\'"}]',
  'rule match gitAuthorEmail empty + rule requirements on a forbid rule':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.gitAuthorEmail","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.rules[0].require","reason":"is only read on a \'require\' rule"}]',
  'rule match githubAccount empty + rule match githubOwner empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule match githubAccount empty + rule selector extra key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.rules[0].routes","reason":"unknown field(s): extra"}]',
  'rule match githubAccount empty + rule selector context unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"}]',
  'rule match githubAccount empty + rule selector harness unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.rules[0].routes.harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'rule match githubAccount empty + rule selector accountScope empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.rules[0].routes.accountScopes[0]","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule match githubAccount empty + rule selector provider unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.rules[0].routes.providers[0]","reason":"must be \'anthropic\', \'openai\'"}]',
  'rule match githubAccount empty + rule requirements on a forbid rule':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubAccount","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.rules[0].require","reason":"is only read on a \'require\' rule"}]',
  'rule match githubOwner empty + rule selector extra key':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.rules[0].routes","reason":"unknown field(s): extra"}]',
  'rule match githubOwner empty + rule selector context unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"}]',
  'rule match githubOwner empty + rule selector harness unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.rules[0].routes.harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'rule match githubOwner empty + rule selector accountScope empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.rules[0].routes.accountScopes[0]","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule match githubOwner empty + rule selector provider unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.rules[0].routes.providers[0]","reason":"must be \'anthropic\', \'openai\'"}]',
  'rule match githubOwner empty + rule requirements on a forbid rule':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].match.githubOwner","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.rules[0].require","reason":"is only read on a \'require\' rule"}]',
  'rule selector extra key + rule selector context unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes","reason":"unknown field(s): extra"}]',
  'rule selector extra key + rule selector harness unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes","reason":"unknown field(s): extra"}]',
  'rule selector extra key + rule selector accountScope empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes","reason":"unknown field(s): extra"}]',
  'rule selector extra key + rule selector provider unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes","reason":"unknown field(s): extra"}]',
  'rule selector extra key + rule requirements on a forbid rule':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes","reason":"unknown field(s): extra"},{"path":"delegation.rules[0].require","reason":"is only read on a \'require\' rule"}]',
  'rule selector context unknown + rule selector harness unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"},{"path":"delegation.rules[0].routes.harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'rule selector context unknown + rule selector accountScope empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"},{"path":"delegation.rules[0].routes.accountScopes[0]","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule selector context unknown + rule selector provider unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"},{"path":"delegation.rules[0].routes.providers[0]","reason":"must be \'anthropic\', \'openai\'"}]',
  'rule selector context unknown + rule requirements on a forbid rule':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.contexts[0]","reason":"must be \'professional\', \'personal\'"},{"path":"delegation.rules[0].require","reason":"is only read on a \'require\' rule"}]',
  'rule selector harness unknown + rule selector accountScope empty':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.harnesses[0]","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.rules[0].routes.accountScopes[0]","reason":"must be a non-empty string of at most 256 characters"}]',
  'rule selector harness unknown + rule selector provider unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.harnesses[0]","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.rules[0].routes.providers[0]","reason":"must be \'anthropic\', \'openai\'"}]',
  'rule selector harness unknown + rule requirements on a forbid rule':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.harnesses[0]","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.rules[0].require","reason":"is only read on a \'require\' rule"}]',
  'rule selector accountScope empty + rule selector provider unknown':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.accountScopes[0]","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.rules[0].routes.providers[0]","reason":"must be \'anthropic\', \'openai\'"}]',
  'rule selector accountScope empty + rule requirements on a forbid rule':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.accountScopes[0]","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.rules[0].require","reason":"is only read on a \'require\' rule"}]',
  'rule selector provider unknown + rule requirements on a forbid rule':
    'shape true config 0539dc5cdee5 issues [{"path":"delegation.rules[0].routes.providers[0]","reason":"must be \'anthropic\', \'openai\'"},{"path":"delegation.rules[0].require","reason":"is only read on a \'require\' rule"}]',
  'require extra key + require identityEvidence unknown':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"unknown field(s): extra"}]',
  'require extra key + require reservePercent 101':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"unknown field(s): extra"}]',
  'require extra key + require maxConcurrent 0':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"unknown field(s): extra"}]',
  'require extra key + require maxAttempts 9':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require","reason":"unknown field(s): extra"}]',
  'require identityEvidence unknown + require reservePercent 101':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.identityEvidence","reason":"must be \'declared\', \'observed\'"},{"path":"delegation.rules[1].require.reservePercent","reason":"must be a number between 0 and 90"}]',
  'require identityEvidence unknown + require maxConcurrent 0':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.identityEvidence","reason":"must be \'declared\', \'observed\'"},{"path":"delegation.rules[1].require.maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'require identityEvidence unknown + require maxAttempts 9':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.identityEvidence","reason":"must be \'declared\', \'observed\'"},{"path":"delegation.rules[1].require.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'require reservePercent 101 + require maxConcurrent 0':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.reservePercent","reason":"must be a number between 0 and 90"},{"path":"delegation.rules[1].require.maxConcurrent","reason":"must be an integer between 1 and 8"}]',
  'require reservePercent 101 + require maxAttempts 9':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.reservePercent","reason":"must be a number between 0 and 90"},{"path":"delegation.rules[1].require.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'require maxConcurrent 0 + require maxAttempts 9':
    'shape true config ff036cceada6 issues [{"path":"delegation.rules[1].require.maxConcurrent","reason":"must be an integer between 1 and 8"},{"path":"delegation.rules[1].require.maxAttempts","reason":"must be an integer between 1 and 5"}]',
  'preferences extra key + preferences models not a list':
    'shape true config 9995e253e3af issues [{"path":"delegation.preferences","reason":"unknown field(s): extra"},{"path":"delegation.preferences.models","reason":"must be an array"}]',
  'preferences extra key + preferences harness unknown':
    'shape true config 9e9650708091 issues [{"path":"delegation.preferences","reason":"unknown field(s): extra"},{"path":"delegation.preferences.harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'preferences extra key + preferences nearResetMinutes 0':
    'shape true config 499de17fb54f issues [{"path":"delegation.preferences","reason":"unknown field(s): extra"},{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'preferences models not a list + preferences harness unknown':
    'shape true config f9c7f85e40a4 issues [{"path":"delegation.preferences.models","reason":"must be an array"},{"path":"delegation.preferences.harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'preferences models not a list + preferences nearResetMinutes 0':
    'shape true config cc96b035d3b1 issues [{"path":"delegation.preferences.models","reason":"must be an array"},{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'preferences harness unknown + preferences nearResetMinutes 0':
    'shape true config aad094ff8471 issues [{"path":"delegation.preferences.harnesses[0]","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.preferences.nearResetMinutes","reason":"must be null or a number of minutes between 0 (exclusive) and 10080"}]',
  'model extra key + model id upper case':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"unknown field(s): extra"},{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"}]',
  'model extra key + model provider unknown':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"unknown field(s): extra"},{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'model extra key + model nativeId empty':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"unknown field(s): extra"},{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"}]',
  'model extra key + model alias empty':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"unknown field(s): extra"},{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"}]',
  'model extra key + model resolvedVersion empty':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"unknown field(s): extra"},{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"}]',
  'model extra key + model note empty':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"unknown field(s): extra"},{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"}]',
  'model extra key + model harness unknown':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"unknown field(s): extra"},{"path":"delegation.models[0].harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'model extra key + model recommendedFor unknown':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"unknown field(s): extra"},{"path":"delegation.models[0].recommendedFor[0]","reason":"must be \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"}]',
  'model extra key + model discouragedFor unknown':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"unknown field(s): extra"},{"path":"delegation.models[0].discouragedFor[0]","reason":"must be \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"}]',
  'model extra key + model declaredAt absent':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0]","reason":"unknown field(s): extra"},{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'model id upper case + model provider unknown':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"},{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"}]',
  'model id upper case + model nativeId empty':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"},{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"}]',
  'model id upper case + model alias empty':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"},{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"}]',
  'model id upper case + model resolvedVersion empty':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"},{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"}]',
  'model id upper case + model note empty':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"},{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"}]',
  'model id upper case + model harness unknown':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"},{"path":"delegation.models[0].harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'model id upper case + model recommendedFor unknown':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"},{"path":"delegation.models[0].recommendedFor[0]","reason":"must be \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"}]',
  'model id upper case + model discouragedFor unknown':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"},{"path":"delegation.models[0].discouragedFor[0]","reason":"must be \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"}]',
  'model id upper case + model declaredAt absent':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].id","reason":"must match ^[a-z0-9][a-z0-9-]{0,63}$"},{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'model provider unknown + model nativeId empty':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"},{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"}]',
  'model provider unknown + model alias empty':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"},{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"}]',
  'model provider unknown + model resolvedVersion empty':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"},{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"}]',
  'model provider unknown + model note empty':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"},{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"}]',
  'model provider unknown + model harness unknown':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"},{"path":"delegation.models[0].harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'model provider unknown + model recommendedFor unknown':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"},{"path":"delegation.models[0].recommendedFor[0]","reason":"must be \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"}]',
  'model provider unknown + model discouragedFor unknown':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"},{"path":"delegation.models[0].discouragedFor[0]","reason":"must be \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"}]',
  'model provider unknown + model declaredAt absent':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].provider","reason":"must be \'anthropic\', \'openai\'"},{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'model nativeId empty + model alias empty':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"}]',
  'model nativeId empty + model resolvedVersion empty':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"}]',
  'model nativeId empty + model note empty':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"}]',
  'model nativeId empty + model harness unknown':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.models[0].harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'model nativeId empty + model recommendedFor unknown':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.models[0].recommendedFor[0]","reason":"must be \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"}]',
  'model nativeId empty + model discouragedFor unknown':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.models[0].discouragedFor[0]","reason":"must be \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"}]',
  'model nativeId empty + model declaredAt absent':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].nativeId","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'model alias empty + model resolvedVersion empty':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"}]',
  'model alias empty + model note empty':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"}]',
  'model alias empty + model harness unknown':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.models[0].harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'model alias empty + model recommendedFor unknown':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.models[0].recommendedFor[0]","reason":"must be \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"}]',
  'model alias empty + model discouragedFor unknown':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.models[0].discouragedFor[0]","reason":"must be \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"}]',
  'model alias empty + model declaredAt absent':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].alias","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'model resolvedVersion empty + model note empty':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"}]',
  'model resolvedVersion empty + model harness unknown':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.models[0].harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'model resolvedVersion empty + model recommendedFor unknown':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.models[0].recommendedFor[0]","reason":"must be \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"}]',
  'model resolvedVersion empty + model discouragedFor unknown':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.models[0].discouragedFor[0]","reason":"must be \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"}]',
  'model resolvedVersion empty + model declaredAt absent':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].resolvedVersion","reason":"must be a non-empty string of at most 256 characters"},{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'model note empty + model harness unknown':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"},{"path":"delegation.models[0].harnesses[0]","reason":"must be \'claude-code\', \'codex\'"}]',
  'model note empty + model recommendedFor unknown':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"},{"path":"delegation.models[0].recommendedFor[0]","reason":"must be \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"}]',
  'model note empty + model discouragedFor unknown':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"},{"path":"delegation.models[0].discouragedFor[0]","reason":"must be \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"}]',
  'model note empty + model declaredAt absent':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].note","reason":"must be a non-empty string of at most 500 characters"},{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'model harness unknown + model recommendedFor unknown':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].harnesses[0]","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.models[0].recommendedFor[0]","reason":"must be \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"}]',
  'model harness unknown + model discouragedFor unknown':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].harnesses[0]","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.models[0].discouragedFor[0]","reason":"must be \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"}]',
  'model harness unknown + model declaredAt absent':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].harnesses[0]","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'model recommendedFor unknown + model discouragedFor unknown':
    "shape true config a3219df6aae8 issues [{\"path\":\"delegation.models[0].recommendedFor[0]\",\"reason\":\"must be 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"},{\"path\":\"delegation.models[0].discouragedFor[0]\",\"reason\":\"must be 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'model recommendedFor unknown + model declaredAt absent':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].recommendedFor[0]","reason":"must be \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"},{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
  'model discouragedFor unknown + model declaredAt absent':
    'shape true config a3219df6aae8 issues [{"path":"delegation.models[0].discouragedFor[0]","reason":"must be \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"},{"path":"delegation.models[0].declaredAt","reason":"is required and must be an RFC 3339 date-time"}]',
};
const NO_MACHINE_OUTCOMES: Readonly<Record<string, string>> = {
  'a route without a machine id':
    'shape true config 954101ab024c issues [{"path":"delegation.routes[0].machineId","reason":"is required because no local machine identity is known"}]',
  'a route with its own machine id': 'shape true config 93310f64ec46 issues []',
  'a route without a machine id and other faults':
    'shape true config 954101ab024c issues [{"path":"delegation.routes[0]","reason":"unknown field(s): extra"},{"path":"delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"},{"path":"delegation.routes[0].machineId","reason":"is required because no local machine identity is known"}]',
  'the whole config':
    'shape true config ae374853e15f issues [{"path":"delegation.routes[1].machineId","reason":"is required because no local machine identity is known"}]',
  'a wrong shape':
    'shape false config 954101ab024c issues [{"path":"delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
};
const CUSTOM_PATH_OUTCOMES: Readonly<Record<string, string>> = {
  'a route without a machine id': 'shape true config f8aa5812f5c9 issues []',
  'a route with its own machine id': 'shape true config 93310f64ec46 issues []',
  'a route without a machine id and other faults':
    'shape true config 954101ab024c issues [{"path":"home.delegation.routes[0]","reason":"unknown field(s): extra"},{"path":"home.delegation.routes[0].harness","reason":"must be \'claude-code\', \'codex\'"}]',
  'the whole config': 'shape true config a2e995fb4f20 issues []',
  'a wrong shape':
    'shape false config 954101ab024c issues [{"path":"home.delegation","reason":"must be an object with optional defaults and preferences objects and optional routes, rules and models arrays"}]',
};

describe('delegation config parsers (characterization recorded on the hand parsers)', () => {
  test('every config case keeps its recorded config, issues and shape answer', () => {
    expect(outcomeDifferences(recordOutcomes(configCases, configOutcome(MACHINE)), CONFIG_OUTCOMES)).toEqual([]);
  });

  test('every pair of config faults keeps its recorded issue list and order', () => {
    expect(
      outcomeDifferences(
        recordOutcomes(faultPairCases(CONFIG, configFaults), configOutcome(MACHINE)),
        CONFIG_PAIR_OUTCOMES,
      ),
    ).toEqual([]);
  });

  test('every pair of faults inside one entry keeps its recorded issue list and order', () => {
    const actual = recordOutcomes(entryPairCases, configOutcome(MACHINE));
    expect(outcomeDifferences(actual, CONFIG_ENTRY_PAIR_OUTCOMES)).toEqual([]);
  });

  test('without a local machine identity, every case keeps its recorded outcome', () => {
    expect(outcomeDifferences(recordOutcomes(machineCases, configOutcome(null)), NO_MACHINE_OUTCOMES)).toEqual([]);
  });

  test('under another config path, every case keeps its recorded outcome', () => {
    expect(
      outcomeDifferences(recordOutcomes(machineCases, configOutcome(MACHINE, 'home.delegation')), CUSTOM_PATH_OUTCOMES),
    ).toEqual([]);
  });
});
