/**
 * Characterization of the request and selection parsers, recorded on the hand parsers before their
 * conversion to Effect Schema (plan 148, packet C3). The issue lists reach the CLI and the MCP tools as they
 * are (path, reason, order), and `parseDelegationSelection` also re-reads every stored selection
 * (`parseDelegationJob`): every recorded outcome must hold unchanged, accepted ones with the digest of their
 * exact output, refused ones with their exact issue list.
 */
import { describe, expect, test } from 'bun:test';
import {
  type Fault,
  faultPairCases,
  listBoundProbes,
  outcomeDifferences,
  type Probe,
  probeCases,
  recordOutcomes,
  textBoundProbes,
  valueDigest,
} from './delegation-characterization.test-fixture';
import { parseDelegationRequest, parseDelegationSelection } from './delegation-request';
import { DELEGATION_BOUNDS as B } from './delegation-vocabulary';

const UUID = '0f8d2c4e-9a1b-4c3d-8e7f-123456789abc';

const REQUEST = {
  action: 'read-only-review',
  checkout: { path: '/work/projects/alpha' },
  client: { correlationId: 'corr-1', name: 'claude-code', sessionRef: 'session-1' },
  constraints: ['Do not suggest a rewrite'],
  criteria: ['Every bound is tested'],
  objective: 'Review the parser change for off-by-one errors.',
  retryOf: UUID,
  schemaVersion: 1,
  scope: { commit: 'HEAD', kind: 'commit' },
  taskCategory: 'correctness',
};
const RANGE_REQUEST = { ...REQUEST, scope: { base: 'main', head: 'feature/x', kind: 'range' } };

const objectProbes: readonly Probe[] = [
  ['unknown key', (current) => ({ ...(current as object), extra: 1 })],
  ['two unknown keys', (current) => ({ ...(current as object), extra: 1, other: undefined })],
  ['wrapped in an array', (current) => [current]],
];

const revisionProbes: readonly Probe[] = [
  ['revision with every allowed character', () => 'a-Z_0.9/@{}^~+'],
  ['revision starting with a dash', () => '-x'],
  ['revision with a space', () => 'a b'],
  ['revision with a colon', () => 'a:b'],
  ['revision of 256 characters', () => 'r'.repeat(256)],
  ['revision of 257 characters', () => 'r'.repeat(257)],
  ['revision HEAD~2', () => 'HEAD~2'],
];

const pathProbes: readonly Probe[] = [
  ['root path', () => '/'],
  ['path with doubled and trailing slashes', () => '//work//alpha/'],
  ['path with a dot segment', () => '/work/./alpha'],
  ['path with a dot-dot segment', () => '/work/../alpha'],
  ['relative path', () => 'work/alpha'],
  ['path of 4096 characters', () => `/${'p'.repeat(4095)}`],
  ['path of 4097 characters', () => `/${'p'.repeat(4096)}`],
  ['path with a bell', () => '/work/\u0007'],
  ['padded path', () => ' /work/alpha '],
];

const uuidProbes: readonly Probe[] = [
  ['upper-case uuid', () => UUID.toUpperCase()],
  ['uuid without dashes', () => UUID.replaceAll('-', '')],
  ['uuid', () => UUID],
];

const requestCases = [
  ...probeCases(REQUEST, [
    [[], objectProbes],
    [
      ['schemaVersion'],
      [
        ['2', () => 2],
        ["'1'", () => '1'],
      ],
    ],
    [
      ['action'],
      [
        ['reserved code-change', () => 'code-change'],
        ['reserved commit', () => 'commit'],
        ['reserved publish', () => 'publish'],
        ['upper case', () => 'READ-ONLY-REVIEW'],
      ],
    ],
    [
      ['taskCategory'],
      [
        ['general-review', () => 'general-review'],
        ['security', () => 'security'],
        ['design', () => 'design'],
        ['tests', () => 'tests'],
        ['documentation', () => 'documentation'],
        ['unknown category', () => 'speed'],
      ],
    ],
    [['objective'], textBoundProbes(B.maxObjectiveCharacters)],
    [['checkout'], objectProbes],
    [['checkout', 'path'], pathProbes],
    [
      ['scope'],
      [...objectProbes, ['reserved working-tree with extra keys', () => ({ extra: 1, kind: 'working-tree' })]],
    ],
    [
      ['scope', 'kind'],
      [
        ['range with commit keys', () => 'range'],
        ['reserved working-tree', () => 'working-tree'],
        ['unknown kind', () => 'branch'],
      ],
    ],
    [['scope', 'commit'], revisionProbes],
    [['criteria'], listBoundProbes(B.maxCriteria, 'criterion')],
    [['criteria', 0], textBoundProbes(B.maxCriterionCharacters)],
    [['constraints'], listBoundProbes(B.maxConstraints, 'constraint')],
    [['constraints', 0], textBoundProbes(B.maxConstraintCharacters)],
    [['retryOf'], uuidProbes],
    [['client'], objectProbes],
    [['client', 'name'], textBoundProbes(B.maxClientNameCharacters)],
    [['client', 'correlationId'], textBoundProbes(B.maxClientCorrelationCharacters)],
    [['client', 'sessionRef'], textBoundProbes(B.maxClientSessionRefCharacters)],
  ]),
  ...probeCases(RANGE_REQUEST, [
    [['scope'], objectProbes],
    [['scope', 'kind'], [['commit with range keys', () => 'commit']]],
    [['scope', 'base'], revisionProbes],
    [['scope', 'head'], revisionProbes],
  ]).map(([name, input]) => [`range ${name}`, input] as const),
  ['range both revisions invalid', { ...RANGE_REQUEST, scope: { base: '-a', head: '-b', kind: 'range' } }],
  ['empty client', { ...REQUEST, client: {} }],
  ['minimal request', { ...REQUEST, client: undefined, retryOf: undefined }],
  ['an object with an inherited member', Object.assign(Object.create({ inherited: 1 }), REQUEST)],
] as const;

const requestFaults: readonly Fault[] = [
  ['unknown key', [], (current) => ({ ...(current as object), extra: 1 })],
  ['schemaVersion 2', ['schemaVersion'], () => 2],
  ['action unknown', ['action'], () => 'merge'],
  ['action reserved', ['action'], () => 'publish'],
  ['taskCategory absent', ['taskCategory'], () => undefined],
  ['objective blank', ['objective'], () => ' '],
  ['checkout relative', ['checkout', 'path'], () => 'alpha'],
  ['checkout extra key', ['checkout'], () => ({ extra: 1, path: '/a' })],
  ['scope not an object', ['scope'], () => 'HEAD'],
  ['scope reserved', ['scope', 'kind'], () => 'working-tree'],
  ['scope commit invalid', ['scope', 'commit'], () => '-x'],
  ['criteria over bound', ['criteria'], () => Array.from({ length: 13 }, () => 'c')],
  ['constraints entry blank', ['constraints', 0], () => ''],
  ['retryOf upper case', ['retryOf'], () => UUID.toUpperCase()],
  ['client not an object', ['client'], () => 'cli'],
  ['client name too long', ['client', 'name'], () => 'n'.repeat(65)],
  ['client sessionRef blank', ['client', 'sessionRef'], () => ''],
];

/** Faults on the fields of one nested object, one group per object: each pair pins the issue order inside it. */
const requestEntryPairCases = [
  ...faultPairCases(REQUEST, [
    ['client extra key', ['client', 'extra'], () => 1],
    ['client name too long', ['client', 'name'], () => 'n'.repeat(65)],
    ['client correlationId blank', ['client', 'correlationId'], () => ''],
    ['client sessionRef blank', ['client', 'sessionRef'], () => ''],
  ]),
  ...faultPairCases(REQUEST, [
    ['checkout extra key', ['checkout', 'extra'], () => 1],
    ['checkout relative', ['checkout', 'path'], () => 'alpha'],
  ]),
  ...faultPairCases(RANGE_REQUEST, [
    ['range scope extra key', ['scope', 'extra'], () => 1],
    ['range scope base invalid', ['scope', 'base'], () => '-a'],
    ['range scope head invalid', ['scope', 'head'], () => '-b'],
  ]),
];

const requestOutcome = (input: unknown): string => {
  const result = parseDelegationRequest(input);
  if (result.kind === 'ok') {
    return `ok ${valueDigest(result)}`;
  }
  return result.kind === 'invalid'
    ? `invalid ${JSON.stringify(result.issues)}`
    : `unsupported ${JSON.stringify(result)}`;
};

const CHOICE = {
  confidence: 0.75,
  kind: 'choice',
  qualificationId: UUID,
  rationale: ['Cheapest admissible route'],
  routeId: 'declared:["machine-a","codex","work"]',
  selectorVersion: 'selector/1',
};
const ABSTENTION = {
  kind: 'abstain',
  note: 'Keep it with the caller.',
  qualificationId: UUID,
  reason: 'keep-with-caller',
  selectorVersion: 'selector/1',
};

const commonSelectionPlaces = [
  [[], objectProbes],
  [
    ['kind'],
    [
      ['choice', () => 'choice'],
      ['abstain', () => 'abstain'],
      ['unknown kind', () => 'defer'],
    ],
  ],
  [['qualificationId'], uuidProbes],
  [['selectorVersion'], textBoundProbes(B.maxSelectorVersionCharacters)],
] as const;

const selectionCases = [
  ...probeCases(CHOICE, [
    ...commonSelectionPlaces,
    [['routeId'], [...textBoundProbes(512), ['routing id of 513 characters', () => 'r'.repeat(513)]]],
    [
      ['confidence'],
      [
        ['1', () => 1],
        ['1.0001', () => 1.0001],
        ['-0', () => -0],
        ['0.5', () => 0.5],
      ],
    ],
    [['rationale'], listBoundProbes(B.maxSelectionRationale, 'reason')],
    [['rationale', 0], textBoundProbes(B.maxSelectionRationaleCharacters)],
  ]).map(([name, input]) => [`choice ${name}`, input] as const),
  ...probeCases(ABSTENTION, [
    ...commonSelectionPlaces,
    [
      ['reason'],
      [
        ['no-suitable-route', () => 'no-suitable-route'],
        ['insufficient-confidence', () => 'insufficient-confidence'],
        ['task-unsuitable', () => 'task-unsuitable'],
        ['unknown reason', () => 'tired'],
      ],
    ],
    [['note'], textBoundProbes(500)],
  ]).map(([name, input]) => [`abstain ${name}`, input] as const),
  ['minimal choice', { kind: 'choice', qualificationId: UUID, routeId: 'route-a', selectorVersion: 'v' }],
  ['minimal abstention', { kind: 'abstain', qualificationId: UUID, reason: 'task-unsuitable', selectorVersion: 'v' }],
  ['an abstention with choice keys', { ...ABSTENTION, routeId: 'route-a' }],
  ['a choice with abstention keys', { ...CHOICE, reason: 'keep-with-caller' }],
] as const;

const choiceFaults: readonly Fault[] = [
  ['qualificationId upper case', ['qualificationId'], () => UUID.toUpperCase()],
  ['selectorVersion blank', ['selectorVersion'], () => ' '],
  ['routeId blank', ['routeId'], () => ' '],
  ['routeId with a bell', ['routeId'], () => 'route\u0007'],
  ['confidence 2', ['confidence'], () => 2],
  ['rationale not a list', ['rationale'], () => 'because'],
  ['rationale entry blank', ['rationale', 0], () => ''],
];
const abstentionFaults: readonly Fault[] = [
  ['qualificationId absent', ['qualificationId'], () => undefined],
  ['selectorVersion too long', ['selectorVersion'], () => 'v'.repeat(129)],
  ['reason unknown', ['reason'], () => 'tired'],
  ['note blank', ['note'], () => ''],
];

const selectionOutcome = (input: unknown): string => {
  const result = parseDelegationSelection(input);
  return result.kind === 'ok' ? `ok ${valueDigest(result)}` : `invalid ${JSON.stringify(result.issues)}`;
};

/** A stored selection is the JSON text of a parsed one; the store reads it back through the same parser. */
const storedSelectionOutcome = (input: unknown): string => selectionOutcome(JSON.parse(JSON.stringify(input)));

const REQUEST_OUTCOMES: Readonly<Record<string, string>> = {
  '(root) absent': 'invalid [{"path":"","reason":"must be an object"}]',
  '(root) undefined': 'invalid [{"path":"","reason":"must be an object"}]',
  '(root) null': 'invalid [{"path":"","reason":"must be an object"}]',
  '(root) true': 'invalid [{"path":"","reason":"must be an object"}]',
  '(root) 0': 'invalid [{"path":"","reason":"must be an object"}]',
  '(root) -1': 'invalid [{"path":"","reason":"must be an object"}]',
  '(root) 1.5': 'invalid [{"path":"","reason":"must be an object"}]',
  '(root) NaN': 'invalid [{"path":"","reason":"must be an object"}]',
  '(root) Infinity': 'invalid [{"path":"","reason":"must be an object"}]',
  '(root) 2^53': 'invalid [{"path":"","reason":"must be an object"}]',
  '(root) empty string': 'invalid [{"path":"","reason":"must be an object"}]',
  '(root) blank string': 'invalid [{"path":"","reason":"must be an object"}]',
  '(root) text': 'invalid [{"path":"","reason":"must be an object"}]',
  '(root) text with a bell': 'invalid [{"path":"","reason":"must be an object"}]',
  '(root) text with a line break': 'invalid [{"path":"","reason":"must be an object"}]',
  '(root) empty array': 'invalid [{"path":"","reason":"must be an object"}]',
  '(root) array of text': 'invalid [{"path":"","reason":"must be an object"}]',
  '(root) empty object':
    'invalid [{"path":"schemaVersion","reason":"must be 1"},{"path":"action","reason":"must be \'read-only-review\'"},{"path":"taskCategory","reason":"must be one of \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"},{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"},{"path":"checkout","reason":"must be an object with a path"},{"path":"scope","reason":"must be an object with a kind"},{"path":"criteria","reason":"must be an array of strings"},{"path":"constraints","reason":"must be an array of strings"}]',
  '(root) object with a key':
    'invalid [{"path":"","reason":"unknown field(s): key"},{"path":"schemaVersion","reason":"must be 1"},{"path":"action","reason":"must be \'read-only-review\'"},{"path":"taskCategory","reason":"must be one of \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"},{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"},{"path":"checkout","reason":"must be an object with a path"},{"path":"scope","reason":"must be an object with a kind"},{"path":"criteria","reason":"must be an array of strings"},{"path":"constraints","reason":"must be an array of strings"}]',
  '(root) unknown key': 'invalid [{"path":"","reason":"unknown field(s): extra"}]',
  '(root) two unknown keys': 'invalid [{"path":"","reason":"unknown field(s): extra, other"}]',
  '(root) wrapped in an array': 'invalid [{"path":"","reason":"must be an object"}]',
  'schemaVersion absent': 'invalid [{"path":"schemaVersion","reason":"must be 1"}]',
  'schemaVersion undefined': 'invalid [{"path":"schemaVersion","reason":"must be 1"}]',
  'schemaVersion null': 'invalid [{"path":"schemaVersion","reason":"must be 1"}]',
  'schemaVersion true': 'invalid [{"path":"schemaVersion","reason":"must be 1"}]',
  'schemaVersion 0': 'invalid [{"path":"schemaVersion","reason":"must be 1"}]',
  'schemaVersion -1': 'invalid [{"path":"schemaVersion","reason":"must be 1"}]',
  'schemaVersion 1.5': 'invalid [{"path":"schemaVersion","reason":"must be 1"}]',
  'schemaVersion NaN': 'invalid [{"path":"schemaVersion","reason":"must be 1"}]',
  'schemaVersion Infinity': 'invalid [{"path":"schemaVersion","reason":"must be 1"}]',
  'schemaVersion 2^53': 'invalid [{"path":"schemaVersion","reason":"must be 1"}]',
  'schemaVersion empty string': 'invalid [{"path":"schemaVersion","reason":"must be 1"}]',
  'schemaVersion blank string': 'invalid [{"path":"schemaVersion","reason":"must be 1"}]',
  'schemaVersion text': 'invalid [{"path":"schemaVersion","reason":"must be 1"}]',
  'schemaVersion text with a bell': 'invalid [{"path":"schemaVersion","reason":"must be 1"}]',
  'schemaVersion text with a line break': 'invalid [{"path":"schemaVersion","reason":"must be 1"}]',
  'schemaVersion empty array': 'invalid [{"path":"schemaVersion","reason":"must be 1"}]',
  'schemaVersion array of text': 'invalid [{"path":"schemaVersion","reason":"must be 1"}]',
  'schemaVersion empty object': 'invalid [{"path":"schemaVersion","reason":"must be 1"}]',
  'schemaVersion object with a key': 'invalid [{"path":"schemaVersion","reason":"must be 1"}]',
  'schemaVersion 2': 'invalid [{"path":"schemaVersion","reason":"must be 1"}]',
  "schemaVersion '1'": 'invalid [{"path":"schemaVersion","reason":"must be 1"}]',
  'action absent': 'invalid [{"path":"action","reason":"must be \'read-only-review\'"}]',
  'action undefined': 'invalid [{"path":"action","reason":"must be \'read-only-review\'"}]',
  'action null': 'invalid [{"path":"action","reason":"must be \'read-only-review\'"}]',
  'action true': 'invalid [{"path":"action","reason":"must be \'read-only-review\'"}]',
  'action 0': 'invalid [{"path":"action","reason":"must be \'read-only-review\'"}]',
  'action -1': 'invalid [{"path":"action","reason":"must be \'read-only-review\'"}]',
  'action 1.5': 'invalid [{"path":"action","reason":"must be \'read-only-review\'"}]',
  'action NaN': 'invalid [{"path":"action","reason":"must be \'read-only-review\'"}]',
  'action Infinity': 'invalid [{"path":"action","reason":"must be \'read-only-review\'"}]',
  'action 2^53': 'invalid [{"path":"action","reason":"must be \'read-only-review\'"}]',
  'action empty string': 'invalid [{"path":"action","reason":"must be \'read-only-review\'"}]',
  'action blank string': 'invalid [{"path":"action","reason":"must be \'read-only-review\'"}]',
  'action text': 'invalid [{"path":"action","reason":"must be \'read-only-review\'"}]',
  'action text with a bell': 'invalid [{"path":"action","reason":"must be \'read-only-review\'"}]',
  'action text with a line break': 'invalid [{"path":"action","reason":"must be \'read-only-review\'"}]',
  'action empty array': 'invalid [{"path":"action","reason":"must be \'read-only-review\'"}]',
  'action array of text': 'invalid [{"path":"action","reason":"must be \'read-only-review\'"}]',
  'action empty object': 'invalid [{"path":"action","reason":"must be \'read-only-review\'"}]',
  'action object with a key': 'invalid [{"path":"action","reason":"must be \'read-only-review\'"}]',
  'action reserved code-change':
    'unsupported {"kind":"unsupported","message":"Action \'code-change\' is not executed by this version; the supported action is \'read-only-review\'.","reason":"action-unsupported"}',
  'action reserved commit':
    'unsupported {"kind":"unsupported","message":"Action \'commit\' is not executed by this version; the supported action is \'read-only-review\'.","reason":"action-unsupported"}',
  'action reserved publish':
    'unsupported {"kind":"unsupported","message":"Action \'publish\' is not executed by this version; the supported action is \'read-only-review\'.","reason":"action-unsupported"}',
  'action upper case': 'invalid [{"path":"action","reason":"must be \'read-only-review\'"}]',
  'taskCategory absent':
    "invalid [{\"path\":\"taskCategory\",\"reason\":\"must be one of 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'taskCategory undefined':
    "invalid [{\"path\":\"taskCategory\",\"reason\":\"must be one of 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'taskCategory null':
    "invalid [{\"path\":\"taskCategory\",\"reason\":\"must be one of 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'taskCategory true':
    "invalid [{\"path\":\"taskCategory\",\"reason\":\"must be one of 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'taskCategory 0':
    "invalid [{\"path\":\"taskCategory\",\"reason\":\"must be one of 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'taskCategory -1':
    "invalid [{\"path\":\"taskCategory\",\"reason\":\"must be one of 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'taskCategory 1.5':
    "invalid [{\"path\":\"taskCategory\",\"reason\":\"must be one of 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'taskCategory NaN':
    "invalid [{\"path\":\"taskCategory\",\"reason\":\"must be one of 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'taskCategory Infinity':
    "invalid [{\"path\":\"taskCategory\",\"reason\":\"must be one of 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'taskCategory 2^53':
    "invalid [{\"path\":\"taskCategory\",\"reason\":\"must be one of 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'taskCategory empty string':
    "invalid [{\"path\":\"taskCategory\",\"reason\":\"must be one of 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'taskCategory blank string':
    "invalid [{\"path\":\"taskCategory\",\"reason\":\"must be one of 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'taskCategory text':
    "invalid [{\"path\":\"taskCategory\",\"reason\":\"must be one of 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'taskCategory text with a bell':
    "invalid [{\"path\":\"taskCategory\",\"reason\":\"must be one of 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'taskCategory text with a line break':
    "invalid [{\"path\":\"taskCategory\",\"reason\":\"must be one of 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'taskCategory empty array':
    "invalid [{\"path\":\"taskCategory\",\"reason\":\"must be one of 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'taskCategory array of text':
    "invalid [{\"path\":\"taskCategory\",\"reason\":\"must be one of 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'taskCategory empty object':
    "invalid [{\"path\":\"taskCategory\",\"reason\":\"must be one of 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'taskCategory object with a key':
    "invalid [{\"path\":\"taskCategory\",\"reason\":\"must be one of 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'taskCategory general-review': 'ok f7fc51b99dac',
  'taskCategory security': 'ok 5bb5f51fa2e4',
  'taskCategory design': 'ok 35c7fd0bb9be',
  'taskCategory tests': 'ok 48cff9223c8d',
  'taskCategory documentation': 'ok 882a9f282b3c',
  'taskCategory unknown category':
    "invalid [{\"path\":\"taskCategory\",\"reason\":\"must be one of 'general-review', 'correctness', 'security', 'design', 'tests', 'documentation'\"}]",
  'objective absent':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"}]',
  'objective undefined':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"}]',
  'objective null':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"}]',
  'objective true':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"}]',
  'objective 0':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"}]',
  'objective -1':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"}]',
  'objective 1.5':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"}]',
  'objective NaN':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"}]',
  'objective Infinity':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"}]',
  'objective 2^53':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"}]',
  'objective empty string':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"}]',
  'objective blank string':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"}]',
  'objective text': 'ok 6f088de676a7',
  'objective text with a bell':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"}]',
  'objective text with a line break':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"}]',
  'objective empty array':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"}]',
  'objective array of text':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"}]',
  'objective empty object':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"}]',
  'objective object with a key':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"}]',
  'objective 2000 characters': 'ok e867e7ced366',
  'objective 2001 characters':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"}]',
  'objective 1999 characters and a surrogate pair':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"}]',
  'objective text with a C1 control':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"}]',
  'objective text with a DEL':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"}]',
  'objective text with a tab':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"}]',
  'objective text with a carriage return':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"}]',
  'objective padded text': 'ok 77a4f3e1f1d0',
  'checkout absent': 'invalid [{"path":"checkout","reason":"must be an object with a path"}]',
  'checkout undefined': 'invalid [{"path":"checkout","reason":"must be an object with a path"}]',
  'checkout null': 'invalid [{"path":"checkout","reason":"must be an object with a path"}]',
  'checkout true': 'invalid [{"path":"checkout","reason":"must be an object with a path"}]',
  'checkout 0': 'invalid [{"path":"checkout","reason":"must be an object with a path"}]',
  'checkout -1': 'invalid [{"path":"checkout","reason":"must be an object with a path"}]',
  'checkout 1.5': 'invalid [{"path":"checkout","reason":"must be an object with a path"}]',
  'checkout NaN': 'invalid [{"path":"checkout","reason":"must be an object with a path"}]',
  'checkout Infinity': 'invalid [{"path":"checkout","reason":"must be an object with a path"}]',
  'checkout 2^53': 'invalid [{"path":"checkout","reason":"must be an object with a path"}]',
  'checkout empty string': 'invalid [{"path":"checkout","reason":"must be an object with a path"}]',
  'checkout blank string': 'invalid [{"path":"checkout","reason":"must be an object with a path"}]',
  'checkout text': 'invalid [{"path":"checkout","reason":"must be an object with a path"}]',
  'checkout text with a bell': 'invalid [{"path":"checkout","reason":"must be an object with a path"}]',
  'checkout text with a line break': 'invalid [{"path":"checkout","reason":"must be an object with a path"}]',
  'checkout empty array': 'invalid [{"path":"checkout","reason":"must be an object with a path"}]',
  'checkout array of text': 'invalid [{"path":"checkout","reason":"must be an object with a path"}]',
  'checkout empty object':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'checkout object with a key': 'invalid [{"path":"checkout","reason":"unknown field(s): key"}]',
  'checkout unknown key': 'invalid [{"path":"checkout","reason":"unknown field(s): extra"}]',
  'checkout two unknown keys': 'invalid [{"path":"checkout","reason":"unknown field(s): extra, other"}]',
  'checkout wrapped in an array': 'invalid [{"path":"checkout","reason":"must be an object with a path"}]',
  'checkout.path absent':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'checkout.path undefined':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'checkout.path null':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'checkout.path true':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'checkout.path 0':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'checkout.path -1':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'checkout.path 1.5':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'checkout.path NaN':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'checkout.path Infinity':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'checkout.path 2^53':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'checkout.path empty string':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'checkout.path blank string':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'checkout.path text':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'checkout.path text with a bell':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'checkout.path text with a line break':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'checkout.path empty array':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'checkout.path array of text':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'checkout.path empty object':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'checkout.path object with a key':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'checkout.path root path': 'ok d3ccfea13eaf',
  'checkout.path path with doubled and trailing slashes': 'ok 51b1d31543e8',
  'checkout.path path with a dot segment':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'checkout.path path with a dot-dot segment':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'checkout.path relative path':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'checkout.path path of 4096 characters': 'ok f2e08583213c',
  'checkout.path path of 4097 characters':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'checkout.path path with a bell':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'checkout.path padded path':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'scope absent': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'scope undefined': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'scope null': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'scope true': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'scope 0': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'scope -1': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'scope 1.5': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'scope NaN': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'scope Infinity': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'scope 2^53': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'scope empty string': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'scope blank string': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'scope text': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'scope text with a bell': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'scope text with a line break': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'scope empty array': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'scope array of text': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'scope empty object': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'scope object with a key': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'scope unknown key': 'invalid [{"path":"scope","reason":"unknown field(s) for a commit scope: extra"}]',
  'scope two unknown keys': 'invalid [{"path":"scope","reason":"unknown field(s) for a commit scope: extra, other"}]',
  'scope wrapped in an array': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'scope reserved working-tree with extra keys':
    'unsupported {"kind":"unsupported","message":"Scope \'working-tree\' cannot be frozen for a worker; the supported scopes are \'commit\', \'range\' (committed objects only).","reason":"scope-unsupported"}',
  'scope.kind absent': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'scope.kind undefined': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'scope.kind null': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'scope.kind true': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'scope.kind 0': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'scope.kind -1': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'scope.kind 1.5': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'scope.kind NaN': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'scope.kind Infinity': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'scope.kind 2^53': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'scope.kind empty string': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'scope.kind blank string': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'scope.kind text': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'scope.kind text with a bell': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'scope.kind text with a line break':
    'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'scope.kind empty array': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'scope.kind array of text': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'scope.kind empty object': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'scope.kind object with a key': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'scope.kind range with commit keys':
    'invalid [{"path":"scope","reason":"unknown field(s) for a range scope: commit"}]',
  'scope.kind reserved working-tree':
    'unsupported {"kind":"unsupported","message":"Scope \'working-tree\' cannot be frozen for a worker; the supported scopes are \'commit\', \'range\' (committed objects only).","reason":"scope-unsupported"}',
  'scope.kind unknown kind': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'scope.commit absent':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'scope.commit undefined':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'scope.commit null':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'scope.commit true':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'scope.commit 0':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'scope.commit -1':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'scope.commit 1.5':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'scope.commit NaN':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'scope.commit Infinity':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'scope.commit 2^53':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'scope.commit empty string':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'scope.commit blank string':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'scope.commit text': 'ok 081276a67d91',
  'scope.commit text with a bell':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'scope.commit text with a line break':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'scope.commit empty array':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'scope.commit array of text':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'scope.commit empty object':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'scope.commit object with a key':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'scope.commit revision with every allowed character': 'ok b4692e093408',
  'scope.commit revision starting with a dash':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'scope.commit revision with a space':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'scope.commit revision with a colon':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'scope.commit revision of 256 characters': 'ok f4ac5ea6f90e',
  'scope.commit revision of 257 characters':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'scope.commit revision HEAD~2': 'ok 3918a9bb3a53',
  'criteria absent': 'invalid [{"path":"criteria","reason":"must be an array of strings"}]',
  'criteria undefined': 'invalid [{"path":"criteria","reason":"must be an array of strings"}]',
  'criteria null': 'invalid [{"path":"criteria","reason":"must be an array of strings"}]',
  'criteria true': 'invalid [{"path":"criteria","reason":"must be an array of strings"}]',
  'criteria 0': 'invalid [{"path":"criteria","reason":"must be an array of strings"}]',
  'criteria -1': 'invalid [{"path":"criteria","reason":"must be an array of strings"}]',
  'criteria 1.5': 'invalid [{"path":"criteria","reason":"must be an array of strings"}]',
  'criteria NaN': 'invalid [{"path":"criteria","reason":"must be an array of strings"}]',
  'criteria Infinity': 'invalid [{"path":"criteria","reason":"must be an array of strings"}]',
  'criteria 2^53': 'invalid [{"path":"criteria","reason":"must be an array of strings"}]',
  'criteria empty string': 'invalid [{"path":"criteria","reason":"must be an array of strings"}]',
  'criteria blank string': 'invalid [{"path":"criteria","reason":"must be an array of strings"}]',
  'criteria text': 'invalid [{"path":"criteria","reason":"must be an array of strings"}]',
  'criteria text with a bell': 'invalid [{"path":"criteria","reason":"must be an array of strings"}]',
  'criteria text with a line break': 'invalid [{"path":"criteria","reason":"must be an array of strings"}]',
  'criteria empty array': 'ok d92ce7338349',
  'criteria array of text': 'ok afc2c7057927',
  'criteria empty object': 'invalid [{"path":"criteria","reason":"must be an array of strings"}]',
  'criteria object with a key': 'invalid [{"path":"criteria","reason":"must be an array of strings"}]',
  'criteria 12 entries': 'ok 471e9b7e1fec',
  'criteria 13 entries': 'invalid [{"path":"criteria","reason":"must list at most 12 entries"}]',
  'criteria hole first':
    'invalid [{"path":"criteria[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'criteria undefined entry':
    'invalid [{"path":"criteria[1]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'criteria first entry twice': 'ok 4dee9c859c6e',
  'criteria.0 absent':
    'invalid [{"path":"criteria[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'criteria.0 undefined':
    'invalid [{"path":"criteria[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'criteria.0 null':
    'invalid [{"path":"criteria[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'criteria.0 true':
    'invalid [{"path":"criteria[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'criteria.0 0':
    'invalid [{"path":"criteria[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'criteria.0 -1':
    'invalid [{"path":"criteria[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'criteria.0 1.5':
    'invalid [{"path":"criteria[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'criteria.0 NaN':
    'invalid [{"path":"criteria[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'criteria.0 Infinity':
    'invalid [{"path":"criteria[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'criteria.0 2^53':
    'invalid [{"path":"criteria[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'criteria.0 empty string':
    'invalid [{"path":"criteria[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'criteria.0 blank string':
    'invalid [{"path":"criteria[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'criteria.0 text': 'ok afc2c7057927',
  'criteria.0 text with a bell':
    'invalid [{"path":"criteria[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'criteria.0 text with a line break':
    'invalid [{"path":"criteria[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'criteria.0 empty array':
    'invalid [{"path":"criteria[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'criteria.0 array of text':
    'invalid [{"path":"criteria[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'criteria.0 empty object':
    'invalid [{"path":"criteria[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'criteria.0 object with a key':
    'invalid [{"path":"criteria[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'criteria.0 500 characters': 'ok 49653550fbec',
  'criteria.0 501 characters':
    'invalid [{"path":"criteria[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'criteria.0 499 characters and a surrogate pair':
    'invalid [{"path":"criteria[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'criteria.0 text with a C1 control':
    'invalid [{"path":"criteria[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'criteria.0 text with a DEL':
    'invalid [{"path":"criteria[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'criteria.0 text with a tab':
    'invalid [{"path":"criteria[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'criteria.0 text with a carriage return':
    'invalid [{"path":"criteria[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'criteria.0 padded text': 'ok 889fd4dd7461',
  'constraints absent': 'invalid [{"path":"constraints","reason":"must be an array of strings"}]',
  'constraints undefined': 'invalid [{"path":"constraints","reason":"must be an array of strings"}]',
  'constraints null': 'invalid [{"path":"constraints","reason":"must be an array of strings"}]',
  'constraints true': 'invalid [{"path":"constraints","reason":"must be an array of strings"}]',
  'constraints 0': 'invalid [{"path":"constraints","reason":"must be an array of strings"}]',
  'constraints -1': 'invalid [{"path":"constraints","reason":"must be an array of strings"}]',
  'constraints 1.5': 'invalid [{"path":"constraints","reason":"must be an array of strings"}]',
  'constraints NaN': 'invalid [{"path":"constraints","reason":"must be an array of strings"}]',
  'constraints Infinity': 'invalid [{"path":"constraints","reason":"must be an array of strings"}]',
  'constraints 2^53': 'invalid [{"path":"constraints","reason":"must be an array of strings"}]',
  'constraints empty string': 'invalid [{"path":"constraints","reason":"must be an array of strings"}]',
  'constraints blank string': 'invalid [{"path":"constraints","reason":"must be an array of strings"}]',
  'constraints text': 'invalid [{"path":"constraints","reason":"must be an array of strings"}]',
  'constraints text with a bell': 'invalid [{"path":"constraints","reason":"must be an array of strings"}]',
  'constraints text with a line break': 'invalid [{"path":"constraints","reason":"must be an array of strings"}]',
  'constraints empty array': 'ok 11fad473831b',
  'constraints array of text': 'ok c0cf13075cd4',
  'constraints empty object': 'invalid [{"path":"constraints","reason":"must be an array of strings"}]',
  'constraints object with a key': 'invalid [{"path":"constraints","reason":"must be an array of strings"}]',
  'constraints 12 entries': 'ok 3a73821de497',
  'constraints 13 entries': 'invalid [{"path":"constraints","reason":"must list at most 12 entries"}]',
  'constraints hole first':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'constraints undefined entry':
    'invalid [{"path":"constraints[1]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'constraints first entry twice': 'ok b5fd32812a51',
  'constraints.0 absent':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'constraints.0 undefined':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'constraints.0 null':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'constraints.0 true':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'constraints.0 0':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'constraints.0 -1':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'constraints.0 1.5':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'constraints.0 NaN':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'constraints.0 Infinity':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'constraints.0 2^53':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'constraints.0 empty string':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'constraints.0 blank string':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'constraints.0 text': 'ok c0cf13075cd4',
  'constraints.0 text with a bell':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'constraints.0 text with a line break':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'constraints.0 empty array':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'constraints.0 array of text':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'constraints.0 empty object':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'constraints.0 object with a key':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'constraints.0 500 characters': 'ok 0027622e7dd8',
  'constraints.0 501 characters':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'constraints.0 499 characters and a surrogate pair':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'constraints.0 text with a C1 control':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'constraints.0 text with a DEL':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'constraints.0 text with a tab':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'constraints.0 text with a carriage return':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'constraints.0 padded text': 'ok cc23ab19ef1b',
  'retryOf absent': 'ok 53ed6eb116df',
  'retryOf undefined': 'ok 53ed6eb116df',
  'retryOf null': 'invalid [{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'retryOf true': 'invalid [{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'retryOf 0': 'invalid [{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'retryOf -1': 'invalid [{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'retryOf 1.5': 'invalid [{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'retryOf NaN': 'invalid [{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'retryOf Infinity': 'invalid [{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'retryOf 2^53': 'invalid [{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'retryOf empty string': 'invalid [{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'retryOf blank string': 'invalid [{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'retryOf text': 'invalid [{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'retryOf text with a bell': 'invalid [{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'retryOf text with a line break':
    'invalid [{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'retryOf empty array': 'invalid [{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'retryOf array of text': 'invalid [{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'retryOf empty object': 'invalid [{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'retryOf object with a key': 'invalid [{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'retryOf upper-case uuid': 'invalid [{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'retryOf uuid without dashes': 'invalid [{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'retryOf uuid': 'ok a82c8219cb6f',
  'client absent': 'ok 787b761b88e2',
  'client undefined': 'ok 787b761b88e2',
  'client null': 'invalid [{"path":"client","reason":"must be an object"}]',
  'client true': 'invalid [{"path":"client","reason":"must be an object"}]',
  'client 0': 'invalid [{"path":"client","reason":"must be an object"}]',
  'client -1': 'invalid [{"path":"client","reason":"must be an object"}]',
  'client 1.5': 'invalid [{"path":"client","reason":"must be an object"}]',
  'client NaN': 'invalid [{"path":"client","reason":"must be an object"}]',
  'client Infinity': 'invalid [{"path":"client","reason":"must be an object"}]',
  'client 2^53': 'invalid [{"path":"client","reason":"must be an object"}]',
  'client empty string': 'invalid [{"path":"client","reason":"must be an object"}]',
  'client blank string': 'invalid [{"path":"client","reason":"must be an object"}]',
  'client text': 'invalid [{"path":"client","reason":"must be an object"}]',
  'client text with a bell': 'invalid [{"path":"client","reason":"must be an object"}]',
  'client text with a line break': 'invalid [{"path":"client","reason":"must be an object"}]',
  'client empty array': 'invalid [{"path":"client","reason":"must be an object"}]',
  'client array of text': 'invalid [{"path":"client","reason":"must be an object"}]',
  'client empty object': 'ok acae77ead0a1',
  'client object with a key': 'invalid [{"path":"client","reason":"unknown field(s): key"}]',
  'client unknown key': 'invalid [{"path":"client","reason":"unknown field(s): extra"}]',
  'client two unknown keys': 'invalid [{"path":"client","reason":"unknown field(s): extra, other"}]',
  'client wrapped in an array': 'invalid [{"path":"client","reason":"must be an object"}]',
  'client.name absent': 'ok fa58b1b102b4',
  'client.name undefined': 'ok fa58b1b102b4',
  'client.name null':
    'invalid [{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'client.name true':
    'invalid [{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'client.name 0':
    'invalid [{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'client.name -1':
    'invalid [{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'client.name 1.5':
    'invalid [{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'client.name NaN':
    'invalid [{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'client.name Infinity':
    'invalid [{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'client.name 2^53':
    'invalid [{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'client.name empty string':
    'invalid [{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'client.name blank string':
    'invalid [{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'client.name text': 'ok 243877fea1de',
  'client.name text with a bell':
    'invalid [{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'client.name text with a line break':
    'invalid [{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'client.name empty array':
    'invalid [{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'client.name array of text':
    'invalid [{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'client.name empty object':
    'invalid [{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'client.name object with a key':
    'invalid [{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'client.name 64 characters': 'ok ed1a900e8389',
  'client.name 65 characters':
    'invalid [{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'client.name 63 characters and a surrogate pair':
    'invalid [{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'client.name text with a C1 control':
    'invalid [{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'client.name text with a DEL':
    'invalid [{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'client.name text with a tab':
    'invalid [{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'client.name text with a carriage return':
    'invalid [{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'client.name padded text': 'ok 87bfe973736e',
  'client.correlationId absent': 'ok 66e2858f0c6e',
  'client.correlationId undefined': 'ok 66e2858f0c6e',
  'client.correlationId null':
    'invalid [{"path":"client.correlationId","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'client.correlationId true':
    'invalid [{"path":"client.correlationId","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'client.correlationId 0':
    'invalid [{"path":"client.correlationId","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'client.correlationId -1':
    'invalid [{"path":"client.correlationId","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'client.correlationId 1.5':
    'invalid [{"path":"client.correlationId","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'client.correlationId NaN':
    'invalid [{"path":"client.correlationId","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'client.correlationId Infinity':
    'invalid [{"path":"client.correlationId","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'client.correlationId 2^53':
    'invalid [{"path":"client.correlationId","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'client.correlationId empty string':
    'invalid [{"path":"client.correlationId","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'client.correlationId blank string':
    'invalid [{"path":"client.correlationId","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'client.correlationId text': 'ok da097cedb9d0',
  'client.correlationId text with a bell':
    'invalid [{"path":"client.correlationId","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'client.correlationId text with a line break':
    'invalid [{"path":"client.correlationId","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'client.correlationId empty array':
    'invalid [{"path":"client.correlationId","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'client.correlationId array of text':
    'invalid [{"path":"client.correlationId","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'client.correlationId empty object':
    'invalid [{"path":"client.correlationId","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'client.correlationId object with a key':
    'invalid [{"path":"client.correlationId","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'client.correlationId 128 characters': 'ok 719cae34fc0f',
  'client.correlationId 129 characters':
    'invalid [{"path":"client.correlationId","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'client.correlationId 127 characters and a surrogate pair':
    'invalid [{"path":"client.correlationId","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'client.correlationId text with a C1 control':
    'invalid [{"path":"client.correlationId","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'client.correlationId text with a DEL':
    'invalid [{"path":"client.correlationId","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'client.correlationId text with a tab':
    'invalid [{"path":"client.correlationId","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'client.correlationId text with a carriage return':
    'invalid [{"path":"client.correlationId","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'client.correlationId padded text': 'ok c992af33fdba',
  'client.sessionRef absent': 'ok a8d49c153c2f',
  'client.sessionRef undefined': 'ok a8d49c153c2f',
  'client.sessionRef null':
    'invalid [{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'client.sessionRef true':
    'invalid [{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'client.sessionRef 0':
    'invalid [{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'client.sessionRef -1':
    'invalid [{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'client.sessionRef 1.5':
    'invalid [{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'client.sessionRef NaN':
    'invalid [{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'client.sessionRef Infinity':
    'invalid [{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'client.sessionRef 2^53':
    'invalid [{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'client.sessionRef empty string':
    'invalid [{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'client.sessionRef blank string':
    'invalid [{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'client.sessionRef text': 'ok 052811aa2a93',
  'client.sessionRef text with a bell':
    'invalid [{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'client.sessionRef text with a line break':
    'invalid [{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'client.sessionRef empty array':
    'invalid [{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'client.sessionRef array of text':
    'invalid [{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'client.sessionRef empty object':
    'invalid [{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'client.sessionRef object with a key':
    'invalid [{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'client.sessionRef 256 characters': 'ok fe5f10657bf3',
  'client.sessionRef 257 characters':
    'invalid [{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'client.sessionRef 255 characters and a surrogate pair':
    'invalid [{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'client.sessionRef text with a C1 control':
    'invalid [{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'client.sessionRef text with a DEL':
    'invalid [{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'client.sessionRef text with a tab':
    'invalid [{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'client.sessionRef text with a carriage return':
    'invalid [{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'client.sessionRef padded text': 'ok 009747fa409b',
  'range scope absent': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'range scope undefined': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'range scope null': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'range scope true': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'range scope 0': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'range scope -1': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'range scope 1.5': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'range scope NaN': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'range scope Infinity': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'range scope 2^53': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'range scope empty string': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'range scope blank string': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'range scope text': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'range scope text with a bell': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'range scope text with a line break': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'range scope empty array': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'range scope array of text': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'range scope empty object': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'range scope object with a key': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'range scope unknown key': 'invalid [{"path":"scope","reason":"unknown field(s) for a range scope: extra"}]',
  'range scope two unknown keys':
    'invalid [{"path":"scope","reason":"unknown field(s) for a range scope: extra, other"}]',
  'range scope wrapped in an array': 'invalid [{"path":"scope","reason":"must be an object with a kind"}]',
  'range scope.kind absent': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'range scope.kind undefined': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'range scope.kind null': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'range scope.kind true': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'range scope.kind 0': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'range scope.kind -1': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'range scope.kind 1.5': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'range scope.kind NaN': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'range scope.kind Infinity': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'range scope.kind 2^53': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'range scope.kind empty string': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'range scope.kind blank string': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'range scope.kind text': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'range scope.kind text with a bell':
    'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'range scope.kind text with a line break':
    'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'range scope.kind empty array': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'range scope.kind array of text': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'range scope.kind empty object': 'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'range scope.kind object with a key':
    'invalid [{"path":"scope.kind","reason":"must be one of \'commit\', \'range\'"}]',
  'range scope.kind commit with range keys':
    'invalid [{"path":"scope","reason":"unknown field(s) for a commit scope: base, head"}]',
  'range scope.base absent':
    'invalid [{"path":"scope.base","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.base undefined':
    'invalid [{"path":"scope.base","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.base null':
    'invalid [{"path":"scope.base","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.base true':
    'invalid [{"path":"scope.base","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.base 0':
    'invalid [{"path":"scope.base","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.base -1':
    'invalid [{"path":"scope.base","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.base 1.5':
    'invalid [{"path":"scope.base","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.base NaN':
    'invalid [{"path":"scope.base","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.base Infinity':
    'invalid [{"path":"scope.base","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.base 2^53':
    'invalid [{"path":"scope.base","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.base empty string':
    'invalid [{"path":"scope.base","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.base blank string':
    'invalid [{"path":"scope.base","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.base text': 'ok ad1f7f3d2b16',
  'range scope.base text with a bell':
    'invalid [{"path":"scope.base","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.base text with a line break':
    'invalid [{"path":"scope.base","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.base empty array':
    'invalid [{"path":"scope.base","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.base array of text':
    'invalid [{"path":"scope.base","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.base empty object':
    'invalid [{"path":"scope.base","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.base object with a key':
    'invalid [{"path":"scope.base","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.base revision with every allowed character': 'ok 433331f436d0',
  'range scope.base revision starting with a dash':
    'invalid [{"path":"scope.base","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.base revision with a space':
    'invalid [{"path":"scope.base","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.base revision with a colon':
    'invalid [{"path":"scope.base","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.base revision of 256 characters': 'ok 85db16d6abc8',
  'range scope.base revision of 257 characters':
    'invalid [{"path":"scope.base","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.base revision HEAD~2': 'ok 23f930de4216',
  'range scope.head absent':
    'invalid [{"path":"scope.head","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.head undefined':
    'invalid [{"path":"scope.head","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.head null':
    'invalid [{"path":"scope.head","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.head true':
    'invalid [{"path":"scope.head","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.head 0':
    'invalid [{"path":"scope.head","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.head -1':
    'invalid [{"path":"scope.head","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.head 1.5':
    'invalid [{"path":"scope.head","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.head NaN':
    'invalid [{"path":"scope.head","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.head Infinity':
    'invalid [{"path":"scope.head","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.head 2^53':
    'invalid [{"path":"scope.head","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.head empty string':
    'invalid [{"path":"scope.head","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.head blank string':
    'invalid [{"path":"scope.head","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.head text': 'ok 28a345b26b71',
  'range scope.head text with a bell':
    'invalid [{"path":"scope.head","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.head text with a line break':
    'invalid [{"path":"scope.head","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.head empty array':
    'invalid [{"path":"scope.head","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.head array of text':
    'invalid [{"path":"scope.head","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.head empty object':
    'invalid [{"path":"scope.head","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.head object with a key':
    'invalid [{"path":"scope.head","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.head revision with every allowed character': 'ok 7a49024e1765',
  'range scope.head revision starting with a dash':
    'invalid [{"path":"scope.head","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.head revision with a space':
    'invalid [{"path":"scope.head","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.head revision with a colon':
    'invalid [{"path":"scope.head","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.head revision of 256 characters': 'ok b3d7304a8f93',
  'range scope.head revision of 257 characters':
    'invalid [{"path":"scope.head","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'range scope.head revision HEAD~2': 'ok e7e56b3df89a',
  'range both revisions invalid':
    'invalid [{"path":"scope.base","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"},{"path":"scope.head","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'empty client': 'ok acae77ead0a1',
  'minimal request': 'ok a6ea27aa01dd',
  'an object with an inherited member': 'ok a82c8219cb6f',
};
const REQUEST_PAIR_OUTCOMES: Readonly<Record<string, string>> = {
  'schemaVersion 2 + action unknown':
    'invalid [{"path":"schemaVersion","reason":"must be 1"},{"path":"action","reason":"must be \'read-only-review\'"}]',
  'schemaVersion 2 + action reserved':
    'unsupported {"kind":"unsupported","message":"Action \'publish\' is not executed by this version; the supported action is \'read-only-review\'.","reason":"action-unsupported"}',
  'schemaVersion 2 + taskCategory absent':
    'invalid [{"path":"schemaVersion","reason":"must be 1"},{"path":"taskCategory","reason":"must be one of \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"}]',
  'schemaVersion 2 + objective blank':
    'invalid [{"path":"schemaVersion","reason":"must be 1"},{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"}]',
  'schemaVersion 2 + checkout relative':
    'invalid [{"path":"schemaVersion","reason":"must be 1"},{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'schemaVersion 2 + checkout extra key':
    'invalid [{"path":"schemaVersion","reason":"must be 1"},{"path":"checkout","reason":"unknown field(s): extra"}]',
  'schemaVersion 2 + scope not an object':
    'invalid [{"path":"schemaVersion","reason":"must be 1"},{"path":"scope","reason":"must be an object with a kind"}]',
  'schemaVersion 2 + scope reserved':
    'unsupported {"kind":"unsupported","message":"Scope \'working-tree\' cannot be frozen for a worker; the supported scopes are \'commit\', \'range\' (committed objects only).","reason":"scope-unsupported"}',
  'schemaVersion 2 + scope commit invalid':
    'invalid [{"path":"schemaVersion","reason":"must be 1"},{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'schemaVersion 2 + criteria over bound':
    'invalid [{"path":"schemaVersion","reason":"must be 1"},{"path":"criteria","reason":"must list at most 12 entries"}]',
  'schemaVersion 2 + constraints entry blank':
    'invalid [{"path":"schemaVersion","reason":"must be 1"},{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'schemaVersion 2 + retryOf upper case':
    'invalid [{"path":"schemaVersion","reason":"must be 1"},{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'schemaVersion 2 + client not an object':
    'invalid [{"path":"schemaVersion","reason":"must be 1"},{"path":"client","reason":"must be an object"}]',
  'schemaVersion 2 + client name too long':
    'invalid [{"path":"schemaVersion","reason":"must be 1"},{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'schemaVersion 2 + client sessionRef blank':
    'invalid [{"path":"schemaVersion","reason":"must be 1"},{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'action unknown + taskCategory absent':
    'invalid [{"path":"action","reason":"must be \'read-only-review\'"},{"path":"taskCategory","reason":"must be one of \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"}]',
  'action unknown + objective blank':
    'invalid [{"path":"action","reason":"must be \'read-only-review\'"},{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"}]',
  'action unknown + checkout relative':
    'invalid [{"path":"action","reason":"must be \'read-only-review\'"},{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'action unknown + checkout extra key':
    'invalid [{"path":"action","reason":"must be \'read-only-review\'"},{"path":"checkout","reason":"unknown field(s): extra"}]',
  'action unknown + scope not an object':
    'invalid [{"path":"action","reason":"must be \'read-only-review\'"},{"path":"scope","reason":"must be an object with a kind"}]',
  'action unknown + scope reserved':
    'unsupported {"kind":"unsupported","message":"Scope \'working-tree\' cannot be frozen for a worker; the supported scopes are \'commit\', \'range\' (committed objects only).","reason":"scope-unsupported"}',
  'action unknown + scope commit invalid':
    'invalid [{"path":"action","reason":"must be \'read-only-review\'"},{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'action unknown + criteria over bound':
    'invalid [{"path":"action","reason":"must be \'read-only-review\'"},{"path":"criteria","reason":"must list at most 12 entries"}]',
  'action unknown + constraints entry blank':
    'invalid [{"path":"action","reason":"must be \'read-only-review\'"},{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'action unknown + retryOf upper case':
    'invalid [{"path":"action","reason":"must be \'read-only-review\'"},{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'action unknown + client not an object':
    'invalid [{"path":"action","reason":"must be \'read-only-review\'"},{"path":"client","reason":"must be an object"}]',
  'action unknown + client name too long':
    'invalid [{"path":"action","reason":"must be \'read-only-review\'"},{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'action unknown + client sessionRef blank':
    'invalid [{"path":"action","reason":"must be \'read-only-review\'"},{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'action reserved + taskCategory absent':
    'unsupported {"kind":"unsupported","message":"Action \'publish\' is not executed by this version; the supported action is \'read-only-review\'.","reason":"action-unsupported"}',
  'action reserved + objective blank':
    'unsupported {"kind":"unsupported","message":"Action \'publish\' is not executed by this version; the supported action is \'read-only-review\'.","reason":"action-unsupported"}',
  'action reserved + checkout relative':
    'unsupported {"kind":"unsupported","message":"Action \'publish\' is not executed by this version; the supported action is \'read-only-review\'.","reason":"action-unsupported"}',
  'action reserved + checkout extra key':
    'unsupported {"kind":"unsupported","message":"Action \'publish\' is not executed by this version; the supported action is \'read-only-review\'.","reason":"action-unsupported"}',
  'action reserved + scope not an object':
    'unsupported {"kind":"unsupported","message":"Action \'publish\' is not executed by this version; the supported action is \'read-only-review\'.","reason":"action-unsupported"}',
  'action reserved + scope reserved':
    'unsupported {"kind":"unsupported","message":"Action \'publish\' is not executed by this version; the supported action is \'read-only-review\'.","reason":"action-unsupported"}',
  'action reserved + scope commit invalid':
    'unsupported {"kind":"unsupported","message":"Action \'publish\' is not executed by this version; the supported action is \'read-only-review\'.","reason":"action-unsupported"}',
  'action reserved + criteria over bound':
    'unsupported {"kind":"unsupported","message":"Action \'publish\' is not executed by this version; the supported action is \'read-only-review\'.","reason":"action-unsupported"}',
  'action reserved + constraints entry blank':
    'unsupported {"kind":"unsupported","message":"Action \'publish\' is not executed by this version; the supported action is \'read-only-review\'.","reason":"action-unsupported"}',
  'action reserved + retryOf upper case':
    'unsupported {"kind":"unsupported","message":"Action \'publish\' is not executed by this version; the supported action is \'read-only-review\'.","reason":"action-unsupported"}',
  'action reserved + client not an object':
    'unsupported {"kind":"unsupported","message":"Action \'publish\' is not executed by this version; the supported action is \'read-only-review\'.","reason":"action-unsupported"}',
  'action reserved + client name too long':
    'unsupported {"kind":"unsupported","message":"Action \'publish\' is not executed by this version; the supported action is \'read-only-review\'.","reason":"action-unsupported"}',
  'action reserved + client sessionRef blank':
    'unsupported {"kind":"unsupported","message":"Action \'publish\' is not executed by this version; the supported action is \'read-only-review\'.","reason":"action-unsupported"}',
  'taskCategory absent + objective blank':
    'invalid [{"path":"taskCategory","reason":"must be one of \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"},{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"}]',
  'taskCategory absent + checkout relative':
    'invalid [{"path":"taskCategory","reason":"must be one of \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"},{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'taskCategory absent + checkout extra key':
    'invalid [{"path":"taskCategory","reason":"must be one of \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"},{"path":"checkout","reason":"unknown field(s): extra"}]',
  'taskCategory absent + scope not an object':
    'invalid [{"path":"taskCategory","reason":"must be one of \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"},{"path":"scope","reason":"must be an object with a kind"}]',
  'taskCategory absent + scope reserved':
    'unsupported {"kind":"unsupported","message":"Scope \'working-tree\' cannot be frozen for a worker; the supported scopes are \'commit\', \'range\' (committed objects only).","reason":"scope-unsupported"}',
  'taskCategory absent + scope commit invalid':
    'invalid [{"path":"taskCategory","reason":"must be one of \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"},{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'taskCategory absent + criteria over bound':
    'invalid [{"path":"taskCategory","reason":"must be one of \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"},{"path":"criteria","reason":"must list at most 12 entries"}]',
  'taskCategory absent + constraints entry blank':
    'invalid [{"path":"taskCategory","reason":"must be one of \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"},{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'taskCategory absent + retryOf upper case':
    'invalid [{"path":"taskCategory","reason":"must be one of \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"},{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'taskCategory absent + client not an object':
    'invalid [{"path":"taskCategory","reason":"must be one of \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"},{"path":"client","reason":"must be an object"}]',
  'taskCategory absent + client name too long':
    'invalid [{"path":"taskCategory","reason":"must be one of \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"},{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'taskCategory absent + client sessionRef blank':
    'invalid [{"path":"taskCategory","reason":"must be one of \'general-review\', \'correctness\', \'security\', \'design\', \'tests\', \'documentation\'"},{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'objective blank + checkout relative':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"},{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"}]',
  'objective blank + checkout extra key':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"},{"path":"checkout","reason":"unknown field(s): extra"}]',
  'objective blank + scope not an object':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"},{"path":"scope","reason":"must be an object with a kind"}]',
  'objective blank + scope reserved':
    'unsupported {"kind":"unsupported","message":"Scope \'working-tree\' cannot be frozen for a worker; the supported scopes are \'commit\', \'range\' (committed objects only).","reason":"scope-unsupported"}',
  'objective blank + scope commit invalid':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"},{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'objective blank + criteria over bound':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"},{"path":"criteria","reason":"must list at most 12 entries"}]',
  'objective blank + constraints entry blank':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"},{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'objective blank + retryOf upper case':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"},{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'objective blank + client not an object':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"},{"path":"client","reason":"must be an object"}]',
  'objective blank + client name too long':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"},{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'objective blank + client sessionRef blank':
    'invalid [{"path":"objective","reason":"must be a non-blank printable string of at most 2000 characters"},{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'checkout relative + scope not an object':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"},{"path":"scope","reason":"must be an object with a kind"}]',
  'checkout relative + scope reserved':
    'unsupported {"kind":"unsupported","message":"Scope \'working-tree\' cannot be frozen for a worker; the supported scopes are \'commit\', \'range\' (committed objects only).","reason":"scope-unsupported"}',
  'checkout relative + scope commit invalid':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"},{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'checkout relative + criteria over bound':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"},{"path":"criteria","reason":"must list at most 12 entries"}]',
  'checkout relative + constraints entry blank':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"},{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'checkout relative + retryOf upper case':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"},{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'checkout relative + client not an object':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"},{"path":"client","reason":"must be an object"}]',
  'checkout relative + client name too long':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"},{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'checkout relative + client sessionRef blank':
    'invalid [{"path":"checkout.path","reason":"must be an absolute path of at most 4096 characters without . or .. segments"},{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'checkout extra key + scope not an object':
    'invalid [{"path":"checkout","reason":"unknown field(s): extra"},{"path":"scope","reason":"must be an object with a kind"}]',
  'checkout extra key + scope reserved':
    'unsupported {"kind":"unsupported","message":"Scope \'working-tree\' cannot be frozen for a worker; the supported scopes are \'commit\', \'range\' (committed objects only).","reason":"scope-unsupported"}',
  'checkout extra key + scope commit invalid':
    'invalid [{"path":"checkout","reason":"unknown field(s): extra"},{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
  'checkout extra key + criteria over bound':
    'invalid [{"path":"checkout","reason":"unknown field(s): extra"},{"path":"criteria","reason":"must list at most 12 entries"}]',
  'checkout extra key + constraints entry blank':
    'invalid [{"path":"checkout","reason":"unknown field(s): extra"},{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'checkout extra key + retryOf upper case':
    'invalid [{"path":"checkout","reason":"unknown field(s): extra"},{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'checkout extra key + client not an object':
    'invalid [{"path":"checkout","reason":"unknown field(s): extra"},{"path":"client","reason":"must be an object"}]',
  'checkout extra key + client name too long':
    'invalid [{"path":"checkout","reason":"unknown field(s): extra"},{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'checkout extra key + client sessionRef blank':
    'invalid [{"path":"checkout","reason":"unknown field(s): extra"},{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'scope not an object + criteria over bound':
    'invalid [{"path":"scope","reason":"must be an object with a kind"},{"path":"criteria","reason":"must list at most 12 entries"}]',
  'scope not an object + constraints entry blank':
    'invalid [{"path":"scope","reason":"must be an object with a kind"},{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'scope not an object + retryOf upper case':
    'invalid [{"path":"scope","reason":"must be an object with a kind"},{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'scope not an object + client not an object':
    'invalid [{"path":"scope","reason":"must be an object with a kind"},{"path":"client","reason":"must be an object"}]',
  'scope not an object + client name too long':
    'invalid [{"path":"scope","reason":"must be an object with a kind"},{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'scope not an object + client sessionRef blank':
    'invalid [{"path":"scope","reason":"must be an object with a kind"},{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'scope reserved + scope commit invalid':
    'unsupported {"kind":"unsupported","message":"Scope \'working-tree\' cannot be frozen for a worker; the supported scopes are \'commit\', \'range\' (committed objects only).","reason":"scope-unsupported"}',
  'scope reserved + criteria over bound':
    'unsupported {"kind":"unsupported","message":"Scope \'working-tree\' cannot be frozen for a worker; the supported scopes are \'commit\', \'range\' (committed objects only).","reason":"scope-unsupported"}',
  'scope reserved + constraints entry blank':
    'unsupported {"kind":"unsupported","message":"Scope \'working-tree\' cannot be frozen for a worker; the supported scopes are \'commit\', \'range\' (committed objects only).","reason":"scope-unsupported"}',
  'scope reserved + retryOf upper case':
    'unsupported {"kind":"unsupported","message":"Scope \'working-tree\' cannot be frozen for a worker; the supported scopes are \'commit\', \'range\' (committed objects only).","reason":"scope-unsupported"}',
  'scope reserved + client not an object':
    'unsupported {"kind":"unsupported","message":"Scope \'working-tree\' cannot be frozen for a worker; the supported scopes are \'commit\', \'range\' (committed objects only).","reason":"scope-unsupported"}',
  'scope reserved + client name too long':
    'unsupported {"kind":"unsupported","message":"Scope \'working-tree\' cannot be frozen for a worker; the supported scopes are \'commit\', \'range\' (committed objects only).","reason":"scope-unsupported"}',
  'scope reserved + client sessionRef blank':
    'unsupported {"kind":"unsupported","message":"Scope \'working-tree\' cannot be frozen for a worker; the supported scopes are \'commit\', \'range\' (committed objects only).","reason":"scope-unsupported"}',
  'scope commit invalid + criteria over bound':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"},{"path":"criteria","reason":"must list at most 12 entries"}]',
  'scope commit invalid + constraints entry blank':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"},{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'scope commit invalid + retryOf upper case':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"},{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'scope commit invalid + client not an object':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"},{"path":"client","reason":"must be an object"}]',
  'scope commit invalid + client name too long':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"},{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'scope commit invalid + client sessionRef blank':
    'invalid [{"path":"scope.commit","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"},{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'criteria over bound + constraints entry blank':
    'invalid [{"path":"criteria","reason":"must list at most 12 entries"},{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'criteria over bound + retryOf upper case':
    'invalid [{"path":"criteria","reason":"must list at most 12 entries"},{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'criteria over bound + client not an object':
    'invalid [{"path":"criteria","reason":"must list at most 12 entries"},{"path":"client","reason":"must be an object"}]',
  'criteria over bound + client name too long':
    'invalid [{"path":"criteria","reason":"must list at most 12 entries"},{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'criteria over bound + client sessionRef blank':
    'invalid [{"path":"criteria","reason":"must list at most 12 entries"},{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'constraints entry blank + retryOf upper case':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"},{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"}]',
  'constraints entry blank + client not an object':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"},{"path":"client","reason":"must be an object"}]',
  'constraints entry blank + client name too long':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"},{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'constraints entry blank + client sessionRef blank':
    'invalid [{"path":"constraints[0]","reason":"must be a non-blank printable string of at most 500 characters"},{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'retryOf upper case + client not an object':
    'invalid [{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"},{"path":"client","reason":"must be an object"}]',
  'retryOf upper case + client name too long':
    'invalid [{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"},{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'retryOf upper case + client sessionRef blank':
    'invalid [{"path":"retryOf","reason":"must be the lowercase UUID of an earlier job"},{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'client name too long + client sessionRef blank':
    'invalid [{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"},{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
};
const REQUEST_ENTRY_PAIR_OUTCOMES: Readonly<Record<string, string>> = {
  'client extra key + client name too long': 'invalid [{"path":"client","reason":"unknown field(s): extra"}]',
  'client extra key + client correlationId blank': 'invalid [{"path":"client","reason":"unknown field(s): extra"}]',
  'client extra key + client sessionRef blank': 'invalid [{"path":"client","reason":"unknown field(s): extra"}]',
  'client name too long + client correlationId blank':
    'invalid [{"path":"client.correlationId","reason":"must be a non-blank printable string of at most 128 characters"},{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"}]',
  'client name too long + client sessionRef blank':
    'invalid [{"path":"client.name","reason":"must be a non-blank printable string of at most 64 characters"},{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'client correlationId blank + client sessionRef blank':
    'invalid [{"path":"client.correlationId","reason":"must be a non-blank printable string of at most 128 characters"},{"path":"client.sessionRef","reason":"must be a non-blank printable string of at most 256 characters"}]',
  'checkout extra key + checkout relative': 'invalid [{"path":"checkout","reason":"unknown field(s): extra"}]',
  'range scope extra key + range scope base invalid':
    'invalid [{"path":"scope","reason":"unknown field(s) for a range scope: extra"}]',
  'range scope extra key + range scope head invalid':
    'invalid [{"path":"scope","reason":"unknown field(s) for a range scope: extra"}]',
  'range scope base invalid + range scope head invalid':
    'invalid [{"path":"scope.base","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"},{"path":"scope.head","reason":"must be a Git revision of at most 256 characters (letters, digits, ._/@{}^~+-) not starting with \'-\'"}]',
};
const SELECTION_OUTCOMES: Readonly<Record<string, string>> = {
  'choice (root) absent': 'invalid [{"path":"","reason":"must be an object"}]',
  'choice (root) undefined': 'invalid [{"path":"","reason":"must be an object"}]',
  'choice (root) null': 'invalid [{"path":"","reason":"must be an object"}]',
  'choice (root) true': 'invalid [{"path":"","reason":"must be an object"}]',
  'choice (root) 0': 'invalid [{"path":"","reason":"must be an object"}]',
  'choice (root) -1': 'invalid [{"path":"","reason":"must be an object"}]',
  'choice (root) 1.5': 'invalid [{"path":"","reason":"must be an object"}]',
  'choice (root) NaN': 'invalid [{"path":"","reason":"must be an object"}]',
  'choice (root) Infinity': 'invalid [{"path":"","reason":"must be an object"}]',
  'choice (root) 2^53': 'invalid [{"path":"","reason":"must be an object"}]',
  'choice (root) empty string': 'invalid [{"path":"","reason":"must be an object"}]',
  'choice (root) blank string': 'invalid [{"path":"","reason":"must be an object"}]',
  'choice (root) text': 'invalid [{"path":"","reason":"must be an object"}]',
  'choice (root) text with a bell': 'invalid [{"path":"","reason":"must be an object"}]',
  'choice (root) text with a line break': 'invalid [{"path":"","reason":"must be an object"}]',
  'choice (root) empty array': 'invalid [{"path":"","reason":"must be an object"}]',
  'choice (root) array of text': 'invalid [{"path":"","reason":"must be an object"}]',
  'choice (root) empty object': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'choice (root) object with a key': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'choice (root) unknown key': 'invalid [{"path":"","reason":"unknown field(s) for a choice: extra"}]',
  'choice (root) two unknown keys': 'invalid [{"path":"","reason":"unknown field(s) for a choice: extra, other"}]',
  'choice (root) wrapped in an array': 'invalid [{"path":"","reason":"must be an object"}]',
  'choice kind absent': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'choice kind undefined': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'choice kind null': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'choice kind true': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'choice kind 0': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'choice kind -1': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'choice kind 1.5': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'choice kind NaN': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'choice kind Infinity': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'choice kind 2^53': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'choice kind empty string': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'choice kind blank string': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'choice kind text': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'choice kind text with a bell': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'choice kind text with a line break': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'choice kind empty array': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'choice kind array of text': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'choice kind empty object': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'choice kind object with a key': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'choice kind choice': 'ok 15792e01647c',
  'choice kind abstain':
    'invalid [{"path":"","reason":"unknown field(s) for an abstention: confidence, rationale, routeId"}]',
  'choice kind unknown kind': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'choice qualificationId absent':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'choice qualificationId undefined':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'choice qualificationId null':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'choice qualificationId true':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'choice qualificationId 0':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'choice qualificationId -1':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'choice qualificationId 1.5':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'choice qualificationId NaN':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'choice qualificationId Infinity':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'choice qualificationId 2^53':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'choice qualificationId empty string':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'choice qualificationId blank string':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'choice qualificationId text':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'choice qualificationId text with a bell':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'choice qualificationId text with a line break':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'choice qualificationId empty array':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'choice qualificationId array of text':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'choice qualificationId empty object':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'choice qualificationId object with a key':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'choice qualificationId upper-case uuid':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'choice qualificationId uuid without dashes':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'choice qualificationId uuid': 'ok 15792e01647c',
  'choice selectorVersion absent':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'choice selectorVersion undefined':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'choice selectorVersion null':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'choice selectorVersion true':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'choice selectorVersion 0':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'choice selectorVersion -1':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'choice selectorVersion 1.5':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'choice selectorVersion NaN':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'choice selectorVersion Infinity':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'choice selectorVersion 2^53':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'choice selectorVersion empty string':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'choice selectorVersion blank string':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'choice selectorVersion text': 'ok 7bbbfea15dd2',
  'choice selectorVersion text with a bell':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'choice selectorVersion text with a line break':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'choice selectorVersion empty array':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'choice selectorVersion array of text':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'choice selectorVersion empty object':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'choice selectorVersion object with a key':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'choice selectorVersion 128 characters': 'ok 4fdb5217d9b1',
  'choice selectorVersion 129 characters':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'choice selectorVersion 127 characters and a surrogate pair':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'choice selectorVersion text with a C1 control':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'choice selectorVersion text with a DEL':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'choice selectorVersion text with a tab':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'choice selectorVersion text with a carriage return':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'choice selectorVersion padded text': 'ok 7960289e61f6',
  'choice routeId absent': 'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice routeId undefined': 'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice routeId null': 'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice routeId true': 'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice routeId 0': 'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice routeId -1': 'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice routeId 1.5': 'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice routeId NaN': 'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice routeId Infinity': 'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice routeId 2^53': 'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice routeId empty string':
    'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice routeId blank string':
    'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice routeId text': 'ok 2f5c8d1cb9c2',
  'choice routeId text with a bell':
    'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice routeId text with a line break':
    'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice routeId empty array':
    'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice routeId array of text':
    'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice routeId empty object':
    'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice routeId object with a key':
    'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice routeId 512 characters': 'ok 579603746a5b',
  'choice routeId 513 characters':
    'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice routeId 511 characters and a surrogate pair':
    'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice routeId text with a C1 control':
    'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice routeId text with a DEL':
    'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice routeId text with a tab':
    'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice routeId text with a carriage return':
    'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice routeId padded text': 'ok 0c2ee5bacab7',
  'choice routeId routing id of 513 characters':
    'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice confidence absent': 'ok e19f634db726',
  'choice confidence undefined': 'ok e19f634db726',
  'choice confidence null': 'invalid [{"path":"confidence","reason":"must be a finite number between 0 and 1"}]',
  'choice confidence true': 'invalid [{"path":"confidence","reason":"must be a finite number between 0 and 1"}]',
  'choice confidence 0': 'ok f5a9c0ce40a7',
  'choice confidence -1': 'invalid [{"path":"confidence","reason":"must be a finite number between 0 and 1"}]',
  'choice confidence 1.5': 'invalid [{"path":"confidence","reason":"must be a finite number between 0 and 1"}]',
  'choice confidence NaN': 'invalid [{"path":"confidence","reason":"must be a finite number between 0 and 1"}]',
  'choice confidence Infinity': 'invalid [{"path":"confidence","reason":"must be a finite number between 0 and 1"}]',
  'choice confidence 2^53': 'invalid [{"path":"confidence","reason":"must be a finite number between 0 and 1"}]',
  'choice confidence empty string':
    'invalid [{"path":"confidence","reason":"must be a finite number between 0 and 1"}]',
  'choice confidence blank string':
    'invalid [{"path":"confidence","reason":"must be a finite number between 0 and 1"}]',
  'choice confidence text': 'invalid [{"path":"confidence","reason":"must be a finite number between 0 and 1"}]',
  'choice confidence text with a bell':
    'invalid [{"path":"confidence","reason":"must be a finite number between 0 and 1"}]',
  'choice confidence text with a line break':
    'invalid [{"path":"confidence","reason":"must be a finite number between 0 and 1"}]',
  'choice confidence empty array': 'invalid [{"path":"confidence","reason":"must be a finite number between 0 and 1"}]',
  'choice confidence array of text':
    'invalid [{"path":"confidence","reason":"must be a finite number between 0 and 1"}]',
  'choice confidence empty object':
    'invalid [{"path":"confidence","reason":"must be a finite number between 0 and 1"}]',
  'choice confidence object with a key':
    'invalid [{"path":"confidence","reason":"must be a finite number between 0 and 1"}]',
  'choice confidence 1': 'ok 7086c628c7df',
  'choice confidence 1.0001': 'invalid [{"path":"confidence","reason":"must be a finite number between 0 and 1"}]',
  'choice confidence -0': 'ok 2efd3882baf1',
  'choice confidence 0.5': 'ok 656f068bface',
  'choice rationale absent': 'ok 47baa8006368',
  'choice rationale undefined': 'ok 47baa8006368',
  'choice rationale null': 'invalid [{"path":"rationale","reason":"must be an array of strings"}]',
  'choice rationale true': 'invalid [{"path":"rationale","reason":"must be an array of strings"}]',
  'choice rationale 0': 'invalid [{"path":"rationale","reason":"must be an array of strings"}]',
  'choice rationale -1': 'invalid [{"path":"rationale","reason":"must be an array of strings"}]',
  'choice rationale 1.5': 'invalid [{"path":"rationale","reason":"must be an array of strings"}]',
  'choice rationale NaN': 'invalid [{"path":"rationale","reason":"must be an array of strings"}]',
  'choice rationale Infinity': 'invalid [{"path":"rationale","reason":"must be an array of strings"}]',
  'choice rationale 2^53': 'invalid [{"path":"rationale","reason":"must be an array of strings"}]',
  'choice rationale empty string': 'invalid [{"path":"rationale","reason":"must be an array of strings"}]',
  'choice rationale blank string': 'invalid [{"path":"rationale","reason":"must be an array of strings"}]',
  'choice rationale text': 'invalid [{"path":"rationale","reason":"must be an array of strings"}]',
  'choice rationale text with a bell': 'invalid [{"path":"rationale","reason":"must be an array of strings"}]',
  'choice rationale text with a line break': 'invalid [{"path":"rationale","reason":"must be an array of strings"}]',
  'choice rationale empty array': 'ok 9cc89e3deda3',
  'choice rationale array of text': 'ok 9b54489f23d7',
  'choice rationale empty object': 'invalid [{"path":"rationale","reason":"must be an array of strings"}]',
  'choice rationale object with a key': 'invalid [{"path":"rationale","reason":"must be an array of strings"}]',
  'choice rationale 4 entries': 'ok 3cbb3d50cac8',
  'choice rationale 5 entries': 'invalid [{"path":"rationale","reason":"must list at most 4 entries"}]',
  'choice rationale hole first':
    'invalid [{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice rationale undefined entry':
    'invalid [{"path":"rationale[1]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice rationale first entry twice': 'ok 4e4ebd8bd4c7',
  'choice rationale.0 absent':
    'invalid [{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice rationale.0 undefined':
    'invalid [{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice rationale.0 null':
    'invalid [{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice rationale.0 true':
    'invalid [{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice rationale.0 0':
    'invalid [{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice rationale.0 -1':
    'invalid [{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice rationale.0 1.5':
    'invalid [{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice rationale.0 NaN':
    'invalid [{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice rationale.0 Infinity':
    'invalid [{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice rationale.0 2^53':
    'invalid [{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice rationale.0 empty string':
    'invalid [{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice rationale.0 blank string':
    'invalid [{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice rationale.0 text': 'ok 9b54489f23d7',
  'choice rationale.0 text with a bell':
    'invalid [{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice rationale.0 text with a line break':
    'invalid [{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice rationale.0 empty array':
    'invalid [{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice rationale.0 array of text':
    'invalid [{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice rationale.0 empty object':
    'invalid [{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice rationale.0 object with a key':
    'invalid [{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice rationale.0 300 characters': 'ok 6ae26604ccda',
  'choice rationale.0 301 characters':
    'invalid [{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice rationale.0 299 characters and a surrogate pair':
    'invalid [{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice rationale.0 text with a C1 control':
    'invalid [{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice rationale.0 text with a DEL':
    'invalid [{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice rationale.0 text with a tab':
    'invalid [{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice rationale.0 text with a carriage return':
    'invalid [{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice rationale.0 padded text': 'ok 0aba9a88fcc5',
  'abstain (root) absent': 'invalid [{"path":"","reason":"must be an object"}]',
  'abstain (root) undefined': 'invalid [{"path":"","reason":"must be an object"}]',
  'abstain (root) null': 'invalid [{"path":"","reason":"must be an object"}]',
  'abstain (root) true': 'invalid [{"path":"","reason":"must be an object"}]',
  'abstain (root) 0': 'invalid [{"path":"","reason":"must be an object"}]',
  'abstain (root) -1': 'invalid [{"path":"","reason":"must be an object"}]',
  'abstain (root) 1.5': 'invalid [{"path":"","reason":"must be an object"}]',
  'abstain (root) NaN': 'invalid [{"path":"","reason":"must be an object"}]',
  'abstain (root) Infinity': 'invalid [{"path":"","reason":"must be an object"}]',
  'abstain (root) 2^53': 'invalid [{"path":"","reason":"must be an object"}]',
  'abstain (root) empty string': 'invalid [{"path":"","reason":"must be an object"}]',
  'abstain (root) blank string': 'invalid [{"path":"","reason":"must be an object"}]',
  'abstain (root) text': 'invalid [{"path":"","reason":"must be an object"}]',
  'abstain (root) text with a bell': 'invalid [{"path":"","reason":"must be an object"}]',
  'abstain (root) text with a line break': 'invalid [{"path":"","reason":"must be an object"}]',
  'abstain (root) empty array': 'invalid [{"path":"","reason":"must be an object"}]',
  'abstain (root) array of text': 'invalid [{"path":"","reason":"must be an object"}]',
  'abstain (root) empty object': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'abstain (root) object with a key': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'abstain (root) unknown key': 'invalid [{"path":"","reason":"unknown field(s) for an abstention: extra"}]',
  'abstain (root) two unknown keys':
    'invalid [{"path":"","reason":"unknown field(s) for an abstention: extra, other"}]',
  'abstain (root) wrapped in an array': 'invalid [{"path":"","reason":"must be an object"}]',
  'abstain kind absent': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'abstain kind undefined': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'abstain kind null': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'abstain kind true': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'abstain kind 0': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'abstain kind -1': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'abstain kind 1.5': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'abstain kind NaN': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'abstain kind Infinity': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'abstain kind 2^53': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'abstain kind empty string': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'abstain kind blank string': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'abstain kind text': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'abstain kind text with a bell': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'abstain kind text with a line break': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'abstain kind empty array': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'abstain kind array of text': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'abstain kind empty object': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'abstain kind object with a key': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'abstain kind choice': 'invalid [{"path":"","reason":"unknown field(s) for a choice: note, reason"}]',
  'abstain kind abstain': 'ok 6fabce95e919',
  'abstain kind unknown kind': 'invalid [{"path":"kind","reason":"must be \'choice\' or \'abstain\'"}]',
  'abstain qualificationId absent':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'abstain qualificationId undefined':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'abstain qualificationId null':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'abstain qualificationId true':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'abstain qualificationId 0':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'abstain qualificationId -1':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'abstain qualificationId 1.5':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'abstain qualificationId NaN':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'abstain qualificationId Infinity':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'abstain qualificationId 2^53':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'abstain qualificationId empty string':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'abstain qualificationId blank string':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'abstain qualificationId text':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'abstain qualificationId text with a bell':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'abstain qualificationId text with a line break':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'abstain qualificationId empty array':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'abstain qualificationId array of text':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'abstain qualificationId empty object':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'abstain qualificationId object with a key':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'abstain qualificationId upper-case uuid':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'abstain qualificationId uuid without dashes':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"}]',
  'abstain qualificationId uuid': 'ok 6fabce95e919',
  'abstain selectorVersion absent':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'abstain selectorVersion undefined':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'abstain selectorVersion null':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'abstain selectorVersion true':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'abstain selectorVersion 0':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'abstain selectorVersion -1':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'abstain selectorVersion 1.5':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'abstain selectorVersion NaN':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'abstain selectorVersion Infinity':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'abstain selectorVersion 2^53':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'abstain selectorVersion empty string':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'abstain selectorVersion blank string':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'abstain selectorVersion text': 'ok b27a4cc2869f',
  'abstain selectorVersion text with a bell':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'abstain selectorVersion text with a line break':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'abstain selectorVersion empty array':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'abstain selectorVersion array of text':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'abstain selectorVersion empty object':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'abstain selectorVersion object with a key':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'abstain selectorVersion 128 characters': 'ok 486075221a76',
  'abstain selectorVersion 129 characters':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'abstain selectorVersion 127 characters and a surrogate pair':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'abstain selectorVersion text with a C1 control':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'abstain selectorVersion text with a DEL':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'abstain selectorVersion text with a tab':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'abstain selectorVersion text with a carriage return':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'abstain selectorVersion padded text': 'ok a913570a266a',
  'abstain reason absent':
    'invalid [{"path":"reason","reason":"must be one of \'keep-with-caller\', \'no-suitable-route\', \'insufficient-confidence\', \'task-unsuitable\'"}]',
  'abstain reason undefined':
    'invalid [{"path":"reason","reason":"must be one of \'keep-with-caller\', \'no-suitable-route\', \'insufficient-confidence\', \'task-unsuitable\'"}]',
  'abstain reason null':
    'invalid [{"path":"reason","reason":"must be one of \'keep-with-caller\', \'no-suitable-route\', \'insufficient-confidence\', \'task-unsuitable\'"}]',
  'abstain reason true':
    'invalid [{"path":"reason","reason":"must be one of \'keep-with-caller\', \'no-suitable-route\', \'insufficient-confidence\', \'task-unsuitable\'"}]',
  'abstain reason 0':
    'invalid [{"path":"reason","reason":"must be one of \'keep-with-caller\', \'no-suitable-route\', \'insufficient-confidence\', \'task-unsuitable\'"}]',
  'abstain reason -1':
    'invalid [{"path":"reason","reason":"must be one of \'keep-with-caller\', \'no-suitable-route\', \'insufficient-confidence\', \'task-unsuitable\'"}]',
  'abstain reason 1.5':
    'invalid [{"path":"reason","reason":"must be one of \'keep-with-caller\', \'no-suitable-route\', \'insufficient-confidence\', \'task-unsuitable\'"}]',
  'abstain reason NaN':
    'invalid [{"path":"reason","reason":"must be one of \'keep-with-caller\', \'no-suitable-route\', \'insufficient-confidence\', \'task-unsuitable\'"}]',
  'abstain reason Infinity':
    'invalid [{"path":"reason","reason":"must be one of \'keep-with-caller\', \'no-suitable-route\', \'insufficient-confidence\', \'task-unsuitable\'"}]',
  'abstain reason 2^53':
    'invalid [{"path":"reason","reason":"must be one of \'keep-with-caller\', \'no-suitable-route\', \'insufficient-confidence\', \'task-unsuitable\'"}]',
  'abstain reason empty string':
    'invalid [{"path":"reason","reason":"must be one of \'keep-with-caller\', \'no-suitable-route\', \'insufficient-confidence\', \'task-unsuitable\'"}]',
  'abstain reason blank string':
    'invalid [{"path":"reason","reason":"must be one of \'keep-with-caller\', \'no-suitable-route\', \'insufficient-confidence\', \'task-unsuitable\'"}]',
  'abstain reason text':
    'invalid [{"path":"reason","reason":"must be one of \'keep-with-caller\', \'no-suitable-route\', \'insufficient-confidence\', \'task-unsuitable\'"}]',
  'abstain reason text with a bell':
    'invalid [{"path":"reason","reason":"must be one of \'keep-with-caller\', \'no-suitable-route\', \'insufficient-confidence\', \'task-unsuitable\'"}]',
  'abstain reason text with a line break':
    'invalid [{"path":"reason","reason":"must be one of \'keep-with-caller\', \'no-suitable-route\', \'insufficient-confidence\', \'task-unsuitable\'"}]',
  'abstain reason empty array':
    'invalid [{"path":"reason","reason":"must be one of \'keep-with-caller\', \'no-suitable-route\', \'insufficient-confidence\', \'task-unsuitable\'"}]',
  'abstain reason array of text':
    'invalid [{"path":"reason","reason":"must be one of \'keep-with-caller\', \'no-suitable-route\', \'insufficient-confidence\', \'task-unsuitable\'"}]',
  'abstain reason empty object':
    'invalid [{"path":"reason","reason":"must be one of \'keep-with-caller\', \'no-suitable-route\', \'insufficient-confidence\', \'task-unsuitable\'"}]',
  'abstain reason object with a key':
    'invalid [{"path":"reason","reason":"must be one of \'keep-with-caller\', \'no-suitable-route\', \'insufficient-confidence\', \'task-unsuitable\'"}]',
  'abstain reason no-suitable-route': 'ok 1a81730972ac',
  'abstain reason insufficient-confidence': 'ok 333773fc1024',
  'abstain reason task-unsuitable': 'ok df4a3d5e3fbc',
  'abstain reason unknown reason':
    'invalid [{"path":"reason","reason":"must be one of \'keep-with-caller\', \'no-suitable-route\', \'insufficient-confidence\', \'task-unsuitable\'"}]',
  'abstain note absent': 'ok b41c9176b12b',
  'abstain note undefined': 'ok b41c9176b12b',
  'abstain note null':
    'invalid [{"path":"note","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'abstain note true':
    'invalid [{"path":"note","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'abstain note 0':
    'invalid [{"path":"note","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'abstain note -1':
    'invalid [{"path":"note","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'abstain note 1.5':
    'invalid [{"path":"note","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'abstain note NaN':
    'invalid [{"path":"note","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'abstain note Infinity':
    'invalid [{"path":"note","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'abstain note 2^53':
    'invalid [{"path":"note","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'abstain note empty string':
    'invalid [{"path":"note","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'abstain note blank string':
    'invalid [{"path":"note","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'abstain note text': 'ok e4872d79f886',
  'abstain note text with a bell':
    'invalid [{"path":"note","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'abstain note text with a line break':
    'invalid [{"path":"note","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'abstain note empty array':
    'invalid [{"path":"note","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'abstain note array of text':
    'invalid [{"path":"note","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'abstain note empty object':
    'invalid [{"path":"note","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'abstain note object with a key':
    'invalid [{"path":"note","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'abstain note 500 characters': 'ok 39ec99415f01',
  'abstain note 501 characters':
    'invalid [{"path":"note","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'abstain note 499 characters and a surrogate pair':
    'invalid [{"path":"note","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'abstain note text with a C1 control':
    'invalid [{"path":"note","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'abstain note text with a DEL':
    'invalid [{"path":"note","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'abstain note text with a tab':
    'invalid [{"path":"note","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'abstain note text with a carriage return':
    'invalid [{"path":"note","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'abstain note padded text': 'ok 01dcb8dbf876',
  'minimal choice': 'ok 864187516ac8',
  'minimal abstention': 'ok ecc26f1d2e4d',
  'an abstention with choice keys': 'invalid [{"path":"","reason":"unknown field(s) for an abstention: routeId"}]',
  'a choice with abstention keys': 'invalid [{"path":"","reason":"unknown field(s) for a choice: reason"}]',
};
const SELECTION_PAIR_OUTCOMES: Readonly<Record<string, string>> = {
  'choice qualificationId upper case + selectorVersion blank':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"},{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'choice qualificationId upper case + routeId blank':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"},{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice qualificationId upper case + routeId with a bell':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"},{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice qualificationId upper case + confidence 2':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"},{"path":"confidence","reason":"must be a finite number between 0 and 1"}]',
  'choice qualificationId upper case + rationale not a list':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"},{"path":"rationale","reason":"must be an array of strings"}]',
  'choice qualificationId upper case + rationale entry blank':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"},{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice selectorVersion blank + routeId blank':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"},{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice selectorVersion blank + routeId with a bell':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"},{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
  'choice selectorVersion blank + confidence 2':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"},{"path":"confidence","reason":"must be a finite number between 0 and 1"}]',
  'choice selectorVersion blank + rationale not a list':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"},{"path":"rationale","reason":"must be an array of strings"}]',
  'choice selectorVersion blank + rationale entry blank':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"},{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice routeId blank + confidence 2':
    'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"},{"path":"confidence","reason":"must be a finite number between 0 and 1"}]',
  'choice routeId blank + rationale not a list':
    'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"},{"path":"rationale","reason":"must be an array of strings"}]',
  'choice routeId blank + rationale entry blank':
    'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"},{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice routeId with a bell + confidence 2':
    'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"},{"path":"confidence","reason":"must be a finite number between 0 and 1"}]',
  'choice routeId with a bell + rationale not a list':
    'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"},{"path":"rationale","reason":"must be an array of strings"}]',
  'choice routeId with a bell + rationale entry blank':
    'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"},{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'choice confidence 2 + rationale not a list':
    'invalid [{"path":"confidence","reason":"must be a finite number between 0 and 1"},{"path":"rationale","reason":"must be an array of strings"}]',
  'choice confidence 2 + rationale entry blank':
    'invalid [{"path":"confidence","reason":"must be a finite number between 0 and 1"},{"path":"rationale[0]","reason":"must be a non-blank printable string of at most 300 characters"}]',
  'abstain qualificationId absent + selectorVersion too long':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"},{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"}]',
  'abstain qualificationId absent + reason unknown':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"},{"path":"reason","reason":"must be one of \'keep-with-caller\', \'no-suitable-route\', \'insufficient-confidence\', \'task-unsuitable\'"}]',
  'abstain qualificationId absent + note blank':
    'invalid [{"path":"qualificationId","reason":"must be the lowercase UUID of a qualification"},{"path":"note","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'abstain selectorVersion too long + reason unknown':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"},{"path":"reason","reason":"must be one of \'keep-with-caller\', \'no-suitable-route\', \'insufficient-confidence\', \'task-unsuitable\'"}]',
  'abstain selectorVersion too long + note blank':
    'invalid [{"path":"selectorVersion","reason":"must be a non-blank printable string of at most 128 characters"},{"path":"note","reason":"must be a non-blank printable string of at most 500 characters"}]',
  'abstain reason unknown + note blank':
    'invalid [{"path":"reason","reason":"must be one of \'keep-with-caller\', \'no-suitable-route\', \'insufficient-confidence\', \'task-unsuitable\'"},{"path":"note","reason":"must be a non-blank printable string of at most 500 characters"}]',
};
const STORED_SELECTION_OUTCOMES: Readonly<Record<string, string>> = {
  'a stored choice': 'ok 15792e01647c',
  'a stored abstention': 'ok 6fabce95e919',
  'a stored minimal choice': 'ok 864187516ac8',
  'a stored choice with a key a later version dropped':
    'invalid [{"path":"","reason":"unknown field(s) for a choice: weight"}]',
  'a stored choice with a route id past today’s bound':
    'invalid [{"path":"routeId","reason":"must be a route id offered by the qualification"}]',
};

describe('delegation request and selection parsers (characterization recorded on the hand parsers)', () => {
  test('every request case keeps its recorded outcome', () => {
    expect(outcomeDifferences(recordOutcomes(requestCases, requestOutcome), REQUEST_OUTCOMES)).toEqual([]);
  });

  test('every pair of request faults keeps its recorded issue list and order', () => {
    expect(
      outcomeDifferences(recordOutcomes(faultPairCases(REQUEST, requestFaults), requestOutcome), REQUEST_PAIR_OUTCOMES),
    ).toEqual([]);
  });

  test('every pair of faults inside one nested object keeps its recorded issue list and order', () => {
    const actual = recordOutcomes(requestEntryPairCases, requestOutcome);
    expect(outcomeDifferences(actual, REQUEST_ENTRY_PAIR_OUTCOMES)).toEqual([]);
  });

  test('every selection case keeps its recorded outcome', () => {
    expect(outcomeDifferences(recordOutcomes(selectionCases, selectionOutcome), SELECTION_OUTCOMES)).toEqual([]);
  });

  test('every pair of selection faults keeps its recorded issue list and order', () => {
    const pairs = [
      ...faultPairCases(CHOICE, choiceFaults).map(([name, input]) => [`choice ${name}`, input] as const),
      ...faultPairCases(ABSTENTION, abstentionFaults).map(([name, input]) => [`abstain ${name}`, input] as const),
    ];
    expect(outcomeDifferences(recordOutcomes(pairs, selectionOutcome), SELECTION_PAIR_OUTCOMES)).toEqual([]);
  });

  test('every stored selection shape reads back with its recorded outcome', () => {
    const stored = [
      ['a stored choice', CHOICE],
      ['a stored abstention', ABSTENTION],
      ['a stored minimal choice', { kind: 'choice', qualificationId: UUID, routeId: 'route-a', selectorVersion: 'v' }],
      ['a stored choice with a key a later version dropped', { ...CHOICE, weight: 1 }],
      ['a stored choice with a route id past today’s bound', { ...CHOICE, routeId: 'r'.repeat(513) }],
    ] as const;
    expect(outcomeDifferences(recordOutcomes(stored, storedSelectionOutcome), STORED_SELECTION_OUTCOMES)).toEqual([]);
  });
});
