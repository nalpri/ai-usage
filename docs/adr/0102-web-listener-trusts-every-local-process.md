# ADR 0102: The web listener trusts every local process

- **Status**: Accepted
- **Date**: 2026-12-06

## Context

The web server holds the engine's bearer token: it loads the owner-only rendezvous file. Through
it, the web listener exposes every report read and every mutation the UI performs: skill markdown
writes, delegation and review worker launches, merge uploads, source commands.

What the listener checks on every request that is not a SvelteKit sub-request (the trusted-local
hook in `apps/web/src/hooks.server.ts`, repeated by `enforceRequestPolicy` for `/rpc` and `/api/*`):

- `Host` is a loopback name (`127.0.0.1`, `[::1]`, `localhost`, any port);
- `Sec-Fetch-Site`, when present, is `same-origin` or `none`;
- `X-Forwarded-Proto`, when present, matches the request;
- `Origin`, when present, matches `Host`.

A request that carries none of these optional headers passes. A mutation also needs
`csrfRequestIsAllowed`: same-origin Fetch Metadata, else an `Origin` equal to the listener origin,
else a same-origin `Referer`. Static client assets are served before any hook (ADR 0101).

These checks stop browsers on other sites: cross-site Fetch Metadata, a foreign `Origin`, DNS
rebinding through `Host`. They do not stop a local non-browser process, which can omit `Origin`
on a read and send `Origin: http://127.0.0.1:<PORT>` on a mutation. The listener binds
`127.0.0.1` only (ADR 0072), so the question is who on this machine may call it. No document
answered it: ADR 0010, now superseded, called the product "a trusted local Bun application"
without saying who was trusted.

## Decision

**Every process on this machine that can open a TCP connection to the web listener is trusted.**
The web app authenticates no local caller. No code changes: this records the boundary the
listener already has.

The reason: the product is single-operator and local-only. A process running as the operator can
already read the rendezvous token and the usage store directly, so a web secret would protect only
against other OS users and against loopback-capable sandboxes, at the cost of a bootstrap step on
every client (browser, production smoke, browser suites, benchmarks).

## Consequences

- Any local process can read every report and perform every UI mutation, including starting
  delegation and review workers, which run as the operator.
- Two consequences an operator might not expect:
  - **Other OS users on the same machine** gain the same full web access: the listener does not
    check who opened the connection.
  - **A sandboxed agent whose sandbox allows loopback TCP** while it denies `$HOME/.config/ai-usage`
    still gains full web access, and through it can launch unsandboxed workers in the operator's
    name.
- The engine token protects the control plane only from processes that cannot reach the web
  listener.
- `packages/report-core/src/auth.ts` (`safeTokenEqual`) has no consumer this decision needs; plan
  144 may delete it.

## Rejected alternative

A per-start launch secret: at start the web process creates a 256-bit random secret in an
owner-only file, prints a launch URL once, and exchanges it for an `HttpOnly; SameSite=Strict`
cookie; every non-static request without the cookie gets 401. Its costs: bookmarks need the launch
URL after each restart; `localhost` and `127.0.0.1` tabs hold separate cookies; the production
browser server, the production smoke, the runtime I/O measurement, the session-scroll benchmark and
the dev Playwright configs must all obtain the cookie. A variant that guards mutations only keeps
the same bootstrap cost and leaves report privacy open.

## Revisit when

- the app runs on a shared or multi-user host; or
- the operator routinely runs sandboxed agents that are allowed loopback TCP.

Either case reopens the launch secret as its own plan, with an interface proposal and an ADR that
amends ADR 0072's origin contract.

## Evidence

- `apps/web/src/server/local-request-trust.server.test.ts`: a loopback request with no `Origin`
  and no Fetch Metadata is accepted; typed-navigation metadata is accepted and same-site metadata
  refused.
- `apps/web/src/lib/server/rpc/request-policy-handler.test.ts`: the CSRF table (Fetch Metadata,
  then `Origin`, then the `Referer` prefix boundary) and the order trust check, then CSRF.
- `bun run test:web-production`: the built server answers a same-origin command without Fetch
  Metadata and refuses hostile `Host` and `Origin` values.
