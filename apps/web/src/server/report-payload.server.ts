import { perfEnabled } from '@ai-usage/report-core/perf-flag';
import { parseWebUsageEngineCommand, type WebUsageEngineCommand } from '@ai-usage/usage-engine-control';
import type { UsageEngineControlClient } from '@ai-usage/usage-engine-control/client';
import {
  type ServedReportRevisionManifest,
  type UsageStoreErrorReason,
  usageStoreErrorReasonFrom,
} from '@ai-usage/usage-store/reader';
import type {
  ReportActivityRangeResult,
  ReportActivitySelection,
  ReportUnavailableReason,
  RevisionUnavailableError,
} from '@ai-usage/web-contract/report';
import {
  parseReportRevision,
  reportManifestRequestFingerprint,
  type WebReportRevisionBootstrapResult,
  type WebReportRevisionManifest,
  type WebReportRevisionManifestResult,
} from '../lib/features/report/web-report-payload';
import { ReportRpcServiceError } from '../lib/server/rpc/report';
import { validateTrustedLocalRequest } from './local-request-trust.server';
import {
  type ExecuteUsageEngineCommandOptions,
  executeUsageEngineCommandToCompletion,
  UsageEngineCommandCompletionError,
} from './usage-engine-command.server';
import { resolveUsageEngineControlClientForServer } from './usage-engine-control-resolver.server';
import type { UsageReadModel, UsageReadModelCallOptions } from './usage-read-model.server';
import { resolveUsageReadModelForServer } from './usage-read-model-resolver.server';

const UNAVAILABLE_MESSAGE = 'Report data is unavailable.';

export const reportPerfEnabled = (): boolean => perfEnabled(process.env);

const toWebManifest = (manifest: ServedReportRevisionManifest): WebReportRevisionManifest => ({
  captureFingerprint: manifest.captureFingerprint,
  expiresAt: manifest.expiresAt,
  generatedAt: manifest.generatedAt,
  publishedAt: manifest.publishedAt,
  revision: parseReportRevision(manifest.revision),
  rowsBytes: manifest.rowsBytes,
  supportBytes: manifest.supportBytes,
});

const usageStoreReportReasons: Partial<Record<UsageStoreErrorReason, ReportUnavailableReason>> = {
  busy: 'store-busy',
  corrupt: 'store-corrupt',
  'revision-unavailable': 'no-publication',
  'schema-too-new': 'store-newer',
  'schema-too-old': 'store-older',
  'store-missing': 'no-store',
};

/**
 * Maps a report read failure to the closed reason the browser presents. Only the token crosses the
 * boundary: the store error message names the database path and never leaves the server.
 */
export const reportUnavailableReasonFor = (cause: unknown): ReportUnavailableReason => {
  const storeReason = usageStoreErrorReasonFrom(cause);
  return (storeReason === undefined ? undefined : usageStoreReportReasons[storeReason]) ?? 'read-failed';
};

const revisionUnavailableError = (cause: unknown): RevisionUnavailableError => ({
  message: UNAVAILABLE_MESSAGE,
  reason: reportUnavailableReasonFor(cause),
  tag: 'RevisionUnavailable',
});

const revisionUnavailable = (cause: unknown): Extract<WebReportRevisionManifestResult, { readonly ok: false }> => ({
  error: revisionUnavailableError(cause),
  ok: false,
  requestFingerprint: reportManifestRequestFingerprint,
});

export const getReportRevisionManifestForServer = async (
  readModel?: Pick<UsageReadModel, 'readCurrentManifest'>,
  resolveReadModel: () => Promise<Pick<UsageReadModel, 'readCurrentManifest'>> = resolveUsageReadModelForServer,
  options: UsageReadModelCallOptions = {},
): Promise<WebReportRevisionManifestResult> => {
  try {
    options.signal?.throwIfAborted();
    const activeReadModel = readModel ?? (await resolveReadModel());
    const manifest = toWebManifest(await activeReadModel.readCurrentManifest(options));
    options.signal?.throwIfAborted();
    return {
      manifest,
      ok: true,
      requestFingerprint: reportManifestRequestFingerprint,
    };
  } catch (cause) {
    options.signal?.throwIfAborted();
    return revisionUnavailable(cause);
  }
};

export const getReportRevisionBootstrapForServer = async (
  readModel?: Pick<UsageReadModel, 'readCurrentBootstrap'>,
  resolveReadModel: () => Promise<Pick<UsageReadModel, 'readCurrentBootstrap'>> = resolveUsageReadModelForServer,
  options: UsageReadModelCallOptions = {},
): Promise<WebReportRevisionBootstrapResult> => {
  try {
    options.signal?.throwIfAborted();
    const activeReadModel = readModel ?? (await resolveReadModel());
    const { manifest, support } = await activeReadModel.readCurrentBootstrap(options);
    options.signal?.throwIfAborted();
    return {
      bootstrap: support,
      manifest: toWebManifest(manifest),
      ok: true,
      requestFingerprint: reportManifestRequestFingerprint,
    };
  } catch (cause) {
    options.signal?.throwIfAborted();
    return revisionUnavailable(cause);
  }
};

/**
 * The shell's activity range of the current revision for one selection. A store that cannot answer is
 * an answer with its closed reason, exactly like the manifest; only a cancellation propagates.
 */
export const getReportActivityRangeForServer = async (
  selection: ReportActivitySelection,
  readModel?: Pick<UsageReadModel, 'readCurrentActivityRange'>,
  resolveReadModel: () => Promise<Pick<UsageReadModel, 'readCurrentActivityRange'>> = resolveUsageReadModelForServer,
  options: UsageReadModelCallOptions = {},
): Promise<ReportActivityRangeResult> => {
  try {
    options.signal?.throwIfAborted();
    const activeReadModel = readModel ?? (await resolveReadModel());
    const range = await activeReadModel.readCurrentActivityRange(selection, options);
    options.signal?.throwIfAborted();
    return { ok: true, range };
  } catch (cause) {
    options.signal?.throwIfAborted();
    return { error: revisionUnavailableError(cause), ok: false };
  }
};

type ReplaceProjectGroupsByReferenceCommand = Extract<
  WebUsageEngineCommand,
  { readonly command: 'replace-project-groups-by-reference' }
>;

export const saveProjectGroupsForServer = async (
  commandValue: ReplaceProjectGroupsByReferenceCommand,
  controlValue?: UsageEngineControlClient,
  executeToCompletion: (
    control: UsageEngineControlClient,
    command: ReplaceProjectGroupsByReferenceCommand,
    options?: ExecuteUsageEngineCommandOptions,
  ) => ReturnType<typeof executeUsageEngineCommandToCompletion> = executeUsageEngineCommandToCompletion,
  options?: ExecuteUsageEngineCommandOptions,
): Promise<{ readonly accepted: boolean }> => {
  const command = parseWebUsageEngineCommand(commandValue);
  if (command.command !== 'replace-project-groups-by-reference') {
    throw new Error('Expected a path-free project group reference command.');
  }
  const control = controlValue ?? (await resolveUsageEngineControlClientForServer());
  try {
    await executeToCompletion(control, command, options);
  } catch (error) {
    // The engine refuses a replacement read from groups that have changed since (ADR 0116): a conflict
    // the reader can act on. Every other failure keeps the unavailable answer.
    if (error instanceof UsageEngineCommandCompletionError && error.code === 'project-groups-stale') {
      throw new ReportRpcServiceError(
        'Conflict',
        'Project groups changed since this report was read. Save again once it shows the new data.',
        'project-groups-stale',
      );
    }
    throw error;
  }
  return { accepted: true };
};

export const saveProjectGroupsFromRequestForServer = async (
  request: Request,
  command: ReplaceProjectGroupsByReferenceCommand,
  control?: UsageEngineControlClient,
  executeToCompletion?: (
    control: UsageEngineControlClient,
    command: ReplaceProjectGroupsByReferenceCommand,
    options?: ExecuteUsageEngineCommandOptions,
  ) => ReturnType<typeof executeUsageEngineCommandToCompletion>,
): Promise<{ readonly accepted: boolean }> => {
  const trustFailure = validateTrustedLocalRequest(request);
  if (trustFailure) {
    throw trustFailure;
  }
  return await saveProjectGroupsForServer(command, control, executeToCompletion, { signal: request.signal });
};
