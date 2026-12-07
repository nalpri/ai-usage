import { ORPCError, onError } from '@orpc/server';
import { BodyLimitPlugin, RPCHandler } from '@orpc/server/fetch';
import { observeRpcProcedure, observeUnexpectedServerError } from './procedure-observation.server';
import { type EnforcedRpcRequest, enforceRpcRequestPolicy } from './request-policy-handler';
import type { WebRpcRouterDependencies } from './router';
import { createWebRpcRouter } from './router';

const MAX_RPC_BODY_BYTES = 12 * 1024 * 1024;
const MAX_RPC_RESPONSE_BYTES = 12 * 1024 * 1024;
// The SvelteKit route this handler serves, the pattern a failure before any procedure is recorded under.
const RPC_ROUTE_ID = '/rpc/[...rest]';

type RpcPolicyEnforcer = (request: Request) => Promise<EnforcedRpcRequest | Response>;
type WebRpcDependenciesFactory = (request: Request) => Promise<WebRpcRouterDependencies>;

export interface WebRpcHttpHandlerOptions {
  readonly createDependencies: WebRpcDependenciesFactory;
  readonly enforcePolicy?: RpcPolicyEnforcer;
}

const defaultDependenciesFactory: WebRpcDependenciesFactory = async (request) => {
  const { createWebRpcRouterDependencies } = await import('./context.server');
  return await createWebRpcRouterDependencies(request);
};

const failureResponse = (status: number, tag: string, message: string): Response =>
  Response.json({ error: { message, tag }, ok: false }, { headers: { 'cache-control': 'no-store' }, status });

// Every 5xx below keeps its cause out of the response, so it goes to the server output instead: a
// browser message that says "its output names the cause" must find it there.
export const enforceRpcResponseBound = async (response: Response, operation: string): Promise<Response> => {
  const bytes = (await response.clone().arrayBuffer()).byteLength;
  if (bytes > MAX_RPC_RESPONSE_BYTES) {
    console.error('RPC response exceeded its byte limit', { bytes, limitBytes: MAX_RPC_RESPONSE_BYTES, operation });
    return failureResponse(502, 'ResponseTooLarge', 'The RPC response exceeded its byte limit.');
  }
  return response;
};

// oRPC answers a procedure's thrown non-oRPC error, or its output that fails the contract, with a
// bare INTERNAL_SERVER_ERROR; deliberate oRPC errors and input refusals already name themselves.
const logInternalProcedureFailure = (
  error: unknown,
  path: readonly string[],
  signal: AbortSignal | undefined,
): void => {
  if (signal?.aborted || (error instanceof ORPCError && error.code !== 'INTERNAL_SERVER_ERROR')) {
    return;
  }
  console.error(`RPC procedure ${path.join('.')} failed`, error);
};

export const createWebRpcHttpHandler =
  ({ createDependencies, enforcePolicy = enforceRpcRequestPolicy }: WebRpcHttpHandlerOptions) =>
  async (request: Request): Promise<Response> => {
    const policyResult = await enforcePolicy(request);
    if (policyResult instanceof Response) {
      return policyResult;
    }
    try {
      const router = createWebRpcRouter(await createDependencies(request));
      const handler = new RPCHandler(router, {
        clientInterceptors: [
          onError((error, { path, signal }) => logInternalProcedureFailure(error, path, signal)),
          observeRpcProcedure('http'),
        ],
        plugins: [new BodyLimitPlugin({ maxBodySize: MAX_RPC_BODY_BYTES })],
      });
      const { matched, response } = await handler.handle(request, { prefix: '/rpc' });
      if (!(matched && response)) {
        return failureResponse(404, 'NotFound', 'The RPC operation does not exist.');
      }
      return await enforceRpcResponseBound(response, new URL(request.url).pathname);
    } catch (error) {
      request.signal.throwIfAborted();
      console.error('RPC request failed before it could answer', error);
      await observeUnexpectedServerError({ error, event: { request, route: { id: RPC_ROUTE_ID } }, kind: 'unknown' });
      return failureResponse(500, 'Unavailable', 'The RPC operation is temporarily unavailable.');
    }
  };

export const handleWebRpcRequest = createWebRpcHttpHandler({
  createDependencies: defaultDependenciesFactory,
});
