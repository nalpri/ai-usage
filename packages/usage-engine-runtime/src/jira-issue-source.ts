import type { PullRequestLink } from '@ai-usage/local-collectors/github-pull-requests';
import { discoverJiraIssues } from '@ai-usage/local-collectors/jira-issue-discovery';
import { JIRA_NOT_INSTALLED_MESSAGE, observeJiraIssues } from '@ai-usage/local-collectors/jira-issues';
import { LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { readMergedAiUsageConfigFrom } from '@ai-usage/local-machine/machine-config';
import type { AiUsageConfig } from '@ai-usage/report-core/project-alias';
import type { SourceDetectionResult } from '@ai-usage/report-core/source-control';
import { jiraKeysInBranch } from '@ai-usage/report-core/work-attention-facts';
import { parseWorkThreadLinkKey } from '@ai-usage/report-core/work-thread';
import {
  applyWorkThreadWaitObservations,
  importJiraIssueObservations,
  MAX_WORK_FACT_QUERY_LIMIT,
  queryActiveWorkThreadLinks,
  queryLatestPullRequestObservations,
  queryWorkThreadWaitCandidates,
  recordJiraIntake,
  recordJiraSyncState,
  recordWorkFactRun,
  type UsageStoreError,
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
  sourceUnavailableResult,
} from './collection-source';
import { prepareJiraSync } from './jira-sync';
import {
  type DesktopWorkFactInputs,
  desktopWorkFactInputs,
  type SourceWarning,
  servedInputsOrEmpty,
  type WorkFactSourceInput,
} from './work-fact-sources';

/** Active Jira links read per run; each run still observes at most `JIRA_ISSUE_DEFAULTS.maxKeys`. */
const JIRA_ISSUE_CANDIDATE_LIMIT = 200;

/**
 * Keys named by the head branches of followed pull requests. The Work view shows these tickets on
 * the pull request's task, so they need observations even when no thread links them explicitly.
 * Merged pull requests stay included: their ticket is often the last open step.
 */
const pullRequestBranchJiraKeys = (
  dbPath: string,
  machineId: string,
): Effect.Effect<{ readonly keys: readonly string[]; readonly truncated: boolean }, UsageStoreError> =>
  Effect.gen(function* () {
    const active = yield* queryActiveWorkThreadLinks({
      dbPath,
      machineId,
      kind: 'pull-request',
      limit: JIRA_ISSUE_CANDIDATE_LIMIT,
    });
    const links = active.links.flatMap((link): PullRequestLink[] => {
      const parsed = parseWorkThreadLinkKey(link.kind, link.key);
      return parsed?.kind === 'pull-request' ? [parsed] : [];
    });
    if (links.length === 0) {
      return { keys: [], truncated: active.truncated };
    }
    const { items } = yield* queryLatestPullRequestObservations({
      dbPath,
      limit: MAX_WORK_FACT_QUERY_LIMIT,
      links,
      machineId,
    });
    const keys = items.flatMap((item) => {
      const fact = item.latest.outcome === 'observed' ? item.latest : item.latestObserved;
      return jiraKeysInBranch(fact?.headRef ?? '');
    });
    return { keys: [...new Set(keys)], truncated: active.truncated };
  });

type JiraDiscovery = Effect.Success<ReturnType<typeof discoverJiraIssues>>;
type JiraSync = Effect.Success<ReturnType<typeof prepareJiraSync>>;
type JiraIssueBatchObservations = Effect.Success<ReturnType<typeof observeJiraIssues>>['observations'];

const recordJiraRunDisabled = (input: WorkFactSourceInput, message: string) =>
  recordWorkFactRun({
    dbPath: input.dbPath,
    disabled: true,
    failed: 0,
    machineId: input.machine.id,
    message,
    observed: 0,
    ranAt: input.now(),
    sourceId: 'jira.issues',
  }).pipe(Effect.mapError((cause) => sourceFailure('jira.issues', cause)));

const jiraDiscoveryWarnings = (discovery: JiraDiscovery): SourceWarning[] =>
  discovery.outcome === 'observed'
    ? []
    : [
        {
          code: `jira-discovery-${discovery.outcome}`,
          message: discovery.outcomeMessage ?? 'Jira issue discovery failed.',
        },
      ];

const gatherJiraCandidates = (input: WorkFactSourceInput, desktop: DesktopWorkFactInputs, discovery: JiraDiscovery) =>
  Effect.gen(function* () {
    const threadLinks = yield* servedInputsOrEmpty(
      'jira.issues',
      queryActiveWorkThreadLinks({
        dbPath: input.dbPath,
        machineId: input.machine.id,
        kind: 'jira-issue',
        jiraSite: 'default',
        limit: JIRA_ISSUE_CANDIDATE_LIMIT,
      }),
      { links: [], truncated: false },
    );
    const threadKeys = threadLinks.links.flatMap((link) => {
      const parsed = parseWorkThreadLinkKey(link.kind, link.key);
      // The current Jira observation authority is the CLI's default site only.
      return parsed?.kind === 'jira-issue' && parsed.site === 'default' ? [parsed.key] : [];
    });
    const branchKeys = yield* servedInputsOrEmpty(
      'jira.issues',
      pullRequestBranchJiraKeys(input.dbPath, input.machine.id),
      { keys: [], truncated: false },
    );
    const candidateKeys = [...new Set([...threadKeys, ...branchKeys.keys, ...desktop.jiraKeys, ...discovery.keys])];
    const candidates = candidateKeys.slice(0, MAX_WORK_FACT_QUERY_LIMIT);
    const truncated =
      candidateKeys.length > candidates.length || discovery.truncated || threadLinks.truncated || branchKeys.truncated;
    return { candidates, truncated };
  });

/** The operator's workflow names its handed-off statuses; the observation records the verdict. */
const markHandedOffJiraIssues = (config: AiUsageConfig, batchObservations: JiraIssueBatchObservations) => {
  const handedOff = new Set((config.jira?.handedOffStatuses ?? []).map((status) => status.trim().toLowerCase()));
  return batchObservations.map((observation) =>
    observation.status !== null && handedOff.has(observation.status.trim().toLowerCase())
      ? { ...observation, handedOff: true as const }
      : observation,
  );
};

/**
 * A persisted 404 completes this read. Other failures (including unreadable output)
 * move behind unattempted keys and remain durable for retry at normal cadence.
 */
const pendingJiraKeys = (
  syncPendingKeys: readonly string[],
  keys: readonly string[],
  observations: ReturnType<typeof markHandedOffJiraIssues>,
) => {
  const completed = new Set(
    observations
      .filter((observation) => observation.outcome === 'observed' || observation.outcome === 'not-found')
      .map((observation) => observation.key),
  );
  const attempted = new Set(keys);
  const pendingKeys = [
    ...syncPendingKeys.filter((key) => !attempted.has(key)),
    ...keys.filter((key) => !completed.has(key)),
  ];
  return { attempted, pendingKeys };
};

const jiraWaitWarnings = (wait: { truncated: boolean; unproven: number }): SourceWarning[] => [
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
          code: 'jira-wait-unproven',
          message: `Stored observations cannot prove a status change for ${String(wait.unproven)} identified waits; they remain waiting.`,
        },
      ]
    : []),
];

const jiraRunMessage = (
  notInstalled: boolean,
  truncation: string | null,
  pending: string | null,
  warnings: {
    discovery: readonly SourceWarning[];
    notices: JiraSync['notices'];
    sync: JiraSync['warnings'];
    detail: readonly SourceWarning[];
    wait: readonly SourceWarning[];
  },
): string | null =>
  notInstalled
    ? JIRA_NOT_INSTALLED_MESSAGE
    : [
        truncation,
        pending,
        ...warnings.discovery.map((warning) => warning.message),
        ...warnings.notices.map((notice) => notice.message),
        ...warnings.sync.map((warning) => warning.message),
        ...warnings.detail.map((warning) => warning.message),
        ...warnings.wait.map((warning) => warning.message),
      ]
        .filter(Boolean)
        .join(' ') || null;

const jiraPendingMessage = (pendingKeys: readonly string[]): string | null =>
  pendingKeys.length > 0
    ? `${pendingKeys.length} Jira ${pendingKeys.length === 1 ? 'ticket' : 'tickets'} awaiting details.`
    : null;

const jiraOutcomeCode = (discovery: JiraDiscovery, sync: JiraSync): 'unauthenticated' | null =>
  discovery.outcome === 'unauthenticated' ||
  sync.warnings.some((warning) => warning.code === 'jira-changes-unauthenticated')
    ? 'unauthenticated'
    : null;

const shouldContinueJiraSoon = (
  pendingKeys: readonly string[],
  attempted: ReadonlySet<string>,
  observed: number,
  discoveryWarnings: readonly SourceWarning[],
  sync: JiraSync,
  observations: ReturnType<typeof markHandedOffJiraIssues>,
): boolean =>
  pendingKeys.some((key) => !attempted.has(key)) &&
  observed > 0 &&
  discoveryWarnings.length === 0 &&
  sync.warnings.length === 0 &&
  observations.every((observation) => ['observed', 'invalid', 'not-found'].includes(observation.outcome));

/** A run whose detection no longer finds `acli` records itself disabled; either way it names the detection's reason. */
const jiraUnavailableResult = (
  input: WorkFactSourceInput,
  availability: SourceDetectionResult,
): Effect.Effect<SourceCollectionResult, SourceRunError> =>
  Effect.gen(function* () {
    if (availability.availability === 'not-detected') {
      yield* recordJiraRunDisabled(input, JIRA_NOT_INSTALLED_MESSAGE);
    }
    return { ...sourceUnavailableResult(), unavailable: availability.reason };
  });

const runJiraIssueSource = (
  input: WorkFactSourceInput,
  context: SourceRunContext,
): Effect.Effect<SourceCollectionResult, SourceRunError> =>
  Effect.gen(function* () {
    const config = yield* readMergedAiUsageConfigFrom(input.options.configCwd).pipe(
      Effect.provideService(LocalHistoryStorage, input.storage),
      Effect.catchDefect((cause: unknown) => Effect.fail(cause)),
      Effect.mapError((cause) => sourceFailure('jira.issues', cause)),
    );
    if (config.jira?.enabled === false) {
      const message = 'jira.enabled is false in the local config.';
      yield* recordJiraRunDisabled(input, message);
      return {
        inputCount: 0,
        outputCount: 0,
        unavailable: { code: 'policy-disabled', message },
        warnings: [],
      };
    }
    const desktop = yield* desktopWorkFactInputs({
      dbPath: input.dbPath,
      desktopWake: input.desktopWake,
      machineId: input.machine.id,
      now: input.now,
      producer: 'jira.issues',
    });
    yield* abortIfRequested(context.signal);
    const discovery = yield* discoverJiraIssues({
      ...(input.options.workFactProcessRunner === undefined ? {} : { run: input.options.workFactProcessRunner }),
      ...(context.signal === undefined ? {} : { signal: context.signal }),
    });
    yield* abortIfRequested(context.signal);
    if (discovery.outcome === 'unavailable') {
      yield* recordJiraRunDisabled(input, JIRA_NOT_INSTALLED_MESSAGE);
      return {
        inputCount: 0,
        outputCount: 0,
        unavailable: { code: 'input-missing', message: JIRA_NOT_INSTALLED_MESSAGE },
        warnings: desktop.warnings,
      };
    }
    return yield* observeJiraCandidates(input, context, config, desktop, discovery);
  });

/** The bounded detail read of a pass: the sync plan, the waits it may settle, and the issue reads. */
const readJiraIssueDetails = (
  input: WorkFactSourceInput,
  context: SourceRunContext,
  discovery: JiraDiscovery,
  candidates: readonly string[],
  truncated: boolean,
) =>
  Effect.gen(function* () {
    const sync = yield* prepareJiraSync({
      dbPath: input.dbPath,
      machineId: input.machine.id,
      candidates,
      now: input.now(),
      completeCandidates: discovery.outcome === 'observed' && !truncated,
      ...(input.options.workFactProcessRunner === undefined ? {} : { run: input.options.workFactProcessRunner }),
      ...(context.signal === undefined ? {} : { signal: context.signal }),
    }).pipe(Effect.mapError((cause) => sourceFailure('jira.issues', cause)));
    const keys = sync.keys;
    const waits = yield* servedInputsOrEmpty(
      'jira.issues',
      queryWorkThreadWaitCandidates({
        dbPath: input.dbPath,
        machineId: input.machine.id,
        kind: 'jira-update',
        linkKeys: keys.map((key) => `jira:default/${key}`),
      }),
      { candidates: [], truncated: false },
    );
    yield* reportProgress(context, { completed: 0, phase: 'reading', total: sync.state.pendingKeys.length });
    const batch = yield* observeJiraIssues({
      concurrency: 3,
      keys,
      machineId: input.machine.id,
      now: input.now,
      ...(input.options.workFactProcessRunner === undefined ? {} : { run: input.options.workFactProcessRunner }),
      ...(context.signal === undefined ? {} : { signal: context.signal }),
    });
    yield* abortIfRequested(context.signal);
    yield* reportProgress(context, { completed: 0, phase: 'importing', total: batch.observations.length });
    return { batch, keys, sync, waits };
  });

const observeJiraCandidates = (
  input: WorkFactSourceInput,
  context: SourceRunContext,
  config: AiUsageConfig,
  desktop: DesktopWorkFactInputs,
  discovery: JiraDiscovery,
): Effect.Effect<SourceCollectionResult, SourceRunError> =>
  Effect.gen(function* () {
    const discoveryWarnings = jiraDiscoveryWarnings(discovery);
    const { candidates, truncated } = yield* gatherJiraCandidates(input, desktop, discovery);
    const { batch, keys, sync, waits } = yield* readJiraIssueDetails(input, context, discovery, candidates, truncated);
    const observations = markHandedOffJiraIssues(config, batch.observations);
    yield* importJiraIssueObservations({ dbPath: input.dbPath, observations }).pipe(
      Effect.mapError((cause) => sourceFailure('jira.issues', cause)),
    );
    const { attempted, pendingKeys } = pendingJiraKeys(sync.state.pendingKeys, keys, observations);

    const waitResult =
      waits.candidates.length === 0
        ? { satisfied: 0, unchanged: 0, unproven: 0 }
        : yield* applyWorkThreadWaitObservations({
            dbPath: input.dbPath,
            machineId: input.machine.id,
            now: input.now().toISOString(),
            candidates: waits.candidates,
            jiraIssues: batch.observations,
          }).pipe(Effect.mapError((cause) => sourceFailure('jira.issues', cause)));
    yield* recordJiraSyncState({
      dbPath: input.dbPath,
      machineId: input.machine.id,
      state: { ...sync.state, pendingKeys },
    }).pipe(Effect.mapError((cause) => sourceFailure('jira.issues', cause)));
    const waitWarnings = jiraWaitWarnings({ truncated: waits.truncated, unproven: waitResult.unproven });
    // Assignment alone is not a commitment (ADR 0079): assigned issues enter the Work intake,
    // where the operator follows, attaches or dismisses them. A failed search proves nothing.
    if (discovery.outcome === 'observed') {
      yield* recordJiraIntake({
        complete: !discovery.truncated,
        dbPath: input.dbPath,
        keys: discovery.keys,
        machineId: input.machine.id,
        now: input.now().toISOString(),
      }).pipe(Effect.mapError((cause) => sourceFailure('jira.issues', cause)));
    }
    const observed = batch.observations.filter(({ outcome }) => outcome === 'observed').length;
    const detailFailures = batch.observations.filter(
      ({ outcome }) => outcome !== 'observed' && outcome !== 'disabled' && outcome !== 'not-found',
    ).length;
    const detailWarnings =
      detailFailures > 0
        ? [{ code: 'jira-details-incomplete', message: `Jira detail reads failed: ${detailFailures}.` }]
        : [];
    const failed = discoveryWarnings.length + sync.warnings.length + detailFailures;
    const notInstalled =
      batch.observations.length > 0 && batch.observations.every(({ outcome }) => outcome === 'disabled');
    const truncation = truncated ? 'Jira candidate discovery is incomplete; additional issues may be omitted.' : null;
    const pending = jiraPendingMessage(pendingKeys);
    yield* recordWorkFactRun({
      dbPath: input.dbPath,
      disabled: notInstalled,
      failed,
      machineId: input.machine.id,
      message: jiraRunMessage(notInstalled, truncation, pending, {
        discovery: discoveryWarnings,
        notices: sync.notices,
        sync: sync.warnings,
        detail: detailWarnings,
        wait: waitWarnings,
      }),
      observed,
      ranAt: input.now(),
      outcomeCode: jiraOutcomeCode(discovery, sync),
      sourceId: 'jira.issues',
    }).pipe(Effect.mapError((cause) => sourceFailure('jira.issues', cause)));
    return {
      inputCount: keys.length,
      outputCount: batch.observations.length,
      ...(shouldContinueJiraSoon(pendingKeys, attempted, observed, discoveryWarnings, sync, observations)
        ? { continueSoon: true }
        : {}),
      ...(notInstalled ? { unavailable: { code: 'input-missing', message: JIRA_NOT_INSTALLED_MESSAGE } } : {}),
      warnings: [
        ...discoveryWarnings,
        ...sync.notices,
        ...sync.warnings,
        ...detailWarnings,
        ...desktop.warnings,
        ...waitWarnings,
        ...(pending === null ? [] : [{ code: 'jira-sync-pending', message: pending }]),
        ...(truncation === null ? [] : [{ code: 'jira-issues-truncated', message: truncation }]),
      ],
    };
  });

/**
 * The Jira issue producer (ADR 0054): personal assigned-issue discovery joins explicit Desktop
 * branch keys before bounded issue reads through the operator's own CLI session. The run records itself
 * `disabled` when `jira.enabled` is false, and also when every read found no `acli` (the binary
 * left between detection and the run), so the Work view can name the reason.
 */
export const createJiraIssueSource = (input: WorkFactSourceInput): ScheduledSource =>
  collectionSource({
    dbPath: input.dbPath,
    detect: input.detect,
    id: 'jira.issues',
    phase: 'discovering',
    run: (context) => runJiraIssueSource(input, context),
    servedProjection: 'when-moved',
    unavailable: (availability) => jiraUnavailableResult(input, availability),
  });
