import type { WebContractClient } from '@ai-usage/web-contract';
import { ORPCError } from '@orpc/client';
import { error } from '@sveltejs/kit';
import { createLimitedWebRpcClient } from './rpc-client.ts';

/**
 * How long an address waits for its answers before its page is shown. The server of the application in use waits for them
 * too, and sends the page with them. It closes a connection on which nothing moves for 45 seconds, and there is no page.
 */
const PAGE_LIMIT_MS = 40_000;

/** For what a page is whole without. It is shown then, and asks again, as it does after a failure. */
const OPTIONAL_LIMIT_MS = 5000;
const OPTIONAL: ReadonlySet<string> = new Set(['campaign/labelOverrides', 'quota/history', 'report/activityRange']);

/** The client of what the shell and the page of an address open with. */
export const openingRpcClient = (...limits: readonly AbortSignal[]): WebContractClient =>
  createLimitedWebRpcClient((operation) =>
    OPTIONAL.has(operation) ? [...limits, AbortSignal.timeout(OPTIONAL_LIMIT_MS)] : limits,
  );

/**
 * What a page opens with. When the server refuses it or does not give it in time, the page of the address says so, with a
 * Retry. Whatever else is thrown is a failure of this page.
 */
export const openedWith = async <Answer>(read: (rpc: WebContractClient) => Promise<Answer>): Promise<Answer> => {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), PAGE_LIMIT_MS);
  try {
    const answer = await read(openingRpcClient(limit.signal));
    if (!limit.signal.aborted) {
      return answer;
    }
  } catch (cause) {
    if (!limit.signal.aborted) {
      if (cause instanceof ORPCError) {
        error(cause.status, cause.message);
      }
      throw cause;
    }
  } finally {
    clearTimeout(timer);
  }
  error(503, `The web server did not answer within ${PAGE_LIMIT_MS / 1000} seconds.`);
};
