import type { CanonicalInstant } from '@ai-usage/report-core/canonical-instant';
import { decodeOwned } from '@ai-usage/report-core/schema-boundary';
import { WORK_ATTENTION_BOUNDS, type WorkAttentionDataset } from '@ai-usage/report-core/work-attention';
import type { WebContractClient } from '@ai-usage/web-contract';
import { ownedParser } from '@ai-usage/web-contract/schema-conventions';
import {
  type WorkAttentionInput,
  workAttentionDatasetSchema,
  workAttentionInputSchema,
} from '@ai-usage/web-contract/work';
import { ORPCError } from '@orpc/client';
import { isFailure } from 'effect/Result';

/**
 * Browser-side reader of `work.attention`. The client decodes an `unknown` response with the
 * contract's own dataset schema instead of trusting a transport type: an unexpected shape is a typed
 * `MalformedResponse` failure, never a partially rendered dataset. Every failure rejects with a
 * `WorkAttentionQueryError`, so Query owns it (ADR 0076).
 */
export type WorkAttentionRequest = WorkAttentionInput;

export interface WorkAttentionClientCallOptions {
  readonly signal?: AbortSignal;
}

export type WorkAttentionErrorTag = 'ForbiddenDemo' | 'IncompatibleStore' | 'MalformedResponse' | 'Unavailable';

/** A failed `work.attention` read, typed by the declared error it came from (or `MalformedResponse`). */
export class WorkAttentionQueryError extends Error {
  override readonly name = 'WorkAttentionQueryError';
  readonly tag: WorkAttentionErrorTag;

  constructor(error: { readonly message: string; readonly tag: WorkAttentionErrorTag }, options?: ErrorOptions) {
    super(error.message, options);
    this.tag = error.tag;
  }
}

export interface WorkAttentionClient {
  attention: (input: WorkAttentionRequest, options?: WorkAttentionClientCallOptions) => Promise<WorkAttentionDataset>;
}

/** The minimal structural shape of the oRPC client; the integrator binds the generated contract type. */
export interface WorkAttentionRpc {
  readonly work: {
    attention: (input: WorkAttentionRequest, options?: WorkAttentionClientCallOptions) => Promise<unknown>;
  };
}

export const WORK_ATTENTION_LIMIT_BOUNDS = { max: WORK_ATTENTION_BOUNDS.maxRoots, min: 1 } as const;

const DECLARED_ERROR_TAGS = new Set<WorkAttentionErrorTag>(['ForbiddenDemo', 'IncompatibleStore', 'Unavailable']);

const UNAVAILABLE_MESSAGE = 'Work attention observations are unavailable.';
const MALFORMED_MESSAGE = 'The Work attention response did not match the shared contract.';

const decodeWorkAttentionDataset = decodeOwned(workAttentionDatasetSchema);

/** `T` with every `CanonicalInstant` read as the plain string the contract's dataset schema decodes. */
type WithPlainInstants<T> = T extends CanonicalInstant
  ? string
  : T extends readonly (infer Item)[]
    ? readonly WithPlainInstants<Item>[]
    : T extends object
      ? { readonly [Key in keyof T]: WithPlainInstants<T[Key]> }
      : T;

/**
 * Restores the `CanonicalInstant` brand on a decoded dataset. The parameter type makes the compiler check
 * every other field of the contract's decoded value against report-core's `WorkAttentionDataset`, so a
 * drift between the two (a field made nullable in one only, a renamed or missing key) fails the
 * typecheck. The brand is the one difference left: the contract's instant check is `isCanonicalInstant`,
 * the only rule the brand carries.
 */
const withInstantBrand = (decoded: WithPlainInstants<WorkAttentionDataset>): WorkAttentionDataset =>
  decoded as WorkAttentionDataset;

/**
 * Decodes an untrusted value with the contract's own dataset schema, the one the server checks its answer
 * against: the browser refuses exactly what the server may not send. Returns `undefined` for anything
 * else; nothing is defaulted or dropped silently.
 */
export const parseWorkAttentionDataset = (value: unknown): WorkAttentionDataset | undefined => {
  const decoded = decodeWorkAttentionDataset(value);
  if (isFailure(decoded)) {
    return;
  }
  return withInstantBrand(decoded.success);
};

const isDeclaredErrorTag = (code: string): code is WorkAttentionErrorTag =>
  DECLARED_ERROR_TAGS.has(code as WorkAttentionErrorTag);

/** Throws, before any request, for an input the contract refuses (a programming error, not a read failure). */
const parseWorkAttentionRequest = ownedParser(workAttentionInputSchema, 'Work attention request');

const normalizeRequest = (input: WorkAttentionRequest): WorkAttentionRequest => {
  const limit = input.limit;
  if (
    limit !== undefined &&
    !(
      Number.isSafeInteger(limit) &&
      limit >= WORK_ATTENTION_LIMIT_BOUNDS.min &&
      limit <= WORK_ATTENTION_LIMIT_BOUNDS.max
    )
  ) {
    throw new RangeError(`Work attention limit must be an integer between 1 and ${WORK_ATTENTION_LIMIT_BOUNDS.max}.`);
  }
  return parseWorkAttentionRequest(input);
};

export const createWorkAttentionClient = (rpc: WorkAttentionRpc): WorkAttentionClient => ({
  attention: async (input, options = {}) => {
    const request = normalizeRequest(input);
    let response: unknown;
    try {
      options.signal?.throwIfAborted();
      response = await rpc.work.attention(request, options);
      options.signal?.throwIfAborted();
    } catch (error) {
      options.signal?.throwIfAborted();
      // A declared error keeps its tag and message; anything else is one generic unavailability.
      if (error instanceof ORPCError && error.defined && isDeclaredErrorTag(error.code)) {
        throw new WorkAttentionQueryError({ message: error.message, tag: error.code }, { cause: error });
      }
      throw new WorkAttentionQueryError({ message: UNAVAILABLE_MESSAGE, tag: 'Unavailable' }, { cause: error });
    }
    const data = parseWorkAttentionDataset(response);
    if (data === undefined) {
      throw new WorkAttentionQueryError({ message: MALFORMED_MESSAGE, tag: 'MalformedResponse' });
    }
    return data;
  },
});

/**
 * Integration seam: binds the generated contract client to the narrowing above. `work.attention`
 * is part of the web contract; this stays one named function so the composition root and the
 * tests construct the client the same way.
 */
export const resolveWorkAttentionClient = (rpc: WebContractClient): WorkAttentionClient =>
  createWorkAttentionClient(rpc);
