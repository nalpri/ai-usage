import {
  chooseNewestSourceControlSnapshot,
  parseReportPublishedEvent,
  parseSourceControlCommandResponse,
  parseSourceControlSnapshot,
  type ReportPublishedEvent,
  type SourceControlCommand,
  type SourceControlCommandResponse,
  type SourceControlView,
} from '@ai-usage/report-core/source-control';
import { createControlBrowserAdapter } from '../rpc/control-client';
import type { RuntimeMode } from './runtime-mode';
import type { StateSubscription } from './subscription';

export type { SourceControlCommandResponse } from '@ai-usage/report-core/source-control';

export type SourceControlConnectionState = 'connecting' | 'disconnected' | 'live' | 'protocol-mismatch' | 'stopped';

export interface SourceControlClientState {
  readonly commandError: string | null;
  readonly connection: SourceControlConnectionState;
  readonly pendingCommand: SourceControlCommand | null;
  readonly publication: ReportPublishedEvent | null;
  readonly snapshot: SourceControlView | null;
}

interface EventSourceMessage {
  readonly data: string;
}

export interface SourceControlEventSource {
  addEventListener: (
    type: 'control-state' | 'report-published' | 'snapshot',
    listener: (event: EventSourceMessage) => void,
  ) => void;
  close: () => void;
  onerror: ((event: Event) => void) | null;
  onopen: ((event: Event) => void) | null;
  /** A native EventSource reports 2 (CLOSED) once it has given up reconnecting by itself. */
  readonly readyState?: number;
}

export interface SourceControlClientOptions {
  readonly createEventSource?: () => SourceControlEventSource;
  /** Calls back each time the document becomes visible; returns its removal. */
  readonly onVisible?: (callback: () => void) => () => void;
  /** Schedules a reopen of a closed stream; returns its cancellation. */
  readonly schedule?: (callback: () => void, delayMs: number) => () => void;
  readonly sendCommand?: (command: SourceControlCommand, signal?: AbortSignal) => Promise<SourceControlCommandResponse>;
}

/**
 * A closed stream reopens after 5 s, doubling up to 60 s. Only the engine's `live` control state
 * resets the delay: an incompatible engine sends a snapshot before it refuses the stream, so a
 * snapshot proves nothing about compatibility.
 */
export const SOURCE_CONTROL_REOPEN_INITIAL_MS = 5000;
export const SOURCE_CONTROL_REOPEN_MAXIMUM_MS = 60_000;
const EVENT_SOURCE_CLOSED = 2;

export interface SourceControlClient extends StateSubscription<SourceControlClientState> {
  readonly execute: (command: SourceControlCommand) => Promise<boolean>;
  readonly start: () => void;
  readonly stop: () => void;
}

const initialState: SourceControlClientState = {
  commandError: null,
  connection: 'stopped',
  pendingCommand: null,
  publication: null,
  snapshot: null,
};

const controlBrowserAdapter = createControlBrowserAdapter();

const defaultEventSource = (): SourceControlEventSource =>
  controlBrowserAdapter.openEvents() as SourceControlEventSource;

const defaultSendCommand = (
  command: SourceControlCommand,
  signal?: AbortSignal,
): Promise<SourceControlCommandResponse> => controlBrowserAdapter.sendCommand(command, signal);

const defaultSchedule = (callback: () => void, delayMs: number): (() => void) => {
  const timer = setTimeout(callback, delayMs);
  return () => clearTimeout(timer);
};

const defaultOnVisible = (callback: () => void): (() => void) => {
  if (typeof document === 'undefined') {
    return () => undefined;
  }
  const listener = (): void => {
    if (document.visibilityState === 'visible') {
      callback();
    }
  };
  document.addEventListener('visibilitychange', listener);
  return () => document.removeEventListener('visibilitychange', listener);
};

const parseControlState = (value: unknown): Exclude<SourceControlConnectionState, 'connecting' | 'stopped'> => {
  if (!(typeof value === 'object' && value !== null && !Array.isArray(value))) {
    throw new Error('Source control connection state is invalid.');
  }
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== 1 || !Object.hasOwn(record, 'state')) {
    throw new Error('Source control connection state is invalid.');
  }
  if (record.state !== 'disconnected' && record.state !== 'live' && record.state !== 'protocol-mismatch') {
    throw new Error('Source control connection state is invalid.');
  }
  return record.state;
};

export const createSourceControlClient = (options: SourceControlClientOptions = {}): SourceControlClient => {
  const listeners = new Set<(state: SourceControlClientState) => void>();
  const createEventSource = options.createEventSource ?? defaultEventSource;
  const sendCommand = options.sendCommand ?? defaultSendCommand;
  const schedule = options.schedule ?? defaultSchedule;
  const onVisible = options.onVisible ?? defaultOnVisible;
  let eventSource: SourceControlEventSource | null = null;
  let cancelReopen: (() => void) | null = null;
  let removeVisibilityListener: (() => void) | null = null;
  let reopenDelayMs = SOURCE_CONTROL_REOPEN_INITIAL_MS;
  let state = initialState;
  let pendingCommandController: AbortController | null = null;

  const update = (patch: Partial<SourceControlClientState>): void => {
    state = { ...state, ...patch };
    for (const listener of listeners) {
      listener(state);
    }
  };

  const acceptSnapshot = (snapshot: SourceControlView): void => {
    const newest = chooseNewestSourceControlSnapshot(state.snapshot, snapshot);
    const revision = newest.publication.revision;
    const publishedAt = newest.publication.lastPublishedAt;
    const recoveredPublication =
      revision && publishedAt
        ? {
            instanceId: newest.instanceId,
            publishedAt,
            revision,
            sourceControlGeneration: newest.generation,
          }
        : null;
    update({
      commandError: null,
      // A known-incompatible engine stays incompatible until it says `live` again.
      ...(state.connection === 'protocol-mismatch' ? {} : { connection: 'live' as const }),
      ...(recoveredPublication && recoveredPublication.revision !== state.publication?.revision
        ? { publication: recoveredPublication }
        : {}),
      snapshot: newest,
    });
  };

  const acceptPublication = (publication: ReportPublishedEvent): void => {
    if (
      state.publication?.instanceId === publication.instanceId &&
      state.publication.revision === publication.revision
    ) {
      return;
    }
    update({ commandError: null, connection: 'live', publication });
  };

  const reopenNow = (): void => {
    if (cancelReopen === null) {
      return;
    }
    cancelReopen();
    cancelReopen = null;
    start();
  };

  // A closed stream is never reopened by the browser. While the reopen waits, the connection keeps
  // saying why (incompatible or unreachable), so the UI does not claim it is connecting.
  const closeAndScheduleReopen = (source: SourceControlEventSource): void => {
    source.close();
    // Only the current stream schedules: a late event from a replaced or stopped one must not.
    if (eventSource !== source) {
      return;
    }
    eventSource = null;
    cancelReopen?.();
    const delayMs = reopenDelayMs;
    reopenDelayMs = Math.min(reopenDelayMs * 2, SOURCE_CONTROL_REOPEN_MAXIMUM_MS);
    cancelReopen = schedule(() => {
      cancelReopen = null;
      start();
    }, delayMs);
  };

  const start = (): void => {
    if (eventSource) {
      return;
    }
    removeVisibilityListener ??= onVisible(reopenNow);
    // A reopen keeps the reason the previous stream closed until the engine answers again.
    if (state.connection !== 'protocol-mismatch' && state.connection !== 'disconnected') {
      update({ connection: 'connecting' });
    }
    const source = createEventSource();
    eventSource = source;
    source.onopen = () => {
      if (state.connection !== 'protocol-mismatch') {
        update({ connection: state.snapshot ? 'disconnected' : 'connecting' });
      }
    };
    source.onerror = () => {
      update({ connection: 'disconnected' });
      if (source.readyState === EVENT_SOURCE_CLOSED) {
        closeAndScheduleReopen(source);
      }
    };
    source.addEventListener('snapshot', (event) => {
      try {
        acceptSnapshot(parseSourceControlSnapshot(JSON.parse(event.data) as unknown));
      } catch {
        update({ connection: 'disconnected' });
      }
    });
    source.addEventListener('report-published', (event) => {
      try {
        acceptPublication(parseReportPublishedEvent(JSON.parse(event.data) as unknown));
      } catch {
        update({ connection: 'disconnected' });
      }
    });
    source.addEventListener('control-state', (event) => {
      try {
        const connection = parseControlState(JSON.parse(event.data) as unknown);
        update({ connection });
        if (connection === 'live') {
          reopenDelayMs = SOURCE_CONTROL_REOPEN_INITIAL_MS;
        }
        if (connection === 'protocol-mismatch') {
          closeAndScheduleReopen(source);
        }
      } catch {
        update({ connection: 'disconnected' });
      }
    });
  };

  const stop = (): void => {
    eventSource?.close();
    eventSource = null;
    cancelReopen?.();
    cancelReopen = null;
    removeVisibilityListener?.();
    removeVisibilityListener = null;
    reopenDelayMs = SOURCE_CONTROL_REOPEN_INITIAL_MS;
    pendingCommandController?.abort();
    pendingCommandController = null;
    update({ connection: 'stopped', pendingCommand: null });
  };

  const execute = async (command: SourceControlCommand): Promise<boolean> => {
    if (state.connection !== 'live' || state.pendingCommand) {
      return false;
    }
    const commandController = new AbortController();
    pendingCommandController = commandController;
    update({ commandError: null, pendingCommand: command });
    try {
      const result = parseSourceControlCommandResponse(await sendCommand(command, commandController.signal));
      commandController.signal.throwIfAborted();
      if (!result.ok) {
        throw new Error(result.error.message);
      }
      acceptSnapshot(parseSourceControlSnapshot(result.snapshot));
      return true;
    } catch (error) {
      if (commandController.signal.aborted) {
        return false;
      }
      update({
        commandError: error instanceof Error ? error.message : 'The source control command failed.',
      });
      return false;
    } finally {
      if (pendingCommandController === commandController) {
        pendingCommandController = null;
        update({ pendingCommand: null });
      }
    }
  };

  return {
    execute,
    getState: () => state,
    start,
    stop,
    subscribe: (listener) => {
      listeners.add(listener);
      listener(state);
      return () => listeners.delete(listener);
    },
  };
};

export const createInertSourceControlClient = (): SourceControlClient => ({
  execute: () => Promise.resolve(false),
  getState: () => initialState,
  start: () => undefined,
  stop: () => undefined,
  subscribe: (listener) => {
    listener(initialState);
    return () => undefined;
  },
});

export const createSourceControlClientForMode = (
  mode: RuntimeMode,
  createLiveClient: () => SourceControlClient = createSourceControlClient,
): SourceControlClient => (mode === 'demo' ? createInertSourceControlClient() : createLiveClient());
