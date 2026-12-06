/**
 * Corpus of what the session VCS resolver reports for `gh pr list --json number,url` output (plan
 * 148, packet D4), recorded on the hand parser before its Effect Schema conversion. Each case goes
 * through the resolver seam (`createGhSessionVcsProviderResolver` with a stubbed process) and records
 * the response. Any change to a recorded line is a behaviour change on a format `gh` owns.
 */
import { describe, expect, test } from 'bun:test';
import type { SessionVcsRepository } from '@ai-usage/report-core/session-vcs';
import { createGhSessionVcsProviderResolver } from './session-vcs.server';

const repository: SessionVcsRepository = {
  host: 'github.com',
  ownerPath: 'fixture/project',
  provenance: 'local-derived',
  webUrl: 'https://github.com/fixture/project',
};

const REPLACEMENTS: readonly (readonly [string, unknown])[] = [
  ['null', null],
  ['""', ''],
  ['"x"', 'x'],
  ['7', 7],
  ['true', true],
  ['{}', {}],
  ['[]', []],
  ['{toString:1}', { toString: 1 }],
];

const pullRequest = (number: number, patch: Record<string, unknown> = {}) => ({
  number,
  url: `https://github.com/fixture/project/pull/${String(number)}`,
  ...patch,
});

/**
 * The hostile values of the collector corpus fixture (`packages/local-collectors`, which the web app
 * does not depend on): objects whose string conversion throws, `null`, an array nested deeper than
 * a recursive conversion survives, and an object keyed by `Object.prototype` names.
 */
const deeplyNestedArray = (): unknown => {
  let value: unknown = 'https://github.com/fixture/project/pull/27';
  for (let level = 0; level < 5000; level += 1) {
    value = [value];
  }
  return value;
};
const HOSTILE_VALUES: readonly (readonly [string, unknown])[] = [
  ['{"toString":0}', JSON.parse('{"toString":0}')],
  ['{"valueOf":0,"toString":0}', JSON.parse('{"valueOf":0,"toString":0}')],
  ['{"length":{"toString":0}}', JSON.parse('{"length":{"toString":0}}')],
  ['null', null],
  ['array nested 5000 deep', deeplyNestedArray()],
  [
    'object keyed __proto__, constructor, hasOwnProperty, length',
    JSON.parse('{"__proto__":{"toString":0},"constructor":0,"hasOwnProperty":0,"length":{"toString":0}}'),
  ],
];

/** Every position of a `[{ number, url }]` list (the list, each entry, each field), replaced in turn. */
const hostileLists = (base: readonly { number: number; url: string }[]): readonly (readonly [string, unknown])[] => {
  const cases: (readonly [string, unknown])[] = HOSTILE_VALUES.map(([name, value]) => [`(root) = ${name}`, value]);
  for (const [index, entry] of base.entries()) {
    const at = (value: unknown) => base.map((other, position) => (position === index ? value : other));
    for (const [name, value] of HOSTILE_VALUES) {
      cases.push([`${String(index)} = ${name}`, at(value)]);
      cases.push([`${String(index)}.number = ${name}`, at({ ...entry, number: value })]);
      cases.push([`${String(index)}.url = ${name}`, at({ ...entry, url: value })]);
    }
    cases.push([`${String(index)}.number = text instead of a number`, at({ ...entry, number: String(entry.number) })]);
    cases.push([`${String(index)}.url = number instead of text`, at({ ...entry, url: 7 })]);
  }
  return cases;
};

const resolve = async (stdout: string, target: SessionVcsRepository = repository): Promise<string> => {
  const resolver = createGhSessionVcsProviderResolver({
    findExecutable: () => Promise.resolve('/usr/bin/gh'),
    run: () => Promise.resolve({ stdout }),
  });
  try {
    const response = await resolver.resolve({ branch: 'topic/final', repository: target });
    if (response.status !== 'available') {
      return `unavailable: ${response.reason}`;
    }
    return `available ${response.repositoryUrl} ${response.pullRequests
      .map((entry) => `${String(entry.number)}=${String(entry.url)}`)
      .join(' ')}`;
  } catch (error) {
    return `threw ${error instanceof Error ? error.name : String(error)}`;
  }
};

describe('gh pr list --json number,url (session VCS resolver)', () => {
  test('single mutations of the pull request list', async () => {
    const base = [pullRequest(27), pullRequest(28)];
    const outcomes: Record<string, string> = { baseline: await resolve(JSON.stringify(base)) };
    for (const [index] of base.entries()) {
      for (const [name, replacement] of REPLACEMENTS) {
        outcomes[`${String(index)} = ${name}`] = await resolve(
          JSON.stringify(base.map((entry, position) => (position === index ? replacement : entry))),
        );
      }
      outcomes[`${String(index)} + unknown key`] = await resolve(
        JSON.stringify(base.map((entry, position) => (position === index ? { ...entry, title: 'x' } : entry))),
      );
      for (const key of ['number', 'url'] as const) {
        const without = base.map((entry, position) =>
          position === index ? Object.fromEntries(Object.entries(entry).filter(([field]) => field !== key)) : entry,
        );
        outcomes[`${String(index)}.${key} removed`] = await resolve(JSON.stringify(without));
        for (const [name, replacement] of REPLACEMENTS) {
          outcomes[`${String(index)}.${key} = ${name}`] = await resolve(
            JSON.stringify(
              base.map((entry, position) => (position === index ? { ...entry, [key]: replacement } : entry)),
            ),
          );
        }
      }
    }
    expect(outcomes).toMatchInlineSnapshot(`
      {
        "0 + unknown key": "unavailable: resolver-unavailable",
        "0 = \\"\\"": "unavailable: resolver-unavailable",
        "0 = \\"x\\"": "unavailable: resolver-unavailable",
        "0 = 7": "unavailable: resolver-unavailable",
        "0 = []": "unavailable: resolver-unavailable",
        "0 = null": "unavailable: resolver-unavailable",
        "0 = true": "unavailable: resolver-unavailable",
        "0 = {toString:1}": "unavailable: resolver-unavailable",
        "0 = {}": "unavailable: resolver-unavailable",
        "0.number = \\"\\"": "unavailable: resolver-unavailable",
        "0.number = \\"x\\"": "unavailable: resolver-unavailable",
        "0.number = 7": "unavailable: resolver-unavailable",
        "0.number = []": "unavailable: resolver-unavailable",
        "0.number = null": "unavailable: resolver-unavailable",
        "0.number = true": "unavailable: resolver-unavailable",
        "0.number = {toString:1}": "unavailable: resolver-unavailable",
        "0.number = {}": "unavailable: resolver-unavailable",
        "0.number removed": "unavailable: resolver-unavailable",
        "0.url = \\"\\"": "unavailable: resolver-unavailable",
        "0.url = \\"x\\"": "unavailable: resolver-unavailable",
        "0.url = 7": "unavailable: resolver-unavailable",
        "0.url = []": "unavailable: resolver-unavailable",
        "0.url = null": "unavailable: resolver-unavailable",
        "0.url = true": "unavailable: resolver-unavailable",
        "0.url = {toString:1}": "unavailable: resolver-unavailable",
        "0.url = {}": "unavailable: resolver-unavailable",
        "0.url removed": "unavailable: resolver-unavailable",
        "1 + unknown key": "unavailable: resolver-unavailable",
        "1 = \\"\\"": "unavailable: resolver-unavailable",
        "1 = \\"x\\"": "unavailable: resolver-unavailable",
        "1 = 7": "unavailable: resolver-unavailable",
        "1 = []": "unavailable: resolver-unavailable",
        "1 = null": "unavailable: resolver-unavailable",
        "1 = true": "unavailable: resolver-unavailable",
        "1 = {toString:1}": "unavailable: resolver-unavailable",
        "1 = {}": "unavailable: resolver-unavailable",
        "1.number = \\"\\"": "unavailable: resolver-unavailable",
        "1.number = \\"x\\"": "unavailable: resolver-unavailable",
        "1.number = 7": "unavailable: resolver-unavailable",
        "1.number = []": "unavailable: resolver-unavailable",
        "1.number = null": "unavailable: resolver-unavailable",
        "1.number = true": "unavailable: resolver-unavailable",
        "1.number = {toString:1}": "unavailable: resolver-unavailable",
        "1.number = {}": "unavailable: resolver-unavailable",
        "1.number removed": "unavailable: resolver-unavailable",
        "1.url = \\"\\"": "unavailable: resolver-unavailable",
        "1.url = \\"x\\"": "unavailable: resolver-unavailable",
        "1.url = 7": "unavailable: resolver-unavailable",
        "1.url = []": "unavailable: resolver-unavailable",
        "1.url = null": "unavailable: resolver-unavailable",
        "1.url = true": "unavailable: resolver-unavailable",
        "1.url = {toString:1}": "unavailable: resolver-unavailable",
        "1.url = {}": "unavailable: resolver-unavailable",
        "1.url removed": "unavailable: resolver-unavailable",
        "baseline": "available https://github.com/fixture/project 27=https://github.com/fixture/project/pull/27 28=https://github.com/fixture/project/pull/28",
      }
    `);
  });

  test('no JSON value at any position of the pull request list makes the resolver throw', async () => {
    const cases = hostileLists([pullRequest(27), pullRequest(28)]);
    const failures: string[] = [];
    for (const [name, body] of cases) {
      const outcome = await resolve(JSON.stringify(body));
      if (outcome.startsWith('threw')) {
        failures.push(`${name}: ${outcome}`);
      }
    }
    expect(failures).toEqual([]);
    expect(cases.length).toBe(46);
  });

  test('malformed bodies, values and bounds of the pull request list', async () => {
    const list = (count: number) =>
      JSON.stringify(Array.from({ length: count }, (_, index) => pullRequest(index + 10)));
    const one = (patch: Record<string, unknown>) => JSON.stringify([pullRequest(27, patch)]);
    const cases: (readonly [string, string, SessionVcsRepository?])[] = [
      ['empty output', ''],
      ['whitespace only', ' \n'],
      ['not JSON', 'not json'],
      ['JSON null', 'null'],
      ['JSON object', '{}'],
      ['JSON string', '"x"'],
      ['JSON array empty', '[]'],
      ['16 entries', list(16)],
      ['17 entries', list(17)],
      ['sorted by number', JSON.stringify([pullRequest(30), pullRequest(14)])],
      [
        'numbers of different lengths (report-core orders them as text)',
        JSON.stringify([pullRequest(30), pullRequest(4)]),
      ],
      ['duplicate entries', JSON.stringify([pullRequest(27), pullRequest(27)])],
      ['number one', one({ number: 1, url: 'https://github.com/fixture/project/pull/1' })],
      ['number zero', one({ number: 0, url: 'https://github.com/fixture/project/pull/0' })],
      // Each number case carries its own URL, so only the number check can refuse it.
      ['number negative', one({ number: -1, url: 'https://github.com/fixture/project/pull/-1' })],
      ['number fractional', one({ number: 27.5, url: 'https://github.com/fixture/project/pull/27.5' })],
      ['number unsafe', one({ number: 2 ** 53, url: `https://github.com/fixture/project/pull/${String(2 ** 53)}` })],
      [
        'number largest safe integer',
        one({
          number: Number.MAX_SAFE_INTEGER,
          url: `https://github.com/fixture/project/pull/${String(Number.MAX_SAFE_INTEGER)}`,
        }),
      ],
      ['number as text', one({ number: '27' })],
      // Its URL names the pull request `undefined`, so only the required number can refuse it.
      [
        'number absent, url names undefined',
        one({ number: undefined, url: 'https://github.com/fixture/project/pull/undefined' }),
      ],
      ['url not a URL', one({ url: 'github.com/fixture/project/pull/27' })],
      ['url plain http', one({ url: 'http://github.com/fixture/project/pull/27' })],
      ['url other host', one({ url: 'https://example.invalid/fixture/project/pull/27' })],
      ['url host upper case', one({ url: 'https://GitHub.com/fixture/project/pull/27' })],
      ['url with credentials', one({ url: 'https://user:secret@github.com/fixture/project/pull/27' })],
      ['url with user only', one({ url: 'https://user@github.com/fixture/project/pull/27' })],
      ['url with password only', one({ url: 'https://:secret@github.com/fixture/project/pull/27' })],
      ['url with query', one({ url: 'https://github.com/fixture/project/pull/27?tab=files' })],
      ['url with empty query', one({ url: 'https://github.com/fixture/project/pull/27?' })],
      ['url with fragment', one({ url: 'https://github.com/fixture/project/pull/27#top' })],
      ['url other number', one({ url: 'https://github.com/fixture/project/pull/28' })],
      ['url trailing slash', one({ url: 'https://github.com/fixture/project/pull/27/' })],
      ['url repository case differs', one({ url: 'https://github.com/Fixture/project/pull/27' })],
      ['url dot segments', one({ url: 'https://github.com/fixture/other/../project/pull/27' })],
      ['url explicit port 443', one({ url: 'https://github.com:443/fixture/project/pull/27' })],
      [
        'repository web URL with trailing slash',
        one({}),
        { ...repository, webUrl: 'https://github.com/fixture/project/' },
      ],
    ];
    const outcomes: Record<string, string> = {};
    for (const [name, stdout, target] of cases) {
      outcomes[name] = await resolve(stdout, target);
    }
    expect(outcomes).toMatchInlineSnapshot(`
      {
        "16 entries": "available https://github.com/fixture/project 10=https://github.com/fixture/project/pull/10 11=https://github.com/fixture/project/pull/11 12=https://github.com/fixture/project/pull/12 13=https://github.com/fixture/project/pull/13 14=https://github.com/fixture/project/pull/14 15=https://github.com/fixture/project/pull/15 16=https://github.com/fixture/project/pull/16 17=https://github.com/fixture/project/pull/17 18=https://github.com/fixture/project/pull/18 19=https://github.com/fixture/project/pull/19 20=https://github.com/fixture/project/pull/20 21=https://github.com/fixture/project/pull/21 22=https://github.com/fixture/project/pull/22 23=https://github.com/fixture/project/pull/23 24=https://github.com/fixture/project/pull/24 25=https://github.com/fixture/project/pull/25",
        "17 entries": "unavailable: resolver-unavailable",
        "JSON array empty": "unavailable: not-found",
        "JSON null": "unavailable: resolver-unavailable",
        "JSON object": "unavailable: resolver-unavailable",
        "JSON string": "unavailable: resolver-unavailable",
        "duplicate entries": "available https://github.com/fixture/project 27=https://github.com/fixture/project/pull/27",
        "empty output": "unavailable: resolver-unavailable",
        "not JSON": "unavailable: resolver-unavailable",
        "number absent, url names undefined": "unavailable: resolver-unavailable",
        "number as text": "unavailable: resolver-unavailable",
        "number fractional": "unavailable: resolver-unavailable",
        "number largest safe integer": "available https://github.com/fixture/project 9007199254740991=https://github.com/fixture/project/pull/9007199254740991",
        "number negative": "unavailable: resolver-unavailable",
        "number one": "available https://github.com/fixture/project 1=https://github.com/fixture/project/pull/1",
        "number unsafe": "unavailable: resolver-unavailable",
        "number zero": "unavailable: resolver-unavailable",
        "numbers of different lengths (report-core orders them as text)": "available https://github.com/fixture/project 30=https://github.com/fixture/project/pull/30 4=https://github.com/fixture/project/pull/4",
        "repository web URL with trailing slash": "available https://github.com/fixture/project/ 27=https://github.com/fixture/project/pull/27",
        "sorted by number": "available https://github.com/fixture/project 14=https://github.com/fixture/project/pull/14 30=https://github.com/fixture/project/pull/30",
        "url dot segments": "available https://github.com/fixture/project 27=https://github.com/fixture/project/pull/27",
        "url explicit port 443": "available https://github.com/fixture/project 27=https://github.com/fixture/project/pull/27",
        "url host upper case": "available https://github.com/fixture/project 27=https://github.com/fixture/project/pull/27",
        "url not a URL": "unavailable: resolver-unavailable",
        "url other host": "unavailable: resolver-unavailable",
        "url other number": "unavailable: resolver-unavailable",
        "url plain http": "unavailable: resolver-unavailable",
        "url repository case differs": "unavailable: resolver-unavailable",
        "url trailing slash": "unavailable: resolver-unavailable",
        "url with credentials": "unavailable: resolver-unavailable",
        "url with empty query": "available https://github.com/fixture/project 27=https://github.com/fixture/project/pull/27?",
        "url with fragment": "unavailable: resolver-unavailable",
        "url with password only": "unavailable: resolver-unavailable",
        "url with query": "unavailable: resolver-unavailable",
        "url with user only": "unavailable: resolver-unavailable",
        "whitespace only": "unavailable: resolver-unavailable",
      }
    `);
  });
});
