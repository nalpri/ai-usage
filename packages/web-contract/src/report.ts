import {
  CampaignLabelOverrideMutationSchema,
  CampaignLabelOverridesSchema,
  type CampaignLabelOverride as CoreCampaignLabelOverride,
} from '@ai-usage/report-core/campaign-label';
import { parseCanonicalInstant } from '@ai-usage/report-core/canonical-instant';
import { isRecord } from '@ai-usage/report-core/datasets';
import {
  type FocusedBreakdownRequest,
  FocusedBreakdownRequestSchema,
  type FocusedBreakdownResult,
  type FocusedOverviewRequest,
  FocusedOverviewRequestSchema,
  type FocusedOverviewResult,
  type FocusedRevisionRequest,
  FocusedRevisionRequestSchema,
  type FocusedSupportResult,
  focusedBreakdownFingerprint,
  focusedOverviewFingerprint,
  focusedRevisionFingerprint,
  parseFocusedBreakdownRequest,
  parseFocusedOverviewRequest,
  parseFocusedReportQueryResult,
  parseFocusedRevisionRequest,
} from '@ai-usage/report-core/focused-report-query';
import {
  type ProviderQuotaHistoryRequest as CoreProviderQuotaHistoryRequest,
  type ProviderQuotaHistoryResult as CoreProviderQuotaHistoryResult,
  parseProviderQuotaHistoryRequest,
  parseProviderQuotaHistoryResult,
} from '@ai-usage/report-core/provider-quota';
import { parseReportActivityRange, type ReportActivityRange } from '@ai-usage/report-core/report-activity-range';
import {
  MAX_BREAKDOWN_REFRESH_BYTES,
  MAX_OVERVIEW_REFRESH_BYTES,
  MAX_SERVED_BOOTSTRAP_BYTES,
} from '@ai-usage/report-core/report-budgets';
import { contractSchema } from '@ai-usage/report-core/schema-boundary';
import { isServedRevision, parseServedRevision } from '@ai-usage/report-core/served-revision';
import type { SessionQueryServerResult } from '@ai-usage/report-core/session-query';
import type { ContractRouterClient } from '@orpc/contract';
import * as Exit from 'effect/Exit';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as SchemaIssue from 'effect/SchemaIssue';
import { publicErrorMap } from './errors';
import { rpcProcedure } from './rpc-procedure';
import {
  boundedText,
  EmptyInput,
  handParserContract,
  isJsonWireValue,
  jsonWire,
  jsonWithinBytes,
} from './schema-conventions';

const PROJECT_SOURCE_REFERENCE_PATTERN = /^project-source:[a-f0-9]{64}$/u;
const REPORT_MANIFEST_FINGERPRINT = 'report-manifest:v1:{}';
const MAX_PROJECT_GROUPS = 256;
const MAX_PROJECT_GROUP_TEXT_CHARACTERS = 240;
const MAX_PROJECT_GROUP_COMMAND_BYTES = 68 * 1024;
const MAX_PUBLIC_ERROR_MESSAGE_CHARACTERS = 512;
const textEncoder = new TextEncoder();

const assertExactKeys = (record: Record<string, unknown>, keys: readonly string[], label: string): void => {
  const expected = new Set(keys);
  if (Object.keys(record).length !== keys.length || Object.keys(record).some((key) => !expected.has(key))) {
    throw new Error(`Invalid ${label}.`);
  }
};

const assertAllowedKeys = (
  record: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
  label: string,
): void => {
  const allowed = new Set([...required, ...optional]);
  if (required.some((key) => !Object.hasOwn(record, key)) || Object.keys(record).some((key) => !allowed.has(key))) {
    throw new Error(`Invalid ${label}.`);
  }
};

const assertBoundedJson = (value: unknown, maximumBytes: number, label: string): void => {
  if (!isJsonWireValue(value) || textEncoder.encode(JSON.stringify(value)).byteLength > maximumBytes) {
    throw new Error(`Invalid ${label}.`);
  }
};

/** A contract schema over a hand parser not converted yet: one issue, `Invalid <label>.` */
const parsedSchema = <Output>(label: string, parser: (value: unknown) => Output) =>
  handParserContract(parser, `Invalid ${label}.`);

/**
 * `schema`, refusing with one issue at the root that reads `Invalid <label>.` whichever of its checks
 * fails. These procedures have always answered a refusal that way (plan 148 decision 9): a caller, and the
 * `InvalidInput` answer of a refused request, see the same refusal as before the hand parsers went.
 */
const refusedAsOneIssue = <S extends Schema.Top & Schema.ConstraintDecoder<unknown>>(schema: S, label: string) => {
  const decode = Schema.decodeUnknownResult(schema);
  const message = `Invalid ${label}.`;
  return Schema.declareConstructor<S['Type'], S['Encoded']>()([], () => (input, _self, options) => {
    const decoded = decode(input, options);
    return Result.isSuccess(decoded)
      ? Exit.succeed(decoded.success)
      : Exit.fail(new SchemaIssue.InvalidValue({ message }));
  });
};

/** A served revision: `parseServedRevision`'s rule, as a string check. */
const servedRevisionSchema = Schema.String.check(Schema.makeFilter((value: string) => isServedRevision(value)));

const parseNonEmptyText = (value: unknown, label: string, maximum = MAX_PROJECT_GROUP_TEXT_CHARACTERS): string => {
  if (typeof value !== 'string' || value.length === 0 || value.length > maximum) {
    throw new Error(`Invalid ${label}.`);
  }
  return value;
};

const parseNonEmptyProtocolMessage = (value: unknown): string => {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error('Invalid focused report error message.');
  }
  return value;
};

const parseNonNegativeSafeInteger = (value: unknown, label: string): number => {
  if (!(Number.isSafeInteger(value) && Number(value) >= 0)) {
    throw new Error(`Invalid ${label}.`);
  }
  return Number(value);
};

const parseReportRevision = (value: unknown): string => {
  try {
    return parseServedRevision(value, 'report revision');
  } catch (error) {
    throw new Error('Invalid report revision.', { cause: error });
  }
};

export interface ReportRevisionManifest {
  readonly captureFingerprint: string;
  readonly expiresAt: number;
  readonly generatedAt: string;
  readonly publishedAt: number;
  readonly revision: string;
  readonly rowsBytes: number;
  readonly sessionQueryBytes?: number;
  readonly supportBytes: number;
}

/**
 * Why no report can be served, as a closed vocabulary. The browser chooses its sentence from this
 * token alone: the error message never carries store or engine detail (paths stay on the server).
 */
export const reportUnavailableReasons = [
  'no-store',
  'no-publication',
  'store-newer',
  'store-older',
  'store-corrupt',
  'store-busy',
  'read-failed',
] as const;

export type ReportUnavailableReason = (typeof reportUnavailableReasons)[number];

const reportUnavailableReasonSet = new Set<string>(reportUnavailableReasons);

export const isReportUnavailableReason = (value: unknown): value is ReportUnavailableReason =>
  typeof value === 'string' && reportUnavailableReasonSet.has(value);

export interface RevisionUnavailableError {
  readonly message: string;
  readonly reason: ReportUnavailableReason;
  readonly tag: 'RevisionUnavailable';
}

export type ReportRevisionManifestResult =
  | { readonly manifest: ReportRevisionManifest; readonly ok: true; readonly requestFingerprint: string }
  | {
      readonly error: RevisionUnavailableError;
      readonly ok: false;
      readonly requestFingerprint: string;
    };

export type ReportRevisionBootstrapResult =
  | {
      readonly bootstrap: FocusedSupportResult;
      readonly manifest: ReportRevisionManifest;
      readonly ok: true;
      readonly requestFingerprint: string;
    }
  | Extract<ReportRevisionManifestResult, { readonly ok: false }>;

const parseManifest = (value: unknown): ReportRevisionManifest => {
  if (!isRecord(value)) {
    throw new Error('Invalid report manifest.');
  }
  assertAllowedKeys(
    value,
    ['captureFingerprint', 'expiresAt', 'generatedAt', 'publishedAt', 'revision', 'rowsBytes', 'supportBytes'],
    ['sessionQueryBytes'],
    'report manifest',
  );
  const captureFingerprint = parseNonEmptyText(value.captureFingerprint, 'capture fingerprint', 512);
  const generatedAt = parseCanonicalInstant(value.generatedAt, 'generated timestamp');
  return {
    captureFingerprint,
    expiresAt: parseNonNegativeSafeInteger(value.expiresAt, 'manifest expiry'),
    generatedAt,
    publishedAt: parseNonNegativeSafeInteger(value.publishedAt, 'manifest publication'),
    revision: parseReportRevision(value.revision),
    rowsBytes: parseNonNegativeSafeInteger(value.rowsBytes, 'manifest rows bytes'),
    ...(value.sessionQueryBytes === undefined
      ? {}
      : { sessionQueryBytes: parseNonNegativeSafeInteger(value.sessionQueryBytes, 'manifest Session bytes') }),
    supportBytes: parseNonNegativeSafeInteger(value.supportBytes, 'manifest support bytes'),
  };
};

const parseRevisionUnavailable = (value: unknown): RevisionUnavailableError => {
  if (!isRecord(value)) {
    throw new Error('Invalid revision unavailable error.');
  }
  assertExactKeys(value, ['message', 'reason', 'tag'], 'revision unavailable error');
  if (value.tag !== 'RevisionUnavailable') {
    throw new Error('Invalid revision unavailable tag.');
  }
  if (!isReportUnavailableReason(value.reason)) {
    throw new Error('Invalid revision unavailable reason.');
  }
  return {
    message: parseNonEmptyText(value.message, 'revision unavailable message', MAX_PUBLIC_ERROR_MESSAGE_CHARACTERS),
    reason: value.reason,
    tag: value.tag,
  };
};

const parseReportRevisionManifestResult = (value: unknown): ReportRevisionManifestResult => {
  assertBoundedJson(value, MAX_SERVED_BOOTSTRAP_BYTES, 'report manifest result');
  if (!isRecord(value) || value.requestFingerprint !== REPORT_MANIFEST_FINGERPRINT) {
    throw new Error('Invalid report manifest result.');
  }
  if (value.ok === true) {
    assertExactKeys(value, ['manifest', 'ok', 'requestFingerprint'], 'report manifest result');
    return { manifest: parseManifest(value.manifest), ok: true, requestFingerprint: REPORT_MANIFEST_FINGERPRINT };
  }
  if (value.ok !== false) {
    throw new Error('Invalid report manifest result status.');
  }
  assertExactKeys(value, ['error', 'ok', 'requestFingerprint'], 'report manifest result');
  return { error: parseRevisionUnavailable(value.error), ok: false, requestFingerprint: REPORT_MANIFEST_FINGERPRINT };
};

/**
 * The shell's activity range, or why the current revision cannot answer it. Like the manifest it is a
 * current-alias read: an unavailable report is an answer with its closed reason, not a thrown error.
 */
export type ReportActivityRangeResult =
  | { readonly ok: true; readonly range: ReportActivityRange }
  | { readonly error: RevisionUnavailableError; readonly ok: false };

const parseReportActivityRangeResult = (value: unknown): ReportActivityRangeResult => {
  assertBoundedJson(value, MAX_SERVED_BOOTSTRAP_BYTES, 'report activity range result');
  if (!isRecord(value)) {
    throw new Error('Invalid report activity range result.');
  }
  if (value.ok === true) {
    assertExactKeys(value, ['ok', 'range'], 'report activity range result');
    return { ok: true, range: parseReportActivityRange(value.range) };
  }
  if (value.ok !== false) {
    throw new Error('Invalid report activity range result status.');
  }
  assertExactKeys(value, ['error', 'ok'], 'report activity range result');
  return { error: parseRevisionUnavailable(value.error), ok: false };
};

const parseReportRevisionBootstrapResult = (value: unknown): ReportRevisionBootstrapResult => {
  assertBoundedJson(value, MAX_SERVED_BOOTSTRAP_BYTES, 'report bootstrap result');
  if (!(isRecord(value) && value.requestFingerprint === REPORT_MANIFEST_FINGERPRINT)) {
    throw new Error('Invalid report bootstrap result.');
  }
  if (value.ok !== true) {
    if (value.ok !== false) {
      throw new Error('Invalid report bootstrap result status.');
    }
    assertExactKeys(value, ['error', 'ok', 'requestFingerprint'], 'report bootstrap result');
    return {
      error: parseRevisionUnavailable(value.error),
      ok: false,
      requestFingerprint: REPORT_MANIFEST_FINGERPRINT,
    };
  }
  assertExactKeys(value, ['bootstrap', 'manifest', 'ok', 'requestFingerprint'], 'report bootstrap result');
  const manifest = parseManifest(value.manifest);
  return {
    bootstrap: parseFocusedReportQueryResult('support', value.bootstrap, { revision: manifest.revision }),
    manifest,
    ok: true,
    requestFingerprint: REPORT_MANIFEST_FINGERPRINT,
  };
};

export type FocusedReportServerResult<Result> = SessionQueryServerResult<Result>;

const parseFocusedEnvelopeShape = <Result>(value: unknown, maximumBytes: number): FocusedReportServerResult<Result> => {
  assertBoundedJson(value, maximumBytes, 'focused report result');
  if (!isRecord(value)) {
    throw new Error('Invalid focused report result.');
  }
  const revision = parseReportRevision(value.revision);
  const requestFingerprint = parseNonEmptyText(value.requestFingerprint, 'request fingerprint', 512);
  if (value.ok === true) {
    assertExactKeys(value, ['data', 'ok', 'requestFingerprint', 'revision'], 'focused report result');
    if (!isRecord(value.data)) {
      throw new Error('Invalid focused report data.');
    }
    return { data: value.data as Result, ok: true, requestFingerprint, revision };
  }
  if (value.ok !== false || !isRecord(value.error)) {
    throw new Error('Invalid focused report result status.');
  }
  assertExactKeys(value, ['error', 'ok', 'requestFingerprint', 'revision'], 'focused report result');
  assertExactKeys(value.error, ['message', 'revision', 'tag'], 'focused report error');
  if (
    (value.error.tag !== 'QueryFailed' && value.error.tag !== 'RevisionExpired') ||
    value.error.revision !== revision
  ) {
    throw new Error('Invalid focused report error.');
  }
  return {
    error: {
      message: parseNonEmptyProtocolMessage(value.error.message),
      revision,
      tag: value.error.tag,
    },
    ok: false,
    requestFingerprint,
    revision,
  };
};

const parseFocusedResultFor = <Request, Result>(
  value: unknown,
  request: Request,
  maximumBytes: number,
  revision: string,
  fingerprint: string,
  parseData: (value: unknown, request: Request) => Result,
): FocusedReportServerResult<Result> => {
  const envelope = parseFocusedEnvelopeShape<Result>(value, maximumBytes);
  if (envelope.revision !== revision || envelope.requestFingerprint !== fingerprint) {
    throw new Error('Focused report result identity does not match its request.');
  }
  return envelope.ok ? { ...envelope, data: parseData(envelope.data, request) } : envelope;
};

export const parseFocusedSupportServerResult = (
  value: unknown,
  input: FocusedRevisionRequest,
): FocusedReportServerResult<FocusedSupportResult> => {
  const request = parseFocusedRevisionRequest(input);
  return parseFocusedResultFor(
    value,
    request,
    MAX_SERVED_BOOTSTRAP_BYTES,
    request.revision,
    focusedRevisionFingerprint('support', request),
    (data, parsed) => parseFocusedReportQueryResult('support', data, parsed),
  );
};

export const parseFocusedOverviewServerResult = (
  value: unknown,
  input: FocusedOverviewRequest,
): FocusedReportServerResult<FocusedOverviewResult> => {
  const request = parseFocusedOverviewRequest(input);
  return parseFocusedResultFor(
    value,
    request,
    MAX_OVERVIEW_REFRESH_BYTES,
    request.query.revision,
    focusedOverviewFingerprint(request),
    (data, parsed) => parseFocusedReportQueryResult('overview', data, parsed),
  );
};

export const parseFocusedBreakdownServerResult = (
  value: unknown,
  input: FocusedBreakdownRequest,
): FocusedReportServerResult<FocusedBreakdownResult> => {
  const request = parseFocusedBreakdownRequest(input);
  return parseFocusedResultFor(
    value,
    request,
    MAX_BREAKDOWN_REFRESH_BYTES,
    request.query.revision,
    focusedBreakdownFingerprint(request),
    (data, parsed) => parseFocusedReportQueryResult('breakdown', data, parsed),
  );
};

// The report-core schemas decide these inputs and return what their parsers return, through copies
// (`annotate({})`) because contractSchema writes onto its argument.
const focusedRevisionRequestSchema = contractSchema(FocusedRevisionRequestSchema.annotate({}));
const focusedOverviewRequestSchema = contractSchema(FocusedOverviewRequestSchema.annotate({}));
const focusedBreakdownRequestSchema = contractSchema(FocusedBreakdownRequestSchema.annotate({}));
/**
 * The envelope of a focused answer, as the server returns it: the data stays the record it is (the
 * browser's `parseFocused*ServerResult` checks it against the request), a failure names the revision of
 * the envelope, and the whole answer fits `maximumBytes` once serialized.
 */
const focusedOutputSchema = <Result>(label: string, maximumBytes: number) => {
  const requestFingerprint = boundedText(1, 512);
  return contractSchema(
    refusedAsOneIssue(
      jsonWire(
        Schema.Union([
          Schema.Struct({
            data: Schema.declare((value: unknown): value is Result => isRecord(value)),
            ok: Schema.Literal(true),
            requestFingerprint,
            revision: servedRevisionSchema,
          }),
          Schema.Struct({
            error: Schema.Struct({
              message: Schema.String.check(Schema.isMinLength(1)),
              revision: Schema.String,
              tag: Schema.Literals(['QueryFailed', 'RevisionExpired']),
            }),
            ok: Schema.Literal(false),
            requestFingerprint,
            revision: servedRevisionSchema,
          }).check(Schema.makeFilter((failure) => failure.error.revision === failure.revision)),
        ]),
      ).check(jsonWithinBytes(maximumBytes, `Invalid ${label}.`)),
      label,
    ),
  );
};

const focusedSupportOutputSchema = focusedOutputSchema<FocusedSupportResult>(
  'focused support result',
  MAX_SERVED_BOOTSTRAP_BYTES,
);
const focusedOverviewOutputSchema = focusedOutputSchema<FocusedOverviewResult>(
  'focused overview result',
  MAX_OVERVIEW_REFRESH_BYTES,
);
const focusedBreakdownOutputSchema = focusedOutputSchema<FocusedBreakdownResult>(
  'focused breakdown result',
  MAX_BREAKDOWN_REFRESH_BYTES,
);
export interface ProjectGroupReference {
  readonly id: string;
  readonly name: string;
  readonly sources: readonly string[];
}

export interface SaveProjectGroupsInput {
  readonly command: 'replace-project-groups-by-reference';
  readonly projectGroups: readonly ProjectGroupReference[];
  readonly revision: string;
}

const parseSaveProjectGroupsInput = (value: unknown): SaveProjectGroupsInput => {
  assertBoundedJson(value, MAX_PROJECT_GROUP_COMMAND_BYTES, 'project group command');
  if (!isRecord(value)) {
    throw new Error('Invalid project group command.');
  }
  assertExactKeys(value, ['command', 'projectGroups', 'revision'], 'project group command');
  if (
    value.command !== 'replace-project-groups-by-reference' ||
    !Array.isArray(value.projectGroups) ||
    value.projectGroups.length > MAX_PROJECT_GROUPS
  ) {
    throw new Error('Invalid project group command.');
  }
  const groupIds = new Set<string>();
  const projectGroups = value.projectGroups.map((entry): ProjectGroupReference => {
    if (!isRecord(entry)) {
      throw new Error('Invalid project group reference.');
    }
    assertExactKeys(entry, ['id', 'name', 'sources'], 'project group reference');
    const id = parseNonEmptyText(entry.id, 'project group ID');
    if (groupIds.has(id) || !Array.isArray(entry.sources) || entry.sources.length === 0) {
      throw new Error('Invalid project group reference.');
    }
    groupIds.add(id);
    const sources = entry.sources.map((source) => {
      if (typeof source !== 'string' || !PROJECT_SOURCE_REFERENCE_PATTERN.test(source)) {
        throw new Error('Invalid project source reference.');
      }
      return source;
    });
    if (new Set(sources).size !== sources.length) {
      throw new Error('Duplicate project source reference.');
    }
    return { id, name: parseNonEmptyText(entry.name, 'project group name'), sources };
  });
  return { command: value.command, projectGroups, revision: parseReportRevision(value.revision) };
};

// Copies of the report-core schemas: `contractSchema` writes its Standard Schema interface onto its argument.
const campaignMutationSchema = contractSchema(CampaignLabelOverrideMutationSchema.annotate({}));
export interface CampaignLabelOverridesResult {
  readonly campaignLabelOverrides: CoreCampaignLabelOverride[];
}

const campaignOverridesResultSchema = contractSchema(
  jsonWire(Schema.Struct({ campaignLabelOverrides: CampaignLabelOverridesSchema })).check(
    jsonWithinBytes(MAX_SERVED_BOOTSTRAP_BYTES, 'Invalid campaign label overrides result.'),
  ),
);
const saveProjectGroupsInputSchema = parsedSchema('project group command', parseSaveProjectGroupsInput);
const acceptedOutputSchema = contractSchema(Schema.Struct({ accepted: Schema.Literal(true) }));
// A copy of `Schema.Boolean`: `contractSchema` writes onto its argument, never onto the shared primitive.
const reportPerfEnabledOutputSchema = contractSchema(Schema.Boolean.annotate({}));
const providerQuotaRequestSchema = parsedSchema<CoreProviderQuotaHistoryRequest>(
  'provider quota history request',
  parseProviderQuotaHistoryRequest,
);
const providerQuotaResultSchema = parsedSchema<CoreProviderQuotaHistoryResult>(
  'provider quota history result',
  (value) => {
    assertBoundedJson(value, MAX_OVERVIEW_REFRESH_BYTES, 'provider quota history result');
    return parseProviderQuotaHistoryResult(value);
  },
);

const reportReadErrors = {
  ForbiddenDemo: publicErrorMap.ForbiddenDemo,
  IncompatibleStore: publicErrorMap.IncompatibleStore,
  Unavailable: publicErrorMap.Unavailable,
} as const;
const exactReportErrors = {
  ForbiddenDemo: publicErrorMap.ForbiddenDemo,
  IncompatibleStore: publicErrorMap.IncompatibleStore,
  InvalidInput: publicErrorMap.InvalidInput,
  RevisionExpired: publicErrorMap.RevisionExpired,
} as const;
/** The current-alias reads: the browser may cache their GET by URL. */
const currentReportRead = {
  method: 'GET',
  requestSize: 'none',
  responseSize: 'bounded-json',
  transport: 'query',
} as const;
/** Exact reads at one revision; the request names the revision in a bounded JSON body. */
const exactReportQuery = {
  method: 'POST',
  requestSize: 'bounded-rpc-json',
  responseSize: 'bounded-json',
  transport: 'query',
} as const;

export const reportContract = {
  campaign: {
    labelOverrides: rpcProcedure({
      errors: { ForbiddenDemo: publicErrorMap.ForbiddenDemo, Unavailable: publicErrorMap.Unavailable },
      method: 'GET',
      requestSize: 'none',
      responseSize: 'bounded-json',
      transport: 'query',
    })
      .input(EmptyInput)
      .output(campaignOverridesResultSchema),
    setLabelOverride: rpcProcedure({
      errors: {
        Conflict: publicErrorMap.Conflict,
        Forbidden: publicErrorMap.Forbidden,
        ForbiddenDemo: publicErrorMap.ForbiddenDemo,
        InvalidInput: publicErrorMap.InvalidInput,
      },
      method: 'POST',
      requestSize: 'bounded-rpc-json',
      responseSize: 'bounded-json',
      transport: 'mutation',
    })
      .input(campaignMutationSchema)
      .output(campaignOverridesResultSchema),
  },
  projectGroup: {
    save: rpcProcedure({
      errors: {
        Conflict: publicErrorMap.Conflict,
        EngineUnavailable: publicErrorMap.EngineUnavailable,
        Forbidden: publicErrorMap.Forbidden,
        ForbiddenDemo: publicErrorMap.ForbiddenDemo,
        InvalidInput: publicErrorMap.InvalidInput,
      },
      method: 'POST',
      requestSize: 'bounded-rpc-json',
      responseSize: 'bounded-json',
      transport: 'mutation',
    })
      .input(saveProjectGroupsInputSchema)
      .output(acceptedOutputSchema),
  },
  quota: {
    history: rpcProcedure({
      errors: {
        ForbiddenDemo: publicErrorMap.ForbiddenDemo,
        InvalidInput: publicErrorMap.InvalidInput,
        Unavailable: publicErrorMap.Unavailable,
      },
      method: 'POST',
      requestSize: 'bounded-rpc-json',
      responseSize: 'bounded-json',
      transport: 'query',
    })
      .input(providerQuotaRequestSchema)
      .output(providerQuotaResultSchema),
  },
  report: {
    activityRange: rpcProcedure({ ...currentReportRead, errors: reportReadErrors })
      .input(EmptyInput)
      .output(parsedSchema('report activity range result', parseReportActivityRangeResult)),
    focusedBreakdown: rpcProcedure({ ...exactReportQuery, errors: exactReportErrors })
      .input(focusedBreakdownRequestSchema)
      .output(focusedBreakdownOutputSchema),
    focusedOverview: rpcProcedure({ ...exactReportQuery, errors: exactReportErrors })
      .input(focusedOverviewRequestSchema)
      .output(focusedOverviewOutputSchema),
    focusedSupport: rpcProcedure({ ...exactReportQuery, errors: exactReportErrors })
      .input(focusedRevisionRequestSchema)
      .output(focusedSupportOutputSchema),
    revisionBootstrap: rpcProcedure({ ...currentReportRead, errors: reportReadErrors })
      .input(EmptyInput)
      .output(parsedSchema('report bootstrap result', parseReportRevisionBootstrapResult)),
    revisionManifest: rpcProcedure({ ...currentReportRead, errors: reportReadErrors })
      .input(EmptyInput)
      .output(parsedSchema('report manifest result', parseReportRevisionManifestResult)),
  },
  runtime: {
    reportPerfEnabled: rpcProcedure({
      errors: { ForbiddenDemo: publicErrorMap.ForbiddenDemo },
      method: 'GET',
      requestSize: 'none',
      responseSize: 'bounded-json',
      transport: 'query',
    })
      .input(EmptyInput)
      .output(reportPerfEnabledOutputSchema),
  },
} as const;

export type ReportContractClient = ContractRouterClient<typeof reportContract>;
export type { CampaignLabelOverride, CampaignLabelOverrideMutation } from '@ai-usage/report-core/campaign-label';
export type {
  FocusedBreakdownRequest,
  FocusedBreakdownResult,
  FocusedOverviewRequest,
  FocusedOverviewResult,
  FocusedRevisionRequest,
  FocusedSupportResult,
} from '@ai-usage/report-core/focused-report-query';
export type { ProviderQuotaHistoryRequest, ProviderQuotaHistoryResult } from '@ai-usage/report-core/provider-quota';
export type { ReportActivityDay, ReportActivityRange } from '@ai-usage/report-core/report-activity-range';
