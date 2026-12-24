import { describe, expect, test } from 'bun:test';
import { loadRegisteredInventory } from '../reference/inventory-check';
import { envelopeOf } from '../stand-in/question';
import { procedureRequest, READ_WITH_GET } from './procedures';
import { restRequest, rpcResponse, withoutDeclaration } from './rest';
import { wireFaultsOf } from './wire';

const JSON_TYPE = { 'content-type': 'application/json' };

describe('a question for a candidate', () => {
  test('asks the same operation with the input alone, as long as the reference is sent', () => {
    const asked = procedureRequest('POST', { input: { label: 'one' }, procedure: 'sync.setMachineLabel' });
    const request = restRequest(asked);
    expect(request).toMatchObject({ method: 'POST', path: '/api/v1/sync/setMachineLabel' });
    expect(JSON.parse(request.body ?? '')).toEqual({ label: 'one' });
    expect(request.body).toHaveLength(asked.body?.length ?? 0);
  });

  test('reads with POST what the reference reads with GET, and the other way round', () => {
    const read = { input: { limit: 1 }, procedure: 'report.revisionManifest' };
    expect(restRequest(procedureRequest('GET', read))).toMatchObject({
      headers: JSON_TYPE,
      method: 'POST',
      path: '/api/v1/report/revisionManifest',
    });
    expect(JSON.parse(restRequest(procedureRequest('GET', read)).body ?? '')).toEqual({ limit: 1 });
    expect(restRequest(procedureRequest('POST', read)).method).toBe('GET');
  });

  test('is refused when the reference is asked a read without an input, which is no empty input', () => {
    for (const path of ['/rpc/sync/fleet', '/rpc/sync/fleet?data=', '/rpc/sync/fleet?data={"json":1}&data=']) {
      expect(() => restRequest({ method: 'GET', path })).toThrow('without an input');
    }
  });

  test('is on the same side of the limit of an address, in the bytes that are sent, or is refused', () => {
    const LIMIT = 16 * 1024 - 'http://127.0.0.1:4181'.length;
    const written = (start: string, bytes: number, letter = 'x') =>
      start + letter.repeat((bytes - start.length) / encodeURI(letter).length);
    const posted = (bytes: number) =>
      restRequest({ body: '{"json":1}', method: 'POST', path: written('/rpc/sync/setMachineLabel?', bytes) }).path;
    expect(posted(LIMIT - 3)).toHaveLength(LIMIT);
    expect(posted(LIMIT + 1)).toHaveLength(LIMIT + 4);
    for (const bytes of [LIMIT - 2, LIMIT]) {
      expect(() => posted(bytes)).toThrow('within the limit');
    }
    // An address that is read to its end becomes the short one of a candidate. Any other one stays too long.
    const START = '/rpc/sync/fleet?data=%7B%22json%22:1%7D&more=';
    const read = (bytes: number, letter?: string) =>
      restRequest({
        method: 'GET',
        path: `${written(START.slice(0, 16), bytes - START.length + 16, letter)}&${START.slice(16)}`,
      });
    expect(read(LIMIT).body?.trimEnd()).toBe('1');
    expect(read(LIMIT + 1).path.length).toBeGreaterThan(LIMIT);
    expect(read(LIMIT + 7, '\u{1f600}').path).not.toContain('%F0');
  });

  test('may hold a text as long as the reference takes', () => {
    const path = '/rpc/sync/setMachineLabel';
    const body = `{"json":{"a":1,"label":"${'\\"x'.repeat(4 * 1024 * 1024)}","a":2}}`;
    const sent = restRequest({ body, method: 'POST', path }).body ?? '';
    expect(Buffer.byteLength(sent)).toBe(Buffer.byteLength(body));
    expect(sent.trimEnd() === body.slice('{"json":'.length, -1)).toBeTrue();
    expect(wireFaultsOf(body)).toEqual([{ fault: 'duplicate-key', path: '/json/a' }]);
  });

  test('keeps headers, a key sent twice, a body that is no JSON and an address nobody reads to its end', () => {
    const path = '/rpc/sync/setMachineLabel';
    const headers = { origin: 'http://elsewhere.test' };
    expect(restRequest({ body: '{"json":{"a":1,"a":2}}', headers, method: 'POST', path })).toEqual({
      body: '{"a":1,"a":2}'.padEnd(22),
      headers,
      method: 'POST',
      path: '/api/v1/sync/setMachineLabel',
    });
    expect(restRequest({ body: '{"json":', method: 'POST', path }).body).toBe('{"json":');
    const long = `/rpc/report/revisionManifest?data=${'x'.repeat(17_000)}`;
    expect(restRequest({ method: 'GET', path: long }).path.length).toBeGreaterThan(17_000);
  });

  test('carries the very text of the input, in as many bytes, however the envelope is spelled', () => {
    const path = '/rpc/sync/setMachineLabel';
    const inputs = [
      '{"a":1,"a":2}',
      '9007199254740993',
      '{"id":9007199254740993,"label":"\u00e9\u{1f600}"}',
      '"a } , \\" { b"',
      '[1.0,1e2,{"json":{"json":null}}]',
      'null',
      '{ "a" : [ ] }',
    ];
    for (const input of inputs) {
      for (const [before, after] of [
        ['{"json":', '}'],
        ['{ "json" : ', ' }'],
        ['\n{"\\u006ason":', '}\r\n'],
      ]) {
        const body = `${before}${input}${after}`;
        const sent = restRequest({ body, method: 'POST', path }).body ?? '';
        expect(sent.trimEnd()).toBe(input);
        expect(Buffer.byteLength(sent)).toBe(Buffer.byteLength(body));
        const read = `/rpc/report/revisionManifest?data=${encodeURIComponent(body)}`;
        expect(restRequest({ method: 'GET', path: read }).body).toBe(sent);
        // The stand-in puts it back, so that its reference meets a limit at the same byte.
        expect(Buffer.byteLength(envelopeOf(sent))).toBe(Buffer.byteLength(body));
        expect(envelopeOf(sent).trimEnd()).toBe(`{"json":${input}}`);
      }
    }
    for (const malformed of ['{"json":', 'abc', '']) {
      expect(envelopeOf(restRequest({ body: malformed, method: 'POST', path }).body ?? '')).toBe(malformed);
    }
  });

  test('reads the last of several inputs, as the reference does, and keeps what else is asked', () => {
    const asked = (query: string) => {
      const { body, path } = restRequest({ method: 'GET', path: `/rpc/sync/fleet?${query}` });
      return { body: body?.trimEnd(), path };
    };
    expect(asked('data={"json":1}&data={"json":2}')).toEqual({ body: '2', path: '/api/v1/sync/fleet' });
    expect(asked('a=1&data={"json":2}&b=%20')).toEqual({ body: '2', path: '/api/v1/sync/fleet?a=1&b=%20' });
  });

  test('is not translated outside the procedures', () => {
    for (const path of ['/quotas', '/api/source-control', '/rpcs/report']) {
      expect(restRequest({ method: 'GET', path })).toEqual({ method: 'GET', path });
    }
  });

  test('is refused when the reference is asked something that a candidate cannot be', () => {
    for (const body of [
      '{"label":"one"}',
      '{"json":{"label":"one"},"meta":[]}',
      '{"json":1,"json":2}',
      '[{"json":1}]',
      '{}',
      '7',
    ]) {
      const request = { body, method: 'POST', path: '/rpc/sync/setMachineLabel' } as const;
      expect(() => restRequest(request)).toThrow('another envelope');
    }
  });

  test('knows every procedure that the reference reads with GET', async () => {
    const { surfaces } = await loadRegisteredInventory();
    const read = surfaces['web.rpc']?.items.filter(({ attributes }) => attributes?.method === 'GET') ?? [];
    expect([...READ_WITH_GET].sort()).toEqual(read.map(({ id }) => id).sort());
  });
});

describe('an answer of a candidate', () => {
  const asked = { method: 'POST', path: '/rpc/sync/setMachineLabel' } as const;
  const answer = (status: number, body: string, headers = {}) => ({ body, headers, status });

  test('keeps the text of the result, so that its faults are seen', () => {
    expect(rpcResponse(asked, answer(200, '{"a":1,"a":2}'))).toEqual(answer(200, '{"json":{"a":1,"a":2}}'));
  });

  test('that is no answer at all stays as it is', () => {
    expect(rpcResponse(asked, { failure: 'ECONNRESET' })).toEqual({ failure: 'ECONNRESET' });
    expect(rpcResponse(asked, answer(502, 'Bad gateway'))).toEqual(answer(502, 'Bad gateway'));
    expect(rpcResponse({ method: 'GET', path: '/quotas' }, answer(200, '{}'))).toEqual(answer(200, '{}'));
  });

  test('tells the refusal of a request from that of a procedure that is unavailable', () => {
    const refused = (status: number, data: unknown) =>
      rpcResponse(asked, answer(status, JSON.stringify({ error: { code: 'Unavailable', data, message: 'Later.' } })));
    expect(refused(500, null)).toMatchObject({
      body: '{"error":{"message":"Later.","tag":"Unavailable"},"ok":false}',
    });
    expect(refused(500, { reason: 'busy' })).toMatchObject({
      body: '{"json":{"code":"Unavailable","data":{"reason":"busy"},"message":"Later.","status":500}}',
    });
    // A task command that could not be recorded: the procedure ran, and gives no data.
    expect(refused(503, null)).toMatchObject({
      body: '{"json":{"code":"Unavailable","message":"Later.","status":503}}',
    });
  });

  test('in the shape of the reference is seen as another one', () => {
    const own = '{"error":{"message":"No.","tag":"CsrfRejected"},"ok":false}';
    expect(rpcResponse(asked, answer(403, own))).toEqual(answer(403, JSON.stringify({ untranslated: own })));
  });

  test('loses only what the contract library of the reference says of its own contract', () => {
    const refused = { json: { code: 'Conflict', defined: true, message: 'No.', status: 409 }, more: 1 };
    expect(withoutDeclaration(asked, answer(409, JSON.stringify(refused)))).toEqual(
      answer(409, '{"json":{"code":"Conflict","message":"No.","status":409},"more":1}'),
    );
    const kept = answer(200, '{"json":{"defined":true}}');
    expect(withoutDeclaration(asked, kept)).toEqual(kept);
    // Without a counterpart there is nothing to hold a candidate to.
    for (const [status, body] of [
      [200, '{"json":{"at":"2026-07-15"},"meta":[[1,"at"]]}'],
      [409, '{"json":{"code":"Conflict","defined":true},"meta":[]}'],
    ] as const) {
      expect(() => withoutDeclaration(asked, answer(status, body))).toThrow('no counterpart');
    }
    const elsewhere = { method: 'GET', path: '/api/source-control' } as const;
    expect(withoutDeclaration(elsewhere, answer(409, JSON.stringify(refused)))).toEqual(
      answer(409, JSON.stringify(refused)),
    );
  });
});
