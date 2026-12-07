import { stat } from 'node:fs/promises';
import path from 'node:path';
import { CHECKOUT_STATUS_DEFAULTS, observeCheckoutStatus } from '@ai-usage/local-collectors/checkout-status';
import type { PullRequestLink } from '@ai-usage/local-collectors/github-pull-requests';
import type { LocalHistoryStorage as LocalHistoryStorageService } from '@ai-usage/local-machine/local-history';
import { projectSourcePathFromId } from '@ai-usage/report-core/project-group';
import type { UsageMachine } from '@ai-usage/report-core/snapshot';
import type { SourceDetectionResult } from '@ai-usage/report-core/source-control';
import {
  importCheckoutStatusObservations,
  MAX_WORK_FACT_QUERY_LIMIT,
  queryCurrentServedLocalProjectSources,
  queryLatestPullRequestObservations,
  recordWorkFactRun,
  type ServedLocalProjectSource,
  type UsageStoreError,
  type WorkFactSourceId,
} from '@ai-usage/usage-store/writer';
import { Effect } from 'effect';
import {
  abortIfRequested,
  collectionSource,
  reportProgress,
  type ScheduledSource,
  type SourceAdapterOptions,
  type SourceRunError,
  sourceFailure,
  sourceUnavailableResult,
} from './collection-source';
import {
  type DesktopWakeLedger,
  type DesktopWakeTarget,
  desktopWorkFactTargets,
  pullRequestLinkKey,
  queryDesktopWorkFactSessions,
} from './desktop-work-fact-wake';

const usableLocalPath = (value: string): boolean => path.isAbsolute(value) && !value.includes('\0');

/**
 * The checkouts a run observes: every canonical path the served local Project sources decode to,
 * then every linked worktree (the physical path of a source whose published id names another
 * path), the plan ADR 0044 introduced and ADR 0051 keeps, then the injected candidates. Resolved
 * so `/a/b/` and `/a/b` are one checkout; a path appears once.
 */
const candidateCheckoutPaths = (
  sources: readonly ServedLocalProjectSource[],
  machineId: string,
  injected: readonly string[] = [],
): string[] => {
  const canonical = new Set<string>();
  const worktrees = new Set<string>();
  for (const source of sources) {
    if (source.machineId !== machineId || !usableLocalPath(source.sourcePath)) {
      continue;
    }
    const localPath = path.resolve(source.sourcePath);
    const published =
      source.projectSourceId === null ? null : projectSourcePathFromId(source.projectSourceId, machineId);
    const canonicalPath = published !== null && usableLocalPath(published) ? path.resolve(published) : localPath;
    canonical.add(canonicalPath);
    if (localPath !== canonicalPath) {
      worktrees.add(localPath);
    }
  }
  const ordered = [...canonical];
  for (const worktree of worktrees) {
    if (!canonical.has(worktree)) {
      ordered.push(worktree);
    }
  }
  for (const candidate of injected) {
    if (!usableLocalPath(candidate)) {
      continue;
    }
    const resolved = path.resolve(candidate);
    if (!ordered.includes(resolved)) {
      ordered.push(resolved);
    }
  }
  return ordered;
};

/** A store or revision that does not exist yet means "no served inputs", not a failed run. */
export const servedInputsOrEmpty = <Value>(
  sourceId: WorkFactSourceId,
  read: Effect.Effect<Value, UsageStoreError>,
  empty: Value,
): Effect.Effect<Value, SourceRunError> =>
  read.pipe(
    Effect.catch((error) =>
      error.reason === 'revision-unavailable' || error.reason === 'store-missing'
        ? Effect.succeed(empty)
        : Effect.fail(sourceFailure(sourceId, error)),
    ),
  );

export interface DesktopWorkFactInputs {
  readonly declarations: readonly { readonly pullRequestKey: string; readonly sessionKey: string }[];
  readonly declarationsTruncated: boolean;
  /** Jira keys written in the sessions' branch names (ADR 0054), never read from titles or paths. */
  readonly jiraKeys: readonly string[];
  readonly links: readonly PullRequestLink[];
  readonly paths: readonly string[];
  readonly warnings: readonly { readonly code: string; readonly message: string }[];
}

const NO_DESKTOP_WORK_FACT_INPUTS: DesktopWorkFactInputs = {
  declarations: [],
  declarationsTruncated: false,
  jiraKeys: [],
  links: [],
  paths: [],
  warnings: [],
};

const normalizedLinkKey = (link: PullRequestLink): string =>
  pullRequestLinkKey({
    host: link.host.trim().toLowerCase(),
    number: link.number,
    repository: link.repository.trim().toLowerCase(),
  });

/**
 * Leaves out the links whose latest stored observation already showed the pull request merged,
 * with its status history. A merge is terminal: re-reading it every cadence for the fourteen days a
 * session stays active spends `gh` calls to learn nothing. Only a successful latest read counts; a
 * failed read after a merge, a merged read whose history was not established (older observations
 * included, read once more to backfill it), or no observation at all keeps the link in the batch.
 * A store that cannot be consulted keeps every link and says so.
 */
const withoutMergedLinks = (
  dbPath: string,
  machineId: string,
  links: readonly PullRequestLink[],
): Effect.Effect<Pick<DesktopWorkFactInputs, 'links' | 'warnings'>> =>
  Effect.gen(function* () {
    const merged = new Set<string>();
    for (let start = 0; start < links.length; start += MAX_WORK_FACT_QUERY_LIMIT) {
      const { items } = yield* queryLatestPullRequestObservations({
        dbPath,
        limit: MAX_WORK_FACT_QUERY_LIMIT,
        links: links.slice(start, start + MAX_WORK_FACT_QUERY_LIMIT),
        machineId,
      });
      for (const { latest } of items) {
        if (latest.outcome === 'observed' && latest.state === 'MERGED' && latest.history != null) {
          merged.add(normalizedLinkKey({ host: latest.host, number: latest.number, repository: latest.repository }));
        }
      }
    }
    return { links: links.filter((link) => !merged.has(normalizedLinkKey(link))), warnings: [] };
  }).pipe(
    Effect.catch(() =>
      Effect.succeed({
        links,
        warnings: [
          {
            code: 'merged-links-unread',
            message:
              'Stored pull request observations could not be read; merged pull requests are re-observed this run.',
          },
        ],
      }),
    ),
  );

/**
 * What the Claude Desktop sessions active in the last fourteen days named: `worktreePath ?? cwd`
 * as the checkout, `prs[]` as the pull requests, the Jira keys written in their branch names as
 * the issues, most recently active session first, each once.
 * The Work read attaches facts only to these families, so they lead the served inputs under the
 * per-run bounds. A store that does not exist yet means no candidates; a read that fails for any
 * other reason also yields none and is said in a warning, so the run goes on with the served and
 * injected inputs instead of failing because of a table it does not own. The targets read are
 * handed to the wake ledger for the reading producer.
 */
export const desktopWorkFactInputs = (input: {
  readonly dbPath: string;
  readonly desktopWake: DesktopWakeLedger;
  readonly machineId: string;
  readonly now: () => Date;
  readonly producer: DesktopWakeTarget;
}): Effect.Effect<DesktopWorkFactInputs> =>
  queryDesktopWorkFactSessions({ dbPath: input.dbPath, machineId: input.machineId, now: input.now() }).pipe(
    Effect.flatMap(({ observations, skipped, truncated }) => {
      const targets = desktopWorkFactTargets(observations);
      input.desktopWake.read(input.producer, targets);
      return withoutMergedLinks(input.dbPath, input.machineId, targets.links).pipe(
        Effect.map(
          (open): DesktopWorkFactInputs => ({
            declarations: targets.declarations,
            declarationsTruncated: truncated || skipped > 0 || targets.invalidDeclarations,
            jiraKeys: targets.jiraKeys,
            links: open.links,
            paths: targets.paths,
            warnings: open.warnings,
          }),
        ),
      );
    }),
    Effect.catch((error) =>
      Effect.succeed<DesktopWorkFactInputs>(
        error.reason === 'store-missing'
          ? NO_DESKTOP_WORK_FACT_INPUTS
          : {
              ...NO_DESKTOP_WORK_FACT_INPUTS,
              warnings: [
                {
                  code: 'desktop-sessions-unread',
                  message:
                    'Claude Desktop sessions could not be read; only served and injected inputs were observed this run.',
                },
              ],
            },
      ),
    ),
  );

export const createCheckoutStatusSource = (input: {
  dbPath: string;
  desktopWake: DesktopWakeLedger;
  detect: Effect.Effect<SourceDetectionResult>;
  machine: UsageMachine;
  now: () => Date;
  options: SourceAdapterOptions;
}): ScheduledSource =>
  collectionSource({
    dbPath: input.dbPath,
    detect: input.detect,
    id: 'checkouts.status',
    servedProjection: 'when-moved',
    run: (context) =>
      // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
      Effect.gen(function* () {
        yield* reportProgress(context, { phase: 'discovering' });
        const availability = yield* input.detect;
        if (availability.availability !== 'detected') {
          return sourceUnavailableResult();
        }
        const served = yield* servedInputsOrEmpty(
          'checkouts.status',
          queryCurrentServedLocalProjectSources({ dbPath: input.dbPath }).pipe(Effect.map(({ sources }) => sources)),
          [] as readonly ServedLocalProjectSource[],
        );
        const desktop = yield* desktopWorkFactInputs({
          dbPath: input.dbPath,
          desktopWake: input.desktopWake,
          machineId: input.machine.id,
          now: input.now,
          producer: 'checkouts.status',
        });
        const injected = input.options.workFactInputs?.candidateCheckoutPaths
          ? yield* input.options.workFactInputs.candidateCheckoutPaths()
          : [];
        // Desktop checkouts first, then the served plan and the injected candidates, each path once.
        const candidates = [
          ...new Set([
            ...candidateCheckoutPaths([], input.machine.id, desktop.paths),
            ...candidateCheckoutPaths(served, input.machine.id, injected),
          ]),
        ];
        let paths = candidates;
        if (candidates.length > CHECKOUT_STATUS_DEFAULTS.maxPaths) {
          const probes = yield* Effect.forEach(
            candidates,
            (candidate) =>
              abortIfRequested(context.signal).pipe(
                Effect.andThen(
                  Effect.tryPromise({
                    try: async () => {
                      try {
                        await stat(candidate);
                        return { candidate, exists: true };
                      } catch (cause) {
                        if (
                          cause !== null &&
                          typeof cause === 'object' &&
                          'code' in cause &&
                          (cause.code === 'ENOENT' || cause.code === 'ENOTDIR')
                        ) {
                          return { candidate, exists: false };
                        }
                        throw cause;
                      }
                    },
                    catch: (cause) => sourceFailure('checkouts.status', cause),
                  }),
                ),
              ),
            { concurrency: 8 },
          );
          paths = [...probes.filter(({ exists }) => exists), ...probes.filter(({ exists }) => !exists)].map(
            ({ candidate }) => candidate,
          );
        }
        yield* reportProgress(context, { completed: 0, phase: 'reading', total: paths.length });
        const batch = yield* observeCheckoutStatus({
          machineId: input.machine.id,
          now: input.now,
          paths,
          ...(input.options.workFactProcessRunner === undefined ? {} : { run: input.options.workFactProcessRunner }),
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        });
        yield* abortIfRequested(context.signal);
        yield* reportProgress(context, { completed: 0, phase: 'importing', total: batch.observations.length });
        yield* importCheckoutStatusObservations({ dbPath: input.dbPath, observations: batch.observations }).pipe(
          Effect.mapError((cause) => sourceFailure('checkouts.status', cause)),
        );
        const observed = batch.observations.filter(({ outcome }) => outcome === 'observed').length;
        const missing = batch.observations.filter(({ outcome }) => outcome === 'missing').length;
        const notRepositories = batch.observations.filter(({ outcome }) => outcome === 'not-a-repository').length;
        const truncation = batch.truncated
          ? `Observed the first ${String(batch.observations.length)} of ${String(paths.length)} candidate checkouts.`
          : null;
        const message =
          [
            truncation,
            missing === 0
              ? null
              : `${String(missing)} known ${missing === 1 ? 'path no longer exists' : 'paths no longer exist'}.`,
            notRepositories === 0
              ? null
              : `${String(notRepositories)} known ${notRepositories === 1 ? 'path is not a repository' : 'paths are not repositories'}.`,
          ]
            .filter(Boolean)
            .join(' ') || null;
        yield* recordWorkFactRun({
          dbPath: input.dbPath,
          disabled: false,
          failed: batch.observations.length - observed - missing - notRepositories,
          machineId: input.machine.id,
          message,
          observed,
          ranAt: input.now(),
          sourceId: 'checkouts.status',
        }).pipe(Effect.mapError((cause) => sourceFailure('checkouts.status', cause)));
        return {
          inputCount: paths.length,
          outputCount: batch.observations.length,
          warnings: [
            ...desktop.warnings,
            ...(truncation === null ? [] : [{ code: 'checkouts-truncated', message: truncation }]),
          ],
        };
      }),
  });

/** The inputs of the process-backed work-fact sources (pull requests, Jira issues). */
export interface WorkFactSourceInput {
  dbPath: string;
  desktopWake: DesktopWakeLedger;
  detect: Effect.Effect<SourceDetectionResult>;
  machine: UsageMachine;
  now: () => Date;
  options: SourceAdapterOptions;
  storage: LocalHistoryStorageService;
}

export interface SourceWarning {
  code: string;
  message: string;
}
