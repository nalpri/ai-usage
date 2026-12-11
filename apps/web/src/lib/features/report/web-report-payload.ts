import { parseReportDatasets, withoutRetiredCursorFacet } from '@ai-usage/report-core/datasets';
import type { FocusedMachineFreshness, FocusedSupportResult } from '@ai-usage/report-core/focused-report-query';
import type { UsageReportPayload } from '@ai-usage/report-core/report-data';
import { parseServedRevision, type ServedRevision } from '@ai-usage/report-core/served-revision';
import type { ReportUnavailableReason } from '@ai-usage/web-contract/report';

export type JsonValue = boolean | number | string | null | JsonValue[] | { [key: string]: JsonValue };

export type WebReportPayload = Omit<UsageReportPayload, 'datasets' | 'facets' | 'tableRows'> & {
  datasets?: Record<string, JsonValue>;
  facets?: Record<string, JsonValue>;
  machineFreshness?: FocusedMachineFreshness;
};

export type ReportRevision = ServedRevision;

export type WebReportPayloadWithoutRows = Omit<WebReportPayload, 'rows'>;

declare const reportRequestFingerprintBrand: unique symbol;

export type ReportRequestFingerprint = string & { readonly [reportRequestFingerprintBrand]: true };

export interface WebReportRevisionManifest {
  captureFingerprint: string;
  expiresAt: number;
  generatedAt: string;
  publishedAt: number;
  revision: ReportRevision;
  rowsBytes: number;
  sessionQueryBytes?: number;
  supportBytes: number;
}

export interface RevisionUnavailableError {
  message: string;
  reason: ReportUnavailableReason;
  tag: 'RevisionUnavailable';
}

export type WebReportRevisionManifestResult =
  | {
      manifest: WebReportRevisionManifest;
      ok: true;
      requestFingerprint: ReportRequestFingerprint;
    }
  | {
      error: RevisionUnavailableError;
      ok: false;
      requestFingerprint: ReportRequestFingerprint;
    };

export type WebReportRevisionBootstrapResult =
  | {
      bootstrap: FocusedSupportResult;
      manifest: WebReportRevisionManifest;
      ok: true;
      requestFingerprint: ReportRequestFingerprint;
    }
  | {
      error: RevisionUnavailableError;
      ok: false;
      requestFingerprint: ReportRequestFingerprint;
    };

export const reportManifestRequestFingerprint = 'report-manifest:v1:{}' as ReportRequestFingerprint;

export const parseReportRevision = (value: unknown): ReportRevision => {
  try {
    return parseServedRevision(value, 'Report revision');
  } catch (error) {
    throw new Error('Report revision must be a non-empty opaque identifier', { cause: error });
  }
};

const isJsonValue = (value: unknown): value is JsonValue => {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return true;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value);
  }
  if (Array.isArray(value)) {
    return value.every(isJsonValue);
  }
  if (typeof value !== 'object') {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return false;
  }
  return Object.values(value).every(isJsonValue);
};

const isJsonRecord = (value: unknown): value is Record<string, JsonValue> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && Object.values(value).every(isJsonValue);

export const toWebReportPayload = (payload: UsageReportPayload): WebReportPayload => {
  const { datasets, facets, tableRows: _tableRows, ...webPayload } = payload;
  if (datasets !== undefined && !isJsonRecord(datasets)) {
    throw new Error('Report datasets must contain only JSON-serializable values');
  }
  if (facets !== undefined && !isJsonRecord(facets)) {
    throw new Error('Report facets must contain only JSON-serializable values');
  }
  const webFacets = withoutRetiredCursorFacet(facets);
  const webDatasets = parseReportDatasets(datasets);
  if (webFacets !== undefined && !isJsonRecord(webFacets)) {
    throw new Error('Report facets must contain only JSON-serializable values');
  }
  if (webDatasets !== undefined && !isJsonRecord(webDatasets)) {
    throw new Error('Report datasets must contain only JSON-serializable values');
  }
  return {
    ...webPayload,
    ...(webDatasets === undefined ? {} : { datasets: webDatasets }),
    ...(webFacets === undefined ? {} : { facets: webFacets }),
  };
};
