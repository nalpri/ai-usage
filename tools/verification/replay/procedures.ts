import type { JsonValue } from '../digest';
import { type HttpRequest, type ProcedureCall, valueAt } from './action';

/** The path below which the reference serves its procedures. */
const PREFIX = '/rpc/';

/** One procedure call as the browser client of the reference sends it, by the method given. */
export const procedureRequest = (method: 'GET' | 'POST', { input, procedure }: ProcedureCall): HttpRequest => {
  const location = `${PREFIX}${procedure.replaceAll('.', '/')}`;
  const headers = { 'sec-fetch-site': 'same-origin' };
  return method === 'GET'
    ? { headers, method, path: `${location}?data=${encodeURIComponent(JSON.stringify({ json: input }))}` }
    : {
        body: JSON.stringify({ json: input }),
        headers: { ...headers, 'content-type': 'application/json' },
        method,
        path: location,
      };
};

/** The procedures the browser client of the reference reads with GET. It sends every other one with POST. */
export const READ_WITH_GET: ReadonlySet<string> = new Set([
  'campaign.labelOverrides',
  'delegation.jobs',
  'delegation.settings',
  'quota.announcements',
  'report.activityRange',
  'report.revisionBootstrap',
  'report.revisionManifest',
  'runtime.reportPerfEnabled',
  'skills.knownProjectPaths',
  'skills.observations',
  'skills.previewReconcileAll',
  'skills.projectInventories',
  'skills.projectMarkdown',
  'skills.snapshot',
  'sync.fleet',
  'workRouting.context',
]);

export const framed = (call: ProcedureCall): HttpRequest =>
  procedureRequest(READ_WITH_GET.has(call.procedure) ? 'GET' : 'POST', call);

/**
 * The answer without its envelope: `types` names the values JSON cannot spell, such as dates, where there are any.
 * Whatever else the envelope holds stays, and so do the headers: a page reads nothing without its content type.
 */
export const unframed = (response: JsonValue): JsonValue => {
  const { body = null, ...rest } = response as Record<string, JsonValue>;
  const value = valueAt(body, ['json']);
  if (value === undefined) {
    return { ...rest, body };
  }
  const { json: _, meta: types, ...envelope } = body as Record<string, JsonValue>;
  return {
    ...rest,
    ...(Object.keys(envelope).length === 0 ? {} : { envelope }),
    ...(types === undefined ? {} : { types }),
    value,
  };
};
