import {
  collectionSourceDefinitions,
  parseSourceControlCommandResponse,
  parseSourceControlSnapshot,
  type SourceControlView,
} from '@ai-usage/report-core/source-control';
import { type APIRequestContext, expect } from '@playwright/test';

const SOURCE_CONTROL_COMMAND_PATH = '/api/source-control/command';
const SOURCE_CONTROL_EVENTS_PATH = '/api/source-control';
const SNAPSHOT_EVENT_LINE = 'event: snapshot';
const EVENT_DATA_PREFIX = 'data: ';
const FREEZE_TIMEOUT_MS = 60_000;

type CollectionSourceId = (typeof collectionSourceDefinitions)[number]['id'];

/** What the helper needs from the engine: its source-control snapshot and one policy command. */
export interface SourceControlPort {
  readonly read: () => Promise<SourceControlView>;
  readonly setEnabled: (sourceId: CollectionSourceId, enabled: boolean) => Promise<void>;
}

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

/** Nothing is looked at, and all that was found is published. */
const isResting = ({ publication, queueDepth, runningCount }: SourceControlView): boolean =>
  !(publication.dirty || publication.pendingDemand || publication.queued || publication.running) &&
  publication.publishedGeneration >= publication.dirtyGeneration &&
  publication.acknowledgedRequestGeneration >= publication.requestedGeneration &&
  queueDepth === 0 &&
  runningCount === 0;

const isSettled = (snapshot: SourceControlView, enabledFor: DesiredPolicy, dormant: boolean): boolean =>
  snapshot.sources.length === collectionSourceDefinitions.length &&
  collectionSourceDefinitions.every(({ id }) => policyFor(snapshot, id) === expectedPolicy(enabledFor(id))) &&
  (!dormant || snapshot.sources.every(({ lifecycle }) => lifecycle === 'dormant')) &&
  isResting(snapshot);

/**
 * The engine rests, and has looked at every source that is on and there. Right after its start it publishes what the
 * store holds already, and rests for a moment before it looks at the first source.
 */
export const hasPublishedItsStart = (snapshot: SourceControlView): boolean => {
  const toLookAt = snapshot.sources.filter(
    ({ availability, policy }) => policy === 'enabled' && availability === 'detected',
  );
  return (
    toLookAt.length > 0 && toLookAt.every(({ lastFinishedAt }) => lastFinishedAt !== undefined) && isResting(snapshot)
  );
};

/** Publication requests that came from commands: a source run raises both generations together. */
const commandPublicationRequests = ({ publication }: SourceControlView): number =>
  publication.requestedGeneration - publication.dirtyGeneration;

const pollSnapshot = async (
  engine: Pick<SourceControlPort, 'read'>,
  settled: (snapshot: SourceControlView) => boolean,
  message: string,
): Promise<SourceControlView> => {
  let latest: SourceControlView | undefined;
  await expect
    .poll(
      async () => {
        latest = await engine.read();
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
 * A policy command changes the policy before it requests its publication, so a snapshot that shows
 * the policy does not show that publication. Each command requests exactly one publication. A
 * source run that changes the served data raises the requested generation too, but it raises the
 * dirty generation with it, so the helper counts the requests that raise only the former: once that
 * count has grown by the commands sent and the engine rests, every command sent has published.
 *
 * The count cannot tell the helper's requests from anyone else's, and a snapshot cannot show a
 * command that has been admitted but has not yet requested its publication. So this holds only if
 * no command that requests a publication (a policy command or any other) is outstanding when the
 * helper is called, and nobody sends one while it runs; otherwise the helper can return before its
 * own commands have published.
 */
export const settleCollectionSourcePolicies = async (
  engine: SourceControlPort,
  enabledFor: DesiredPolicy,
  dormant: boolean,
): Promise<SourceControlView> => {
  let snapshot = await engine.read();
  const publicationFence = commandPublicationRequests(snapshot);
  let commandsSent = 0;
  for (const { id } of collectionSourceDefinitions) {
    const enabled = enabledFor(id);
    if (policyFor(snapshot, id) === expectedPolicy(enabled)) {
      continue;
    }
    await engine.setEnabled(id, enabled);
    commandsSent += 1;
    // The policy changes only when the engine applies the command, so the next command never
    // queues behind more than this one.
    snapshot = await pollSnapshot(
      engine,
      (current) => policyFor(current, id) === expectedPolicy(enabled),
      `The engine must apply the policy of ${id}`,
    );
  }
  return await pollSnapshot(
    engine,
    (current) =>
      isSettled(current, enabledFor, dormant) && commandPublicationRequests(current) >= publicationFence + commandsSent,
    'Every policy command must have published',
  );
};

/** Returns once the report is the one of what the clients left. A report that came later would be read once more. */
export const waitForFirstCollection = async (requestOrigin: string): Promise<void> => {
  await pollSnapshot(
    { read: () => readSourceControlSnapshot(requestOrigin) },
    hasPublishedItsStart,
    'The engine must publish what it found at its start',
  );
};

const httpSourceControl = (request: APIRequestContext, requestOrigin: string): SourceControlPort => ({
  read: () => readSourceControlSnapshot(requestOrigin),
  setEnabled: (sourceId, enabled) => setCollectionSourceEnabled(request, requestOrigin, sourceId, enabled),
});

/** Disables every collection source and returns the revision published once they all rest. */
export const freezeSessionScrollCollectionSources = async (
  request: APIRequestContext,
  requestOrigin: string,
): Promise<string> => {
  const settled = await settleCollectionSourcePolicies(httpSourceControl(request, requestOrigin), () => false, true);
  const revision = settled.publication.revision;
  if (!revision) {
    throw new Error('The settled scale fixture must expose its publication revision');
  }
  return revision;
};

/** Enables one collection source, disables every other one, and returns once that has published. */
export const enableOnlyCollectionSource = async (
  request: APIRequestContext,
  requestOrigin: string,
  sourceId: CollectionSourceId,
): Promise<void> => {
  await settleCollectionSourcePolicies(httpSourceControl(request, requestOrigin), (id) => id === sourceId, false);
};

/** Lets the engine look at one collection source alone, and at once. What it finds is a new publication. */
export const collectNow = async (
  request: APIRequestContext,
  requestOrigin: string,
  sourceId: CollectionSourceId,
): Promise<void> => {
  await enableOnlyCollectionSource(request, requestOrigin, sourceId);
  const response = await request.post(SOURCE_CONTROL_COMMAND_PATH, {
    data: { command: 'run-now', sourceId },
    headers: { origin: requestOrigin },
  });
  expect(parseSourceControlCommandResponse(await response.json()).ok).toBe(true);
};

/** Gives every collection source back its default policy. */
export const restoreCollectionSourceDefaults = async (
  request: APIRequestContext,
  requestOrigin: string,
): Promise<void> => {
  const defaults = new Map(collectionSourceDefinitions.map(({ defaultEnabled, id }) => [id, defaultEnabled]));
  await settleCollectionSourcePolicies(
    httpSourceControl(request, requestOrigin),
    (id) => defaults.get(id) === true,
    false,
  );
};
