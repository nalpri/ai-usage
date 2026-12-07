import path from 'node:path';
import { type HarnessAdapter, selectedHarnessAdapters } from '@ai-usage/local-collectors/collectors';
import { LocalHistoryError } from '@ai-usage/local-machine/errors';
import {
  LocalHistoryStorage,
  type LocalHistoryStorage as LocalHistoryStorageService,
} from '@ai-usage/local-machine/local-history';
import { ensureMachineConfig, readMergedAiUsageConfigFrom } from '@ai-usage/local-machine/machine-config';
import { firstExisting, resolvePathCandidates } from '@ai-usage/local-machine/platform-paths';
import type { HarnessKey } from '@ai-usage/report-core/harness-metadata';
import type { CollectionSourceId, SourceDetectionResult } from '@ai-usage/report-core/source-control';
import { collectionSourceDefinitions } from '@ai-usage/report-core/source-control';
import { usageStorePath } from '@ai-usage/usage-store/writer';
import { Effect, Exit } from 'effect';
import { createClaudeDesktopSessionSource } from './claude-desktop-session-source';
import {
  detected,
  misconfigured,
  notDetected,
  type ScheduledSource,
  type SourceAdapterOptions,
  type SourceRunContext,
  SourceRunError,
  sourceFailure,
} from './collection-source';
import { createDesktopWakeLedger, type DesktopWakeLedger, type DesktopWakeTarget } from './desktop-work-fact-wake';
import { createExecutorCapabilitiesSource } from './executor-capabilities-source';
import { listManagedCursorUsageExportPaths } from './input-file';
import { createJiraIssueSource } from './jira-issue-source';
import { CLAUDE_QUOTA_SOURCE_IDENTITY, OPENCODE_QUOTA_SOURCE_IDENTITY } from './provider-quota-refresh';
import { createPullRequestSource } from './pull-request-source';
import { createRtkSource } from './rtk-source';
import { createSessionSource } from './session-sources';
import { createProviderQuotaSource, createQuotaHelperSources } from './usage-limits-sources';
import { createCheckoutStatusSource } from './work-fact-sources';

export {
  type ScheduledSource,
  type SourceAdapterOptions,
  type SourceRunContext,
  SourceRunError,
  type WorkFactInputs,
} from './collection-source';
export { pullRequestRunWarnings } from './pull-request-source';
export {
  createSessionSource,
  type PreparedSkillObservationImport,
  prepareSkillObservationImport,
} from './session-sources';

const resolveConfigPath = (configCwd: string | undefined, value: string): string =>
  configCwd && !path.isAbsolute(value) ? path.resolve(configCwd, value) : value;

type CursorInputOptions = NonNullable<Parameters<typeof selectedHarnessAdapters>[0]['cursorCsv']>;

const resolveCursorInputOptions = (
  storage: LocalHistoryStorageService,
  configCwd: string | undefined,
): Effect.Effect<CursorInputOptions | undefined, unknown> =>
  readMergedAiUsageConfigFrom(configCwd).pipe(
    Effect.provideService(LocalHistoryStorage, storage),
    Effect.flatMap((config) =>
      Effect.map(
        configCwd
          ? Effect.tryPromise(() => listManagedCursorUsageExportPaths(configCwd))
          : Effect.succeed<readonly string[]>([]),
        (managedPaths) => {
          const configured = config.cursor;
          const usageExportPaths = [
            ...(configured?.usageExportPaths ?? []).map((filePath) => resolveConfigPath(configCwd, filePath)),
            ...managedPaths,
          ].filter((filePath, index, paths) => paths.indexOf(filePath) === index);
          if (!(configured || usageExportPaths.length > 0)) {
            return;
          }
          return {
            ...configured,
            ...(configured?.usageExportDir
              ? { usageExportDir: resolveConfigPath(configCwd, configured.usageExportDir) }
              : {}),
            ...(usageExportPaths.length > 0 ? { usageExportPaths } : {}),
          };
        },
      ),
    ),
  );

const detectConfiguredCursorInputs = (
  storage: LocalHistoryStorageService,
  configCwd: string | undefined,
): Effect.Effect<SourceDetectionResult> =>
  resolveCursorInputOptions(storage, configCwd).pipe(
    Effect.flatMap((options) => {
      const configuredPaths = [
        ...(options?.usageExportPaths ?? []),
        ...(options?.usageExportDir ? [options.usageExportDir] : []),
      ];
      return Effect.map(
        firstExisting(storage, ...resolvePathCandidates(storage).cursor.stateVscdb, ...configuredPaths),
        (inputPath) => (inputPath ? detected() : notDetected()),
      );
    }),
    Effect.catch(() => Effect.succeed(misconfigured())),
  );

const detectPathCandidates = (
  storage: LocalHistoryStorageService,
  candidates: readonly string[],
): Effect.Effect<SourceDetectionResult> =>
  Effect.map(firstExisting(storage, ...candidates), (inputPath) => (inputPath ? detected() : notDetected()));

const cursorOptions = (
  storage: LocalHistoryStorageService,
  configCwd: string | undefined,
): Effect.Effect<Parameters<typeof selectedHarnessAdapters>[0]['cursorCsv'], SourceRunError> =>
  resolveCursorInputOptions(storage, configCwd).pipe(
    Effect.mapError((cause) =>
      // A config read fails as a `LocalHistoryError` naming the config file.
      cause instanceof LocalHistoryError && cause.path !== undefined
        ? new SourceRunError({
            cause,
            message: `The ai-usage config is invalid: ${cause.path}`,
            sourceId: 'cursor.sessions',
          })
        : sourceFailure('cursor.sessions', cause),
    ),
  );

/** The harness each session source collects: both sides are checked against the source and harness tables. */
const SESSION_SOURCE_HARNESS = {
  'claude.sessions': 'claude',
  'codex.sessions': 'codex',
  'opencode.sessions': 'opencode',
} as const satisfies Partial<Record<CollectionSourceId, HarnessKey>>;

const harnessAdapter = (
  sourceId: keyof typeof SESSION_SOURCE_HARNESS,
): Effect.Effect<HarnessAdapter, SourceRunError> => {
  const harness = SESSION_SOURCE_HARNESS[sourceId];
  const adapter = selectedHarnessAdapters({ harness, includeCursor: true })[0];
  return adapter ? Effect.succeed(adapter) : Effect.fail(sourceFailure(sourceId, new Error('Missing harness adapter')));
};

/** A fact producer whose successful runs record the Desktop targets they read as consumed. */
const consumingDesktopTargets = (
  desktopWake: DesktopWakeLedger,
  producer: DesktopWakeTarget,
  source: ScheduledSource,
): ScheduledSource => ({
  ...source,
  run: (context) => desktopWake.consuming(producer, source.run(context)),
});

export const createScheduledSourceRegistry = (
  options: SourceAdapterOptions = {},
): Effect.Effect<ReadonlyMap<CollectionSourceId, ScheduledSource>, LocalHistoryError, LocalHistoryStorageService> =>
  Effect.gen(function* () {
    const storage = yield* LocalHistoryStorage;
    const machine = options.machine ?? (yield* ensureMachineConfig);
    const dbPath = options.dbPath ?? usageStorePath(storage.home);
    const candidates = resolvePathCandidates(storage);
    const detections = {
      claude: detectPathCandidates(storage, [...candidates.claude.projectsDir, ...candidates.claude.historyFile]),
      claudeDesktop: detectPathCandidates(storage, candidates.claude.desktopSessionsDir),
      codex: detectPathCandidates(storage, [...candidates.codex.sessionsDir, ...candidates.codex.sessionIndexFile]),
      cursor: detectConfiguredCursorInputs(storage, options.configCwd),
      opencode: detectPathCandidates(storage, [...candidates.opencode.liveDb, ...candidates.opencode.stableDb]),
      rtk: detectPathCandidates(storage, candidates.rtk.historyDb),
    };
    const quotaDetection = Effect.gen(function* () {
      const rollout = yield* detections.codex;
      const liveAvailable = options.codexLiveAvailable?.() ?? Bun.which('codex') !== null;
      return liveAvailable || rollout.availability === 'detected' ? detected() : notDetected();
    });
    // The binary AND a local Claude home. Presence of the executable alone is not enough: opening a
    // session against a profile that has never run Claude spawns a process that waits on an onboarding
    // prompt, so a bare `which` would have every isolated environment stall for the whole timeout.
    // Whether that session then carries plan limits still cannot be known until it is open, and the
    // source already handles that by recording a window-less observation.
    const claudeQuotaDetection = Effect.gen(function* () {
      const history = yield* detections.claude;
      const liveAvailable = options.claudeLiveAvailable?.() ?? Bun.which('claude') !== null;
      return liveAvailable && history.availability === 'detected' ? detected() : notDetected();
    });
    // Same rule as Claude: the CLI on PATH and a local OpenCode store. Whether the CLI is recent enough
    // to serve the route, and whether it is signed in to the Console, are outcomes the read records.
    const opencodeQuotaDetection = Effect.gen(function* () {
      const history = yield* detections.opencode;
      const liveAvailable = options.opencodeLiveAvailable?.() ?? Bun.which('opencode') !== null;
      return liveAvailable && history.availability === 'detected' ? detected() : notDetected();
    });
    const quotaHelperSources = createQuotaHelperSources(options);
    // At least one harness CLI on the PATH. Only metadata commands run, so no local history is
    // required: an installed but never-used CLI is still a fact worth recording.
    const executorDetection = Effect.sync(() => {
      const which = options.executorObservation?.which ?? ((command: string) => Bun.which(command));
      return which('claude') !== null || which('codex') !== null ? detected() : notDetected();
    });
    const checkoutStatusDetection = Effect.sync(() =>
      (options.gitAvailable?.() ?? Bun.which('git') !== null)
        ? detected()
        : notDetected('git was not found on PATH, so checkouts cannot be observed.'),
    );
    // The executable is the input; credentials are not. Signing in is an outcome the run records
    // (`unauthenticated`), never a reason to call the source undetected. A malformed `github`
    // section is a misconfiguration, as a malformed Cursor section is.
    const pullRequestDetection = Effect.gen(function* () {
      if (!(options.ghAvailable?.() ?? Bun.which('gh') !== null)) {
        return notDetected('The GitHub CLI (gh) was not found on PATH, so pull requests cannot be observed.');
      }
      // A config file that fails validation throws inside the reader, so only an exit sees it.
      const config = yield* Effect.exit(
        readMergedAiUsageConfigFrom(options.configCwd).pipe(Effect.provideService(LocalHistoryStorage, storage)),
      );
      return Exit.isFailure(config) ? misconfigured() : detected();
    });
    // Same rule for Jira (ADR 0054): the Atlassian CLI is the input, its sign-in is an outcome.
    const jiraIssueDetection = Effect.gen(function* () {
      if (!(options.acliAvailable?.() ?? Bun.which('acli') !== null)) {
        return notDetected('The Atlassian CLI (acli) was not found on PATH, so Jira issues cannot be observed.');
      }
      const config = yield* Effect.exit(
        readMergedAiUsageConfigFrom(options.configCwd).pipe(Effect.provideService(LocalHistoryStorage, storage)),
      );
      return Exit.isFailure(config) ? misconfigured() : detected();
    });
    const desktopWake = createDesktopWakeLedger();
    const sources: ScheduledSource[] = [
      createSessionSource({
        adapter: () => harnessAdapter('claude.sessions'),
        dbPath,
        detect: detections.claude,
        id: 'claude.sessions',
        label: 'Claude sessions',
        machine,
        now: options.now ?? (() => new Date()),
        storage,
      }),
      createSessionSource({
        adapter: () => harnessAdapter('codex.sessions'),
        dbPath,
        detect: detections.codex,
        id: 'codex.sessions',
        label: 'Codex sessions',
        machine,
        now: options.now ?? (() => new Date()),
        storage,
      }),
      createSessionSource({
        adapter: () => harnessAdapter('opencode.sessions'),
        dbPath,
        detect: detections.opencode,
        id: 'opencode.sessions',
        label: 'OpenCode sessions',
        machine,
        now: options.now ?? (() => new Date()),
        storage,
      }),
      createSessionSource({
        adapter: () =>
          cursorOptions(storage, options.configCwd).pipe(
            Effect.flatMap((cursorCsv) => {
              const adapter = selectedHarnessAdapters({
                harness: 'cursor',
                includeCursor: true,
                ...(cursorCsv === undefined ? {} : { cursorCsv }),
              })[0];
              return adapter
                ? Effect.succeed(adapter)
                : Effect.fail(sourceFailure('cursor.sessions', new Error('Missing Cursor adapter')));
            }),
          ),
        dbPath,
        detect: detections.cursor,
        id: 'cursor.sessions',
        label: 'Cursor sessions',
        machine,
        now: options.now ?? (() => new Date()),
        storage,
      }),
      createProviderQuotaSource({
        dbPath,
        detect: quotaDetection,
        id: 'codex.usage-limits',
        machine,
        options,
        storage,
      }),
      createProviderQuotaSource({
        dbPath,
        detect: claudeQuotaDetection,
        id: 'claude.usage-limits',
        machine,
        options,
        quotaOptions: {
          // No Claude quota history exists locally, so there is nothing to backfill.
          backfillSource: null,
          identity: CLAUDE_QUOTA_SOURCE_IDENTITY,
          // The CLI version, or its typed startup refusal, lands on the read's `quota.refresh` hop.
          liveSource: quotaHelperSources.claude,
        },
        storage,
      }),
      createProviderQuotaSource({
        dbPath,
        detect: opencodeQuotaDetection,
        id: 'opencode.usage-limits',
        machine,
        options,
        quotaOptions: {
          backfillSource: null,
          identity: OPENCODE_QUOTA_SOURCE_IDENTITY,
          liveSource: quotaHelperSources.opencode,
        },
        storage,
      }),
      createRtkSource({
        dbPath,
        detect: detections.rtk,
        machine,
        storage,
      }),
      // Before the fact producers it feeds; the registry map keeps this order for the startup runs.
      createClaudeDesktopSessionSource({
        dbPath,
        desktopWake,
        detect: detections.claudeDesktop,
        machine,
        now: options.now ?? (() => new Date()),
        storage,
      }),
      createExecutorCapabilitiesSource({
        dbPath,
        detect: executorDetection,
        machine,
        now: options.now ?? (() => new Date()),
        observation: options.executorObservation,
      }),
      consumingDesktopTargets(
        desktopWake,
        'checkouts.status',
        createCheckoutStatusSource({
          dbPath,
          desktopWake,
          detect: checkoutStatusDetection,
          machine,
          now: options.now ?? (() => new Date()),
          options,
        }),
      ),
      consumingDesktopTargets(
        desktopWake,
        'github.pull-requests',
        createPullRequestSource({
          dbPath,
          desktopWake,
          detect: pullRequestDetection,
          machine,
          now: options.now ?? (() => new Date()),
          options,
          storage,
        }),
      ),
      consumingDesktopTargets(
        desktopWake,
        'jira.issues',
        createJiraIssueSource({
          dbPath,
          desktopWake,
          detect: jiraIssueDetection,
          machine,
          now: options.now ?? (() => new Date()),
          options,
          storage,
        }),
      ),
    ];
    const registry = new Map(sources.map((source) => [source.id, source] as const));
    if (
      registry.size !== collectionSourceDefinitions.length ||
      collectionSourceDefinitions.some(({ id }) => !registry.has(id))
    ) {
      return yield* Effect.die(new Error('The scheduled source registry does not match the source catalogue.'));
    }
    return registry;
  });

export const noSourceProgress: SourceRunContext['reportProgress'] = () => Effect.void;
