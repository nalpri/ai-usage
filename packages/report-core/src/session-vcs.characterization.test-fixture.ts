/**
 * Inputs of the session source-control characterization table (plan 148, packet C2); the recorded
 * outcomes live in `session-vcs.characterization.test.ts`.
 */
import {
  type CharacterizationCase,
  casesFor,
  editAt,
  pairedFaults,
  singleFaults,
} from './parser-characterization.test-fixture';
import {
  isSessionVcsContext,
  MAX_SESSION_VCS_BRANCHES,
  MAX_SESSION_VCS_CONTEXT_BYTES,
  MAX_SESSION_VCS_PULL_REQUESTS,
  MAX_SESSION_VCS_TEXT_LENGTH,
  MAX_SESSION_VCS_URL_LENGTH,
  parseSessionVcsContext,
  parseSessionVcsResolveRequest,
  parseSessionVcsResolveResponse,
} from './session-vcs';

const repository = {
  host: 'github.com',
  ownerPath: 'example-org/example-repo',
  provenance: 'harness-recorded',
  webUrl: 'https://github.com/example-org/example-repo',
};

const branch = (name: string, firstObservedAt: string | null, lastObservedAt: string | null) => ({
  firstObservedAt,
  lastObservedAt,
  name,
  provenance: 'local-derived',
  webUrl: `https://github.com/example-org/example-repo/tree/${name.split('/').map(encodeURIComponent).join('/')}`,
});

const pullRequest = (number: number, observedAt: string | null, linked = false) => ({
  number,
  observedAt,
  ...(linked ? { provenance: 'session-pr-link' } : {}),
  repository: 'example-org/example-repo',
  url: `https://github.com/example-org/example-repo/pull/${number}`,
});

const validContext = {
  branches: [
    branch('main', '2026-05-01T09:00:00.000Z', '2026-05-01T09:30:00.000Z'),
    branch('feature/a b', '2026-05-01T10:00:00.000Z', null),
  ],
  headCommit: {
    hash: '0123456789abcdef',
    observedAt: '2026-05-01T10:05:00.000Z',
    provenance: 'harness-recorded',
    webUrl: 'https://github.com/example-org/example-repo/commit/0123456789abcdef',
  },
  partial: false,
  pullRequests: [pullRequest(7, null), pullRequest(3, '2026-05-01T10:10:00.000Z', true)],
  repository,
};

const gitlabContext = {
  branches: [
    {
      firstObservedAt: null,
      lastObservedAt: null,
      name: 'dev',
      provenance: 'harness-recorded',
      webUrl: 'https://gitlab.com/group/sub/project/-/tree/dev',
    },
  ],
  headCommit: {
    hash: 'ABCDEF',
    observedAt: null,
    provenance: 'local-derived',
    webUrl: 'https://gitlab.com/group/sub/project/-/commit/abcdef',
  },
  partial: true,
  pullRequests: [],
  repository: {
    host: 'gitlab.com',
    ownerPath: 'group/sub/project',
    provenance: 'local-derived',
    webUrl: 'https://gitlab.com/group/sub/project',
  },
};

const genericContext = {
  branches: [{ firstObservedAt: null, lastObservedAt: null, name: 'x', provenance: 'local-derived', webUrl: null }],
  headCommit: { hash: 'abc', observedAt: null, provenance: 'local-derived', webUrl: null },
  partial: false,
  pullRequests: [],
  repository: { host: 'work-alias', ownerPath: 'group/project', provenance: 'local-derived', webUrl: null },
};

const emptyContext = { branches: [], headCommit: null, partial: false, pullRequests: [], repository: null };

const at = (root: unknown, path: readonly (number | string)[], value: unknown): unknown =>
  editAt(root, path, () => value);

const textValues = (
  label: string,
  path: readonly (number | string)[],
  root: unknown,
): (readonly [string, unknown])[] => [
  [`${label} at the text bound`, at(root, path, 'a'.repeat(MAX_SESSION_VCS_TEXT_LENGTH))],
  [`${label} one over the text bound`, at(root, path, 'a'.repeat(MAX_SESSION_VCS_TEXT_LENGTH + 1))],
  [`${label} of astral characters at the UTF-16 bound`, at(root, path, '😀'.repeat(MAX_SESSION_VCS_TEXT_LENGTH / 2))],
  [`${label} of astral characters one unit over`, at(root, path, `${'😀'.repeat(MAX_SESSION_VCS_TEXT_LENGTH / 2)}a`)],
  [`${label} with a control character`, at(root, path, 'a\u0001b')],
  [`${label} with DEL`, at(root, path, 'a\u007fb')],
  [`${label} with a tab`, at(root, path, 'a\tb')],
  [`${label} with a lone surrogate`, at(root, path, 'a\uD800b')],
];

const urlValues = (
  label: string,
  path: readonly (number | string)[],
  root: unknown,
): (readonly [string, unknown])[] => [
  [`${label} over the URL bound`, at(root, path, `https://github.com/${'a'.repeat(MAX_SESSION_VCS_URL_LENGTH)}`)],
  [`${label} over http`, at(root, path, 'http://github.com/example-org/example-repo')],
  [`${label} with credentials`, at(root, path, 'https://user:secret@github.com/example-org/example-repo')],
  [`${label} with a query`, at(root, path, 'https://github.com/example-org/example-repo?x=1')],
  [`${label} with an empty query`, at(root, path, 'https://github.com/example-org/example-repo?')],
  [`${label} with an empty fragment`, at(root, path, 'https://github.com/example-org/example-repo#')],
  [`${label} upper-case host`, at(root, path, 'https://GITHUB.com/example-org/example-repo')],
  [`${label} not a URL`, at(root, path, 'not a url')],
];

const contextOfBytes = (bytes: number) => {
  // Pull request repositories carry the padding: each is a bounded text, so the item budget holds.
  const base = { ...emptyContext, pullRequests: [] as unknown[] };
  const encoder = new TextEncoder();
  const size = (value: unknown) => encoder.encode(JSON.stringify(value)).byteLength;
  for (let index = 1; index <= MAX_SESSION_VCS_PULL_REQUESTS; index += 1) {
    base.pullRequests.push({
      number: index,
      observedAt: null,
      repository: 'é'.repeat(MAX_SESSION_VCS_TEXT_LENGTH),
      url: `https://example.com/pr/${String(index).padStart(2, '0')}`,
    });
  }
  const under = size(base);
  if (under >= bytes) {
    return { context: base, reachable: false };
  }
  // The rest goes in branch names (each at most 256 UTF-16 units, three UTF-8 bytes per `€`).
  const branches: unknown[] = [];
  let remaining = bytes - under;
  for (let index = 0; index < MAX_SESSION_VCS_BRANCHES && remaining > 0; index += 1) {
    const empty = { firstObservedAt: null, lastObservedAt: null, name: '', provenance: 'local-derived', webUrl: null };
    const overhead = size(empty) + (branches.length === 0 ? 0 : 1);
    const nameBytes = Math.min(remaining - overhead, MAX_SESSION_VCS_TEXT_LENGTH * 3);
    const euros = Math.floor(nameBytes / 3);
    const name = `${'€'.repeat(euros)}${'a'.repeat(nameBytes - euros * 3)}`;
    branches.push({ ...empty, name: name.length === 0 ? 'a' : name });
    remaining = bytes - size({ ...base, branches });
  }
  return { context: { ...base, branches }, reachable: size({ ...base, branches }) === bytes };
};

/**
 * Pull requests whose context (no branch, commit or repository) is exactly `bytes` long when written as
 * JSON. A lone surrogate is written as a six-byte escape, so bounded texts reach the budget: the
 * repositories hold 256 of them, and the URLs (which keep the text they were given) carry the rest, six
 * bytes per surrogate and one per ASCII letter. Throws when the size is not met, so a case named "exactly"
 * always is.
 */
const pullRequestsOfExactContextBytes = (bytes: number): unknown[] => {
  const size = (list: readonly unknown[]) =>
    new TextEncoder().encode(JSON.stringify({ ...emptyContext, pullRequests: list })).byteLength;
  const padded = Array.from({ length: MAX_SESSION_VCS_PULL_REQUESTS }, (_, index) => ({
    number: index + 1,
    observedAt: null,
    repository: '\uD800'.repeat(MAX_SESSION_VCS_TEXT_LENGTH),
    url: `https://example.com/pr/${String(index + 1).padStart(2, '0')}/`,
  }));
  for (const entry of padded) {
    const remaining = bytes - size(padded);
    const room = MAX_SESSION_VCS_URL_LENGTH - entry.url.length;
    const padding = Math.min(remaining, (room - 5) * 6);
    const surrogates = Math.floor(padding / 6);
    entry.url += `${'\uD800'.repeat(surrogates)}${'a'.repeat(padding - surrogates * 6)}`;
  }
  if (size(padded) !== bytes) {
    throw new Error(`The fixture cannot build pull requests of exactly ${bytes} context bytes`);
  }
  return padded;
};

const budgetCases = (): (readonly [string, unknown])[] => {
  const exact = contextOfBytes(MAX_SESSION_VCS_CONTEXT_BYTES);
  const over = contextOfBytes(MAX_SESSION_VCS_CONTEXT_BYTES + 1);
  return [
    [
      'context of exactly the byte budget',
      { ...emptyContext, pullRequests: pullRequestsOfExactContextBytes(MAX_SESSION_VCS_CONTEXT_BYTES) },
    ],
    [
      'context of exactly one byte over the budget',
      { ...emptyContext, pullRequests: pullRequestsOfExactContextBytes(MAX_SESSION_VCS_CONTEXT_BYTES + 1) },
    ],
    [`context at the byte budget (exact: ${exact.reachable})`, exact.context],
    [`context one byte over the budget (exact: ${over.reachable})`, over.context],
    [
      'branches at the item budget',
      {
        ...emptyContext,
        branches: Array.from({ length: MAX_SESSION_VCS_BRANCHES }, () => ({
          firstObservedAt: null,
          lastObservedAt: null,
          name: 'b',
          provenance: 'local-derived',
          webUrl: null,
        })),
      },
    ],
    [
      'branches over the item budget',
      {
        ...emptyContext,
        branches: Array.from({ length: MAX_SESSION_VCS_BRANCHES + 1 }, () => ({
          firstObservedAt: null,
          lastObservedAt: null,
          name: 'b',
          provenance: 'local-derived',
          webUrl: null,
        })),
      },
    ],
    [
      'pull requests over the item budget',
      {
        ...emptyContext,
        pullRequests: Array.from({ length: MAX_SESSION_VCS_PULL_REQUESTS + 1 }, (_, index) => ({
          number: index + 1,
          observedAt: null,
          repository: null,
          url: `https://example.com/pr/${String(index).padStart(2, '0')}`,
        })),
      },
    ],
  ];
};

const crossFieldCases = (): (readonly [string, unknown])[] => [
  ['the valid GitHub context', validContext],
  ['the valid GitLab context', gitlabContext],
  ['the valid generic-forge context', genericContext],
  ['the empty context', emptyContext],
  ['a partial context omitting a branch URL', at(at(validContext, ['branches', 0, 'webUrl'], null), ['partial'], true)],
  ['a complete context omitting a branch URL', at(validContext, ['branches', 0, 'webUrl'], null)],
  [
    'a branch URL of another repository',
    at(validContext, ['branches', 0, 'webUrl'], 'https://github.com/o/r/tree/main'),
  ],
  [
    'a branch URL with a trailing query delimiter',
    at(validContext, ['branches', 0, 'webUrl'], `${branch('main', null, null).webUrl}?`),
  ],
  [
    'a commit URL of another repository',
    at(validContext, ['headCommit', 'webUrl'], 'https://github.com/o/r/commit/0123456789abcdef'),
  ],
  [
    'a commit URL with an upper-case hash',
    at(gitlabContext, ['headCommit', 'webUrl'], 'https://gitlab.com/group/sub/project/-/commit/ABCDEF'),
  ],
  [
    'a commit URL without a forge',
    at(genericContext, ['headCommit', 'webUrl'], 'https://work-alias/group/project/commit/abc'),
  ],
  [
    'a repository URL of another forge',
    at(validContext, ['repository', 'webUrl'], 'https://gitlab.com/example-org/example-repo'),
  ],
  ['a repository without its forge URL', at(validContext, ['repository', 'webUrl'], null)],
  ['a repository host with a slash', at(genericContext, ['repository', 'host'], 'work/alias')],
  ['a repository host with an underscore', at(genericContext, ['repository', 'host'], 'work_alias')],
  ['a repository upper-case host', at(genericContext, ['repository', 'host'], 'Work-Alias')],
  ['branches out of order', { ...validContext, branches: [...validContext.branches].reverse() }],
  ['branches with an unknown first observation', at(validContext, ['branches', 1, 'firstObservedAt'], null)],
  ['a branch ending before it starts', at(validContext, ['branches', 0, 'lastObservedAt'], '2026-05-01T08:00:00.000Z')],
  [
    'a branch with a non-canonical timestamp',
    at(validContext, ['branches', 0, 'firstObservedAt'], '2026-05-01T09:00:00Z'),
  ],
  ['pull requests out of order', { ...validContext, pullRequests: [...validContext.pullRequests].reverse() }],
  [
    'pull requests with a duplicate URL',
    { ...validContext, pullRequests: [pullRequest(7, null), pullRequest(7, null)] },
  ],
  [
    'pull requests with equal times ordered by URL',
    { ...validContext, pullRequests: [pullRequest(10, null), pullRequest(9, null)] },
  ],
  ['a pull request with provenance undefined', at(validContext, ['pullRequests', 0, 'provenance'], undefined)],
  ['a pull request with another provenance', at(validContext, ['pullRequests', 0, 'provenance'], 'local-derived')],
  ['a pull request number 0', at(validContext, ['pullRequests', 0, 'number'], 0)],
  ['a pull request number null', at(validContext, ['pullRequests', 0, 'number'], null)],
  [
    'a pull request URL keeping a query delimiter',
    at(validContext, ['pullRequests', 0, 'url'], `${pullRequest(7, null).url}?`),
  ],
  ['a commit hash of 64 characters', at(genericContext, ['headCommit', 'hash'], 'a'.repeat(64))],
  ['a commit hash of 65 characters', at(genericContext, ['headCommit', 'hash'], 'a'.repeat(65))],
  ['a commit hash with a non-hex character', at(genericContext, ['headCommit', 'hash'], 'abg')],
  ['an owner path of one segment', at(genericContext, ['repository', 'ownerPath'], 'single')],
  ...textValues('a branch name', ['branches', 0, 'name'], genericContext),
  ...textValues('an owner path', ['repository', 'ownerPath'], genericContext),
  ...textValues('a pull request repository', ['pullRequests', 0, 'repository'], validContext),
  ...urlValues('a pull request URL', ['pullRequests', 0, 'url'], validContext),
  ...urlValues('a repository URL', ['repository', 'webUrl'], validContext),
  ['several faults: unknown key and bad branch', at(at(validContext, ['branches', 0, 'name'], ''), ['extra'], 1)],
  [
    'several faults: bad branch and bad commit',
    at(at(validContext, ['branches', 1, 'name'], ''), ['headCommit', 'hash'], 'zz'),
  ],
  [
    'several faults: bad repository and bad branch URL',
    at(at(validContext, ['repository', 'host'], ''), ['branches', 0, 'webUrl'], 'x'),
  ],
  [
    'several faults: bad pull request and duplicate',
    { ...validContext, pullRequests: [{ url: 'x' }, pullRequest(7, null)] },
  ],
  ['a class instance', Object.assign(Object.create({ inherited: 1 }), emptyContext)],
  ['a Date', new Date(0)],
  ['an array', []],
  ['a string', 'context'],
  ['undefined', undefined],
];

const contextInputs = (): (readonly [string, unknown])[] => [
  ...crossFieldCases(),
  ...budgetCases(),
  ...singleFaults('GitHub context', validContext),
  ...singleFaults('generic context', genericContext, { maxDepth: 2 }),
  ...pairedFaults('GitHub context', validContext, { limit: 200, maxDepth: 3 }),
];

const resolveRequestInputs = (): (readonly [string, unknown])[] => {
  const valid = { revision: 'rev-1', rowId: 'row-1' };
  return [
    ['valid', valid],
    ['revision at its bound', { ...valid, revision: `r${'a'.repeat(159)}` }],
    ['revision over its bound', { ...valid, revision: `r${'a'.repeat(160)}` }],
    ['rowId at its bound', { ...valid, rowId: 'é'.repeat(512) }],
    ['rowId over its bound', { ...valid, rowId: 'é'.repeat(513) }],
    ['rowId of astral characters at the UTF-16 bound', { ...valid, rowId: '😀'.repeat(256) }],
    ['rowId padded', { ...valid, rowId: ' row ' }],
    ['a bad revision and a bad rowId', { revision: '', rowId: '' }],
    ...singleFaults('request', valid),
    ...pairedFaults('request', valid),
  ];
};

const resolveResponseInputs = (): (readonly [string, unknown])[] => {
  const available = {
    pullRequests: [pullRequest(3, null), pullRequest(4, '2026-05-01T10:10:00.000Z', true)],
    repositoryUrl: 'https://github.com/example-org/example-repo',
    status: 'available',
  };
  const unavailable = { reason: 'not-found', status: 'unavailable' };
  return [
    ['available', available],
    ['available with no pull request', { ...available, pullRequests: [] }],
    ['available with a URL to normalize', { ...available, repositoryUrl: 'https://github.com/example-org/x?' }],
    ...[
      'not-local',
      'provenance-unavailable',
      'resolver-unavailable',
      'repository-unsupported',
      'not-found',
      'timed-out',
    ].map((reason) => [`unavailable: ${reason}`, { reason, status: 'unavailable' }] as const),
    ['unavailable with an unknown reason', { reason: 'unknown', status: 'unavailable' }],
    ['an unknown status', { status: 'pending' }],
    [
      'available with too many pull requests',
      { ...available, pullRequests: contextOfBytes(1).context.pullRequests.concat([{}]) },
    ],
    [
      'available with pull requests of exactly the byte budget',
      { ...available, pullRequests: pullRequestsOfExactContextBytes(MAX_SESSION_VCS_CONTEXT_BYTES) },
    ],
    [
      'available with pull requests of exactly one byte over the budget',
      { ...available, pullRequests: pullRequestsOfExactContextBytes(MAX_SESSION_VCS_CONTEXT_BYTES + 1) },
    ],
    ['available with unordered pull requests', { ...available, pullRequests: [...available.pullRequests].reverse() }],
    ...singleFaults('available', available),
    ...singleFaults('unavailable', unavailable),
    ...pairedFaults('available', available),
  ];
};

/**
 * Every context input, with whether the parser accepts it: `isSessionVcsContext` (embedded in the
 * stored usage-row guard) must answer exactly that, so its answers are pinned by the same table.
 */
export const sessionVcsContextPredicateCases = (): CharacterizationCase[] =>
  casesFor('isSessionVcsContext', isSessionVcsContext, contextInputs());

export const sessionVcsCharacterizationCases = (): CharacterizationCase[] => [
  ...casesFor('parseSessionVcsContext', parseSessionVcsContext, contextInputs()),
  ...casesFor('parseSessionVcsResolveRequest', parseSessionVcsResolveRequest, resolveRequestInputs()),
  ...casesFor('parseSessionVcsResolveResponse', parseSessionVcsResolveResponse, resolveResponseInputs()),
];

/** The resolve inputs, for the contract parity test (plan 148, packet C2 step 4). */
export const sessionVcsContractInputs = () => ({
  request: resolveRequestInputs(),
  response: resolveResponseInputs(),
});
