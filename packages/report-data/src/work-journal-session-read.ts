import { harnessDisplayLabel } from '@ai-usage/report-core/harness-metadata';
import { combineApiPriceMeasurements } from '@ai-usage/report-core/provenance';
import type { SerializedUsageRow } from '@ai-usage/report-core/report-data';
import { usageRowApiPriceMeasurement } from '@ai-usage/report-core/usage-row';
import type { ClaudeDesktopSessionObservation, PullRequestObservation } from '@ai-usage/report-core/work-attention';
import {
  WORK_JOURNAL_SESSION_BOUNDS,
  type WorkJournalSessionBranch,
  type WorkJournalSessionCard,
  type WorkJournalSessionLaunch,
  type WorkJournalSessionPeer,
  type WorkJournalSessionPullRequest,
  type WorkJournalSessionPullRequestState,
  type WorkJournalSessionPullRequestTie,
  type WorkJournalSessionReport,
  type WorkJournalSessionReviewDecision,
  type WorkJournalSessionVolume,
} from '@ai-usage/report-core/work-journal-session';
import { SHARED_BRANCH_NAMES } from '@ai-usage/report-core/work-thread';
import {
  type LatestPullRequestObservations,
  queryLatestPullRequestObservations,
  querySessionRowsBySourceSessionIds,
  queryUsageLocalMachine,
  queryWorkJournalBranchPeers,
  queryWorkJournalBranchPullRequests,
  queryWorkJournalDesktopSessions,
  queryWorkJournalServedSession,
  UsageStoreError,
  type WorkJournalBranchPeer,
  type WorkJournalDesktopSessions,
  type WorkJournalPullRequestIdentity,
  type WorkJournalServedSession,
  withUsageStoreReadSnapshot,
} from '@ai-usage/usage-store/reader';
import { Effect } from 'effect';

/**
 * The Work Journal session card (ADR 0120): what the usage store already holds about one Claude CLI session, read
 * on one store snapshot. The store reads are in `@ai-usage/usage-store`; this module checks the input, runs them in
 * order (the branches the served row recorded decide which peers and pull requests are read) and assembles the
 * card with `assembleWorkJournalSessionCard`, which is pure.
 */

const {
  maxBranches,
  maxCliSessionId,
  maxDirectory,
  maxLaunched,
  maxName,
  maxPeersPerBranch,
  maxPullRequests,
  maxSubAgentRows,
  maxTitle,
  maxUrl,
} = WORK_JOURNAL_SESSION_BOUNDS;

const CLI_SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const PULL_REQUEST_PATH = /^\/([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?\/[A-Za-z0-9._-]+)\/pull\/(\d{1,9})$/u;
const WRITTEN_BRANCH_SEPARATOR = '\u0000';

export interface QueryWorkJournalSessionCardInput {
  /** The transcript's file stem. */
  readonly cliSessionId: string;
  readonly dbPath: string;
  /** The machine whose sessions are read; the store's local machine when absent. */
  readonly machineId?: string;
}

/** Why a CLI session id is refused, or `null` when it is accepted. */
const workJournalCliSessionIdProblem = (cliSessionId: string): string | null => {
  if (cliSessionId.length === 0 || cliSessionId.length > maxCliSessionId) {
    return `The CLI session id must hold 1 to ${maxCliSessionId} characters`;
  }
  if (!CLI_SESSION_ID_PATTERN.test(cliSessionId)) {
    return 'The CLI session id holds a character a transcript file stem does not';
  }
  return null;
};

// ---------------------------------------------------------------------------------------------------------------
// Pure assembly
// ---------------------------------------------------------------------------------------------------------------

export interface WorkJournalSessionCardSources {
  readonly cliSessionId: string;
  readonly desktop: WorkJournalDesktopSessions;
  /** Peers per non-shared listed branch, with their served row resolved when they have one. */
  readonly peers: readonly {
    readonly name: string;
    readonly peerCount: number;
    readonly peers: readonly WorkJournalSessionPeer[];
  }[];
  /** The latest observations of every pull request the read asked about, by the session or by a branch head. */
  readonly pullRequests: LatestPullRequestObservations['items'];
  readonly served: WorkJournalServedSession;
}

interface ListedBranch {
  readonly first: string | null;
  readonly last: string | null;
  readonly name: string;
  readonly order: number;
}

interface WorkJournalListedBranches {
  readonly branches: readonly ListedBranch[];
  readonly omitted: number;
  readonly partial: boolean;
  readonly repository: { readonly host: string; readonly ownerPath: string } | null;
}

const truncated = (value: string | null, maximum: number): string | null => {
  if (value === null) {
    return null;
  }
  return value.slice(0, maximum);
};

/** A value kept whole or not at all: a cut path or URL would point somewhere else. */
const withinBound = (value: string | null, maximum: number): string | null => {
  if (value === null || value.length > maximum) {
    return null;
  }
  return value;
};

const httpsUrl = (value: string | null): string | null => {
  const bounded = withinBound(value, maxUrl);
  if (bounded === null || !URL.canParse(bounded) || new URL(bounded).protocol !== 'https:') {
    return null;
  }
  return bounded;
};

const laterInstant = (left: string | null, right: string | null): string | null => {
  if (left === null || (right !== null && right > left)) {
    return right;
  }
  return left;
};

const earlierInstant = (left: string | null, right: string | null): string | null => {
  if (left === null || (right !== null && right < left)) {
    return right;
  }
  return left;
};

/** Most recently seen first (unseen last), then the later recorded first. */
const compareListed = (left: ListedBranch, right: ListedBranch): number => {
  if (left.last !== right.last) {
    if (left.last === null) {
      return 1;
    }
    if (right.last === null) {
      return -1;
    }
    return right.last.localeCompare(left.last);
  }
  return right.order - left.order;
};

/** The branches the served row recorded (`source.vcs`), one per name, the most recently seen first, bounded. */
const workJournalListedBranches = (row: SerializedUsageRow | null): WorkJournalListedBranches => {
  const vcs = row?.source?.vcs;
  if (vcs === undefined) {
    return { branches: [], omitted: 0, partial: false, repository: null };
  }
  const byName = new Map<string, ListedBranch>();
  for (const [order, span] of vcs.branches.entries()) {
    const known = byName.get(span.name);
    byName.set(span.name, {
      first: earlierInstant(known?.first ?? null, span.firstObservedAt),
      last: laterInstant(known?.last ?? null, span.lastObservedAt),
      name: span.name,
      order,
    });
  }
  const sorted = [...byName.values()].sort(compareListed);
  return {
    branches: sorted.slice(0, maxBranches),
    omitted: Math.max(0, sorted.length - maxBranches),
    partial: vcs.partial,
    repository: vcs.repository === null ? null : { host: vcs.repository.host, ownerPath: vcs.repository.ownerPath },
  };
};

const sumVolume = (rows: readonly SerializedUsageRow[]): WorkJournalSessionVolume => {
  const tokens = { cacheRead: 0, cacheWrite: 0, input: 0, output: 0 };
  let calls = 0;
  for (const row of rows) {
    tokens.cacheRead += row.tokCr;
    tokens.cacheWrite += row.tokCw;
    tokens.input += row.tokIn;
    tokens.output += row.tokOut;
    calls += row.calls;
  }
  return { apiValue: combineApiPriceMeasurements(rows.map(usageRowApiPriceMeasurement)), calls, tokens };
};

const reportOf = (served: WorkJournalServedSession): WorkJournalSessionReport | null => {
  if (served.own === null) {
    return null;
  }
  const { row, rowId } = served.own;
  return {
    endedAt: row.endDate,
    own: sumVolume([row]),
    rowId,
    startedAt: row.date,
    subAgents: {
      count: Math.max(served.subAgentCount, served.subAgentRows.length),
      measured: served.subAgentRows.length,
      volume: sumVolume(served.subAgentRows),
    },
    turns: row.turns,
  };
};

/** `writtenBranches` entries the Desktop registry stores as `<directory>\0<branch>`: branch → directory. */
const writtenDirectories = (session: ClaudeDesktopSessionObservation | null): ReadonlyMap<string, string> => {
  const directories = new Map<string, string>();
  for (const entry of session?.writtenBranches ?? []) {
    const separator = entry.indexOf(WRITTEN_BRANCH_SEPARATOR);
    const directory = entry.slice(0, separator);
    const branch = entry.slice(separator + 1);
    if (separator > 0 && branch.length > 0 && !directories.has(branch)) {
      directories.set(branch, directory);
    }
  }
  return directories;
};

// Pull requests ------------------------------------------------------------------------------------------------

interface PullRequestSeed extends WorkJournalPullRequestIdentity {
  readonly headRef: string | null;
  readonly url: string | null;
}

const pullRequestKey = (identity: WorkJournalPullRequestIdentity): string =>
  JSON.stringify([identity.host.toLowerCase(), identity.repository.toLowerCase(), identity.number]);

/** `https://host/owner/name/pull/N` and nothing else: the identity of a pull request the transcript linked. */
const pullRequestFromUrl = (url: string): PullRequestSeed | null => {
  if (!URL.canParse(url)) {
    return null;
  }
  const parsed = new URL(url);
  const match = PULL_REQUEST_PATH.exec(parsed.pathname);
  if (parsed.protocol !== 'https:' || parsed.search !== '' || parsed.hash !== '' || match === null) {
    return null;
  }
  const number = Number(match[2]);
  if (!(Number.isSafeInteger(number) && number > 0 && match[1] !== undefined)) {
    return null;
  }
  return { headRef: null, host: parsed.hostname.toLowerCase(), number, repository: match[1], url };
};

/**
 * The pull requests the session recorded: the transcript's `pr-link` records kept on the served row, then the
 * Desktop registry's declared pull requests; one per identity, the first keeping its place.
 */
const workJournalSessionPullRequests = (
  row: SerializedUsageRow | null,
  session: ClaudeDesktopSessionObservation | null,
): readonly PullRequestSeed[] => {
  const seeds = new Map<string, PullRequestSeed>();
  const add = (seed: PullRequestSeed) => {
    const key = pullRequestKey(seed);
    const known = seeds.get(key);
    seeds.set(key, {
      ...(known ?? seed),
      headRef: known?.headRef ?? seed.headRef,
      url: known?.url ?? seed.url,
    });
  };
  for (const linked of row?.source?.vcs?.pullRequests ?? []) {
    const seed = pullRequestFromUrl(linked.url);
    if (seed !== null) {
      add(seed);
    }
  }
  for (const declared of session?.declaredPullRequests ?? []) {
    add({
      headRef: declared.branch,
      host: declared.host,
      number: declared.number,
      repository: declared.repository,
      url: declared.url,
    });
  }
  return [...seeds.values()];
};

const PULL_REQUEST_STATES: Readonly<Record<string, WorkJournalSessionPullRequestState>> = {
  CLOSED: 'closed',
  MERGED: 'merged',
  OPEN: 'open',
};
const REVIEW_DECISIONS: Readonly<Record<string, WorkJournalSessionReviewDecision>> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes-requested',
  REVIEW_REQUIRED: 'review-required',
};

const stateOf = (observed: PullRequestObservation | null): WorkJournalSessionPullRequestState | null => {
  if (observed?.state == null) {
    return null;
  }
  return PULL_REQUEST_STATES[observed.state] ?? null;
};

const reviewDecisionOf = (observed: PullRequestObservation | null): WorkJournalSessionReviewDecision | null => {
  if (observed?.reviewDecision == null) {
    return null;
  }
  return REVIEW_DECISIONS[observed.reviewDecision] ?? null;
};

interface PlacedPullRequest {
  readonly headRef: string | null;
  readonly pullRequest: WorkJournalSessionPullRequest;
}

type LatestPullRequest = LatestPullRequestObservations['items'][number];

const placedPullRequest = (
  tie: WorkJournalSessionPullRequestTie,
  seed: PullRequestSeed,
  latest: LatestPullRequest | undefined,
): PlacedPullRequest => {
  const observed = latest?.latestObserved ?? null;
  return {
    headRef: observed?.headRef ?? latest?.latest.headRef ?? seed.headRef,
    pullRequest: {
      checks: observed?.checksRollup ?? null,
      draft: observed?.draft ?? null,
      number: seed.number,
      observedAt: observed?.observedAt ?? null,
      repository: observed?.repository ?? seed.repository,
      reviewDecision: reviewDecisionOf(observed),
      state: stateOf(observed),
      tie,
      title: truncated(observed?.title ?? null, maxTitle),
      unresolvedReviewThreads: observed?.unresolvedReviewThreads ?? null,
      url: httpsUrl(observed?.url ?? seed.url),
    },
  };
};

/** The session's own first, then the most recently observed, then the highest number. */
const comparePlaced = (left: PlacedPullRequest, right: PlacedPullRequest): number => {
  if (left.pullRequest.tie !== right.pullRequest.tie) {
    if (left.pullRequest.tie === 'session') {
      return -1;
    }
    return 1;
  }
  const leftAt = left.pullRequest.observedAt ?? '';
  const rightAt = right.pullRequest.observedAt ?? '';
  if (leftAt !== rightAt) {
    return rightAt.localeCompare(leftAt);
  }
  return right.pullRequest.number - left.pullRequest.number;
};

/**
 * Every pull request of the card, bounded: the session's (tie `session`), then the observed ones whose head is
 * one of the card's own branches in the card's repository (tie `branch`).
 */
const cardPullRequests = (
  sources: WorkJournalSessionCardSources,
  listed: WorkJournalListedBranches,
): readonly PlacedPullRequest[] => {
  const latestByKey = new Map(sources.pullRequests.map((item) => [pullRequestKey(item.latest), item]));
  const placed: PlacedPullRequest[] = [];
  const seen = new Set<string>();
  for (const seed of workJournalSessionPullRequests(sources.served.own?.row ?? null, sources.desktop.session)) {
    seen.add(pullRequestKey(seed));
    placed.push(placedPullRequest('session', seed, latestByKey.get(pullRequestKey(seed))));
  }
  const ownBranches = new Set(
    listed.branches.filter(({ name }) => !SHARED_BRANCH_NAMES.has(name)).map(({ name }) => name),
  );
  const repository = listed.repository?.ownerPath.toLowerCase();
  for (const [key, item] of latestByKey) {
    const headRef = item.latestObserved?.headRef ?? item.latest.headRef;
    if (
      !seen.has(key) &&
      headRef !== null &&
      ownBranches.has(headRef) &&
      item.latest.repository.toLowerCase() === repository
    ) {
      const { host, number, repository: name } = item.latest;
      placed.push(placedPullRequest('branch', { headRef, host, number, repository: name, url: null }, item));
    }
  }
  // One line per `owner/name#N`: the card names a pull request by repository and number, not by host,
  // so the same one reached through two host spellings is listed once, the session's own first.
  const named = new Set<string>();
  return placed
    .sort(comparePlaced)
    .filter(({ pullRequest }) => {
      const name = `${pullRequest.repository.toLowerCase()}#${pullRequest.number}`;
      if (named.has(name)) {
        return false;
      }
      named.add(name);
      return true;
    })
    .slice(0, maxPullRequests);
};

// Card ----------------------------------------------------------------------------------------------------------

const launchOf = (session: ClaudeDesktopSessionObservation): WorkJournalSessionLaunch => ({
  cliSessionId: session.cliSessionId,
  createdAt: session.createdAt,
  lastActivityAt: session.lastActivityAt,
  title: truncated(session.title, maxTitle),
});

const launchedFromOf = (desktop: WorkJournalDesktopSessions): WorkJournalSessionLaunch | null => {
  const spawnedFrom = desktop.session?.spawnedFrom ?? null;
  if (spawnedFrom === null) {
    return null;
  }
  if (desktop.launchedFrom !== null) {
    return launchOf(desktop.launchedFrom);
  }
  // The origin is named but not stored (or its row was refused): only what the spawn record says of it.
  return { cliSessionId: null, createdAt: null, lastActivityAt: null, title: truncated(spawnedFrom.title, maxTitle) };
};

const branchesOf = (
  sources: WorkJournalSessionCardSources,
  listed: WorkJournalListedBranches,
  pullRequests: readonly PlacedPullRequest[],
): readonly WorkJournalSessionBranch[] => {
  const directories = writtenDirectories(sources.desktop.session);
  const peersByName = new Map(sources.peers.map((entry) => [entry.name, entry]));
  return listed.branches.map((branch): WorkJournalSessionBranch => {
    const shared = SHARED_BRANCH_NAMES.has(branch.name);
    const peers = shared ? undefined : peersByName.get(branch.name);
    return {
      directory: withinBound(directories.get(branch.name) ?? null, maxDirectory),
      firstSeenAt: branch.first,
      lastSeenAt: branch.last,
      name: branch.name.slice(0, maxName),
      peerCount: peers?.peerCount ?? 0,
      peers: (peers?.peers ?? []).slice(0, maxPeersPerBranch),
      pullRequests: pullRequests.filter((placed) => placed.headRef === branch.name).map((placed) => placed.pullRequest),
      shared,
    };
  });
};

/** The card from what the reads returned. Pure: every bound of `WORK_JOURNAL_SESSION_BOUNDS` is applied here. */
export const assembleWorkJournalSessionCard = (sources: WorkJournalSessionCardSources): WorkJournalSessionCard => {
  const listed = workJournalListedBranches(sources.served.own?.row ?? null);
  const listedNames = new Set(listed.branches.map(({ name }) => name));
  const repository = listed.repository?.ownerPath.toLowerCase() ?? null;
  const placed = cardPullRequests(sources, listed);
  const underBranch = (entry: PlacedPullRequest): boolean =>
    entry.headRef !== null &&
    listedNames.has(entry.headRef) &&
    entry.pullRequest.repository.toLowerCase() === repository;
  const launched = sources.desktop.launched.slice(0, maxLaunched).map(launchOf);
  return {
    branches: branchesOf(sources, listed, placed.filter(underBranch)),
    branchesPartial: listed.partial,
    cliSessionId: sources.cliSessionId,
    desktopRefused: sources.desktop.skipped,
    launched,
    launchedCount: Math.max(sources.desktop.launchedCount, launched.length),
    launchedFrom: launchedFromOf(sources.desktop),
    omittedBranches: listed.omitted,
    pullRequests: placed.filter((entry) => !underBranch(entry)).map((entry) => entry.pullRequest),
    repository: listed.repository?.ownerPath ?? null,
    report: reportOf(sources.served),
    reportGeneratedAt: sources.served.generatedAt,
  };
};

// ---------------------------------------------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------------------------------------------

const invalidInput = (dbPath: string, message: string): UsageStoreError =>
  new UsageStoreError({
    message: `queryWorkJournalSessionCard ${dbPath}: ${message}`,
    operation: 'queryWorkJournalSessionCard',
    reason: 'invalid-input',
  });

const peerKey = (harnessKey: string, sessionId: string): string => JSON.stringify([harnessKey, sessionId]);

/** The served row of each peer in the current revision, one bounded join per harness. */
const peerRowIds = (
  dbPath: string,
  machineId: string,
  peers: readonly WorkJournalBranchPeer[],
): Effect.Effect<ReadonlyMap<string, string>, UsageStoreError> => {
  const idsByHarness = new Map<string, Set<string>>();
  for (const peer of peers) {
    const ids = idsByHarness.get(peer.harnessKey) ?? new Set<string>();
    ids.add(peer.sessionId);
    idsByHarness.set(peer.harnessKey, ids);
  }
  return Effect.map(
    Effect.forEach([...idsByHarness], ([harnessKey, ids]) =>
      Effect.map(
        querySessionRowsBySourceSessionIds({ dbPath, harnessKey, machineId, sourceSessionIds: [...ids] }),
        (joined) => joined.rows.map((row) => [peerKey(harnessKey, row.sourceSessionId), row.rowId] as const),
      ),
    ),
    (entries) => new Map(entries.flat()),
  );
};

const readBranchPeers = (
  input: QueryWorkJournalSessionCardInput,
  machineId: string,
  listed: WorkJournalListedBranches,
): Effect.Effect<WorkJournalSessionCardSources['peers'], UsageStoreError> =>
  Effect.gen(function* () {
    const names = listed.branches.filter(({ name }) => !SHARED_BRANCH_NAMES.has(name)).map(({ name }) => name);
    if (listed.repository === null || names.length === 0) {
      return [];
    }
    const branches = yield* queryWorkJournalBranchPeers({
      branchNames: names,
      cliSessionId: input.cliSessionId,
      dbPath: input.dbPath,
      machineId,
      perBranch: maxPeersPerBranch,
      repository: listed.repository,
    });
    const rowIds = yield* peerRowIds(
      input.dbPath,
      machineId,
      branches.flatMap((branch) => branch.peers),
    );
    return branches.map((branch) => ({
      name: branch.name,
      peerCount: branch.peerCount,
      peers: branch.peers.map(
        (peer): WorkJournalSessionPeer => ({
          harness: harnessDisplayLabel(peer.harnessKey),
          rowId: rowIds.get(peerKey(peer.harnessKey, peer.sessionId)) ?? null,
          startedAt: peer.startedAt,
          title: truncated(peer.title, maxTitle),
        }),
      ),
    }));
  });

const readPullRequests = (
  input: QueryWorkJournalSessionCardInput,
  machineId: string,
  listed: WorkJournalListedBranches,
  served: WorkJournalServedSession,
  desktop: WorkJournalDesktopSessions,
): Effect.Effect<LatestPullRequestObservations['items'], UsageStoreError> =>
  Effect.gen(function* () {
    const names = listed.branches.filter(({ name }) => !SHARED_BRANCH_NAMES.has(name)).map(({ name }) => name);
    const byBranch =
      listed.repository === null
        ? []
        : yield* queryWorkJournalBranchPullRequests({
            dbPath: input.dbPath,
            headRefs: names,
            limit: maxPullRequests,
            machineId,
            repository: listed.repository.ownerPath,
          });
    const identities = [...workJournalSessionPullRequests(served.own?.row ?? null, desktop.session), ...byBranch];
    const latest = yield* queryLatestPullRequestObservations({
      batch: identities.map((identity) => ({
        host: identity.host,
        machineId,
        number: identity.number,
        repository: identity.repository,
      })),
      dbPath: input.dbPath,
    });
    return latest.items;
  });

const readCard = (input: QueryWorkJournalSessionCardInput): Effect.Effect<WorkJournalSessionCard, UsageStoreError> =>
  Effect.gen(function* () {
    const machineId = input.machineId ?? (yield* queryUsageLocalMachine({ dbPath: input.dbPath })).id;
    const identity = { cliSessionId: input.cliSessionId, dbPath: input.dbPath, machineId };
    const served = yield* queryWorkJournalServedSession({ ...identity, subAgentLimit: maxSubAgentRows });
    const desktop = yield* queryWorkJournalDesktopSessions({ ...identity, launchedLimit: maxLaunched });
    const listed = workJournalListedBranches(served.own?.row ?? null);
    const peers = yield* readBranchPeers(input, machineId, listed);
    const pullRequests = yield* readPullRequests(input, machineId, listed, served, desktop);
    return assembleWorkJournalSessionCard({ cliSessionId: input.cliSessionId, desktop, peers, pullRequests, served });
  });

/**
 * The session card of one Claude CLI session, read on one store snapshot. The id is checked when the read runs,
 * before the store opens. A session the store does not know is an empty card, not a failure.
 */
export const queryWorkJournalSessionCard = (
  input: QueryWorkJournalSessionCardInput,
): Effect.Effect<WorkJournalSessionCard, UsageStoreError> =>
  Effect.suspend(() => {
    const problem = workJournalCliSessionIdProblem(input.cliSessionId);
    if (problem !== null) {
      return Effect.fail(invalidInput(input.dbPath, problem));
    }
    return withUsageStoreReadSnapshot(input.dbPath, readCard(input));
  });
