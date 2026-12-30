import { labelOverrides } from '@ai-usage/api-client/campaign';
import { announcements, history } from '@ai-usage/api-client/quota';
import {
  activityRange,
  focusedBreakdown,
  focusedOverview,
  focusedSupport,
  revisionBootstrap,
  revisionManifest,
} from '@ai-usage/api-client/report';
import { campaignChildren, lookup, neighbors, page } from '@ai-usage/api-client/session';
import {
  createTargetDirectory,
  knownProjectPaths,
  managedMarkdown,
  observations,
  previewReconcileAll,
  projectInventories,
  projectMarkdown,
  reconcileAll,
  reconcileOne,
  refreshSnapshot,
  saveConfig,
  saveManagedMarkdown,
  snapshot,
  toggleProjection,
} from '@ai-usage/api-client/skills';
import { fleet, setMachineLabel } from '@ai-usage/api-client/sync';
import { command, detail, list } from '@ai-usage/api-client/workThreads';
import type { CanonicalInstant } from '@ai-usage/report-core/canonical-instant';
import type { ReportActivityCell } from '@ai-usage/report-core/report-activity-range';
import { decodeOwned } from '@ai-usage/report-core/schema-boundary';
import type { SessionOrigin } from '@ai-usage/report-core/session-query';
import type { WebContractClient } from '@ai-usage/web-contract';
import { PublicErrorData } from '@ai-usage/web-contract/errors';
import { rpcErrorFamilies } from '@ai-usage/web-contract/rpc-error-families';
import type { JsonWireValue } from '@ai-usage/web-contract/schema-conventions';
import { type ClientLink, createORPCClient, type InferClientContext, ORPCError } from '@orpc/client';
import { createORPCSvelteQueryUtils } from '@orpc/svelte-query';
import { isSuccess } from 'effect/Result';

/**
 * The interface of `src/lib/rpc/client.ts` over the API of the Rust server. The static build puts this module in the
 * place of that one, so the pages, their queries and their error states are the same.
 */
type CurrentClient = typeof import('../src/lib/rpc/client');

interface Failure {
  readonly code: string;
  readonly data: unknown;
  readonly message: string;
}

/** What the generated client gives: an answer, or why there is none. */
type Called<Answer> =
  | { readonly error: Failure; readonly ok: false; readonly status: number | null }
  | { readonly ok: true; readonly value: Answer };

interface CallOptions {
  readonly headers?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
}

/**
 * The API names the origins of a Session. The contract writes any text there, and refuses what is none of them. A member
 * that is undefined is not in the JSON of a question, so it is one that is not there. A moment is a text.
 */
type Asked<Value> = Value extends CanonicalInstant
  ? string
  : {
      readonly [Key in keyof Value]: Key extends 'origin'
        ? readonly SessionOrigin[]
        : Asked<Exclude<Value[Key], undefined>>;
    };

/**
 * The API bounds a version to the one there is, gives a cell of the activity (day, hour, Sessions) as a list of three
 * numbers, and writes a moment in one form. A type tells none of it, so they are a number, a list of numbers and a text
 * here. The client checks them. What may be any JSON holds nothing of that, and has no end.
 */
type Told<Value> = JsonWireValue extends Value
  ? Value
  : Value extends ReportActivityCell
    ? readonly number[]
    : Value extends CanonicalInstant
      ? string
      : { readonly [Key in keyof Value]: Key extends 'schemaVersion' | 'version' ? number : Told<Value[Key]> };

/** Each procedure of the contract that is there takes the same input and gives the same answer. */
type Served<Procedure> = Procedure extends (input: infer Input, ...rest: never[]) => Promise<infer Answer>
  ? (input: Asked<Input>, options: CallOptions) => Promise<Called<Told<Answer>>>
  : { readonly [Name in keyof Procedure]?: Served<Procedure[Name]> };

/**
 * What came of a save has the reason why nothing was saved, or both other members. Nothing tags the two, so the API can
 * only describe them as one object, and the generated client takes one that has some of each.
 */
const saveSkill = async (...asked: Parameters<typeof saveManagedMarkdown>) => {
  const called = await saveManagedMarkdown(...asked);
  if (!called.ok) {
    return called;
  }
  const { document, reason, snapshot: saved } = called.value;
  if (reason !== undefined && document === undefined && saved === undefined) {
    return { ok: true, value: { reason } } as const;
  }
  if (reason === undefined && document !== undefined && saved !== undefined) {
    return { ok: true, value: { document, snapshot: saved } } as const;
  }
  const error = { code: 'IncompatibleAnswer', data: null, message: 'The server does not say whether it saved.' };
  return { error, ok: false, status: 200 } as const;
};

/** The operations of the server, at the place each has in the contract. An operation is moved by adding its line. */
const served = {
  campaign: { labelOverrides },
  quota: { announcements, history },
  report: { activityRange, focusedBreakdown, focusedOverview, focusedSupport, revisionBootstrap, revisionManifest },
  session: { campaignChildren, lookup, neighbors, page },
  skills: {
    createTargetDirectory,
    knownProjectPaths,
    managedMarkdown,
    observations,
    previewReconcileAll,
    projectInventories,
    projectMarkdown,
    reconcileAll,
    reconcileOne,
    refreshSnapshot,
    saveConfig,
    saveManagedMarkdown: saveSkill,
    snapshot,
    toggleProjection,
  },
  sync: { fleet, setMachineLabel },
  workThreads: { command, detail, list },
} satisfies Served<WebContractClient>;

const decodePublicErrorData = decodeOwned(PublicErrorData);

/** An error that this procedure declares. Pages show its words, and tell any other as a failure of the server. */
const isDeclared = (path: readonly string[], { code, data }: Omit<Failure, 'message'>): boolean =>
  (rpcErrorFamilies[path.join('/')] ?? []).includes(code) && isSuccess(decodePublicErrorData(data));

/** The pages know a server that cannot be reached by the words of a browser, as with the current client. */
export class UnreachableServerError extends TypeError {
  readonly failure: Failure;

  constructor(failure: Failure) {
    super('Failed to fetch', { cause: failure });
    this.failure = failure;
  }
}

/** An answer that is not of the shape that the API describes. No server told a failure, so the pages must not say that one did. */
export class UnreadableAnswerError extends Error {
  override readonly name = 'UnreadableAnswerError';

  constructor({ message }: Failure) {
    super(message);
  }
}

/** What the current client rejects with, for the same thing seen by the pages. */
const rejectionOf = (path: readonly string[], failure: Failure, status: number | null): Error => {
  if (status === null) {
    return new UnreachableServerError(failure);
  }
  if (status < 400) {
    return new UnreadableAnswerError(failure);
  }
  const { code, data, message } = failure;
  return new ORPCError(code, {
    data,
    defined: isDeclared(path, failure),
    message,
    status,
  });
};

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

/** The signals that end a call of this operation, as `report/activityRange`. */
type LimitsOf = (operation: string) => readonly AbortSignal[];

const linkOf = (
  headers: CallOptions['headers'],
  limitsOf: LimitsOf = () => [],
): ClientLink<InferClientContext<WebContractClient>> => ({
  call: async (path, input, { signal }) => {
    signal?.throwIfAborted();
    const operation = operationAt(path);
    if (operation === undefined) {
      const missing = { code: 'Unavailable', data: { reason: 'operation-not-served' } };
      throw new ORPCError(missing.code, {
        data: missing.data,
        defined: isDeclared(path, missing),
        message: `This server does not answer ${path.join('.')} yet.`,
        status: 501,
      });
    }
    const limits = limitsOf(path.join('/'));
    const ends = [...(signal === undefined ? [] : [signal]), ...limits];
    const answer = operation(input, {
      ...(headers === undefined ? {} : { headers }),
      ...(ends.length === 0 ? {} : { signal: AbortSignal.any(ends) }),
    });
    const called = await answer.catch((cause: unknown) => {
      if (signal?.aborted || !limits.some((limit) => limit.aborted)) {
        throw cause;
      }
      throw new ORPCError('TIMEOUT', { cause, message: 'The web server did not answer in time.' });
    });
    if (called.ok) {
      return called.value;
    }
    throw rejectionOf(path, called.error, called.status);
  },
});

export const createBrowserWebRpcClient: CurrentClient['createBrowserWebRpcClient'] = (requestOwner) =>
  createORPCClient<WebContractClient>(
    linkOf(requestOwner === undefined ? undefined : { 'x-ai-usage-request-owner': requestOwner }),
  );

/** A client that waits for no answer longer than its limits. Such an answer is one more that did not come. */
export const createLimitedWebRpcClient = (limitsOf: LimitsOf): WebContractClient =>
  createORPCClient<WebContractClient>(linkOf(undefined, limitsOf));

export const createWebRpcQueryUtils: CurrentClient['createWebRpcQueryUtils'] = (client) =>
  createORPCSvelteQueryUtils(client);
