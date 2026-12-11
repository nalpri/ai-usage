import { readWorkJournalSourcesAt } from '@ai-usage/local-machine/work-journal-sources';
import { assembleWorkJournal, type WorkJournal } from '@ai-usage/report-core/work-journal';
import { resolveUsageWebRuntimePaths } from './usage-runtime-paths.server';

/**
 * The server side of `work.journal` (ADR 0120): one live, read-only pass over the harness files of
 * a home directory, assembled into the Journal. It opens no store, writes nothing and never goes
 * through the control plane. The home is the one the engine's collectors read
 * (`resolveUsageWebRuntimePaths`, so `AI_USAGE_HOME` and isolated runtimes apply); the e2e runtime
 * passes its disposable fixture home instead, and the demo never reaches this module.
 */

export interface WorkJournalServerOptions {
  /** The home whose harness directories are read; by default the runtime's usage home. */
  readonly homeDirectory?: string;
  readonly now?: () => number;
  readonly signal?: AbortSignal;
}

export const readWorkJournalForServer = async (options: WorkJournalServerOptions = {}): Promise<WorkJournal> => {
  options.signal?.throwIfAborted();
  const now = (options.now ?? Date.now)();
  const home = options.homeDirectory ?? resolveUsageWebRuntimePaths().homeDirectory;
  const reads = await readWorkJournalSourcesAt(
    home,
    options.signal === undefined ? { now } : { now, signal: options.signal },
  );
  options.signal?.throwIfAborted();
  return assembleWorkJournal(reads, now);
};
