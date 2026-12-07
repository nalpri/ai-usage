import { annotateWideEventIfAvailable } from '@ai-usage/effect-runtime';
import {
  ClaudeQuotaCollectionError,
  createClaudeAgentSdkBatchSource,
  createOpenCodeUsageLimitsBatchSource,
  OpenCodeQuotaCollectionError,
} from '@ai-usage/local-collectors';
import {
  LocalHistoryStorage,
  type LocalHistoryStorage as LocalHistoryStorageService,
} from '@ai-usage/local-machine/local-history';
import type { UsageMachine } from '@ai-usage/report-core/snapshot';
import { type SourceDetectionResult, sourceControlBounds } from '@ai-usage/report-core/source-control';
import { Effect } from 'effect';
import {
  collectionSource,
  reportProgress,
  type ScheduledSource,
  type SourceAdapterOptions,
  sourceFailure,
  sourceUnavailableResult,
} from './collection-source';
import type { ProviderQuotaRuntimeOptions } from './provider-quota';
import { refreshLocalProviderQuotas } from './provider-quota';

const MISSING_QUOTA_HELPER_DIRECTORY = 'No engine-owned working directory was given for the quota helper.';

/** The Claude and OpenCode live quota reads, run from the helper directory or refused as `unsupported` without it. */
export const createQuotaHelperSources = (options: SourceAdapterOptions) => {
  const directory = options.quotaHelperDirectory;
  if (directory === undefined) {
    const refusal = { message: MISSING_QUOTA_HELPER_DIRECTORY, reason: 'unsupported' } as const;
    return {
      claude: { collect: () => Effect.fail(new ClaudeQuotaCollectionError(refusal)) },
      opencode: { collect: () => Effect.fail(new OpenCodeQuotaCollectionError(refusal)) },
    };
  }
  const { openClaudeQuery, runOpenCode } = options.quotaHelperProcesses ?? {};
  return {
    claude: createClaudeAgentSdkBatchSource({
      annotate: annotateWideEventIfAvailable,
      ...(openClaudeQuery === undefined ? {} : { openQuery: openClaudeQuery }),
      workingDirectory: directory,
    }),
    opencode: createOpenCodeUsageLimitsBatchSource({
      ...(runOpenCode === undefined ? {} : { run: runOpenCode }),
      workingDirectory: directory,
    }),
  };
};

export const createProviderQuotaSource = (input: {
  dbPath: string;
  detect: Effect.Effect<SourceDetectionResult>;
  /** Provider-specific refresh overrides: identity and sources. Codex passes none and keeps its defaults. */
  quotaOptions?: ProviderQuotaRuntimeOptions;
  id: 'codex.usage-limits' | 'claude.usage-limits' | 'opencode.usage-limits';
  machine: UsageMachine;
  options: SourceAdapterOptions;
  storage: LocalHistoryStorageService;
}): ScheduledSource =>
  collectionSource({
    dbPath: input.dbPath,
    detect: input.detect,
    id: input.id,
    servedProjection: 'when-moved',
    run: (context) =>
      Effect.gen(function* () {
        yield* reportProgress(context, { phase: 'reading' });
        const availability = yield* input.detect;
        if (availability.availability !== 'detected') {
          return sourceUnavailableResult();
        }
        const result = yield* refreshLocalProviderQuotas({
          dbPath: input.dbPath,
          machine: input.machine,
          options: {
            // Per-source defaults first, caller injection second: a test that stubs a live source must
            // still win, while the provider identity this source was built with survives untouched.
            ...input.quotaOptions,
            ...input.options.providerQuotaOptions,
            liveCadenceMs: 0,
            ...(input.options.now === undefined ? {} : { now: input.options.now }),
          },
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        }).pipe(
          Effect.provideService(LocalHistoryStorage, input.storage),
          Effect.mapError((cause) => sourceFailure(input.id, cause)),
        );
        const warnings = result.warnings
          .slice(0, sourceControlBounds.maxWarningsPerSource)
          .map((message) => ({ code: 'provider-warning', message }));
        return {
          inputCount: result.latest.length,
          outputCount: result.latest.length,
          warnings,
        };
      }),
  });
