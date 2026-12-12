# ADR 0101: Web responses carry a nonce CSP and baseline headers

- **Status**: Consolidated under [ADR 0102](README.md#product-and-storage) (2026-12-12)
- **Date**: 2026-12-06

## Context

The web origin renders text it ingested from local history (Session titles, pull request and Jira
text) and, on the same origin, exposes every mutation the UI performs: skill markdown writes,
delegation and review worker launches, merge uploads, source commands. Svelte escapes what it
renders, and the app uses no `{@html}`, but nothing stood behind that: no response carried a
Content-Security-Policy, and the only `x-content-type-options` header was set by one sync route.
A future script-injection bug would have had no second barrier.

Nothing the app serves loads from another origin: no external script, font or image, no frame,
no plugin. Downloads use `URL.createObjectURL` with an anchor, and external links are plain
anchors. One hand-written inline script in `apps/web/src/app.html` applies the stored theme before
first paint. Inline `style` attributes are pervasive (component code and SSR-rendered Ark UI
attributes), and a `style` attribute cannot carry a nonce.

## Decision

1. **SvelteKit emits the policy, in nonce mode.** `apps/web/vite.config.ts` configures Kit's `csp`
   option with `mode: 'nonce'` (no page is prerendered) and these directives:

   | Directive | Sources |
   |---|---|
   | `default-src` | `'self'` |
   | `script-src` | `'self'` plus the per-response nonce Kit adds |
   | `style-src` | `'self' 'unsafe-inline'` |
   | `img-src`, `font-src`, `connect-src` | `'self'` |
   | `object-src`, `base-uri`, `frame-ancestors` | `'none'` |
   | `form-action` | `'self'` |

   Scripts are the injection risk, so every inline script Kit generates carries the nonce and the
   hand-written theme script takes it through `nonce="%sveltekit.nonce%"`. `style-src` keeps
   `'unsafe-inline'` because style attributes cannot be nonced; no style nonce and no separate
   `style-src-attr`/`style-src-elem` directive is configured, since a nonce in a directive makes
   browsers ignore `'unsafe-inline'` in it. In dev Kit itself adds `'unsafe-inline'` to style
   directives; production directives are not widened for dev, and the dev HMR socket needed no
   extra `connect-src` entry (Chrome matches the same-port `ws:` socket against `'self'`).
2. **Baseline headers on every response that passes through `handle`.**
   `apps/web/src/server/response-security-headers.server.ts` sets
   `x-content-type-options: nosniff` and `referrer-policy: same-origin` on the response it
   returns. It sits just inside response compression and outside the trusted-local check in
   `apps/web/src/hooks.server.ts`, so trust rejections, the demo 404 answers, the demo 307 answers
   to document requests and the perf route carry the headers too. `same-origin`, not `no-referrer`, keeps the same-origin `Referer`
   the CSRF fallback reads and strips the local URL from requests that follow external links.
3. **What the headers do not reach.** Three kinds of response are not the one `handle` returned,
   and this decision does not promise headers on them:
   - static client assets (`/_app/immutable/...`, `favicon.svg`), which the Bun adapter serves
     from its static routes table before SvelteKit's `respond`. They are JavaScript, CSS and SVG
     with correct content types;
   - SvelteKit's own form-CSRF refusal: in a production build Kit answers a form-encoded,
     `text/plain` or content-type-less cross-origin `POST`/`PUT`/`PATCH`/`DELETE` with a 403
     before the handle chain runs. It is a short plain-text or JSON refusal;
   - a 30x that `handle` returns for a client-navigation data request (`.../__data.json`), such as
     the demo redirect to `/`: after the handle chain returns, Kit's `respond` replaces it with a
     new 200 JSON redirect response that carries none of the headers set in `handle`. Its body is
     only Kit's redirect record (the target location), and the browser reads it through `fetch`,
     never as a document.

## Rejected alternatives

- **`'strict-dynamic'`.** It would stop `script-src 'self'` from admitting same-origin script URLs,
  which the browser suites inject with `page.addScriptTag({ type: 'module', url })`, and it buys
  nothing here: the app loads no script from another origin.
- **`hash` mode.** Kit hashes only the inline scripts it generates; it cannot hash the
  hand-written theme script in `app.html`.
- **`reportOnly`.** It needs a report endpoint the app does not have, and a policy that reports
  without enforcing is not a barrier.
- **`x-frame-options`, COOP, CORP, HSTS.** `frame-ancestors 'none'` covers framing of the only
  frameable responses; the listener is plain HTTP on loopback, so HSTS does not apply; cross-site
  subresource reads are already refused by the trusted-local check's Fetch Metadata rule.

## Consequences

- A page that loads anything from another origin (a font, an image, an embedded viewer) needs an
  amendment of this ADR and of the directive list; the browser suites fail on the violation first,
  because the shared Playwright fixture fails a test on any console error.
- A new hand-written inline `<script>` needs `nonce="%sveltekit.nonce%"`. A new inline `style`
  attribute needs nothing.
- If Kit changes how it nonces streamed SSR chunks, the production browser suite shows it. The
  answer is never `'unsafe-inline'` or `'unsafe-eval'` in `script-src`.

## Evidence

- `apps/web/src/server/response-security-headers.server.test.ts`: the hook adds both headers to a
  resolved page, to an inner refusal, overwrites a weaker value and passes a streamed body through.
- `tools/check-web-production-start.ts` (`bun run test:web-production`, CI `lifecycle` job): on the
  built server, the `/` document carries a CSP whose `script-src` holds `'self'` and a nonce,
  whose `frame-ancestors` and `object-src` hold `'none'`, and in which no directive holds
  `'unsafe-eval'` or `'strict-dynamic'`, parsed order-independently; the document and one JSON
  command response carry `nosniff`; the document carries `referrer-policy: same-origin`.
- `bun run test:e2e-production` runs the real nonce policy on the built server; `bun run test:e2e`
  and `bun run test:e2e-demo` cover the Vite-served pages. Any CSP violation fails them through the
  console-error guard in `apps/web/e2e/browser-test.ts`.
