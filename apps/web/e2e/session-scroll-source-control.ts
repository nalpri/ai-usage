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

const setCollectionSourceEnabled = async (
  request: APIRequestContext,
  requestOrigin: string,
  sourceId: CollectionSourceId,
  enabled: boolean,
): Promise<void> => {
  const response = await request.post(SOURCE_CONTROL_COMMAND_PATH, {
    data: { command: 'set-enabled', enabled, sourceId },
    headers: { origin: requestOrigin },
  });
  const result = parseSourceControlCommandResponse(await response.json());
  if (!(response.ok() && result.ok)) {
    throw new Error(
      `Could not set the synthetic collection source ${sourceId} to enabled=${enabled} (${result.ok ? response.status() : result.error.reason})`,
    );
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

type DesiredPolicy = (sourceId: CollectionSourceId) => boolean;

const policyFor = (snapshot: SourceControlView, sourceId: CollectionSourceId): string | undefined =>
  snapshot.sources.find((source) => source.id === sourceId)?.policy;

const expectedPolicy = (enabled: boolean): string => (enabled ? 'enabled' : 'disabled');

const isSettled = (snapshot: SourceControlView, enabledFor: DesiredPolicy, dormant: boolean): boolean => {
  const { publication } = snapshot;
  return (
    snapshot.sources.length === collectionSourceDefinitions.length &&
    collectionSourceDefinitions.every(({ id }) => policyFor(snapshot, id) === expectedPolicy(enabledFor(id))) &&
    (!dormant || snapshot.sources.every(({ lifecycle }) => lifecycle === 'dormant')) &&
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
 * Sets every collection source's policy and returns once the engine has applied and published all
 * of it, without asking the engine for more than that.
 *
 * Every policy command, even one that changes nothing, costs the engine a publication (an enable
 * may also admit a run), and a command response only confirms admission: the engine queues
 * commands and applies them one at a time. Commanding every source on every call, and probing with
 * yet another command on every poll, used to queue work faster than the engine applied it. The backlog
 * then ran into the next test, or filled the engine's bounded command queue until it refused the
 * next command as `engine-busy`. So this commands only the sources whose policy differs, one
 * command at a time, and reads progress from the event stream instead.
 *
 * A policy command changes the policy before it requests its publication, so a settled snapshot
 * can still predate the last command's publication. One last command fences it: once nothing
 * runs, only commands request publications, the engine applies them in admission order, and so a
 * publication request newer than the settled snapshot, once acknowledged, proves every earlier
 * command has published.
 */
const settleCollectionSourcePolicies = async (
  request: APIRequestContext,
  requestOrigin: string,
  enabledFor: DesiredPolicy,
  dormant: boolean,
): Promise<SourceControlView> => {
  const probeSource = collectionSourceDefinitions[0];
  if (!probeSource) {
    throw new Error('The production fixture must declare at least one collection source');
  }
  let snapshot = await readSourceControlSnapshot(requestOrigin);
  for (const { id } of collectionSourceDefinitions) {
    const enabled = enabledFor(id);
    if (policyFor(snapshot, id) === expectedPolicy(enabled)) {
      continue;
    }
    await setCollectionSourceEnabled(request, requestOrigin, id, enabled);
    // The policy changes only when the engine applies the command, so the next command never
    // queues behind more than this one.
    snapshot = await pollSnapshot(
      requestOrigin,
      (current) => policyFor(current, id) === expectedPolicy(enabled),
      `The engine must apply the policy of ${id}`,
    );
  }

  const settled = await pollSnapshot(
    requestOrigin,
    (current) => isSettled(current, enabledFor, dormant),
    'The fixture collection sources and their publication must settle',
  );
  const fence = settled.publication.requestedGeneration;
  await setCollectionSourceEnabled(request, requestOrigin, probeSource.id, enabledFor(probeSource.id));
  return await pollSnapshot(
    requestOrigin,
    (current) => isSettled(current, enabledFor, dormant) && current.publication.acknowledgedRequestGeneration > fence,
    'Every policy command must have published',
  );
};

/** Disables every collection source and returns the revision published once they all rest. */
export const freezeSessionScrollCollectionSources = async (
  request: APIRequestContext,
  requestOrigin: string,
): Promise<string> => {
  const settled = await settleCollectionSourcePolicies(request, requestOrigin, () => false, true);
  const revision = settled.publication.revision;
  if (!revision) {
    throw new Error('The settled scale fixture must expose its publication revision');
  }
  return revision;
};

/** Gives every collection source back its default policy, as the production fixture starts. */
export const restoreCollectionSourceDefaults = async (
  request: APIRequestContext,
  requestOrigin: string,
): Promise<void> => {
  const defaults = new Map(collectionSourceDefinitions.map(({ defaultEnabled, id }) => [id, defaultEnabled]));
  await settleCollectionSourcePolicies(request, requestOrigin, (id) => defaults.get(id) === true, false);
};
