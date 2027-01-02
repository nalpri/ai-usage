import {
  collectionSourceDefinitions,
  type SourceControlView,
  type SourcePublicationView,
} from '@ai-usage/report-core/source-control';
import { expect, test } from '@playwright/test';
import { hasPublishedItsStart, type SourceControlPort, settleCollectionSourcePolicies } from './collection-sources';

type CollectionSourceId = (typeof collectionSourceDefinitions)[number]['id'];
type EngineStep = (view: SourceControlView) => SourceControlView;

const restingView = (enabled: ReadonlySet<CollectionSourceId>): SourceControlView => ({
  generatedAt: '2026-12-06T12:00:00.000Z',
  generation: 1,
  instanceId: 'source-policy-settle',
  publication: {
    acknowledgedRequestGeneration: 4,
    dirty: false,
    dirtyGeneration: 0,
    lastOutcome: 'success',
    pendingDemand: false,
    publishedGeneration: 0,
    queued: false,
    requestedGeneration: 4,
    revision: 'settle-revision',
    rtkCompletedGeneration: 0,
    rtkRequiredGeneration: 0,
    running: false,
  },
  queueDepth: 0,
  runningCount: 0,
  sources: collectionSourceDefinitions.map((source) => ({
    availability: 'detected',
    cadenceMs: source.cadenceMs,
    id: source.id,
    label: source.label,
    lastOutcome: 'success',
    lifecycle: 'dormant',
    policy: enabled.has(source.id) ? 'enabled' : 'disabled',
    reason: { code: 'none' },
    warnings: [],
  })),
});

const withPublication = (view: SourceControlView, change: Partial<SourcePublicationView>): SourceControlView => ({
  ...view,
  publication: { ...view.publication, ...change },
});

/**
 * An engine whose state advances one step per snapshot read. A policy command takes four steps, in
 * the order the engine runs them: the policy flips, the policy is written, the publication is
 * requested, the publication request is acknowledged. Commands run in the order they were sent.
 * `afterFlip` adds steps between the flip of the given command (counted from 1) and its policy write.
 */
const createSteppedEngine = (
  initial: SourceControlView,
  afterFlip: (command: number) => readonly EngineStep[] = () => [],
) => {
  let view = initial;
  let commands = 0;
  const steps: EngineStep[] = [];
  const port: SourceControlPort = {
    read: () => {
      const step = steps.shift();
      if (step) {
        view = step(view);
      }
      return Promise.resolve(view);
    },
    setEnabled: (sourceId, enabled) => {
      commands += 1;
      steps.push(
        (current) => ({
          ...current,
          sources: current.sources.map((source) =>
            source.id === sourceId ? { ...source, policy: enabled ? 'enabled' : 'disabled' } : source,
          ),
        }),
        ...afterFlip(commands),
        (current) => current,
        (current) => withPublication(current, { requestedGeneration: current.publication.requestedGeneration + 1 }),
        (current) =>
          withPublication(current, { acknowledgedRequestGeneration: current.publication.requestedGeneration }),
      );
      return Promise.resolve();
    },
  };
  return { port, unappliedSteps: () => steps.length };
};

const firstSource = collectionSourceDefinitions[0]?.id;
const secondSource = collectionSourceDefinitions[1]?.id;

test('returns only after the publication of every command it sent, though the policy flips first', async () => {
  if (!(firstSource && secondSource)) {
    throw new Error('The collection source catalogue must declare two sources');
  }
  // The snapshot read right after a policy flip shows the flipped policy and no pending publication
  // request: that command has not requested its publication yet.
  const engine = createSteppedEngine(restingView(new Set([firstSource, secondSource])));

  const settled = await settleCollectionSourcePolicies(engine.port, () => false, true);

  expect(engine.unappliedSteps()).toBe(0);
  expect(settled.publication.acknowledgedRequestGeneration).toBe(6);
  expect(settled.sources.every(({ policy }) => policy === 'disabled')).toBe(true);
});

test('returns only after the publication of its last command, though a source run published in between', async () => {
  if (!(firstSource && secondSource)) {
    throw new Error('The collection source catalogue must declare two sources');
  }
  // A source run that changes the served data raises the requested generation too. Here one
  // finishes and publishes after the second command flipped its policy and before that command
  // requested its publication.
  const sourceRunPublished: readonly EngineStep[] = [
    (current) =>
      withPublication(current, {
        dirty: true,
        dirtyGeneration: current.publication.dirtyGeneration + 1,
        requestedGeneration: current.publication.requestedGeneration + 1,
      }),
    (current) =>
      withPublication(current, {
        acknowledgedRequestGeneration: current.publication.requestedGeneration,
        dirty: false,
        publishedGeneration: current.publication.dirtyGeneration,
      }),
  ];
  const engine = createSteppedEngine(restingView(new Set([firstSource, secondSource])), (command) =>
    command === 2 ? sourceRunPublished : [],
  );

  const settled = await settleCollectionSourcePolicies(engine.port, () => false, true);

  expect(engine.unappliedSteps()).toBe(0);
  expect(settled.publication.acknowledgedRequestGeneration).toBe(7);
});

test('sends nothing when every policy already holds', async () => {
  const engine = createSteppedEngine(restingView(new Set()));
  let commands = 0;
  const settled = await settleCollectionSourcePolicies(
    {
      read: engine.port.read,
      setEnabled: async (sourceId, enabled) => {
        commands += 1;
        await engine.port.setEnabled(sourceId, enabled);
      },
    },
    () => false,
    true,
  );

  expect(commands).toBe(0);
  expect(settled.publication.acknowledgedRequestGeneration).toBe(4);
});

test('tells the first collection from the report that the engine publishes before it', () => {
  const beforeTheFirstSource = restingView(new Set(['claude.sessions', 'codex.sessions']));
  const lookedAt = (ids: readonly CollectionSourceId[]): SourceControlView => ({
    ...beforeTheFirstSource,
    sources: beforeTheFirstSource.sources.map((source) =>
      ids.includes(source.id) ? { ...source, lastFinishedAt: '2026-12-06T12:00:00.000Z' } : source,
    ),
  });
  const complete = lookedAt(['claude.sessions', 'codex.sessions']);

  expect(hasPublishedItsStart(beforeTheFirstSource)).toBe(false);
  expect(hasPublishedItsStart(lookedAt(['claude.sessions']))).toBe(false);
  expect(hasPublishedItsStart(withPublication(complete, { dirty: true, dirtyGeneration: 1 }))).toBe(false);
  expect(hasPublishedItsStart(complete)).toBe(true);
});

test('does not wait for a source that is not on the machine, nor for an engine that found none yet', () => {
  const view = restingView(new Set(['claude.sessions', 'cursor.sessions']));
  const without = (absent: readonly CollectionSourceId[]): SourceControlView => ({
    ...view,
    sources: view.sources.map((source) =>
      absent.includes(source.id)
        ? { ...source, availability: 'not-detected' }
        : { ...source, lastFinishedAt: '2026-12-06T12:00:00.000Z' },
    ),
  });

  expect(hasPublishedItsStart(without(['cursor.sessions']))).toBe(true);
  expect(hasPublishedItsStart(without(['claude.sessions', 'cursor.sessions']))).toBe(false);
});
