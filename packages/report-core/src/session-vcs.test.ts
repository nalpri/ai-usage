import { describe, expect, test } from 'bun:test';
import { serializedUsageRowSourceValidationReason } from './serialized-usage-validation';
import {
  compactSessionVcsBranchObservations,
  normalizeSessionVcsPullRequests,
  normalizeSessionVcsRepository,
  parseSessionVcsContext,
  parseSessionVcsResolveResponse,
  sessionVcsBranchUrl,
  sessionVcsCommitUrl,
  sessionVcsRepositoryAliasKey,
  sessionVcsRepositoryProvider,
} from './session-vcs';

const githubRepository = {
  host: 'github.com',
  ownerPath: 'openai/codex',
  provenance: 'harness-recorded' as const,
  webUrl: 'https://github.com/openai/codex',
};

describe('session VCS context', () => {
  test('normalizes safe GitHub and GitLab HTTPS and SCP remotes without guessing unknown forges', () => {
    expect(normalizeSessionVcsRepository('https://github.com/openai/codex.git', 'harness-recorded')).toEqual(
      githubRepository,
    );
    expect(normalizeSessionVcsRepository('git@gitlab.com:group/project.git', 'local-derived')).toEqual({
      host: 'gitlab.com',
      ownerPath: 'group/project',
      provenance: 'local-derived',
      webUrl: 'https://gitlab.com/group/project',
    });
    expect(normalizeSessionVcsRepository('git@work-alias:group/project.git', 'harness-recorded')).toEqual({
      host: 'work-alias',
      ownerPath: 'group/project',
      provenance: 'harness-recorded',
      webUrl: null,
    });
  });

  test('rejects credentials, query, fragment, dangerous schemes, and malformed owner paths', () => {
    const rejected = [
      'https://user:secret@github.com/openai/codex',
      'https://github.com/openai/codex?token=secret',
      'https://github.com/openai/codex#secret',
      'http://github.com/openai/codex',
      'javascript:alert(1)',
      'file:///private/repo',
      'git@github.com:single-segment',
    ];
    for (const remote of rejected) {
      expect(normalizeSessionVcsRepository(remote, 'harness-recorded')).toBeNull();
    }
  });

  test('constructs segment-aware branch and commit URLs for supported forges', () => {
    expect(sessionVcsBranchUrl(githubRepository, 'feature/a b')).toBe(
      'https://github.com/openai/codex/tree/feature/a%20b',
    );
    expect(sessionVcsCommitUrl(githubRepository, '0123456789abcdef')).toBe(
      'https://github.com/openai/codex/commit/0123456789abcdef',
    );
    const gitlab = normalizeSessionVcsRepository('git@gitlab.com:group/project.git', 'local-derived');
    expect(gitlab && sessionVcsBranchUrl(gitlab, 'topic/one')).toBe(
      'https://gitlab.com/group/project/-/tree/topic/one',
    );
    expect(gitlab && sessionVcsCommitUrl(gitlab, 'abcdef')).toBe('https://gitlab.com/group/project/-/commit/abcdef');
  });

  test('derives provider-aware alias keys without changing display provenance', () => {
    const githubHttps = normalizeSessionVcsRepository('https://GitHub.com/OpenAI/Codex.git///', 'harness-recorded');
    const githubSsh = normalizeSessionVcsRepository('git@github.com:openai/codex', 'local-derived');
    const selfHostedUpper = normalizeSessionVcsRepository('git@forge.example:Team/Repo.git', 'local-derived');
    const selfHostedLower = normalizeSessionVcsRepository('git@forge.example:team/repo.git', 'local-derived');

    expect(githubHttps && sessionVcsRepositoryAliasKey(githubHttps)).toBe('github.com/openai/codex');
    expect(githubSsh && sessionVcsRepositoryAliasKey(githubSsh)).toBe('github.com/openai/codex');
    expect(githubHttps && sessionVcsRepositoryProvider(githubHttps)).toBe('github');
    expect(selfHostedUpper && sessionVcsRepositoryAliasKey(selfHostedUpper)).toBe('forge.example/Team/Repo');
    expect(selfHostedLower && sessionVcsRepositoryAliasKey(selfHostedLower)).toBe('forge.example/team/repo');
  });

  test('compacts consecutive branches and deduplicates PRs chronologically', () => {
    expect(
      compactSessionVcsBranchObservations(
        [
          { name: 'main', observedAt: '2026-01-01T00:00:00.000Z' },
          { name: 'main', observedAt: '2026-01-01T00:01:00.000Z' },
          { name: 'topic', observedAt: '2026-01-01T00:02:00.000Z' },
        ],
        'harness-recorded',
        githubRepository,
      ),
    ).toEqual({
      partial: false,
      spans: [
        {
          firstObservedAt: '2026-01-01T00:00:00.000Z',
          lastObservedAt: '2026-01-01T00:01:00.000Z',
          name: 'main',
          provenance: 'harness-recorded',
          webUrl: 'https://github.com/openai/codex/tree/main',
        },
        {
          firstObservedAt: '2026-01-01T00:02:00.000Z',
          lastObservedAt: '2026-01-01T00:02:00.000Z',
          name: 'topic',
          provenance: 'harness-recorded',
          webUrl: 'https://github.com/openai/codex/tree/topic',
        },
      ],
    });
    expect(
      normalizeSessionVcsPullRequests([
        {
          number: 2,
          observedAt: '2026-01-01T00:02:00.000Z',
          repository: 'openai/codex',
          url: 'https://github.com/openai/codex/pull/2',
        },
        {
          number: 1,
          observedAt: '2026-01-01T00:01:00.000Z',
          repository: 'openai/codex',
          url: 'https://github.com/openai/codex/pull/1',
        },
        {
          number: 1,
          observedAt: '2026-01-01T00:03:00.000Z',
          repository: 'openai/codex',
          url: 'https://github.com/openai/codex/pull/1',
        },
      ]),
    ).toMatchObject({ partial: false, pullRequests: [{ number: 1 }, { number: 2 }] });
  });

  test('strictly validates bounded credential-free deterministic context', () => {
    const context = {
      branches: [],
      headCommit: null,
      partial: false,
      pullRequests: [],
      repository: githubRepository,
    };
    expect(parseSessionVcsContext(context)).toEqual(context);
    expect(() => parseSessionVcsContext({ ...context, secret: true })).toThrow();
    expect(() =>
      parseSessionVcsContext({
        ...context,
        pullRequests: [{ number: 1, observedAt: null, repository: null, url: 'javascript:alert(1)' }],
      }),
    ).toThrow();
    expect(() =>
      parseSessionVcsContext({
        ...context,
        branches: Array.from({ length: 33 }, (_, index) => ({
          firstObservedAt: null,
          lastObservedAt: null,
          name: `branch-${index}`,
          provenance: 'harness-recorded',
          webUrl: null,
        })),
      }),
    ).toThrow();
  });
});

test('retains native PR provenance over a duplicate weak checkout observation in either order', () => {
  const weak = {
    number: 12,
    observedAt: '2026-10-24T12:00:00.000Z',
    repository: 'fixture/project',
    url: 'https://github.com/fixture/project/pull/12',
  };
  const strong = { ...weak, provenance: 'session-pr-link' as const };
  for (const candidates of [
    [weak, strong],
    [strong, weak],
  ]) {
    expect(normalizeSessionVcsPullRequests(candidates)).toEqual({ partial: false, pullRequests: [strong] });
  }
});

describe('one pull request has one recorded URL', () => {
  const canonical = 'https://github.com/fixture/project/pull/27';
  // Spellings of the same pull request: an empty query or fragment is not part of its URL, like the
  // host case and the default port.
  const spellings = [
    canonical,
    `${canonical}?`,
    `${canonical}#`,
    `${canonical}?#`,
    'https://GITHUB.COM/fixture/project/pull/27',
    'https://github.com:443/fixture/project/pull/27',
    'https://GitHub.com/fixture/project/pull/27?',
    'https://github.com:443/fixture/project/pull/27#',
    'https://GITHUB.com:443/fixture/project/pull/27?#',
  ];
  const candidate = (url: string) => ({ number: 27, observedAt: null, repository: 'fixture/project', url });
  const orders = (items: readonly string[]): string[][] => {
    const rotations = items.map((_, start) => [...items.slice(start), ...items.slice(0, start)]);
    return [...rotations, ...rotations.map((rotation) => [...rotation].reverse())];
  };

  test('each spelling normalizes to the same canonical text', () => {
    const recorded = Object.fromEntries(
      spellings.map((url) => [url, normalizeSessionVcsPullRequests([candidate(url)]).pullRequests.map((pr) => pr.url)]),
    );
    expect(recorded).toEqual(Object.fromEntries(spellings.map((url) => [url, [canonical]])));
  });

  test('every spelling of one pull request merges into one entry whatever the input order', () => {
    const outcomes = new Set(
      orders(spellings).map((order) => JSON.stringify(normalizeSessionVcsPullRequests(order.map(candidate)))),
    );
    expect([...outcomes].map((outcome) => JSON.parse(outcome))).toEqual([
      { partial: false, pullRequests: [candidate(canonical)] },
    ]);
  });

  test('a non-empty query or fragment is still refused', () => {
    const refused = [
      `${canonical}?tab=files`,
      `${canonical}#top`,
      `${canonical}?#top`,
      `${canonical}?tab=files#`,
      `${canonical}#?`,
      `${canonical}?=`,
    ];
    for (const url of refused) {
      expect(normalizeSessionVcsPullRequests([candidate(url)])).toEqual({ partial: true, pullRequests: [] });
      expect(() =>
        parseSessionVcsContext({
          branches: [],
          headCommit: null,
          partial: false,
          pullRequests: [candidate(url)],
          repository: null,
        }),
      ).toThrow('Session VCS pull request is invalid');
    }
  });

  test('a stored context recorded with an empty query or fragment still reads as it was stored', () => {
    // Usage-store rows keep the context in `source_row_json` at `$.source.vcs`; every read re-validates
    // it (`serializedUsageRowSourceValidationReason`) and the session detail parses it again.
    for (const pullRequests of [
      [candidate(`${canonical}?`)],
      [candidate(`${canonical}#`)],
      [candidate(canonical), candidate(`${canonical}?`)],
    ]) {
      const stored = { branches: [], headCommit: null, partial: false, pullRequests, repository: githubRepository };
      expect(parseSessionVcsContext(stored)).toEqual(stored);
      expect(
        serializedUsageRowSourceValidationReason({
          harnessKey: 'claude',
          machineId: 'machine-a',
          machineLabel: 'Machine A',
          sourceSessionId: 'session-a',
          vcs: stored,
        }),
      ).toBeNull();
    }
  });

  test('a forge URL with an empty query or fragment reads as its canonical spelling', () => {
    // Collectors build these URLs, so none was stored with the delimiter; a parse that used to refuse
    // one (it did not match the URL derived from the repository) now reads it as that URL.
    const hash = '0123456789abcdef';
    const canonicalContext = {
      branches: [
        {
          firstObservedAt: null,
          lastObservedAt: null,
          name: 'main',
          provenance: 'harness-recorded' as const,
          webUrl: 'https://github.com/openai/codex/tree/main',
        },
      ],
      headCommit: {
        hash,
        observedAt: null,
        provenance: 'local-derived' as const,
        webUrl: `https://github.com/openai/codex/commit/${hash}`,
      },
      partial: false,
      pullRequests: [],
      repository: githubRepository,
    };
    for (const delimiter of ['?', '#', '?#']) {
      expect(
        parseSessionVcsContext({
          ...canonicalContext,
          branches: canonicalContext.branches.map((branch) => ({ ...branch, webUrl: `${branch.webUrl}${delimiter}` })),
          headCommit: { ...canonicalContext.headCommit, webUrl: `${canonicalContext.headCommit.webUrl}${delimiter}` },
          repository: { ...githubRepository, webUrl: `${githubRepository.webUrl}${delimiter}` },
        }),
      ).toEqual(canonicalContext);
      expect(
        parseSessionVcsResolveResponse({
          pullRequests: [],
          repositoryUrl: `${githubRepository.webUrl}${delimiter}`,
          status: 'available',
        }),
      ).toEqual({ pullRequests: [], repositoryUrl: githubRepository.webUrl, status: 'available' });
    }
  });
});
