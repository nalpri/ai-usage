import type { Handle } from '@sveltejs/kit/hooks';

/**
 * Baseline headers for every response that passes through `handle`, resolved or short-circuited by
 * an inner handle (trust rejection, demo policy, perf route). Static assets served by the adapter
 * and SvelteKit's form-CSRF refusal never reach `handle` (ADR 0101).
 *
 * `same-origin` keeps the same-origin `Referer` the CSRF fallback reads and strips the local URL
 * from requests that follow external links.
 */
const BASELINE_SECURITY_HEADERS = {
  'referrer-policy': 'same-origin',
  'x-content-type-options': 'nosniff',
} as const;

export const handleResponseSecurityHeaders: Handle = async ({ event, resolve }) => {
  const response = await resolve(event);
  for (const [name, value] of Object.entries(BASELINE_SECURITY_HEADERS)) {
    response.headers.set(name, value);
  }
  return response;
};
