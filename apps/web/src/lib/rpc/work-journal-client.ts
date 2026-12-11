import { parseWorkJournalOutput, type WorkContractClient, type WorkJournalOutput } from '@ai-usage/web-contract/work';
import { workRequest } from './work-attempts-client';

export type WorkJournalRpcTransport = Pick<WorkContractClient, 'journal'>;

export interface WorkJournalClient {
  /**
   * The Journal, read live by the server (ADR 0120). A failure of the whole read rejects with the
   * procedure's declared error or a `WorkRequestError`, so Query holds it and the page shows it with
   * its Retry; a source that could not be read is inside the answer.
   */
  readonly read: (options?: { readonly signal?: AbortSignal }) => Promise<WorkJournalOutput>;
}

export const WORK_JOURNAL_UNAVAILABLE = 'The Work Journal could not be read.';

export const createWorkJournalClient = (transport: WorkJournalRpcTransport): WorkJournalClient => ({
  read: (options = {}) =>
    workRequest(
      () => transport.journal({}, options.signal === undefined ? undefined : { signal: options.signal }),
      parseWorkJournalOutput,
      WORK_JOURNAL_UNAVAILABLE,
      options.signal,
    ),
});
