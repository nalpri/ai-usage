import {
  parseWorkJournalOutput,
  parseWorkJournalSessionOutput,
  type WorkContractClient,
  type WorkJournalOutput,
  type WorkJournalSessionOutput,
} from '@ai-usage/web-contract/work';
import { workRequest } from './work-attempts-client';

export type WorkJournalRpcTransport = Pick<WorkContractClient, 'journal' | 'journalSession'>;

export interface WorkJournalClient {
  /**
   * The Journal, read live by the server (ADR 0120). A failure of the whole read rejects with the
   * procedure's declared error or a `WorkRequestError`, so Query holds it and the page shows it with
   * its Retry; a source that could not be read is inside the answer.
   */
  readonly read: (options?: { readonly signal?: AbortSignal }) => Promise<WorkJournalOutput>;
  /**
   * The card of one session, read from the usage store when its entry is opened. A failure rejects
   * the same way, so Query holds it and the card shows it with its Retry.
   */
  readonly session: (
    cliSessionId: string,
    options?: { readonly signal?: AbortSignal },
  ) => Promise<WorkJournalSessionOutput>;
}

export const WORK_JOURNAL_UNAVAILABLE = 'The Work Journal could not be read.';
export const WORK_JOURNAL_SESSION_UNAVAILABLE = 'The session could not be read from the usage store.';

export const createWorkJournalClient = (transport: WorkJournalRpcTransport): WorkJournalClient => ({
  read: (options = {}) =>
    workRequest(
      () => transport.journal({}, options.signal === undefined ? undefined : { signal: options.signal }),
      parseWorkJournalOutput,
      WORK_JOURNAL_UNAVAILABLE,
      options.signal,
    ),
  session: (cliSessionId, options = {}) =>
    workRequest(
      () =>
        transport.journalSession(
          { cliSessionId },
          options.signal === undefined ? undefined : { signal: options.signal },
        ),
      parseWorkJournalSessionOutput,
      WORK_JOURNAL_SESSION_UNAVAILABLE,
      options.signal,
    ),
});
