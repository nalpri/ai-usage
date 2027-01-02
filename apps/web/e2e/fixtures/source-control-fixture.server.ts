import {
  collectionSourceDefinitions,
  parseSourceControlSnapshot,
  type ReportPublishedEvent,
  type SourceControlCommand,
  type SourceControlView,
} from '@ai-usage/report-core/source-control';

/**
 * The collection sources of an engine that reads nothing. A run stays until its source is switched off, so a test can
 * look at it. It then ends soon and publishes a new revision.
 */

const INSTANCE_ID = 'e2e-usage-engine';
const REVISION_SUFFIX = '3142669549a734c6e527c1a0522e89d2';
const PAUSE_SETTLE_MS = 250;

type Source = SourceControlView['sources'][number];

export type SourceControlNews =
  | { readonly event: 'report-published'; readonly publication: ReportPublishedEvent }
  | { readonly event: 'snapshot'; readonly snapshot: SourceControlView };

export interface SourceControlFixture {
  readonly carryOut: (command: SourceControlCommand) => SourceControlView;
  /** Tells what changes from now on, until the function that it gives is called. */
  readonly follow: (listener: (news: SourceControlNews) => void) => () => void;
  readonly snapshot: () => SourceControlView;
}

const publicationOf = (generation: number, publishedAt: string): SourceControlView['publication'] => ({
  acknowledgedRequestGeneration: generation,
  dirty: false,
  dirtyGeneration: generation,
  lastOutcome: 'success',
  lastPublishedAt: publishedAt,
  pendingDemand: false,
  publishedGeneration: generation,
  queued: false,
  requestedGeneration: generation,
  revision: `e2e-revision-${generation}-${REVISION_SUFFIX}`,
  rtkCompletedGeneration: generation,
  rtkRequiredGeneration: generation,
  running: false,
});

const lifecycleAfterSwitch = (isRunning: boolean, enabled: boolean): Source['lifecycle'] => {
  if (isRunning && !enabled) {
    return 'pausing';
  }
  return enabled ? 'scheduled' : 'dormant';
};

export const createSourceControlFixture = (): SourceControlFixture => {
  const listeners = new Set<(news: SourceControlNews) => void>();
  let publicationGeneration = 1;
  let endOfRun: ReturnType<typeof setTimeout> | undefined;
  let current = parseSourceControlSnapshot({
    generatedAt: new Date().toISOString(),
    generation: 1,
    instanceId: INSTANCE_ID,
    publication: publicationOf(publicationGeneration, new Date().toISOString()),
    queueDepth: 0,
    runningCount: 0,
    sources: collectionSourceDefinitions.map((definition) => ({
      availability: 'detected',
      cadenceMs: definition.cadenceMs,
      id: definition.id,
      label: definition.label,
      lastOutcome: 'success',
      lifecycle: 'scheduled',
      nextDueAt: new Date(Date.now() + definition.cadenceMs).toISOString(),
      policy: 'enabled',
      reason: { code: 'none' },
      warnings: [],
    })),
  });

  const tell = (news: SourceControlNews): void => {
    for (const listener of listeners) {
      listener(news);
    }
  };
  const change = (changed: Partial<SourceControlView>): void => {
    current = parseSourceControlSnapshot({
      ...current,
      ...changed,
      generatedAt: new Date().toISOString(),
      generation: current.generation + 1,
    });
    tell({ event: 'snapshot', snapshot: current });
  };
  const withSource = (sourceId: Source['id'], update: (source: Source) => Source): SourceControlView['sources'] =>
    current.sources.map((source) => (source.id === sourceId ? update(source) : source));

  const publish = (): void => {
    publicationGeneration += 1;
    const publishedAt = new Date().toISOString();
    const publication = publicationOf(publicationGeneration, publishedAt);
    change({ publication });
    tell({
      event: 'report-published',
      publication: {
        instanceId: INSTANCE_ID,
        publishedAt,
        revision: publication.revision ?? '',
        sourceControlGeneration: current.generation,
      },
    });
  };

  const end = (sourceId: Source['id']): void => {
    const finishedAt = new Date().toISOString();
    change({
      runningCount: 0,
      sources: withSource(sourceId, ({ progress: _progress, ...source }) => ({
        ...source,
        durationMs: PAUSE_SETTLE_MS,
        lastFinishedAt: finishedAt,
        lastOutcome: 'success',
        lastSuccessAt: finishedAt,
        lifecycle: source.policy === 'enabled' ? 'scheduled' : 'dormant',
      })),
    });
    publish();
  };
  const endSoon = (sourceId: Source['id']): void => {
    clearTimeout(endOfRun);
    endOfRun = setTimeout(() => end(sourceId), PAUSE_SETTLE_MS);
  };
  const run = (sourceId: Source['id']): void => {
    clearTimeout(endOfRun);
    change({
      runningCount: 1,
      sources: withSource(sourceId, (source) => ({
        ...source,
        lastStartedAt: new Date().toISOString(),
        lifecycle: 'running',
        progress: { message: 'Reading isolated fixture history', phase: 'reading' },
      })),
    });
  };
  const runAll = (): void => {
    const first = current.sources.find(({ policy }) => policy === 'enabled');
    if (first) {
      run(first.id);
      endSoon(first.id);
    }
  };
  const switchSource = (sourceId: Source['id'], enabled: boolean): void => {
    const isRunning = current.sources.find(({ id }) => id === sourceId)?.lifecycle === 'running';
    change({
      sources: withSource(sourceId, (source) => ({
        ...source,
        lifecycle: lifecycleAfterSwitch(isRunning, enabled),
        policy: enabled ? 'enabled' : 'disabled',
        reason: enabled ? { code: 'none' } : { code: 'policy-disabled' },
      })),
    });
    if (isRunning && !enabled) {
      endSoon(sourceId);
    }
  };

  return {
    carryOut: (command) => {
      switch (command.command) {
        case 'run-now':
          run(command.sourceId);
          break;
        case 'set-enabled':
          switchSource(command.sourceId, command.enabled);
          break;
        case 'run-all':
          runAll();
          break;
        default:
          change({});
      }
      return current;
    },
    follow: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => current,
  };
};
