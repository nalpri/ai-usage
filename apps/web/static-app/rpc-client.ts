import { announcements, history } from '@ai-usage/api-client/quota';
import type { WebContractClient } from '@ai-usage/web-contract';
import type { PublicErrorFamily } from '@ai-usage/web-contract/errors';
import { type ClientLink, createORPCClient, type InferClientContext, ORPCError } from '@orpc/client';
import { createORPCSvelteQueryUtils } from '@orpc/svelte-query';

/**
 * The interface of `src/lib/rpc/client.ts` over the API of the Rust server. The static build puts this module in the
 * place of that one, so the pages, their queries and their error states are the same.
 */
type CurrentClient = typeof import('../src/lib/rpc/client');

/** What the generated client gives: an answer, or why there is none. */
type Called<Answer> =
  | { readonly error: { readonly code: string; readonly data: unknown; readonly message: string }; readonly ok: false }
  | { readonly ok: true; readonly value: Answer };

interface CallOptions {
  readonly signal?: AbortSignal;
}

type DeepReadonly<Value> = { readonly [Key in keyof Value]: DeepReadonly<Value[Key]> };

/** Each procedure of the contract that is there takes the same input and gives the same answer. */
type Served<Procedure> = Procedure extends (input: infer Input, ...rest: never[]) => Promise<infer Answer>
  ? (input: Input, options: CallOptions) => Promise<Called<DeepReadonly<Answer>>>
  : { readonly [Name in keyof Procedure]?: Served<Procedure[Name]> };

/** The operations of the server, at the place each has in the contract. An operation is moved by adding its line. */
const served = {
  quota: { announcements, history },
} satisfies Served<WebContractClient>;

/** The errors of a contract that pages tell apart from a failure on the way. */
const PUBLIC_FAMILIES: ReadonlySet<string> = new Set([
  'Conflict',
  'EngineUnavailable',
  'Forbidden',
  'ForbiddenDemo',
  'IncompatibleStore',
  'InvalidInput',
  'RevisionExpired',
  'SkillsConflict',
  'Unavailable',
] satisfies readonly PublicErrorFamily[]);

type Operation = (input: unknown, options: CallOptions) => Promise<Called<unknown>>;

/** Two levels, as the contract has: the keys come from the calls of the application, never from an address. */
const operationAt = (path: readonly string[]): Operation | undefined => {
  let found: unknown = served;
  for (const name of path) {
    found =
      typeof found === 'object' && found !== null
        ? Object.entries(found).find(([key]) => key === name)?.[1]
        : undefined;
  }
  // `served` holds nothing but operations, each checked there against its procedure.
  return typeof found === 'function' ? (found as Operation) : undefined;
};

const link: ClientLink<InferClientContext<WebContractClient>> = {
  call: async (path, input, { signal }) => {
    signal?.throwIfAborted();
    const operation = operationAt(path);
    if (operation === undefined) {
      throw new ORPCError('Unavailable', {
        data: { reason: 'operation-not-served' },
        defined: true,
        message: `This server does not answer ${path.join('.')} yet.`,
      });
    }
    const called = await operation(input, signal === undefined ? {} : { signal });
    if (called.ok) {
      return called.value;
    }
    const { code, data, message } = called.error;
    throw new ORPCError(code, { data, defined: PUBLIC_FAMILIES.has(code), message });
  },
};

export const createBrowserWebRpcClient: CurrentClient['createBrowserWebRpcClient'] = () =>
  createORPCClient<WebContractClient>(link);

export const createWebRpcQueryUtils: CurrentClient['createWebRpcQueryUtils'] = (client) =>
  createORPCSvelteQueryUtils(client);
