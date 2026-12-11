# Plan 135: Decide the web server's trust model, add a CSP, cover the request policy

> **Executor instructions**: This plan is a program of five packets (A–E).
> Execute one packet at a time, in the order given under "Packet status".
> Stay inside the packet's "Files in scope". Run every verification command
> and confirm its expected result before the next step. If a STOP condition
> occurs, stop and report; do not improvise. Packet D starts only after the
> operator has answered the decision under "Operator decisions". When done,
> update this plan's status row in `plans/README.md`, unless a reviewer
> dispatched you and told you they maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat bd020477..HEAD -- apps/web/src/hooks.server.ts apps/web/src/app.html apps/web/vite.config.ts apps/web/package.json apps/web/src/server/local-request-trust.server.ts apps/web/src/server/local-request-trust.server.test.ts apps/web/src/server/trusted-local-hook.server.ts apps/web/src/server/runtime-mode.server.ts apps/web/src/lib/server/rpc/request-policy-handler.ts apps/web/src/lib/server/rpc/request-policy.ts apps/web/src/lib/server/rpc/in-process-client.server.ts apps/web/src/lib/server/perf tools/start-production.ts tools/start-production.test.ts tools/check-web-production-start.ts tools/check-web-production-start.test.ts SECURITY.md docs/architecture.md docs/adr/README.md`
> and, for the two documents #114 rewrote or created (refreshed at `e938dc29`):
> `git diff --stat e938dc29..HEAD -- README.md docs/development.md`
> If any listed file changed, compare the "Current state" excerpts of the
> packet you are about to run against the live code. A mismatch you cannot
> explain is a STOP condition.

> **Note 2026-12-05 (#111).** PR #111 merged to `main` as `7fb0a9f1`, after
> this plan was written and before it was executed. It touches no file in the
> drift-check list, but two passages here are now out of date.
> - "Dependencies and shared files" says plan 131 adds `handleError` and
>   `hooks.client.ts`. #111 already created `apps/web/src/hooks.client.ts`,
>   with a client `handleError` that logs an unexpected browser exception and
>   names it on the error page. It loads through the bundle, with no inline
>   script, so it does not change what packet A's CSP must allow. What plan
>   131 still adds is a server `handleError` in `hooks.server.ts`, so the
>   ordering with plan 131 is unchanged.
> - `apps/web/src/lib/server/rpc/handler.server.test.ts` grew from 557 to 655
>   lines. The ranges that TEST-04 and packet B cite moved: `:152-196` is now
>   `:167-211` and `:408-442` is now `:500-534`, with the same tests.

## Status

- **Priority**: P1
- **Effort**: M overall (A: M, B: S, C: S, D: S under option 1 / L under option 2, E: S)
- **Risk**: MED for A (a CSP that is too strict blanks the UI or breaks hydration; the browser suites catch it), LOW for B, C, E, LOW–HIGH for D depending on the option chosen
- **Depends on**: none. Plan 131 lands first when both are in flight (same `apps/web/src/hooks.server.ts`); plan 136 packet E shares `docs/development.md`. See "Dependencies and shared files".
- **Category**: security
- **Planned at**: commit `bd020477`, 2026-12-03
- **Refreshed**: 2026-12-04 against `e938dc29` for the parts touched by #112, #114 and #115
- **Origin**: two-pass audit of 2026-12-03 (read-only, main at bd020477)

## Why this matters

The web server holds the engine's bearer token and exposes every report read
and every mutation the UI can perform: skill markdown writes, delegation and
review worker launches, merge uploads, source commands. Its only request gate
is a loopback/Fetch-Metadata/Origin check designed against browsers; a local
non-browser process passes it by omitting or forging headers, and no document
says so. The same origin renders ingested text (session titles, PR and Jira
text) yet sends no Content-Security-Policy, so a future script-injection bug
would have no second barrier. The CSRF fallback that guards those mutations
has no test for its Referer branch, a test-only environment switch can reach a
production start, and a benchmark route sits outside the request-policy
matrix. After this plan: page responses carry a nonce-based CSP and every
dynamic response carries baseline headers, the CSRF function is pinned by a
table test, production cannot honour test overrides, the trust model is a
written decision, and the environment switches are documented.

## Findings covered

| Label | Statement | Resolved by | Audit verification / what this plan confirmed |
|---|---|---|---|
| P06 | Decide the web server's trust model and give it a CSP | D (decision), A (CSP) | re-read. Confirmed: both halves hold at `bd020477`. |
| K19 | The web listener authenticates no one; a local request without `Origin` passes | D | re-read. Confirmed: `local-request-trust.server.ts:45-48` returns `null` when `Origin` is absent; mutations additionally need `Sec-Fetch-Site`, `Origin` or `Referer` (`request-policy-handler.ts:87-98`), which a non-browser client sets at will. |
| SEC-02 | No Content-Security-Policy or baseline response headers; Kit pinned at 3.1.0 | A (CSP, headers), E (Kit patch) | re-read. Confirmed: no `csp` in `apps/web/vite.config.ts:36-41`; the only `nosniff` is `apps/web/src/lib/server/rpc/sync.ts:261`; `apps/web/package.json:56` pins `@sveltejs/kit` `3.1.0` (installed 3.1.0). The advisory id quoted by the audit was NOT verified (no network in this pass). |
| TEST-04 | CSRF fallbacks of mutations untested (Referer branch, prefix boundary) | B | re-read. Confirmed: no test under `apps/web` mentions `referer` or calls `csrfRequestIsAllowed`; `handler.server.test.ts:152-196` and `:408-442` cover only missing headers and Origin. (The detailed report numbers this TEST-05.) |
| K22 + SF | `AI_USAGE_SVELTEKIT_PRIVATE_E2E_OVERRIDES` inherited, not pinned off, by the production start | C | re-read. Confirmed: `tools/start-production.ts:124-143` spreads the inherited environment and pins only `VITE_AI_USAGE_DEMO`/`VITE_AI_USAGE_E2E`. |
| K28 | `AI_USAGE_PERF` parsed in five places; it opens a route outside the request-policy matrix; undocumented env switches | C (route guard, production pin, docs); parser consolidation owned by plan 148 packet D3 | re-read. Confirmed five parsers (listed in Packet C), the route at `hooks.server.ts:20-58`, and that `AI_USAGE_CODEX_EXECUTABLE`, `AI_USAGE_TEMP_ROOT`, `AI_USAGE_ENGINE_PORT`, `AI_USAGE_ENGINE_INSTANCE_ID` and `AI_USAGE_SVELTEKIT_PRIVATE_E2E_OVERRIDES` appear in no doc and no README. |

## Packet status

| Packet | What | Status |
|---|---|---|
| E | Bump `@sveltejs/kit` to the latest 3.1.x patch | MERGED to main as #142 (`7f0918ea`, 2026-12-07) |
| A | Nonce CSP for pages, baseline headers on every response that passes through `handle`, ADR | MERGED to main as #142 (`7f0918ea`, 2026-12-07) |
| B | Table tests for the CSRF function and the trust check (tests only) | MERGED to main as #142 (`7f0918ea`, 2026-12-07) |
| C | Production cannot honour test overrides; perf route guarded; environment table | MERGED to main as #142 (`7f0918ea`, 2026-12-07) |
| D | Record the trust-model decision (operator decision first) | MERGED to main as #142 (`7f0918ea`, 2026-12-07): OD-1 option 1 (ADR 0102) |

Order and parallelism:

- E then A: A's verification should run on the Kit version that ships.
- A and C both edit `apps/web/src/hooks.server.ts`: run them one after the
  other, never in parallel.
- B touches test files only and may run in parallel with any packet.
- D edits `docs/architecture.md` and `docs/adr/README.md`, which A also edits:
  run D after A.

## Dependencies and shared files

- Plan 131 (engine and web events carry the cause) adds web instrumentation
  (`handleError`, `hooks.client.ts`) and touches `apps/web/src/hooks.server.ts`.
  When both are in flight, plan 131 lands first and packets A and C rebase
  onto it; the `sequence(...)` order in this plan (security headers just
  inside compression) must survive.
- `test:web-production` is not part of `bun run verify`, and plan 140
  (decision 4) keeps it CI-only. The header assertion added in Packet A runs
  in CI's `lifecycle` job (`.github/workflows/pr-checks.yml:110-112`, after
  `bun run build`) and when you run `bun run test:web-production` yourself,
  which Packet A's steps require. No dependency on plan 140.
- Plan 136 packet E changes the CLI's default for `AI_USAGE_ROOT_DIR` (from
  the caller's cwd, `packages/usage-engine-control/src/runtime-paths.ts:48`,
  to the installation) and also edits the environment-variables section this
  plan's Packet C adds to `docs/development.md`. Shared file:
  `docs/development.md`.
  Whichever of this plan's Packet C and plan 136 packet E lands second updates
  the `AI_USAGE_ROOT_DIR` row of the environment table to the default then in
  force.
- `AI_USAGE_PERF` ownership is split: this plan keeps the security part (the
  perf route's CSRF guard and the production pin of the e2e overrides, both
  Packet C). Merging the five `AI_USAGE_PERF` parsers into one typed
  environment reader belongs to plan 148 packet D3, which runs after this
  plan's Packet C.
- Plan 144 proposes deleting `packages/report-core/src/auth.ts`
  (`safeTokenEqual`, K27). Plan 144 packet B has a pre-check that keeps it
  while OD-1 (Packet D) is unanswered or if option 2 or 3 is chosen; only
  option 1 releases it for deletion.
- Plan 136 hardens worker launches; nothing in this plan touches workers.

## Repository constraints that apply

- Two planes (ADR 0009): only `apps/usage-engine` opens the usage store
  read-write; the web reads through `query_only` connections; the control
  plane never carries report data. Nothing here changes either plane.
- Contract-first browser boundary (ADR 0076): browser code imports only the
  oRPC contract. No packet adds a browser import; every new module here is a
  `*.server.ts` module.
- The request policy is derived from the contract (ADR 0076). Its frozen
  behaviour lives in `apps/web/src/lib/server/rpc/request-policy.frozen.ts`
  (test-only) and `request-policy.test.ts` requires the derived table to match
  it. This plan does not change the matrix; do not edit the frozen file.
- Biome caps cognitive complexity at 20 and non-test files at 1,000 lines. Do
  not add a `legacy, plan 127` suppression. `tools/check-web-production-start.ts`
  is 1,095 lines today and carries an existing file-level
  `biome-ignore-all lint/style/noExcessiveLinesPerFile: legacy, plan 127`
  (line 1). Adding to it is allowed (no new suppression), but keep the
  addition small and its new function under the complexity cap.
- Accessibility is a hard gate (ADR 0013): axe runs in e2e. A CSP violation
  logs a console error, and the shared Playwright fixture
  (`apps/web/e2e/browser-test.ts:141-170`, `:229-230`) fails a test on any
  console error or page error. That fixture is this plan's browser-level guard.
- A new durable decision gets an ADR: take the next free number in
  `docs/adr/` at execution time (0093 is the last one on main at planning
  time; do not reuse a number already present) and add its row to the table
  in `docs/adr/README.md` in the same change. Header format: `# ADR NNNN: …`,
  then `- **Status**: Accepted` and `- **Date**: YYYY-MM-DD` (model:
  `docs/adr/0093-typescript-7-native-type-check.md`).

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Format and autofix (before committing) | `bun x ultracite fix` | exit 0 |
| Fast static checks | `bun run check` | exit 0 |
| Lint and boundary checks | `bun run lint` | exit 0 |
| Typecheck | `bun run typecheck` | exit 0 |
| All unit tests | `bun run test` | exit 0 |
| Web package tests (prepares generated files first) | `bun run --cwd apps/web test` | exit 0 |
| One web test file (after the line above has run once) | `cd apps/web && bun test src/lib/server/rpc/request-policy-handler.test.ts` | all pass |
| One tools test file | `bun test tools/start-production.test.ts` | all pass |
| Production build | `bun run build` | exit 0 |
| Production start smoke (needs the build) | `bun run test:web-production` | exit 0 |
| Dev browser suite | `bun run test:e2e` | exit 0 |
| Production browser suite (needs the build) | `bun run test:e2e-production` | exit 0 |
| Demo browser suite | `bun run test:e2e-demo` | exit 0 |
| Broad gate | `bun run verify` | exit 0 |

Tooling pitfalls:

- Inside `.claude/worktrees/*`, `bun run check` inspects 0 files and reports
  success (until plan 140 lands). Run gates from the main checkout or from a
  worktree outside `.claude/`. A fresh worktree also needs
  `bun install --frozen-lockfile --ignore-scripts` before `@ai-usage/*`
  imports resolve to its own sources.
- The Playwright suites use fixed ports (4174–4177) shared by every checkout
  on the machine. Do not run two browser suites at once; if a port is busy,
  find who holds it instead of killing processes you did not start.
- Agent shells may lack `node`; the repository expects Bun. If a hook or
  script fails with `node: not found`, put a `node` symlink to `bun` on `PATH`
  for that shell; never skip hooks.
- A bun test that fails to resolve a `.svelte-kit` or `node:module` import in
  `apps/web` means the generated tree is missing: run
  `bun run --cwd apps/web test` once, which prepares it.

## Git workflow

- Branch: `fix/web-trust-model-and-csp` (one branch for the program), or one
  branch per packet named after it (`fix/web-csp-and-baseline-headers`,
  `test/web-csrf-fallbacks`, `fix/web-production-test-overrides`,
  `docs/web-trust-model`, `chore/sveltekit-patch`).
- Conventional commits as in the log, for example
  `fix(web): send a nonce CSP and baseline security headers`,
  `test(web): pin the CSRF Referer fallback and its prefix boundary`,
  `fix(start): pin the private e2e overrides off in production`,
  `docs: record the web listener trust model (ADR NNNN)`.
- Stage explicit paths only (`git add <path> …`); never `git add -A` or
  `git add .`: other sessions may write to the same worktree.
- Do not commit unless the operator asked; never push or open a PR. No
  AI or agent attribution in commits, branches or files.

---

## Packet E: Bump `@sveltejs/kit` to the latest 3.1.x patch

### Current state

- `apps/web/package.json:56`: `"@sveltejs/kit": "3.1.0",` (exact pin, in
  `devDependencies`). Installed version: 3.1.0
  (`node_modules/@sveltejs/kit/package.json`).
- The audit's `bun audit` run reported a moderate advisory for Kit 3.1.0 fixed
  in 3.1.1 (cross-origin script execution in SSR route resolution). This plan
  did not verify it.
- `apps/web/sveltekit-loopback-adapter.ts` wraps the adapter's generated
  hand-off module; the build fails if the adapter's hand-off contract changes
  (ADR 0072). That build check is the guard for this bump.

### Files in scope

`apps/web/package.json`, `bun.lock`.

### Steps

1. Run `bun audit` (needs network) and record whether `@sveltejs/kit` appears
   and which version fixes it. Run `bun info @sveltejs/kit versions` (or
   `bun pm view @sveltejs/kit versions`) to list published 3.1.x versions.
   **Verify**: you have the latest 3.1.x version number written in your
   execution note.
2. Set `apps/web/package.json` `@sveltejs/kit` to that exact version (keep the
   exact pin style, no caret). Run `bun install` from the repo root.
   **Verify**: `git diff --stat` shows only `apps/web/package.json` and
   `bun.lock`; `grep '"version"' node_modules/@sveltejs/kit/package.json`
   prints the new version.
3. **Verify**: `bun run --cwd apps/web test` exits 0; `bun run build` exits 0;
   `bun run test:web-production` exits 0.

### Done criteria

- [ ] `apps/web/package.json` pins the latest 3.1.x patch; `bun.lock` matches.
- [ ] `bun run build` and `bun run test:web-production` exit 0.

### STOP conditions

- No 3.1.x patch newer than 3.1.0 exists, or the only fix is in a 3.2+ minor:
  stop and report (a minor bump is a dependency upgrade decision for the
  operator, not part of this plan).
- `bun install` changes any other direct dependency's resolved version.
- The build fails inside `sveltekit-loopback-adapter.ts` (hand-off contract
  changed).

---

## Packet A: Nonce CSP for pages, baseline headers on responses through `handle`

### Current state

- `apps/web/vite.config.ts:33-45` passes the SvelteKit options to the Vite
  plugin (SvelteKit 3 has no `svelte.config.js` here):

  ```ts
  // apps/web/vite.config.ts:36-41
  sveltekit({
    adapter: loopbackBunAdapter({ out: adapterDirectory, precompress: true }),
    outDir: intermediateDirectory,
    // SvelteKit 3 polls `version.json` hourly by default; this app has never polled.
    version: { name: resolveSvelteKitVersionName(), pollInterval: 0 },
  }),
  ```

  No `csp` key. Kit's `csp` option (documented in
  `node_modules/@sveltejs/kit/types/index.d.ts` around line 1631) accepts
  `mode: 'hash' | 'nonce' | 'auto'`, `directives` and `reportOnly`, and Kit
  adds nonces only to the inline scripts and styles it generates itself.

- `apps/web/src/app.html:8-20` contains one hand-written inline script (it
  applies the stored theme before paint) with no nonce. Kit's documented
  placeholder for a manual script is `%sveltekit.nonce%`. `app.html:24` has
  `<div style="display: contents">`.

- Inline style attributes exist: 40 `style=` occurrences in `.svelte` files
  under `apps/web/src` and `packages/design-system/src` (for example
  `apps/web/src/lib/features/shell/quota-ring.svelte:58`,
  `apps/web/src/lib/features/work/timeline/work-timeline-track.svelte:57`),
  plus SSR-rendered attributes from Ark UI. An inline `style` attribute cannot
  carry a nonce, so `style-src` must keep `'unsafe-inline'`.

- Kit's CSP code (`node_modules/@sveltejs/kit/src/runtime/server/page/csp.js`
  around lines 142-168) adds a nonce to a style directive only when that
  directive lacks `'unsafe-inline'`; in dev it also adds `'unsafe-inline'` to
  style directives. A nonce in a directive makes browsers ignore
  `'unsafe-inline'` in it, so never list `style-src-attr` or `style-src-elem`
  separately and never add a style nonce.

- No `{@html}`, `innerHTML`, `<img>`, `<iframe>`, `<object>`, `url(...)` in
  CSS, external font or external script exists in `apps/web/src` or
  `packages/design-system/src` (searched at planning time). Downloads use
  `URL.createObjectURL` with an anchor
  (`apps/web/src/lib/features/report/report-export.ts:2`,
  `apps/web/src/lib/features/sync/manual-transfer.svelte:160`); navigation to
  a `blob:` URL is not governed by these directives. External links (GitHub,
  Jira) are plain anchors.

- Several e2e specs inject same-origin module scripts with
  `page.addScriptTag({ type: 'module', url: '/src/…' })` (for example
  `apps/web/e2e/session-anchor.spec.ts:10`,
  `apps/web/e2e/campaign-replay.spec.ts:60`) and one injects a style tag
  (`apps/web/e2e/accessibility.spec.ts:1097`). `script-src 'self'` with a
  nonce still admits same-origin script URLs; `'strict-dynamic'` would not.
  Therefore: no `'strict-dynamic'`.

- Response headers today: `apps/web/src/hooks.server.ts:117-120` sets only
  `x-ai-usage-sveltekit: active` on resolved responses; the short-circuit
  responses (trust rejection, demo 404/307, perf route) set their own headers.
  The handle order is:

  ```ts
  // apps/web/src/hooks.server.ts:129-130
  // Compression is outermost so it also covers the trust-rejection and demo-policy short circuits.
  export const handle: Handle = sequence(handleResponseCompression, handleTrustedLocalRequest, handleApplicationRequest);
  ```

  `apps/web/src/server/response-compression.server.ts` is the exemplar of a
  single-concern `Handle` module with its own test
  (`response-compression.server.test.ts`); `trusted-local-hook.server.test.ts`
  shows how a `Handle` is invoked in a unit test with a stub `resolve`.

- Static client assets (`/_app/immutable/...`, `favicon.svg`) are served by
  the Bun adapter's static `routes` table
  (`node_modules/@sveltejs/adapter-bun/src/routes.js`) before SvelteKit's
  `respond`, so no `handle` sees them. A second exception: in a production
  build SvelteKit answers a form-encoded, `text/plain` or content-type-less
  `POST`/`PUT`/`PATCH`/`DELETE` whose `Origin` differs with its own 403
  ("Cross-site … form submissions are forbidden") before the handle chain
  runs (`node_modules/@sveltejs/kit/src/runtime/server/respond.js:117-131`);
  the production smoke already sends such requests. Baseline headers
  therefore reach every response that passes through `handle`, not static
  assets and not Kit's form-CSRF 403. Both exceptions are acceptable (JS, CSS
  and SVG with correct content types; a short plain-text or JSON refusal) and
  must be written in the ADR.

- The production smoke `tools/check-web-production-start.ts` already proves
  the origin contract against the built server (`assertRuntimeOriginContract`,
  lines 319-361, called at line 841). Its HTTP helper returns
  `{ body, status }` only (around line 168), not headers.

### Design decisions (binding on the executor)

1. **CSP through Kit, nonce mode.** Configure `csp` in the `sveltekit({...})`
   call of `apps/web/vite.config.ts` with `mode: 'nonce'` (no page is
   prerendered; `rg -n prerender apps/web/src/routes` is empty) and exactly
   these directives:

   ```ts
   csp: {
     mode: 'nonce',
     directives: {
       'default-src': ['self'],
       'script-src': ['self'],
       'style-src': ['self', 'unsafe-inline'],
       'img-src': ['self'],
       'font-src': ['self'],
       'connect-src': ['self'],
       'object-src': ['none'],
       'base-uri': ['none'],
       'form-action': ['self'],
       'frame-ancestors': ['none'],
     },
   },
   ```

   Reason: scripts are the injection risk and get nonces; style attributes
   are pervasive and cannot be nonced; nothing loads from another origin.
   Do not use `reportOnly` (it requires a report endpoint this app does not
   have) and do not add `'strict-dynamic'`.
2. **Theme script.** Add `nonce="%sveltekit.nonce%"` to the `<script>` in
   `apps/web/src/app.html`. Do not move the script into a file: it must run
   before first paint.
3. **Baseline headers in one new `Handle` module**,
   `apps/web/src/server/response-security-headers.server.ts`, exporting
   `handleResponseSecurityHeaders: Handle`. It sets, on every response it
   returns (resolved or short-circuited by an inner handle):
   `x-content-type-options: nosniff` and `referrer-policy: same-origin`.
   Reason for a new module: it is one concern used by one `sequence`, like
   `response-compression.server.ts`; no existing module owns response
   headers. `same-origin` (not `no-referrer`) keeps the same-origin `Referer`
   that the CSRF fallback reads and strips the local URL from requests that
   follow external links. Set headers in place; Kit's and this app's
   responses are constructed, so their headers are mutable. Do not add
   `x-frame-options`, COOP or CORP: `frame-ancestors` covers framing of the
   only frameable responses, and the other two have no threat they answer
   here.
4. **Order**: `sequence(handleResponseCompression, handleResponseSecurityHeaders, handleTrustedLocalRequest, handleApplicationRequest)`.
   Security headers sit inside compression (compression copies the inner
   headers into its new `Response`) and outside the trust check, so trust
   rejections, demo 404/307 and the perf route also carry them. Update the
   comment above `handle` to say so.
5. **Dev HMR.** Chrome matches `connect-src 'self'` against the same-port
   `ws:` HMR socket. If the dev browser suite shows a CSP console error for
   the Vite websocket, add a dev-only entry by reading `command` (already a
   parameter of the `defineConfig` callback): `connect-src` gains
   `ws://127.0.0.1:<port>` only when `command === 'serve'`. Record that in the
   ADR. Do not widen production directives for dev.
6. **One ADR** (next free number), title
   `Web responses carry a nonce CSP and baseline headers`: context (ingested
   text and same-origin mutations on one origin), the directive list and why
   each relaxed directive is relaxed (`style-src 'unsafe-inline'`), the
   rejected alternatives (`'strict-dynamic'`: breaks same-origin injected
   module scripts used by tests; `hash` mode: Kit cannot hash the hand-written
   theme script), the two exceptions the headers do not reach (static assets;
   Kit's form-CSRF 403, returned before `handle`), and the evidence commands.
   The ADR promises headers on responses that pass through `handle`, never on
   "every response".

### Files in scope

- `apps/web/vite.config.ts`
- `apps/web/src/app.html`
- `apps/web/src/hooks.server.ts` (the `sequence` line and its comment only)
- `apps/web/src/server/response-security-headers.server.ts` (create)
- `apps/web/src/server/response-security-headers.server.test.ts` (create)
- `tools/check-web-production-start.ts`, `tools/check-web-production-start.test.ts`
- `docs/adr/NNNN-web-responses-nonce-csp-and-baseline-headers.md` (create),
  `docs/adr/README.md` (one table row)
- `docs/architecture.md` (one bullet in the security list near line 760,
  "Production listeners bind only to numeric loopback", pointing at the ADR)

### Steps

1. Write `response-security-headers.server.test.ts` first, modelled on
   `apps/web/src/server/trusted-local-hook.server.test.ts` (stub `event` and
   `resolve`). Cases: (a) a resolved 200 HTML response gains both headers and
   keeps its own headers and status; (b) a `Response.json(...)` 403 returned
   by `resolve` (stand-in for the trust rejection) gains both headers;
   (c) an existing `x-content-type-options` value is overwritten with
   `nosniff`; (d) a streamed body passes through unchanged (read it back).
   **Verify**: `cd apps/web && bun test src/server/response-security-headers.server.test.ts`
   fails because the module does not exist.
2. Create `response-security-headers.server.ts` and wire it into `handle`
   per design decisions 3 and 4.
   **Verify**: the test file from step 1 passes; `bun run --cwd apps/web test`
   exits 0.
3. Add the `csp` block to `vite.config.ts` and the nonce placeholder to
   `app.html` (design decisions 1 and 2).
   **Verify**: `bun run build` exits 0 and `bun run --cwd apps/web test`
   exits 0. (The header itself is asserted by the production smoke in step 5.)
4. Run the dev browser suite. **Verify**: `bun run test:e2e` exits 0. Any
   failure whose message contains `Content Security Policy` or `Refused to`
   is a CSP defect: fix the directive set within design decisions 1 and 5,
   never by adding `'unsafe-inline'` or `'unsafe-eval'` to `script-src`.
5. Extend the production smoke. In `tools/check-web-production-start.ts`,
   make the HTTP helper also return the response headers, and add one pure
   exported function, for example
   `assertDocumentSecurityHeaders(headers: Record<string, string | string[] | undefined>): void`,
   that throws unless: `content-security-policy` is present and, parsed
   order-independently (split on `;`, then on whitespace, into a
   directive → token-set map), `script-src` holds `'self'` and one token
   starting with `'nonce-`, `frame-ancestors` holds `'none'`, `object-src`
   holds `'none'`, and no directive holds `'unsafe-eval'` or
   `'strict-dynamic'`. Do not match a substring such as
   `script-src 'self' 'nonce-`: Kit happens to emit configured sources
   before the nonce (`node_modules/@sveltejs/kit/src/runtime/server/page/csp.js`,
   `merge_sources` in `get_header`), but the assertion must not depend on it;
   `x-content-type-options` is `nosniff`; `referrer-policy` is `same-origin`.
   Call it on the GET of `/` that the smoke already performs (find the request
   that waits for the application marker, around line 270), and assert
   `x-content-type-options: nosniff` on one JSON response the smoke already
   receives (the source-control command in `assertRuntimeOriginContract`).
   Unit-test the pure function in `tools/check-web-production-start.test.ts`
   with a passing header set and one failing set per rule.
   **Verify**: `bun test tools/check-web-production-start.test.ts` passes;
   `bun run build && bun run test:web-production` exits 0.
6. Run the production and demo browser suites (serialize with other
   checkouts, see pitfalls). **Verify**: `bun run test:e2e-production` exits 0
   and `bun run test:e2e-demo` exits 0. Only `test:e2e-production` runs the
   built server (`apps/web/e2e/production-server.ts` → `bun run start`), where
   Kit applies the real nonce policy; it is the proof that hydration,
   streaming SSR and the theme script survive the CSP. The demo suite runs a
   Vite dev server (`tools/run-web-demo.ts:149`,
   `apps/web/playwright.demo.config.ts:28`), where Kit relaxes style
   directives, like the dev suite: it proves the demo routes raise no script
   violation, nothing more.
7. Write the ADR and its index row; add the architecture bullet.
   **Verify**: `rg -n "NNNN" docs/adr/README.md` shows the new row (use the
   real number); `bun run check` exits 0.

### Tests

- New: `apps/web/src/server/response-security-headers.server.test.ts`
  (4 cases above).
- New cases in `tools/check-web-production-start.test.ts` for
  `assertDocumentSecurityHeaders`.
- Behavioural proof: `bun run test:web-production` (header contract on the
  built server) and the three browser suites (no CSP console error on any
  page they visit, via `apps/web/e2e/browser-test.ts`). Only the production
  suite runs the production nonce policy; the dev and demo suites run Vite.

### Done criteria

- [ ] `bun run verify` exits 0.
- [ ] `bun run test:web-production` exits 0 and asserts the CSP and baseline headers.
- [ ] `bun run test:e2e`, `bun run test:e2e-production`, `bun run test:e2e-demo` exit 0.
- [ ] `rg -n "unsafe-eval|strict-dynamic" apps/web/vite.config.ts` prints nothing.
- [ ] `rg -n "sveltekit.nonce" apps/web/src/app.html` prints one line.
- [ ] The new ADR exists and is indexed.

### STOP conditions

- A browser suite fails on a CSP violation that only `'unsafe-inline'` or
  `'unsafe-eval'` in `script-src`, or `'strict-dynamic'`, would fix.
- Kit does not emit a `content-security-policy` header on `/` in the built
  server after step 3 (for example because a layout sets `ssr = false` or the
  route is prerendered): report what the response carries instead.
- An Ark UI or Zag component needs `'unsafe-eval'`.
- `tools/check-web-production-start.ts` cannot take the additions without a
  new Biome suppression: report the lint output instead of suppressing.

---

## Packet B: Table tests for the CSRF function and the trust check

### Current state

```ts
// apps/web/src/lib/server/rpc/request-policy-handler.ts:76-98
const refererIsSameOrigin = (referer: string, requestOrigin: string): boolean => {
  if (!referer.startsWith(requestOrigin)) {
    return false;
  }
  if (referer.length === requestOrigin.length) {
    return true;
  }
  const boundary = referer.charAt(requestOrigin.length);
  return boundary === '/' || boundary === '?' || boundary === '#';
};

export const csrfRequestIsAllowed = (request: Request): boolean => {
  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite !== null) {
    return fetchSite === 'same-origin';
  }
  const origin = request.headers.get('origin');
  if (origin !== null) {
    return origin === new URL(request.url).origin;
  }
  const referer = request.headers.get('referer');
  return referer !== null && refererIsSameOrigin(referer, new URL(request.url).origin);
};
```

- `enforceRequestPolicy` (same file, lines 116-150) runs, in order: demo
  policy, method, `validateTrustedLocalRequest`, then `csrfRequestIsAllowed`
  when `policy.csrf === 'required'` (403 `CsrfRejected`), then URL and body
  bounds. Every mutation procedure and the explicit command/upload/download
  endpoints have `csrf: 'required'` (`request-policy.ts:72-86`, `:99-152`).
- `validateTrustedLocalRequest` (`apps/web/src/server/local-request-trust.server.ts:25-64`)
  accepts `sec-fetch-site` values `same-origin` and `none` (line 35). For a
  mutation, `none` is still refused by `csrfRequestIsAllowed` (only
  `same-origin` passes); nothing tests that combination.
- The request URL origin is always the listener origin
  `http://127.0.0.1:<PORT>` in production (ADR 0072; `apps/web/start.mjs:62`).
  A tab opened at `http://localhost:<PORT>` passes the trust check (its
  `Origin` matches its `Host`) and passes CSRF through
  `sec-fetch-site: same-origin`; without Fetch Metadata its `Origin` would
  not equal the request URL origin and it is refused. That is current,
  intended behaviour (ADR 0072); the tests pin it.
- Existing tests: `apps/web/src/lib/server/rpc/handler.server.test.ts`
  (557 lines; `:152-196`, `:408-442`) and
  `apps/web/src/server/local-request-trust.server.test.ts` (60 lines).

### Files in scope

- `apps/web/src/lib/server/rpc/request-policy-handler.test.ts` (create)
- `apps/web/src/server/local-request-trust.server.test.ts` (extend)

No production file changes. If a case below fails against the current code,
that is a finding: STOP and report it rather than changing the code.

### Steps

1. Create `request-policy-handler.test.ts` (`bun:test`, style of
   `local-request-trust.server.test.ts`). Listener origin
   `http://127.0.0.1:3000`; build each `Request` against
   `http://127.0.0.1:3000/rpc/projectGroup/save` with method `POST`.
   Table for `csrfRequestIsAllowed` (expected result in brackets):
   - no `sec-fetch-site`, no `origin`, `referer: http://127.0.0.1:3000/sync` [allowed]
   - `referer: http://127.0.0.1:3000` (exactly the origin) [allowed]
   - `referer: http://127.0.0.1:3000?tab=x` and `http://127.0.0.1:3000#x` [allowed]
   - `referer: http://127.0.0.1:3000.evil.example/` [refused]
   - `referer: http://127.0.0.1:30001/` [refused]
   - `referer: http://127.0.0.1:3000@evil.example/` [refused]
   - `referer: http://localhost:3000/sync` [refused]
   - `referer: https://127.0.0.1:3000/` [refused]
   - no `referer` at all [refused]
   - `origin: http://127.0.0.1:3000` [allowed]; `origin: null` (the literal
     string) [refused]; `origin: http://localhost:3000` [refused]
   - `origin: http://attacker.example` with a same-origin `referer` [refused]
     (Origin takes precedence over Referer)
   - `sec-fetch-site` `same-origin` [allowed]; `none`, `same-site`,
     `cross-site` [refused], each also with a same-origin `origin` header to
     show Fetch Metadata takes precedence.
   Write the table as data and loop over it, so each row names its case in
   the failure message.
2. In the same file, add a `describe` for `enforceRequestPolicy` with
   `explicitPolicyForPath('/api/source-control/command')` (a `csrf: 'required'`
   policy, `runtimeMode` argument `'live'`), `host: 127.0.0.1:3000`, a
   `content-type: application/json` body of `{}`:
   - Referer-only same-origin → not a `Response` (admitted);
   - Referer `http://127.0.0.1:3000.evil.example/` → `Response` 403 with JSON
     `{ error: { tag: 'CsrfRejected' }, ok: false }`;
   - `sec-fetch-site: none` → 403 `CsrfRejected` (passes the trust check,
     refused by CSRF);
   - `sec-fetch-site: same-origin` with `origin: http://attacker.example` →
     403 `CrossOriginRequest` (the trust check runs first).
   And one read policy (`rpcPolicyForPath('/report/revisionManifest')`, GET)
   with `sec-fetch-site: none` → admitted (typed URL navigation).
3. Extend `local-request-trust.server.test.ts`: `sec-fetch-site: none` is
   accepted; `sec-fetch-site: same-site` is refused 403; a request with no
   `Origin` and no Fetch Metadata is accepted (this pins K19's current
   behaviour; Packet D decides whether it stays, and the test's name says
   "unauthenticated local requests are accepted by design until ADR NNNN" only
   after Packet D lands — until then name it plainly).
4. **Verify**: `cd apps/web && bun test src/lib/server/rpc/request-policy-handler.test.ts src/server/local-request-trust.server.test.ts`
   → all pass. Mutation check (do not commit): temporarily replace the body of
   `refererIsSameOrigin` with `return referer.startsWith(requestOrigin);`,
   rerun, confirm at least the `.evil.example` and `:30001` rows fail, then
   restore with `git checkout -- apps/web/src/lib/server/rpc/request-policy-handler.ts`
   (that file has no other edits in this packet). **Verify**:
   `git diff --stat apps/web/src/lib/server/rpc/request-policy-handler.ts` is empty.

### Done criteria

- [ ] `bun run --cwd apps/web test` exits 0 with the new file included.
- [ ] The temporary `startsWith` simplification makes the new tests fail (recorded in the execution note).
- [ ] `git status` shows only the two test files changed.

### STOP conditions

- Any table row fails against the unmodified code (a real defect: report the
  row, do not fix it in this packet).
- `explicitPolicyForPath('/api/source-control/command')` returns `undefined`
  (policy matrix drifted).

---

## Packet C: Production cannot honour test overrides; perf route guarded; environment table

### Current state

- Production supervisor environment:

  ```ts
  // tools/start-production.ts:124-143
  export const createProductionEnvironment = (
    rootDirectory: string,
    inheritedEnvironment: NodeJS.ProcessEnv = process.env,
  ): Record<string, string> => {
    const runtimePaths = resolveProductionRuntimePaths(rootDirectory, inheritedEnvironment);
    return {
      ...definedEnvironment(inheritedEnvironment),
      // … runtime paths …
      NODE_ENV: 'production',
      TMPDIR: runtimePaths.temporaryRoot,
      VITE_AI_USAGE_DEMO: '0',
      VITE_AI_USAGE_E2E: '0',
    };
  };
  ```

  `AI_USAGE_SVELTEKIT_PRIVATE_E2E_OVERRIDES` passes through when inherited.
  Its test is `tools/start-production.test.ts` (around lines 440-482: it
  feeds hostile inherited names and asserts the result).

- The override is read in two places:
  - `apps/web/src/hooks.server.ts:70`:
    `const e2eOverridesEnabled = process.env.AI_USAGE_SVELTEKIT_PRIVATE_E2E_OVERRIDES === '1';`
    When true, request headers switch a request to demo mode (`:71-74`),
    simulate a quota failure (`:76-79`), throw a synthetic error before
    `resolve` (`:99-101`), or force the shell error fixture (`:103-116`).
  - `apps/web/src/lib/server/rpc/in-process-client.server.ts:20-24`
    (`ssrSkillsFixtureVariant`, default parameter reads the same variable).
- Only the two dev Playwright configs set it, always together with
  `VITE_AI_USAGE_E2E=1` (`apps/web/playwright.config.ts:43`,
  `apps/web/playwright.work-pagination.config.ts:14`). The production and demo
  suites never set it; the demo launcher builds its child environment from an
  explicit list (`tools/run-web-demo.ts:20-36`), so it cannot inherit it.
- The runtime mode is parsed in `apps/web/src/server/runtime-mode.server.ts`
  (`getServerRuntimeMode`, 8 lines) from `VITE_AI_USAGE_DEMO`/`VITE_AI_USAGE_E2E`
  via `apps/web/src/lib/foundation/runtime-mode.ts`.
- The perf route lives inline in the hook:

  ```ts
  // apps/web/src/hooks.server.ts:20-38
  const SESSION_QUERY_PERF_PATH = '/__ai-usage/perf/session-query';

  const handleSessionQueryPerfSnapshot = (request: Request): Response | undefined => {
    if (!isSessionQueryPerformanceCaptureEnabled()) {
      return;
    }
    const { pathname } = new URL(request.url);
    if (pathname !== SESSION_QUERY_PERF_PATH) {
      return;
    }
    if (request.method === 'DELETE') {
      resetSessionQueryPerformanceCapture();
      resetReportHydrationBytes();
      return new Response(null, { /* 204 */ });
    }
    // GET returns { hydration, sqlite } counters; other methods 405
  ```

  It runs after the trusted-local hook (loopback `Host`, Fetch Metadata,
  Origin) but has no request-policy entry and no CSRF check on `DELETE`. In
  production SvelteKit's own check refuses a content-type-less `DELETE` whose
  `Origin` differs, but not one that declares `content-type: application/json`,
  and Kit skips that check in dev. Impact is small (it resets benchmark
  counters, only when `AI_USAGE_PERF` is `1` or `true`); the fix is to apply
  the same CSRF rule as the matrix. Its only client sends the listener
  `Origin` on `DELETE` (`apps/web/e2e/session-scroll-benchmark.scale.ts:169`,
  `BASE_URL = 'http://127.0.0.1:4177'` at `:139`) and runs in CI
  (`.github/workflows/pr-checks.yml:159`).
- `apps/web/src/lib/server/perf/` already holds
  `report-hydration-perf.ts` (the hydration byte counters the route resets).
- Environment documentation: the root `README.md` (103 lines since #114, a
  quick start) and the four guides #114 split out of it
  (`docs/development.md`, `docs/reports.md`, `docs/work.md`,
  `docs/multi-machine.md`) mention no `AI_USAGE_*` variable (re-checked at
  `e938dc29`: `rg -n "AI_USAGE_" README.md docs/development.md docs/reports.md docs/work.md docs/multi-machine.md`
  prints nothing). `docs/local-store-upgrade.md`, `docs/mcp.md`,
  `docs/delegation.md` mention `AI_USAGE_DATABASE_PATH`/`AI_USAGE_HOME`;
  `docs/architecture.md:473` and `docs/public-package-interfaces.md:135,172`
  mention `AI_USAGE_PERF`. `AI_USAGE_CLAUDE_EXECUTABLE`
  (`packages/local-collectors/src/claude-command.ts:15`) is described in one
  decision record only
  (`docs/adr/0053-first-read-only-review-attempt-launched-by-the-engine.md:84-86`),
  in no operator guide. Undocumented anywhere:
  `AI_USAGE_CODEX_EXECUTABLE` (`packages/local-collectors/src/codex-review-worker.ts:42`),
  `AI_USAGE_TEMP_ROOT` and `AI_USAGE_ENGINE_PORT` (`tools/start-production.ts:117-118`, `:146-158`),
  `AI_USAGE_ENGINE_INSTANCE_ID` (set by the supervisor, `tools/start-production.ts:134`),
  `AI_USAGE_SVELTEKIT_PRIVATE_E2E_OVERRIDES`.

### Design decisions (binding on the executor)

1. **Two locks for the overrides.** (a) `createProductionEnvironment` pins
   `AI_USAGE_SVELTEKIT_PRIVATE_E2E_OVERRIDES: '0'` next to the two `VITE_*`
   pins. (b) The web reads the switch through one function in the module that
   owns runtime mode: add to `apps/web/src/server/runtime-mode.server.ts`

   ```ts
   export const privateE2eOverridesEnabled = (
     environment: NodeJS.ProcessEnv = process.env,
   ): boolean =>
     environment.AI_USAGE_SVELTEKIT_PRIVATE_E2E_OVERRIDES === '1' &&
     getServerRuntimeMode({
       VITE_AI_USAGE_DEMO: environment.VITE_AI_USAGE_DEMO,
       VITE_AI_USAGE_E2E: environment.VITE_AI_USAGE_E2E,
     }) === 'e2e';
   ```

   and use it at `hooks.server.ts:70` and as the default of
   `ssrSkillsFixtureVariant`'s second parameter. Reason: a live or demo
   process can then never honour test headers, whoever launches it; the two
   e2e configs already run in `e2e` mode, so nothing they do changes.
2. **Perf route: extract, then guard.** Move `SESSION_QUERY_PERF_PATH` and
   `handleSessionQueryPerfSnapshot` unchanged into
   `apps/web/src/lib/server/perf/session-query-perf-route.server.ts` (reason
   for the new module: the hook module registers a process shutdown listener
   and initializes observability on import, which a unit test must not
   trigger; the `perf` folder already owns these counters). Then add: on
   `DELETE`, if `!csrfRequestIsAllowed(request)` (import from
   `#lib/server/rpc/request-policy-handler.ts`), return
   `Response.json({ ok: false, error: { tag: 'CsrfRejected', message: 'The request origin could not be verified.' } }, { status: 403, headers: { 'cache-control': 'no-store', 'x-ai-usage-sveltekit': 'active' } })`.
   The route stays outside the request-policy matrix: the matrix keys one
   method per target and its frozen behaviour file is test-only history; a
   benchmark-only route does not belong there. Say so in a two-line comment on
   the module.
3. **No consolidation of the five `AI_USAGE_PERF` parsers here.** That
   belongs to plan 148 packet D3 (one typed environment reader), which runs
   after this packet; leave the five parsers untouched.
4. **Environment table in `docs/development.md`**, as a new
   `## Environment variables` section placed after
   `## Production build and start` (`docs/development.md:41`) and before
   `## Checks` (`:52`). Reason: since #114 the root README is a quick start
   that sends detail to `docs/`, and `docs/development.md` is the guide that
   documents how to run and start the app (the old README's
   `## Useful options` is now `## Options` at `docs/reports.md:37` and lists
   CLI flags only).
   Also extend the root README's pointer to that guide
   (`README.md:87`, "run modes, checks, and the test suites") to
   "run modes, environment variables, checks, and the test suites"; add no
   other README text. Two tables: "Operator settings"
   (name, what it changes, default) and "Set by tooling; do not set by hand"
   (name, who sets it). Derive the list at execution time; do not copy a list
   from this plan blindly:
   `rg -o --no-filename "AI_USAGE_[A-Z0-9_]+" apps packages tools --glob '!*.test.ts' --glob '!node_modules' | sort -u`.
   For each name, open its reader and classify it. Exclude names that are not
   environment variables (for example `AI_USAGE_SERVICE_VERSION` is a constant
   in `packages/effect-runtime/src/resource.ts:5`) and the adapter prefix
   `AI_USAGE_WEB_ADAPTER_*` (one row: "owned by `apps/web/start.mjs`; inherited
   values are deleted"). The table names variables, defaults and effects only:
   no real paths, no example values from the operator's machine.

### Files in scope

- `tools/start-production.ts`, `tools/start-production.test.ts`
- `apps/web/src/server/runtime-mode.server.ts`
- `apps/web/src/server/runtime-mode.server.test.ts` (create)
- `apps/web/src/hooks.server.ts`
- `apps/web/src/lib/server/rpc/in-process-client.server.ts`
- `apps/web/src/lib/server/perf/session-query-perf-route.server.ts` (create)
- `apps/web/src/lib/server/perf/session-query-perf-route.server.test.ts` (create)
- `docs/development.md` (shared with plan 136 packet E: whichever lands
  second updates the `AI_USAGE_ROOT_DIR` row to the CLI default then in force)
- `README.md` (the one-line pointer at `README.md:87` only)

### Steps

1. Test first in `tools/start-production.test.ts`: in the existing test that
   feeds hostile inherited names, add
   `AI_USAGE_SVELTEKIT_PRIVATE_E2E_OVERRIDES: '1'` to the inherited input and
   expect `'0'` in the output. Then add the pin in `createProductionEnvironment`.
   **Verify**: `bun test tools/start-production.test.ts` → all pass (and the
   new expectation failed before the pin).
2. Create `runtime-mode.server.test.ts` covering `privateE2eOverridesEnabled`:
   `'1'` + e2e → true; `'1'` + live → false; `'1'` + demo → false; `'0'` +
   e2e → false; unset → false. Add the function (design decision 1a/1b), use
   it in `hooks.server.ts:70` and in `ssrSkillsFixtureVariant`'s default.
   **Verify**: `cd apps/web && bun test src/server/runtime-mode.server.test.ts src/lib/server/rpc/in-process-client.server.test.ts`
   → all pass; `rg -n "AI_USAGE_SVELTEKIT_PRIVATE_E2E_OVERRIDES" apps/web/src`
   prints only `runtime-mode.server.ts` and its test.
3. Extract the perf route (design decision 2) with no behaviour change, import
   it in `hooks.server.ts`. **Verify**: `bun run --cwd apps/web test` exits 0.
4. Write `session-query-perf-route.server.test.ts`. Set
   `process.env.AI_USAGE_PERF = '1'` in a `beforeEach` and restore the previous
   value in `afterEach` (pattern: `packages/usage-engine-runtime/src/live.test.ts:161-203`).
   Cases: flag unset → `undefined` for any request; other path → `undefined`;
   `GET` → 200 JSON with `hydration` and `sqlite` keys; `POST` → 405;
   `DELETE` with `origin: http://127.0.0.1:3000` on a
   `http://127.0.0.1:3000/__ai-usage/perf/session-query` URL → 204;
   `DELETE` with `content-type: application/json` and no `origin`, `referer`
   or Fetch Metadata → 403 `CsrfRejected`; `DELETE` with
   `sec-fetch-site: same-origin` → 204. Then add the CSRF guard.
   **Verify**: before the guard, only the missing-origin refusal case fails
   (today every `DELETE` returns 204, so the two admission cases already pass
   and stay as regressions); after the guard, the whole file passes.
5. Write the `docs/development.md` section and the README pointer (design
   decision 4).
   **Verify**: every `AI_USAGE_*` name from the derivation command is either
   in the new section or explicitly excluded in your execution note with the
   reason; `rg -n "environment variables" README.md` prints the pointer line;
   `bun run check` exits 0.
6. **Verify**: `bun run verify` exits 0; `bun run test:e2e` exits 0 (the dev
   suites that use the overrides still pass); then
   `bun run build && cd apps/web && bun run benchmark:session-scroll` exits 0
   (the only client of the perf route still gets its 204).

### Done criteria

- [ ] `bun test tools/start-production.test.ts` passes with the pinned `'0'`.
- [ ] `rg -n "AI_USAGE_SVELTEKIT_PRIVATE_E2E_OVERRIDES" apps/web/src --glob '!*.test.ts'` prints exactly one line, in `runtime-mode.server.ts`.
- [ ] `rg -n "__ai-usage/perf" apps/web/src --glob '!*.test.ts'` prints only `session-query-perf-route.server.ts`.
- [ ] `bun run verify`, `bun run test:e2e` and `bun run --cwd apps/web benchmark:session-scroll` exit 0.
- [ ] `docs/development.md` has an `## Environment variables` section listing every operator setting, and the root `README.md` pointer to that guide mentions it.

### STOP conditions

- A dev e2e spec relies on an override while the server runs in `live` or
  `demo` mode (it would start failing after step 2): report the spec.
- Any other process or script besides the session-scroll benchmark calls the
  perf route without the listener `Origin` (search `__ai-usage/perf` in
  `tools/` and `apps/web/e2e/` first).
- An environment variable's meaning cannot be determined from its reader:
  list it in the note as "unclassified" rather than guessing its effect.

---

## Packet D: Record the trust-model decision

### Current state

- What the web listener checks on every request (trusted-local hook,
  `apps/web/src/server/trusted-local-hook.server.ts:4-12`, applied by
  `hooks.server.ts:130` to every non-subrequest; repeated by
  `enforceRequestPolicy` for `/rpc` and `/api/*`): `Host` is a loopback name
  (`127.0.0.1`, `[::1]`, `localhost`, any port); `Sec-Fetch-Site`, when
  present, is `same-origin` or `none`; `X-Forwarded-Proto`, when present,
  matches; `Origin`, when present, matches `Host`. A request with none of these
  headers passes (`local-request-trust.server.ts:45-48`). Mutations
  additionally need `csrfRequestIsAllowed` (Packet B).
- These checks stop browsers on other sites (cross-site Fetch Metadata, DNS
  rebinding through `Host`) but not a local non-browser process: it can omit
  `Origin` for reads and send `Origin: http://127.0.0.1:<PORT>` for mutations.
- The listener binds `127.0.0.1` (`apps/web/start.mjs:3`, `:52`). The web
  process holds the engine bearer token: it loads the owner-only rendezvous
  file (`apps/web/src/server/usage-engine-control.server.ts:10`). So any
  process that can open a TCP connection to `127.0.0.1:<PORT>`, of any OS user,
  can read every report and perform every UI mutation, including starting
  delegation and review workers, which run as the operator outside any
  sandbox the caller may be in. The engine token only protects the control
  plane from processes that cannot reach the web listener.
- Static assets are served before any hook (Packet A, current state).
- No document states this. `SECURITY.md:7-9` points to `docs/architecture.md`
  for "supported behavior and trust boundaries"; `docs/architecture.md`
  describes the control-plane authentication (lines 174-180) and "Production
  listeners bind only to numeric loopback" (line 760) but says nothing about
  who may call the web listener. ADR 0010 (superseded) called the product "a
  trusted local Bun application" without defining who is trusted.
- A per-start secret has helpers already: `packages/report-core/src/auth.ts`
  exports `safeTokenEqual` (no consumer today, K27, owned by plan 144).

### Operator decisions

**OD-1: Who may call the web listener?**

- **Option 1 (recommended): every process on this machine is trusted.**
  Write it down; change no code. Steps: one ADR (next free number), title
  `The web listener trusts every local process`, stating the scope above in
  plain words, including the two consequences an operator might not expect:
  other OS users on the same machine, and sandboxed agents whose sandbox
  permits loopback TCP while denying `$HOME/.config/ai-usage`, gain full web
  access and can launch unsandboxed workers. Add a "Web listener" paragraph to
  `docs/architecture.md` next to the control-plane section and one sentence to
  `SECURITY.md` ("The web app authenticates no local caller; see …"). Rename
  the Packet B trust test to cite the ADR. Effort S. Reason for recommending
  it: the product is single-operator and local-only; a same-user process can
  already read the rendezvous token and the usage store directly, so a web
  secret only protects against other OS users and loopback-capable sandboxes,
  at the cost of a bootstrap step on every client (browser, smoke, e2e,
  benchmarks). Revisit when the app runs on a shared or multi-user host, or
  when the operator routinely runs sandboxed agents that are allowed loopback
  TCP.
- **Option 2: a per-start launch secret.** At start the web process creates a
  256-bit random secret, writes it to an owner-only (0600) file in the engine
  state directory, and prints `http://127.0.0.1:<PORT>/?launch=<secret>` once.
  A bootstrap path exchanges a valid `launch` value for an
  `HttpOnly; SameSite=Strict; Path=/` cookie and redirects to the same URL
  without the query. Every non-static request (pages, `/rpc/*`, `/api/*`, the
  perf route) without a valid cookie gets 401, compared with
  `safeTokenEqual`. Consequences to accept: bookmarks need the launch URL
  after each restart; `localhost` and `127.0.0.1` tabs hold separate cookies;
  `apps/web/e2e/production-server.ts`, `tools/check-web-production-start.ts`,
  `tools/measure-usage-runtime-io.ts`, the session-scroll benchmark and the
  dev Playwright configs must obtain the cookie; static assets stay open.
  Effort L, needs its own interface proposal (secret lifetime, file location,
  dev-mode behaviour) approved by the operator before code, and its own ADR
  amending ADR 0072's origin contract section. If chosen, write it as a new
  plan rather than growing this packet.
- **Option 3: secret on mutations only.** Same bootstrap as option 2, cookie
  required only on `csrf: 'required'` policies and the perf `DELETE`. Reads
  stay open to local processes. Protects worker launches and writes, not
  report privacy; saves little over option 2 because the bootstrap is the
  costly part.

What each option changes in this plan: option 1 runs the steps below.
Options 2 and 3 run step 1 only (an ADR recording the choice and stating the
current exposure until the follow-up plan lands), and the executor drafts the
follow-up plan's scope in the execution note.

Consistency with plan 144: its packet B keeps `safeTokenEqual`
(`packages/report-core/src/auth.ts`) while OD-1 is unanswered or when option
2 or 3 is chosen. When recording the answer, say in the execution note which
case applies, so the plan 144 executor can read it.

### Files in scope (option 1)

- `docs/adr/NNNN-web-listener-trusts-every-local-process.md` (create)
- `docs/adr/README.md` (one row)
- `docs/architecture.md` (one paragraph after the "Control plane" section)
- `SECURITY.md` (one sentence)
- `apps/web/src/server/local-request-trust.server.test.ts` (test name only)

### Steps (option 1)

1. Write the ADR (Context: the checks and their limits as listed above;
   Decision; Consequences, including the two unexpected ones; Rejected
   alternative: option 2 with its costs; Revisit triggers; Evidence: the
   Packet B tests and `bun run test:web-production`). Add its index row.
2. Add the architecture paragraph and the `SECURITY.md` sentence, both linking
   the ADR by relative path.
3. Rename the "no Origin, no Fetch Metadata is accepted" test from Packet B to
   cite the ADR number.
   **Verify**: `bun run check` exits 0;
   `cd apps/web && bun test src/server/local-request-trust.server.test.ts`
   passes; every relative link you added resolves
   (`ls docs/adr/NNNN-*.md` from the linking file's directory).

### Done criteria

- [ ] The operator's answer to OD-1 is quoted in the execution note.
- [ ] The ADR exists and is indexed. Option 1 only: `SECURITY.md` and `docs/architecture.md` link it. Options 2 and 3: the execution note holds the scope of the follow-up plan.
- [ ] `git diff --stat` shows only the files in scope.

### STOP conditions

- The operator has not answered OD-1.
- The operator picks option 2 or 3 and asks for code in this plan: report
  that it needs its own plan and interface approval.

---

## Findings re-checked and dropped

- **K28, "parsed in five places"**: confirmed, not fixed here. The five
  parsers are `packages/report-data/src/perf.ts:6`,
  `packages/local-collectors/src/perf.ts:6`,
  `packages/usage-store/src/session-query-perf.ts:49`,
  `apps/web/src/server/report-payload.server.ts:23` and
  `apps/web/src/lib/server/perf/report-hydration-perf.ts:40`, all the same
  `=== '1' || === 'true'` expression. The report-data/local-collectors copy is
  forced by the package boundary (`tools/check-package-boundaries.ts:90-92`:
  report-data must not import local-collectors), and `report-core` reads no
  environment today. A shared reader would be one more cross-package export
  for a one-line expression. Owner: plan 148 packet D3 (one typed environment
  reader, after this plan's Packet C). This plan fixes the security half of
  K28 (route guard, production pin) and the documentation.
- **SEC-02, `sec-fetch-site: none` on a POST** (raised in the test report):
  not a hole. The trust check accepts it (`local-request-trust.server.ts:35`)
  but `csrfRequestIsAllowed` refuses every value except `same-origin` for
  mutations (`request-policy-handler.ts:88-91`). Packet B pins it.
- **Header hardening beyond nosniff and referrer policy** (`x-frame-options`,
  COOP, CORP, HSTS): not worth doing. Framing is covered by
  `frame-ancestors 'none'`; the listener is plain HTTP on loopback, so HSTS
  does not apply; cross-site subresource reads are already refused by the
  trust check's Fetch Metadata rule.

## Test plan (all packets)

- B: `apps/web/src/lib/server/rpc/request-policy-handler.test.ts` (new, table
  driven), `apps/web/src/server/local-request-trust.server.test.ts` (3 cases).
- A: `apps/web/src/server/response-security-headers.server.test.ts` (new),
  `tools/check-web-production-start.test.ts` (new cases), the production smoke,
  and the browser suites as the CSP-violation guard (production suite for the
  real nonce policy; dev and demo suites for the Vite-served pages).
- C: `tools/start-production.test.ts` (one expectation),
  `apps/web/src/server/runtime-mode.server.test.ts` (new),
  `apps/web/src/lib/server/perf/session-query-perf-route.server.test.ts` (new),
  the dev browser suite and the session-scroll benchmark as regressions.
- Every test asserts through a function, a `Handle`, an HTTP response or a
  browser; none reads a source file. No `.only` or `.skip`.

## Done criteria (program)

- [ ] Packet status table rows are DONE, except D which may be DONE with
      option 1 or DONE with "follow-up plan required" for options 2/3.
- [ ] `bun run verify` exits 0.
- [ ] `bun run test:web-production`, `bun run test:e2e`,
      `bun run test:e2e-production` and `bun run test:e2e-demo` exit 0.
- [ ] `git status` shows no file outside the packets' scopes.

## Maintenance notes

- Adding a page that loads anything from another origin (a font, an image, an
  embedded viewer) requires amending the CSP ADR and the directive list; the
  browser suites will fail on the violation before review does.
- A new hand-written inline `<script>` needs `nonce="%sveltekit.nonce%"`; a
  new inline `style` attribute needs nothing.
- A new non-RPC endpoint must either join `explicitHttpRequestPolicies` (and
  the frozen behaviour file, deliberately) or, like the perf route, apply
  `csrfRequestIsAllowed` to its state-changing methods with a test.
- If Kit changes how it nonces streamed SSR chunks, the production browser
  suite is where it shows; do not respond by adding `'unsafe-inline'` to
  `script-src`.
- Reviewers: check the `sequence(...)` order in `hooks.server.ts` (security
  headers must stay outside the trust check), that no directive gained
  `unsafe-eval` or `strict-dynamic`, and that the environment table in
  `docs/development.md`
  contains no real path.
- Deferred: the typed environment reader (plan 148 packet D3); a per-start launch
  secret (a new plan, only if OD-1 picks option 2 or 3).
