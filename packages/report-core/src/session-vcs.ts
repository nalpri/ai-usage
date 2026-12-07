import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as SchemaTransformation from 'effect/SchemaTransformation';
import { isRecord } from './datasets';
import { boundaryFailureMessage, decodeOwned } from './schema-boundary';
import { isServedRevision, parseServedRevision } from './served-revision';

export const MAX_SESSION_VCS_BRANCHES = 32;
export const MAX_SESSION_VCS_PULL_REQUESTS = 16;
export const MAX_SESSION_VCS_TEXT_LENGTH = 256;
export const MAX_SESSION_VCS_URL_LENGTH = 2048;
export const MAX_SESSION_VCS_COMMIT_LENGTH = 64;
export const MAX_SESSION_VCS_CONTEXT_BYTES = 64 * 1024;

export type SessionVcsProvenance = 'harness-recorded' | 'local-derived';

export interface SessionVcsRepository {
  host: string;
  ownerPath: string;
  provenance: SessionVcsProvenance;
  webUrl: string | null;
}

export type SessionVcsRepositoryProvider = 'generic' | 'github' | 'gitlab';

export interface SessionVcsBranchSpan {
  firstObservedAt: string | null;
  lastObservedAt: string | null;
  name: string;
  provenance: SessionVcsProvenance;
  webUrl: string | null;
}

export interface SessionVcsCommit {
  hash: string;
  observedAt: string | null;
  provenance: SessionVcsProvenance;
  webUrl: string | null;
}

export interface SessionVcsPullRequest {
  number: number | null;
  observedAt: string | null;
  /** Native transcript association; absent for legacy or checkout-derived observations. */
  provenance?: 'session-pr-link';
  repository: string | null;
  url: string;
}

export interface SessionVcsContext {
  branches: SessionVcsBranchSpan[];
  headCommit: SessionVcsCommit | null;
  partial: boolean;
  pullRequests: SessionVcsPullRequest[];
  repository: SessionVcsRepository | null;
}

export interface SessionVcsBranchObservation {
  name: string;
  observedAt: string | null;
}

export interface SessionVcsResolveRequest {
  revision: string;
  rowId: string;
}

export type SessionVcsResolveUnavailableReason =
  | 'not-local'
  | 'provenance-unavailable'
  | 'resolver-unavailable'
  | 'repository-unsupported'
  | 'not-found'
  | 'timed-out';

export type SessionVcsResolveResponse =
  | { pullRequests: SessionVcsPullRequest[]; repositoryUrl: string; status: 'available' }
  | { reason: SessionVcsResolveUnavailableReason; status: 'unavailable' };

const COMMIT_PATTERN = /^[0-9a-fA-F]{1,64}$/;
const SCP_REMOTE_PATTERN = /^(?:([^@\s]+)@)?([^/:\s]+):(.+)$/;
const SAFE_HOST_PATTERN = /^[a-zA-Z0-9.-]+$/;
const EDGE_SLASH_PATTERN = /^\/+|\/+$/g;
const DOT_GIT_SUFFIX_PATTERN = /\.git$/i;
const REPOSITORY_KEYS = new Set(['host', 'ownerPath', 'provenance', 'webUrl']);
const BRANCH_KEYS = new Set(['firstObservedAt', 'lastObservedAt', 'name', 'provenance', 'webUrl']);
const COMMIT_KEYS = new Set(['hash', 'observedAt', 'provenance', 'webUrl']);
const PULL_REQUEST_KEYS = new Set(['number', 'observedAt', 'provenance', 'repository', 'url']);
const CONTEXT_KEYS = new Set(['branches', 'headCommit', 'partial', 'pullRequests', 'repository']);
const RESOLVE_RESPONSE_AVAILABLE_KEYS = new Set(['pullRequests', 'repositoryUrl', 'status']);
const RESOLVE_RESPONSE_UNAVAILABLE_KEYS = new Set(['reason', 'status']);
const RESOLVE_REQUEST_KEYS = new Set(['revision', 'rowId']);

const hasOnlyKeys = (value: Record<string, unknown>, keys: ReadonlySet<string>): boolean =>
  Object.keys(value).every((key) => keys.has(key));

const isBoundedText = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= MAX_SESSION_VCS_TEXT_LENGTH &&
  ![...value].some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 31 || codePoint === 127;
  });

const isTimestamp = (value: unknown): value is string => {
  if (typeof value !== 'string') {
    return false;
  }
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
};

const isNullableTimestamp = (value: unknown): value is string | null => value === null || isTimestamp(value);

const isProvenance = (value: unknown): value is SessionVcsProvenance =>
  value === 'harness-recorded' || value === 'local-derived';

const safeHttpsUrl = (value: unknown): string | null => {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_SESSION_VCS_URL_LENGTH) {
    return null;
  }
  try {
    const parsed = new URL(value);
    if (
      parsed.protocol !== 'https:' ||
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.search !== '' ||
      parsed.hash !== '' ||
      parsed.hostname === ''
    ) {
      return null;
    }
    // The canonical spelling: `https://host/path?` and `https://host/path#` have an empty `search`
    // and `hash` but keep the delimiter in `toString()`. Clearing both drops it, so one URL has one text.
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return null;
  }
};

const encodedPath = (value: string): string => value.split('/').map(encodeURIComponent).join('/');

const repositoryWebUrl = (host: string, ownerPath: string): string | null => {
  const normalizedHost = host.toLowerCase();
  if (normalizedHost !== 'github.com' && normalizedHost !== 'gitlab.com') {
    return null;
  }
  return `https://${normalizedHost}/${encodedPath(ownerPath)}`;
};

const normalizeOwnerPath = (value: string): string | null => {
  const withoutSlashes = value.replace(EDGE_SLASH_PATTERN, '').replace(DOT_GIT_SUFFIX_PATTERN, '');
  let decoded: string;
  try {
    decoded = withoutSlashes
      .split('/')
      .map((segment) => decodeURIComponent(segment))
      .join('/');
  } catch {
    return null;
  }
  const segments = decoded.split('/');
  if (
    !isBoundedText(decoded) ||
    segments.length < 2 ||
    segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')
  ) {
    return null;
  }
  return decoded;
};

export const normalizeSessionVcsRepository = (
  remote: string,
  provenance: SessionVcsProvenance,
): SessionVcsRepository | null => {
  if (typeof remote !== 'string' || remote.length === 0 || remote.length > MAX_SESSION_VCS_URL_LENGTH) {
    return null;
  }
  if (remote.includes('://') && !remote.startsWith('https://')) {
    return null;
  }
  let host: string;
  let ownerPathValue: string;
  if (remote.startsWith('https://')) {
    const normalized = safeHttpsUrl(remote);
    if (!normalized) {
      return null;
    }
    const parsed = new URL(normalized);
    host = parsed.hostname.toLowerCase();
    ownerPathValue = parsed.pathname;
  } else {
    const match = SCP_REMOTE_PATTERN.exec(remote);
    const sshUser = match?.[1];
    const matchedHost = match?.[2];
    const matchedOwnerPath = match?.[3];
    if (!(matchedHost && matchedOwnerPath) || (sshUser !== undefined && sshUser !== 'git')) {
      return null;
    }
    host = matchedHost.toLowerCase();
    ownerPathValue = matchedOwnerPath;
    if (ownerPathValue.includes('?') || ownerPathValue.includes('#')) {
      return null;
    }
  }
  const ownerPath = normalizeOwnerPath(ownerPathValue);
  if (!(isBoundedText(host) && SAFE_HOST_PATTERN.test(host) && ownerPath)) {
    return null;
  }
  return { host, ownerPath, provenance, webUrl: repositoryWebUrl(host, ownerPath) };
};

export const sessionVcsRepositoryProvider = (repository: SessionVcsRepository): SessionVcsRepositoryProvider => {
  if (repository.host === 'github.com') {
    return 'github';
  }
  if (repository.host === 'gitlab.com') {
    return 'gitlab';
  }
  return 'generic';
};

export const sessionVcsRepositoryAliasKey = (repository: SessionVcsRepository): string => {
  const provider = sessionVcsRepositoryProvider(repository);
  const ownerPath = provider === 'generic' ? repository.ownerPath : repository.ownerPath.toLowerCase();
  return `${repository.host.toLowerCase()}/${ownerPath}`;
};

export const sessionVcsBranchUrl = (repository: SessionVcsRepository, branch: string): string | null => {
  if (!(repository.webUrl && isBoundedText(branch))) {
    return null;
  }
  const marker = repository.host.toLowerCase() === 'gitlab.com' ? '/-/tree/' : '/tree/';
  return safeHttpsUrl(`${repository.webUrl}${marker}${encodedPath(branch)}`);
};

export const sessionVcsCommitUrl = (repository: SessionVcsRepository, hash: string): string | null => {
  if (!(repository.webUrl && COMMIT_PATTERN.test(hash))) {
    return null;
  }
  const marker = repository.host.toLowerCase() === 'gitlab.com' ? '/-/commit/' : '/commit/';
  return safeHttpsUrl(`${repository.webUrl}${marker}${hash.toLowerCase()}`);
};

export const compactSessionVcsBranchObservations = (
  observations: readonly SessionVcsBranchObservation[],
  provenance: SessionVcsProvenance,
  repository: SessionVcsRepository | null,
): { partial: boolean; spans: SessionVcsBranchSpan[] } => {
  const spans: SessionVcsBranchSpan[] = [];
  let partial = false;
  for (const observation of observations) {
    if (!(isBoundedText(observation.name) && isNullableTimestamp(observation.observedAt))) {
      partial = true;
      continue;
    }
    const previous = spans.at(-1);
    if (previous?.name === observation.name) {
      previous.lastObservedAt = observation.observedAt;
      continue;
    }
    if (spans.length >= MAX_SESSION_VCS_BRANCHES) {
      partial = true;
      continue;
    }
    spans.push({
      firstObservedAt: observation.observedAt,
      lastObservedAt: observation.observedAt,
      name: observation.name,
      provenance,
      webUrl: repository ? sessionVcsBranchUrl(repository, observation.name) : null,
    });
  }
  return { partial, spans };
};

const isPullRequest = (value: unknown): value is SessionVcsPullRequest =>
  isRecord(value) &&
  hasOnlyKeys(value, PULL_REQUEST_KEYS) &&
  (value.provenance === undefined || value.provenance === 'session-pr-link') &&
  (value.number === null || (Number.isSafeInteger(value.number) && Number(value.number) > 0)) &&
  isNullableTimestamp(value.observedAt) &&
  (value.repository === null || isBoundedText(value.repository)) &&
  safeHttpsUrl(value.url) !== null;

export const normalizeSessionVcsPullRequests = (
  candidates: readonly unknown[],
): { partial: boolean; pullRequests: SessionVcsPullRequest[] } => {
  const byUrl = new Map<string, SessionVcsPullRequest>();
  let partial = false;
  for (const candidate of candidates) {
    if (!isPullRequest(candidate)) {
      partial = true;
      continue;
    }
    const url = safeHttpsUrl(candidate.url);
    if (!url) {
      partial = true;
      continue;
    }
    if (!byUrl.has(url) || candidate.provenance === 'session-pr-link') {
      byUrl.set(url, { ...candidate, url });
    }
  }
  const pullRequests = [...byUrl.values()].sort(
    (left, right) => (left.observedAt ?? '').localeCompare(right.observedAt ?? '') || left.url.localeCompare(right.url),
  );
  if (pullRequests.length > MAX_SESSION_VCS_PULL_REQUESTS) {
    partial = true;
    pullRequests.length = MAX_SESSION_VCS_PULL_REQUESTS;
  }
  return { partial, pullRequests };
};

// ---------------------------------------------------------------------------------------------------
// Schemas: they decide validity. The parsers build their result from the accepted input, as they always
// have (pull requests are returned as given, URLs in their canonical spelling), and a refused input keeps
// the message of its first fault in the order the hand-written checks read it (`refuse*` below).
// ---------------------------------------------------------------------------------------------------

const BoundedTextSchema = Schema.String.check(
  Schema.makeFilter(isBoundedText, { expected: 'a non-empty bounded text without control characters' }),
);
const NullableTimestampSchema = Schema.NullOr(
  Schema.String.check(Schema.makeFilter(isTimestamp, { expected: 'a canonical ISO timestamp' })),
);
const ProvenanceSchema = Schema.Literals(['harness-recorded', 'local-derived']);
const SafeHttpsUrlSchema = Schema.String.check(
  Schema.makeFilter((value: string) => safeHttpsUrl(value) !== null, { expected: 'a bounded HTTPS URL' }),
);

const SessionVcsRepositorySchema = Schema.Struct({
  host: BoundedTextSchema.check(Schema.isPattern(SAFE_HOST_PATTERN)),
  ownerPath: BoundedTextSchema,
  provenance: ProvenanceSchema,
  webUrl: Schema.NullOr(SafeHttpsUrlSchema),
});

const SessionVcsBranchSchema = Schema.Struct({
  firstObservedAt: NullableTimestampSchema,
  lastObservedAt: NullableTimestampSchema,
  name: BoundedTextSchema,
  provenance: ProvenanceSchema,
  webUrl: Schema.NullOr(SafeHttpsUrlSchema),
}).check(
  Schema.makeFilter(
    (branch) =>
      branch.firstObservedAt === null ||
      branch.lastObservedAt === null ||
      Date.parse(branch.lastObservedAt) >= Date.parse(branch.firstObservedAt),
    { expected: 'a branch that does not end before it starts' },
  ),
);

const SessionVcsCommitSchema = Schema.Struct({
  hash: Schema.String.check(Schema.isPattern(COMMIT_PATTERN), Schema.isMaxLength(MAX_SESSION_VCS_COMMIT_LENGTH)),
  observedAt: NullableTimestampSchema,
  provenance: ProvenanceSchema,
  webUrl: Schema.NullOr(SafeHttpsUrlSchema),
});

const SessionVcsPullRequestSchema = Schema.Struct({
  number: Schema.NullOr(
    Schema.Number.check(
      Schema.makeFilter((value: number) => Number.isSafeInteger(value) && value > 0, {
        expected: 'a positive safe integer',
      }),
    ),
  ),
  observedAt: NullableTimestampSchema,
  provenance: Schema.optional(Schema.Literal('session-pr-link')),
  repository: Schema.NullOr(BoundedTextSchema),
  url: SafeHttpsUrlSchema,
});

type PullRequestOrder = Pick<SessionVcsPullRequest, 'observedAt' | 'url'>;

const comparePullRequests = (left: PullRequestOrder, right: PullRequestOrder): number =>
  (left.observedAt ?? '').localeCompare(right.observedAt ?? '') || left.url.localeCompare(right.url);

const decodePullRequest = decodeOwned(SessionVcsPullRequestSchema);

/**
 * At most the item budget, each URL once, in chronological order (then by URL), as the context stores them.
 * A declared array rather than `Schema.Array`, whose reading of holes differs from what the context has
 * always accepted: the checks skip holes, so one hole after the last pull request is accepted (and kept).
 */
const isPullRequestList = (value: unknown): value is readonly SessionVcsPullRequest[] => {
  if (!Array.isArray(value) || value.length > MAX_SESSION_VCS_PULL_REQUESTS) {
    return false;
  }
  const present = value.filter((_, index) => Object.hasOwn(value, index));
  const holes = value.length - present.length;
  if (holes > 1 || (holes === 1 && Object.hasOwn(value, value.length - 1))) {
    return false;
  }
  if (!present.every((pullRequest) => Result.isSuccess(decodePullRequest(pullRequest)))) {
    return false;
  }
  const accepted = present as SessionVcsPullRequest[];
  return (
    new Set(accepted.map(({ url }) => url)).size === accepted.length &&
    accepted.every(
      (pullRequest, index) =>
        index === 0 || comparePullRequests(accepted[index - 1] as PullRequestOrder, pullRequest) <= 0,
    )
  );
};

const SessionVcsPullRequestListSchema = Schema.declare(isPullRequestList, {
  expected: 'a bounded list of unique, chronologically ordered pull requests',
});

const contextBytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).byteLength;

interface SessionVcsContextInput {
  readonly branches: readonly SessionVcsBranchSpan[];
  readonly headCommit: SessionVcsCommit | null;
  readonly partial: boolean;
  readonly pullRequests: readonly SessionVcsPullRequest[];
  readonly repository: SessionVcsRepository | null;
}

/** The context as the parser returns it: new records with canonical URLs, the pull requests as given. */
const buildSessionVcsContext = (value: SessionVcsContextInput): SessionVcsContext => ({
  branches: value.branches.map((branch) => ({
    firstObservedAt: branch.firstObservedAt,
    lastObservedAt: branch.lastObservedAt,
    name: branch.name,
    provenance: branch.provenance,
    webUrl: branch.webUrl === null ? null : safeHttpsUrl(branch.webUrl),
  })),
  headCommit:
    value.headCommit === null
      ? null
      : {
          hash: value.headCommit.hash,
          observedAt: value.headCommit.observedAt,
          provenance: value.headCommit.provenance,
          webUrl: value.headCommit.webUrl === null ? null : safeHttpsUrl(value.headCommit.webUrl),
        },
  partial: value.partial,
  pullRequests: value.pullRequests.map((pullRequest) => pullRequest),
  repository:
    value.repository === null
      ? null
      : {
          host: value.repository.host,
          ownerPath: value.repository.ownerPath,
          provenance: value.repository.provenance,
          webUrl: value.repository.webUrl === null ? null : safeHttpsUrl(value.repository.webUrl),
        },
});

/** Whether the URLs and branch order of a structurally valid context agree with its repository. */
const isConsistentSessionVcsContext = (context: SessionVcsContext): boolean => {
  const { branches, headCommit, partial, repository } = context;
  if (repository && repository.webUrl !== repositoryWebUrl(repository.host, repository.ownerPath)) {
    return false;
  }
  const branchUrlsMatch = branches.every((branch) => {
    const expectedWebUrl = repository ? sessionVcsBranchUrl(repository, branch.name) : null;
    return branch.webUrl === expectedWebUrl || (partial && branch.webUrl === null);
  });
  const branchesOrdered = branches.every((current, index) => {
    const previous = branches[index - 1];
    return (
      previous === undefined ||
      previous.firstObservedAt === null ||
      current.firstObservedAt === null ||
      current.firstObservedAt.localeCompare(previous.firstObservedAt) >= 0
    );
  });
  const commitUrlMatches =
    headCommit === null || headCommit.webUrl === (repository ? sessionVcsCommitUrl(repository, headCommit.hash) : null);
  return branchUrlsMatch && branchesOrdered && commitUrlMatches;
};

/**
 * A session's source-control context (unknown keys refused at every level), within its byte and item
 * budgets, with URLs that agree with its repository. Request-independent: stored usage rows carry it.
 */
export const SessionVcsContextSchema = Schema.Struct({
  branches: Schema.Array(SessionVcsBranchSchema).check(Schema.isMaxLength(MAX_SESSION_VCS_BRANCHES)),
  headCommit: Schema.NullOr(SessionVcsCommitSchema),
  partial: Schema.Boolean,
  pullRequests: SessionVcsPullRequestListSchema,
  repository: Schema.NullOr(SessionVcsRepositorySchema),
}).check(
  Schema.makeFilter((context) => contextBytes(context) <= MAX_SESSION_VCS_CONTEXT_BYTES, {
    expected: `a context of at most ${MAX_SESSION_VCS_CONTEXT_BYTES} bytes`,
  }),
  Schema.makeFilter((context) => isConsistentSessionVcsContext(buildSessionVcsContext(context)), {
    expected: 'a context whose URLs and branch order agree with its repository',
  }),
);

const decodeSessionVcsContext = decodeOwned(SessionVcsContextSchema);

// ---------------------------------------------------------------------------------------------------
// Refusal messages, in the order the checks have always run. They only pick the message of an input the
// schemas refused; the fallback (never reached while the two agree) names the first schema issue.
// ---------------------------------------------------------------------------------------------------

const refuseRepository = (value: unknown): SessionVcsRepository => {
  if (!isRecord(value)) {
    throw new Error('Session VCS repository is invalid');
  }
  const { host, ownerPath, provenance, webUrl } = value;
  const normalizedWebUrl = webUrl === null ? null : safeHttpsUrl(webUrl);
  if (
    !(
      hasOnlyKeys(value, REPOSITORY_KEYS) &&
      isBoundedText(host) &&
      SAFE_HOST_PATTERN.test(host) &&
      isBoundedText(ownerPath) &&
      isProvenance(provenance)
    ) ||
    (webUrl !== null && normalizedWebUrl === null)
  ) {
    throw new Error('Session VCS repository is invalid');
  }
  return { host, ownerPath, provenance, webUrl: normalizedWebUrl };
};

const refuseBranch = (value: unknown): SessionVcsBranchSpan => {
  if (!isRecord(value)) {
    throw new Error('Session VCS branch is invalid');
  }
  const { firstObservedAt, lastObservedAt, name, provenance, webUrl } = value;
  const normalizedWebUrl = webUrl === null ? null : safeHttpsUrl(webUrl);
  if (
    !(
      hasOnlyKeys(value, BRANCH_KEYS) &&
      isNullableTimestamp(firstObservedAt) &&
      isNullableTimestamp(lastObservedAt) &&
      isBoundedText(name) &&
      isProvenance(provenance)
    ) ||
    (webUrl !== null && normalizedWebUrl === null) ||
    (firstObservedAt !== null && lastObservedAt !== null && Date.parse(lastObservedAt) < Date.parse(firstObservedAt))
  ) {
    throw new Error('Session VCS branch is invalid');
  }
  return { firstObservedAt, lastObservedAt, name, provenance, webUrl: normalizedWebUrl };
};

const refuseCommit = (value: unknown): SessionVcsCommit => {
  if (!isRecord(value)) {
    throw new Error('Session VCS commit is invalid');
  }
  const { hash, observedAt, provenance, webUrl } = value;
  const normalizedWebUrl = webUrl === null ? null : safeHttpsUrl(webUrl);
  if (
    !hasOnlyKeys(value, COMMIT_KEYS) ||
    typeof hash !== 'string' ||
    !COMMIT_PATTERN.test(hash) ||
    hash.length > MAX_SESSION_VCS_COMMIT_LENGTH ||
    !isNullableTimestamp(observedAt) ||
    !isProvenance(provenance) ||
    (webUrl !== null && normalizedWebUrl === null)
  ) {
    throw new Error('Session VCS commit is invalid');
  }
  return { hash, observedAt, provenance, webUrl: normalizedWebUrl };
};

const refuseContextStructure = (value: Record<string, unknown>): void => {
  if (
    !Array.isArray(value.branches) ||
    value.branches.length > MAX_SESSION_VCS_BRANCHES ||
    !Array.isArray(value.pullRequests) ||
    value.pullRequests.length > MAX_SESSION_VCS_PULL_REQUESTS ||
    typeof value.partial !== 'boolean'
  ) {
    throw new Error('Session VCS context exceeds its item budget');
  }
};

const refusePullRequests = (value: readonly unknown[]): SessionVcsPullRequest[] => {
  const pullRequests = value.map((pullRequest) => {
    if (!isPullRequest(pullRequest)) {
      throw new Error('Session VCS pull request is invalid');
    }
    return pullRequest;
  });
  if (new Set(pullRequests.map(({ url }) => url)).size !== pullRequests.length) {
    throw new Error('Session VCS pull requests must be unique');
  }
  const sortedPullRequests = [...pullRequests].sort(comparePullRequests);
  if (pullRequests.some((pullRequest, index) => pullRequest !== sortedPullRequests[index])) {
    throw new Error('Session VCS pull requests must be chronologically ordered');
  }
  return pullRequests;
};

const refuseBranchUrlsAndOrder = (
  branches: readonly SessionVcsBranchSpan[],
  repository: SessionVcsRepository | null,
  partial: boolean,
): void => {
  for (const branch of branches) {
    const expectedWebUrl = repository ? sessionVcsBranchUrl(repository, branch.name) : null;
    const safelyOmittedPartialUrl = partial && branch.webUrl === null;
    if (branch.webUrl !== expectedWebUrl && !safelyOmittedPartialUrl) {
      throw new Error('Session VCS branch URL does not match its repository');
    }
  }
  for (let index = 1; index < branches.length; index += 1) {
    const previous = branches.at(index - 1);
    const current = branches.at(index);
    if (!(previous && current)) {
      throw new Error('Session VCS branches are invalid');
    }
    if (
      previous.firstObservedAt !== null &&
      current.firstObservedAt !== null &&
      current.firstObservedAt.localeCompare(previous.firstObservedAt) < 0
    ) {
      throw new Error('Session VCS branches must be chronologically ordered');
    }
  }
};

const refuseSessionVcsContext = (value: unknown, fallback: string): never => {
  if (!(isRecord(value) && hasOnlyKeys(value, CONTEXT_KEYS))) {
    throw new Error('Session VCS context is invalid');
  }
  if (contextBytes(value) > MAX_SESSION_VCS_CONTEXT_BYTES) {
    throw new Error('Session VCS context exceeds its byte budget');
  }
  refuseContextStructure(value);
  const branches = (value.branches as unknown[]).map(refuseBranch);
  refusePullRequests(value.pullRequests as unknown[]);
  const repository = value.repository === null ? null : refuseRepository(value.repository);
  if (repository && repository.webUrl !== repositoryWebUrl(repository.host, repository.ownerPath)) {
    throw new Error('Session VCS repository URL does not match its forge');
  }
  refuseBranchUrlsAndOrder(branches, repository, value.partial as boolean);
  const headCommit = value.headCommit === null ? null : refuseCommit(value.headCommit);
  if (headCommit && headCommit.webUrl !== (repository ? sessionVcsCommitUrl(repository, headCommit.hash) : null)) {
    throw new Error('Session VCS commit URL does not match its repository');
  }
  throw new Error(fallback);
};

export const parseSessionVcsContext = (value: unknown): SessionVcsContext => {
  const decoded = decodeSessionVcsContext(value);
  if (Result.isFailure(decoded)) {
    return refuseSessionVcsContext(value, boundaryFailureMessage('Session VCS context is invalid', decoded.failure));
  }
  // The accepted input itself, not the decoded copy: pull requests are returned as given.
  return buildSessionVcsContext(value as SessionVcsContextInput);
};

/** A request to resolve the pull requests of one session row. Exported for the web contract's input schema. */
export const SessionVcsResolveRequestSchema = Schema.Struct({
  revision: Schema.declare((value: unknown): value is string => isServedRevision(value), {
    expected: 'a canonical opaque identifier',
  }),
  rowId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
});

const decodeSessionVcsResolveRequest = decodeOwned(SessionVcsResolveRequestSchema);

const refuseSessionVcsResolveRequest = (value: unknown, fallback: string): never => {
  if (!(isRecord(value) && hasOnlyKeys(value, RESOLVE_REQUEST_KEYS))) {
    throw new Error('Session VCS resolve request is invalid');
  }
  if (typeof value.rowId !== 'string' || value.rowId.length === 0 || value.rowId.length > 512) {
    throw new Error('Session VCS resolve request identity is invalid');
  }
  parseServedRevision(value.revision, 'Session VCS revision');
  throw new Error(fallback);
};

export const parseSessionVcsResolveRequest = (value: unknown): SessionVcsResolveRequest => {
  const decoded = decodeSessionVcsResolveRequest(value);
  if (Result.isFailure(decoded)) {
    return refuseSessionVcsResolveRequest(
      value,
      boundaryFailureMessage('Session VCS resolve request is invalid', decoded.failure),
    );
  }
  return { revision: decoded.success.revision, rowId: decoded.success.rowId };
};

const resolveUnavailableReasons = [
  'not-local',
  'provenance-unavailable',
  'resolver-unavailable',
  'repository-unsupported',
  'not-found',
  'timed-out',
] as const satisfies readonly SessionVcsResolveUnavailableReason[];

const isResolveUnavailableReason = (value: unknown): value is SessionVcsResolveUnavailableReason =>
  resolveUnavailableReasons.some((reason) => reason === value);

/** The pull requests of an available response, judged as the only content of an otherwise empty context. */
const pullRequestContext = (pullRequests: readonly unknown[]) => ({
  branches: [],
  headCommit: null,
  partial: false,
  pullRequests,
  repository: null,
});

const SessionVcsResolveResponseInputSchema = Schema.Union([
  Schema.Struct({ reason: Schema.Literals(resolveUnavailableReasons), status: Schema.Literal('unavailable') }),
  Schema.Struct({
    pullRequests: SessionVcsPullRequestListSchema.check(
      Schema.makeFilter(
        (pullRequests) => contextBytes(pullRequestContext(pullRequests)) <= MAX_SESSION_VCS_CONTEXT_BYTES,
        { expected: `pull requests of at most ${MAX_SESSION_VCS_CONTEXT_BYTES} bytes` },
      ),
    ),
    repositoryUrl: SafeHttpsUrlSchema,
    status: Schema.Literal('available'),
  }),
]);

type SessionVcsResolveResponseInput = (typeof SessionVcsResolveResponseInputSchema)['Type'];

const decodeSessionVcsResolveResponse = decodeOwned(SessionVcsResolveResponseInputSchema);

/** The response as the parser returns it: the pull requests as given, the repository URL canonical. */
const buildSessionVcsResolveResponse = (response: SessionVcsResolveResponseInput): SessionVcsResolveResponse =>
  response.status === 'unavailable'
    ? { reason: response.reason, status: 'unavailable' }
    : {
        pullRequests: response.pullRequests.map((pullRequest) => pullRequest),
        repositoryUrl: safeHttpsUrl(response.repositoryUrl) as string,
        status: 'available',
      };

/**
 * A resolve response as `parseSessionVcsResolveResponse` returns it: decided by the same schema, built
 * by the same function. Exported for the web contract's output schema.
 */
export const SessionVcsResolveResponseSchema = SessionVcsResolveResponseInputSchema.pipe(
  Schema.decode(
    SchemaTransformation.transform<SessionVcsResolveResponseInput, SessionVcsResolveResponseInput>({
      decode: (response) => buildSessionVcsResolveResponse(response),
      encode: (response) => response,
    }),
  ),
);

const refuseSessionVcsResolveResponse = (value: unknown, fallback: string): never => {
  if (!isRecord(value)) {
    throw new Error('Session VCS resolve response is invalid');
  }
  if (value.status === 'unavailable') {
    if (!(hasOnlyKeys(value, RESOLVE_RESPONSE_UNAVAILABLE_KEYS) && isResolveUnavailableReason(value.reason))) {
      throw new Error('Session VCS unavailable response is invalid');
    }
    throw new Error(fallback);
  }
  if (
    value.status !== 'available' ||
    !hasOnlyKeys(value, RESOLVE_RESPONSE_AVAILABLE_KEYS) ||
    safeHttpsUrl(value.repositoryUrl) === null ||
    !Array.isArray(value.pullRequests)
  ) {
    throw new Error('Session VCS available response is invalid');
  }
  parseSessionVcsContext(pullRequestContext(value.pullRequests));
  throw new Error(fallback);
};

export const parseSessionVcsResolveResponse = (value: unknown): SessionVcsResolveResponse => {
  const decoded = decodeSessionVcsResolveResponse(value);
  if (Result.isFailure(decoded)) {
    return refuseSessionVcsResolveResponse(
      value,
      boundaryFailureMessage('Session VCS resolve response is invalid', decoded.failure),
    );
  }
  return buildSessionVcsResolveResponse(value as SessionVcsResolveResponseInput);
};

/** Whether a value is a valid source-control context: the same answer as `parseSessionVcsContext` accepting it. */
export const isSessionVcsContext = (value: unknown): value is SessionVcsContext =>
  Result.isSuccess(decodeSessionVcsContext(value));
