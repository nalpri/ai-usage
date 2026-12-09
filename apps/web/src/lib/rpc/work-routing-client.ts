import {
  parseWorkRoutingContext,
  parseWorkRoutingQualifyOutput,
  type WorkRoutingContext,
  type WorkRoutingContractClient,
  type WorkRoutingQualifyInput,
  type WorkRoutingQualifyOutput,
} from '@ai-usage/web-contract/work-routing';
import { workRequest } from './work-attempts-client';

export type WorkRoutingRpcTransport = Pick<WorkRoutingContractClient, 'context'>;

export interface WorkRoutingClientCallOptions {
  readonly signal?: AbortSignal;
}

export interface WorkRoutingClient {
  /**
   * The routing context; a failure rejects (the procedure's declared error, or a `WorkRequestError`),
   * so Query owns it and the Work view shows it with its Retry (ADR 0076).
   */
  readonly getContext: (options?: WorkRoutingClientCallOptions) => Promise<WorkRoutingContext>;
}

const callOptions = (options: WorkRoutingClientCallOptions) =>
  options.signal === undefined ? undefined : { signal: options.signal };

export const createWorkRoutingClient = (transport: WorkRoutingRpcTransport): WorkRoutingClient => ({
  getContext: (options = {}) =>
    workRequest(
      () => transport.context({}, callOptions(options)),
      parseWorkRoutingContext,
      'Review routing context is unavailable.',
      options.signal,
    ),
});

export type WorkRoutingQualifyTransport = Pick<WorkRoutingContractClient, 'qualify'>;

export interface WorkRoutingQualifyClient {
  readonly qualify: (
    input: WorkRoutingQualifyInput,
    options?: WorkRoutingClientCallOptions,
  ) => Promise<WorkRoutingQualifyOutput>;
}

/**
 * `workRouting.qualify` from the browser (ADR 0057): answers the engine's decision; a demo or engine
 * failure rejects with the declared error, anything else with a `WorkRequestError`; cancellation is
 * re-thrown. Nothing is cached here: each call is one fresh engine qualification.
 */
export const createWorkRoutingQualifyClient = (transport: WorkRoutingQualifyTransport): WorkRoutingQualifyClient => ({
  qualify: (input, options = {}) =>
    workRequest(
      () => transport.qualify(input, callOptions(options)),
      parseWorkRoutingQualifyOutput,
      'The routing could not be qualified.',
      options.signal,
    ),
});
