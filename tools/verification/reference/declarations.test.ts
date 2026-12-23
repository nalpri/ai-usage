import { describe, expect, test } from 'bun:test';
import ts from 'typescript';
import { interceptedPaths, listenerEndpoints, pathReadings, requestHandlers } from './declarations';

const parse = (text: string): ts.SourceFile => ts.createSourceFile('fixture.ts', text, ts.ScriptTarget.Latest, true);

const listener = (body: string): ts.SourceFile =>
  parse(`const ITEM = /^\\/v1\\/items\\/([^/]+)$/;
const LOOSE = /^\\/v1\\/(a|b)$/;
const serve = (request: Request) => {
  const { pathname } = new URL(request.url);
  ${body}
};`);

describe('the control listener', () => {
  test('exposes each compared path and each pattern under its method', () => {
    const source = listener(`if (pathname === '/v1/status') { if (request.method !== 'GET') { return; } }
  const match = ITEM.exec(pathname);
  if (match) { if (request.method !== 'DELETE') { return; } }`);
    expect(listenerEndpoints(source)).toEqual(['GET /v1/status', 'DELETE /v1/items/{}']);
  });

  test.each([
    ['a prefix', `if (pathname.startsWith('/v1/')) { if (request.method !== 'GET') { return; } }`],
    ['a pattern with alternatives', 'const match = LOOSE.exec(pathname); if (match) { request.method !== "GET"; }'],
    ['a table', 'const route = ROUTES[pathname];'],
    ['a refused method', `if (pathname === '/v1/status') { if (request.method === 'HEAD') { return; } }`],
    ['a branch without a method', `if (pathname === '/v1/status') { return 1; }`],
  ])('is refused when it dispatches on %s', (_name, body) => {
    expect(() => listenerEndpoints(listener(body))).toThrow('fixture.ts');
  });
});

describe('the web hook', () => {
  test('lists its handlers in order and refuses one without a name', () => {
    expect(requestHandlers(parse('export const handle = sequence(first, second);'))).toEqual(['first', 'second']);
    expect(() => requestHandlers(parse('export const handle = sequence(first, async () => 1);'))).toThrow('anonymous');
    expect(() => requestHandlers(parse('export const handle = async () => 1;'))).toThrow('sequence');
  });

  test('exposes a path answered outside the route tree, and ignores a parsed host', () => {
    const source = parse(`const PATH = '/internal';
const answer = (request: Request) => {
  const { pathname } = new URL(request.url);
  if (pathname !== PATH) { return; }
  if (request.method === 'DELETE') { return 1; }
  if (request.method !== 'GET') { return 2; }
};
const host = (value: string) => { const { pathname } = new URL(value); return pathname === '/'; };`);
    expect(interceptedPaths(source)).toEqual([{ methods: ['DELETE', 'GET'], path: '/internal' }]);
  });
});

describe('a server module', () => {
  test('lists each place that takes the path out of a URL, by declaration', () => {
    const source = parse(`export const handler = ({ event }) => {
  if (event.url.pathname === '/diagnostics') { return 1; }
  if (event.url.pathname === '/other') { return 2; }
  const { pathname } = new URL(event.request.url);
};
function trusted(host: URL) { return host.pathname !== '/'; }`);
    expect([...pathReadings(source)]).toEqual([
      ['handler: event.url.pathname', 2],
      ['handler: { pathname } = new URL(event.request.url)', 1],
      ['trusted: host.pathname', 1],
    ]);
  });
});
