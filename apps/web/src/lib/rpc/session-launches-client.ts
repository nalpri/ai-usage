import {
  parseSessionLaunchesRequest,
  parseSessionLaunchesResult,
  type SessionLaunchesRequest,
  type SessionLaunchesResult,
} from '@ai-usage/report-core/session-launch-query';
import type { SessionContractClient } from '@ai-usage/web-contract/session';

/** The dated launches of some parent sessions, the one local read only the Agent Map makes. */
export interface SessionLaunchesClient {
  readonly launches: (input: SessionLaunchesRequest, signal?: AbortSignal) => Promise<SessionLaunchesResult>;
}

export const createSessionLaunchesClient = (
  transport: Pick<SessionContractClient, 'launches'>,
): SessionLaunchesClient => ({
  launches: async (input, signal) =>
    parseSessionLaunchesResult(
      await transport.launches(parseSessionLaunchesRequest(input), signal === undefined ? {} : { signal }),
    ),
});
