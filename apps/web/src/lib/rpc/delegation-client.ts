import { isRecord } from '@ai-usage/report-core/datasets';
import { decodeOwned } from '@ai-usage/report-core/schema-boundary';
import {
  type DelegationCancelInput,
  type DelegationCancelOutput,
  type DelegationContractClient,
  type DelegationIssueWire,
  type DelegationJobInput,
  type DelegationJobsInput,
  type DelegationJobsOutput,
  type DelegationJobViewWire,
  type DelegationQualificationWire,
  type DelegationRecordAcceptanceInput,
  type DelegationRecordAcceptanceOutput,
  type DelegationSaveSettingsInput,
  type DelegationSaveSettingsOutput,
  type DelegationSettingsView,
  type DelegationSimulateInput,
  delegationIssueSchema,
  parseDelegationCancelOutput,
  parseDelegationJobsOutput,
  parseDelegationJobView,
  parseDelegationQualificationWire,
  parseDelegationRecordAcceptanceOutput,
  parseDelegationSaveSettingsOutput,
  parseDelegationSettingsView,
} from '@ai-usage/web-contract/delegation';
import { ORPCError } from '@orpc/client';
import { isSuccess } from 'effect/Result';
import { isExpectedPrefetchFailure } from '../features/shell/prefetch-errors';

export type DelegationRpcTransport = Pick<
  DelegationContractClient,
  'cancel' | 'job' | 'jobs' | 'recordAcceptance' | 'saveSettings' | 'settings' | 'simulate'
>;

export interface DelegationClientCallOptions {
  readonly signal?: AbortSignal;
}

export const delegationErrorTags = [
  'Conflict',
  'EngineUnavailable',
  'ForbiddenDemo',
  'IncompatibleStore',
  'InvalidInput',
  'Unavailable',
] as const;
export type DelegationErrorTag = (typeof delegationErrorTags)[number];

/**
 * A failure the page renders: the defined error's tag and message, plus what the contract attached
 * to it (the current revision on a conflict, the issues by config path on an invalid write, the
 * stable reason such as `job-not-found`). Anything that is not a defined error is `Unavailable`
 * with fixed text, so no server detail reaches the page.
 */
export interface DelegationClientError {
  readonly issues?: readonly DelegationIssueWire[];
  readonly message: string;
  readonly reason?: string;
  readonly revision?: string;
  readonly tag: DelegationErrorTag;
}

export type DelegationClientResult<Data> =
  | { readonly data: Data; readonly ok: true }
  | { readonly error: DelegationClientError; readonly ok: false };

export interface DelegationClient {
  readonly cancel: (
    input: DelegationCancelInput,
    options?: DelegationClientCallOptions,
  ) => Promise<DelegationClientResult<DelegationCancelOutput>>;
  readonly job: (
    input: DelegationJobInput,
    options?: DelegationClientCallOptions,
  ) => Promise<DelegationClientResult<DelegationJobViewWire>>;
  readonly jobs: (
    input: DelegationJobsInput,
    options?: DelegationClientCallOptions,
  ) => Promise<DelegationClientResult<DelegationJobsOutput>>;
  readonly recordAcceptance: (
    input: DelegationRecordAcceptanceInput,
    options?: DelegationClientCallOptions,
  ) => Promise<DelegationClientResult<DelegationRecordAcceptanceOutput>>;
  readonly saveSettings: (
    input: DelegationSaveSettingsInput,
    options?: DelegationClientCallOptions,
  ) => Promise<DelegationClientResult<DelegationSaveSettingsOutput>>;
  /** Answers the view; every failure rejects with a `DelegationSettingsReadError`, an abort as itself. */
  readonly settings: (options?: DelegationClientCallOptions) => Promise<DelegationSettingsView>;
  readonly simulate: (
    input: DelegationSimulateInput,
    options?: DelegationClientCallOptions,
  ) => Promise<DelegationClientResult<DelegationQualificationWire>>;
}

const isDelegationErrorTag = (value: unknown): value is DelegationErrorTag =>
  typeof value === 'string' && (delegationErrorTags as readonly string[]).includes(value);

const decodeDelegationIssue = decodeOwned(delegationIssueSchema);

/** What a defined error attached, read defensively: only the shapes the contract declares survive. */
const errorDetail = (data: unknown): Pick<DelegationClientError, 'issues' | 'reason' | 'revision'> => {
  if (!isRecord(data)) {
    return {};
  }
  const issues = Array.isArray(data.issues)
    ? data.issues.flatMap((issue) => {
        const parsed = decodeDelegationIssue(issue);
        return isSuccess(parsed) ? [parsed.success] : [];
      })
    : undefined;
  return {
    ...(issues === undefined ? {} : { issues }),
    ...(typeof data.reason === 'string' ? { reason: data.reason } : {}),
    ...(typeof data.revision === 'string' ? { revision: data.revision } : {}),
  };
};

const failure = (error: unknown, fallback: string): DelegationClientResult<never> => {
  if (error instanceof ORPCError && error.defined && isDelegationErrorTag(error.code)) {
    return { error: { ...errorDetail(error.data), message: error.message, tag: error.code }, ok: false };
  }
  return { error: { message: fallback, tag: 'Unavailable' }, ok: false };
};

const callOptions = (options: DelegationClientCallOptions) =>
  options.signal === undefined ? undefined : { signal: options.signal };

/**
 * A settings read that did not answer, as Query owns it (ADR 0076): the defined error's tag, message
 * and reason, or `Unavailable` with fixed text for anything else (an undefined error, a transport
 * failure, an answer the contract refuses), whose original error stays the cause. It is an oRPC error,
 * so the shell's one classifier of expected read failures (`isExpectedPrefetchFailure`) judges it by its
 * code: a defined error's code is its tag; the fallback's code is `Unavailable` only when that classifier
 * expects its cause (a network failure, a gateway or timeout status), and `UNEXPECTED` otherwise, so a
 * refused answer, an internal error or a client bug stays a reported defect behind the same text.
 */
export class DelegationSettingsReadError extends ORPCError<string, undefined> {
  override readonly name = 'DelegationSettingsReadError';
  readonly reason: string | undefined;
  readonly tag: DelegationErrorTag;

  constructor(
    tag: DelegationErrorTag,
    message: string,
    options: {
      readonly cause?: unknown;
      readonly code?: string;
      readonly defined?: boolean;
      readonly reason?: string;
    } = {},
  ) {
    super(options.code ?? tag, { cause: options.cause, defined: options.defined ?? false, message });
    this.tag = tag;
    this.reason = options.reason;
  }
}

/** The text of a settings read that failed without a defined error. */
export const DELEGATION_SETTINGS_UNAVAILABLE = 'Delegation settings are unavailable.';

const isAbortError = (error: unknown): boolean => error instanceof Error && error.name === 'AbortError';

const settingsFailure = (error: unknown): DelegationSettingsReadError => {
  if (error instanceof ORPCError && error.defined && isDelegationErrorTag(error.code)) {
    const { reason } = errorDetail(error.data);
    return new DelegationSettingsReadError(error.code, error.message, {
      cause: error,
      defined: true,
      ...(reason === undefined ? {} : { reason }),
    });
  }
  return new DelegationSettingsReadError('Unavailable', DELEGATION_SETTINGS_UNAVAILABLE, {
    cause: error,
    code: isExpectedPrefetchFailure(error) ? 'Unavailable' : 'UNEXPECTED',
  });
};

/** The settings read: answers the view or rejects; cancellation is the caller's and is re-thrown as itself. */
const readSettings = async (
  transport: DelegationRpcTransport,
  options: DelegationClientCallOptions,
): Promise<DelegationSettingsView> => {
  try {
    options.signal?.throwIfAborted();
    const result = await transport.settings({}, callOptions(options));
    options.signal?.throwIfAborted();
    return parseDelegationSettingsView(result);
  } catch (error) {
    options.signal?.throwIfAborted();
    if (isAbortError(error)) {
      throw error;
    }
    throw settingsFailure(error);
  }
};

const guarded = async <Data>(
  options: DelegationClientCallOptions,
  call: () => Promise<unknown>,
  parse: (value: unknown) => Data,
  fallback: string,
): Promise<DelegationClientResult<Data>> => {
  try {
    options.signal?.throwIfAborted();
    const result = await call();
    options.signal?.throwIfAborted();
    return { data: parse(result), ok: true };
  } catch (error) {
    // Cancellation is the caller's; it is never reported as an availability failure.
    options.signal?.throwIfAborted();
    return failure(error, fallback);
  }
};

/**
 * The browser-side delegation client: every answer of the jobs reads and the commands is a result
 * the page renders, never an exception, except cancellation which is re-thrown. Defined errors keep
 * their tag and detail. The settings read rejects instead (`DelegationSettingsReadError`).
 */
export const createDelegationClient = (transport: DelegationRpcTransport): DelegationClient => ({
  cancel: (input, options = {}) =>
    guarded(
      options,
      () => transport.cancel(input, callOptions(options)),
      parseDelegationCancelOutput,
      'The cancellation could not be recorded.',
    ),
  job: (input, options = {}) =>
    guarded(
      options,
      () => transport.job(input, callOptions(options)),
      parseDelegationJobView,
      'The delegation job is unavailable.',
    ),
  jobs: (input, options = {}) =>
    guarded(
      options,
      () => transport.jobs(input, callOptions(options)),
      parseDelegationJobsOutput,
      'Delegation jobs are unavailable.',
    ),
  recordAcceptance: (input, options = {}) =>
    guarded(
      options,
      () => transport.recordAcceptance(input, callOptions(options)),
      parseDelegationRecordAcceptanceOutput,
      'The acceptance could not be recorded.',
    ),
  saveSettings: (input, options = {}) =>
    guarded(
      options,
      () => transport.saveSettings(input, callOptions(options)),
      parseDelegationSaveSettingsOutput,
      'The delegation settings could not be written.',
    ),
  settings: (options = {}) => readSettings(transport, options),
  simulate: (input, options = {}) =>
    guarded(
      options,
      () => transport.simulate(input, callOptions(options)),
      parseDelegationQualificationWire,
      'The delegation could not be simulated.',
    ),
});
