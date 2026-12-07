import fs from 'node:fs';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { decodeOwned } from '@ai-usage/report-core/schema-boundary';
import type { SessionDetailAnchorResult } from '@ai-usage/report-core/session-detail';
import type { SessionQueryServerResult } from '@ai-usage/report-core/session-query';
import {
  MAX_SESSION_VCS_PULL_REQUESTS,
  normalizeSessionVcsPullRequests,
  parseSessionVcsResolveRequest,
  parseSessionVcsResolveResponse,
  type SessionVcsPullRequest,
  type SessionVcsRepository,
  type SessionVcsResolveRequest,
  type SessionVcsResolveResponse,
} from '@ai-usage/report-core/session-vcs';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import {
  BoundedStdoutProcessError,
  type BoundedStdoutProcessOptions,
  runBoundedStdoutProcess,
} from './bounded-stdout-process.server';
import { authorizeLocalSessionAnchor } from './local-session-authority.server';
import { runRevisionQueryForServer } from './revision-query-runner.server';
import { resolveUsageReadModelForServer } from './usage-read-model-resolver.server';

const GH_TIMEOUT_MS = 5000;
const GH_MAXIMUM_OUTPUT_BYTES = 256 * 1024;
const GH_EXECUTABLE = 'gh';
const TRAILING_SLASH = /\/$/;

interface ResolverInput {
  branch: string;
  repository: SessionVcsRepository;
}

export interface SessionVcsProviderResolver {
  resolve: (input: ResolverInput, options?: { readonly signal?: AbortSignal }) => Promise<SessionVcsResolveResponse>;
}

export interface SessionVcsServerDependencies {
  readMachine: () => Promise<{ id: string }>;
  resolveAnchor: (request: SessionVcsResolveRequest) => Promise<SessionQueryServerResult<SessionDetailAnchorResult>>;
  resolver: SessionVcsProviderResolver;
}

interface GhResolverDependencies {
  findExecutable: (command: string) => Promise<string | null>;
  run: (options: BoundedStdoutProcessOptions) => Promise<{ stdout: string }>;
}

const findExecutable = async (command: string): Promise<string | null> => {
  const searchPath = process.env.PATH;
  if (!searchPath) {
    return null;
  }
  for (const directory of searchPath.split(path.delimiter)) {
    if (!directory) {
      continue;
    }
    const candidate = path.join(directory, command);
    try {
      await access(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Continue through the bounded PATH entries without invoking a shell.
    }
  }
  return null;
};

const defaultGhDependencies: GhResolverDependencies = {
  findExecutable,
  run: runBoundedStdoutProcess,
};

const unavailable = (reason: Extract<SessionVcsResolveResponse, { status: 'unavailable' }>['reason']) =>
  ({ reason, status: 'unavailable' }) as const;

/**
 * `gh pr list --json number,url`: at most the requested pull requests, bounded before any entry is
 * read, as the hand parser did; then each entry has exactly the two requested fields.
 */
const decodeProviderPullRequestList = decodeOwned(
  Schema.Array(Schema.Unknown).check(Schema.isMaxLength(MAX_SESSION_VCS_PULL_REQUESTS)),
);
// `gh` owns this format, but the strict decoder applies: the resolver asks for exactly these two
// fields, so another key means the tool changed, and the hand parser refused it too.
const decodeProviderPullRequests = decodeOwned(
  Schema.Array(
    Schema.Struct({ number: Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0)), url: Schema.String }),
  ),
);

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const providerPullRequests = (stdout: string, repository: SessionVcsRepository): SessionVcsPullRequest[] | null => {
  const list = decodeProviderPullRequestList(parseJson(stdout));
  if (Result.isFailure(list)) {
    return null;
  }
  const decoded = decodeProviderPullRequests(list.success);
  if (Result.isFailure(decoded)) {
    return null;
  }
  const repositoryPath = repository.webUrl ? new URL(repository.webUrl).pathname.replace(TRAILING_SLASH, '') : null;
  if (!repositoryPath) {
    return null;
  }
  const pullRequests: SessionVcsPullRequest[] = [];
  for (const item of decoded.success) {
    let url: URL;
    try {
      url = new URL(item.url);
    } catch {
      return null;
    }
    if (
      url.protocol !== 'https:' ||
      url.hostname !== 'github.com' ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== `${repositoryPath}/pull/${String(item.number)}`
    ) {
      return null;
    }
    pullRequests.push({
      number: Number(item.number),
      observedAt: null,
      repository: repository.ownerPath,
      url: url.toString(),
    });
  }
  // The contract owns the order (observation time, then URL as text), the identity (the URL) and its
  // spelling: each recorded URL is the contract's canonical text, not this loop's `url.toString()`, so
  // `…/pull/27?` and `…/pull/27` are kept once, and pull requests 9 and 10 are ordered "10", "9".
  const normalized = normalizeSessionVcsPullRequests(pullRequests);
  return normalized.partial ? null : normalized.pullRequests;
};

const processFailureReason = (error: unknown): 'resolver-unavailable' | 'timed-out' => {
  if (
    (error instanceof BoundedStdoutProcessError && error.kind === 'timed-out') ||
    (error && typeof error === 'object' && 'kind' in error && error.kind === 'timed-out')
  ) {
    return 'timed-out';
  }
  return 'resolver-unavailable';
};

export const createGhSessionVcsProviderResolver = (
  dependencies: GhResolverDependencies = defaultGhDependencies,
): SessionVcsProviderResolver => ({
  resolve: async ({ branch, repository }, options = {}) => {
    options.signal?.throwIfAborted();
    if (!(repository.host === 'github.com' && repository.webUrl)) {
      return unavailable('repository-unsupported');
    }
    let executable: string | null;
    try {
      executable = await dependencies.findExecutable(GH_EXECUTABLE);
    } catch {
      options.signal?.throwIfAborted();
      executable = null;
    }
    options.signal?.throwIfAborted();
    if (!executable) {
      return unavailable('resolver-unavailable');
    }
    let stdout: string;
    try {
      const result = await dependencies.run({
        args: [
          'pr',
          'list',
          '--repo',
          repository.ownerPath,
          '--head',
          branch,
          '--state',
          'all',
          '--limit',
          String(MAX_SESSION_VCS_PULL_REQUESTS),
          '--json',
          'number,url',
        ],
        command: executable,
        maximumOutputBytes: GH_MAXIMUM_OUTPUT_BYTES,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        timeoutMs: GH_TIMEOUT_MS,
      });
      stdout = result.stdout;
      options.signal?.throwIfAborted();
    } catch (error) {
      options.signal?.throwIfAborted();
      return unavailable(processFailureReason(error));
    }
    const pullRequests = providerPullRequests(stdout, repository);
    if (!pullRequests) {
      return unavailable('resolver-unavailable');
    }
    if (pullRequests.length === 0) {
      return unavailable('not-found');
    }
    return parseSessionVcsResolveResponse({
      pullRequests,
      repositoryUrl: repository.webUrl,
      status: 'available',
    });
  },
});

const defaultDependencies = (signal?: AbortSignal): SessionVcsServerDependencies => ({
  readMachine: async () =>
    await (await resolveUsageReadModelForServer()).readLocalMachine(signal === undefined ? {} : { signal }),
  resolveAnchor: (request) =>
    runRevisionQueryForServer('session-detail-anchor', request, undefined, signal === undefined ? {} : { signal }),
  resolver: createGhSessionVcsProviderResolver(),
});

export const resolveSessionVcsForServer = async (
  input: SessionVcsResolveRequest,
  dependencies?: SessionVcsServerDependencies,
  options: { readonly signal?: AbortSignal } = {},
): Promise<SessionVcsResolveResponse> => {
  options.signal?.throwIfAborted();
  const activeDependencies = dependencies ?? defaultDependencies(options.signal);
  const request = parseSessionVcsResolveRequest(input);
  const anchorResult = await activeDependencies.resolveAnchor(request);
  options.signal?.throwIfAborted();
  if (!anchorResult.ok) {
    return unavailable('provenance-unavailable');
  }
  const { anchor } = anchorResult.data;
  if (!anchor) {
    return unavailable('provenance-unavailable');
  }
  const authorization = await authorizeLocalSessionAnchor(anchor, activeDependencies.readMachine);
  options.signal?.throwIfAborted();
  if (authorization.status === 'unauthorized') {
    return unavailable(authorization.reason === 'provenance-unavailable' ? 'provenance-unavailable' : 'not-local');
  }
  const repository = anchor.vcs?.repository;
  const branch = anchor.vcs?.branches.at(-1)?.name;
  if (!(repository && branch)) {
    return unavailable('provenance-unavailable');
  }
  if (repository.host !== 'github.com' || !repository.webUrl) {
    return unavailable('repository-unsupported');
  }
  const response = await activeDependencies.resolver.resolve(
    { branch, repository },
    options.signal === undefined ? {} : { signal: options.signal },
  );
  options.signal?.throwIfAborted();
  return parseSessionVcsResolveResponse(response);
};
