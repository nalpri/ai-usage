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
const READ_WITH_GET: ReadonlySet<string> = new Set(['report.revisionManifest']);

export const framed = (call: ProcedureCall): HttpRequest =>
  procedureRequest(READ_WITH_GET.has(call.procedure) ? 'GET' : 'POST', call);

/** The answer without its envelope: `types` names the values JSON cannot spell, such as dates, where there are any. */
export const unframed = (response: JsonValue): JsonValue => {
  const { body, headers, status } = response as Record<string, JsonValue>;
  const cacheControl = valueAt(headers ?? null, ['cache-control']) ?? null;
  const value = valueAt(body ?? null, ['json']);
  if (value === undefined) {
    return { body: body ?? null, cacheControl, status: status ?? null };
  }
  const types = valueAt(body ?? null, ['meta']);
  return { cacheControl, status: status ?? null, ...(types === undefined ? {} : { types }), value };
};
