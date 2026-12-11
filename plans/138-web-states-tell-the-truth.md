# Plan 138: Make Web States Tell the Truth — Freshness, Failures and Retry

> **Executor instructions**: This plan is a program of ten packets (A–J). Run
> one packet at a time, in the order and with the parallelism given in
> "Packet status". Each packet lists its own files, steps, tests, commands and
> done criteria and can be reviewed alone. Run every verification command and
> confirm the expected result before moving on. If anything in a packet's STOP
> list or the global "STOP conditions" occurs, stop and report; do not
> improvise. When done, update this plan's status row in `plans/README.md`,
> unless a reviewer dispatched you and told you they maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat bd020477..HEAD -- apps/web/src/lib/query apps/web/src/lib/features/report apps/web/src/lib/features/sources apps/web/src/lib/features/shell apps/web/src/lib/foundation/source-control-client.ts apps/web/src/lib/features/skills/shell apps/web/src/lib/features/skills/observations apps/web/src/lib/features/sync/sync-root.svelte apps/web/src/lib/features/delegation apps/web/src/lib/features/campaigns/campaign-replay.svelte apps/web/src/lib/features/campaigns/campaigns-load.ts apps/web/src/lib/features/campaigns/campaigns-page.svelte apps/web/src/lib/features/observatory apps/web/src/lib/features/work apps/web/src/lib/features/sessions/table/session-table.svelte apps/web/src/server/report-payload.server.ts apps/web/src/server/delegation.server.ts apps/web/src/routes apps/web/src/app.d.ts packages/web-contract/src/report.ts packages/report-data/src/provider-quota-history.ts packages/report-data/src/index.ts packages/report-core/src/provider-status.ts apps/cli/src/usage-read-model.ts docs/adr/0076-browser-boundary-orpc-contract-and-tanstack-query.md`
> If a file a packet touches changed since this plan was written, compare that
> packet's "Current state" excerpts against the live code first. A mismatch in
> a cited excerpt is a STOP for that packet only.

> **Note 2026-12-05 (#111).** PR #111 merged to `main` as `7fb0a9f1`, after
> this plan was written and before it was executed. It changed
> `features/shell/error-route-owner.svelte` and
> `features/shell/error-shell.svelte`; this known change is not a STOP for
> packet B.
> - The generic "Report data could not be loaded." is gone.
>   `error-shell.svelte` has no default message, and the owner passes
>   `routeErrorMessage(page.status, page.error)` from
>   `features/shell/report-render-error.ts`. That function shows the error's
>   own message, or a sentence that points to the server output when SvelteKit
>   kept the cause back (`'Internal Error'`). So the SSR bullet of packet B's
>   "Current state" no longer holds: the route already shows `cause.message`.
> - In B6, keep the `app.d.ts` and `+layout.server.ts` changes, but do not
>   apply the `error-route-owner.svelte` expression. It would pass `undefined`
>   for every error without a `reason` and leave the message empty. The
>   message B3 builds reaches the page through `routeErrorMessage`, and
>   `error-shell.svelte` already accepts it.
> - #111 also updated the matching text in `apps/web/e2e/dashboard.spec.ts`
>   and `apps/web/e2e/svelte-shell.spec.ts`.
> - `features/shell/prefetch-errors.ts` now exports `NETWORK_FAILURE_PATTERN`
>   (one added doc line), so packet G's `:30` is now `:31`; `:3` holds.
> - In `features/work/work-thread-model.ts` (the `localMarkerKey` key, and
>   `urlText` bounding URL inputs) no packet here cites what changed.

## Status

- **Priority**: P2
- **Effort**: L overall (A, C, D, E, F, G: S each · B, H, I: M each · J: L)
- **Risk**: MED. B changes the report bootstrap error contract and every
  consumer of the bootstrap query; J replaces the destination the default
  browser suite renders. The other packets are local.
- **Depends on**: execution order is 138 packets A–G first, then plan 137,
  then packets E4, H and K of this plan. K also needs plan 142 packet A.
  I needs operator decision 1, K operator decision 2. J runs after plan 134
  packet C (which edits `synthetic-report-destination.svelte`, the file J
  deletes) and after A, B, E.
- **Category**: bug (A–F), tech-debt and architecture (G–J)
- **Planned at**: commit `bd020477`, 2026-12-03
- **Origin**: two-pass audit of 2026-12-03 (read-only, main at bd020477)

## Why this matters

The web app is the operator's view of their local usage, and several of its
states claim more than the code knows. The header says "Up to date" with zero
enabled sources. The quota rail never refreshes, so an open tab says "Live
quota" for hours. One failed report read is cached as immutable data, so
Retry answers from the cache without calling the server. A failed background
refresh replaces a good report with "Report payload unavailable" and no
Retry, and a missing store, a too-new schema and a corrupt store all read the
same. A refused source command leaves the "Enabled" checkbox flipped, and a
closed event stream is never reopened. After this plan, every state on these
surfaces is backed by evidence, every failure keeps the last good data and
offers a Retry that reaches the server, and the browser's server state goes
through TanStack Query as ADR 0076 already requires.

## Findings covered

| Label | Statement | Resolved by | Audit verification / what this plan confirmed |
|---|---|---|---|
| P10 | Claims made on empty evidence, and a cached failure | A, B, C | re-read; confirmed item by item below (its fourth item, "ready to close" with zero links, is K30 item 4, owned by plan 137) |
| K30 item 1 | "Up to date" is the fall-through of the summary | C | re-read; confirmed `source-control-summary-model.ts:138-144` |
| K30 item 2 | Quota rail has no interval, no focus refresh, no invalidation | C | re-read; confirmed `query/options/quota.ts:33-40`, `policies.ts:109-116`, age computed against the response time at `provider-quota-query-rail.svelte:37-40` |
| K30 item 3 | Report bootstrap failure reason erased | B | re-read; confirmed `server/report-payload.server.ts:56-58`, `:78-80` |
| NUM-13 | Failed focused report read cached as immutable data; Retry does not call the server | A | not reproduced; mechanism confirmed in code and in `query-core` 5.104.5 `query()` (`queryClient.js:406-413`) |
| NUM-14 | Navigation failure flags never cleared | E | re-read; confirmed `report-destination-owner.svelte:59`, `:137-139`, `:210-212`; `app-navigation.svelte:220`, `:250-252`, `:495-497` |
| K31 | "Enabled" checkbox stays flipped after a refused command | D | not reproduced; confirmed `source-actions.svelte:32-49` ignores `execute`'s `false` |
| K32 | EventSource never reopened after a close | D | re-read; confirmed `source-control-client.ts:132-170` |
| K37 | No Retry on Skills, Sync fleet, Delegation, campaign replay; background refresh replaces a good report with the error screen; Sources shows "Connecting…" under a terminal mismatch | B (refresh), D (Sources), E (Retry) | re-read; campaign replay corrected: it already retries thrown errors (`campaign-replay.svelte:207-209`); only the `history-unavailable` answer lacks Retry |
| K38 | Empty-state wording on Sessions/Analysis; Skills sentence over zero invocation rows | F | re-read; confirmed `session-table.svelte:492`, `breakdown/model.ts:236-237`, `skill-observations.svelte:416-420` |
| K41 | Hand-rolled `busy` flags instead of `createMutation` | H | re-read; confirmed `createMutation` in 4 files only; ADR 0076 line 102 says "Mutations use Query mutation observers" |
| ARCH-04 | One report destination on two adapters | J | re-read; confirmed `report-destination-owner.svelte:214-246`, `playwright.config.ts` e2e mode |
| ARCH-05 | One read of the current quota heads | I | re-read; confirmed 5 read-side pairings outside the engine and the copied flattening (`apps/cli/src/usage-read-model.ts:337-355` vs `packages/report-data/src/provider-quota-history.ts:81-100`) |
| NUM-15 item 3 | A session's URL identity hashes fields that change, so an open detail loses its session when a newer revision is applied | K | read, not reproduced; confirmed `sessionRowIdentity` hashes `activeDate`/`date`, `model`, `models`, `project`, `sessionLabel` (`packages/report-core/src/session-query.ts:1062-1078`). Corrected: the detail does not close at the publication itself (an open detail preserves its revision, `report-tab-target.ts:43-51`); it turns into "This session is not part of the current report revision" (`live-report-destination.svelte:925-931`) after Apply, a reload or a bookmark |
| TOOL-07 | Leave the deprecated TanStack Query imperative API | G | re-read; confirmed 6 `fetchQuery`/`fetchInfiniteQuery` call sites and 1 `isCancelledError` in production; 102 calls in 21 test files |

## Packet status

| Packet | What | Effort | Runs after | Status |
|---|---|---|---|---|
| A | Focused report reads fail as errors, never as cached values | S | — | MERGED to main as #142 (`7f0918ea`, 2026-12-07) |
| B | The report bootstrap carries its reason, keeps the last good report, offers Retry | M | A | MERGED to main as #142 (`7f0918ea`, 2026-12-07) |
| C | "Up to date" needs evidence; the quota rail refreshes | S | — | MERGED to main as #142 (`7f0918ea`, 2026-12-07) |
| D | Source control: reopen the stream, say "Incompatible", reassert the checkbox | S | — | MERGED to main as #142 (`7f0918ea`, 2026-12-07) |
| E | Clear navigation failures; Retry on Skills, Sync, Delegation, campaign replay (E1–E3) | S | B | MERGED to main (Retry on Skills, Sync and campaign replay) as #142 (`7f0918ea`, 2026-12-07), (step E5) as #155 (`d4f30d66`, 2026-12-07), (the Delegation Retry of step E2) as #173 (`d643297b`, 2026-12-07) and (the focus a Work read failure's Retry held) as #220 (`cac26919`, 2026-12-10); a follow-up of the retry reviews, the unavailable region that states only what it knows, as #188 (`5a1651ee`, 2026-12-07) |
| E4 | Retry on the Work pages | S | 138 A–G, then plan 137 | MERGED to main (the Work part, with plan 137 D1) as #155 (`d4f30d66`, 2026-12-07) and (the Delegation jobs read) as #180 (`e9fb5db5`, 2026-12-07) |
| F | Empty states say why they are empty | S | — | MERGED to main as #142 (`7f0918ea`, 2026-12-07) |
| G | Leave the deprecated TanStack Query API | S | B | MERGED to main as #142 (`7f0918ea`, 2026-12-07) |
| H | Commands go through Query mutations | M | 138 A–G, then plan 137 | MERGED to main (non-Work half) as #155 (`d4f30d66`, 2026-12-07) and (Work half) as #167 (`a4dc942d`, 2026-12-07) |
| I | One read of the current quota heads | M | operator decision 1 | MERGED to main as #142 (`7f0918ea`, 2026-12-07) |
| J | One report destination over two adapters | L | A, B, E, plan 134 packet C | NOT MERGED: stopped at step J0; it becomes a plan of its own, not yet written (recorded with #142 in `plans/README.md`) |
| K | An open session detail follows its session into a newer revision | M | 138 A–G, then plan 137; plan 142 packet A; operator decision 2; before J | MERGED to main as #155 (`d4f30d66`, 2026-12-07) |

Parallelism and shared files:

- A then B: both edit `apps/web/src/lib/query/options/report.ts` and
  `apps/web/src/lib/query/options/report-destination.ts`.
- B before E and G: B edits `report-destination-owner.svelte` (E edits it
  too) and `apps/web/src/lib/query/work-prefetch.ts` (G edits it too).
- C, D, F may run in parallel with anything; they share no file with A, B, E,
  G. C and I both reach the quota rail: C edits `query/options/quota.ts`, I
  edits `features/shell/provider-quota-rail.ts`. Run them in either order.
- Order across plans: 138 packets A–G first, then plan 137, then packets E4,
  H and K. H and E4 edit Work files that plan 137 also edits
  (`features/work/**`).
- J is last: it rewrites the composition every earlier report packet touches.

## Global current state and constraints

- Browser boundary (ADR 0076, read
  `docs/adr/0076-browser-boundary-orpc-contract-and-tanstack-query.md:76-104`):
  browser code imports only the oRPC contract (`@ai-usage/web-contract`) and
  report-core, never `*.server.*`. TanStack Query "owns remote results,
  status, errors, freshness, cancellation, deduplication, retained data,
  invalidation, mutations, hydration and collection". Freshness comes from the
  six named policies in `apps/web/src/lib/query/policies.ts`; a component
  never sets its own stale time or interval. "The report destination is one
  composite Query result … with one typed expiry retry and the last complete
  value retained on a failed refresh."
- Two planes (ADR 0009): web reads the usage store through read-only
  `query_only` connections; this plan adds no write path and changes no store
  schema. The control plane carries no report data.
- Accessibility is a hard gate (ADR 0013): every new status line or Retry
  button is keyboard reachable, uses the existing `aria-live="polite"`
  patterns, and the axe run in `apps/web/e2e/accessibility.spec.ts` stays
  green.
- Privacy: failure text shown in the browser is a fixed sentence chosen by a
  closed reason token. Never forward an error `message` from the store or the
  engine: `UsageStoreError` messages carry the database path.
- Biome caps cognitive complexity at 20 and non-test files at 1,000 lines.
  `live-report-destination.svelte` is 972 lines and `app-navigation.svelte`
  623: put new logic in `.ts` modules next to them, never grow the Svelte
  file past the cap, and never add a `legacy, plan 127` suppression.
- Default browser suite: `apps/web/playwright.config.ts` sets
  `VITE_AI_USAGE_E2E=1`, so `bun run test:e2e` renders
  `synthetic-report-destination.svelte`, not the live destination. Packets A
  and B change only the live path: their proof is the Query and server seams
  in unit tests, not the default browser suite (packet J changes that).
- Tooling pitfalls: inside `.claude/worktrees/*`, `bun run check` inspects 0
  files and still exits 0, so run gates from the main checkout or a worktree
  outside `.claude/`. The Playwright stack uses fixed ports shared by every
  worktree: never run two e2e commands at once on this machine. Agent shells
  may lack `node`; the repo expects Bun. If Playwright cannot find a
  Chromium, STOP and report; do not install browsers.

## Commands

| Purpose | Command (from the repository root unless stated) | Expected |
|---|---|---|
| Prepare web tests once per session | `cd apps/web && bun --filter @ai-usage/design-system build && bun run dev:prepare` | exit 0 |
| One web test file | `cd apps/web && bun test src/lib/query/options/report.test.ts` (after the prepare line) | all pass |
| All web unit tests | `bun run --cwd apps/web test` | all pass |
| One report-data test | `cd packages/report-data && bun test src/provider-quota-history.test.ts` | all pass |
| One report-core test | `cd packages/report-core && bun test src/provider-status.test.ts` | all pass |
| One web-contract test | `cd packages/web-contract && bun test src/report.test.ts` | all pass |
| One CLI test | `cd apps/cli && bun test src/usage-read-model.test.ts` | all pass |
| Format and autofix | `bun x ultracite fix` | exit 0 |
| Static checks | `bun run check` | exit 0 |
| Lint and boundaries | `bun run lint` | exit 0 |
| Types | `bun run typecheck` | exit 0 |
| All unit tests | `bun run test` | exit 0 |
| Build | `bun run build` | exit 0 |
| Broad gate | `bun run verify` | exit 0 |
| Default browser suite | `bun run test:e2e` | all pass |
| One browser spec | `cd apps/web && bun --bun playwright test e2e/sources.spec.ts` (after the prepare line) | all pass |
| Production browser suite | `bun run test:e2e-production` | all pass |
| Bundle guard (after build) | `bun run test:web-bundle` | all pass |
| Client manifest (after build) | `bun run test:web-client-manifest` | exit 0 |

If a test file named in a packet does not exist yet, create it next to the
module it tests, in the style of the named model file.

## Git workflow

- One branch per packet, from up-to-date `main`: `fix/web-report-read-errors`
  (A), `fix/web-report-bootstrap-reason` (B), `fix/web-freshness-evidence`
  (C), `fix/web-source-control-recovery` (D), `fix/web-retry-and-navigation-failures`
  (E), `fix/web-empty-state-wording` (F), `refactor/web-query-imperative-api`
  (G), `refactor/web-commands-through-mutations` (H),
  `refactor/report-data-current-quota-heads` (I),
  `refactor/web-one-report-destination` (J).
- Conventional commits in the style of the log, for example
  `fix(web): throw typed errors from focused report reads so Retry reaches the server`.
- Stage explicit paths only; never `git add -A` (parallel sessions share the
  worktree). Run `bun x ultracite fix` before committing. Commit only if the
  operator asked; never push or open a pull request. No AI or agent
  attribution in any commit, branch or file.

## Operator decisions

1. **Quota rail freshness rule (packet I, step I0).** Today the rail ages
   only `live-api` heads (`providerStatusWithFreshness`,
   `packages/report-core/src/provider-status.ts:584-598`), while the CLI
   current feed also ages `local-history` (session-log) heads
   (`providerStatusWithFeedFreshness`, `:600-620`). The comment at `:609-611`
   says "Historical report presentation deliberately keeps its older rule".
   The rail is a current readout, so a session-log head from three hours ago
   is drawn as "Live quota".
   - (a) **Recommended**: the rail uses the feed rule. A session-log head
     older than 15 minutes reads "Last reading is out of date", like the CLI.
     Step I3 switches `toRailEntry` to `providerStatusWithFeedFreshness`.
   - (b) Keep the historical rule on the rail. Step I3 is skipped; I1, I2 and
     I4 still remove the duplicated reads, and a sentence is added to the
     comment at `provider-status.ts:609-611` naming the rail as historical.
   Packet I does not start until the operator has chosen.
2. **How an open session survives a newer revision (packet K, step K0).**
   `rowId` hashes mutable fields (`session-query.ts:1062-1078`), and plan 155
   packet B changes `rowId` on purpose for retitled rows.
   - (a) **Recommended**: keep the identity function. The lookup gains an
     optional fallback by stable source identity, and the web re-resolves the
     open detail after Apply, then replaces its URL with the new `rowId`.
     Reload or a bookmark of a row whose identity changed still reads
     "missing" (the URL carries only `rowId`), now with the reason stated.
     Plan 142's frozen identities stay valid.
   - (b) Drop the mutable fields from `sessionRowIdentity`. It also fixes
     reload and bookmarks, but changes every stored and linked `rowId`, the
     sort tiebreak and lookup key, plan 142's frozen values, and conflicts
     with plan 155 packet B. Not planned here; it would need its own plan.
   Packet K does not start until the operator has chosen (a).

## Design decisions (binding on the executor)

1. **Read failures are thrown, never cached as data (A, B).** A `queryFn`
   that receives a failed server result throws the typed error the feature
   already defines (`FocusedReportRevisionExpiredError`,
   `ReportReadUnavailableError`, `ReportBootstrapUnavailableError`). Query
   then keeps the last good data, exposes `error`, and refetches on the next
   `query()` or `refetch()`. The precedent is
   `apps/web/src/lib/features/observatory/observatory-query.ts:34-38` (throws) and
   `apps/web/src/lib/query/options/session-window.ts:193-196`. Reason: this is
   what ADR 0076's "last complete value retained on a failed refresh" needs,
   and it removes every `data.ok === false` branch from components.
2. **The cached value of an exact focused read is the validated `data`**, not
   the `{ ok, data, revision, requestFingerprint }` envelope. Validation
   (identity and fingerprint checks) moves into the `queryFn`. Reason: the
   observatory already caches unwrapped data under the same key family
   (`reportBreakdownKey`, `observatory-query.ts:26`); one shape per key.
3. **One closed reason vocabulary for an unavailable report (B)**, declared in
   `packages/web-contract/src/report.ts` and carried as a required `reason`
   field on the `RevisionUnavailable` error:
   `'no-store' | 'no-publication' | 'store-newer' | 'store-older' | 'store-corrupt' | 'store-busy' | 'read-failed'`.
   Mapping from `usageStoreErrorReasonFrom(cause)` (`packages/usage-store/src/errors.ts:28-33`):
   `store-missing → no-store`, `revision-unavailable → no-publication`,
   `schema-too-new → store-newer`, `schema-too-old → store-older`,
   `corrupt → store-corrupt`, `busy → store-busy`, anything else and
   non-store errors → `read-failed`. The sentence shown for each token lives
   in one function, `reportUnavailableCopy(reason)`, in
   `apps/web/src/lib/features/report/core/report-errors.ts`:
   - `no-store`: "No usage store exists yet. The report appears after the usage engine has collected once."
   - `no-publication`: "The usage engine has not published a report yet. It appears after the first collection finishes."
   - `store-newer`: "The usage store was written by a newer version of ai-usage. Update this checkout, then restart."
   - `store-older`: "The usage store needs an upgrade. Back up the store first (there is no downgrade path), then restart the usage engine; see docs/local-store-upgrade.md."
     (`docs/local-store-upgrade.md:500-503` requires a backup before the
     engine restart that migrates the store.)
   - `store-corrupt`: "The usage store could not be read safely."
   - `store-busy`: "The usage store is busy. Retry in a moment."
   - `read-failed`: "Report data is temporarily unavailable."
   The wording is reversible; the vocabulary is the contract.
4. **The quota rail reuses `collection-facts-swr`** (one-minute polling, focus
   and mount revalidation, `policies.ts:92-100`) instead of a seventh policy.
   Quota heads are collection-written facts outside the served revision, the
   exact case that policy describes. ADR 0076's policy bullet is amended in
   the same commit. No ticking clock is added: with one-minute polling the
   rail's `now` (the response's `generatedAt`) is at most one minute old, and
   `refetchIntervalInBackground` stays at its default `false`.
5. **"Up to date" requires positive evidence (C)**: at least one enabled
   session source (`sourcesInGroup(sources, 'sessions')` from
   `features/sources/model.ts`) with `availability === 'detected'` and
   `lastOutcome` `'success'` or `'warning'`. The in-memory publication outcome
   is deliberately not part of the evidence: the engine starts with
   `initialPublicationOrder: 'externally-published'`
   (`packages/usage-engine-runtime/src/live.ts:141`), so after a restart with
   no new data `publication.lastOutcome` stays `'not-run'` and `revision` is
   absent (`source-control-state.ts:258-268`, set only at `:722-755`) while a
   good revision is still served. A failed publication is already reported by
   the earlier "Update failed" branch, and a missing served revision is
   reported by the report itself (packet B's `no-publication`). Two new
   phases precede the fall-through: `'inactive'` (no enabled source, or no
   enabled session source has detected input) and `'waiting'` (otherwise
   unproven). The summary model must not import `first-run.ts`: that module
   is deliberately kept out of the initial client closure
   (`first-run.ts:4-8`).
6. **The event stream reopens with a bounded backoff (D)**: 5 s, doubling, at
   most 60 s, reset to 5 s on the first snapshot; plus an immediate reopen
   when the document becomes visible. A native `EventSource` that reports
   `readyState === 2` (CLOSED) in `onerror` is treated like a protocol close.
   Timers and visibility are injected through `SourceControlClientOptions` so
   the unit test needs no real clock.
7. **No new shared notice component.** Plan 139 owns the notice
   implementations (K36). E reuses `UnavailableRegion`
   (`features/shell/unavailable-region.svelte`) for Retry and keeps each
   page's existing status markup.
8. **Mutations (H)**: every oRPC command issued from Work and Delegation
   components goes through `createMutation` (or a `MutationObserver` inside a
   `.svelte.ts` state module). `pending` is the mutation's `isPending`; the
   command ID is part of the mutation variables, so a retry after an uncertain
   response re-sends the same ID exactly as today. Excluded, with the reason
   recorded in the commit message: `features/sync/manual-transfer.svelte`
   (explicit HTTP file endpoints, which ADR 0076 keeps outside oRPC,
   `0076:70-74`).
9. **Quota heads (I)** extend the existing report-data subpath
   `@ai-usage/report-data/provider-quota-history`
   (`packages/report-data/package.json:10`); no new package export. Engine
   call sites in `packages/usage-engine-runtime` are out of scope (plans 131,
   132 and 145 own those files).
10. **One destination (J)**: the live destination becomes the only one; demo
    and e2e pass in-memory implementations of `ReportClient` and
    `SessionClientAdapter`, built from report-core projections, behind
    SvelteKit's compile-time `dev` so a production build carries no fixture.

## Findings re-checked and dropped

- K37 "no Retry on campaign replay", as stated: `campaign-replay.svelte:207-209`
  already offers "Retry native events" for a thrown error. Only the
  `history-unavailable` answer (`:210-211`) lacks it; E covers that case only.
- K38 "name the active period" (audit suggestion): no range formatter exists
  in `apps/web/src` or report-core (searched `export const *Range*Label`).
  Naming the period is wayfinding copy; left to plan 139.
- `apps/web/src/server/provider-quota-rail.server.ts` and the web read model's
  `readLatestProviderQuota` (`usage-read-model.server.ts:187-199`) have no
  production caller (only tests). Deleting them is plan 144 (DEBT-01). If they
  still exist when I runs, I switches `readLatestProviderQuota` like the other
  callers; it does not delete them.
- Work RPC failures in two channels (DEBT-02) and a Work thread with zero
  links reading "ready to close" (K30 item 4) are plan 137's.

---

## Packet A — Focused report reads fail as errors, never as cached values

### Current state

- `apps/web/src/lib/query/options/report.ts:83-123` — the three exact reads
  return the server envelope as data under `immutableRevision`
  (`staleTime: Infinity`, `policies.ts:117-124`):
  ```ts
  // report.ts:103-108
  return queryOptions({
    ...webQueryPolicies.immutableRevision,
    enabled: execution.browser,
    queryFn: async ({ signal }) => await client.getFocusedReportOverview(parsed, { signal }),
    queryKey: reportOverviewKey(parsed),
  });
  ```
- `apps/web/src/server/revision-query-runner.server.ts:175-181` — any read
  error becomes a returned `{ ok: false, failure: 'query-failed' | 'revision-expired' }`.
- `apps/web/src/lib/query/options/report-destination.ts:72-94` —
  `requireOverview` throws only after the envelope is cached;
  `:119-121`, `:152-154` read the overview and breakdown through
  `queryClient.query(...)`, which returns cached non-stale data without a call
  (`node_modules/@tanstack/query-core/build/modern/queryClient.js:406-413`).
- `apps/web/src/lib/features/report/composition/report-destination.ts:117-142`
  — `resultError` (a second copy of the one at `report-destination.ts:72-75`
  in `query/options`) and `requireFocusedBreakdown`.
- `apps/web/src/lib/features/report/composition/live-report-destination.svelte:703-705`
  — `fetchReportBreakdown` then `requireFocusedBreakdown`.
- `apps/web/src/lib/query/report-region-recovery.ts:18-43` — region Retry
  resets the keys of the visible commit, not of a failed newer request.

Consequence: one failed overview read at revision R pins the failure for that
request until a new revision is published or the entry is collected
(10 minutes without observers). Retry refetches the destination, which reads
the cached failure again.

### Files in scope

- `apps/web/src/lib/query/options/report.ts`
- `apps/web/src/lib/query/options/report-destination.ts`
- `apps/web/src/lib/features/report/composition/report-destination.ts`
- `apps/web/src/lib/features/report/composition/live-report-destination.svelte` (lines 700-710 only)
- `apps/web/src/lib/features/observatory/observatory-query.ts` (lines 34-38 only)
- `apps/web/src/lib/query/options/report.test.ts`
- `apps/web/src/lib/features/report/composition/report-destination.test.ts`

### Steps

**A1.** In `features/report/composition/report-destination.ts`, add
`requireFocusedOverview(result, request)` beside `requireFocusedBreakdown`,
with the body of `requireOverview` from `query/options/report-destination.ts:77-94`,
and add `requireFocusedSupport(result, request)` with the same shape (identity
checks: `result.revision`, `result.requestFingerprint`, `data.revision`,
`data.requestFingerprint` against `focusedRevisionFingerprint('support', request)`).
Keep the single `resultError` there; delete the copy and `requireOverview`
from `query/options/report-destination.ts`.

**A2.** In `query/options/report.ts`, make each of the three `queryFn`s return
the validated data: `requireFocusedSupport(await client.getFocusedReportSupport(parsed, { signal }), parsed)`,
and likewise for overview and breakdown. `fetchReportBreakdown` then returns
`FocusedBreakdownResult`.

**A3.** Update the readers of those values:
`query/options/report-destination.ts` `loadDestination` uses the returned data
directly (no `requireOverview`, no `requireFocusedBreakdown`; keep the
fingerprint check at `:158-160` only if it is not already inside
`requireFocusedBreakdown`, otherwise delete it); `live-report-destination.svelte:703-705`
reads `result.context.projectGroupConfigs` directly;
`observatory-query.ts:34-38` calls `requireFocusedBreakdown` instead of
throwing a plain `Error`.

**A4.** Keep the `RevisionExpired` retry intact: `reportDestinationQueryOptions`
(`report-destination.ts:191-215`) still sees `FocusedReportRevisionExpiredError`
thrown from inside the exact destination query. Do not change
`report-region-recovery.ts`; with failures no longer cached, a reset of the
visible keys plus a refetch is enough.

**Verify**: `cd apps/web && bun test src/lib/query/options/report.test.ts src/lib/features/report/composition/report-destination.test.ts` → all pass.

### Tests

In `report-destination.test.ts` (model after its existing
`overviewDependencies` helper, `:140-151`):

1. "a failed overview read is not served from cache": the overview client
   returns `{ ok: false, error: { tag: 'QueryFailed', message } }` on the first
   call and `successfulOverview(request)` on the second; first
   `refreshReportDestination` rejects with `ReportReadUnavailableError`; the
   second resolves at the same revision; the client was called twice.
2. Same for breakdown with `breakdownDestination()`.
3. "revision expiry still retries once with a fresh descriptor": unchanged
   behaviour, assert it still passes (existing test, or add one if none
   covers it).

In `report.test.ts`: each of the three options rejects with the typed error
for a failed envelope, and a second `queryClient.query(options)` calls the
client again.

### Done criteria

- `rg -n "requireOverview" apps/web/src` → no match.
- `rg -n "const resultError" apps/web/src` → exactly one match, in
  `features/report/composition/report-destination.ts`.
- The two test files pass with the new cases; `bun run --cwd apps/web test`,
  `bun run typecheck`, `bun run lint`, `bun run check` exit 0.

### STOP

- A consumer outside the files in scope reads the cached envelope of
  `reportOverviewKey`, `reportBreakdownKey` or `reportSupportKey` (search
  `getQueryData` and `setQueryData` on those keys).
- The `RevisionExpired` retry test fails after the change.

---

## Packet B — The report bootstrap carries its reason, keeps the last good report, offers Retry

### Current state

- `apps/web/src/server/report-payload.server.ts:41-82` — both reads `catch {}`
  everything and return `revisionUnavailable()`:
  ```ts
  // report-payload.server.ts:78-80
  } catch {
    options.signal?.throwIfAborted();
    return revisionUnavailable();
  }
  ```
- `packages/web-contract/src/report.ts:129-143` and `:171-186` — the error is
  exactly `{ message, tag: 'RevisionUnavailable' }` (`assertExactKeys`).
  `apps/web/src/lib/features/report/web-report-payload.ts:68-96` repeats the
  type for the server side.
- `apps/web/src/lib/query/options/report.ts:75-81` — the bootstrap
  (`current-alias-swr`: focus, reconnect, mount, publication invalidation)
  returns `{ ok: false }` as data.
- `apps/web/src/lib/features/report/core/report-root.svelte:32-50` passes
  `liveQuery.data` to `report-destination-owner.svelte`, which renders the
  live destination only when `liveResult?.ok` (`:214`) and otherwise
  `ReportWorkspace` with the default no-op `onRetry` (`:247-257`,
  `report-workspace.svelte:13`, `:48-50`: "Report payload unavailable").
  A focus refetch that answers `ok: false` therefore unmounts a good report.
- SSR: `routes/(report)/+layout.server.ts` catches
  `ReportBootstrapUnavailableError` and calls `error(cause.status, cause.message)`;
  `features/shell/error-route-owner.svelte:54-62` shows the generic
  "Report data could not be loaded." for every cause. `app.d.ts` declares no
  `App.Error`.
- Bootstrap consumers that branch on `data.ok`: `features/observatory/observatory-page.svelte:34,91,108`,
  `features/campaigns/campaigns-page.svelte:150-152`,
  `features/work/work-page.svelte:199,237-238`,
  `features/work/work-threads-page.svelte:432` (query only),
  `query/work-prefetch.ts:94-99`, and through `requireAvailableReportBootstrap`
  (`features/report/core/report-bootstrap.ts:50-57`):
  `report-bootstrap.ts:89-97`, `features/campaigns/campaigns-load.ts:48-55`,
  `query/observatory-prefetch.ts:15-21`.
  `features/report/composition/report-destination.ts:58-61`
  (`descriptorFromBootstrap`) also throws on `!result.ok`.

### Files in scope

The files listed above, plus `features/report/core/report-errors.ts`,
`features/report/core/report-view-model.ts`, `features/shell/error-shell.svelte`
(only to accept the message), and their tests:
`server/report-payload.server.test.ts`, `packages/web-contract/src/report.test.ts`,
`query/options/report.test.ts`, `features/report/core/*.test.ts` that cover the
bootstrap. Also the two production specs that build a `RevisionUnavailable`
error by hand and assert its text:
`apps/web/e2e/campaign-bootstrap-recovery.scale.ts:28-35` (and its uses at
`:85`, `:147`) and `apps/web/e2e/campaign-continuity.scale.ts:436`, `:479`.
Add `reason: 'read-failed'` to each fixture error and keep their text
assertions (the server `message` constant does not change). Search for any
other with `rg -n "RevisionUnavailable" apps/web/e2e`.

### Steps

**B1. Contract.** In `packages/web-contract/src/report.ts`, export
`reportUnavailableReasons` (the seven tokens of design decision 3) and its
type; add `readonly reason: ReportUnavailableReason` to the
`RevisionUnavailable` error type; make `parseRevisionUnavailable` require it
(`assertExactKeys(value, ['message', 'reason', 'tag'], …)`, reason checked
against the set). Mirror the field in `web-report-payload.ts:68-71`.
**Verify**: `cd packages/web-contract && bun test` → pass, with a new case that
rejects an unknown reason and one that accepts each token.

**B2. Server mapping.** In `report-payload.server.ts`, catch the cause, keep
`options.signal?.throwIfAborted()` first, map with
`usageStoreErrorReasonFrom` (import from `@ai-usage/usage-store`, as
`apps/web/src/server/delegation.server.ts` already does) per design decision 3,
and return `{ error: { message: UNAVAILABLE_MESSAGE, reason, tag: 'RevisionUnavailable' }, … }`.
The `message` stays the constant. Put the mapping in one exported function
`reportUnavailableReasonFor(cause: unknown): ReportUnavailableReason` in this
file.
**Verify**: `cd apps/web && bun test src/server/report-payload.server.test.ts` → pass,
with one case per mapping row using `usageStoreError(...)` causes and one plain
`Error` → `read-failed`.

**B3. Typed error.** Give `ReportBootstrapUnavailableError`
(`report-errors.ts:1-8`) a `readonly reason: ReportUnavailableReason`
constructor parameter and set its message from `reportUnavailableCopy(reason)`
(add that function there). Keep `status = 503`.

**B4. The bootstrap throws.** In `query/options/report.ts`,
`reportBootstrapQueryOptions.queryFn` throws
`new ReportBootstrapUnavailableError(result.error.reason)` when `!result.ok` and
returns the `ok: true` variant otherwise. Do the same for
`reportManifestQueryOptions` with the same error. Delete
`requireAvailableReportBootstrap` and the `!result.ok` branch of
`descriptorFromBootstrap`; simplify every consumer listed in "Current state"
to the `ok: true` type, reading failures from `query.error`
(`work-prefetch.ts:94-99`: catch `ReportBootstrapUnavailableError` and
`return null`, which is today's `if (!bootstrap.ok) return null`).

**B5. Keep the good report.** In `report-root.svelte`, pass
`liveError={liveQuery.error}` and `onRetryBootstrap={() => liveQuery.refetch({ throwOnError: true })}`
to the owner. In `report-destination-owner.svelte`:
- live data present: keep `LiveReportDestination` mounted and, when
  `liveError` is set, render `ReportStatus` (`core/report-status.svelte`) with
  `refreshError={liveError.message}` and `onRetry`;
- no live data and an error: render `ReportWorkspace` with
  `refreshError={liveError.message}` and `onRetry`, so the panel shows the
  reason and a Retry button.
Update `liveReportShellModel` (`report-view-model.ts`, around `:112`) for the
`ok`-only type.

**B6. SSR error route.** Declare `interface Error { message: string; reason?: ReportUnavailableReason }`
in `app.d.ts` (import the type from `@ai-usage/web-contract/report`). In
`+layout.server.ts`, call `error(cause.status, { message: cause.message, reason: cause.reason })`.
In `error-route-owner.svelte`, pass `message={retryFailed ? 'Retry failed. Try again.' : (page.error?.reason ? page.error.message : undefined)}`
so only a report reason replaces the default sentence.

**Verify**: `bun run --cwd apps/web test` and `bun run typecheck` → exit 0.

### Tests

- `query/options/report.test.ts`: a bootstrap that answers `ok: true` then
  `{ ok: false, reason: 'store-busy' }`: after `refetch`, `getQueryData` still
  holds the first value and the query's error is a
  `ReportBootstrapUnavailableError` with `reason === 'store-busy'` (Query seam,
  model after the existing bootstrap tests in that file).
- `report-payload.server.test.ts`: the mapping table of B2.
- `packages/web-contract/src/report.test.ts`: B1 cases.
- An SSR render test of the owner with data plus error shows the
  `data-report-refresh-error` region and a "Retry" button; model after
  `features/report/composition/sessions-destination.ssr.test.ts`. If an SSR
  harness cannot pass a Query error, assert the same through the pure helper
  that decides which branch renders (extract it into
  `features/report/core/report-view-model.ts`) and say so in the commit.

### Done criteria

- `rg -n "requireAvailableReportBootstrap|bootstrap(Query)?\.data\??\.ok|!bootstrapQuery\.data\.ok" apps/web/src` → no match.
  (Session lookup results keep their `data?.ok === false` checks, for example
  `live-report-destination.svelte:352-353` and `campaigns-page.svelte:319,390,538`;
  B does not change them.)
- `rg -n "catch \{" apps/web/src/server/report-payload.server.ts` → no match.
- All web, contract and type gates pass; `bun run test:e2e` passes (the
  synthetic suite must be unaffected); `bun run test:e2e-production` passes,
  including `campaign-bootstrap-recovery.scale.ts` and
  `campaign-continuity.scale.ts`.

### STOP

- The CLI, MCP or any package other than `apps/web` parses
  `RevisionUnavailable` (search `parseRevisionUnavailable` and
  `RevisionUnavailable` outside `apps/web` and `packages/web-contract`): the
  required field would break it; report the callers.
- A production e2e spec asserts the old "Report payload unavailable" text and
  cannot be updated without a running engine.

---

## Packet C — "Up to date" needs evidence; the quota rail refreshes

### Current state

- `apps/web/src/lib/features/sources/source-control-summary-model.ts:36-145`:
  after the connection, running, preparing, failed, queued and attention
  checks, it returns:
  ```ts
  // :138-144
  return {
    ...common,
    label: 'Up to date',
    tone: 'ok',
    phase: 'current',
    detail: 'The report includes the latest collected data. Collection runs automatically.',
  };
  ```
  reached with zero enabled sources or `publication.lastOutcome === 'not-run'`.
  The phase is rendered only as `data-source-summary-phase`
  (`source-control-summary.svelte:178`).
- `apps/web/src/lib/query/options/quota.ts:33-40` — the rail uses
  `finiteSwr` (30 s stale time, no interval, no focus refetch,
  `policies.ts:109-116`); nothing invalidates `quotaRailKey()`.
- `apps/web/src/lib/features/shell/provider-quota-query-rail.svelte:36-41` —
  freshness is computed at `query.data.generatedAt`, the response time, so the
  age never grows while the tab stays open.
- `docs/adr/0076-browser-boundary-orpc-contract-and-tanstack-query.md:89-97` —
  the six policies; `collection-facts-swr` is described as "Work attention
  facts outside the served revision, ADR 0050".

### Files in scope

- `apps/web/src/lib/features/sources/source-control-summary-model.ts` and `.test.ts`
- `apps/web/src/lib/features/sources/source-controls.ssr.test.ts` (fixture only, if it relies on the fall-through)
- `apps/web/src/lib/query/options/quota.ts`, `apps/web/src/lib/query/options/quota.test.ts`
- `apps/web/src/lib/query/policies.ts` (doc comment of `collectionFactsSwr` only)
- `docs/adr/0076-browser-boundary-orpc-contract-and-tanstack-query.md` (policy bullet only)
- e2e fixtures that expect "Up to date": `apps/web/e2e/collection-header.spec.ts:227,259`,
  `apps/web/e2e/dashboard.spec.ts:715,734,741`,
  `apps/web/e2e/session-detail-integration.scale.ts:223-253` — only their snapshot fixtures

### Steps

**C1.** Add the two phases `'inactive'` and `'waiting'` to
`SourceControlSummaryStatus['phase']`. Before the final return, add (keeping
the function under the complexity cap; extract a helper
`positiveFreshnessEvidence(snapshot)` if needed):
- no enabled source, or every enabled session source is `not-detected` or
  `unsupported`: `{ label: 'No active source', tone: 'warning', phase: 'inactive', detail: 'No collection source with detected input is enabled. Open Sources to set one up. Your saved data remains available.' }`;
- otherwise, without the evidence of design decision 5:
  `{ label: 'Not collected yet', tone: 'info', phase: 'waiting', detail: 'No session source has finished a successful collection since the usage engine started. Your saved data remains available.' }`.
Use `sourcesInGroup` from `./model`, not `first-run.ts`. Do not read
`publication.lastOutcome` or `publication.revision` in the evidence (design
decision 5).

**C2.** Update the fixtures of the tests that expect "Up to date" so they carry
the evidence (a detected, enabled session source with `lastOutcome:
'success'`). Do not weaken any assertion.

**C3.** In `quota.ts`, change `quotaRailQueryOptions` to spread
`webQueryPolicies.collectionFactsSwr`. Leave `quotaHistoryQueryOptions` on
`finiteSwr` (the history drawer is opened on demand).

**C4.** Amend ADR 0076's policy bullet: add "and the provider quota rail" to
the `collection-facts-swr` clause, and a dated line under the ADR's existing
amendment convention (match how earlier amendments are marked in that file).
Update the `collectionFactsSwr` doc comment in `policies.ts` to name both
datasets.

**Verify**: `cd apps/web && bun test src/lib/features/sources/source-control-summary-model.test.ts src/lib/query/options/quota.test.ts src/lib/features/sources/source-controls.ssr.test.ts` → pass.

### Tests

- Summary model: zero enabled sources → `inactive`; enabled but all
  `not-detected` → `inactive`; detected session source with `lastOutcome:
  'not-run'` → `waiting`; a successful session source with publication
  `lastOutcome: 'not-run'` and no `revision` (the state after an engine
  restart) → `current`; full evidence →
  `current` "Up to date"; existing warning, queued, failed cases unchanged.
- `quota.test.ts`: `quotaRailQueryOptions(...)` carries `refetchInterval:
  60_000` and `refetchOnWindowFocus: true` (options are the policy seam).

### Done criteria

- New tests pass; `bun run --cwd apps/web test`, `bun run check`, `bun run lint`, `bun run typecheck` exit 0.
- `bun run test:e2e` passes (run the three specs above first with the
  one-spec command).
- `bun run build && bun run test:web-bundle` pass (the summary model is in
  every route's first load).

### STOP

- The bundle guard fails because the summary model grew an import.
- A production e2e fixture (`test:e2e-production`) expects "Up to date"
  without a successful publication in its engine.

---

## Packet D — Source control: reopen the stream, say "Incompatible", reassert the checkbox

### Current state

- `apps/web/src/lib/foundation/source-control-client.ts:132-170` — `start()`
  returns early while `eventSource` is set; on `control-state` =
  `protocol-mismatch` it calls `source.close()` but keeps `eventSource`, so
  nothing reopens it:
  ```ts
  // :159-165
  const connection = parseControlState(JSON.parse(event.data) as unknown);
  update({ connection });
  if (connection === 'protocol-mismatch') {
    source.close();
  }
  ```
  `onerror` only sets `disconnected` (`:142-144`); a native `EventSource` that
  reached CLOSED never reconnects by itself. The server sends
  `protocol-mismatch` when the store schema version differs from the web's
  (`apps/web/src/server/source-control-api.server.ts:138-143`), a state that
  ends when the engine or the web is restarted on matching code.
- `apps/web/src/lib/features/sources/sources-page.svelte:181,323-324` —
  without a snapshot the page shows "Connecting to the source control plane…"
  whatever the connection state.
- `apps/web/src/lib/features/sources/source-actions.svelte:32-49` — the native
  checkbox flips on click; `checked={source.policy === 'enabled'}` is only
  re-applied when the expression changes, and `execute`'s `false` result is
  discarded with `.catch(() => undefined)`.

### Files in scope

- `apps/web/src/lib/foundation/source-control-client.ts` and `.test.ts`
- `apps/web/src/lib/features/sources/sources-page.svelte`
- `apps/web/src/lib/features/sources/model.ts` (one helper) and its test
- `apps/web/src/lib/features/sources/source-actions.svelte`
- `apps/web/e2e/sources.spec.ts`

### Steps

**D1.** Extend `SourceControlEventSource` with `readonly readyState?: number`
and `SourceControlClientOptions` with
`schedule?: (callback: () => void, delayMs: number) => () => void` (default
`setTimeout`/`clearTimeout`) and
`onVisible?: (callback: () => void) => () => void` (default a
`visibilitychange` listener that fires when `document.visibilityState ===
'visible'`; a no-op when `document` is undefined). Implement design decision 6
inside `createSourceControlClient`: a private `closeAndScheduleReopen()` that
closes the current source, sets `eventSource = null`, and schedules `start()`;
call it on `protocol-mismatch` and in `onerror` when `source.readyState === 2`.
`acceptSnapshot` resets the backoff. `stop()` cancels the timer and the
visibility listener. Keep `connection` at `protocol-mismatch` while waiting so
the UI keeps saying "Incompatible".

**D2.** Add `sourceControlPlaceholder(state): string` to `features/sources/model.ts`:
`protocol-mismatch` → "The usage engine is incompatible with this web app. Restart both on the same version; this page reconnects by itself.";
`disconnected` → "The usage engine is unreachable. Reconnecting…";
otherwise "Connecting to the source control plane…". Render it at
`sources-page.svelte:324`.

**D3.** In `source-actions.svelte`, make `setEnabled` async: keep a reference to
the input, `const accepted = await execute(...)`, and when `!accepted` set
`input.checked = source.policy === 'enabled'`. Keep the error swallowed only
after reasserting.

**Verify**: `cd apps/web && bun test src/lib/foundation/source-control-client.test.ts` → pass.

### Tests

- `source-control-client.test.ts` (model after "starts only once, replaces
  snapshots, and closes cleanly", `:104`): a fake event source and a manual
  `schedule`; after `protocol-mismatch` the source is closed and a reopen is
  scheduled at 5 s; firing it creates a second source; repeated mismatches
  schedule 10 s, 20 s, … capped at 60 s; a snapshot resets to 5 s; `onerror`
  with `readyState: 2` schedules a reopen, with `readyState: 0` does not;
  `stop()` cancels a pending reopen.
- `model.ts` test for `sourceControlPlaceholder`.
- `apps/web/e2e/sources.spec.ts`: "a refused enable keeps the checkbox on the
  stored policy": route `POST **/api/source-control` (or the command path the
  spec already intercepts, see `:276-290`) to answer a refused command, uncheck
  "Enabled", and expect the checkbox to be checked again.

### Done criteria

- New unit and browser tests pass; `bun run --cwd apps/web test`, `bun run typecheck`, `bun run lint` exit 0; `bun run test:e2e` passes.

### STOP

- The sources e2e fixture cannot answer a refused command without changing
  server code.
- Reopening after `protocol-mismatch` makes the server log or the browser
  console fill faster than once per backoff step in the e2e run.

---

## Packet E — Clear navigation failures; Retry on Skills, Sync, Delegation, campaign replay

### Current state

- `report-destination-owner.svelte:59` sets `navigationFailure` on failure
  (`:137-139`, `:200-206`) and renders it at `:210-212`; nothing clears it.
- `app-navigation.svelte:220` `navigationFailure`, set at `:250-252`, `:350`,
  `:394`, `:414`, `:422`, `:483`, rendered at `:495-497` as an `sr-only`
  live region inserted only when the flag turns true, so later failures are
  not announced.
- Skills: `features/skills/shell/skills-shell.svelte:321-327` "Skills
  unavailable" without Retry (queries: `snapshotQuery`, `knownPathsQuery`,
  `:255`).
- Sync: `features/sync/sync-root.svelte:92-95` "Sync fleet data could not be
  read safely." without Retry (`fleetQuery`, `:19`).
- Delegation: `features/delegation/delegation-page.svelte:72-75` without Retry
  (`settingsQuery`, `:27-29`).
- Campaign replay: `features/campaigns/campaign-replay.svelte:210-211` shows
  `response.message` for every `unavailable` answer; the drawer already offers
  Retry for `history-unavailable` only
  (`features/sessions/detail/session-analysis.svelte:445`).

### Files in scope

The six Svelte files above; `features/shell/unavailable-region.svelte` is
reused, not changed.

### Steps

**E1.** Owner: clear `navigationFailure` at the top of its `afterNavigate`
callback (`:99`). App navigation: clear `navigationFailure` in its
`afterNavigate` (`:315`) and render one always-present
`<p aria-live="polite" class={css({ srOnly: true })}>` whose text is the
failure sentence or empty, so a second failure after a cleared one is
announced again.

**E2.** Skills, Sync, Delegation: replace the dead-end panel with
`<UnavailableRegion label="Skills" onRetry={…}>` (labels "Machine fleet",
"Delegation settings") whose `onRetry` awaits `refetch({ throwOnError: true })`
on each failed query. Keep the loading branches unchanged.

**E3.** Campaign replay: when `response?.status === 'unavailable' && response.reason === 'history-unavailable'`,
add a "Retry native events" button calling `detailQuery.refetch()` next to
the message, as `:208-209` already does for thrown errors.

**E4 (only once plan 137 is merged).** Plan 137 turns Work read failures into
Query errors and leaves their presentation to this plan. On the Work pages
(`features/work/work-threads-page.svelte`, `features/work/work-page.svelte`),
render each read failure that still has no Retry through `UnavailableRegion`
with `refetch({ throwOnError: true })`, as in E2. If plan 137 has not merged
when E runs, skip E4 and record it as open in the status row.

### Tests

- `apps/web/e2e/region-recovery.spec.ts` (model after its existing recovery
  cases): Skills and Sync — fail the first read through the e2e failure hook
  each page already uses (find it with `rg -n "E2E.*FAILURE|failOnce|e2eFailure" apps/web/src/lib/features/skills apps/web/src/lib/features/sync`),
  expect a "Retry" button, click it, expect the page content. If a page has no
  failure hook, add the case to the page's existing spec using
  `page.route` on its RPC path and say which in the commit.
- Delegation: same in `apps/web/e2e/delegation.spec.ts`.
- Navigation: a unit test is not practical for a Svelte effect; assert in
  `apps/web/e2e/history-focus.spec.ts` or `navigation-layout.spec.ts` that
  after a forced failure and a successful navigation the status text is gone.
  If no spec can force a navigation failure without production changes,
  record that the clear-on-navigate change is covered by review only.

### Done criteria

- `bun run test:e2e` passes including the new cases; `accessibility.spec.ts`
  passes; `bun run --cwd apps/web test`, `bun run typecheck`, `bun run lint` exit 0.

### STOP

- A page's failure state is not a Query error (it is a value in `data`): that
  is the Work two-channel problem owned by plan 137; do not fix it here.

---

## Packet F — Empty states say why they are empty

### Current state

- `features/report/overview/executive-overview-model.ts:262-282` — Overview
  distinguishes `no-local-data` ("No local usage yet", action "Open Sources")
  from `filtered-zero` ("No sessions match these filters", action "Clear
  filters") using `totalSessionCount` (the revision's
  `bootstrap.support.analytics.sessionCount`,
  `live-report-destination.svelte:556`, passed at `:899`).
- `features/sessions/table/session-table.svelte:486-495` — always "No
  sessions match the current filters" with "Clear filters", even on an empty
  store.
- `features/report/breakdown/model.ts:236-237` —
  `modelAnalysisEmptyMessage(query)` ignores filters and store emptiness;
  `project-presentation.ts:121` repeats the pattern.
- `features/skills/observations/skill-observations.svelte:416-420` — "Every
  skill with invocation evidence resolves to a managed inventory entry." is
  shown when no row carries invocation evidence at all.
  `features/skills/observations/model.ts:661-663` computes `invocationRows` from
  `observationEvidenceRank(row) > 0`.

### Files in scope

- `features/report/overview/executive-overview-model.ts` and its test
- `features/report/report-empty-state.ts` (create) and `.test.ts`
- `features/sessions/table/session-table.svelte` and the component that passes
  its props (`features/report/composition/sessions-destination.svelte`)
- `features/report/breakdown/model.ts`, `features/report/project-presentation.ts` and their tests,
  plus their Svelte consumers (`breakdown/model-analysis-table.svelte:139`,
  `breakdown/projects-panel.svelte:91`) and the panel that renders both,
  `breakdown/dashboard-breakdown.svelte`
- `features/report/composition/live-report-destination.svelte` (the
  `SessionsDestination` props at `:771-786` and the `DashboardBreakdown`
  props at `:799`) and `synthetic-report-destination.svelte` (its
  `DashboardBreakdown` at `:559` and its sessions table), so both
  destinations pass the same input until J removes the second one. Neither
  `sessions-destination.svelte` nor `session-table.svelte` receives a store
  total today; the only source is `totalSessions`
  (`live-report-destination.svelte:556`).
- `features/skills/observations/model.ts`, `model.test.ts`, `skill-observations.svelte`

### Steps

**F1.** Move `emptyStateFor` out of the Overview model into
`features/report/report-empty-state.ts` as
`reportEmptyStateFor({ matchingSessionCount, totalSessionCount }): ReportEmptyState | null`
(same two kinds and copy). Reason for a new module: it now serves three
destinations, and the Overview model is Overview-specific. The Overview model
imports it.

**F2.** Sessions: compute `emptyState` once in the destination with
`reportEmptyStateFor({ matchingSessionCount: commit.overview.summary.sessionCount, totalSessionCount: totalSessions })`
(the synthetic destination computes it from its own summary and row count)
and pass it as a new prop through `SessionsDestination` to
`session-table.svelte`; render its title and action (Open Sources or Clear
filters) instead of the fixed sentence.

**F3.** Analysis: pass the same `emptyState` through `DashboardBreakdown` to
`model-analysis-table.svelte` and `projects-panel.svelte`; change
`modelAnalysisEmptyMessage(query, emptyState)` and
`projectsEmptyMessage(query, emptyState)`: a non-empty search keeps "No
breakdown rows match this search"; otherwise use the empty state's title;
with no empty state keep "No models" / "No projects".

**F4.** Skills: add `invocationEvidenceRowCount` to `SkillObservationsView`
(count of rows with `observationEvidenceRank(row) > 0`). The sentence becomes:
lower bound → unchanged first sentence; count 0 → "No invocation evidence was
recorded for any skill in this response."; otherwise the existing "Every
skill…" sentence.

### Tests

- `report-empty-state.test.ts`: three cases (matching > 0 → null; total 0 →
  `no-local-data`; total > 0, matching 0 → `filtered-zero`).
- Existing Overview model tests still pass unchanged.
- `breakdown/model` and `project-presentation` tests: the four message cases.
- `skills/observations/model.test.ts`: `invocationEvidenceRowCount` is 0 for
  exposure-only rows and counts declared/inferred rows.

### Done criteria

- `rg -n "No sessions match the current filters" apps/web/src` → no match.
- Tests pass; `bun run --cwd apps/web test`, `bun run typecheck`, `bun run lint` exit 0; `bun run test:e2e` passes (update a spec only where it asserts the old sentence on a filtered-zero case, keeping the assertion's intent).

### STOP

- A visual regression snapshot changes; do not update snapshots locally (Linux
  references come from CI artifacts). Report the spec and stop.

---

## Packet G — Leave the deprecated TanStack Query API

### Current state

`@tanstack/svelte-query` 6.3.5 over `query-core` 5.104.5 deprecates
`fetchQuery`, `fetchInfiniteQuery` ("will be removed in the next major
version") and `isCancelledError` ("Use instanceof `CancelledError`"),
`node_modules/@tanstack/query-core/build/modern/hydration-Bf0oMcwO.d.ts:1926,1969,2242`.
`query()` behaves like `fetchQuery` except that it is `async` and applies
`select` (`queryClient.js:406-427`); none of the options below define
`select`. Production sites:

- `apps/web/src/lib/query/work-prefetch.ts:74`, `:89`, `:94`, `:101`
- `apps/web/src/lib/query/options/work-threads.ts:87`, `:91` (parameter type
  `Pick<QueryClient, 'fetchQuery'>` at `:76`)
- `apps/web/src/lib/features/shell/prefetch-errors.ts:3`, `:30`

The repo already uses `query()`/`infiniteQuery()` elsewhere (for example
`features/campaigns/campaigns-load.ts:58`).

### Files in scope

The three files above and the tests that pass a fake `{ fetchQuery }` into
`prefetchWorkThreadRoute` (find them with
`rg -n "prefetchWorkThreadRoute" apps/web/src -g '*.test.ts'`).

### Steps

**G1.** Replace `fetchQuery` with `query` and `fetchInfiniteQuery` with
`infiniteQuery` at the six sites; change the parameter type to
`Pick<QueryClient, 'query'>` and update the fakes in its tests.
**G2.** Replace `isCancelledError(cause)` with `cause instanceof CancelledError`
(import `CancelledError` from `@tanstack/svelte-query`; if it is not
re-exported there, STOP).
Leave the ~102 test-only calls for the major upgrade.

### Done criteria

- `rg -n "\.(fetchQuery|fetchInfiniteQuery)\(|isCancelledError" apps/web/src -g '!*.test.ts'` → no match.
- `bun run --cwd apps/web test`, `bun run typecheck`, `bun run lint` exit 0;
  `bun run test:e2e` passes (Work specs exercise the prefetch).

---

## Packet H — Commands go through Query mutations

Starts after plan 137 is merged; re-read the files below on that `main`
first.

### Current state

`createMutation` appears in 4 files only (`skills-editor-slot.svelte`,
`operation-episode.svelte.ts`, `source-control-provider.svelte`,
`live-report-destination.svelte`). Hand-rolled pending flags around oRPC
commands:

- `features/work/threads/work-thread-detail.svelte:105` `busy`, used by
  `execute` (`:158-182`, reuses the command ID on an uncertain response) and
  `restoreFollowState` (`:235-271`);
- `features/work/threads/work-combine-suggestions.svelte:23,73-95`;
- `features/work/work-thread-intake.svelte:19,24-62`;
- `features/work/jira/work-jira-intake.svelte:30,36-51` (`busyKey`);
- `features/delegation/delegation-draft.svelte.ts:206-250` (`createSaveEpisode`);
- `features/delegation/policy-simulator.svelte:31,48-57`;
- `features/report/actions/project-group-editor.svelte:32` (`saving`).

ADR 0076 (`:102`): "Mutations use Query mutation observers";
`docs/architecture.md:609-611` says the Query client owns "request and
mutation status".

### Steps

**H1.** For each file, one commit: create the mutation with
`createMutation(() => ({ mutationFn, mutationKey: ['web', 'mutation', '<name>'], retry: false }))`
(model after `setCampaignLabelOverrideMutationOptions`,
`query/options/report.ts:131-143`); derive the disabled state from
`isPending`; keep every success and failure message exactly as today.
**H2.** `work-thread-detail.svelte`: two mutations (command and follow-state
restore), `busy = command.isPending || restore.isPending`; the retry closure
calls `command.mutateAsync(sameCommand)` with the same command object, so the
command ID is unchanged.
**H3.** `createSaveEpisode` (`delegation-draft.svelte.ts:201-204`, options
`{ client, onWritten }`): add a required `queryClient: QueryClient` option and
rebuild its internals on a `MutationObserver` from it. Its returned interface
(`clear`, `outcome`, `pending`, `run`) and outcomes do not change. Update its
four callers to pass `useQueryClient()` at component initialisation:
`executor-declarations-form.svelte:55`, `rules-section.svelte:75`,
`models-section.svelte:54`, `route-annotations-form.svelte:51` (re-run
`rg -n "createSaveEpisode" apps/web/src` first; every hit is in scope). Its
tests pass `createWebQueryClient()` (`query/client.ts`) and otherwise keep
their assertions. A context lookup inside the function is rejected: the unit
tests call it outside a component.
**H4.** Leave `features/sync/manual-transfer.svelte` as is (design decision 8).

### Tests

Existing tests must pass with no assertion changed (`delegation-draft.test.ts`
only gains the `queryClient` argument):
`features/delegation/delegation-draft.test.ts`, the Work thread tests under
`features/work/**`, and `apps/web/e2e/work*.spec.ts`, `delegation.spec.ts`.
Add one `delegation-draft.test.ts` case: a second `run` while the first is
pending still returns the `Busy` outcome.

### Done criteria

- `rg -n "let (busy|busyKey|saving) = \$state" apps/web/src/lib/features/work apps/web/src/lib/features/delegation apps/web/src/lib/features/report/actions` → no match.
- `bun run --cwd apps/web test`, `bun run typecheck`, `bun run lint` exit 0; `bun run test:e2e` passes.

### STOP

- A conversion changes a visible message, an undo path or the command-ID reuse.
- Plan 137 has not merged, or it already converted some of these files.

---

## Packet I — One read of the current quota heads

### Current state

- Read-side pairings of `queryLatest…ProviderQuotaObservations` +
  `projectLatestProviderQuotaObservation` outside the engine:
  `apps/cli/src/usage-read-model.ts:281-289` (local machine),
  `apps/web/src/server/delegation.server.ts:156-169`,
  `apps/web/src/server/usage-read-model.server.ts:187-199` (no production
  caller, see "dropped"), `packages/report-data/src/index.ts:231-242`,
  `packages/report-data/src/provider-quota-history.ts:102-110`.
- History flattening copied verbatim: `apps/cli/src/usage-read-model.ts:337-355`
  and `packages/report-data/src/provider-quota-history.ts:81-100`.
- Two freshness rules: see "Operator decisions" 1. The rail applies
  `providerStatusWithFreshness` at `apps/web/src/lib/features/shell/provider-quota-rail.ts:181-182`.
- `@ai-usage/report-data/provider-quota-history` is already a package export.

### Files in scope

- `packages/report-data/src/provider-quota-history.ts` and its test
- `packages/report-data/src/index.ts` (lines 220-245)
- `apps/cli/src/usage-read-model.ts` and its test
- `apps/web/src/server/delegation.server.ts`, `apps/web/src/server/usage-read-model.server.ts` (the one method)
- `apps/web/src/lib/features/shell/provider-quota-rail.ts` and its test (I3 only)
- `packages/report-core/src/provider-status.ts` (comment only, option b)

### Steps

**I0.** Read the operator's answer to decision 1. Without it, STOP.

**I1.** In `provider-quota-history.ts`, export
`queryCurrentProviderQuotaHeads(input: { dbPath: string; machine: 'local' | 'all' | { id: string }; providerKey?: string }): Effect.Effect<{ readonly heads: readonly ProviderStatus[]; readonly skipped: number }, UsageStoreError>`
(local → `queryLatestLocalProviderQuotaObservations`; otherwise
`queryLatestProviderQuotaObservations` with the optional `machineId`), and
`flattenProviderQuotaHistoryPoints(observations)` extracted from `:81-100`.
`queryProviderQuotaHistory` uses both and keeps adding the heads' `skipped`
to its own (`provider-quota-history.ts:111`, `stored.skipped + latest.skipped`).
Callers that ignore `skipped` today keep ignoring it; none may drop it where
it is reported now.

**I2.** Switch the callers: CLI `readLatestProviderQuotas` and
`readProviderQuotaHistory` (keep their result-then-throw shape and
`withoutPreRangePoints`), web `delegation.server.ts` `readQuota` (keep the
`store-missing → []` branch), `report-data/src/index.ts`, and
`usage-read-model.server.ts` `readLatestProviderQuota` if it still exists.

**I3.** Option (a) only: `toRailEntry` uses `providerStatusWithFeedFreshness`.
Option (b): add the rail to the comment at `provider-status.ts:609-611`.

**I4.** `rg -n "projectLatestProviderQuotaObservation" apps packages/report-data -g '!*.test.ts'`
→ only `packages/report-data/src/provider-quota-history.ts`.

### Tests

- `provider-quota-history.test.ts` (model after its existing temp-SQLite
  cases): `queryCurrentProviderQuotaHeads` for `'local'`, `'all'` and one
  machine id; `flattenProviderQuotaHistoryPoints` one point per window; a
  store with one corrupt head row reports `skipped: 1` from
  `queryCurrentProviderQuotaHeads` and the same count in
  `queryProviderQuotaHistory`'s `skipped`.
- CLI `usage-read-model.test.ts`: existing quota cases unchanged.
- Option (a): `provider-quota-rail.test.ts` — a `local-history` head 16
  minutes old reads `stale: true` and "Last reading is out of date"; 14
  minutes reads fresh.

### Done criteria

- I4 holds; `bun run test`, `bun run typecheck`, `bun run lint`, `bun run check` exit 0.

### STOP

- A caller needs a different bound (`maximumObservations`) than the shared
  read can take as an input; add the input rather than a second function, and
  stop if it still does not fit.

---

## Packet J — One report destination over two adapters

### Current state

- `features/report/composition/report-destination-owner.svelte:214-246`
  renders `LiveReportDestination` (972 lines) in live mode and
  `SyntheticReportDestination` (704 lines) in demo and e2e under `dev`.
- The live destination already takes its clients as props
  (`reportClient`, `sessionClient`, `:224`, `:227`).
- Pending, stale and error are decided by the destination Query in live and by
  a hand-rolled generation counter in synthetic
  (`synthetic-report-destination.svelte:114-175`); detail selection is
  decided twice.
- In-memory building blocks exist: report-core `projectFocusedOverview`,
  `projectFocusedBreakdown`, `projectFocusedSupport`
  (used by `focused-report-e2e-fixture.ts:339-354`, whose `source` object has
  no caller), and `projectSessionPage`, `projectSessionLookup`,
  `projectSessionNeighbors`, `projectSessionCampaignChildren`
  (used by `features/work/work-synthetic.ts:14-33`).
- The default Playwright suite renders the synthetic destination, so about
  50 default specs never run the production composition.

### Steps

**J0. Inventory (no code).** List every e2e hook the synthetic destination
reads (`rg -n "FOCUSED_REPORT_E2E_|__aiUsageE2E" apps/web/src/lib/features/report apps/web/e2e`)
and every default spec that asserts a synthetic-only attribute. Write the list
in the commit message of J1. If more than 15 specs need assertion changes,
STOP and report: the packet then becomes its own plan.

**J1.** Create `features/report/composition/in-memory-report-clients.ts`
(reason: the adapter pair for demo and e2e; today's pieces are spread over the
e2e fixture and Work's synthetic client): `createInMemoryReportClient(rows, support, gate)`
implementing the full `ReportClient` (`apps/web/src/lib/rpc/report-client.ts:29-57`),
because the live destination's `reportClient` prop is typed `ReportClient`
(`live-report-destination.svelte:150`), not the narrower `ReportQueryClient`.
The focused reads and bootstrap/manifest return the same envelopes the
server returns; `getCampaignLabelOverrides` returns an empty override set;
`setCampaignLabelOverride` and `saveProjectGroups` keep the state in memory
for the page's lifetime; `getProviderQuotaHistory` returns the fixture the
synthetic path uses today (`provider-quota-e2e-fixture.ts`);
`getReportPerfEnabled` returns `false`. Do the same for
`createInMemorySessionClient(rows)` implementing `SessionClientAdapter`.
Move the e2e failure and gating hooks from `focused-report-e2e-fixture.ts`
into the report client so the same specs can still force a failure. Delete the
unused `source` object.

**J2.** In the owner, under `dev && mode !== 'live'`, build the in-memory
clients and render `LiveReportDestination` with them, seeding the bootstrap
query from the in-memory client (`queryClient.setQueryData(reportBootstrapKey(), …)`
before mount, or enabling `createHydratedReportBootstrapQuery` for synthetic
modes). Keep the `dev` gate so a production build compiles the fixtures out.

**J3.** Run the default suite; fix assertions only where J0 listed them.
**J3b. Carry plan 134 packet C's threading.** Plan 134 packet C lands before
J and threads a new `rangeTotals` field of the Overview result through
`synthetic-report-destination.svelte` as well as the live destination. Before
deleting the synthetic file, list every `rangeTotals` use in it
(`rg -n "rangeTotals" apps/web/src`) and make sure the live destination passes
the same values to the same children when it runs on the in-memory clients
(the in-memory Overview comes from `projectFocusedOverview`, which then
already computes `rangeTotals`). If plan 134 packet C has not landed, STOP.
**J4.** Delete `synthetic-report-destination.svelte` and its test. Do not
delete builders in `foundation/overview-model.ts` or
`foundation/dashboard/dashboard-model.ts` that become unused: plan 144 (A5)
owns them.

### Tests

- `report-destination.test.ts` gains one case driving
  `refreshReportDestination` through `createInMemoryReportClient` and
  `createInMemorySessionClient` (replaces its local adapters at `:100-151` if
  they become redundant).
- The default browser suite, the demo suite (`bun run test:e2e-demo`) and the
  production suite pass.

### Done criteria

- `rg -n "SyntheticReportDestination|synthetic-report-destination" apps/web/src` → no match.
- Every `rangeTotals` consumer that plan 134 packet C added is reached from
  `live-report-destination.svelte`, and plan 134's `rangeTotals` tests and
  browser case (`apps/web/e2e/time-range.spec.ts`) pass in the default suite.
- `bun run verify`, `bun run test:e2e`, `bun run test:e2e-demo`,
  `bun run build && bun run test:web-bundle && bun run test:web-client-manifest` pass.

### STOP

- J0 threshold exceeded.
- The bundle guard reports fixture keys in client scripts.
- A visual regression snapshot changes.

---

## Packet K — An open session detail follows its session into a newer revision

Drift check for K: `git diff --stat bd020477..HEAD -- packages/report-core/src/session-query.ts packages/usage-store/src/session-query-sqlite.ts apps/web/src/lib/features/sessions/detail/detail-selection.ts apps/web/src/lib/features/report/composition/live-report-destination.svelte apps/web/src/lib/query/options/session.ts`.
Runs after plan 142 packet A (frozen row identities) and before J (same
composition file).

### Current state

- The identity hashes fields that change while a session runs or is retitled:
  ```ts
  // packages/report-core/src/session-query.ts:1062-1078
  export const sessionRowIdentity = (row: SerializedRow): string =>
    `session-row-v1:${fnv1a64(
      JSON.stringify([
        row.source?.machineId ?? '',
        row.source?.sourceSessionId ?? '',
        // … paths …
        row.activeDate ?? row.date ?? '',
        row.harness, row.provider, row.model, row.models ?? [],
        row.project, row.sessionLabel,
      ]),
    )}`;
  ```
  `:166-170` documents the lookup as "stable identity at an exact revision".
- The browser keeps the selection in the pathname only: `/sessions/<rowId>`
  (`features/sessions/detail/detail-selection.ts:181-184`, `routeForRow`);
  campaigns use the stable `campaignKey`.
- While a detail is open the destination preserves its revision
  (`report-tab-target.ts:43-51`, `detailRouteOpen ||`), so a publication does
  not close it. After Apply (`live-report-destination.svelte:395-402`), a
  reload or a bookmark, `resolveDetailSelection` (`detail-selection.ts:100-160`)
  finds no row with the old `rowId`, the exact lookup
  (`live-report-destination.svelte:303-310`; store `runSessionLookup`,
  `packages/usage-store/src/session-query-sqlite.ts:1091-1110`; pure
  `projectSessionLookup`, `session-query.ts:1717-1726`) answers
  `found: false`, and the page shows "This session is not part of the current
  report revision." with Close (`live-report-destination.svelte:925-931`).
- `parseSessionLookupRequest` (`session-query.ts:589-596`) accepts exactly
  `revision` and `rowId`. `served_report_rows` stores `machine_id` and
  `harness` as columns; `sourceSessionId` lives only in `row_json`.

### Files in scope

- `packages/report-core/src/session-query.ts` (lookup request, parser,
  `projectSessionLookup`; not `sessionRowIdentity`) and its test
- `packages/usage-store/src/session-query-sqlite.ts` (`runSessionLookup`) and its test
- `packages/web-contract` session lookup schema, if it restates the request shape
- `apps/web/src/lib/query/options/session.ts` (lookup options)
- `apps/web/src/lib/features/sessions/detail/detail-selection.ts` and its test
- `apps/web/src/lib/features/report/composition/live-report-destination.svelte`
  (lookup wiring and the missing-status text only; logic goes in `.ts`)

### Steps

**K0.** Read the operator's answer to decision 2. Without (a), STOP.

**K1. Lookup fallback.** Add an optional
`source?: { machineId: string; sourceSessionId: string; harness: string }` to
`SessionLookupRequest`; the parser accepts it as an optional exact-keys
record and it enters the lookup fingerprint. Lookup order, identical in
`projectSessionLookup` and `runSessionLookup`: first `rowId`; if absent and
`source` is given, the rows of that revision with the same `machine_id`,
`harness` and `row_json` `source.sourceSessionId`, excluding campaign
aggregates; exactly one match is returned, zero or several return
`found: false` (never guess). The SQL filters on the `machine_id` and
`harness` columns and `revision` before reading `row_json`. Never touch
`sessionRowIdentity`.

**K1b. Result validation.** The lookup result parser rejects any row whose
`rowId` differs from the requested one
(`packages/report-core/src/session-query.ts:1004-1006`), so a fallback hit
would be thrown away as a validation error. Change that check to accept a row
when `row.rowId === request.rowId`, or when `request.source` is present and
the row's `source.machineId`, `source.sourceSessionId` and `harness` equal it.
Every other mismatch still throws `SessionQueryValidationError`.

**K2. Re-resolve in the browser.** In `detail-selection.ts`, export
`sessionSourceIdentity(row)` (null when `source.machineId` or
`source.sourceSessionId` is missing). In the destination, remember the source
identity of the open session row while it resolves. When a session route
resolves `missing` at a revision newer than the one that row came from, issue
the lookup again with `source`; on a hit, replace the route with
`{ kind: 'session', rowId: newRow.rowId }` (`onDetailRouteChange` with
replace semantics, as `changeDetailRoute` already does for j/k); on a miss,
keep the missing state.

**K3. Say why.** When no source identity is known (reload, bookmark), the
missing text becomes "This session is not part of the current report
revision. A running or renamed session gets a new link at each update; open
it again from the list." Keep Close.

### Tests

- `session-query.test.ts`: `projectSessionLookup` — `rowId` hit; `rowId` miss
  plus `source` with one match returns that row; two matches return
  `found: false`; a campaign aggregate is never returned; the parser rejects
  unknown keys inside `source`; the lookup result parser accepts a fallback
  row whose source identity equals `request.source` and still rejects a row
  with a different `rowId` and a different source identity.
- Client regression in `apps/web/src/lib/query/options/session.test.ts`: a
  fake `SessionClientAdapter.lookup` answering with a source-identity match
  resolves the lookup query (no `SessionQueryValidationError`).
- `session-query-sqlite` test (temp SQLite, model after the existing lookup
  test): the same four cases give the same answers as the pure projection
  (parity).
- `detail-selection.test.ts`: `sessionSourceIdentity` and the re-resolution
  decision (missing at a newer revision with a known identity asks for the
  fallback; without one it stays missing).
- Plan 142's frozen identity tests pass unchanged.
- Browser: none in the default suite (it renders the synthetic destination
  until J); after J, add a case to `apps/web/e2e/session-anchor.spec.ts`.

### Done criteria

- `git diff bd020477 -- packages/report-core/src/session-query.ts` shows no
  change inside `sessionRowIdentity`.
- New tests pass; `bun run test`, `bun run typecheck`, `bun run lint`,
  `bun run check` exit 0; `bun run test:e2e` passes.

### STOP

- Plan 142 packet A has not landed, or its frozen identities fail.
- A `(machine, harness, sourceSessionId)` lookup needs a new index or column
  to stay within the lookup's budget: that is plan 143 (PERF-02); stop.
- Plan 155 packet B has merged and changed the lookup contract.

---

## Test plan

Each packet's "Tests" section is the test plan for that packet; every test
crosses a Query, model, contract, server-facade, temp-SQLite or browser seam.
No test reads a source file and matches its text. No `.only` or `.skip`.

## Done criteria (plan level)

- Every packet's done criteria hold, and its row in "Packet status" reads DONE.
- `bun run verify` exits 0 on the final `main`.
- `bun run test:e2e` passes; `apps/web/e2e/accessibility.spec.ts` passes.
- `git status` shows no file outside the packets' scopes modified.

## STOP conditions (global)

- Any change would make a browser module import `*.server.*`, the usage-store
  writer, or a new package dependency in `apps/web/package.json`.
- Any failure text would include a store or engine error `message`, a path or
  a host name.
- A change needs a store schema change or opens a store under the operator's
  home directory.
- A new `legacy, plan 127` suppression or a file over 1,000 lines would be
  needed.
- A step's verification fails twice after a reasonable fix attempt.

## Maintenance notes

- After B, a new consumer of the report bootstrap reads failures from
  `query.error` (`ReportBootstrapUnavailableError.reason`), never from data.
  Adding a reason token is a contract change in `packages/web-contract/src/report.ts`
  plus one line in `reportUnavailableCopy` and in the server mapping.
- Plan 148 moves `web-contract` to Effect Schema; the `reason` literal union
  added in B1 is one of the shapes it converts.
- After C, any new dataset written by collection outside the served revision
  should reuse `collection-facts-swr` and name itself in ADR 0076's bullet.
- After D, `protocol-mismatch` is no longer terminal in the browser: a
  reviewer should check that the backoff cannot hammer the engine (60 s cap,
  paused while hidden only through the visibility reopen, not the timer).
- Deferred: the engine-side quota read pairings (6 sites in
  `packages/usage-engine-runtime`), for plan 145; the ~102 test calls of the
  deprecated fetch API, for the TanStack major upgrade; naming the active
  period in empty states, for plan 139.
- Reviewers of J should compare pending, stale and error behaviour in demo
  mode before and after with the default suite's region-recovery and
  dashboard specs.

## Execution note — 2026-12-07, packet H (Work half)

The four Work forms that still wrapped their oRPC commands in hand-rolled busy flags now send them
as TanStack Query mutations. The non-Work half (Delegation forms, policy simulator, project group
editor) landed earlier in #155 and is unchanged.

- New module `apps/web/src/lib/features/work/work-command-episode.svelte.ts`,
  `createWorkCommandEpisode({ mutationFn, name, queryClient })` → `{ pending, run }`. One
  `MutationObserver` per mounted form, key `['web', 'mutation', <name>]`, `retry: false`. `run`
  answers `{ kind: 'busy' }` without sending while the form's command is pending, otherwise
  `{ kind: 'settled', result }`; a thrown answer rejects with the same error. The command object,
  ID included, is the mutation's variables. The guard reads the observer's `getCurrentResult()`, and
  the `pending` mirror is set right after `mutate`, so neither depends on how updates reach
  listeners (query-core calls them synchronously; svelte-query's `useMutation` delivers them one
  task late). No existing
  module fits: `createSaveEpisode` returns Delegation outcomes, and `createProjectGroupSave` is keyed
  client-wide for one list, which would block another task's pane for no reason.
- `threads/work-thread-detail.svelte`: one episode for task commands
  (`work-thread-task-command`) and one for the follow-state restore (`work-thread-follow-restore`).
  `busy` is true while either is pending. Retry re-sends the same command object, and the follow
  undo is unchanged.
- `threads/work-combine-suggestions.svelte`: the combine commands of one click, and an Undo's
  separate, are one mutation. Each answer still lands as it arrives.
- `work-thread-intake.svelte`: the create command and the awaited `invalidateWorkThreadQueries`
  are one mutation. `retryCommand` keeps its meaning.
- `jira/work-jira-intake.svelte`: Follow, Attach, Dismiss and Undo go through one episode, and
  failures stay keyed by their item. A dismissed ticket has no item line, so a refusal or a failure
  of its Undo (the restore) is said in that ticket's "dismissed; it stays hidden" status line, the
  way the combine form says it on its Undo line.
- A submit refused while the form's command is pending says so in that form's existing failure
  line:
  - detail: "Another action on this task is still being recorded.";
  - combine: "Combinations are still being recorded.";
  - intake: "The task is still being created.";
  - Jira: "A choice is still being recorded.".

  The sentence clears when the pending command settles. Every other message is unchanged. In
  the browser every control that sends a command is disabled while one is pending, so a reader
  cannot reach this path by pointer or keyboard; two click events dispatched in one task, before
  the page re-renders, do reach it.
- Tests:
  - `work-command-episode.test.ts` (5 cases). The busy and pending rows failed against a stub with
    the old flag semantics.
  - The Work SSR tests render through `threads/work-query-client.fixture.svelte`, which puts a
    QueryClient in context.
  - Four browser tests appended to `apps/web/e2e/work-threads.spec.ts` hold the command and check
    that the controls stay disabled, that the detail stays busy until its task read lands, and
    that exactly one command is sent.
  - Review round 1 added seven browser tests to the same file. Three abort the first command at
    the network and check that Retry re-sends the same command ID (task action, follow-up restore,
    creation). Four dispatch two clicks in one task and check each form's busy sentence, on the
    item acted on for the Jira intake and across both paths of the detail, one command sent, and
    the sentence gone once the command has settled.
  - The closing fix added two more. One holds a task command (Reopen) and refuses the follow-up
    restore (Undo) in the same task, the reverse of the detail crossing above; it fails once the
    `if (busy)` guard of `restoreFollowState` is deleted. The other dispatches two Undo clicks of a
    dismissed Jira ticket in one task: the first sends the restore, the second is refused, and the
    busy sentence shows in that ticket's status line. Before the closing fix that refusal was shown
    nowhere.

## Execution note (2026-12-07): Packet E, step E2, the Delegation part

The 138 wave stopped this part on the packet's STOP (the settings failure was a value in `data`). This item
converts the settings read only, the recipe plan 137 D1 applied to the Work reads.

- Client (`apps/web/src/lib/rpc/delegation-client.ts`): `settings` answers the view and rejects every
  failure with `DelegationSettingsReadError` (tag, message, and the defined error's `reason`); a defined
  error keeps the server's message, anything else (an undefined error, a transport failure, an answer the
  contract refuses) keeps the fixed text "Delegation settings are unavailable." under the tag
  `Unavailable`; an abort is re-thrown as itself. The error is an `ORPCError`, so the shell's classifier
  of expected read failures (`isExpectedPrefetchFailure`, unchanged) judges it by its oRPC code: a defined
  error's code is its tag; a fallback's code is `Unavailable` only when the classifier expects its cause
  (a transport failure), and `UNEXPECTED` otherwise, so a defect behind the fixed text is still reported.
  The page shows the client's message as {message} below; "Delegation settings are unavailable." existed
  before this change.
- Query: `delegationSettingsQueryOptions` and `createHydratedDelegationSettingsQuery` take the view as data
  and the failure as the query's error. The options set `retryOnMount: false`: a page that mounts after a
  navigation prefetch failed shows that failure instead of saying it is loading and asking again; Retry, a
  navigation, an invalidation and a save still ask again.
- Load (`features/delegation/delegation-load.ts`): the document load carries a failed settings read as page
  data (`settingsFailure`: tag and message) and dehydrates nothing for it, instead of throwing. The browser
  navigation prefetch leaves the failure to Query, unchanged.
- Decision (`features/delegation/delegation-settings-failure.svelte.ts`): what the page shows for a
  settings failure is one decision over the served failure and the state of the browser read. The browser's
  failure wins, kept through a pending Retry (`createRetainedQueryFailure`); the served failure is shown
  only while the browser read is pending (`retainedServerFailureFor`) and is dropped for good once that read
  answers or fails. A failure of a re-read goes once a later read answers, with or without a Retry. Why a
  new module: `delegation-query.svelte.ts` only builds the settings query and the page client and knows
  neither the page data nor the page's wording, and `retained-failure.svelte.ts` is shared by every
  surface; holding this decision there would make the shared query layer import the Delegation client's
  error class and the page's fallback text. Both helpers are reused unchanged instead.
  `shownDelegationSettingsFailure` is exported for the table test, and the fixture
  (`delegation-settings-failure.fixture.svelte.ts`, a test-only module) for the sequence test. Every
  table row could be driven through the fixture instead, so `shownDelegationSettingsFailure` need not be
  part of the module's public surface; it was left as it is.
- Page (`features/delegation/delegation-page.svelte`, `settings-read-failure.svelte`): the failure block
  says "Delegation settings could not be read: {message}" in the page's one alert, above
  `UnavailableRegion label="Delegation settings"` with `announce={false}` (as a Work read failure does) and a
  Retry that asks the settings read again. {message} is the server's message for a defined error, the
  client's "Delegation settings are unavailable.", or "The request did not complete." for a browser error
  that is not a `DelegationSettingsReadError`. The region says "Delegation settings is temporarily
  unavailable." After a failed Retry the alert appends " Retry failed." (Work's sentence, announced) and the
  region shows "Delegation settings is temporarily unavailable. Retry failed. Try again." (shown, not
  announced, as the region has `announce={false}`). The alert's lead sentence, "Delegation settings are
  unavailable." and "The request did not complete." existed on this page before; the region's two sentences
  and " Retry failed." are new on it. Why a new component rather than `work-read-failure.svelte`: that one
  is tied to Work's reads (its Retry runs `refetchAll` over the `ObservedRead`s it is given), requires a
  `caveat`, and takes neither an `onRetry` nor a `recoveredFocus`; extending it would add a second Retry
  path and optional props to a Work component. When a Retry that held the focus answers, the focus goes to
  the workbench's selected section tab. A failed re-read keeps the settings and every draft on screen and
  shows the failure above them. The loading branch stays for a read that has neither answered nor failed.
- Tests: `rpc/delegation-client.test.ts` (settings read cases, a defect behind the fallback stays
  observable), `query/options/delegation.test.ts` (a failing read is the query error; a page that mounts
  after it failed does not ask again), a new `features/delegation/delegation-load.test.ts`, a new
  `features/delegation/delegation-settings-failure.test.ts` (the decision as a table, and over the sequence
  of browser read states through the page's own rune module), `features/delegation/delegation-render.test.ts`
  (a served failure renders the message and a Retry, not the loading sentence, with one live region), and
  three cases appended to `e2e/delegation.spec.ts` (first read fails then Retry; a failed re-read keeps the
  workbench and the draft; a Retry that fails again keeps its region and focus and the alert says so).
- Limit: the page's wiring of the decision (one call of `createDelegationSettingsFailure` over its settings
  query) has no test of its own: the server render test and the browser cases reach it, and the hand-over
  from a served failure to the hydrated browser read is covered by reading.
- Left as a follow-up: the jobs reads (`jobs`, `job`, used by `features/work/delegations/**`) and the
  mutations still answer `DelegationClientResult`; converting the jobs read is its own item.

## Execution note (2026-12-07): Packet E, step E4, the Delegation jobs read

The follow-up the E2 note names: the Delegations section of Session intake (`/work/sessions`) read the recent
jobs as a value (`{ ok: false }`) that Query cached as a success, so a failure said "Delegations unavailable
({tag}: {message})." with no Retry, and a failed poll replaced a list already on screen. The packet's STOP is
lifted for this read, as it was for the settings.

- Client (`apps/web/src/lib/rpc/delegation-client.ts`): `jobs` answers `DelegationJobsOutput` and rejects
  every failure. The settings read's error class and failure builder are generalised rather than doubled:
  `DelegationSettingsReadError` is renamed `DelegationReadError` (the settings files changed their imports
  only), and one `read` helper serves both reads. A defined error keeps its tag, message and reason; anything
  else keeps the jobs read's fixed text, "Delegation jobs are unavailable.", with the oRPC code the settings
  fallback gets (`Unavailable` for an expected transport failure, `UNEXPECTED` otherwise); an abort, the
  caller's or the transport's, is re-thrown as itself. The job detail and the commands keep
  `DelegationClientResult`.
- Query (`query/options/delegation.ts`): the jobs options take the output as data and the failure as the
  query's error; `delegationJobsHaveLive` reads the output. A failed re-read keeps the list Query had, and the
  poll goes on at the interval that kept list implies (5 s while a listed job is live, 30 s otherwise; 30 s
  with no list). `retryOnMount` is false for a failure younger than the stale time (30 s) and true for an
  older one: there is no prefetch of the jobs, but the query stays cached when the section is left, so a
  section mounted again soon after its read failed shows that failure and its Retry instead of saying
  "Reading delegations…" and asking again, while one mounted after an older failure asks again rather than
  present it as current (the same age rule as a kept list). The poll, Retry and the invalidation after a
  cancel or an acceptance always ask again.
- Decision (`features/work/delegations/work-delegations-model.ts`, `workDelegationsShown`): over the failure
  the section keeps (`createRetainedQueryFailure`, through a Retry and the poll's re-reads, until a read
  answers) and the list Query holds. The failure is shown whether or not a list is kept, above it when there
  is one; the section says "Reading delegations…" only with neither a list nor a failure, so never of a read
  that has already failed. There is no served failure: the document load reads no jobs and the query is
  disabled on the server, so the server HTML says "Reading delegations…" and the browser reads on hydration.
  Adding a server read of the jobs would be a load and dehydration change, not made here.
- Section (`features/work/delegations/work-delegations.svelte`): the failure is the query's only, shown
  through `WorkReadFailure` (unchanged; its Retry is `refetchAll` over the section's jobs options) with the
  label "Delegations". The alert says "Delegations could not be read: {message} This does not establish that
  there are no delegations.", plus " Retry failed." after a failed Retry; {message} is the server's message,
  "Delegation jobs are unavailable.", or "The request did not complete." for an error that is not a
  `DelegationReadError`. The region says "Delegations is temporarily unavailable." (shown, not announced).
  The "Delegations are unavailable." and "Delegations unavailable ({tag}: {message})." branches are gone. The
  `jobs` prop (a test render seam) narrows to `DelegationJobsOutput`; failure renders go through a query
  client the fixture is handed.
- Tests: `rpc/delegation-client.test.ts` (jobs read: the output, defined errors, the fallback judged as the
  settings fallback is for each cause, aborts); `query/options/delegation.test.ts` (a failing read is the
  error with no data and polls at 30 s; a failed re-read keeps the list and polls at its interval; a section
  that mounts after a fresh failure does not ask again, one that mounts after an older failure does); a new `features/work/delegations/work-delegations-failure.test.ts`
  (the decision as a table, and over sequences of a real Query observer with `WorkReadFailure`'s Retry);
  `work-delegations.ssr.test.ts` (reading on the server; a first failure, a kept list under a failed re-read,
  fixed text, one live region, through a seeded query client); three cases appended to `e2e/work.spec.ts`
  (first read fails then Retry; a Retry that fails again; a failed poll keeps the jobs with the failure above,
  and the next answering poll removes it), axe clean on the failure states.
- Limit: a Retry that answers removes the region, and focus falls to the page body as on the other Work
  surfaces (`WorkReadFailure` takes no `recoveredFocus`; not changed here).
- Left unread: one job's detail (client `job`, `delegationJobQueryOptions`, `delegationJobIsLive`) has no
  reader in `apps/web/src` outside tests; it was not converted (a dead-code item, not this one).

## Execution note — 2026-12-07, the unavailable region states only what it knows

Note (a) of the retry reviews: the shared unavailable region said "<label> is temporarily unavailable."
whatever the failure. It is given no failure kind and shows a server refusal, an unreadable or incompatible
store, a failed chunk import and a render error alike; a render error repeats with the same data and an
incompatible store does not pass on its own, so "temporarily" was a promise the region cannot keep.

- Rule: the shared region says "<label> is unavailable." and, after a failed Retry, "<label> is unavailable.
  Retry failed. Try again." (`shell/unavailable-region-retry.ts`, `unavailableRegionStatus`). The render
  failure status of `shell/recoverable-region.svelte` and the compact Retry's tooltip of
  `shell/unavailable-region.svelte` ("<label> is unavailable. Retry.") use the same base sentence. New copy,
  offered for the operator's reading.
- No caller passes or owns a failure kind (Skills, Machine fleet, Provider quota, Report view, Delegation
  settings, the Work reads, the render boundary), so none relies on the word.
- Left unchanged, same words but owned by a site that names its failure or by the server: the report request
  refusal, `report/core/report-errors.ts` ("Report data is temporarily unavailable."),
  `report/actions/quota-history-owner.svelte`, `sessions/detail/session-detail-chunk-retry.svelte`, and the
  server messages of `lib/server/rpc/report.ts` and `lib/server/rpc/handler.server.ts`.
- Tests: `shell/unavailable-region-retry.test.ts` (new: the sentence with and without a failed Retry),
  `shell/unavailable-region.ssr.test.ts` (new: the rendered status and the compact tooltip); the expected
  sentence updated in `destination-modules.surface.test.ts`, `work-delegations.ssr.test.ts`,
  `e2e/region-recovery.spec.ts`, `e2e/report-module-retry.spec.ts`, `e2e/dashboard.spec.ts`,
  `e2e/delegation.spec.ts` and `e2e/work.spec.ts`.

## Execution note — 2026-12-07, stale dimming keeps text contrast (later packet)

- Premise held at `b9546b58`: a stale report region (a filter or range request held, or failed
  and not yet retried) was dimmed with `opacity: 0.5` on the whole region. No browser test scanned
  the page in that state. New rows in `apps/web/e2e/dashboard.spec.ts` run axe on the stale overview
  region (`color-contrast`) and on the whole page (axe's default rule set, which leaves out its
  experimental rules), held and failed, in light and dark.
  At the base they fail with `color-contrast` on 138 nodes in light mode and 94 in dark mode.
- Treatment: the text keeps its colours, so its contrast is the current one. The region is marked by
  a dashed `lineStrong` frame (an `::after` of the region, 2px). The overview's frame starts 12px
  below the region's top (Panda spacing token `3`, an existing theme token), clear of the chip row's
  controls that end where the region begins; it stays level with the region's bottom and 8px outside
  its sides. The panels (Sessions table, Analysis panel) keep their frame level with their top: their
  first controls (the toolbar, the tab list) start at that edge, so the frame's top runs along the top
  of those controls with no gap to the chip row above. The 180 ms wait sits on the stale selector of
  the region, and the `::after` that paints the frame takes it (`transition-delay: inherit`); the frame
  fades by opacity, because forced colours repaint a transparent border. The tests pin the wait on the
  `::after`: at onset (in the same task the region turns stale, the frame's opacity transition is still
  inside its 180 ms delay and the `::after` computed `transition-delay` is `0.18s`) and at release (once
  the request lands and the region is current, the `::after` computed `transition-delay` is `0s`, so the
  frame leaves at once). At release the tests also pin the frame's 120 ms fade: the `::after` computed
  `transition-duration` is `0.12s`. `lineStrong` against `canvas`: 3.42:1 light, 4.35:1 dark (WCAG
  1.4.11 asks 3:1). The rows also check the frame (dashed, opaque, at least 3:1 against the page
  canvas), that it is gone once the request lands, and that a current region shows no frame under
  forced colours. The held overview row asserts the frame clears the chip row's lowest control by at
  least 4px (with at least one control measured), sits above the region's first line of text, and
  keeps `bottom: 0`, `left: -8px`, `right: -8px`. The same scans (region `color-contrast`, and the
  whole page with axe's default rule set) and frame checks cover the Sessions table and the Analysis
  panel while a filter request is held, in light and dark.
- Rejected: a lighter dimming. The faintest text (`faint` on `surfaceMuted`) stays at 4.5:1 only
  down to opacity 0.96 in light mode, too faint to see. Dimming only the charts would need its own
  3:1 check for each series colour, and the stale figures are mostly text.
- No design-system token added; no ADR (the frame is local to the report region).

## Execution note (2026-12-07): project groups compare-and-swap in the engine

The later packet recorded by the reviews of packet H ("project groups
compare-and-swap in the engine") ran on branch
`project-groups-replaced-only-from-current-groups` from `076ae0b7`, and closes
the three packet H limits of the #155 squash message (the broad refusal with a
detail open; the engine checks no revision; the event-lag window).

- The engine accepts `replace-project-groups-by-reference` only when the
  config's project groups equal those of the served revision the command
  names, compared inside the locked config update; otherwise it refuses with
  the new control error code `project-groups-stale` and writes nothing. An
  unknown source reference gets the same code. The protocol version is
  unchanged. ADR 0116 records the rule.
- The web answers that code on `projectGroup.save` with the declared
  `Conflict` and one sentence; a refused save keeps its draft and asks the
  report again.
- The browser probe of packet H (`ReportGroupsRead`,
  `saveProjectGroupsAtRevision`, `reportDestinationReadSinceInvalidation`,
  `readRevision`) is deleted; `createProjectGroupSave` stays.
- The editor saves only from the groups of the revision it names. Its list
  is read again whenever the revision on screen changes, even when the groups
  array is the same one (`projectGroupEditorListAfterView`; the breakdown
  passes the revision down to the editor). After its own accepted save, while
  the view still shows the revision that save was built on, a later editor
  save is refused on the client with the same sentence and not sent
  (`createEditorProjectGroupPersist`). Sent at that revision, or sent from its
  own write at a later revision whose groups equal the older ones, it would
  be accepted and undo another writer's change.
- Remaining limit: after one's own accepted save, a second save from the same
  view is refused until the view shows the first save's publication (with a
  detail open, until it closes). A view held on a superseded revision past its
  five-minute served-revision TTL is refused the same way, with the same code,
  until it reads again.

## Execution note (2026-12-09): project groups compare-and-swap, closing fix

After an accepted save, the editor keeps its own write only while its list is
still the one the save was built from: read at the revision the save named,
which the editor reads before it sends the save
(`projectGroupEditorListAfterSave` takes that revision). A live save stays
pending until the read it triggers has landed; when that read lands on another
writer's later revision, the list has already been read again from the view
and stays what the view gave, so the next save cannot undo that writer's
change. Rows in `project-group-editor-list.test.ts`: the view moves to another
writer's revision while the save is pending; another writer puts the older
groups back while it is pending; the read-back lands on the save's own
publication; a session detail holds the view (the editor's own write, refused
for a later save as before). The browser row "an accepted project group save
whose read-back lands on another writer revision lists that writer groups"
holds the save's answer while a second tab changes the groups. ADR 0116
decision 5 and its remaining limit now also say that, while a session detail
holds the view, a retry after a refused save is refused until the detail
closes, unless the config's groups return to the ones that view shows;
decision 7 now says when the editor keeps its own write.

## Execution note (2026-12-10): Packet E, the focus a Work read failure's Retry held

The residual the E4 note names ("a Retry that answers removes the region, and focus falls to the page body as on
the other Work surfaces"). On the Work pages a keyboard or screen-reader user who pressed Retry on a failed read
lost focus to `<body>` when the read answered and the failure left: the next Tab started at the top of the
document and nothing said where the reader was.

- Rule: a Retry of a Work read failure that holds focus when its failure leaves the page, whether its own Retry or
  another read made the read answer, hands focus to the named container of what came back, at the place of the
  failure. Focus is never moved when the reader had put it anywhere but `<body>` or nothing, and never to an
  element that is disconnected, hidden (`checkVisibility()`) or inside `[inert]`. Reason: the rule the report,
  the Delegation settings and `RecoverableRegion` already apply, and ADR 0013's equivalence (a pointer user sees
  what came back; the keyboard and screen-reader user is put on it). No status line is added: focus on a named
  container is the one signal, and the failure's alert leaves with the failure.
- Where it lives: once, in `shell/unavailable-region.svelte` (`recoveredFocus`). The existing path inside `retry`
  is unchanged in its conditions (it held focus when the Retry started, the Retry did not fail, focus is on
  nothing); the new background path runs from `onDestroy` when the Retry button held focus at removal, pressed or
  not, then waits one `tick()` for what replaces the region. Both go through one `handOnFocus`, which focuses at
  most once. Callers without `recoveredFocus` see no change.
- Browser event order behind the background path (Chrome, observed with a browser probe on the Delegations
  section, not assumed): when Svelte removes the focused Retry, the button receives `blur` then `focusout`
  synchronously, with `relatedTarget` null, `isConnected` still true during dispatch and `document.activeElement`
  already `<body>`; a microtask queued from those handlers sees the button disconnected; `onDestroy` runs after
  the removal. So the region keeps whether its Retry holds focus from the button's own `focus`/`blur` events: a
  `blur` with a `relatedTarget` releases it at once, a `blur` without one releases it only if the button is
  still connected and no longer the active element a microtask later (the reader moved focus to nothing), never
  on a removal and never on a window blur (the button stays the document's active element while the window is
  unfocused, so a background recovery then still hands focus on).
- `WorkReadFailure` (`work/work-read-failure.svelte`) takes one REQUIRED prop, `recoveredFocus: () => HTMLElement
  | null`, passed straight to `UnavailableRegion`, as `SettingsReadFailure` does. The E2 note's objection
  ("extending it would add a second Retry path and optional props to a Work component") is answered: the prop is
  required, so the type check names any caller left out, and the Retry path is unchanged (still `refetchAll`).
- Callers and targets:
  - `/work/sessions`, declared outcomes, first read failed (no ranking yet) and refresh failed (ranking kept
    below): the ranking root `[data-work-board]` (`attention/work-attention-board.svelte`), now a `section`
    named "Declared outcomes ranking" with `tabindex="-1"`, exposed by the board as `rankingElement()`. Not
    "Declared outcomes": while a refresh failure shows, its unavailable region is already a landmark of that name.
  - Same, refresh failed with the root drawer open (narrow viewport): the drawer's dialog content, named
    "Selected root", found from the drawer body with `closest('[data-scope="drawer"][data-part="content"]')`. It
    is focusable as rendered (Zag gives it `tabindex="-1"`) and stays inside the focus trap; no markup change.
  - `/work`, a task that failed (refresh with the task kept, or "Task unavailable"): `aside[data-work-pane]`
    ("Task detail") beside the list, `main[data-work-threads]` on the full page. No markup change.
  - `/work`, task list, Disk checkout list and Timeline: `main[data-work-threads]`. `WorkDiskView` and
    `WorkTimelineView` own no container, so each takes a required `recoveredFocus` from the threads page. No
    markup change.
  - Session intake Delegations: `section[data-work-delegations]` (already labelled by its "Delegations" heading),
    `tabindex="-1"`.
  - Routing context: the "Review this work" section of `attention/work-attention-detail.svelte`, `tabindex="-1"`.
    `WorkRouting` finds it with `closest()` from its own root rather than taking a prop: its only render site is
    that section, and the detail component was in scope for its `tabindex` only.
  - Review attempts: `section[data-work-attempts]` (labelled "Review attempts"), `tabindex="-1"`.
  `tabindex="-1"` gives programmatic focus only, no new Tab stop.
- Tests (browser seam, `toBeFocused`): `e2e/work-e2e-fixture.spec.ts` (first read and refresh answer on Retry,
  the refresh answers on its own with Retry focused, the drawer case, focus moved elsewhere during a pending
  Retry and during a background answer stays there, axe clean after recovery); `e2e/work-threads.spec.ts` (task
  beside the list, full-page task refresh, task list, focus moved elsewhere stays, axe clean after recovery);
  `e2e/work-lenses.spec.ts` (Disk, and a first Timeline failure case); `e2e/work.spec.ts` (Delegations: Retry,
  poll answering with Retry focused, the two converse cases, axe clean); `e2e/work-attempt-production.spec.ts`
  (routing context and review attempts, production config only, CI's `test:e2e-production`). Each positive case
  fails on the base with focus on `<body>`.
- Not covered: the report and Delegation settings callers gain the background path through the shared region but
  have no browser case of their own for it; `report/core/report-status.svelte` keeps its own copy of the rule
  (merging it into `UnavailableRegion` is a report refactor, left as a follow-up); focus and status after a review
  attempt release are another control (159-H residual 5). Focus that the reader left on a control removed with
  the failure itself (for example the "Close" link of "Task unavailable") also falls to nothing and is not handed
  on: only the Retry's focus is.
