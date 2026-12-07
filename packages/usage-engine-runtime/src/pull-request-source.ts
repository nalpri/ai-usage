import {
  type DiscoveredPullRequestLink,
  discoverPullRequests,
} from '@ai-usage/local-collectors/github-pull-request-discovery';
import {
  GITHUB_PULL_REQUEST_DEFAULTS,
  observePullRequests,
  type PullRequestLink,
} from '@ai-usage/local-collectors/github-pull-requests';
import { LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { readMergedAiUsageConfigFrom } from '@ai-usage/local-machine/machine-config';
import type { AiUsageConfig, AiUsageGitHubConfig } from '@ai-usage/report-core/project-alias';
import type { PullRequestObservation } from '@ai-usage/report-core/work-attention';
import {
  parseWorkThreadLinkKey,
  pullRequestLinkKey as workThreadPullRequestKey,
} from '@ai-usage/report-core/work-thread';
import { workThreadSeedsFromPullRequests } from '@ai-usage/report-core/work-thread-seeds';
import {
  applyWorkThreadWaitObservations,
  attachDeclaredWorkThreadSessions,
  importPullRequestObservations,
  queryActiveWorkThreadLinks,
  queryServedSessionPullRequestLinks,
  queryWorkThreadWaitCandidates,
  recordWorkFactRun,
  seedWorkThreads,
  type UsageStoreWriteTarget,
  withUsageStoreUnit,
} from '@ai-usage/usage-store/writer';
import { Effect } from 'effect';
import {
  abortIfRequested,
  collectionSource,
  reportProgress,
  type ScheduledSource,
  type SourceCollectionResult,
  type SourceRunContext,
  type SourceRunError,
  sourceFailure,
} from './collection-source';
import { pullRequestLinkKey } from './desktop-work-fact-wake';
import { reconcileWorkBranchesFromHome } from './work-branches';
import {
  desktopWorkFactInputs,
  type SourceWarning,
  servedInputsOrEmpty,
  type WorkFactSourceInput,
} from './work-fact-sources';

/** The configured `gh` login for a link's owner, or null for the CLI's active account. */
const accountFor = (github: AiUsageGitHubConfig | undefined, link: PullRequestLink): string | null => {
  const owner = link.repository.split('/')[0]?.toLowerCase() ?? '';
  return (
    github?.accounts?.find(
      (account) => account.host.toLowerCase() === link.host.toLowerCase() && account.owner.toLowerCase() === owner,
    )?.ghUser ?? null
  );
};

/**
 * Named explicitly for `gh`: on Linux its tokens may live in the session keyring, which is reached
 * through the session bus. The address is a socket path, not a credential, and nothing else from
 * this process's environment is forwarded beyond the runner's allow-list.
 */
const ghEnvironment = (): Record<string, string> => {
  const busAddress = process.env.DBUS_SESSION_BUS_ADDRESS;
  return busAddress ? { DBUS_SESSION_BUS_ADDRESS: busAddress } : {};
};

interface PullRequestCandidate {
  account: string | null;
  link: PullRequestLink;
}

const pullRequestCandidateKey = (link: PullRequestLink): string =>
  pullRequestLinkKey({
    host: link.host.trim().toLowerCase(),
    number: link.number,
    repository: link.repository.trim().toLowerCase(),
  });

const recordPullRequestsPolicyDisabled = (
  input: WorkFactSourceInput,
): Effect.Effect<SourceCollectionResult, SourceRunError> =>
  Effect.gen(function* () {
    const message = 'github.enabled is false in the local config.';
    yield* recordWorkFactRun({
      dbPath: input.dbPath,
      disabled: true,
      failed: 0,
      machineId: input.machine.id,
      message,
      observed: 0,
      ranAt: input.now(),
      sourceId: 'github.pull-requests',
    }).pipe(Effect.mapError((cause) => sourceFailure('github.pull-requests', cause)));
    return {
      inputCount: 0,
      outputCount: 0,
      unavailable: { code: 'policy-disabled', message },
      warnings: [],
    };
  });

/**
 * Store eligibility precedes its bound, so completed links cannot crowd out older pending links.
 * Operator-followed links precede session declarations and retain their account on discovery.
 */
const explicitPullRequestCandidates = (
  github: AiUsageGitHubConfig | undefined,
  links: readonly PullRequestLink[],
): Map<string, PullRequestCandidate> => {
  const unique = new Map<string, PullRequestCandidate>();
  for (const link of links) {
    const candidate: PullRequestLink = { host: link.host, number: link.number, repository: link.repository };
    const key = pullRequestCandidateKey(candidate);
    if (!unique.has(key)) {
      unique.set(key, { link: candidate, account: accountFor(github, candidate) });
    }
  }
  return unique;
};

const pullRequestDiscoveryAccounts = (github: AiUsageGitHubConfig | undefined): Map<string | null, string[]> => {
  const accounts = new Map<string | null, string[]>();
  const routedOwners = new Set<string>();
  for (const account of github?.accounts ?? []) {
    const owner = account.owner.toLowerCase();
    // Match accountFor: only the first configured account for an owner can observe its PRs.
    if (account.host === 'github.com' && !routedOwners.has(owner)) {
      routedOwners.add(owner);
      accounts.set(account.ghUser, [...new Set([...(accounts.get(account.ghUser) ?? []), account.owner])]);
    }
  }
  if (accounts.size === 0) {
    accounts.set(null, []);
  }
  return accounts;
};

const mergeDiscoveredPullRequests = (
  unique: Map<string, PullRequestCandidate>,
  links: readonly DiscoveredPullRequestLink[],
  account: string | null,
): void => {
  for (const link of links) {
    const key = pullRequestCandidateKey(link);
    const explicit = unique.get(key);
    if (explicit) {
      // Author takes precedence if multiple accounts discover the same pull request.
      const discoveryRole = explicit.link.discoveryRole === 'author' ? 'author' : link.discoveryRole;
      unique.set(key, { ...explicit, link: { ...explicit.link, discoveryRole } });
    } else {
      unique.set(key, { link, account });
    }
  }
};

const discoverAccountPullRequests = (
  input: WorkFactSourceInput,
  context: SourceRunContext,
  accounts: Map<string | null, string[]>,
  unique: Map<string, PullRequestCandidate>,
  truncatedBefore: boolean,
) =>
  Effect.gen(function* () {
    const discoveryWarnings: SourceWarning[] = [];
    let discoveryFailures = 0;
    let discoveryTruncated = truncatedBefore;
    let discoveryUnauthenticated = false;
    for (const [account, owners] of accounts) {
      yield* abortIfRequested(context.signal);
      const discovery = yield* discoverPullRequests({
        environment: ghEnvironment(),
        ...(account === null ? {} : { account: { ghUser: account }, owners }),
        ...(input.options.workFactProcessRunner === undefined ? {} : { run: input.options.workFactProcessRunner }),
        ...(context.signal === undefined ? {} : { signal: context.signal }),
      });
      discoveryTruncated ||= discovery.truncated;
      discoveryUnauthenticated ||= discovery.outcome === 'unauthenticated';
      if (discovery.outcome !== 'observed') {
        discoveryFailures += 1;
        discoveryWarnings.push({
          code: `pull-request-discovery-${discovery.outcome}`,
          message: discovery.outcomeMessage ?? 'Pull request discovery failed.',
        });
      }
      mergeDiscoveredPullRequests(unique, discovery.links, account);
    }
    return { discoveryFailures, discoveryTruncated, discoveryUnauthenticated, discoveryWarnings };
  });

const observeSelectedPullRequests = (
  input: WorkFactSourceInput,
  context: SourceRunContext,
  selected: readonly PullRequestCandidate[],
) =>
  Effect.gen(function* () {
    const byAccount = new Map<string | null, PullRequestLink[]>();
    for (const { link, account } of selected) {
      byAccount.set(account, [...(byAccount.get(account) ?? []), link]);
    }
    const observations: PullRequestObservation[] = [];
    for (const [account, accountLinks] of byAccount) {
      yield* abortIfRequested(context.signal);
      const batch = yield* observePullRequests({
        environment: ghEnvironment(),
        links: accountLinks,
        machineId: input.machine.id,
        now: input.now,
        ...(account === null ? {} : { account: { ghUser: account } }),
        ...(input.options.workFactProcessRunner === undefined ? {} : { run: input.options.workFactProcessRunner }),
        ...(context.signal === undefined ? {} : { signal: context.signal }),
      });
      observations.push(...batch.observations);
    }
    return observations;
  });

const pullRequestWaitWarnings = (wait: { truncated: boolean; unproven: number }): SourceWarning[] => [
  ...(wait.truncated
    ? [
        {
          code: 'work-thread-waits-truncated',
          message: 'Some identified waits exceeded the bounded transition read and remain waiting.',
        },
      ]
    : []),
  ...(wait.unproven > 0
    ? [
        {
          code: 'pull-request-wait-unproven',
          message: `Stored observations cannot prove a new review decision for ${String(wait.unproven)} identified waits; they remain waiting.`,
        },
      ]
    : []),
];

/** New PRs and their head branches change which tasks hold which branches (ADR 0081). */
const reconcilePullRequestBranches = (
  input: WorkFactSourceInput,
  config: AiUsageConfig,
  store: UsageStoreWriteTarget,
) =>
  reconcileWorkBranchesFromHome({
    config,
    store,
    home: input.storage.home,
    machineId: input.machine.id,
    now: input.now(),
  }).pipe(
    Effect.map((result): SourceWarning[] => [
      ...(result.truncated
        ? [{ code: 'work-branches-truncated', message: 'Some branches exceeded the bounded branch reconciliation.' }]
        : []),
      // A rebuild here can be the only one for its revision, so its refused rows are not dropped.
      ...(result.desktopTitlesSkipped > 0
        ? [
            {
              code: 'work-branches-desktop-titles-skipped',
              message: `Branch reconciliation left out ${String(result.desktopTitlesSkipped)} Claude Desktop rows the title read refused.`,
            },
          ]
        : []),
    ]),
    Effect.catch((cause) =>
      Effect.succeed([{ code: 'work-branches-failed', message: `Branch reconciliation failed: ${cause.message}` }]),
    ),
  );

const pullRequestIdentityWarnings = (uncertain: number): SourceWarning[] =>
  uncertain > 0
    ? [
        {
          code: 'work-thread-identity-uncertain',
          message:
            'Session evidence does not establish a unique task identity; pull requests remain independently discovered.',
        },
      ]
    : [];

const pullRequestDeclarationWarnings = (truncated: boolean): SourceWarning[] =>
  truncated
    ? [
        {
          code: 'declared-sessions-truncated',
          message: 'Some declared session links could not be read or exceeded the read or attachment limits.',
        },
      ]
    : [];

const pullRequestRunMessage = (
  truncation: string | null,
  discoveryWarnings: readonly SourceWarning[],
  waitWarnings: readonly SourceWarning[],
  declarationWarnings: readonly SourceWarning[],
  identityWarnings: readonly SourceWarning[],
): string | null =>
  [
    truncation,
    ...discoveryWarnings.map((warning) => warning.message),
    ...waitWarnings.map((warning) => warning.message),
    ...declarationWarnings.map((warning) => warning.message),
    ...identityWarnings.map((warning) => warning.message),
  ]
    .filter(Boolean)
    .join(' ') || null;

/**
 * The warnings of a pull-request run, in the order source control keeps them (the first
 * `maxWarningsPerSource`). Every category but discovery carries a bounded number of warnings, so
 * they come first; discovery carries one warning per failing account and comes last. The cap can
 * then drop only discovery warnings, and keeps one whenever the bounded categories leave a slot.
 */
export const pullRequestRunWarnings = (categories: {
  readonly branches: readonly SourceWarning[];
  readonly declaration: readonly SourceWarning[];
  readonly desktop: readonly SourceWarning[];
  readonly discovery: readonly SourceWarning[];
  readonly identity: readonly SourceWarning[];
  readonly truncation: string | null;
  readonly wait: readonly SourceWarning[];
}): SourceWarning[] => [
  ...categories.desktop,
  ...categories.branches,
  ...categories.wait,
  ...categories.declaration,
  ...categories.identity,
  ...(categories.truncation === null ? [] : [{ code: 'pull-requests-truncated', message: categories.truncation }]),
  ...categories.discovery,
];

const runPullRequestSource = (
  input: WorkFactSourceInput,
  context: SourceRunContext,
): Effect.Effect<SourceCollectionResult, SourceRunError> =>
  Effect.gen(function* () {
    const config = yield* readMergedAiUsageConfigFrom(input.options.configCwd).pipe(
      Effect.provideService(LocalHistoryStorage, input.storage),
      Effect.catchDefect((cause: unknown) => Effect.fail(cause)),
      Effect.mapError((cause) => sourceFailure('github.pull-requests', cause)),
    );
    if (config.github?.enabled === false) {
      return yield* recordPullRequestsPolicyDisabled(input);
    }
    const served = yield* servedInputsOrEmpty(
      'github.pull-requests',
      queryServedSessionPullRequestLinks({
        dbPath: input.dbPath,
        machineId: input.machine.id,
        now: input.now().getTime(),
      }),
      { links: [], declarations: [], truncated: false, revision: '', scannedRows: 0 },
    );
    const desktop = yield* desktopWorkFactInputs({
      dbPath: input.dbPath,
      desktopWake: input.desktopWake,
      machineId: input.machine.id,
      now: input.now,
      producer: 'github.pull-requests',
    });
    const injected = input.options.workFactInputs?.linkedPullRequests
      ? yield* input.options.workFactInputs.linkedPullRequests()
      : [];
    const threadLinks = yield* servedInputsOrEmpty(
      'github.pull-requests',
      queryActiveWorkThreadLinks({
        dbPath: input.dbPath,
        machineId: input.machine.id,
        kind: 'pull-request',
        excludeObservedMerged: true,
        limit: GITHUB_PULL_REQUEST_DEFAULTS.maxLinks,
      }),
      { links: [], truncated: false },
    );
    const threadPullRequests = threadLinks.links.flatMap((link): PullRequestLink[] => {
      const parsed = parseWorkThreadLinkKey(link.kind, link.key);
      return parsed?.kind === 'pull-request' ? [parsed] : [];
    });
    const unique = explicitPullRequestCandidates(config.github, [
      ...threadPullRequests,
      ...desktop.links,
      ...served.links,
      ...injected,
    ]);
    const accounts = pullRequestDiscoveryAccounts(config.github);
    const { discoveryFailures, discoveryTruncated, discoveryUnauthenticated, discoveryWarnings } =
      yield* discoverAccountPullRequests(input, context, accounts, unique, threadLinks.truncated || served.truncated);
    const selected = [...unique.values()].slice(0, GITHUB_PULL_REQUEST_DEFAULTS.maxLinks);
    const links = selected.map(({ link }) => link);
    const truncated = unique.size > links.length || discoveryTruncated;
    const waits = yield* servedInputsOrEmpty(
      'github.pull-requests',
      queryWorkThreadWaitCandidates({
        dbPath: input.dbPath,
        machineId: input.machine.id,
        kind: 'pull-request-review',
        linkKeys: links.map(workThreadPullRequestKey),
      }),
      { candidates: [], truncated: false },
    );
    yield* reportProgress(context, { completed: 0, phase: 'reading', total: links.length });
    const observations = yield* observeSelectedPullRequests(input, context, selected);
    yield* abortIfRequested(context.signal);
    yield* reportProgress(context, { completed: 0, phase: 'importing', total: observations.length });
    // Every GitHub read and store read is done: the writes share one store connection, each in its own
    // transaction, so a failure keeps what the earlier writes committed.
    return yield* withUsageStoreUnit(input.dbPath, (store) =>
      Effect.gen(function* () {
        yield* importPullRequestObservations({ store, observations }).pipe(
          Effect.mapError((cause) => sourceFailure('github.pull-requests', cause)),
        );
        const waitResult =
          waits.candidates.length === 0
            ? { satisfied: 0, unchanged: 0, unproven: 0 }
            : yield* applyWorkThreadWaitObservations({
                store,
                machineId: input.machine.id,
                now: input.now().toISOString(),
                candidates: waits.candidates,
                pullRequests: observations,
              }).pipe(Effect.mapError((cause) => sourceFailure('github.pull-requests', cause)));
        const waitWarnings = pullRequestWaitWarnings({ truncated: waits.truncated, unproven: waitResult.unproven });
        const declarations = [
          ...new Map(
            [...desktop.declarations, ...served.declarations].map((declaration) => [
              JSON.stringify([declaration.pullRequestKey, declaration.sessionKey]),
              declaration,
            ]),
          ).values(),
        ];
        // Candidate selection and PR attachment share the seed writer transaction.
        const pullRequestSeeds = workThreadSeedsFromPullRequests(observations);
        const seeded = yield* seedWorkThreads({
          store,
          machineId: input.machine.id,
          now: input.now().toISOString(),
          seeds: pullRequestSeeds,
          observedPullRequestKeys: observations
            .filter((observation) => observation.outcome === 'observed')
            .map(workThreadPullRequestKey),
          declarations,
          declarationsTruncated: desktop.declarationsTruncated || served.truncated,
        }).pipe(Effect.mapError((cause) => sourceFailure('github.pull-requests', cause)));
        const attached =
          declarations.length === 0
            ? { truncated: false }
            : yield* attachDeclaredWorkThreadSessions({
                store,
                machineId: input.machine.id,
                now: input.now().toISOString(),
                declarations,
              }).pipe(Effect.mapError((cause) => sourceFailure('github.pull-requests', cause)));
        const branches = yield* reconcilePullRequestBranches(input, config, store);
        const identityWarnings = pullRequestIdentityWarnings(seeded.uncertain);
        const declarationWarnings = pullRequestDeclarationWarnings(
          attached.truncated || served.truncated || desktop.declarationsTruncated,
        );
        const observed = observations.filter(({ outcome }) => outcome === 'observed').length;
        const failed =
          discoveryFailures +
          observations.filter(({ outcome }) => outcome !== 'observed' && outcome !== 'disabled').length;
        const truncation = truncated
          ? `Observed ${String(links.length)} of ${String(unique.size)} candidate pull requests; additional search results may be omitted.`
          : null;
        const message = pullRequestRunMessage(
          truncation,
          discoveryWarnings,
          waitWarnings,
          declarationWarnings,
          identityWarnings,
        );
        yield* recordWorkFactRun({
          store,
          disabled: false,
          failed,
          machineId: input.machine.id,
          message,
          observed,
          ranAt: input.now(),
          outcomeCode: discoveryUnauthenticated ? 'unauthenticated' : null,
          sourceId: 'github.pull-requests',
        }).pipe(Effect.mapError((cause) => sourceFailure('github.pull-requests', cause)));
        return {
          inputCount: links.length,
          outputCount: observations.length,
          warnings: pullRequestRunWarnings({
            branches,
            declaration: declarationWarnings,
            desktop: desktop.warnings,
            discovery: discoveryWarnings,
            identity: identityWarnings,
            truncation,
            wait: waitWarnings,
          }),
        };
      }),
    ).pipe(Effect.catchTag('UsageStoreError', (cause) => Effect.fail(sourceFailure('github.pull-requests', cause))));
  });

export const createPullRequestSource = (input: WorkFactSourceInput): ScheduledSource =>
  collectionSource({
    dbPath: input.dbPath,
    detect: input.detect,
    id: 'github.pull-requests',
    phase: 'discovering',
    run: (context) => runPullRequestSource(input, context),
    servedProjection: 'when-moved',
  });
