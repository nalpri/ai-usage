# Plan 137: Read Work on one snapshot, assemble its rows at one seam, interpret it in one module

> **Executor instructions**: This plan is a program of six packets (A–F). One
> packet per agent, in the order and parallelism given in "Packet status".
> Stay inside the packet's write scope. Run every verification command and
> confirm its expected result before the next step. If a STOP condition occurs,
> stop and report; do not improvise. Packets E and F each start with an
> operator decision: do not start them until the decision is recorded in this
> plan's execution notes by the operator or the orchestrator. Do not edit
> `plans/README.md` unless your brief tells you to.
>
> **Drift check (run first)**:
> `git diff --stat bd020477..HEAD -- packages/usage-store/src/connections.ts packages/usage-store/src/work-thread-rows.ts packages/usage-store/src/work-thread-reads.ts packages/usage-store/src/work-thread-session-evidence.ts packages/usage-store/src/work-session-join.ts packages/usage-store/src/testing.ts packages/usage-store/src/reader.ts packages/report-data/src/work-thread-read.ts packages/report-data/src/work-thread-requests.ts packages/report-data/src/work-attention-read.ts packages/report-data/src/work-context-read.ts packages/report-core/src/work-thread-situation.ts packages/report-core/src/work-thread-view.ts packages/report-core/src/work-attention-interpretation.ts packages/web-contract/src/work.ts packages/web-contract/src/work-threads.ts apps/web/src/server/work-threads.server.ts apps/web/src/server/work-threads-e2e-fixture.server.ts apps/web/src/server/work-attention.server.ts apps/web/src/lib/server/rpc/work.ts apps/web/src/lib/server/rpc/work-threads.ts apps/web/src/lib/rpc/work-threads-client.ts apps/web/src/lib/rpc/work-attention-client.ts apps/web/src/lib/features/work`
> Plan 133 packet D and plan 138 packets A–G land before this plan and touch
> some of these files (plan 138 packets E4, H and K wait for this plan). On any change, re-locate every cited symbol by name and compare the
> excerpts below with the live code; a symbol that no longer exists, or an
> excerpt whose logic changed, is a STOP.

> **Note 2026-12-05 (#111).** PR #111 merged to `main` as `7fb0a9f1`, after
> this plan was written and before it was executed. It changed four files in
> the drift-check list: `apps/web/src/lib/server/rpc/work-threads.ts`,
> `apps/web/src/lib/rpc/work-threads-client.ts`,
> `apps/web/src/lib/features/work/work-thread-model.ts` and its test. This
> known change is not a STOP by itself. Read the plan as follows.
> - Packet D, current state: the two RPC files now send list and detail
>   through one `read` helper each (server `:34-55`, client `:84-103` with
>   `transportFailure` at `:67-82`), replacing the catch-alls cited at
>   `:28-43` and `:59-80`. Both helpers still return the `ok: false` envelope,
>   but the message now names the cause.
>   - Server, when the reader throws: "The web server failed while reading
>     tasks; its output names the cause. Retry, or restart it if this
>     persists."
>   - Server, when the contract rejects the answer: "The task data does not fit
>     what this version can display; its output names the cause."
>   - The server logs both causes with `console.error`; the command catch logs
>     too.
>   - Client: a defined `ORPCError` keeps its message. An undefined one gets
>     "The web server failed while answering (HTTP n). Its output names the
>     cause." for a 5xx, or "The web server refused this request (HTTP n);
>     …" for a 4xx.
>   - Client: a `TypeError` whose message matches `NETWORK_FAILURE_PATTERN`
>     (now exported from `apps/web/src/lib/features/shell/prefetch-errors.ts`)
>     reads "could not be reached". Any other transport throw reads "sent an
>     answer this page cannot read", and a parse failure reads "answered in a
>     shape this page does not read".
>   - "Tasks are unavailable." and "This task is unavailable." are gone from
>     production code. "Tasks are unavailable." survives as a fixture string
>     in `apps/web/src/lib/features/work/timeline/work-timeline-load.test.ts`
>     (`:86`, `:237`, `:244`), which packet D's `readWorkTimeline` change
>     rewrites. The attention router and client are unchanged.
> - Step 2: where it names the RPC fallback messages, use #111's two server
>   messages, and keep the server log of the cause.
> - Step 3: still remove the catching and the envelope, but keep the causes
>   #111 tells apart visible on the error the page reads. A defined error keeps
>   its message; an unreachable server, a 5xx, a 4xx and an unreadable answer
>   each stay named. Falling back to one generic sentence would undo #111. If
>   keeping them needs a design this plan does not give, STOP and report.
> - Tests: #111 added `apps/web/src/lib/server/rpc/work-threads.test.ts` and
>   `apps/web/src/lib/rpc/work-threads-client.test.ts`. Extend them instead of
>   creating new files; their envelope assertions become rejection assertions.
> - `work-thread-model.ts`: `localMarkerKey` now reads the marker's own
>   `checkoutPath` first, and a new `urlText` bounds the `project`, `q`,
>   `cursor` and `start` URL inputs to the contract's limits. Lines after
>   `localMarkerKey` move down by 18, and no logic this plan cites changed:
>   `:970` is now `:988`, `:915-922` is now `:933-940`, and `:963-970` is now
>   `:981-988`. In `work-thread-model.test.ts`, `:1825` is now `:1848`.

## Status

- **Priority**: P2
- **Effort**: L overall (A: M, B: L, C: S–M after its measurement, D: M, E: S, F: M–L)
- **Risk**: MED. A changes how every Work read reaches SQLite; B rewrites the
  synthetic Work fixture, so default Work e2e expectations can move; D and F
  change the `workThreads`/`work` wire shapes.
- **Depends on**: plan 133 packet D (corrupt Work events skipped and counted
  as `skippedEvents` inside the same reads) lands first. Ordering with plan
  138: plan 138 packets A–G first, then this plan, then plan 138 packets E4, H
  and K, which wait for this plan. Plan 143 (PERF-02, session
  identity columns) and plan 145 (ARCH-09, store unit of work) build on packet
  A and must run after it.
- **Category**: tech-debt and perf (architecture)
- **Planned at**: commit `bd020477`, 2026-12-03
- **Origin**: two-pass audit of 2026-12-03 (read-only, main at bd020477)

## Why this matters

A Work list read (`/work`) opens at least 17 separate read-only SQLite
connections, each on its own WAL snapshot, so one page can mix a thread list
from before a collection cycle with facts from after it, and every open
repeats the reader's schema validation. The Work timeline repeats that read
up to 20 times a minute per tab. The rules that turn stored records into a
Work row live once in `report-data`, but the synthetic runtime (default e2e
suite and demo) re-implements them, so the default Work specs test the
fixture, not production. Finally, "what is this task waiting for" is computed
only in the browser, from parts spread over report-core and the web model,
and one Claude Desktop declaration (`review_ready` with no action) is a
request in one reading and not in the other. After this plan a Work read is
one snapshot, row assembly is one exported pure function both runtimes call,
failures travel one channel, and the served row carries its own reading.

## Packet status

| Packet | What | Findings | Status |
|---|---|---|---|
| A | One read snapshot per Work read | K14, P09 | MERGED to main as #147 (`c75366ca`, 2026-12-07) |
| B | Work rows assembled from records at one seam; the fixture supplies records | ARCH-02 | MERGED to main as #152 (`841e7f6c`, 2026-12-07) |
| C | Measure, then stop paying for rows and overviews nobody uses | PERF-03, K17 | MERGED to main (steps 0 and 1) as #191 (`20c6408a`, 2026-12-09); steps 2 and 3, and the later item "activity once per lens", closed after a measurement with no code change (execution notes of 2026-12-09) |
| D | Work read failures travel as typed errors only | DEBT-02 | MERGED to main (D1) as #155 (`d4f30d66`, 2026-12-07) and #166 (`0833f005`, 2026-12-07), (D2) as #198 (`d3ed2716`, 2026-12-09) |
| E | One request predicate and one list of settling interpretations | A1, ARCH-03 (request half) | MERGED to main as #162 (`19b9f66d`, 2026-12-07) and #182 (`ffcbc604`, 2026-12-07) |
| F | The served Work row carries its reading | ARCH-03 (reading half), K30 item 4 | MERGED to main as #202 (`332bf8ce`, 2026-12-09) |

Order and parallelism:

- A first. B after A (both rewrite `packages/report-data/src/work-thread-read.ts`).
- C after B (same file, plus the contract file D touches: run C and D serially, either order).
- D may run in parallel with A or B: it touches `packages/web-contract` and
  `apps/web` RPC/server/client files, not the store or `report-data`. It
  shares `apps/web/src/server/work-threads-e2e-fixture.server.ts` with B only
  through the `WorkThreadServerPorts` interface, which D does not change.
- E after A (A wraps `queryWorkAttention`, E edits the same file).
- F last: it needs B's assembly seam and E's predicate.

## Findings covered

| Label | Statement | Resolved by | Audit evidence / what this plan confirmed |
|---|---|---|---|
| P09, K14 | `queryWorkThreadList` opens 11+ reader connections on separate snapshots; the Work `read()` helper opens no transaction | A | re-read. Confirmed and corrected upward: a non-empty page opens at least 17 readers, an empty page 10, a detail read about 10 (enumerated in A). `read()` at `packages/usage-store/src/work-thread-rows.ts:298-322` opens a reader per call, no transaction |
| ARCH-02 | Work rows assembled at one seam; the e2e fixture re-implements the read | B | re-read. Confirmed: `toRow` at `apps/web/src/server/work-threads-e2e-fixture.server.ts:935-1011`, fact events at `:654-677` without the merge-closure window of `packages/report-data/src/work-thread-read.ts:559-621` |
| PERF-03 | The Work timeline re-walks up to 20 pages every 60 s; each page recomputes list-level parts the client drops | C | re-read, not measured. Confirmed `TIMELINE_MAX_PAGES = 10` per tab (`work-timeline-load.ts:11`), 60 s interval and focus refetch (`apps/web/src/lib/query/policies.ts:92-99`), first page's parts kept only (`work-timeline-load.ts:68`) |
| K17 | `work_threads.last_activity_at` and its two indexes written, never read; activity computed before the LIMIT | C (perf half), Operator decision 3 (column) | re-read. Column confirmed write-only. Corrected: ordering by derived activity before pagination is ADR 0078's decision; the waste is materializing activity for rows the WHERE then discards |
| DEBT-02 | Work RPC failures travel through two channels | D | re-read. Confirmed for `work.attention`, `workThreads.list`, `workThreads.detail` (envelope plus declared oRPC errors, catch-alls at three layers). The other 6 of the audit's 9 are scoped in D's design decision |
| A1 | `review_ready` with no action is a request in one interpretation and not the other | E | re-read. Confirmed at three sites; framed as an ADR conflict (0082 vs 0056), not a plain bug |
| ARCH-03 | One Work interpretation module | E (predicate, settling list), F (served reading) | re-read. Confirmed: sole production caller of `deriveWorkThreadSituation` is `apps/web/src/lib/features/work/work-thread-model.ts:970`; settling lists at three sites |
| K30 item 4 | A Work thread with zero links reads "ready to close" | F step 1, Operator decision 2 | re-read. Corrected: only for intent `analysis` or `review`; the web copy and a test say it is intended. Product decision |

## Operator decisions

These need product intent. Each lists the recommended default and what each
option changes in the steps.

1. **Is a Claude Desktop `review_ready` declaration without `needs_action` a
   request?** (A1, packet E.) ADR 0082 decided, for Work threads: "A Desktop
   declaration is a request only when it names an action (`needs_action`),
   whether its status is `blocked` or `review_ready`." ADR 0056 (Work
   attention) still lists "a review request" among requests, and the code of
   the attention board and of `work.context` follows 0056.
   - **(a) Recommended**: the ADR 0082 reading everywhere. Effect: the Session
     attention board (`/work/sessions`) and `work.context` (CLI, MCP) stop
     listing such a root as a human request; it becomes a report. Steps: E
     uses the 0082 predicate; amend ADR 0056 with an "Amended by" line and a
     dated amendment paragraph, and add 0056 to ADR 0082's "Amends" line.
   - **(b)**: a review-ready report is a request for Session roots and not
     for Work threads. Steps: E still extracts the predicate into report-core
     but exports two named predicates with a comment saying why they differ;
     amend ADR 0082 to scope its first bullet to Work threads.
2. **May an analysis or review task with no evidence at all suggest "ready to
   close"?** (K30 item 4, packet F step 1.) Today
   `packages/report-core/src/work-thread-situation.ts:421-424` returns
   `ready-to-close` / `no-remainder` for intent `analysis` or `review` when
   nothing remains, even with zero links (a task created a minute ago). The
   web copy says "An analysis can be enough. No branch, PR or ticket is
   required." (`work-thread-model.ts:915-922`).
   - **(a) Recommended**: an end is suggested only when at least one linked
     session was read (`sessionCount + delegatedSessionCount > 0`) or one
     marker carries a successful read; otherwise `undecided` / `next-step`.
     This is ADR 0092 point 5 ("Absence is not asserted through an unread
     source") applied to the no-evidence case. Steps: F step 1 adds the guard
     and amends ADR 0092 with one sentence under point 5.
   - **(b)**: keep: the intent is the operator's own statement. Steps: F step 1
     only adds a test that pins the current behaviour with a comment naming
     this decision.
3. **What happens to `work_threads.last_activity_at` and its two indexes?**
   (K17.) The column holds the latest operator-command time
   (`saveThread` writes `thread.updatedAt` into it,
   `packages/usage-store/src/work-thread-rows.ts:129-160`), nothing reads it,
   and `idx_work_threads_activity` / `idx_work_threads_scope`
   (`work-thread-schema.ts:41-43`) index it. ADR 0075 makes dropping columns
   or indexes a `user_version` bump with a backup and a joint web/engine
   upgrade.
   - **(a) Recommended**: no schema change. Packet C adds a schema comment
     that the column is the last operator-command time, not activity (ADR
     0078 derives activity at read). Packet C's predicate push-down makes the
     `follow_state` prefix of `idx_work_threads_scope` useful again.
   - **(b)**: drop both indexes in a schema-6 migration following
     `docs/local-store-upgrade.md`. Adds a migration step, a version bump, a
     migration test, and an operator upgrade with backup. Write cost saved:
     two index updates per operator command, which is negligible.
   - **(c)**: maintain it as real activity. Every fact writer (Desktop
     registry, PR, Jira, served rows) would have to update `work_threads`.
     Not recommended: it couples every source to Work threads.

## Design decisions (binding on the executor)

1. **One snapshot is an ambient reader, not a new parameter.** Packet A adds
   `withUsageStoreReadSnapshot(dbPath, effect)` to
   `packages/usage-store/src/connections.ts`. It opens one reader through the
   existing `withUsageStoreReader` (so the test seam
   `setUsageStoreConnectionsForTesting` keeps working), starts a deferred read
   transaction, and provides a fiber-local `Context.Reference` holding
   `{ dbPath, db }` while `effect` runs. `withUsageStoreReader` first reads
   that reference: for the same `dbPath` it runs `use(db)` on the held
   connection without opening or closing; otherwise it opens as today. Reason:
   all Work store reads already go through `withUsageStoreReader` (directly or
   via `read()`), so no store function signature changes, and plan 145 can
   later widen the same mechanism into its unit of work. Precedent for a
   fiber-local reference: `currentWideEventHop` in
   `packages/effect-runtime/src/wide-event.ts:77-82` and its provision in
   `packages/effect-runtime/src/measured.ts:40-46`.
2. **Readers that start their own transaction use a savepoint helper.**
   `BEGIN` inside an open transaction fails in SQLite. Packet A adds one
   helper in `connections.ts`, `withinReadTransaction(db, use)`, implemented
   with `SAVEPOINT usage_store_read` / `RELEASE usage_store_read` (and
   `ROLLBACK TO` then `RELEASE` on failure). Standalone it behaves as
   `BEGIN`/`COMMIT`; inside a snapshot it nests. Convert only the readers a
   Work read reaches: `queryWorkThreadSessionEvidence`
   (`work-thread-session-evidence.ts:644`, `:672`) and
   `queryRecentServedHarnessSessions` (`work-session-join.ts:427`). Other
   `BEGIN` readers stay as they are; a future caller that joins one to a
   snapshot fails loudly with SQLite's "cannot start a transaction within a
   transaction", which is the intended visible failure.
3. **Not found is an answer.** A detail read for an unknown thread returns
   `null` data, not an error. Reason: the store already answers `null`
   (`queryWorkThreadDetail` returns `null`, `work-thread-read.ts:1174-1176`),
   and `NotFound` is not in `publicErrorMap`
   (`packages/web-contract/src/errors.ts:30-38`); adding a public error family
   for it is not worth it. The page must then render that answer: today
   `work-threads-page.svelte` shows the detail, the error or a loading state
   (the `{#if detail}` branch near `:487`, error from `:171-179`), so a `null`
   answer would spin forever. Packet D adds an explicit not-found branch with
   the current wording "This task could not be found."
   (`work-threads.server.ts:127`).
4. **Command refusals stay results.** `workThreads.command` keeps its
   `ok: false` result with `failure` (`not-found`, `revision-conflict`, …):
   ADR 0063 states "a stale revision is a typed `revision-conflict`", and
   `bindLiveWorkThreadPorts` documents "A refused change … is an answer of the
   engine, not an error" (`work-threads.server.ts:62-65`). The same holds for
   the typed refusals of `workAttempts.start` (`reason`) and
   `workAttempts.release*` (`result`). Only availability and demo failures
   (`Unavailable`, `ForbiddenDemo`, `IncompatibleStore`) move to typed oRPC
   errors. Packet D covers the three Work reads; the availability envelopes of
   `workAttempts.list`, `workAttempts.start`, `workAttempts.release*` and
   `workRouting.qualify` follow the same recipe in D's last step.
5. **The reading is computed per read and never persisted** (CONTEXT.md,
   "Interpretation": "It is never persisted and never shown as a fact"). F
   serves it with each row from the same `now` (`generatedAt`) and the same
   source statuses as the page; the web keeps wording, URL state and the
   lifecycle rail (`threadLifecycle`, which carries words).
6. **No new package entry point.** The pure assembly is re-exported from the
   existing `@ai-usage/report-data/work-thread-read` entry. The one new
   `usage-store/testing` export (`setUsageStoreConnectionsForTesting`) is the
   existing test seam made reachable from `report-data` tests.
7. **No new `legacy, plan 127` suppression.** Where a moved function already
   carries one, it moves with the function; a new function must meet the
   cognitive-complexity cap of 20 and the 1,000-line file cap.

## Findings re-checked and dropped

- "Two settling interpretation kinds have no producer, delete them"
  (ARCH-03 detail): confirmed that nothing produces `request-handled-elsewhere`
  or `earlier-request-answered` (only vocabulary and consumers:
  `packages/report-core/src/work-attention.ts:1319-1321`,
  `packages/report-data/src/work-context-read.ts:59-65`,
  `apps/web/src/lib/features/work/work-attention-model.ts:438-442,547-552`),
  but ADR 0056 decides `request-handled-elsewhere` and ADR 0058 lists all five
  kinds in the `work.context` answer (`schemaVersion` 1). Deleting them is a
  wire and ADR change with no user benefit. Kept; E only gives them one list.
- "CLI and MCP read the old attention, not Work threads" (ARCH-03 detail): by
  design (ADR 0058: `work.context` is a projection of Work attention).
  Exposing thread readings to harness sessions is plan 151 (DIR-03). The stale
  ADR 0063 clause saying the CLI reads Work threads is plan 141.

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Format and autofix | `bun x ultracite fix` | exit 0 |
| Fast static checks | `bun run check` | exit 0 |
| Lint (boundaries, exports) | `bun run lint` | exit 0 |
| Type check | `bun run typecheck` | exit 0 |
| All package tests | `bun run test` | exit 0 |
| Build | `bun run build` | exit 0 |
| Full gate | `bun run verify` | exit 0 |
| One usage-store test file | `cd packages/usage-store && bun test src/connections.test.ts` | pass |
| One report-data test file | `cd packages/report-data && bun test src/work-thread-read.test.ts` | pass |
| One report-core test file | `cd packages/report-core && bun test src/work-thread-situation.test.ts` | pass |
| One web-contract test file | `cd packages/web-contract && bun test src/work-threads.test.ts` | pass |
| One web unit test file | `cd apps/web && bun --filter @ai-usage/design-system build && bun run dev:prepare && bun test src/lib/features/work/timeline/work-timeline-load.test.ts` (the two prepare steps once per session) | pass |
| Engine integration test (E) | `cd packages/usage-engine-runtime && bun test src/work-thread-requests.integration.test.ts` | pass |
| One Playwright spec | `cd apps/web && bun --bun playwright test e2e/work-threads.spec.ts` | pass |
| Work pagination suite | `cd apps/web && bun --bun playwright test --config playwright.work-pagination.config.ts` | pass |
| All default e2e | `bun run test:e2e` | pass |
| Demo e2e | `bun run test:e2e-demo` | pass |
| Bundle and client manifest | `bun run test:web-bundle` and, after `bun run build`, `bun run test:web-client-manifest` | pass |

Tooling pitfalls:

- Inside `.claude/worktrees/*`, `bun run check` inspects 0 files and reports
  success (until plan 140 lands). Run gates from the main checkout or a
  worktree outside `.claude/`.
- The e2e stack uses fixed ports shared by every worktree: never run two e2e
  suites at once.
- Agent shells may lack `node`; the repository expects Bun. Put a `node`
  shim that runs Bun on `PATH` rather than skipping hooks.
- Never open a store under `$HOME/.config/ai-usage`. Every test uses a
  temporary store, as `work-thread-read.test.ts` does (`fixture()`).

## Constraints every packet respects

- Two planes (ADR 0009): only `apps/usage-engine` writes the usage store; web
  and CLI read through `query_only` readers. A read snapshot is a reader
  transaction; it never writes.
- Contract-first browser boundary (ADR 0076): browser code imports only the
  oRPC contract and its client adapter; TanStack Query owns remote results,
  status and errors.
- Effect code: typed errors (`UsageStoreError`), bounded reads (the existing
  `WORK_THREAD_VIEW_BOUNDS`), no silent fallback.
- No store schema change, except under operator decision 3 (b).
- Tests assert through a store, model, HTTP or browser seam, never by reading
  a source file. No `.only` or `.skip`.

## Git workflow

- One branch per packet, cut from `main`: `refactor/work-read-snapshot` (A),
  `refactor/work-row-assembly-seam` (B), `perf/work-timeline-reads` (C),
  `refactor/work-read-errors` (D), `fix/work-request-predicate` (E),
  `refactor/work-thread-reading` (F).
- Conventional commits in the log's style, for example
  `refactor(usage-store): read a Work list on one snapshot` or
  `perf(work): read the task timeline overview once`.
- Stage explicit paths only (`git add <path> …`), never `git add -A`.
- Do not commit unless the operator asked; never push or open a pull request.
  No AI or agent attribution anywhere.

---

## Packet A — One read snapshot per Work read

### Current state

- `packages/usage-store/src/connections.ts:352-363` — `withUsageStoreReader`
  opens and closes a validated `query_only` reader per call, unless a test
  fixture is registered for the path:
  ```ts
  export const withUsageStoreReader = <A>(dbPath, use) => {
    const fixture = connectionsForTesting.get(dbPath)?.connections.withUsageStoreReader;
    if (fixture) { return fixture(dbPath, use); }
    return Effect.acquireUseRelease(openUsageStoreReaderDatabase(dbPath), use, (db) =>
      closeUsageStoreDatabase(dbPath, db));
  };
  ```
- `packages/usage-store/src/work-thread-rows.ts:298-322` — `read()` used by
  every `work-thread-reads.ts` query: one `withUsageStoreReader` per call, a
  table-existence probe, no transaction.
- `packages/report-data/src/work-thread-read.ts:1058-1165`
  (`queryWorkThreadList`) calls, each opening its own reader: page
  (`queryWorkThreadsPage`), `queryUsageLocalMachine`, `queryWorkThreadLinks`,
  `queryWorkThreadCombinations` (one per 100 ids, plus member links and events
  when members exist, `:402-433`), `queryWorkThreadSessionEvidence`,
  `readFacts` (`:481-554`: pull requests, Jira, checkouts, then
  `readWorkThreadNativeRequests` with one Desktop collection state per machine
  and one query per 100 sessions), `queryWorkThreadEvents`,
  `queryWorkFactRunStates`, `readCombineSuggestions` (suggestions plus Jira
  facts), `countWorkThreads`, `readJiraIntake` (intake plus Jira facts),
  `queryWorkThreadProjects`. At least 17 opens for a non-empty page.
  `queryWorkThreadDetail` (`:1167-1234`) follows the same pattern.
- Readers that already hold their own transaction:
  `work-thread-session-evidence.ts:644` (`db.exec('BEGIN')`, `COMMIT` in
  `finally` at `:672`) and `work-session-join.ts:427`
  (`queryRecentServedHarnessSessions`, used by the attention read).
- Precedent of a reader transaction on a `query_only` connection with
  rollback on failure: `queryUsageSyncFleet`,
  `packages/usage-store/src/machine-fleet.ts:256-290`.
- `queryWorkAttention` (`packages/report-data/src/work-attention-read.ts`,
  near `:1500-1545`) also chains several reads
  (`readDesktopSessions`, `queryClaudeDesktopCollectionState`,
  `queryRecentServedHarnessSessions`, `readExternalFacts`,
  `readDeclarationHistory`); `readWorkContext` (CLI and MCP) runs it.

### Write scope

`packages/usage-store/src/connections.ts`, `connections.test.ts`,
`work-thread-session-evidence.ts`, `work-session-join.ts`, `testing.ts`,
`reader.ts` (export the snapshot function);
`packages/report-data/src/work-thread-read.ts`, `work-attention-read.ts`,
`work-thread-read.test.ts`, `work-attention-read.test.ts`.

### Steps

1. **Snapshot primitive.** In `connections.ts` add the reference, the
   `withinReadTransaction(db, use)` savepoint helper and
   `withUsageStoreReadSnapshot(dbPath, effect)` per design decisions 1 and 2.
   The snapshot begins with `withinReadTransaction` semantics at the outer
   level (a plain deferred transaction is acceptable at the outermost level)
   and always ends it: commit on success, rollback on failure or interruption
   (use `Effect.acquireUseRelease` or `Effect.ensuring`, following
   `queryUsageSyncFleet`'s rollback). Make `withUsageStoreReader` reuse the
   held `db` for the same `dbPath`. Export `withUsageStoreReadSnapshot` from
   `reader.ts`.
   **Verify**: `cd packages/usage-store && bun test src/connections.test.ts` → the new tests below pass.
2. **Convert the two nesting readers** to `withinReadTransaction`
   (`work-thread-session-evidence.ts:644-672`, `work-session-join.ts:427`).
   **Verify**: `cd packages/usage-store && bun test` → pass, unchanged count apart from new tests.
3. **Wrap the Work reads.** Wrap the bodies of `queryWorkThreadList` and
   `queryWorkThreadDetail` in `withUsageStoreReadSnapshot(input.dbPath, …)`,
   then `queryWorkAttention`. Do not change any query or the dataset shape.
   **Verify**: `cd packages/report-data && bun test` → pass.
4. **Expose the test seam.** Re-export `setUsageStoreConnectionsForTesting`
   from `packages/usage-store/src/testing.ts` (design decision 6).
   **Verify**: `bun run lint` → exit 0.

### Tests

- `packages/usage-store/src/connections.test.ts` (model after its existing
  `setUsageStoreConnectionsForTesting` cases, `:88-140`), on a temporary store
  created with `initializeUsageStore`:
  - inside one snapshot, two reads of the same count return the same value
    while a writer (`withUsageStoreWriter`, run inside the snapshot's effect)
    inserts a row between them; a read after the snapshot sees the new row;
  - nested readers inside a snapshot open no new connection (a counting
    fixture registered for a second path proves the outer one was reused:
    count opens through a wrapper fixture that opens
    `new Database(path, { readonly: true })` and sets `PRAGMA query_only = ON`,
    as `codex-work-store.test.ts:46-61` does);
  - `withinReadTransaction` works standalone and nested, and a failure inside
    it leaves the outer snapshot usable;
  - a failure inside the snapshot rolls back and closes the connection, and
    the next `withUsageStoreReader` opens normally.
- `packages/report-data/src/work-thread-read.test.ts`: with a counting reader
  fixture for the test store path, `queryWorkThreadList` (non-empty page and
  empty page) and `queryWorkThreadDetail` each open exactly one reader. Use
  the file's existing `fixture()`, `create()` and `publish()` helpers.
- `packages/report-data/src/work-attention-read.test.ts`: `queryWorkAttention`
  opens exactly one reader.

### Done criteria

- [ ] `cd packages/usage-store && bun test` and `cd packages/report-data && bun test` pass, including the new tests.
- [ ] `bun run check && bun run lint && bun run typecheck` exit 0.
- [ ] `rg -n "db.exec\('BEGIN'\)" packages/usage-store/src/work-thread-session-evidence.ts packages/usage-store/src/work-session-join.ts` → no match.
- [ ] No dataset shape changed: `git diff --stat main -- packages/report-core packages/web-contract apps` → empty.

---

## Packet B — Work rows assembled from records at one seam

### Current state

- `packages/report-data/src/work-thread-read.ts` (1,234 lines, file-level
  `legacy, plan 127` size suppression at line 1) mixes two halves:
  - gathering (Effect, store): `readCombinedMembers` (`:402-433`), `readFacts`
    (`:481-554`), `readJiraIntake` (`:994-1020`), `readCombineSuggestions`
    (`:1022-1056`), and the orchestration in `queryWorkThreadList` /
    `queryWorkThreadDetail`;
  - assembly (pure once records are read): `mergedLinks` (`:439-463`),
    `mergedEvents` (`:465-472`), `episodesOf`, `factEventsOf` (`:569-621`,
    with `MERGE_CLOSURE_WINDOW_MS = 60_000` at `:559`), `timelineMarksOf`,
    `readRow` (`:684-922`), `sourcesOf` (`:924-992`). None is exported.
- `apps/web/src/server/work-threads-e2e-fixture.server.ts` (1,422 lines)
  backs the default e2e suite and the demo (`getSyntheticWorkThreadPorts`,
  `:1415`). It seeds rows in view shape (`FixtureRecord` with `markers`,
  `:84-89`; episodes) and re-implements assembly: `toRow` (`:935-1011`),
  `pullRequestFactEvents` (`:654-677`, no merge-closure window, no dedupe),
  mark labels (`:698-726`), combine-suggestion participants (`:880-926`).
  Its command half (applying task commands in memory) stays: the web app may
  not import the store writer.
- Precedent to follow:
  `apps/web/src/server/work-attention-e2e-fixture.server.ts:16-36` feeds
  seeded records to the production `assembleWorkAttention`
  (exported by `packages/report-data/src/work-attention-read.ts`), and its
  header states the rule: "the only link live mode has and this one lacks is
  the SQLite round trip; every clamp, fold, attachment, interpretation and
  ranking is the production code."

### Write scope

`packages/report-data/src/work-thread-read.ts`, a new
`packages/report-data/src/work-thread-assembly.ts` (reason: the pure half
must be importable without Effect store calls, and the split removes the
file-size suppression), `work-thread-read.test.ts`, a new
`work-thread-assembly.test.ts`; `apps/web/src/server/work-threads-e2e-fixture.server.ts`
and its tests; e2e specs only where step 4 allows.

### Steps

1. **Name the records.** In `work-thread-assembly.ts`, export the record
   types the assembly needs: `WorkThreadRowScope` (today's `RowScope`:
   thread, merged links, combined members, session evidence, merged events,
   stored activity), `WorkThreadRowFacts` (today's `RowFacts`: the three
   latest-observation maps, native requests, truncated sources), and
   `WorkThreadRunStates` (the `queryWorkFactRunStates` result). Types of
   store records stay imported as types from `@ai-usage/usage-store/reader`.
2. **Move the pure half.** Move `mergedLinks`, `mergedEvents`, `episodesOf`,
   `factEventsOf`, `timelineMarksOf`, `readRow`, `sourcesOf` and their private
   helpers into `work-thread-assembly.ts` unchanged, then export
   `assembleWorkThreadRows(scopes, facts, now)`,
   `assembleWorkThreadSources(runStates, reads, machineId)` and
   `assembleWorkThreadDetail(...)` (the detached-link and omitted-source logic
   now at `:1196-1232`). Re-export them from `work-thread-read.ts`. The
   gathering half stays in `work-thread-read.ts` and calls the assembly.
   Behaviour must not change: `work-thread-read.test.ts` passes unchanged.
   **Verify**: `cd packages/report-data && bun test` → pass with no edited assertion; `head -1 packages/report-data/src/work-thread-read.ts` no longer shows the size suppression (remove it once the file is under 1,000 lines).
3. **Feed the fixture records.** Rewrite the read half of the fixture so it
   seeds records (threads, links, events, combinations, per-thread
   `WorkThreadSessionEvidence`, latest observations keyed as the store keys
   them, native requests, run states) and answers `readList`/`readDetail` by
   selecting the page in memory and calling the exported assembly. The
   observations it already carries inside `markers` (`latest`,
   `latestSuccessful`) become the facts maps. Delete `toRow`,
   `pullRequestFactEvents`, `eventMarkLabel` and every other helper the
   assembly now provides. Keep: page selection and ordering, the command half,
   Jira intake and combine-suggestion blockers (store SQL rules with no pure
   export; record this as residual in the execution note).
   **Verify**: `cd apps/web && bun test src/server` → pass.
4. **Reconcile the specs.** Run `bun run test:e2e` and `bun run test:e2e-demo`.
   An assertion may change only where the fixture's own rule differed from
   production; the known cases are fact events (merge-closure window, dedupe)
   and marks derived from them. List each changed assertion with the
   production rule that explains it in the execution note.
   **Verify**: both suites pass.

### Tests

- New `packages/report-data/src/work-thread-assembly.test.ts`: assembly cases
  without SQLite: a merged pull request whose closure within 60 s yields one
  "merged" fact event (not merged plus closed); a combined task's member links
  merge with the kept task's own copy winning; `sourcesOf` marks a source
  `truncated` when a fact read was truncated. Model the cases on the existing
  ones in `work-thread-read.test.ts`.
- Fixture tests: the synthetic list's rows equal
  `assembleWorkThreadRows` over the fixture's records (assert through
  `getSyntheticWorkThreadPorts('e2e').readList`).

### Done criteria

- [ ] `cd packages/report-data && bun test` passes; no assertion in `work-thread-read.test.ts` was edited (`git diff main -- packages/report-data/src/work-thread-read.test.ts` shows additions only).
- [ ] `rg -n "const toRow|const pullRequestFactEvents" apps/web/src/server/work-threads-e2e-fixture.server.ts` → no match.
- [ ] `wc -l apps/web/src/server/work-threads-e2e-fixture.server.ts` is lower than 1,422.
- [ ] `bun run test:e2e`, `bun run test:e2e-demo`, `bun run verify` pass.

---

## Packet C — Measure, then stop paying for rows and overviews nobody uses

### Current state

- `apps/web/src/lib/features/work/timeline/work-timeline-load.ts:11` —
  `TIMELINE_MAX_PAGES = 10` per tab; `:54-91` follows `nextCursor` for `open`
  then `done`; `:68` keeps the first page's `counts`, `generatedAt` and
  `projects` only. Its Query refetches every 60 s and on focus
  (`collectionFactsSwr`, `apps/web/src/lib/query/policies.ts:92-99`,
  `COLLECTION_FACTS_STALE_TIME_MS = 60 s` at `:18`).
- Every page recomputes, besides its rows: `combineSuggestions`, `counts`,
  `jiraIntake`, `projects` (`work-thread-read.ts:1153-1164`). The list page
  (`apps/web/src/lib/features/work/work-threads-page.svelte:138-139`) reads
  them from the last loaded page (`datasets.at(-1)`).
- `packages/usage-store/src/work-thread-reads.ts:267-276` — the page query
  materializes activity and project for every row of `work_threads`, then
  filters:
  ```sql
  WITH ${sourceActivitySql}, activity AS MATERIALIZED (SELECT t.*, ${threadActivitySql} AS activity_at,
      ${threadProjectSql('t')} AS effective_project FROM work_threads t)
    SELECT t.* FROM activity t WHERE ${sql}
    ORDER BY t.activity_at DESC, t.thread_id ASC LIMIT ?
  ```
  `pageFilter` (`:194-264`) builds the WHERE: tab (`follow_state`),
  `notCombinedMemberSql`, project (`effective_project`), search, cursor
  (`activity_at`). An open-tab page therefore computes activity for every
  ended task too. ADR 0078: "Work defaults to global latest source activity
  before pagination" — ordering by derived activity stays.
- Existing measurement tests to extend:
  `packages/report-data/src/work-thread-read.test.ts:2646-2689` and
  `:2691-2748` (500 threads, 5 links, timing printed with `console.info`).

### Write scope

`packages/usage-store/src/work-thread-reads.ts`, `work-thread-schema.ts`
(comment only, decision 3 (a)), `packages/report-data/src/work-thread-read.ts`
and test, `packages/report-core/src/work-thread-view.ts` (dataset type),
`packages/web-contract/src/work-threads.ts` and test,
`apps/web/src/lib/features/work/timeline/work-timeline-load.ts` and test,
`apps/web/src/lib/features/work/work-threads-page.svelte`,
`apps/web/src/server/work-threads-e2e-fixture.server.ts`.

### Steps

0. **Measure (decides the packet).** Add a measurement test beside
   `:2691-2748`: 300 open and 1,500 done threads with 5 links each, plus the
   20,000 served sessions of `:2646`. Measure (a) the median of 5 open-tab
   first pages, (b) a full timeline refresh: the page calls
   `readWorkTimeline` would make (all pages of both tabs, 100 rows each),
   summed. Record both numbers in the execution note.
   - If (b) is under 300 ms, implement step 1 only (it is a SQL-only change
     with no wire effect), record the numbers, and mark steps 2–3
     "not worth doing" with the measurement.
   - Otherwise do steps 1–3 and re-measure; record before and after.
1. **Push non-activity predicates into the CTE.** Split `pageFilter` into
   predicates that do not read `activity_at` or `effective_project` (tab,
   not-combined member, search) and those that do (project, cursor). Apply
   the first set in the CTE's `FROM work_threads t WHERE …`, the second
   outside. Keep `sourceActivitySql` as is. Under operator decision 3 (a), add
   the comment on `last_activity_at` in `work-thread-schema.ts`.
   **Verify**: `cd packages/usage-store && bun test src/work-thread-store.test.ts` and `cd packages/report-data && bun test` → pass unchanged (pagination, search and cursor tests cover the semantics).
2. **Continuation pages carry no overview.** In `WorkThreadListDataset`
   (`packages/report-core/src/work-thread-view.ts`) group `combineSuggestions`,
   `counts`, `jiraIntake` and `projects` under one `overview` field that is
   `null` when the query has a cursor; `queryWorkThreadList` skips those four
   reads on a continuation page. Update `workThreadsListDataSchema` in
   `packages/web-contract/src/work-threads.ts` (`nullable` strict object) and
   the fixture. `sources` stays per page: the timeline qualifies each row by
   its own page's sources (`work-timeline-load.ts:24-27`).
3. **Consumers read the first page's overview.** `work-threads-page.svelte`
   takes the overview from `datasets[0]`; `readWorkTimeline` from its first
   page (it already does for `counts` and `projects`).
   **Verify**: `cd apps/web && bun test src/lib/features/work` and `bun run test:e2e` (Work specs and `work-lenses.spec.ts`), plus the pagination suite → pass.

### Tests

- The measurement test (step 0) prints, never asserts a duration.
- `work-thread-read.test.ts`: a continuation page returns `overview: null`
  and the same rows as before; the first page's overview is unchanged.
- `work-thread-store.test.ts`: an open-tab page with 1,000 ended tasks and a
  cursor returns the same rows as before the push-down (characterization: run
  the test on the old code first and keep its expected ids).
- `web-contract/src/work-threads.test.ts`: a list output with
  `overview: null` parses; one with a missing `overview` key does not.

### Done criteria

- [ ] Execution note holds before/after numbers and the step 0 verdict.
- [ ] `bun run verify`, `bun run test:e2e`, the pagination suite pass.

---

## Packet D — Work read failures travel as typed errors only

### Current state

- Contract: `workThreadsListOutputSchema` / `workThreadsDetailOutputSchema`
  are `variant('ok', [{ ok: true, data }, readError])` with
  `readError = { ok: false, error: { tag: 'Unavailable' | 'NotFound', message } }`
  (`packages/web-contract/src/work-threads.ts:291-301`), while the procedures
  also declare `errors: { Unavailable }` (`:329-350`).
  `workAttentionOutputSchema` (`packages/web-contract/src/work.ts:353-362`)
  does the same with `ForbiddenDemo`, `IncompatibleStore`, `Unavailable`
  declared at `:375-379`.
- Three catch-alls turn every failure into data:
  `apps/web/src/server/work-threads.server.ts:101-131` (`read`),
  `apps/web/src/lib/server/rpc/work-threads.ts:28-43`,
  `apps/web/src/lib/rpc/work-threads-client.ts:59-80`; for attention:
  `apps/web/src/lib/server/rpc/work.ts:28-39` and
  `apps/web/src/lib/rpc/work-attention-client.ts:754-768` (which maps a
  defined `ORPCError` back into the envelope).
- The page reads two channels:
  `work-threads-page.svelte:144-148`
  (`result.data && !result.data.ok ? result.data.error.message : result.error?.message`),
  and the detail at `:171-179`. `readWorkTimeline` returns its own
  `{ ok, data | error }` (`work-timeline-load.ts:35-37`, `:63-65`).
- Precedent for the server half: delegation's router maps a typed failure to
  the procedure's defined error (`apps/web/src/lib/server/rpc/delegation.ts:24-47`).
  ADR 0076: "TanStack Query owns remote results, status, errors…"

### Write scope

`packages/web-contract/src/work.ts`, `work-threads.ts`, `work-attempts.ts`,
`work-routing.ts` and their tests; `apps/web/src/lib/server/rpc/work.ts`,
`work-threads.ts`, `work-attempts.ts`, `work-routing.ts` and tests;
`apps/web/src/server/work-threads.server.ts`, `work-attention.server.ts`,
`work-attempts.server.ts`, `work-routing-context.server.ts`, the two Work
e2e fixture servers; `apps/web/src/lib/rpc/work-threads-client.ts`,
`work-attention-client.ts`, `work-attempts-client.ts`, `work-routing-client.ts`
and tests; their consumers found by
`rg -ln "workAttentionQueryOptions|workThreadListQueryOptions|workThreadDetailQueryOptions|readWorkTimeline|\.ok\b" apps/web/src/lib/features/work apps/web/src/lib/query`.

### Steps

1. **Contract.** The three Work read outputs become their data schema only
   (detail: `nullable(workThreadsDetailDataSchema)`, design decision 3). Keep
   the declared error families exactly as they are, so
   `apps/web/src/lib/server/rpc/request-policy.frozen.ts` needs no edit.
   **Verify**: `cd packages/web-contract && bun test` → pass after updating its output cases.
2. **Server.** `work-threads.server.ts` `read` returns data (or `null`) and
   throws a typed failure carrying its message; the RPC handlers map it with
   the handler's defined-error constructors, as delegation does
   (`errors.Unavailable({ data: { reason }, message })`,
   `apps/web/src/lib/server/rpc/delegation.ts:112-128`). Never
   `new ORPCError(code, { message })` without `data`: `publicErrorDataSchema`
   is a non-optional strict object (`packages/web-contract/src/errors.ts:25-27`),
   so such an error is not a defined error. Messages stay what the page shows
   today: the server module's own ("Tasks could not be read from the usage
   store.", `work-threads.server.ts:59`; "Tasks could not be read. Try
   again.", `:118`; the `schema-too-old` message at `:48-49`), and the RPC
   fallbacks ("Tasks are unavailable.", "This task is unavailable.",
   `apps/web/src/lib/server/rpc/work-threads.ts:34,42`; "Work attention is
   unavailable.", `apps/web/src/lib/server/rpc/work.ts:19`) only for an
   unexpected throw. Aborts still propagate.
3. **Client.** `work-threads-client.ts` and the attention client stop
   catching: a defined `ORPCError` reaches Query. Delete the envelope
   re-construction. `readWorkTimeline` returns the dataset and lets a failed
   page throw (its "any failed page fails the whole read" rule holds).
4. **Pages.** Each consumer reads failures from Query (`result.error`) only.
   Plan 138 packets A–G have landed by then: follow the failure and Retry
   presentation they introduced; do not re-invent one. In
   `work-threads-page.svelte`, add a not-found branch for a settled detail
   query whose data is `null` (design decision 3) next to the detail, error
   and loading branches.
5. **Same recipe for the availability envelopes of `workAttempts.list`,
   `workAttempts.start`, `workAttempts.release*` and `workRouting.qualify`**,
   keeping their domain results (design decision 4). If this step needs a
   change in delegation or review-attempt server modules beyond the RPC
   mapping, stop after step 4 and report it as a follow-up.

### Tests

- `apps/web/src/lib/server/rpc/work.test.ts` (model) and a new
  `work-threads.test.ts` beside it: a dependency failure yields a defined
  `ORPCError` with code `Unavailable` and the public message, and
  `error.defined === true` on the client side (this catches a missing `data`);
  a `null` detail is data; an abort propagates.
- E2E (`work-threads.spec.ts`): opening `/work?task=<valid but unknown id>`
  shows "This task could not be found." and no loading indicator.
- Client tests (model after `work-attention-client.test.ts`): a defined error
  rejects the call with that code; no `ok: false` value is produced.
- `work-timeline-load.test.ts`: a failing second page rejects the read.
- E2E: the existing Work failure cases (search `rg -n "unavailable" apps/web/e2e/work*.ts`)
  still show the same message.

### Done criteria

- [ ] `rg -n "ok: literal\(false\)" packages/web-contract/src/work.ts packages/web-contract/src/work-threads.ts` → only the command result in `work-threads.ts`.
- [ ] `rg -n "ok: false" apps/web/src/lib/rpc/work-threads-client.ts apps/web/src/lib/rpc/work-attention-client.ts` → no match.
- [ ] `bun run verify` and `bun run test:e2e` pass.

---

## Packet E — One request predicate and one list of settling interpretations

Start only after operator decision 1 is recorded.

### Current state

- Three request predicates, two answers for `review_ready` without action:
  - `packages/report-core/src/work-attention-interpretation.ts:173-174`:
    ```ts
    const isRequest = (status, needsAction): boolean =>
      isQuestion(status, needsAction) || status === 'review_ready';
    ```
  - `packages/report-data/src/work-attention-read.ts:230-231`
    (`isRequestDeclaration`), the same rule copied.
  - `packages/report-data/src/work-thread-requests.ts:118-124`: only
    `blocked` or `review_ready` with a non-blank `needsAction`, with the
    comment "'Review ready' without one is a report … it never ranks as the
    operator's move" (ADR 0082).
- Settling interpretation kinds listed three ways:
  `WORK_CONTEXT_DECISION_KINDS` (5 kinds, `work-context-read.ts:58-65`),
  `CLOSING_STANDINGS` (3, `apps/web/src/lib/features/work/work-attention-model.ts:438-442`),
  `DECISION_ORDER` (4, `:547-552`). Vocabulary:
  `WORK_INTERPRETATION_KINDS` in `packages/report-core/src/work-attention.ts:1311-1330`.

### Write scope

`packages/report-core/src/work-attention-interpretation.ts`,
`packages/report-core/src/work-attention.ts`, their tests;
`packages/report-data/src/work-attention-read.ts`, `work-thread-requests.ts`,
`work-context-read.ts`, tests;
`apps/web/src/lib/features/work/work-attention-model.ts` and test;
`packages/usage-engine-runtime/src/work-thread-requests.integration.test.ts`;
the ADR files named by decision 1.

### Steps

1. Export one predicate from report-core (in `work-attention-interpretation.ts`,
   which owns declaration reading): `isWorkRequestDeclaration(status, needsAction)`
   per decision 1 (or two named predicates under 1 (b)). Replace the three
   sites with it.
2. Export from `work-attention.ts` one ordered constant of settling kinds
   (the five of ADR 0058, in `WORK_CONTEXT_DECISION_KINDS`' order) and derive
   `WORK_CONTEXT_DECISION_KINDS`, `CLOSING_STANDINGS` keys and
   `DECISION_ORDER` from it (each as a filtered view with a comment saying
   which kinds it omits and why). The `work.context` answer must stay
   byte-identical for existing inputs.
3. Amend the ADRs per decision 1 (dated amendment paragraph, "Amended by" and
   "Amends" lines); update `docs/adr/README.md` only if it lists amendments.

### Tests

- `work-attention-interpretation.test.ts`: a `review_ready` declaration with
  no `needsAction` reads per decision 1; with an action it is a request.
- `work-context-read.test.ts`: under 1 (a), such a root leaves `waiting`;
  existing `decisions` output unchanged.
- `work-thread-requests.integration.test.ts` (ADR 0082 evidence) still passes.

### Done criteria

- [ ] `rg -n "const isRequest\b|const isRequestDeclaration\b" packages/report-core/src packages/report-data/src --glob '!*.test.ts'` → no match, and `rg -n "isWorkRequestDeclaration" packages/report-core/src packages/report-data/src --glob '!*.test.ts'` → the definition plus the three former sites. (Do not grep for `status === 'review_ready'`: the child count `reviewReady` at `packages/report-data/src/work-attention-read.ts:405` is not a request predicate and stays.)
- [ ] `bun run verify` and `bun run test:e2e` (`work.spec.ts`, `work-e2e-fixture.spec.ts`) pass.

---

## Packet F — The served Work row carries its reading

Start only after operator decision 2 is recorded and packets B and E are merged.

### Current state

- `deriveWorkThreadSituation(row, now, additionalRemainders)`
  (`packages/report-core/src/work-thread-situation.ts:400-465`) is deep, but a
  caller must inject the sessions remainder and derive the band itself. Its
  only production caller is `threadSituationCopy`
  (`apps/web/src/lib/features/work/work-thread-model.ts:963-970`), which first
  builds `sessionSourceRemainder(row, sources, now)` (`:759-782`).
- Band and wait start live in the web model: `threadBand` (`:1065-1095`),
  `sourceWaitStart` (`:1115`) and `threadWaitSince` (`:1182`).
- Callers compose them: `threads/work-thread-pilot.svelte:92-98`,
  `threads/work-thread-list.svelte:139-161`,
  `threads/work-thread-compact-row.svelte:45`,
  `threads/work-thread-detail.svelte:94`,
  `timeline/work-timeline-model.ts:886`.
- ADR 0092: "The bands are presentation, not states" — they remain derived
  per read, never stored.
- K30 item 4 (`work-thread-situation.ts:421-424`):
  ```ts
  if (remainders.every(isUnreadRemainder)) {
    if (remainders.length === 0 && (row.thread.intent === 'analysis' || row.thread.intent === 'review')) {
      return { hint: 'ready-to-close', reason: 'no-remainder', action: 'end-follow-up', remainders };
    }
  ```
  pinned by `work-thread-situation.test.ts:739`.

### Write scope

`packages/report-core/src/work-thread-situation.ts`, `work-thread-view.ts`,
tests; `packages/report-data/src/work-thread-assembly.ts`, tests;
`packages/web-contract/src/work-threads.ts`, test;
`apps/web/src/lib/features/work/work-thread-model.ts`, test, and the five
callers above; `apps/web/src/server/work-threads-e2e-fixture.server.ts` (only
if it does not already go through the assembly after B); ADR 0092 under
decision 2 (a).

### Steps

1. **Decision 2.** Under (a), add the evidence guard before the
   `no-remainder` return and amend ADR 0092 point 5; update the test at
   `:739` and add the zero-link case. Under (b), add a zero-link test that
   pins `ready-to-close`, with a comment naming this decision.
   **Verify**: `cd packages/report-core && bun test src/work-thread-situation.test.ts` → pass.
2. **One reading in report-core.** Move `sessionSourceRemainder`,
   `threadBand`, `threadWaitSince` and `sourceWaitStart` (logic only, no
   words) into `work-thread-situation.ts` and export
   `readWorkThread(row, sources, now): WorkThreadReading` returning
   `{ situation, band, waitSince }`. Check the file stays under 1,000 lines;
   if not, put the band and wait start in a sibling
   `work-thread-band.ts` and say why in the commit.
3. **Serve it.** Add `reading: WorkThreadReading` to `WorkThreadRow` in
   `work-thread-view.ts`. The page's source statuses are computed from the
   assembled rows (`sourcesOf(runs, reads, …)` reads `row.markers`, the
   evidence and per-row truncation, `work-thread-read.ts:924-992`), so the
   reading cannot be computed inside `readRow`. Do it in two passes, in this
   order: (1) assemble the rows without `reading`; (2) compute the sources
   from those rows; (3) attach `reading` to each row using those sources and
   `generatedAt`. This is not circular: `sourcesOf` never reads `reading`, and
   a test must keep it that way (sources are equal with and without step 3).
   The detail read follows the same order with its own sources, after the
   omitted-detached-source adjustment. Add the strict schema
   in `packages/web-contract/src/work-threads.ts` (remainder kinds from the
   report-core vocabulary, `maxLength` bounds from `WORK_THREAD_BOUNDS`).
4. **Web keeps words.** `threadSituationCopy` takes `row.reading.situation`
   instead of deriving it; the five callers read `row.reading.band` and
   `row.reading.waitSince`; delete the moved functions from the web model.
   The timeline still passes each row's own page sources (they are already
   inside the served reading).
   **Verify**: `cd apps/web && bun test src/lib/features/work` → pass; `bun run test:web-bundle` → pass (report-core's situation module leaves the client bundle only if nothing else imports it; record the size delta).

### Tests

- `work-thread-situation.test.ts`: `readWorkThread` returns the band and wait
  start the web tests expect today (move the band and wait cases from
  `work-thread-model.test.ts`, e.g. `:1825`, unchanged in expectations).
- `work-thread-assembly.test.ts`: a served row's `reading.situation` equals
  `deriveWorkThreadSituation` with the sessions remainder of the page's
  sources; a page whose sessions source is `truncated` yields the unread
  sessions remainder on its rows only.
- `work-thread-model.test.ts` shrinks to wording; cases that fed the moved
  functions move to report-core, none is deleted without a covering case.
- E2E: `work-pilot.spec.ts`, `work-threads.spec.ts`, `work-lenses.spec.ts`
  pass unchanged.

### Done criteria

- [ ] `rg -n "deriveWorkThreadSituation" apps/web/src --glob '!*.test.ts'` → no match.
- [ ] `rg -n "export const threadBand|export const threadWaitSince" apps/web/src` → no match.
- [ ] `bun run verify`, `bun run test:e2e`, `bun run test:e2e-demo` pass.

---

## Out of scope (owned elsewhere)

- Tolerant decoding of `work_thread_events.event_json` and the JSON column
  decoder: plan 133.
- Failure presentation and Retry on Work pages, `createMutation` for Work
  commands (K41): plan 138.
- Session identity stored in columns (the `json_extract` scans in
  `work-thread-session-evidence.ts` and `sourceActivitySql`), reader schema
  assertions (K15): plan 143.
- A store unit of work for writers (ARCH-09): plan 145; it should extend
  packet A's snapshot rather than add a second mechanism.
- Exposing Work thread readings through `work.context`: plan 151.
- The stale ADR 0063 clause on the CLI reading Work threads: plan 141.
- The Work style system (DEBT-11): plan 139.
- Exact band counts over all tasks (counts today cover loaded rows only,
  `work-thread-pilot.svelte:122-125`): not planned; it needs a server read of
  every open task's reading.

## STOP conditions

- `BEGIN`/`COMMIT` or `PRAGMA query_only` behaves differently from the
  precedent in `machine-fleet.ts:256-290` on a reader (for example SQLite
  refuses the savepoint on a `query_only` connection).
- A Work read under the snapshot still opens more than one reader and the
  extra open comes from an `Effect.runPromise` re-entry inside a store
  function: report it (K08 is plan 145); do not refactor the store function.
- Packet B: an e2e assertion must change for a reason other than a fixture
  rule that differed from production, or the fixture cannot produce a
  `WorkThreadSessionEvidence` without importing the store writer or collector.
- Packet C: the push-down changes which rows or cursor a characterization
  test returns.
- Packet D: a change to `request-policy.frozen.ts` or to a declared error
  family seems necessary.
- Packet E or F started without its operator decision, or `work.context`
  output changes for an input the decision does not cover.
- Any need to change `USAGE_STORE_SCHEMA_VERSION` outside decision 3 (b), to
  open a store under `$HOME/.config/ai-usage`, or to add a `legacy, plan 127`
  suppression.
- A verification fails twice after a reasonable fix attempt.

## Maintenance notes

- A snapshot holds one read transaction for the duration of a Work read. Keep
  Work reads bounded (`WORK_THREAD_VIEW_BOUNDS`): a long-held reader delays
  WAL checkpoints past its snapshot.
- New Work store reads join the snapshot automatically if they go through
  `withUsageStoreReader`. A reader that needs its own transaction must use
  `withinReadTransaction`, never raw `BEGIN`.
- After B, a new Work row rule is written once in `work-thread-assembly.ts`;
  the synthetic runtime picks it up. Reviewers should reject rule code added
  to the fixture.
- After F, the browser no longer derives a task's situation: a ranking change
  is a report-core change plus a contract change when the wire shape moves.
- Plan 133 packet D lands before this plan: corrupt Work events are skipped
  and counted as `skippedEvents`. Packets A and B keep that count: it is a
  gathered record that B's assembly receives, never dropped by the move.
- Plan 150 (Work thread volume) will aim its aggregation at
  `work-thread-assembly.ts` (packet B). Keep that module pure and its record
  types exported.
- Plan 151 (sessions seeing their Work thread) adds a Work thread read on its
  own connection. It may wrap its read in `withUsageStoreReadSnapshot`; it must
  not open a second mechanism.

## Execution notes

(The orchestrator records decisions and results here.)

### Packet B execution note (2026-12-07)

Branch `plan-137-b-work-rows-assembled-at-one-seam`, from `aae2afbb`.

- `packages/report-data/src/work-thread-assembly.ts` (new, pure: type imports only from the store)
  holds the row rules moved from `work-thread-read.ts`: `episodeOf`/`episodesOf`,
  `sessionCountsOf`, the fact identities, `factEventsOf` with `MERGE_CLOSURE_WINDOW_MS`,
  `timelineMarksOf`, `readRow` and `sourcesOf` (their `legacy, plan 127` complexity suppressions
  moved with them; none added). It exports the records `WorkThreadRowScope`, `WorkThreadRowFacts`
  (built by `workThreadRowFacts` from the store's `items`), `WorkThreadRunStates`,
  `WorkThreadCombinedMembers`, `WorkThreadRowRead`, and the seams `mergeWorkThreadLinks`,
  `mergeWorkThreadEvents`, `assembleWorkThreadRows(scopes, facts, now)`,
  `assembleWorkThreadSources(runStates, scope, machineId)` (scope `rows` or `empty-page`, which
  carries the empty page's `sessions` override) and `assembleWorkThreadDetail(records, now)`
  (detached-link slice and omitted-source adjustment). `work-thread-read.ts` re-exports them; no
  new package entry. The stored activity and the merged events are folded into
  `WorkThreadRowScope` (`storedActivity`, absent on the detail; `events`). The detached-link
  source mapping became an exhaustive table instead of an `if` chain (same mapping).
- `work-thread-read.ts` keeps the gathering half (`readCombinedMembers`, `readFacts` with its
  suppression, `readJiraIntake`, `readCombineSuggestions`, the snapshot wrappers untouched); its
  file-size suppression is gone (445 lines). `work-thread-read.test.ts` is unchanged and passes.
- The fixture (`apps/web/src/server/work-threads-e2e-fixture.server.ts`, 1,425 → 1,239 lines)
  seeds records (threads, links, history, served sessions as `WorkThreadSessionEvidence`
  sessions, latest observations keyed by `workThreadRowFacts`, native-request reads, run states)
  and answers through the assembly. Deleted: `toRow`, `pullRequestFactEvents`, `eventMarkLabel`,
  `visibleThreadEvent`, `projectSyntheticWorkThreadEpisodes`, its own link de-duplication and the
  `syntheticSources` constant (replaced by run-state records; the `sources` option became
  `runStates`).
- Residual in the fixture (store SQL rules with no pure export): page selection, ordering and
  cursor; which sessions a link reads (the linked session and its declared or attested children,
  minus detached ones, `truncated` when one is missing or the children exceed the bound); Jira
  intake; combination preview, participants and blockers; the command half.
- Seed data changed so production rules read what the old seeds meant: Jira links use the CLI's
  `default` site (production reads no fact for another site and marks Jira truncated); pull
  request heads are `synthetic/pull-<n>` (the old `fix/SHOP-<n>/follow-up` names a Jira key that
  production follows from the branch); a checkout path has one latest observation (the main
  checkout keeps the first task's); history and link identities are monotonic so entries written
  at one instant keep their order (production orders same-instant entries by a random event id:
  a latent ordering defect worth a follow-up, not changed here).
- Fixture and feature test assertions changed, each for a production rule the old fixture did not
  follow:
  - `work-threads.server.test.ts` (`synthetic task dataset`): the `Synthetic demo` message check
    leaves out the `sessions` status (production derives it from the served evidence, with its own
    message); payment episodes resume with `cli-resume` (production words the CLI command for
    Claude Code and Codex); the unknown-duration task's marks are its session only, and the
    relinking test asserts the date the operator's link change gives the task instead of
    `Source linked`/`Source detached` marks (production marks sessions, source milestones and
    follow-up changes only); a note after Done dates the task but leaves `afterDone` empty
    (production counts source, session and request dates after Done); a missing linked session
    reads `truncated` for one case instead of three injected session states (the session status
    is never `failed` or `unavailable` in production); the empty-result source failure is seeded
    as an unauthenticated GitHub run state and read on the `github` status. The test of the
    deleted `projectSyntheticWorkThreadEpisodes` is replaced by "the synthetic rows are the
    production assembly of their records" (nesting and counting stay covered by
    `work-thread-read.test.ts`).
  - `work-thread-model.test.ts`, `threads/work-thread-pilot.ssr.test.ts`: the running sample (the
    `sessions` task) gets `runningSessions: 1` in the test; production never reads a session as
    running (`runningSessions: 0`), so the fixture no longer seeds one.
  - `e2e/work-pilot.spec.ts`: the `sessions` task files under Yours, not In flight (no running
    session; its three local changes are the operator's move).
  - `e2e/work-threads.spec.ts`: the linked Codex session shows `codex resume 'campaign-root'`
    instead of `Resume unavailable: Synthetic demo` (production resume rule).
  - Review round 2: the fixture seeded every session's native-request read as observed and
    complete, and a first prompt different from the title. Production reads a Claude session
    without a Desktop record (all the seeded ones) as partial and unobserved
    (`work-thread-requests.ts`, `claudeRequests`), and returns a first prompt only for a
    first-prompt title, equal to it (`work-thread-session-evidence.ts`). Now the Codex sessions
    read observed and complete, the others partial; first prompts are null. So every task with a
    Claude session reads `nativeRequestCoverage: 'partial'` and its Sessions step "not fully read".
    `e2e/work-pilot.spec.ts`: the analysis task files under In flight with "Choose the next step",
    not To tidy (its only remainder is the unknown Sessions state). `work-thread-pilot.ssr.test.ts`:
    band counts 6/5/2 instead of 6/3/4 (the analysis and unknown-duration tasks), and the tone
    sample reads its analysis in full. `work-thread-model.test.ts`: the `task()` scenarios and the
    analysis sample read their sessions in full; the payments lifecycle reads Sessions "not fully
    read".
- Other visible differences of the synthetic runtime, all production rules: list order follows the
  assembled last activity; the timeline no longer marks creation, links, notes or renames; a
  branch linked during a run shows no local marker until a served session names its checkout;
  the Disk lens's "Last session" is empty for the seeded checkouts (no seeded session records a
  working directory); no episode or row reads as running; sessions offer their CLI resume command.
- Verification: `cd packages/report-data && bun test` (no assertion of `work-thread-read.test.ts`
  edited), `cd apps/web && bun test src/server src/lib/features/work`, `bun run lint`,
  `bun run test:e2e`, the Work pagination suite and `bun run test:e2e-demo` pass, apart from the
  known local-Chrome `justify-content: flow-end` assertion of `dashboard-presentation.spec.ts`.

### 2026-12-07 — Packet E (branch `plan-137-e-one-work-request-predicate`, base `aae2afbb`)

- Operator decision 1 is recorded: (a), the ADR 0082 reading everywhere
  (`plans/README.md`, "Operator answers (2026-12-05)", row 137: "D1 (a)").
- Step 2 done: `WORK_SETTLING_INTERPRETATION_KINDS` in
  `packages/report-core/src/work-attention.ts` is the one ordered list of the
  five settling kinds. `WORK_CONTEXT_DECISION_KINDS` is that list whole (it
  omits none; export and type kept), `CLOSING_STANDINGS` must key exactly its
  non-`earlier-*` kinds (a `satisfies` over the list), and `DECISION_ORDER` is
  the list without `earlier-request-superseded`. Tests pin the list, the
  `work.context` decision kinds and the model's standing and last decision for
  each kind. No output changes.
- Steps 1 and 3 STOPPED. Applying decision 1 (a) moves two roots of the shared
  Claude Desktop registry fixture out of "Needs you": the orphan child
  (`review_ready`, no action) everywhere, and the review-ready root wherever no
  Jira reply keeps it a request. `apps/web/e2e/work-production.spec.ts`
  (`NEEDS_YOU_ROOTS` 13 → 11, by assembly on the fixture) and
  `apps/web/src/server/work-attention-e2e-fixture.server.test.ts` (the
  review-ready root loses its `review-ready` reading) would need assertion
  changes outside the packet's write scope, which is a STOP of the assignment.
  The finished work for steps 1 and 3 (predicate, in-scope tests, ADR 0056 and
  0082 amendments, `work-e2e-fixture.spec.ts` count 13 → 12, not run in a
  browser) is on the side branch
  `plan-137-e-one-work-request-predicate-stopped-E`.
- Steps 1 and 3 done on resume (same day, write scope widened by the
  orchestrator to the test files that encode the old reading for those two
  roots). `isWorkRequestDeclaration(status, needsAction)` in
  `packages/report-core/src/work-attention-interpretation.ts` replaces the
  three request predicates; ADR 0056 is amended by ADR 0082. "Needs you" counts
  on the shared fixture: production composition 11 (was 13: the orphan child
  and the review-ready root rest), e2e fixture 12 (was 13: the orphan child
  rests; the review-ready root stays for its Jira reply). Test files whose
  inputs or assertions changed for the decision: `apps/web/e2e/work-e2e-fixture.spec.ts`
  and `apps/web/e2e/work-production.spec.ts` (the "Needs you" counts);
  `apps/web/src/server/work-attention-e2e-fixture.server.test.ts` (the
  review-ready root's readings);
  `packages/usage-engine-runtime/src/work-attention-chain.integration.test.ts`
  (both roots); `packages/report-core/src/work-attention-interpretation.test.ts`
  (the review-request cases now name an action, plus the new report cases);
  `packages/report-data/src/work-attention-read.test.ts` (sessions `e` and `g`
  of the shared fixture, `oldr` of the window test and `six` and `eight` of the
  age-tier test gained an action, plus the new report cases); and
  `packages/report-data/src/work-context-read.test.ts` (a review-ready root
  without an action is not waiting).
- Fix pass after the reviews (same day): the row, the detail and the next
  action of the board read a root's declaration as the interpretation read it
  (`workRootDeclaredRequest` in the Work attention model): a review-ready
  report shows its declared status without "Review requested", and a
  review-ready root kept in "Needs you" only by a Jira reply is told to read the
  reply. Such a report older than the 30-day window leaves the board, now
  pinned by a test and stated in the ADR 0056 amendment.
- Closing touch (same day): the action of a declaration that is not a request
  (for example `completed` with an action) is shown in the detail as declared
  text, "Also named by the session", never as a question. Test files the fix
  passes added to or changed:
  `apps/web/src/lib/features/work/work-attention-model.test.ts` (the request
  line and next action per reading, including a blocked question also kept by
  a Jira reply), `apps/web/src/lib/features/work/attention/work-attention.ssr.test.ts`
  (the rendered row and detail of a report, a completed root with an action and
  a blocked question kept by a Jira reply) and
  `packages/report-data/src/work-attention-read.test.ts` (an old report leaves
  the board; the earlier-declaration filter).

### Packet D1-late execution note (2026-12-07)

- The served session-roots failure now names its request, `workSessionsRequestKey`: the bootstrap
  read, or the sessions read of the bootstrap's revision. `work-page.svelte` keeps it through
  `retainedServerFailureFor` as it keeps the declared-outcomes one (Rule B), so a browser failure or a
  read of another revision replaces the server's sentence. `WorkPageData.initialFailure` is renamed
  `sessionsFailure`. No synthetic runtime produces this failure, so it has no screenshot.
- The browser's own sessions failure is kept, keyed by the revision it reads, until the read of that
  same revision answers. A list shown as a placeholder from the previous revision
  (`keepPreviousData`) is not that answer: `workSessionsReadObservation` reports it as a pending read,
  so a Retry over a placeholder keeps the region and its focused Retry.
- A browser row of `campaign-bootstrap-recovery.scale.ts` refuses the browser's sessions read, holds
  its Retry and checks that the alert and its focused Retry stay until the read answers; it fails when
  the page passes the query's raw error instead of the kept failure. Not covered in a browser: the
  page's `$effect.pre` step that drops the server's failure (the server reads in-process, so a spec
  cannot refuse that read) and a Retry over the previous revision's list (unit-tested only).

### Packet E later items execution note (2026-12-07)

- The request standing of a Work root now names the session's own request alone: `workRootStanding`
  reads `current` or `reconsider` only when the request predicate (ADR 0082) finds a declared request
  and `attention` is `human-request`. A root kept in "Needs you" only by a Jira reply (no declaration,
  or a `review_ready` declaration without an action) is headed "Request · Nothing asked" instead of
  "Request · Current block". A root of a harness that declares no turn status kept by a Jira reply
  stays `not-declared`: only Claude Desktop declares turns (ADR 0059), so "Nothing asked" would claim
  a certainty. The Codex branch and the closing interpretations keep their order.
- `workRootNextAction`: a root whose `attention` is `human-request` without a current request or one
  to reconsider names the Jira reply ("Read the new Jira reply, then resume the session."). An
  archived, answered or handled request that a Jira reply brings back now says so, instead of no next
  action or "Nothing asked of you". The served `attention` and interpretations are unchanged; the
  read relies on `attention`, not on finding `jira-reply-arrived` in the cut interpretation list.
- Tests: a table in `work-attention-model.test.ts` (standing, heading label and next action per
  case), two server-rendered cases in `work-attention.ssr.test.ts` (the report kept by a Jira reply
  and an archived request kept by one), and one detail row in `e2e/work-e2e-fixture.spec.ts` on the
  review-ready root kept by a Jira reply. The keyboard row of the same spec started from the last
  `data-work-standing="current"` row, which was that root; it now starts from the last row above the
  roots to reconsider, by position, and names it. The synthetic demo dataset has no root kept by a Jira reply
  alone (its Jira root names an action), so it shows no visible change.

### Packet C execution note (2026-12-07)

Steps 0 and 1 only, on main after #159 (plan 150 steps 2 to 5), so every number below includes
the per-session volume and campaign columns #159 added to the evidence read each list page runs.

- Measurement (step 0): `packages/report-data/src/work-thread-read.test.ts`, "measures an open-tab
  first page and a full timeline refresh over 300 open and 1500 done tasks": the 20,000 served
  sessions of the search measurement, 300 open and 1,500 done tasks with 5 links each (one session,
  four pull requests). (a) is the median of 5 open-tab first pages (`queryWorkThreadList`, limit
  100). (b) is a full timeline refresh: the loop of `readWorkTimeline`
  (`apps/web/.../work-timeline-load.ts`) reproduced over `queryWorkThreadList`, because report-data
  cannot import the web module: per tab, open then done, follow `nextCursor` for at most 10 pages
  of 100 rows, which is 3 open and 10 done pages, 13 list reads. Printed, never asserted. The test
  alone takes 11.4 s of wall time on this machine (more than 10 s); it is reported here and the
  data the plan names is kept.
- Before step 1, in a gate slot, load average 8.93 at start and 8.61 at end:
  (a) median 234.3 ms, samples 245.6, 220.7, 237.6, 204.1, 234.3;
  (b) median 2,673.7 ms, samples 2,720.9, 2,671.3, 2,673.7.
- After step 1, in a gate slot, load average 10.52 at start and 15.85 at end:
  (a) median 262.5 ms, samples 287.2, 269.7, 257.7, 262.5, 236.8;
  (b) median 3,707.8 ms, samples 3,707.8, 5,088.6, 3,598.3.
- The machine was shared by about fifteen executors and its load rose during the session, so the
  two single runs above do not compare. Interleaved runs (before, after, six rounds, one gate
  slot, load average 14 to 22) give (b) medians before 3,429.3, 4,490.0, 4,818.4, 4,440.3,
  4,029.6, 3,384.3 ms and after 3,968.8, 4,964.9, 4,178.9, 4,307.7, 3,392.8, 2,655.4 ms. A probe
  that timed only the page query (`queryWorkThreadsPage`, not committed) gave, for the 13 pages,
  before 2,115.3, 1,544.0, 1,222.8 ms and after 2,009.0, 1,610.5, 1,231.6 ms, and for the open
  first page before 149.0, 129.0, 93.2 ms and after 130.8, 107.7, 94.1 ms. Step 1 has no
  measurable effect on this store: the difference is inside this machine's noise.
- Why: about 65 ms (62 to 78 ms over 5 runs) of each page query is the served-session part of
  `source_activity`, the aggregate over all 20,000 served rows, which every page recomputes and
  which the push-down does not touch; the rest of each list read (roughly 150 to 250 ms of the
  200 to 350 ms) is outside the page query (session evidence, counts, projects, combine
  suggestions, Jira intake).
- Step 1: `pageFilter` returns two parts. Tab, not-combined member and search filter inside the
  `activity` CTE (`FROM work_threads t WHERE …`); project (`effective_project`) and cursor
  (`activity_at`) filter its rows. The CTE's search parameters come before the project and cursor
  parameters, in the order of their placeholders. `sourceActivitySql`, `threadActivitySql`,
  `threadProjectSql`, the input validation, the cursor format and `cursorScope` are unchanged. The
  decision 3 (a) comment is a TypeScript comment above `workThreadSchemaSql`, outside the DDL
  string (the stored schema text feeds the schema digest, ADR 0094). It says what the code does:
  `last_activity_at` is the latest write of the task row through `saveThread` (creation, an
  operator command, or a seed, wait or branch update), not only an operator command, and no read
  uses it.
- Characterization: `packages/usage-store/src/work-thread-store.test.ts`, "Work list page scope
  before derived activity (characterization)": open, waiting and done tasks, a combination whose
  member carries a pull request (the kept task derives its project and activity from it, the
  member is hidden even though its title matches), a search that reaches a kept task only through
  the link of its combined member, a separated combination whose former member lists on its own,
  stored and derived project labels, search matches in a title, a link key, a served session title
  and a Desktop session title, and five tasks tied on one instant. Seven scopes ("open tab";
  "done tab"; "project"; "search"; "project and search"; "done tab and search"; "done tab,
  project and search"), each followed through every page of 2 rows by cursor, assert the exact
  ids per page and every decoded `nextCursor`. Written and passing on `c6e3590b` before the
  change, passing after it. A mutant that binds the derived parameters before the scope
  parameters (project, then cursor, then search) fails three of the seven cases ("search";
  "project and search"; "done tab, project and search"); one that binds them in the old order
  (project, then search, then cursor) fails two ("project and search"; "done tab, project and
  search").
- Verdict on steps 2 and 3: (b) is far above 300 ms before and after step 1, so by the rule of this
  packet they would be worth doing; they were not done here (they change
  `web-contract/work-threads.ts`, report-core `work-thread-view.ts` and the synthetic fixture,
  owned by another item this round). The (b) numbers are well outside the 240 to 360 ms band, so
  the verdict does not depend on this machine's noise. The measurement also shows that the
  per-page recomputation of the served-session activity aggregate is a cost of the same order as
  the overview reads steps 2 and 3 would skip.

### Packet D2 execution note (2026-12-07)

Branch `plan-137-d2-work-attempts-and-routing-failures-as-errors`, from `7df7484b`. Step 5 of
packet D, D1's recipe applied to the review attempts and the routing of the Work session panel.

- Contracts (`packages/web-contract`): `workAttempts.list`, `release` and `stop` and
  `workRouting.qualify` answer their data only; `workAttempts.start` answers its data or the
  engine's `Refused` refusal, whose `reason` is now required (the engine always names one). The
  `ForbiddenDemo`/`Unavailable` envelopes are gone; the declared error families and
  `request-policy.frozen.ts` are unchanged. `work-attempts.ts` stays valibot, `work-routing.ts`
  Effect Schema.
- Server: `work-attempts.server.ts` and `work-routing-context.server.ts` return data (or the
  refusal) and throw `WorkAttemptsReadError` (list: `ForbiddenDemo`, `IncompatibleStore`,
  `Unavailable`) or `WorkEngineCommandError` (start, release, stop, qualify: `ForbiddenDemo`,
  `EngineUnavailable`), both in `apps/web/src/lib/server/rpc/work-attempts.ts`, with the same
  messages and the store or engine failure as `cause`. The handlers map them with
  `errors.<tag>({ cause, data: {}, message })`; an unexpected throw or an answer the contract
  refuses keeps the RPC's fallback text with the throw as `cause`; aborts propagate. The routing
  context handler now passes `cause` (plan 159 K). Two rows in `webFailureCauseRules`.
- Declared-code decision: a command that cannot run is `EngineUnavailable`, the one family the four
  mutations declare for it; an undeclared `Unavailable` would reach the browser with
  `defined: false`. On screen, "Engine qualification unavailable (…)" names `EngineUnavailable`
  where it named `Unavailable`.
- Clients: `work-attempts-client.ts` and `work-routing-client.ts` answer data and reject with the
  defined error, or a `WorkRequestError` carrying today's fallback text; `WorkRoutingClientResult`
  and the fallback envelopes are gone.
- Panel: the routing context and review attempts failures come from Query
  (`createRetainedQueryFailure`; the attempts one keyed by target) and are shown with
  `WorkReadFailure` (labels "Routing context" and "Review attempts"). An answer already read stays
  through a failed refresh, with the failure and its Retry shown above it (D1's refresh failure).
  A read the launch gate depends on that has failed closes the gate, whether or not an earlier
  answer of that read is still on screen: a failed routing context read closes it with "Launch is
  not possible: routing context is unavailable (<tag>)." (the candidate and the declared review
  targets are built from the context), a failed review attempts read with "Launch is not possible:
  review attempts are unavailable (<tag>)."; when both failed, the context sentence is shown. A
  failed quota read (the page's `quotaUnavailable`) qualifies no candidate on the quota answer the
  page still holds, so the local simulation is at most conditional (a simulation already on screen
  is cleared) and keeps the launch closed on the existing conditional sentence; this matches the
  panel's "No eligible capacity is assumed.". This holds for the local simulation only. The
  engine's own qualification is not a read of the page: it stays on screen until the next one
  replaces it and can still offer the launch during a failed quota read, as on main; the engine
  checks everything again at start.
  A failure supplied as a prop (fixtures, SSR tests) is said without a Retry: no read of the
  panel stands behind it. The commands catch their rejection (`commandOutcome`) and say the same
  sentences as before. New sentences: "This does not establish that no candidate qualifies.",
  "This does not establish that this session has no review attempt.", and for a failed refresh
  "The routing context below is the last answer read and may be out of date." and "The review
  attempts below are the last answer read and may be out of date." (D1's wording for its kept
  ranking, review round 1).
- Tests: contract (data-only outputs, old envelopes refused, error maps unchanged), RPC handlers,
  server modules, clients (with a real `RPCLink` round trip through the real router), Query options,
  model, SSR, `procedure-observation.server.test.ts` (routing context row, `workAttempts.start`
  engine failure), the observability projection. The browser test went to
  `apps/web/e2e/work-attempt-production.spec.ts`, not `work-e2e-fixture.spec.ts`: the synthetic
  e2e runtime passes mode `e2e` to the panel and joins no root to a Session, so it never reads the
  routing context. The launch gate's rule is pinned by the model test (each failed read, both
  together), the routing SSR test (a failed quota read with a kept answer gives no candidate a
  quota) and a production browser case (a real qualification followed by a failed context re-read
  closes the launch; a passing Retry and a new simulation reopen it). The new production browser
  case waits for the real engine's qualification with the spec's existing 45 s bound
  (`ATTEMPT_TIMEOUT_MS`), a new use of an existing constant.
- Left: the delegation jobs read of `work-delegations.svelte` still answers `ok: false`; it belongs
  with plan 138's Delegation Retry.

### Packet F execution note (2026-12-07)

- **Decision 2 (a).** `deriveWorkThreadSituation` suggests `ready-to-close` for an analysis or review
  task with no remainder only when the task has read evidence: a linked or delegated session, or a
  linked source whose marker was read (`latest.outcome === 'observed'` or a `latestSuccessful`).
  Without evidence it reads `undecided` / `next-step` / `copy-context` ("Choose the next step").
  ADR 0092 point 5 is amended (dated "Amended 2026-12-07" line), no new ADR. The test "it leaves no
  remainder when its last read was clean, and its history does not go stale" in
  `packages/report-core/src/work-thread-situation.test.ts` keeps `ready-to-close`: its checkout's earlier successful read is evidence (now said in a comment).
  The former "can finish with no technical artifacts" case is replaced by four: the zero-link task, a
  linked or delegated session, a source read that succeeded, and a linked source never read.
- **Moved functions.** `sessionSourceRemainder`, `threadBand` (now `deriveWorkThreadBand`),
  `sourceWaitStart` and `threadWaitSince` (now `deriveWorkThreadWaitSince`) live in
  `packages/report-core/src/work-thread-situation.ts` (465 → 726 lines, so no sibling module), with
  `readWorkThread(row, sources, now): WorkThreadReading` and the exported runtime vocabularies the
  contract reads (remainder sources and kinds, hints, actions, reasons, bands, wait bases). The
  assembled row type is `WorkThreadAssembledRow`; `WorkThreadRow` extends it with `reading`. The web
  model keeps the words: the moved functions, `rowSources` and the timeline's `sourcesOf` are
  deleted; `threadSituationCopy` words `row.reading.situation`.
- **Page function.** `assembleWorkThreadPage(runStates, scope, machineId, generatedAt)` in
  `work-thread-assembly.ts` is the one list path, used by `readWorkThreadList` and the E2E fixture's
  `readList`: (1) the rows are assembled without a reading, (2) the page's sources are computed from
  them, (3) each row is served with `readWorkThread(row, sources, generatedAt)`. A test pins that the
  sources are equal with and without step 3. The detail computes its sources after the
  omitted-detached-source adjustment, then serves its row from those sources.
- **Per-page reading rule.** A row is read with its own page's sources and `generatedAt`; the
  timeline's merged pages keep each row's reading as served (the earlier worst-of-all-pages
  `rowSources` merge is gone, its unit assertion is replaced by "each task keeps the reading of the
  page it was read from").
- **Contract.** `reading` is a strict valibot object; each remainder kind has its own strict shape;
  remainders are bounded by `maxNativeRequests + (5 + 9 + 3 + 1) × maxLinksPerThread + 4` = 1,220
  (derivation in the schema comment).
- **E2E.** `work-pilot.spec.ts`, `work-threads.spec.ts`, `work-lenses.spec.ts`, the pagination suite,
  `test:e2e-demo` and the production Work spec pass with no assertion changed.
- **Bundle.** `bun run test:web-bundle` passes. Against base `a4dc942d`
  (`apps/web/bundle/closure-delta.ts`), the report first load changes by -2 B gzip (344,231 to
  344,229 B; brotli +9 B; raw 0). All client JavaScript together shrinks by 7,149 B raw and 1,417 B
  gzip (2,152,337 to 2,145,188 B raw): the band, wait-start and sessions-source logic left the Work
  chunks.

### Packet C steps 2-3 execution note (2026-12-09)

Closed (measured), not implemented. The step 0 probe timed, on the packet's measurement fixture and inside one store
snapshot, the four list-level reads a continuation page would skip (combine suggestions, tab counts, Jira intake,
project list). Their projected saving over the continuation reads of one timeline refresh stayed far under 10 % of a
full refresh (the threshold set for this step), so the wire change (an `overview` field answered only on a tab's first page) was not made and
no file changed. The cost of each list page is dominated by the page query, chiefly the served-session activity
aggregate recomputed on every page, plus per-row evidence, facts and events; that lever is examined in
the next note (activity once per lens). The fixture holds no pull-request or Jira observation and no combinable tasks, so the probe
is a lower bound for the suggestions, intake and project reads on a real store; the steps can be reopened if a later
measurement shows those reads becoming a real share. The tree also has a fourth consumer the plan did not know: the
Disk lens reads the counts from its newest page, which can be a continuation page.

### Packet C, activity once per lens: execution note (2026-12-09)

The item's recommendation, to test against the numbers: option A if the served-session activity aggregate and the
per-task activity together exceed 40 % of a timeline refresh and of a Disk walk, otherwise D; D (close) is recommended
when options A or B would save less than 25 % of a timeline refresh, or when A's read transaction held at the lens cap
exceeds the time the refresh saves. The four
options: A, one lens read on one snapshot, with the aggregate computed once per tab; B, a cheaper aggregate with
identical results, with no index and no schema change; C, a cache of the aggregate across requests in the web server,
keyed by store state; D, close: not worth a branch.

Closed (measured), not implemented. No file changed.

Step 0. Every symbol was where the item expected it on the base: the snapshot-only `source_activity` CTE and the
per-task activity in `queryWorkThreadsPage`, one snapshot per list read in `queryWorkThreadList`, the timeline's ten
pages per tab and the Disk lens's uncapped walk of both tabs. An uncommitted probe on the packet's measurement fixture
timed the aggregate alone, the activity CTE of each tab, the page query, one whole list read, a timeline refresh, a
Disk walk, and the page queries of each walk on their own. The aggregate is most of each page query and is recomputed
on every page; the per-task activity is a small part. Together they sit right at the plan owner's 40 % threshold: above
it for the timeline, on either side of it for the Disk walk depending on the run. Option A (one lens read on one
snapshot, aggregate once per tab) would save well over the 25 % floor of a refresh, but its single held read
transaction at the cap would last longer than the time it saves, which is the owner's second condition for closing.

Step 1, decision with an independent second reader who read the code and edited nothing. Its verdict: D.
- It agreed the aggregate is identical on every page and that the fixture under-represents a real store's pull-request
  and Jira sources (which would favour A) while possibly over-representing its task count (which would not).
- It found the held-transaction comparison the wrong measure: what a WAL reader costs is the age of its snapshot (frames
  written after it cannot be checkpointed, the WAL cannot restart), not its duration; today a refresh already keeps a
  reader open for longer in total, through many short snapshots. Taken: recorded here as the better wording for the
  rule; the rule as written still applies, and on either reading A would make the oldest snapshot several times older.
- A shorter-held A: ordering in one snapshot and filling rows in later ones brings back the mixed-state problem, so
  rejected; one statement per tab, each tab in its own snapshot, through a larger page bound of the existing list read,
  halves the snapshot age and keeps most of the saving without a new procedure. Taken: recorded below as the way to
  reopen.
- B: no stored column of the served rows carries the session id (the row id is a hash), the `strftime` is needed to
  compare session times with the text instants of the other sources, and narrowing to linked sessions needs the JSON
  first. Taken: B rejected.
- C: a key read from SQLite's own data version inside the snapshot would not go stale, but every ingest commit
  invalidates it and a reader cannot hold the cached aggregate except as a bound value it would have to parse again.
  Taken: C rejected, for that reason.
- Applied to the owner's rules, A is not justified: the Disk share does not clear 40 % in every run and the held
  transaction exceeds the saving. Decision: D, close the item without a branch.

Reopen when a measurement on a real store shows the aggregate clearly above 40 % of a Disk walk, or when a task lost
or read twice across a page boundary during a refresh is seen in practice. The variant to try first: the lenses call
the list read with a larger page bound, one snapshot per tab (a contract bound change, no new procedure), which gives
up only the "both tabs in one snapshot" property. The fixture is the only evidence: no real store was opened, so the
share of the aggregate on a store with pull-request and Jira observations and several machines is not established.

2026-12-11, on main at `045d0c65`: packet F's second done search, `rg -n "export const threadBand|export const threadWaitSince" apps/web/src`, fails only as written: it matches `threadBandFilter`, `threadBandCounts` and `threadWaitSinceLabel` by prefix, while the functions it names are gone (`threadBand` is now `deriveWorkThreadBand`, packet F note). Amended search, word-bounded: `rg -n "export const (threadBand|threadWaitSince)\b" apps/web/src` gives no match (exit 1).
