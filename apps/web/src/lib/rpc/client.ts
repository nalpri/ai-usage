import type { WebContractClient } from '@ai-usage/web-contract';
import { rpcGetPaths } from '@ai-usage/web-contract/rpc-get-paths';
import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/fetch';
import { createORPCSvelteQueryUtils, type RouterUtils } from '@orpc/svelte-query';
import { MAX_RPC_URL_BYTES } from './request-limits';

// Generated from the contract's `rpcProcedure` declarations; the contract itself never reaches the
// browser through this module, so choosing a method adds no schema to the bundle (ADR 0076).
const GET_RPC_PATHS: ReadonlySet<string> = new Set(rpcGetPaths);

export type WebRpcQueryUtils = RouterUtils<WebContractClient>;

export const createWebRpcQueryUtils = (client: WebContractClient): WebRpcQueryUtils =>
  createORPCSvelteQueryUtils(client);

export interface WebRpcClientOptions {
  readonly fetch?: (request: Request) => Promise<Response>;
  readonly headers?: Headers | Readonly<Record<string, string>>;
  readonly url: string | URL;
}

export const rpcMethodForPath = (path: readonly string[]): 'GET' | 'POST' =>
  GET_RPC_PATHS.has(path.join('/')) ? 'GET' : 'POST';

export const createWebRpcClient = ({ fetch, headers, url }: WebRpcClientOptions): WebContractClient => {
  const link = new RPCLink({
    ...(fetch === undefined ? {} : { fetch }),
    ...(headers === undefined ? {} : { headers }),
    // oRPC otherwise changes a long GET into a POST at 2,083 characters.
    // URL serialization percent-encodes non-ASCII input, so each character is one byte.
    maxUrlLength: MAX_RPC_URL_BYTES,
    method: (_options, path) => rpcMethodForPath(path),
    url,
  });
  return createORPCClient<WebContractClient>(link);
};

export const browserWebRpcUrl = (locationUrl: string | URL): URL => new URL('/rpc', locationUrl);

export const createBrowserWebRpcClient = (requestOwner?: string): WebContractClient =>
  createWebRpcClient({
    ...(requestOwner === undefined ? {} : { headers: { 'x-ai-usage-request-owner': requestOwner } }),
    url: browserWebRpcUrl(globalThis.location.href),
  });
