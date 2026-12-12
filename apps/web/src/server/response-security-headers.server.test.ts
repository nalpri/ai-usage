import { expect, test } from 'bun:test';
import type { Handle } from '@sveltejs/kit/hooks';
import { handleResponseSecurityHeaders } from './response-security-headers.server';

const invokeSecurityHeadersHook = (response: Response): Promise<Response> => {
  const request = new Request('http://127.0.0.1:43123/', { headers: { host: '127.0.0.1:43123' } });
  return Promise.resolve(
    handleResponseSecurityHeaders({
      event: { isSubRequest: false, request, url: new URL(request.url) } as Parameters<Handle>[0]['event'],
      resolve: () => Promise.resolve(response),
    }),
  );
};

test('adds the baseline headers to a resolved page and keeps its own headers and status', async () => {
  const response = await invokeSecurityHeadersHook(
    new Response('<!doctype html><title>report</title>', {
      headers: { 'content-type': 'text/html; charset=utf-8', 'x-ai-usage-sveltekit': 'active' },
      status: 200,
    }),
  );

  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
  expect(response.headers.get('x-ai-usage-sveltekit')).toBe('active');
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  expect(response.headers.get('referrer-policy')).toBe('same-origin');
  expect(await response.text()).toBe('<!doctype html><title>report</title>');
});

test('adds the baseline headers to a refusal returned by an inner handle', async () => {
  const response = await invokeSecurityHeadersHook(
    Response.json({ error: { tag: 'CrossOriginRequest' }, ok: false }, { status: 403 }),
  );

  expect(response.status).toBe(403);
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  expect(response.headers.get('referrer-policy')).toBe('same-origin');
  expect(await response.json()).toEqual({ error: { tag: 'CrossOriginRequest' }, ok: false });
});

test('overwrites a weaker content type option set by the route', async () => {
  const response = await invokeSecurityHeadersHook(
    new Response('{}', {
      headers: { 'content-type': 'application/json', 'referrer-policy': 'unsafe-url', 'x-content-type-options': 'off' },
    }),
  );

  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  expect(response.headers.get('referrer-policy')).toBe('same-origin');
});

test('passes a streamed body through unchanged', async () => {
  const encoder = new TextEncoder();
  const chunks = ['<!doctype html>', '<main>first</main>', '<main>second</main>'];
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });

  const response = await invokeSecurityHeadersHook(
    new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } }),
  );

  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  expect(await response.text()).toBe(chunks.join(''));
});
