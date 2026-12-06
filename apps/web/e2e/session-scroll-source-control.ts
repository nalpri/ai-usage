import {
  collectionSourceDefinitions,
  parseSourceControlCommandResponse,
  parseSourceControlSnapshot,
  type SourceControlView,
} from '@ai-usage/report-core/source-control';
import type { APIRequestContext } from '@playwright/test';
import { expect } from './browser-test';

const SOURCE_CONTROL_COMMAND_PATH = '/api/source-control/command';
const SOURCE_CONTROL_EVENTS_PATH = '/api/source-control';
const SNAPSHOT_EVENT_LINE = 'event: snapshot';
const EVENT_DATA_PREFIX = 'data: ';
const FREEZE_TIMEOUT_MS = 60_000;

type CollectionSourceId = (typeof collectionSourceDefinitions)[number]['id'];

const disableCollectionSource = async (
  request: APIRequestContext,
  requestOrigin: string,
  sourceId: CollectionSourceId,
): Promise<void> => {
  const response = await request.post(SOURCE_CONTROL_COMMAND_PATH, {
    data: { command: 'set-enabled', enabled: false, sourceId },
    headers: { origin: requestOrigin },
  });
  const result = parseSourceControlCommandResponse(await response.json());
  if (!(response.ok() && result.ok)) {
    throw new Error('Could not disable the synthetic collection source');
  }
};

const snapshotFromFrame = (frame: string): SourceControlView | undefined => {
  const lines = frame.split('\n');
  const data = lines.find((line) => line.startsWith(EVENT_DATA_PREFIX));
  return lines.includes(SNAPSHOT_EVENT_LINE) && data !== undefined
    ? parseSourceControlSnapshot(JSON.parse(data.slice(EVENT_DATA_PREFIX.length)))
    : undefined;
};

/**
 * Reads the current source-control snapshot from the page's own event stream. Unlike a command
 * response, reading it asks the engine for nothing, so polling it adds no work to the engine.
 */
const readSourceControlSnapshot = async (requestOrigin: string): Promise<SourceControlView> => {
  const controller = new AbortController();
  try {
    const response = await fetch(new URL(SOURCE_CONTROL_EVENTS_PATH, requestOrigin), {
      headers: { accept: 'text/event-stream' },
      signal: controller.signal,
    });
    if (!(response.ok && response.body)) {
      throw new Error(`The source-control stream answered ${response.status}`);
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffered = '';
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) {
        throw new Error('The source-control stream ended before its first snapshot');
      }
      buffered += chunk.value;
      let boundary = buffered.indexOf('\n\n');
      while (boundary >= 0) {
        const snapshot = snapshotFromFrame(buffered.slice(0, boundary));
        if (snapshot) {
          return snapshot;
        }
        buffered = buffered.slice(boundary + 2);
        boundary = buffered.indexOf('\n\n');
      }
    }
  } finally {
    controller.abort();
  }
};

const isFrozen = (snapshot: SourceControlView): boolean => {
  const { publication } = snapshot;
  return (
    snapshot.sources.length === collectionSourceDefinitions.length &&
    snapshot.sources.every(({ lifecycle, policy }) => lifecycle === 'dormant' && policy === 'disabled') &&
    !(publication.dirty || publication.pendingDemand || publication.queued || publication.running) &&
    publication.publishedGeneration >= publication.dirtyGeneration &&
    publication.acknowledgedRequestGeneration >= publication.requestedGeneration &&
    snapshot.queueDepth === 0 &&
    snapshot.runningCount === 0
  );
};

const pollSnapshot = async (
  requestOrigin: string,
  settled: (snapshot: SourceControlView) => boolean,
  message: string,
): Promise<SourceControlView> => {
  let latest: SourceControlView | undefined;
  await expect
    .poll(
      async () => {
        latest = await readSourceControlSnapshot(requestOrigin);
        return settled(latest);
      },
      { message, timeout: FREEZE_TIMEOUT_MS },
    )
    .toBe(true);
  if (!latest) {
    throw new Error(message);
  }
  return latest;
};

/**
 * Disables every collection source and returns once the engine has applied and published all of
 * it, without asking the engine for more than that.
 *
 * Every disable, even of a source that is already disabled, costs the engine one publication, and
 * a command response only confirms admission: the engine queues commands and applies them one at
 * a time. Disabling every source on every call, and probing with yet another disable on every
 * poll, used to queue work faster than the engine applied it, until its bounded command queue
 * refused the next command as `engine-busy`. So this disables only what is still enabled, one
 * command at a time, and reads progress from the event stream instead.
 *
 * A disable changes its policy before it requests its publication, so a frozen snapshot can still
 * predate the last disable's publication. One last disable fences it: with every source dormant,
 * only commands request publications, the engine applies them in admission order, and so a
 * publication request newer than the frozen snapshot, once acknowledged, proves every earlier
 * command has published.
 */
export const freezeSessionScrollCollectionSources = async (
  request: APIRequestContext,
  requestOrigin: string,
): Promise<string> => {
  const probeSource = collectionSourceDefinitions[0];
  if (!probeSource) {
    throw new Error('The production fixture must declare at least one collection source');
  }
  let snapshot = await readSourceControlSnapshot(requestOrigin);
  for (const { id } of collectionSourceDefinitions) {
    if (snapshot.sources.find((source) => source.id === id)?.policy === 'disabled') {
      continue;
    }
    await disableCollectionSource(request, requestOrigin, id);
    // Its policy changes only when the engine applies it, so the next disable never queues behind
    // more than this one.
    snapshot = await pollSnapshot(
      requestOrigin,
      (current) => current.sources.find((source) => source.id === id)?.policy === 'disabled',
      `The engine must apply the disable of ${id}`,
    );
  }

  const frozen = await pollSnapshot(
    requestOrigin,
    isFrozen,
    'The scale fixture collection sources must become fully dormant before traversal',
  );
  const fence = frozen.publication.requestedGeneration;
  await disableCollectionSource(request, requestOrigin, probeSource.id);
  const settled = await pollSnapshot(
    requestOrigin,
    (current) => isFrozen(current) && current.publication.acknowledgedRequestGeneration > fence,
    'Every disable must have published before traversal',
  );
  const revision = settled.publication.revision;
  if (!revision) {
    throw new Error('The settled scale fixture must expose its publication revision');
  }
  return revision;
};
