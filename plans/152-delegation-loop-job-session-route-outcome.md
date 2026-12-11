# Plan 152: Close the delegation loop: from job to session to a per-route outcome

> **Executor instructions**: Follow this plan packet by packet. Run every
> verification command and confirm the expected result before moving on. If a
> STOP condition occurs, stop and report; do not improvise. Packet B is gated
> by an operator decision (D1): do not start it until the operator has
> answered D1–D3 in writing. When done, update this plan's status row in
> `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat bd020477..HEAD -- packages/report-core/src/delegation-job.ts packages/report-core/src/delegation-contracts.ts packages/web-contract/src/delegation.ts packages/usage-store/src/delegation-store.ts packages/usage-store/src/delegation-schema.ts packages/usage-store/src/reader.ts packages/usage-store/src/work-session-join.ts apps/web/src/server/delegation.server.ts apps/web/src/server/delegation-e2e-fixture.server.ts apps/web/src/server/work-attempts.server.ts apps/web/src/lib/features/work/delegations apps/web/src/lib/features/delegation apps/web/src/lib/query/options/delegation.test.ts apps/web/e2e/work-threads.spec.ts apps/cli/src/delegation.ts packages/mcp-adapter/src docs/delegation.md`
> If any of these changed, compare the "Current state" excerpts with the live
> code; a mismatch is a STOP.

## Status

- **Priority**: P3
- **Effort**: M overall (A: S–M, C: S, B: M)
- **Risk**: LOW (read-only additions; no store schema change; no engine change)
- **Depends on**: none hard. Shares files with plans 138 (Work delegation panel), 144 (executor ternaries) and 148 (contract schemas); see "Coordination".
- **Category**: direction (design and first slice)
- **Planned at**: commit `bd020477`, 2026-12-03
- **Origin**: two-pass audit of 2026-12-03 (read-only, main at bd020477)

## Why this matters

A delegation job (ADR 0077) is a durable record of a worker run: route, model,
scope, result, the calling model's verification and the operator's acceptance.
The engine already captures the worker's own harness session id and stores
it, but no edge shows it: from **My work → Delegation results** the operator
cannot open the worker's session in the report, although the older Work-view
review attempts already link to theirs. And although every verdict is stored,
nothing says how a route has fared over time. This plan adds the missing link
first (always worth it), fixes a silently windowed job count it found on the
same page, and then, only if the operator wants it and the sample sizes allow
it, adds a strictly descriptive per-route record: counts with their `n`, no
rate, no ranking, no cost, never fed back into route selection.

Product intent served: the report is a data visualization of usage, and
delegated work is usage the operator started. Linking a job to its session
row puts that run's volume (tokens, API value as a legibility proxy, ADR 0015)
one click from the job, using the report's existing per-metric provenance
instead of a second number on the job.

## Findings covered

| Label | Statement | Resolved by | Audit verification / what this plan confirmed |
|---|---|---|---|
| DIR-04 (link half) | A delegation job cannot open its worker's session, though review attempts can | Packet A | re-read. Confirmed: `native_session_id` stored (`delegation-schema.ts:76`), parsed into `DelegationJob.nativeSessionId` (`delegation-contracts.ts:426`, `delegation-job.ts:577`), dropped by `projectDelegationJobView` (`delegation-job.ts:1237-1463`, no `nativeSessionId` key); attempts resolve theirs at `work-attempts.server.ts:263-313` |
| "Already collected, shown nowhere": native session id of a delegation job | Same fact, same fix | Packet A | re-read. `rg nativeSessionId packages/web-contract/src/delegation.ts` finds nothing |
| DIR-04 (outcome half) | Verdicts are stored per job but never aggregated per route | Packet B (gated by D1) | re-read. No `GROUP BY` in `packages/usage-store/src/delegation-store.ts`; reads are one job or a newest-first list (`delegation-store.ts:1109-1179`, `:1265-1295`) |
| Found while verifying (no label) | "Models observed in runs" counts jobs from the latest 50 only and does not say so | Packet C | re-read. `delegation.server.ts:488` reads `limit: DELEGATION_WEB_BOUNDS.maxListLimit` (50, `web-contract/src/delegation.ts:96`); `observedModelsOf` (`:316`) and `modelsOf` (`:348`) count within that window; the table header is just "Jobs" (`models-section.svelte:186`) |

## Current state

### What is stored and what each edge shows

- `packages/usage-store/src/delegation-schema.ts:40-113` — `delegation_jobs`
  (one row per job; `route_id` `:57`, `executor_harness` `:59`,
  `model_requested` `:62`, `state` `:66`, `native_session_id` `:76`,
  `result_kind` `:78`, `usage_json` `:80`, `attempt_number` `:53`,
  `retry_of` `:52`) and `delegation_evaluations` (`kind`, `verdict`, `author`,
  `recorded_at`, `:101-111`). These tables are local facts outside the served
  revision, snapshots and bundles (ADR 0077 Consequences; ADR 0050).
- `packages/usage-engine-runtime/src/delegation.ts:861-868` writes
  `nativeSessionId` at the worker's init event; `:768` again at the end. The
  Claude worker takes it from the `system/init` `session_id`
  (`packages/local-collectors/src/claude-review-worker.ts:136-150`), the
  Codex worker from `thread.started.thread_id`
  (`packages/local-collectors/src/codex-review-worker.ts:252-255`, `:405-407`).
- `packages/report-core/src/delegation-job.ts:840-956` — `DelegationJobView`,
  the bounded view MCP (`delegation.status`), CLI (`ai-usage delegation status`)
  and Web all read (`:1219-1222`). It has no session id. Identifiers are never
  cut by the 64 KiB reduction (`:1229-1230`, ADR 0077 `:198-199`).
- `packages/web-contract/src/delegation.ts:497` — "the report-core
  `DelegationJobView`, field for field"; `delegationJobViewSchema` at `:618`
  is a `strictObject`, so a new view field must be added to the schema too.
  The file is 989 lines with no file-length suppression; Biome caps non-test
  files at 1,000 lines.
- `apps/web/src/server/delegation.server.ts:529-588` — `listDelegationJobsForServer`
  and `getDelegationJobForServer` return `projectDelegationJobView(...)` as is.
  In `e2e` mode they return `delegation-e2e-fixture.server.ts` views
  (`:643`, `:653`); its finished jobs carry `nativeSessionId:
  'fixture-native-session-1'` / `-2` (`:566`, `:613`).
- `apps/web/src/lib/features/work/delegations/work-delegations.svelte:213`
  (`<summary>Decision, result, guarantee and usage</summary>`) and `:293`
  (`{usageLine(job.usage)}`) — where a worker-session link belongs.

### The pattern to reuse (review attempts)

`apps/web/src/server/work-attempts.server.ts`:

```ts
// :85-90
  /** Native session ids → served Session row ids at the current revision, for the "Open session detail" link. */
  readonly resolveSessionRows: (input: {
    readonly harnessKey: string;
    readonly machineId: string;
    readonly sourceSessionIds: readonly string[];
  }) => Promise<ReadonlyMap<string, string>>;
// :167-169
/** The harness key a launched executor's own session is collected under. */
const nativeHarnessKey = (executorHarness: ReviewAttempt['executorHarness']): string =>
  executorHarness === 'claude-code' ? 'claude' : 'codex';
```

`:271-283` groups native session ids by harness key and calls
`resolveSessionRows` once per harness; `:305-313` maps each attempt back to
its row id (`nativeSessionRowId`). The real reader (`:138-151`) calls
`querySessionRowsBySourceSessionIds` (`packages/usage-store/src/work-session-join.ts:325`,
exported from `@ai-usage/usage-store/reader`), which reads the current
complete served revision through a query-only connection, bounded by
`MAX_WORK_SESSION_JOIN_IDS = 500` (`work-session-join.ts:19`), and returns
`{ revision: null, rows: [] }` when no revision is served. The wire field is
documented at `packages/web-contract/src/work-attempts.ts:165-166`; the link
renders at `apps/web/src/lib/features/work/attempts/work-attempts.svelte:65`
and `:185-186`:

```svelte
const detailHref = (rowId: string) => `${sessionRoutePathname({ kind: 'session', rowId })}?tab=sessions&range=all`;
...
{#if attempt.nativeSessionRowId}
  · <a class={workLink} href={detailHref(attempt.nativeSessionRowId)}>Open session detail</a>
```

Job `machineId` and served-row `machine_id` come from the same local machine
identity (`delegation.ts:694`, `options.machine().id`), so a job's own
`machineId` is the right join key.

### The silently windowed count (Packet C)

```ts
// apps/web/src/server/delegation.server.ts:485-489
  const [observations, providers, jobsRead] = await Promise.all([
    readers.readObservations(declared.machineId),
    readers.readQuota(declared.machineId),
    readers.readJobs({ limit: DELEGATION_WEB_BOUNDS.maxListLimit, liveOnly: false }),
  ]);
```

`observedModelsOf` (`:316-346`) and `modelsOf` (`:348-367`) count jobs within
those 50 rows. The page says "Observed in runs, not a ranking."
(`apps/web/src/lib/features/delegation/delegation-model.ts:71`) and a "Jobs"
column. Once more than 50 jobs exist, the counts are wrong without a word.

### Route identity (matters for Packet B)

A route id is `declared:<JSON [machineId, harness, accountScope]>` for the
declaration's preferred model and `…:model:<i>:<alternate>` for an alternate
(`packages/report-core/src/work-routing.ts:604-608`,
`packages/report-core/src/work-executors.ts:227-229`). Changing a
declaration's preferred model keeps its route id. A per-route record must
therefore keep `model_requested` beside `route_id`, or it would pool runs of
different models under one row.

### Vocabulary and decisions that bind this plan

- `CONTEXT.md` **Delegation job**: "not a Round or a Session"; _Avoid_:
  attempt, task, thread. **Delegation evaluation**: "A model or a check never
  records an acceptance"; _Avoid_: "success, score, approval inferred from an
  exit code". **Route**: _Avoid_: "best model". **Qualification**: _Avoid_:
  "recommendation, ranking".
- ADR 0077: execution, verification and acceptance stay apart (`:169-176`);
  `orderHint` is a tie-break, "not a judgment" (`:81-82`); "A deterministic
  'best route' presented as a judgment" is a rejected alternative (`:259-260`).
- ADR 0015: "No ROI, break-even, subscription-comparison, or
  cost-optimization feature is accepted without revisiting this ADR."
- The job view's status mapping is the single definition of executed /
  verified / accepted (`delegation-job.ts:1453-1460`): verified = the newest
  `verification` not authored by `automated-check`; accepted = the newest
  `acceptance` authored by `operator`, else `pending`. Packet B must count
  with exactly this rule.

## Design decisions (binding on the executor)

1. **The native session id joins the shared view; the row id is web-only.**
   Add `nativeSessionId: string | null` to `DelegationJobView` (report-core)
   so MCP, CLI and Web state the same fact (the operator can `resume` a worker
   session from the CLI output). Add `nativeSessionRowId: string | null` only
   to the web wire, set by the web server, exactly as review attempts do:
   resolving a served row needs the served revision, which the MCP and CLI
   delegation reads do not open. Reason: one fact, one projection; the
   row id is an edge-specific join, already modelled this way for attempts.
2. **No new RPC procedure.** The link rides on `delegation.jobs` /
   `delegation.job`; Packet C and B ride on `delegation.settings`. Reason: a
   new procedure needs request-policy work for no benefit.
3. **One shared resolver for both families.** Move the grouping-by-harness
   loop and `nativeHarnessKey` out of `work-attempts.server.ts` into one new
   server module, `apps/web/src/server/native-session-rows.server.ts`, used
   by work attempts and delegation. Reason: two callers make the seam real;
   copying the loop would add a duplicate. Express the harness mapping as
   `Readonly<Record<'claude-code' | 'codex', 'claude' | 'codex'>>`, not a
   ternary (plan 144 is removing those ternaries, K43). Do not reuse
   `executorHarnessFamily` (`work-executors.ts:216`): it names the billing
   family of a quota key, a different concept that happens to share values.
4. **A failed join fails the read, typed.** As in attempts, a store failure
   while resolving rows returns the existing classified failure
   (`storeReadFailure`), never a job list with silently missing links. No
   served revision or no matching row is not a failure: the row id is `null`.
5. **Aggregates in SQL, in a new usage-store module.** Packet C (and B if
   approved) adds `packages/usage-store/src/delegation-job-tally.ts`, exported
   through `src/reader.ts`. `delegation-store.ts` is 1,295 lines under a
   `legacy, plan 127` suppression; do not grow it. The module reads through
   `withUsageStoreReader` (query-only, ADR 0009), calls the existing
   `assertDelegationTables` guard, and returns bounded groups with an
   `omitted` count.
6. **Contract additions live beside `delegation.ts`.** Put the new tally
   schemas in `packages/web-contract/src/delegation-tally.ts` and import them
   into `delegationSettingsViewSchema`; keep `delegation.ts` under 1,000 lines
   without a suppression. No new package export is needed if `delegation.ts`
   re-exports the inferred types.
7. **Counts only.** Any tally shows integers with the group's total `n`; no
   percentage, rate, average, ranking or sort by a count. Rows are ordered by
   harness, route id, model requested (text order), as `observedModelsOf`
   already does.

## Operator decisions

Answer before Packet B. Packets A and C do not depend on them.

- **D1 — Build the per-route record now?** Run step 0b first and look at the
  counts.
  - (a) **Recommended:** build Packet B only if at least one route (route id +
    model requested) has 20 or more ended jobs; otherwise defer it and record
    the counts in the plan's execution note.
  - (b) Build it now whatever the counts; every row shows its `n`.
  - (c) Never; the session link is enough.
  Changes: (a)/(b) run Packet B; (c) marks B `REJECTED` with the reason.
- **D2 — Where and under which name.**
  - (a) **Recommended:** Manage › Delegation, a section "Recorded outcomes per
    route" beside "Models observed in runs", fixed note "Counted from recorded
    jobs. Not a ranking and not a measure of quality."
  - (b) A one-line summary per route above the job list in My work →
    Delegation results.
  Changes: which component Packet B step 4 edits and which e2e spec asserts it.
- **D3 — Include the Work view's review attempts?**
  - (a) **Recommended:** no. Their vocabulary differs (`review_attempts.acceptance`
    is `pending | accepted | rejected`, no `taken-over`, no verification;
    `review-attempt-schema.ts:45`), so one row would mix two meanings.
  - (b) Yes, as a separate column group labelled "Work-view reviews".
  Changes: (b) adds a second aggregate over `review_attempts` grouped by
  `candidate_id` (the route id, ADR 0077 `:112`).

## Coordination with other plans

- Plan 138 owns K37/K41 (Retry and `busy` flags) in the same
  `work-delegations.svelte`. Packet A only adds markup inside the existing
  `<details>`; whichever lands second rebases.
- Plan 144 owns K43 (executor ternaries). Packet A removes the
  `nativeHarnessKey` ternary from `work-attempts.server.ts` by moving it into a
  `Record`; tell plan 144's executor it is gone.
- Plan 148 migrates `web-contract` to Effect Schema. Write new schemas in the
  current valibot style; the later migration converts them with the rest.
- Plan 153 (a "driven by" facet) would classify the worker sessions this link
  opens; plan 155 surfaces other collected-but-unseen facts. No overlap in files.
- Plan 142 TEST-08 adds Delegation to the production browser suite; this plan
  stays in the fixture e2e suite.

## Packet status

| Packet | What | Depends on | Status |
|---|---|---|---|
| A | Show the worker session id and link the job to its session row | none | MERGED to main as #133 (`cc84abe8`, 2026-12-06) |
| C | Count observed models over all jobs, not the latest 50 | none | MERGED to main as #133 (`cc84abe8`, 2026-12-06) |
| B | Descriptive per-route record of recorded outcomes | D1–D3, Packet C | NOT BUILT (operator answer of 2026-12-05) |

A and C may run in parallel: they share only `apps/web/src/server/delegation.server.ts`
and `delegation.server.test.ts` (different functions); land A first if run by
one agent. B extends C's module and must follow it.

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Format and autofix | `bun x ultracite fix` | exit 0 |
| Fast static checks | `bun run check` | exit 0 |
| Lint | `bun run lint` | exit 0 |
| Typecheck | `bun run typecheck` | exit 0 |
| All package tests | `bun run test` | exit 0 |
| Full gate | `bun run verify` | exit 0 |
| One usage-store test file | `(cd packages/usage-store && bun test src/delegation-job-tally.test.ts)` | all pass |
| One report-core test file | `(cd packages/report-core && bun test src/delegation-job.test.ts)` | all pass |
| One web-contract test file | `(cd packages/web-contract && bun test src/delegation.test.ts)` | all pass |
| One CLI test file | `(cd apps/cli && bun test src/delegation.test.ts)` | all pass |
| MCP adapter tests | `(cd packages/mcp-adapter && bun test)` | all pass |
| Web prerequisites (once per session) | `bun --filter @ai-usage/design-system build && bun run --cwd apps/web dev:prepare` | exit 0 |
| One web test file | `(cd apps/web && bun test src/server/delegation.server.test.ts)` | all pass |
| Web SSR render test | `(cd apps/web && bun test src/lib/features/work/delegations/work-delegations.ssr.test.ts)` | all pass |
| Fixture browser spec | `(cd apps/web && bun --bun playwright test e2e/work-threads.spec.ts -g "delegation results")` | 1 passed |
| Settings browser spec (C, B) | `(cd apps/web && bun --bun playwright test e2e/delegation.spec.ts)` | all pass |

Tooling pitfalls: inside `.claude/worktrees/*`, `bun run check` inspects 0
files and reports success (until plan 140 lands): run gates from the main
checkout or a worktree outside `.claude/`. The Playwright stack uses fixed
ports shared by every worktree: run one e2e invocation at a time. Agent shells
may lack `node`; the repository expects Bun.

## Git workflow

- Branch: `feat/delegation-job-session-link` (Packets A and C); Packet B, if
  approved, on `feat/delegation-route-outcomes`.
- Conventional commits in the log's style, one per packet, for example
  `feat(web): link a delegation job to its worker session row` and
  `fix(web): count observed delegation models over every job`.
- Stage explicit paths only (`git add <path> …`), never `git add -A`: other
  sessions may share the worktree. Do not commit unless the operator asked; no
  push, no PR, no attribution trailers.

---

## Step 0 — Data availability and fidelity

### 0a. Synthetic fidelity (executor, no real data)

Confirm by reading, and record the answers in the execution note:

1. `rg -n "nativeSessionId" packages/local-collectors/src/review-worker-contract.test.ts`
   → the shared adapter contract suite asserts the id each fake CLI reports.
   If it asserts none for Codex, add one assertion there in Packet A (the fake
   `codex` emits `thread.started` with a `thread_id`; the outcome's
   `nativeSessionId` must equal it).
2. Collector keys: Claude rows use `harnessKey: 'claude'` and the transcript's
   session id as `sourceSessionId`; Codex rows use `harnessKey: 'codex'` and
   `sourceSessionId: session.id` (`packages/local-collectors/src/codex-history.ts:1328-1333`).
   The join of Packet A assumes the Codex rollout's session id equals the
   `thread_id` that `codex exec --json` prints. No repository test can prove
   this against a real Codex; step 0b measures it.

**Verify**: `rg -n "harnessKey: 'codex'" packages/local-collectors/src/codex-history.ts` → one hit at about `:1332`.

### 0b. Operator-run, read-only count on a copy (the executor never opens real data)

Hand these exact commands to the operator; they need a `sqlite3` shell (any
SQLite client works). They copy the store with `VACUUM INTO` as
`docs/local-store-upgrade.md` ("Backup") does, then read only the copy:

```sh
set -eu
umask 077
STORE="${AI_USAGE_DATABASE_PATH:-$HOME/.config/ai-usage/usage-store.sqlite}"
test -f "$STORE"
WORK="$(mktemp -d)"          # created 0700 by mktemp; the only directory removed below
trap 'rm -rf -- "$WORK"' EXIT
COPY="$WORK/usage-store.sqlite"
sqlite3 -readonly "$STORE" "VACUUM INTO '$COPY'"
test -s "$COPY"

# 1. Jobs per route and model (decides D1).
sqlite3 -readonly -header -column "$COPY" "
SELECT executor_harness, route_id, model_requested, COUNT(*) AS jobs,
       SUM(state IN ('finished','failed','cancelled','refused','abstained')) AS ended,
       SUM(state = 'lost') AS lost
FROM delegation_jobs WHERE route_id IS NOT NULL
GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;"

# 2. Does each stored worker session id resolve to a served row? (fidelity of Packet A)
sqlite3 -readonly -header -column "$COPY" "
SELECT j.executor_harness, COUNT(*) AS with_session_id,
       SUM(EXISTS (
         SELECT 1 FROM served_report_rows AS r
         JOIN served_report_current AS c ON c.singleton = 1 AND c.revision = r.revision
         WHERE r.machine_id = j.machine_id
           AND json_extract(r.source_row_json, '$.source.harnessKey')
               = CASE j.executor_harness WHEN 'claude-code' THEN 'claude' ELSE 'codex' END
           AND json_extract(r.source_row_json, '$.source.sourceSessionId') = j.native_session_id
       )) AS resolved
FROM delegation_jobs AS j WHERE j.native_session_id IS NOT NULL GROUP BY 1;"
# The EXIT trap removes "$WORK" (and only it), also when a step above failed.
```

Run it as one script (`sh plan-152-count.sh`), not pasted line by line into an
interactive shell, so `set -e` and the trap apply. Any failure (missing store,
failed copy, empty copy) stops before a query runs.

Expected: query 2 shows `resolved` close to `with_session_id` for each
harness (jobs whose worker ran since the last collection, or whose transcript
was pruned, stay unresolved). Ask the operator for the counts only, never
ids, paths or texts.

**STOP** if query 2 shows `resolved = 0` for a harness with
`with_session_id > 0` after a collection has run: the id the worker reports is
not the id the collector stores for that harness, and Packet A's link would
never resolve there. Report it; the fix belongs in the worker adapters.

---

## Packet A — Show the worker session id and link the job to its session row

**Files in scope**
- `packages/report-core/src/delegation-job.ts`, `delegation-job.test.ts`
- `packages/web-contract/src/delegation.ts`, `delegation.test.ts`
- `apps/web/src/server/native-session-rows.server.ts` (create),
  `native-session-rows.server.test.ts` (create)
- `apps/web/src/server/work-attempts.server.ts`, `work-attempts.server.test.ts`
- `apps/web/src/server/delegation.server.ts`, `delegation.server.test.ts`
- `apps/web/src/server/delegation-e2e-fixture.server.ts`
- `apps/web/src/lib/features/work/delegations/work-delegations.svelte`,
  `work-delegations-model.ts`, `work-delegations-model.test.ts`,
  `work-delegations.ssr.test.ts`
- `apps/web/e2e/work-threads.spec.ts`
- `apps/web/src/lib/query/options/delegation.test.ts` (only the typed `DelegationJobViewWire` literal at `:21`, which must gain the two fields)
- `apps/cli/src/delegation.ts`, `apps/cli/src/delegation.test.ts`
- `packages/mcp-adapter/src/*.test.ts` (only where an expected view object must gain the field)
- `packages/local-collectors/src/review-worker-contract.test.ts` (only if 0a.1 found no Codex assertion)
- `docs/delegation.md` (§6 "What a result means")

### A1. Add `nativeSessionId` to the shared job view

In `DelegationJobView` (`delegation-job.ts:840`) add, in alphabetical
position after `machineId`:

```ts
  /** The worker's own harness session id, as the harness reported it at launch; `null` before init or when it reported none. */
  readonly nativeSessionId: string | null;
```

In `projectDelegationJobView`'s `build` (`:1417` region) add
`nativeSessionId: job.nativeSessionId,`. It is an identifier: never cut.
In `packages/web-contract/src/delegation.ts`, add
`nativeSessionId: nullable(idSchema),` to `delegationJobViewSchema` (`:618`).

Also give `DelegationJobViewOptions` (`:978`) an optional
`reservedBytes?: number` (default 0, a non-negative safe integer, else throw a
`RangeError`): the projection's budget becomes
`DELEGATION_BOUNDS.maxJobViewBytes - reservedBytes` at every place that
compares with the bound today (`fitsAt` `:1467`, `:1494`, `:1503`, and the
final guard `:1524`). Reason: the web edge appends `nativeSessionRowId` after
projecting, and the wire schema checks the enriched object against the same
bound (`web-contract/src/delegation.ts:727`); without a reservation a view
trimmed to the limit fails to parse once the field is added. MCP and CLI pass
nothing and keep today's budget.

Add to `delegation-job.test.ts` cases: a job with `nativeSessionId: 'abc'`
projects `nativeSessionId: 'abc'`; one with `null` projects `null`; a
maximally reduced view (an existing bound test) still carries the id; with
`reservedBytes: 2048` a near-limit job's view is at most
`maxJobViewBytes - 2048` bytes.

**Verify**: `(cd packages/report-core && bun test src/delegation-job.test.ts)` and
`(cd packages/web-contract && bun test src/delegation.test.ts)` → all pass.

### A2. Show it in the CLI and keep the MCP outputs exact

In `apps/cli/src/delegation.ts`, `renderDelegationJob` (`:436`): add one line
`Worker session: <id>` when `view.nativeSessionId !== null` (human output
only; `--json` already carries the field). Leave the compact list
(`:467`) and the MCP compact entry (`packages/mcp-adapter/src/delegation-list.ts`)
unchanged. Update expected objects in CLI and MCP tests that compare whole
views.

**Verify**: `(cd apps/cli && bun test src/delegation.test.ts)` and
`(cd packages/mcp-adapter && bun test)` → all pass.

### A3. Extract the shared resolver

Create `apps/web/src/server/native-session-rows.server.ts`:

```ts
export type ExecutorHarnessForRows = 'claude-code' | 'codex';
export const COLLECTED_HARNESS_KEY: Readonly<Record<ExecutorHarnessForRows, 'claude' | 'codex'>> = {
  'claude-code': 'claude',
  codex: 'codex',
};
export type ResolveSessionRows = (input: {
  readonly harnessKey: string;
  readonly machineId: string;
  readonly sourceSessionIds: readonly string[];
}) => Promise<ReadonlyMap<string, string>>;
/** Served Session row id per item index; `null` when the item has no session id or no row is served for it. */
export const resolveNativeSessionRowIds: (
  items: readonly { readonly executorHarness: ExecutorHarnessForRows | null; readonly machineId: string; readonly nativeSessionId: string | null }[],
  resolve: ResolveSessionRows,
) => Promise<readonly (string | null)[]>;
```

Group by `(machineId, harnessKey)`, one `resolve` call per group, skip items
with a `null` harness or session id. Move the `createWorkAttemptsServerReaders().resolveSessionRows`
body (`work-attempts.server.ts:138-151`) into an exported
`createResolveSessionRows(databasePath)` in the same module, and make
`work-attempts.server.ts` use both (it passes `routing.machineId` as each
item's `machineId`, as today; keep its `routing.machineId !== null` guard).
Delete `nativeHarnessKey` from `work-attempts.server.ts`.

Test file `native-session-rows.server.test.ts` (model after the fake readers in
`work-attempts.server.test.ts:99`): two harnesses → two calls; a `null` id or
harness → `null` and no call; an unmatched id → `null`; a thrown reader error
propagates.

**Verify**: `(cd apps/web && bun test src/server/native-session-rows.server.test.ts src/server/work-attempts.server.test.ts)` → all pass, with the attempts tests unchanged except imports.

### A4. Resolve rows for delegation jobs on the web server

- `packages/web-contract/src/delegation.ts`: add
  `nativeSessionRowId: nullable(idSchema),` to `delegationJobViewSchema` with
  the comment of `work-attempts.ts:165`, and amend the section comment at
  `:497` to "field for field, plus the web-only `nativeSessionRowId`".
  Confirm the file stays under 1,000 lines (`wc -l`).
- `apps/web/src/server/delegation.server.ts`: add `resolveSessionRows:
  ResolveSessionRows` to `DelegationServerReaders` (`:113`) and to
  `createDelegationServerReaders`. In `listDelegationJobsForServer` and
  `getDelegationJobForServer`, resolve FIRST, from the raw `DelegationJob`s
  (`executorHarness`, `machineId`, `nativeSessionId`, all available before
  projection), with `resolveNativeSessionRowIds`. Then project each job with
  `reservedBytes` equal to the UTF-8 byte length of
  `,"nativeSessionRowId":` plus `JSON.stringify(rowId)` (for `null`, `null`),
  and return `{ ...view, nativeSessionRowId }`. Keep `boundedJobViews` after
  enrichment so the list bound counts the field. Add a server test with a
  near-limit job (reuse the oversized-job builder of
  `packages/web-contract/src/delegation.test.ts`, `projected`) and a resolved
  512-character row id: `parseDelegationJobView` of the answer succeeds. Wrap
  the resolve in the existing failure mapping: a thrown
  `UsageStoreError` becomes `storeReadFailure(..., 'Delegation jobs')`
  (`usageStoreErrorReasonFrom` classifies it); `store-missing` cannot occur
  after a successful job read but maps to "no row".
- Fix the readers fake in `delegation.server.test.ts:129` (add
  `resolveSessionRows: () => Promise.resolve(new Map())`) and add cases: a
  finished Claude job whose session id the fake resolves → `nativeSessionRowId`
  set; a Codex job → resolved under `'codex'`; a job without a session id →
  `null`, resolver not called; resolver throws → typed `unavailable` failure.
- `delegation-e2e-fixture.server.ts`: give the first finished job (id
  `11111111-1111-4111-8111-111111111111`) a fixed `nativeSessionRowId` (any
  constant string; the fixture runtime does not navigate to it) and every other
  job `null`.

**Verify**: `(cd apps/web && bun test src/server/delegation.server.test.ts)` → all pass.

### A5. Render the link

In `work-delegations.svelte`, inside the `<details>` next to `usageLine`
(`:293`): when `job.nativeSessionRowId` is set, render
`<a class={workLink} href={detailHref(job.nativeSessionRowId)} aria-label="Open session detail of delegation {shortJobId(job.jobId)}" data-work-delegation-session>Open session detail</a>`
(the accessible name starts with the visible text, WCAG 2.5.3 "label in
name"; the job id only disambiguates links in the list)
with `detailHref` built as in `work-attempts.svelte:65`
(`sessionRoutePathname` from `../../sessions/detail/session-route`). When the
row id is `null` but `job.nativeSessionId` is set, render one muted sentence
from a new constant in `work-delegations-model.ts`:
`WORKER_SESSION_NOT_IN_REPORT_TEXT = 'The worker session is not in the current report yet.'`
When both are `null`, render nothing. Copy says "worker session", never
"result" or "proof".

Tests: `work-delegations.ssr.test.ts` renders the three cases (link with the
expected `href`, sentence, nothing). `e2e/work-threads.spec.ts`, in the test
"My work keeps delegation results and human acceptance reachable through
session intake" (`:128`): open the finished job's `<details>` and assert
`[data-work-delegation-session]` is visible with an `href` containing the
fixture row id, then call the file's own `assertAxe(page)` helper
(`work-threads.spec.ts:93`) with the `<details>` open. That test calls no axe
check today (axe runs only at `:753`-`:828`, outside the `-g` filter), so this
call is what makes "axe clean" true for the new markup (ADR 0013).

**Verify**: the SSR test and the fixture browser spec from the commands table → pass.

### A6. Document

`docs/delegation.md` §6: one paragraph: the job records the worker's own
session id (shown by `ai-usage delegation status` and `delegation.status`);
My work → Delegation results links to that session in the report once the
session has been collected into the current served revision.

**Packet A done when**
- [ ] `rg -n "nativeHarnessKey" apps/web/src` → no match
- [ ] `rg -n "nativeSessionId" packages/report-core/src/delegation-job.ts packages/web-contract/src/delegation.ts` → hits in the view type, the projection and the schema
- [ ] `wc -l packages/web-contract/src/delegation.ts` → under 1000
- [ ] the six test commands of A1–A5 pass; `bun run verify` exits 0
- [ ] fixture browser spec passes, axe clean

---

## Packet C — Count observed models over every job

**Files in scope**
- `packages/usage-store/src/delegation-job-tally.ts` (create), `delegation-job-tally.test.ts` (create), `src/reader.ts`
- `packages/usage-store/src/delegation-store.ts`: ONLY add `export` to `assertDelegationTables` (`:544`, private today), so the new module reuses the guard instead of copying it
- `apps/web/src/server/delegation.server.ts`, `delegation.server.test.ts`, `delegation-e2e-fixture.server.ts`

### C1. The aggregate read

`queryDelegationModelTally({ dbPath })` in the new module:

```sql
SELECT executor_harness, model_requested, model_resolved,
       COUNT(*) AS jobs, MAX(requested_at) AS last_seen_at
FROM delegation_jobs
WHERE executor_harness IS NOT NULL AND model_requested IS NOT NULL
GROUP BY executor_harness, model_requested, model_resolved
ORDER BY executor_harness, model_requested, model_resolved IS NULL, model_resolved
LIMIT ?   -- bound + 1, to compute `omitted`
```

Return `{ rows, omitted }` with rows typed through the report-core vocabulary
(`DELEGATION_EXECUTOR_HARNESSES`); a row whose harness is outside it is
counted in `skipped`, never dropped silently. Bound: `DELEGATION_WEB_BOUNDS.maxListLimit`
is a web constant; define the store bound locally (`maxGroups: 200`) and let
the web server slice to its own bound. Export from `src/reader.ts`.

Tests (model after `delegation-store.test.ts` setup, disposable store via the
existing helpers): 60 jobs of one model → `jobs: 60` (the regression: today's
page would say 50); `null` resolved model grouped separately and ordered last;
missing tables → the `schema-too-old` failure that `assertDelegationTables` raises.

### C2. Use it in the settings view

Add `readModelTally` to `DelegationServerReaders`; `observedModels` comes from
it instead of `observedModelsOf(inputs.jobs)`. The catalog rows (`modelsOf`)
must NOT be computed from the bounded group list: beyond `maxGroups` they
would undercount silently, the very defect this packet removes. Add a second
function in the same module, `queryDelegationCatalogTally({ dbPath, entries })`,
taking the catalog's `(harnesses, nativeId, alias)` entries (already bounded
by `DELEGATION_CONFIG_BOUNDS.maxModels`) and returning per entry, over every
job with a non-null `model_resolved` whose `model_requested` is the entry's
`nativeId` or `alias` and whose harness is listed: `jobs`, the latest
`requested_at`, and the `model_resolved` of that latest job (ties broken by
`job_id DESC`, as `queryDelegationJobs` orders). `modelsOf` reads that.

Missing store: today the settings page treats a missing store as no jobs, not
a failure (`delegation.server.ts:491`). Both new reads keep that: a
`UsageStoreError` with reason `store-missing` maps to empty rows; every other
failure maps through `storeReadFailure(…, 'Delegation jobs')`. Test both
paths with a fake reader. Delete `observedModelsOf` and stop
reading 50 jobs for the settings view if nothing else in
`assembleDelegationSettings` uses `inputs.jobs` (check with `rg`). Keep the
same order and wire shape. Update the e2e settings fixture only if its shape
changed (it should not).

Tests in `delegation.server.test.ts`: the fake tally with 60 jobs for one
model → `observedModels[0].jobs === 60` and the catalog row's `observed.jobs === 60`.
In `delegation-job-tally.test.ts`: 201 distinct model groups → the group list
reports `omitted: 1` while the catalog tally for the cut-off model still
counts its jobs.

**Packet C done when**
- [ ] `(cd packages/usage-store && bun test src/delegation-job-tally.test.ts)` → pass
- [ ] `(cd apps/web && bun test src/server/delegation.server.test.ts)` → pass
- [ ] `rg -n "observedModelsOf" apps/web/src` → no match
- [ ] settings browser spec passes; `bun run verify` exits 0

---

## Packet B — Descriptive per-route record (only after D1–D3)

**Files in scope**
- `packages/usage-store/src/delegation-job-tally.ts`, its test, `src/reader.ts`
- `packages/web-contract/src/delegation-tally.ts` (create), `delegation.ts` (one import, one field), `delegation.test.ts`
- `apps/web/src/server/delegation.server.ts`, its test, `delegation-e2e-fixture.server.ts`
- `apps/web/src/lib/features/delegation/delegation-synthetic.ts` (synthetic settings must carry the new field)
- the component D2 names: (a) a new `apps/web/src/lib/features/delegation/route-outcomes-section.svelte` mounted where `models-section.svelte` is mounted, plus `delegation-model.ts` for its fixed texts; or (b) `work-delegations.svelte`
- `apps/web/e2e/delegation.spec.ts` (D2 a) or `apps/web/e2e/work-threads.spec.ts` (D2 b)
- `docs/adr/<next free number>-descriptive-delegation-route-record.md` (create), `docs/adr/README.md` (index row), `docs/delegation.md`

### B1. ADR first

Write the ADR (next free number in `docs/adr/` at execution time; 0093 is
the last on main at planning; do not reuse 0086–0088, they collide with an
unmerged branch). Status Accepted, Extends 0077 and 0015. Decision: a route
record counts recorded facts per (harness, route id, model requested) with
the group's `n`; it states no rate, average, ranking, cost, token total or
"success"; it is never read by qualification, `orderHint` or any selector.
Rejected: success rates (CONTEXT.md "Avoid: success, score"), cost per route
(ADR 0015), automatic route choice (ADR 0077 `:259-260`).

### B2. The aggregate

`queryDelegationRouteTally({ dbPath })` in the same module. One statement:
a CTE picks, per job, the newest non-`automated-check` verification and the
newest `operator` acceptance with
`ROW_NUMBER() OVER (PARTITION BY job_id ORDER BY recorded_at DESC, evaluation_id DESC)`
(the job view's tie-break, `delegation-job.ts` `newestFirst`), then groups
`delegation_jobs` with `route_id IS NOT NULL` by
`(executor_harness, route_id, model_requested)` and counts:

| Field | Definition |
|---|---|
| `jobs` | rows in the group |
| `executed` | `{ succeeded, failed, cancelled, notRun, running, unknown }` via the job view's `EXECUTION_STATUS` (`delegation-job.ts:982-992`) |
| `structuredResult` | `result_kind = 'review'` |
| `verified` | `{ confirmed, partiallyConfirmed, refuted, inconclusive, notVerified }` from the newest verification |
| `accepted` | `{ accepted, rejected, takenOver, pending }` from the newest operator acceptance |
| `retries` | `attempt_number > 1` |
| `lastRequestedAt` | `MAX(requested_at)` |

Bound the groups (`maxGroups`) with `omitted`. The model test is the
contract: build 30 synthetic jobs with mixed states and evaluations, compute
the expected counts by calling `projectDelegationJobView(...).status` on each
job and counting in TypeScript, and assert the SQL result equals it. Add a
case where a calling model recorded `accepted`-like text in a verification:
it must never count as an operator acceptance.

If D3 = (b), add `queryReviewAttemptRouteTally` over `review_attempts`
grouped by `candidate_id`, with its own fields (no verification, no
`takenOver`), as a separate list; never summed with jobs.

### B3. Contract and server

`delegation-tally.ts`: `delegationRouteTallySchema` (strict object, counts via
the existing count schemas, `omitted`), imported into
`delegationSettingsViewSchema` as `routeOutcomes`. The settings server adds a
`readRouteTally` reader, with the missing-store rule of C2 (`store-missing`
→ no rows; any other failure → `storeReadFailure`). Label each row with the label of the matching
`routes[]` entry (`routeStatusOf`, `delegation.server.ts:240-301`) when the
route id is still declared; otherwise `"<harness> · <route id> (no longer
declared)"`. Do not parse the account scope back out of the route id's JSON:
the id is an identifier, not a data carrier.

### B4. UI

Per D2. A table with one row per group, columns in this order: Route, Model
requested, Jobs (n), Ran (succeeded / failed / cancelled / unknown), Structured
result, Verified (confirmed / partly / refuted / inconclusive / not verified),
Accepted (accepted / rejected / taken over / pending), Retries, Last requested.
The fixed note from D2. No colour scale, no bar, no sort control, no
percentage. A row with `jobs < 20` shows "small sample (n = <jobs>)" in its
Jobs cell. Keyboard and screen-reader equivalence as the observed-models
table (`models-section.svelte:176-199`, scrollable region with `tabindex`).

### B5. Tests and docs

- usage-store model test (B2); web-contract parse test (valid, unknown key
  refused); server test with a fake tally; the browser spec D2 names asserts
  the table, the note and one small-sample marker, then runs that file's axe
  helper on the page showing the table (`expectNoAxeViolations`,
  `delegation.spec.ts:47`, or `assertAxe`, `work-threads.spec.ts:93`).
- `docs/delegation.md`: a short section naming the record and its limits.

**Packet B done when**
- [ ] the ADR exists and is indexed in `docs/adr/README.md`
- [ ] the model test passes; `rg -n "rate|percent|score|best" apps/web/src/lib/features/delegation/route-outcomes-section.svelte` → no match (D2 a)
- [ ] browser spec passes, axe clean; `bun run verify` exits 0

---

## Test plan (summary)

| Behaviour | Seam | File |
|---|---|---|
| View carries the worker session id, never cut | report-core model | `delegation-job.test.ts` |
| Wire accepts the two new fields, refuses unknown keys | contract parse | `web-contract/src/delegation.test.ts` |
| Rows resolved per harness, failures typed | web server with fake readers | `native-session-rows.server.test.ts`, `delegation.server.test.ts`, `work-attempts.server.test.ts` |
| Link / sentence / nothing | SSR render | `work-delegations.ssr.test.ts` |
| Link reachable in the page, axe clean | Playwright fixture suite | `e2e/work-threads.spec.ts` |
| Model counts over every job | disposable store | `delegation-job-tally.test.ts` |
| Route record equals the job view's status rule | disposable store vs report-core projection | `delegation-job-tally.test.ts` |

No test reads a source file's text. No `.only` / `.skip`.

## Done criteria (whole plan, B excluded when deferred)

- [ ] `bun run verify` exits 0 from the main checkout or a worktree outside `.claude/`
- [ ] the fixture browser spec and the settings browser spec pass
- [ ] `git status` shows only files listed in the packets' scopes
- [ ] the execution note records step 0a answers, the operator's step 0b counts (numbers only) and the D1–D3 answers
- [ ] `plans/README.md` status row updated (unless the dispatcher maintains it)

## STOP conditions

- Step 0b query 2 shows no resolution at all for a harness after a collection: the worker's id is not the collector's id.
- `querySessionRowsBySourceSessionIds` refuses Codex or Claude session ids as invalid identifiers (`validIdentifier`, `work-session-join.ts:329-331`) in a test with realistic ids.
- Adding the fields pushes `packages/web-contract/src/delegation.ts` to 1,000 lines or more and the tally move of design decision 6 does not bring it back.
- A change would touch the engine (`packages/usage-engine-runtime`), a store schema (`delegation-schema.ts`, `migration.ts`) or the RPC procedure table: none is needed.
- Packet B's SQL counts differ from the job view's status for any synthetic job and the cause is the view, not the SQL: the definition must not fork; report instead.
- An operator answer to D2 asks for a rate, ranking or cost column: that needs ADR 0015/0077 revisited first; stop and say so.

## Findings re-checked and dropped

- "Usage is persisted but not shown" (implied by the audit's evidence list): shown already, labelled "as reported by the harness" (`work-delegations-model.ts:27`, `work-delegations.svelte:293`). Nothing to add; volume per run is reached through the session link instead.

## Explicitly deferred

- Token or API-value totals per route: legitimate volume facts, but harness-reported job usage is partial and a per-route total invites efficiency comparison; revisit only with the operator after Packet B has been lived with.
- Resolving the session row in the CLI and MCP reads (they would need the served revision).
- Grouping a retry chain (`retry_of`) into one line in the record.
- A worker session row back-linking to its job in the session detail (needs a read of delegation tables from the session detail path; plan 155 territory).

## Maintenance notes

- If a third executor harness becomes supported (`DELEGATION_EXECUTOR_HARNESSES`), `COLLECTED_HARNESS_KEY` fails to typecheck until mapped: intended.
- If plan 148 replaces valibot in `web-contract`, the new schemas move with the rest; the field names are the contract.
- Review focus: the SQL in Packet B must match `projectDelegationJobView`'s status rule; the model test is what guarantees it, so a reviewer should check that test builds its expectation from the projection and not from a copy of the SQL logic.

### Follow-up to packet C: observed model groups left out are stated (2026-12-09)

- The Delegation settings view carries a required `omittedObservedModels`
  count (`packages/web-contract/src/delegation.ts`, `countSchema`): a producer
  that forgets it fails the parse instead of showing a list that looks complete.
- `apps/web/src/server/delegation.server.ts`: `readModelTally` returns the
  store's whole `DelegationModelTally` (`omitted`, `rows`, `skipped`); a missing
  store answers `{ omitted: 0, rows: [], skipped: 0 }`. `talliesOf` keeps the
  tally whole, and `assembleDelegationSettings` takes it as `observedModels`,
  lists the first 50 rows (`DELEGATION_WEB_BOUNDS.maxListLimit`) and counts
  `omitted + skipped + rows past the web bound`. The three terms are disjoint:
  `omitted` is the groups past the store's group bound, `skipped` the returned
  groups whose harness is outside the executor vocabulary, the last term the
  shown-able rows the web bound cuts.
- The models section states the count under the table ("N more model groups
  are not shown.", "1 more model group is not shown."); with no listable group
  and a non-zero count it says "N model groups are not shown." in place of
  "No delegation run has reported a model yet." The sentence comes from
  `observedModelsOmittedText` in `delegation-model.ts`.
- The e2e fixture and the synthetic view carry the field at 0.
- Not changed: the issue cut (`maxIssues`) and the route cut (`maxRoutes`) in
  the same assembly; a configuration does not reach the issue bound and the
  routes are already bounded by the qualification.
