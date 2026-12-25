import type { WebContractClient } from '@ai-usage/web-contract';
import { ORPCError } from '@orpc/client';
import { error } from '@sveltejs/kit';
import { FocusedReportRevisionExpiredError } from '#lib/features/report/composition/report-destination.ts';
import {
  ReportBootstrapUnavailableError,
  ReportReadUnavailableError,
} from '#lib/features/report/core/report-errors.ts';
import { createLimitedWebRpcClient, UnreachableServerError, UnreadableAnswerError } from './rpc-client.ts';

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

const UNAVAILABLE = 503;
/**
 * What an answer that this page cannot read is told with, and an operation that a server does not have: a 404 would be
 * shown as an address without a page.
 */
const OF_ANOTHER_SERVER = 502;

/** How the page of the address tells that a read of the server failed. Whatever else is thrown is a failure of this page. */
const failedReading = (cause: unknown): { readonly message: string; readonly status: number } | undefined => {
  if (cause instanceof ORPCError) {
    return { message: cause.message, status: cause.status === 404 ? OF_ANOTHER_SERVER : cause.status };
  }
  if (cause instanceof UnreachableServerError) {
    return { message: cause.failure.message, status: UNAVAILABLE };
  }
  if (cause instanceof UnreadableAnswerError) {
    return { message: cause.message, status: OF_ANOTHER_SERVER };
  }
  // These come with an answer, and are thrown by who reads it.
  if (
    cause instanceof FocusedReportRevisionExpiredError ||
    cause instanceof ReportBootstrapUnavailableError ||
    cause instanceof ReportReadUnavailableError
  ) {
    return { message: cause.message, status: UNAVAILABLE };
  }
};

/** A report may give way to the next one between two answers. An open page then reads once more, and so does an opening. */
const readOnceMore = async <Answer>(read: () => Promise<Answer>): Promise<Answer> => {
  try {
    return await read();
  } catch (cause) {
    if (cause instanceof FocusedReportRevisionExpiredError) {
      return await read();
    }
    throw cause;
  }
};

/** What a page opens with. When the server does not give it, or not in time, the page of the address says so, with a Retry. */
export const openedWith = async <Answer>(read: (rpc: WebContractClient) => Promise<Answer>): Promise<Answer> => {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), PAGE_LIMIT_MS);
  try {
    const answer = await readOnceMore(() => read(openingRpcClient(limit.signal)));
    if (!limit.signal.aborted) {
      return answer;
    }
  } catch (cause) {
    if (!limit.signal.aborted) {
      const failure = failedReading(cause);
      if (failure !== undefined) {
        error(failure.status, failure.message);
      }
      throw cause;
    }
  } finally {
    clearTimeout(timer);
  }
  error(503, `The web server did not answer within ${PAGE_LIMIT_MS / 1000} seconds.`);
};
