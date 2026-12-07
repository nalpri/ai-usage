import { describe, expect, test } from 'bun:test';
import {
  parseSkillConfigInput,
  parseSkillMutationInput,
  parseSkillTargetDirectoryInput,
  parseSkillToggleInput,
} from './config';
import { parseSkillName, parseTargetId } from './shared';
import { parseSkillMarkdownWriteInput } from './skill-markdown-io';

/**
 * The acceptance of the skills input parsers, recorded on the hand parsers before their conversion
 * to Effect Schema (plan 148, packet C6). Every row must keep its outcome: the same output for an
 * accepted input, the same plain `Error` and message for a refused one. Unknown keys are dropped,
 * never refused.
 */

type Outcome = { readonly accepted: unknown } | { readonly refused: string };

const outcomeOf = (parse: (input: unknown) => unknown, input: unknown): Outcome => {
  try {
    return { accepted: parse(input) };
  } catch (error) {
    if (!(error instanceof Error) || error.constructor !== Error) {
      throw new Error('a skills input parser threw something other than a plain Error');
    }
    return { refused: error.message };
  }
};

type Row = readonly [name: string, input: unknown, expected: Outcome];

const accepts = (output: unknown): Outcome => ({ accepted: output });
const refuses = (message: string): Outcome => ({ refused: message });

const target = { enabled: true, kind: 'native', path: '/skills/target', scope: 'system' } as const;
const connector = { consumesTargets: ['standard-agents'], enabled: true } as const;
const threshold = { high: 2000, warn: 1000 } as const;
const thresholds = { referenceFile: threshold, skillMd: threshold, totalSkill: threshold } as const;
// In the order the hand parser wrote the fields, which the serialized output comparison pins.
const fullConfig = {
  sourceRepoPath: '/repo/skills',
  projectsRootPath: '/work',
  projectPaths: ['/work/app'],
  targets: { 'standard-agents': target },
  connectors: { 'example-connector': connector },
  tokenThresholds: thresholds,
  ignoredTargetFindings: ['finding-one'],
} as const;

class ConfigFields {
  readonly sourceRepoPath = '/repo';
}

const notAnObject: readonly [string, unknown][] = [
  ['null', null],
  ['an array', []],
  ['a string', 'x'],
  ['a number', 1],
  ['undefined', undefined],
];

const badIds: readonly string[] = ['Bad', '-target', 'a_b', 'a--b', 'a-', '1a', ''];

const configRows: readonly Row[] = [
  ['empty config', {}, accepts({})],
  ['full config', fullConfig, accepts(fullConfig)],
  ['unknown top-level key is dropped', { extra: 1, sourceRepoPath: '/repo' }, accepts({ sourceRepoPath: '/repo' })],
  [
    'unknown key in targets.<id> is dropped',
    { targets: { 'standard-agents': { ...target, extra: 'x' } } },
    accepts({ targets: { 'standard-agents': target } }),
  ],
  [
    'unknown key in connectors.<id> is dropped',
    { connectors: { 'example-connector': { ...connector, extra: 'x' } } },
    accepts({ connectors: { 'example-connector': connector } }),
  ],
  [
    'unknown key in tokenThresholds is dropped',
    { tokenThresholds: { ...thresholds, extra: threshold } },
    accepts({ tokenThresholds: thresholds }),
  ],
  [
    'unknown key in every tokenThresholds entry is dropped',
    {
      tokenThresholds: {
        referenceFile: { ...threshold, extra: 1 },
        skillMd: { ...threshold, extra: 1 },
        totalSkill: { ...threshold, extra: 1 },
      },
    },
    accepts({ tokenThresholds: thresholds }),
  ],
  [
    'present undefined optionals are absent from the output',
    {
      connectors: undefined,
      ignoredTargetFindings: undefined,
      projectPaths: undefined,
      projectsRootPath: undefined,
      sourceRepoPath: undefined,
      targets: undefined,
      tokenThresholds: undefined,
    },
    accepts({}),
  ],
  ['empty targets and connectors are kept', { connectors: {}, targets: {} }, accepts({ targets: {}, connectors: {} })],
  ['empty projectPaths is kept', { projectPaths: [] }, accepts({ projectPaths: [] })],
  [
    'ignoredTargetFindings may hold empty strings',
    { ignoredTargetFindings: ['', ' '] },
    accepts({ ignoredTargetFindings: ['', ' '] }),
  ],
  [
    'consumesTargets may be empty',
    { connectors: { c: { consumesTargets: [], enabled: false } } },
    accepts({ connectors: { c: { consumesTargets: [], enabled: false } } }),
  ],
  [
    'strings are kept untrimmed',
    { projectPaths: [' /a '], sourceRepoPath: ' /repo ', targets: { t: { ...target, path: ' /p ' } } },
    accepts({ sourceRepoPath: ' /repo ', projectPaths: [' /a '], targets: { t: { ...target, path: ' /p ' } } }),
  ],
  [
    'every target kind and scope',
    {
      targets: {
        a: { ...target, kind: 'standard-interop' },
        b: { ...target, kind: 'native', scope: 'project' },
        c: { ...target, kind: 'custom' },
      },
    },
    accepts({
      targets: {
        a: { ...target, kind: 'standard-interop' },
        b: { ...target, kind: 'native', scope: 'project' },
        c: { ...target, kind: 'custom' },
      },
    }),
  ],
  [
    'fractional thresholds and warn above high',
    { tokenThresholds: { ...thresholds, skillMd: { high: 0.5, warn: 3 } } },
    accepts({ tokenThresholds: { ...thresholds, skillMd: { high: 0.5, warn: 3 } } }),
  ],
  ...notAnObject.map(([label, input]): Row => [`root ${label}`, input, refuses('skills config must be an object')]),
  ...(['sourceRepoPath', 'projectsRootPath'] as const).flatMap((field): Row[] =>
    (
      [
        ['empty', ''],
        ['whitespace-only', '  '],
        ['a number', 1],
        ['null', null],
        ['an array', ['x']],
      ] as const
    ).map(
      ([label, value]): Row => [
        `${field} ${label}`,
        { [field]: value },
        refuses(`${field} must be a non-empty string`),
      ],
    ),
  ),
  ['projectPaths a string', { projectPaths: '/a' }, refuses('projectPaths must be an array of strings')],
  ['projectPaths null', { projectPaths: null }, refuses('projectPaths must be an array of strings')],
  ['projectPaths an object', { projectPaths: {} }, refuses('projectPaths must be an array of strings')],
  ['projectPaths with a number', { projectPaths: ['/a', 1] }, refuses('projectPaths must be an array of strings')],
  [
    'projectPaths with an empty entry',
    { projectPaths: [''] },
    refuses('projectPaths must contain only non-empty strings'),
  ],
  [
    'projectPaths with a whitespace entry',
    { projectPaths: ['/a', '  '] },
    refuses('projectPaths must contain only non-empty strings'),
  ],
  ...(['targets', 'connectors', 'tokenThresholds'] as const).flatMap((field): Row[] =>
    notAnObject
      .filter(([label]) => label !== 'undefined')
      .map(([label, value]): Row => [`${field} ${label}`, { [field]: value }, refuses(`${field} must be an object`)]),
  ),
  ...badIds.map(
    (id): Row => [
      `target id ${JSON.stringify(id)}`,
      { targets: { [id]: target } },
      refuses('target id must be lowercase kebab-case'),
    ],
  ),
  ...notAnObject
    .filter(([label]) => label !== 'undefined')
    .map(
      ([label, value]): Row => [
        `target value ${label}`,
        { targets: { t: value } },
        refuses('targets.t must be an object'),
      ],
    ),
  ['target value undefined', { targets: { t: undefined } }, refuses('targets.t must be an object')],
  ...(
    [
      ['kind', 'must be a supported target kind', [undefined, 'other', 1, null, '']],
      ['scope', 'must be a supported target scope', [undefined, 'global', 1, null, '']],
      ['enabled', 'must be a boolean', [undefined, 'true', 1, null]],
      ['path', 'must be a non-empty string', [undefined, '', '  ', 1, null]],
    ] as const
  ).flatMap(([field, message, values]): Row[] => [
    [
      `target ${field} missing`,
      { targets: { t: Object.fromEntries(Object.entries(target).filter(([key]) => key !== field)) } },
      refuses(`targets.t.${field} ${message}`),
    ],
    ...values.map(
      (value): Row => [
        `target ${field} ${JSON.stringify(value) ?? 'undefined'}`,
        { targets: { t: { ...target, [field]: value } } },
        refuses(`targets.t.${field} ${message}`),
      ],
    ),
  ]),
  ...badIds.map(
    (id): Row => [
      `connector id ${JSON.stringify(id)}`,
      { connectors: { [id]: connector } },
      refuses('target id must be lowercase kebab-case'),
    ],
  ),
  ...notAnObject.map(
    ([label, value]): Row => [
      `connector value ${label}`,
      { connectors: { c: value } },
      refuses('connectors.c must be an object'),
    ],
  ),
  ...[undefined, 'standard-agents', null, {}, ['ok', 1]].map(
    (value): Row => [
      `connector consumesTargets ${JSON.stringify(value) ?? 'undefined'}`,
      { connectors: { c: { ...connector, consumesTargets: value } } },
      refuses('connectors.c.consumesTargets must be an array of strings'),
    ],
  ),
  [
    'connector consumesTargets missing',
    { connectors: { c: { enabled: true } } },
    refuses('connectors.c.consumesTargets must be an array of strings'),
  ],
  ...badIds.map(
    (id): Row => [
      `consumesTargets entry ${JSON.stringify(id)}`,
      { connectors: { c: { ...connector, consumesTargets: ['ok', id] } } },
      refuses('target id must be lowercase kebab-case'),
    ],
  ),
  [
    'connector enabled missing',
    { connectors: { c: { consumesTargets: [] } } },
    refuses('connectors.c.enabled must be a boolean'),
  ],
  [
    'connector enabled a string',
    { connectors: { c: { ...connector, enabled: 'yes' } } },
    refuses('connectors.c.enabled must be a boolean'),
  ],
  ...(['referenceFile', 'skillMd', 'totalSkill'] as const).flatMap((entry): Row[] => [
    [
      `tokenThresholds.${entry} missing`,
      { tokenThresholds: { ...thresholds, [entry]: undefined } },
      refuses(`tokenThresholds.${entry} must be an object`),
    ],
    [
      `tokenThresholds.${entry} an array`,
      { tokenThresholds: { ...thresholds, [entry]: [] } },
      refuses(`tokenThresholds.${entry} must be an object`),
    ],
    ...(['high', 'warn'] as const).flatMap((bound): Row[] =>
      [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -1, '10', null, undefined].map(
        (value): Row => [
          `tokenThresholds.${entry}.${bound} ${String(value)}`,
          { tokenThresholds: { ...thresholds, [entry]: { ...threshold, [bound]: value } } },
          refuses(`tokenThresholds.${entry}.${bound} must be a positive number`),
        ],
      ),
    ),
  ]),
  ['tokenThresholds empty', { tokenThresholds: {} }, refuses('tokenThresholds.referenceFile must be an object')],
  ...['finding', null, {}, ['ok', 2]].map(
    (value): Row => [
      `ignoredTargetFindings ${JSON.stringify(value)}`,
      { ignoredTargetFindings: value },
      refuses('ignoredTargetFindings must be an array of strings'),
    ],
  ),
  // Two faults at once: the first field in this order wins.
  [
    'sourceRepoPath before projectsRootPath',
    { projectsRootPath: '', sourceRepoPath: '' },
    refuses('sourceRepoPath must be a non-empty string'),
  ],
  [
    'projectsRootPath before projectPaths',
    { projectPaths: 1, projectsRootPath: '' },
    refuses('projectsRootPath must be a non-empty string'),
  ],
  ['projectPaths before targets', { projectPaths: 1, targets: 1 }, refuses('projectPaths must be an array of strings')],
  ['targets before connectors', { connectors: 1, targets: 1 }, refuses('targets must be an object')],
  ['connectors before tokenThresholds', { connectors: 1, tokenThresholds: 1 }, refuses('connectors must be an object')],
  [
    'tokenThresholds before ignoredTargetFindings',
    { ignoredTargetFindings: 1, tokenThresholds: 1 },
    refuses('tokenThresholds must be an object'),
  ],
  [
    'every field wrong, in reverse key order',
    {
      ignoredTargetFindings: 1,
      tokenThresholds: 1,
      connectors: 1,
      targets: 1,
      projectPaths: 1,
      projectsRootPath: 1,
      sourceRepoPath: 1,
    },
    refuses('sourceRepoPath must be a non-empty string'),
  ],
  [
    'two bad targets: the first key wins',
    { targets: { b: { ...target, kind: 'x' }, a: { ...target, scope: 'x' } } },
    refuses('targets.b.kind must be a supported target kind'),
  ],
  [
    'a bad target value before a bad target id',
    { targets: { good: { ...target, path: '' }, Bad: target } },
    refuses('targets.good.path must be a non-empty string'),
  ],
  [
    'a bad target id before its bad value',
    { targets: { Bad: null } },
    refuses('target id must be lowercase kebab-case'),
  ],
  [
    'a bad target id before a later bad target value',
    { targets: { Bad: target, good: { ...target, path: '' } } },
    refuses('target id must be lowercase kebab-case'),
  ],
  [
    'target kind before scope and enabled',
    { targets: { t: { enabled: 'x', kind: 'x', path: '', scope: 'x' } } },
    refuses('targets.t.kind must be a supported target kind'),
  ],
  [
    'target scope before enabled',
    { targets: { t: { ...target, enabled: 'x', path: '', scope: 'x' } } },
    refuses('targets.t.scope must be a supported target scope'),
  ],
  [
    'target enabled before path',
    { targets: { t: { ...target, enabled: 'x', path: '' } } },
    refuses('targets.t.enabled must be a boolean'),
  ],
  [
    'two bad connectors: the first key wins',
    { connectors: { y: { ...connector, enabled: 1 }, x: { ...connector, consumesTargets: 1 } } },
    refuses('connectors.y.enabled must be a boolean'),
  ],
  [
    'connector consumesTargets shape before enabled',
    { connectors: { c: { consumesTargets: 1, enabled: 1 } } },
    refuses('connectors.c.consumesTargets must be an array of strings'),
  ],
  [
    'connector enabled before a bad consumesTargets entry',
    { connectors: { c: { consumesTargets: ['Bad'], enabled: 1 } } },
    refuses('connectors.c.enabled must be a boolean'),
  ],
  [
    'a bad connector id before its bad value',
    { connectors: { Bad: 1 } },
    refuses('target id must be lowercase kebab-case'),
  ],
  [
    'a bad connector value before a later bad connector id',
    { connectors: { good: { ...connector, enabled: 1 }, Bad: connector } },
    refuses('connectors.good.enabled must be a boolean'),
  ],
  [
    'a bad connector id before a later bad connector value',
    { connectors: { Bad: connector, good: { ...connector, enabled: 1 } } },
    refuses('target id must be lowercase kebab-case'),
  ],
  [
    'tokenThresholds entries in order',
    { tokenThresholds: { referenceFile: { ...threshold, high: 0 }, skillMd: 1, totalSkill: 1 } },
    refuses('tokenThresholds.referenceFile.high must be a positive number'),
  ],
  [
    'tokenThresholds skillMd before totalSkill',
    { tokenThresholds: { referenceFile: threshold, skillMd: 1, totalSkill: 1 } },
    refuses('tokenThresholds.skillMd must be an object'),
  ],
  [
    'threshold high before warn',
    { tokenThresholds: { ...thresholds, totalSkill: { high: -1, warn: -1 } } },
    refuses('tokenThresholds.totalSkill.high must be a positive number'),
  ],
  [
    'a bad field with an unknown key',
    { extra: 1, ignoredTargetFindings: 1 },
    refuses('ignoredTargetFindings must be an array of strings'),
  ],
  // Values only code in the same process can build; JSON never produces them.
  ['a class instance is an object', new ConfigFields(), accepts({ sourceRepoPath: '/repo' })],
  ['inherited fields are read', Object.create({ sourceRepoPath: '/repo' }), accepts({ sourceRepoPath: '/repo' })],
  [
    'inherited and non-enumerable target entries are ignored',
    {
      targets: Object.defineProperty(Object.create({ inherited: target }), 'hidden', {
        enumerable: false,
        value: null,
      }),
    },
    accepts({ targets: {} }),
  ],
  // biome-ignore lint/suspicious/noSparseArray: a hole is the case under test.
  ['a hole in projectPaths is skipped', { projectPaths: [, '/a'] }, accepts({ projectPaths: [, '/a'] })],
];

const mutation = { skillName: 'example-skill', targetId: 'standard-agents' } as const;

const mutationRows: readonly Row[] = [
  ['minimal mutation', mutation, accepts(mutation)],
  ['enabled true', { ...mutation, enabled: true }, accepts({ ...mutation, enabled: true })],
  ['enabled false', { ...mutation, enabled: false }, accepts({ ...mutation, enabled: false })],
  ['present undefined enabled is absent', { ...mutation, enabled: undefined }, accepts(mutation)],
  ['unknown key is dropped', { ...mutation, extra: 1 }, accepts(mutation)],
  ...notAnObject.map(
    ([label, value]): Row => [`root ${label}`, value, refuses('skill mutation input must be an object')],
  ),
  ['skillName missing', { targetId: 'standard-agents' }, refuses('skill name must be lowercase kebab-case')],
  ['skillName bad', { ...mutation, skillName: 'Example' }, refuses('skill name must be lowercase kebab-case')],
  ['skillName a number', { ...mutation, skillName: 1 }, refuses('skill name must be lowercase kebab-case')],
  ['targetId missing', { skillName: 'example-skill' }, refuses('target id must be lowercase kebab-case')],
  ['targetId bad', { ...mutation, targetId: 'a/b' }, refuses('target id must be lowercase kebab-case')],
  ['enabled a string', { ...mutation, enabled: 'true' }, refuses('enabled must be a boolean')],
  ['enabled null', { ...mutation, enabled: null }, refuses('enabled must be a boolean')],
  ['skillName before targetId', { skillName: 1, targetId: 1 }, refuses('skill name must be lowercase kebab-case')],
  [
    'targetId before enabled',
    { ...mutation, enabled: 1, targetId: 1 },
    refuses('target id must be lowercase kebab-case'),
  ],
];

const toggle = { enabled: true, skillName: 'example-skill' } as const;

const toggleRows: readonly Row[] = [
  ['toggle', toggle, accepts(toggle)],
  ['toggle off', { ...toggle, enabled: false }, accepts({ ...toggle, enabled: false })],
  ['unknown key is dropped', { ...toggle, extra: 1 }, accepts(toggle)],
  ...notAnObject.map(
    ([label, value]): Row => [`root ${label}`, value, refuses('skill toggle input must be an object')],
  ),
  ['enabled missing', { skillName: 'example-skill' }, refuses('enabled must be a boolean')],
  ['enabled undefined', { ...toggle, enabled: undefined }, refuses('enabled must be a boolean')],
  ['enabled a string', { ...toggle, enabled: 'false' }, refuses('enabled must be a boolean')],
  ['skillName missing', { enabled: true }, refuses('skill name must be lowercase kebab-case')],
  ['skillName bad', { ...toggle, skillName: 'a b' }, refuses('skill name must be lowercase kebab-case')],
  ['enabled before skillName', { enabled: 1, skillName: 1 }, refuses('enabled must be a boolean')],
];

const targetDirectoryRows: readonly Row[] = [
  ['target directory', { targetId: 'standard-agents' }, accepts({ targetId: 'standard-agents' })],
  ['unknown key is dropped', { extra: 1, targetId: 'standard-agents' }, accepts({ targetId: 'standard-agents' })],
  ...notAnObject.map(
    ([label, value]): Row => [`root ${label}`, value, refuses('skill target directory input must be an object')],
  ),
  ['targetId missing', {}, refuses('target id must be lowercase kebab-case')],
  ...badIds.map(
    (id): Row => [
      `targetId ${JSON.stringify(id)}`,
      { targetId: id },
      refuses('target id must be lowercase kebab-case'),
    ],
  ),
];

const sha = 'a'.repeat(64);
const markdown = { baseSha256: sha, content: '# Example', skillName: 'example-skill' } as const;
const maxBytes = 262_144;

const markdownRows: readonly Row[] = [
  ['markdown write', markdown, accepts(markdown)],
  ['unknown key is dropped', { ...markdown, extra: 1 }, accepts(markdown)],
  ['empty content', { ...markdown, content: '' }, accepts({ ...markdown, content: '' })],
  [
    'mixed hex digest',
    { ...markdown, baseSha256: '0123456789abcdef'.repeat(4) },
    accepts({ ...markdown, baseSha256: '0123456789abcdef'.repeat(4) }),
  ],
  ...(
    [
      ['ASCII', 'a'.repeat(maxBytes)],
      ['two-byte characters', 'é'.repeat(maxBytes / 2)],
      ['three-byte characters', `${'€'.repeat(87_381)}a`],
      ['a lone surrogate (three bytes)', `${'a'.repeat(maxBytes - 3)}\uD800`],
    ] as const
  ).map(
    ([label, content]): Row => [
      `content of ${maxBytes} bytes, ${label}`,
      { ...markdown, content },
      accepts({ ...markdown, content }),
    ],
  ),
  ...(
    [
      ['ASCII', 'a'.repeat(maxBytes + 1)],
      ['two-byte characters', `${'é'.repeat(maxBytes / 2)}a`],
      ['three-byte characters', `${'€'.repeat(87_381)}ab`],
      ['a lone surrogate (three bytes)', `${'a'.repeat(maxBytes - 2)}\uD800`],
    ] as const
  ).map(
    ([label, content]): Row => [
      `content of ${maxBytes + 1} bytes, ${label}`,
      { ...markdown, content },
      refuses('content must be at most 262144 bytes'),
    ],
  ),
  ...notAnObject.map(
    ([label, value]): Row => [`root ${label}`, value, refuses('skill markdown write input must be an object')],
  ),
  ['content missing', { baseSha256: sha, skillName: 'example-skill' }, refuses('content must be a string')],
  ['content a number', { ...markdown, content: 1 }, refuses('content must be a string')],
  ['content null', { ...markdown, content: null }, refuses('content must be a string')],
  [
    'baseSha256 missing',
    { content: 'x', skillName: 'example-skill' },
    refuses('baseSha256 must be a non-empty string'),
  ],
  ['baseSha256 empty', { ...markdown, baseSha256: '' }, refuses('baseSha256 must be a non-empty string')],
  ['baseSha256 whitespace-only', { ...markdown, baseSha256: '   ' }, refuses('baseSha256 must be a non-empty string')],
  ['baseSha256 a number', { ...markdown, baseSha256: 1 }, refuses('baseSha256 must be a non-empty string')],
  [
    'baseSha256 upper-case',
    { ...markdown, baseSha256: 'A'.repeat(64) },
    refuses('baseSha256 must be a 64-character lowercase hex string'),
  ],
  [
    'baseSha256 of 63 characters',
    { ...markdown, baseSha256: 'a'.repeat(63) },
    refuses('baseSha256 must be a 64-character lowercase hex string'),
  ],
  [
    'baseSha256 of 65 characters',
    { ...markdown, baseSha256: 'a'.repeat(65) },
    refuses('baseSha256 must be a 64-character lowercase hex string'),
  ],
  [
    'baseSha256 padded with spaces',
    { ...markdown, baseSha256: ` ${sha}` },
    refuses('baseSha256 must be a 64-character lowercase hex string'),
  ],
  ['skillName missing', { baseSha256: sha, content: 'x' }, refuses('skill name must be lowercase kebab-case')],
  ['skillName bad', { ...markdown, skillName: '../x' }, refuses('skill name must be lowercase kebab-case')],
  ['content before baseSha256', { content: 1, skillName: 'example-skill' }, refuses('content must be a string')],
  [
    'content size before baseSha256',
    { baseSha256: 'x', content: 'a'.repeat(maxBytes + 1), skillName: 1 },
    refuses('content must be at most 262144 bytes'),
  ],
  [
    'baseSha256 before skillName',
    { baseSha256: 'x', content: 'x', skillName: 1 },
    refuses('baseSha256 must be a 64-character lowercase hex string'),
  ],
];

const nameValues: readonly [string, unknown][] = [
  ['A', 'A'],
  ['1a', '1a'],
  ['a-', 'a-'],
  ['a--b', 'a--b'],
  ['-a', '-a'],
  ['a_b', 'a_b'],
  ['a b', 'a b'],
  ['empty', ''],
  ['padded', ' a'],
  ['a number', 1],
  ['null', null],
  ['undefined', undefined],
  ['an object', {}],
];

const nameRows = (message: string): readonly Row[] => [
  ['one letter', 'a', accepts('a')],
  ['kebab-case with digits', 'a1-b2-c', accepts('a1-b2-c')],
  ...nameValues.map(([label, value]): Row => [label, value, refuses(message)]),
];

const tables: readonly [string, (input: unknown) => unknown, readonly Row[]][] = [
  ['parseSkillConfigInput', parseSkillConfigInput, configRows],
  ['parseSkillMutationInput', parseSkillMutationInput, mutationRows],
  ['parseSkillToggleInput', parseSkillToggleInput, toggleRows],
  ['parseSkillTargetDirectoryInput', parseSkillTargetDirectoryInput, targetDirectoryRows],
  ['parseSkillMarkdownWriteInput', parseSkillMarkdownWriteInput, markdownRows],
  ['parseSkillName', parseSkillName, nameRows('skill name must be lowercase kebab-case')],
  ['parseTargetId', parseTargetId, nameRows('target id must be lowercase kebab-case')],
];

for (const [parserName, parse, rows] of tables) {
  describe(`${parserName} acceptance (recorded before the Effect Schema conversion)`, () => {
    test.each(rows.map((row) => [...row]))('%s', (_name, input, expected) => {
      const outcome = outcomeOf(parse, input);
      expect(outcome).toStrictEqual(expected);
      // `toStrictEqual` ignores key order; the serialized output pins it, because the parsed config
      // is written back to the operator's config file as it comes out.
      expect(JSON.stringify(outcome)).toBe(JSON.stringify(expected));
    });
  });
}

describe('skills input parsers keep the output key order whatever the input order', () => {
  test('a skills config comes out in the recorded key order', () => {
    const input = {
      tokenThresholds: {
        totalSkill: { warn: 3, high: 4 },
        skillMd: { warn: 1, high: 2 },
        referenceFile: { warn: 5, high: 6 },
      },
      targets: { 'example-target': { path: '/p', scope: 'system', kind: 'native', enabled: true } },
      sourceRepoPath: '/repo',
      projectsRootPath: '/work',
      projectPaths: ['/work/app'],
      ignoredTargetFindings: ['finding-one'],
      connectors: { 'example-connector': { enabled: false, consumesTargets: ['example-target'] } },
    };
    expect(JSON.stringify(parseSkillConfigInput(input))).toBe(
      '{"sourceRepoPath":"/repo","projectsRootPath":"/work","projectPaths":["/work/app"],' +
        '"targets":{"example-target":{"enabled":true,"kind":"native","path":"/p","scope":"system"}},' +
        '"connectors":{"example-connector":{"consumesTargets":["example-target"],"enabled":false}},' +
        '"tokenThresholds":{"referenceFile":{"high":6,"warn":5},"skillMd":{"high":2,"warn":1},' +
        '"totalSkill":{"high":4,"warn":3}},"ignoredTargetFindings":["finding-one"]}',
    );
  });

  test('the other inputs come out in the recorded key order', () => {
    expect(
      JSON.stringify(
        parseSkillMarkdownWriteInput({ skillName: 'example-skill', content: '# Example', baseSha256: sha }),
      ),
    ).toBe(`{"baseSha256":"${sha}","content":"# Example","skillName":"example-skill"}`);
    expect(
      JSON.stringify(
        parseSkillMutationInput({ enabled: true, targetId: 'example-target', skillName: 'example-skill' }),
      ),
    ).toBe('{"skillName":"example-skill","targetId":"example-target","enabled":true}');
    expect(JSON.stringify(parseSkillToggleInput({ skillName: 'example-skill', enabled: false }))).toBe(
      '{"enabled":false,"skillName":"example-skill"}',
    );
    expect(JSON.stringify(parseSkillTargetDirectoryInput({ extra: 1, targetId: 'example-target' }))).toBe(
      '{"targetId":"example-target"}',
    );
  });
});

describe('skills input parsers return fresh objects', () => {
  test('an accepted config is not the input object', () => {
    const input = { sourceRepoPath: '/repo' };
    expect(parseSkillConfigInput(input)).not.toBe(input);
  });
});
