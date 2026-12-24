/**
 * The requests of the reference in the words of a candidate, and its answers in the words of the reference. A candidate
 * has one operation per procedure, `POST /api/v1/<namespace>/<procedure>`, with plain JSON and one shape of refusal.
 * Each rule is in docs/verification-harness.md. Whatever no rule names is compared as it is.
 */
import type { JsonValue } from '../digest';
import { VerificationRefusal } from '../refusal';
import { type HttpRequest, valueAt } from './action';
import { READ_WITH_GET } from './procedures';
import { membersOf, wireFaultsOf } from './wire';

/** One response as `sandbox/http-client.ts` prints it, or why there is none. */
export type Response =
  | { readonly failure: string }
  | { readonly body: string; readonly headers: Readonly<Record<string, JsonValue>>; readonly status: number };

const BELOW_RPC = /^\/rpc(?=[/?]|$)/;
const REST = '/api/v1';
const ENVELOPE_START = '{"json":';
const ENVELOPE_END = '}';
const JSON_TYPE = 'application/json';
/** The reference reads a URL up to this size, with the address of the server in it and as it is sent. */
const MOST_URL_BYTES = 16 * 1024;
/** Every implementation answers at an address as long as this one. */
const ORIGIN = 'http://127.0.0.1:4181';

const isTooLong = (path: string): boolean => Buffer.byteLength(new URL(path, ORIGIN).href) > MOST_URL_BYTES;

const untranslatable = (message: string): VerificationRefusal =>
  new VerificationRefusal('replay.untranslatable-request', message);

const parsed = (text: string): JsonValue | undefined => {
  try {
    return JSON.parse(text) as JsonValue;
  } catch {
    // No JSON on one side is none on the other.
  }
};

/** The path without its query, and the query. */
const splitPath = (path: string): readonly [string, string | null] => {
  const mark = path.indexOf('?');
  return mark < 0 ? [path, null] : [path.slice(0, mark), path.slice(mark + 1)];
};

/** The reference reads these with GET and a candidate with POST. The two methods then trade places. */
const isReadWithGet = (path: string): boolean => {
  const [location] = splitPath(path);
  return READ_WITH_GET.has(location.replace(BELOW_RPC, '').slice(1).replaceAll('/', '.'));
};

/**
 * The input as plain JSON: the very text it was sent as, so that a key sent twice stays twice and no number is rounded,
 * in as many bytes as the whole envelope, so that a limit is met by the same one.
 */
const plainInput = (body: string): string => {
  if (parsed(body) === undefined) {
    return body;
  }
  const [input, ...more] = membersOf(body);
  if (input?.key !== 'json' || more.length > 0) {
    throw untranslatable(
      'A candidate takes the input itself, so nothing can stand for another envelope than {"json": <input>}.',
    );
  }
  return input.text + ' '.repeat(Buffer.byteLength(body) - Buffer.byteLength(input.text));
};

const readByPost = (request: HttpRequest, location: string, query: string | null): HttpRequest => {
  const isRefusedUnread = isTooLong(request.path);
  // Of several inputs the reference reads the last one, and an empty one is none.
  const input = new URLSearchParams(query ?? '').getAll('data').at(-1) ?? '';
  if (input === '' && !isRefusedUnread) {
    // No input is another question than an empty one, and the reference answers it otherwise.
    throw untranslatable('A candidate has no way to be asked a read without an input.');
  }
  const others = (query ?? '').split('&').filter((part) => part !== '' && !new URLSearchParams(part).has('data'));
  // An address nobody reads to its end stays that long.
  const kept = isRefusedUnread ? (query ?? '') : others.join('&');
  return {
    body: input === '' ? '{}' : plainInput(input),
    headers: { 'content-type': JSON_TYPE, ...request.headers },
    method: 'POST',
    path: kept === '' ? location : `${location}?${kept}`,
  };
};

const translated = (request: HttpRequest): HttpRequest => {
  const { body, headers, method, path } = request;
  const [location, query] = splitPath(path.replace(BELOW_RPC, REST));
  if (isReadWithGet(path) && method === 'GET') {
    return readByPost(request, location, query);
  }
  if (isReadWithGet(path) && method === 'POST') {
    return { ...(headers === undefined ? {} : { headers }), method: 'GET', path: location };
  }
  return {
    ...request,
    ...(body === undefined ? {} : { body: plainInput(body) }),
    path: query === null ? location : `${location}?${query}`,
  };
};

export const restRequest = (request: HttpRequest): HttpRequest => {
  if (!BELOW_RPC.test(request.path)) {
    return request;
  }
  const asked = translated(request);
  if (isTooLong(asked.path) !== isTooLong(request.path)) {
    // The address of a candidate is a little longer. Just below the limit there is no question that is the same.
    throw untranslatable('One of the two addresses is within the limit of the reference and the other one is not.');
  }
  return asked;
};

/** What the reference refuses before a request reaches its procedure. It says so in another shape than a procedure. */
const REFUSED_BEFORE: ReadonlySet<string> = new Set([
  'CrossOriginRequest',
  'CsrfRejected',
  'InvalidOrigin',
  'MethodNotAllowed',
  'MissingHost',
  'NotFound',
  'RequestTooLarge',
  'ResponseTooLarge',
  'UntrustedForwardedProtocol',
  'UntrustedHost',
]);
/**
 * The one name that both shapes use. Before a procedure it comes with this status and without data. A procedure gives
 * its data along with it, or another status.
 */
const UNAVAILABLE = 'Unavailable';
const UNAVAILABLE_BEFORE = 500;

interface Refusal {
  readonly code: string;
  readonly data: JsonValue;
  readonly message: string;
}

/** A refusal with exactly the three fields a candidate gives it. One with more or less is no such thing. */
const refusalIn = (body: string): Refusal | undefined => {
  const sent = parsed(body);
  const error = sent === undefined ? undefined : valueAt(sent, ['error']);
  const { code, data, message, ...more } = (error ?? {}) as Record<string, JsonValue | undefined>;
  const isWhole =
    typeof code === 'string' &&
    typeof message === 'string' &&
    data !== undefined &&
    Object.keys(more).length === 0 &&
    Object.keys(sent as Record<string, JsonValue>).length === 1 &&
    wireFaultsOf(body).length === 0;
  return isWhole ? { code, data, message } : undefined;
};

const envelopeOf = (status: number, { code, data, message }: Refusal): JsonValue => {
  const isBefore = REFUSED_BEFORE.has(code) || (code === UNAVAILABLE && data === null && status === UNAVAILABLE_BEFORE);
  const said = data === null ? {} : { data };
  return isBefore
    ? { error: { ...said, message, tag: code }, ok: false }
    : { json: { code, ...said, message, status } };
};

const restoredBody = (status: number, body: string): string => {
  if (status === 200) {
    return parsed(body) === undefined ? body : `${ENVELOPE_START}${body}${ENVELOPE_END}`;
  }
  const refusal = refusalIn(body);
  if (refusal !== undefined) {
    return JSON.stringify(envelopeOf(status, refusal));
  }
  // Said in any other shape, that of the reference included, it is no refusal of a candidate, and must be seen.
  return parsed(body) === undefined ? body : JSON.stringify({ untranslated: body });
};

/** An answer of the reference with a value that JSON cannot spell, and that a candidate has no way to give. */
const assertPlain = (sent: JsonValue): void => {
  if (valueAt(sent, ['meta']) !== undefined) {
    throw new VerificationRefusal(
      'replay.untranslatable-answer',
      'The reference answers with a value that has no counterpart in plain JSON.',
    );
  }
};

/**
 * The refusal of a procedure without the word of the contract library on whether the contract declares it. A client of
 * the reference is told that, and the contract itself is no part of an answer: a candidate has no such library.
 */
export const withoutDeclaration = (asked: HttpRequest, response: Response): Response => {
  if ('failure' in response || !BELOW_RPC.test(asked.path)) {
    return response;
  }
  const sent = parsed(response.body) ?? null;
  assertPlain(sent);
  const { defined, ...said } = (valueAt(sent, ['json']) ?? {}) as Record<string, JsonValue>;
  return response.status !== 200 &&
    typeof defined === 'boolean' &&
    typeof said.code === 'string' &&
    wireFaultsOf(response.body).length === 0
    ? { ...response, body: JSON.stringify({ ...(sent as Record<string, JsonValue>), json: said }) }
    : response;
};

const WRONG_METHOD = 405;
const REQUIRED_METHOD = /(?<=This operation requires )(?:GET|POST)(?=\.)/;

const otherMethod = (method: string): string => {
  if (method === 'GET') {
    return 'POST';
  }
  return method === 'POST' ? 'GET' : method;
};

export const rpcResponse = (asked: HttpRequest, response: Response): Response => {
  if ('failure' in response || !BELOW_RPC.test(asked.path)) {
    return response;
  }
  const { headers, status } = response;
  const body = restoredBody(status, response.body);
  if (!(status === WRONG_METHOD && isReadWithGet(asked.path) && typeof headers.allow === 'string')) {
    return { body, headers, status };
  }
  const allow = otherMethod(headers.allow);
  return { body: body.replace(REQUIRED_METHOD, otherMethod), headers: { ...headers, allow }, status };
};
