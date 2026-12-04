# Plan 134: One Rule for Cost, Unknown Values, Periods and Time Zone, in the CLI and the Web

> **Executor instructions**: This plan is seven packets (A–G). Each packet can be
> executed and reviewed alone, in the chain order given in "Packet status".
> Follow each packet's steps in order and run every verification command;
> confirm the expected result before moving on. If a STOP condition occurs,
> stop and report; do not improvise. When a packet is done, update its row in
> "Packet status" only if the operator asked you to maintain this file;
> otherwise report and let the orchestrator update `plans/README.md`.
>
> **Drift check (run first)**:
> `git diff --stat bd020477..HEAD -- packages/report-core/src/analytics.ts packages/report-core/src/report-data.ts packages/report-core/src/session-query.ts packages/report-core/src/focused-report-query.ts packages/report-core/src/provider-status.ts packages/report-core/src/harness-metadata.ts packages/report-core/src/provenance.ts packages/report-data/src/project-projection.ts packages/usage-store/src/session-query-sqlite.ts packages/usage-store/src/focused-report-query-sqlite.ts apps/cli/src apps/web/src/lib/features/report/overview apps/web/src/lib/features/report/range/activity-explorer.svelte apps/web/src/lib/features/report/composition apps/web/src/lib/features/report/provider-status-model.ts apps/web/src/lib/features/shell/provider-quota-rail.ts apps/web/src/lib/features/sessions apps/web/src/lib/features/work apps/web/src/lib/features/sync/manual-transfer-model.ts apps/web/src/lib/features/delegation/delegation-model.ts apps/web/src/lib/foundation/presentation/format.ts apps/web/src/lib/foundation/session/session-analysis-model.ts apps/web/src/server/session-detail.server.ts docs/adr/0045-desktop-quota-feed-through-the-cli.md`
> and, for the guide that #114 created (refreshed at `e938dc29`):
> `git diff --stat e938dc29..HEAD -- docs/reports.md`
> If a file a packet touches changed, re-locate every cited symbol by name and
> compare the "Current state" excerpts with the live code. A cited symbol that
> no longer exists, or an excerpt whose logic changed, is a STOP for that
> packet.

## Status

- **Priority**: P1
- **Effort**: M overall (A S, B M, C M, D S, E S, F S)
- **Risk**: MED for B and C (they change two parity paths each: the pure
  `report-core` engine and its SQLite mirror); LOW for A, D, E, F
- **Depends on**: none. Packet D's exit-code step waits for operator decision 1.
- **Category**: bug
- **Planned at**: commit `bd020477`, 2026-12-03
- **Refreshed**: 2026-12-04 against `e938dc29` for the parts touched by #112, #114 and #115
- **Origin**: two-pass audit of 2026-12-03 (read-only, main at bd020477)

## Why this matters

The product rule is that the dollar figure is a legibility proxy for work
volume (ADR 0015), that an unknown is shown as unknown and partial sums as
explicit lower bounds (ADR 0016, ADR 0017), and that each concept has one
canonical number on every surface (ADR 0018). Today the CLI sums API value two
ways inside one report, campaign rows in Sessions print `$0.00` for values
nobody measured, the Activity legend's range total counts days outside the
selected period at Week/Month granularity, the terminal prints an unmeasured
quota as `0%`, `ai-usage quota` hides a refresh where every provider failed,
and `--payload-json` declares UTC instead of the stored zone. Three small
consistency debts sit next to these: one duration written three ways, harness
labels redeclared with a different spelling, and CLI help naming two quota
providers out of three. After this plan, every one of these surfaces derives
its number, its "unknown" and its label from one owner.

## Findings covered

| Label | Statement | Resolved by | Audit verification / what this plan confirmed |
|---|---|---|---|
| P04 | One rule for cost and unknown, in the CLI and the web | A, B, C, D | umbrella of NUM-07..10; confirmed through its parts |
| NUM-07 | The CLI sums a partially priced session as 0 in "~API total", "By provider", "By harness", and as its known subtotal in "By model" | A | re-read; confirmed `analytics.ts:321-339`, `:234-237`, `:349`; project-group cost has the same priced-only rule at `apps/cli/src/usage-read-model.ts:124` and `packages/report-data/src/project-projection.ts:296` |
| NUM-08 | Campaign rows show unknown `$Actual`/`$Sub` as `$0.00` (and CSV `0`) | B | re-read; confirmed `session-query.ts:1265`, `:1270`, SQL `session-query-sqlite.ts:423-437`, `:488-489`, `:498`, `:501`, `:675-692` |
| NUM-09 | The Activity range total and legend shares include days outside the period at Week/Month granularity | C | re-read (not viewed in a browser); confirmed `timeline-window.ts:51-71`, `:209-234`, `focused-report-query-sqlite.ts:945-950` |
| NUM-10 | An unmeasured quota window prints `0%`; warning thresholds 70/90 in the CLI vs 80 in the web | D | re-read; confirmed `apps/cli/src/quota.ts:59`, `:65`, `:312-320`; web `provider-quota-rail.ts:53`, `provider-status-model.ts:150` |
| NUM-11 | `ai-usage quota` exits 0 and prints no warning when every refresh fails | D | re-read; confirmed `apps/cli/src/app.ts:305-323`; the run classification (`:115-127`) feeds the wide event only |
| NUM-12 | CLI `--payload-json` declares UTC | A | re-read; confirmed `apps/cli/src/usage-read-model.ts:164-173` omits the 9th argument of `createUsageReportPayload` (`report-data.ts:415-425`, default `'UTC'`) |
| DEBT-09 | One duration written three ways ("90m"/"1.5h", "1h 30m", "1 h 30"); ages and `formatBytes` duplicated | F | re-read; confirmed all sites (see packet F) |
| DEBT-10 | Harness labels redeclared and diverged; two places branch on the label string | E | re-read; corrected: two of the five "copies" are provider-family labels, not harness labels (see "Findings re-checked") |
| NUM-15 item 4 | The timeline throws when one series key carries two labels, taking the whole Overview down | G | read, not reproduced (low confidence in the audit); confirmed reachable for the project dimension: the key is normalised (`session-query.ts:1097-1100`, `project-group.ts:26-27` lowercases and folds separators) while the label is the raw `row.project` (`:1096`), so "Notes" and "notes" share a key; the throw becomes `IncompatibleStore` "overview unavailable" (`apps/web/src/lib/server/rpc/report.ts:196-207`) |
| K42 (second half) | CLI help says quota covers "(Claude, Codex)" | E | re-read; confirmed `apps/cli/src/cli.ts:186`; three provider-usage sources exist (`packages/report-core/src/source-control.ts:92-121`: Codex, Claude, OpenCode) |

## Packet status

| Packet | What | Chain | Status |
|---|---|---|---|
| A | CLI analytics and project groups use the known subtotal; `--payload-json` carries the stored zone | 1 | TODO |
| B | Campaign rows keep unknown actual and subscription value unknown | 2 | TODO |
| C | Activity range totals cover exactly the selected days | 3 | TODO |
| D | Terminal quota: unmeasured is "—", one threshold, freshness, refresh failures on stderr (+ exit code per decision 1) | 4 | TODO |
| E | Harness labels from the registry; provider-family labels in one table; CLI help derived | 4 (after D) | TODO |
| F | One duration, age and byte formatter in `apps/web` | 4 (after E) | TODO |
| G | A timeline key with two labels shows one deterministic label and says so, instead of failing the Overview | 3 (after C) | TODO |

Packet G edits `buildFocusedTimelineFromAggregates` and `assertFocusedTimeline`,
which packet C also edits: run it after C on C's branch.

Chains 1, 2 and 3 share no file and may run in parallel, each on its own
branch. Chain 2 (B) and chain 4 (E) both edit `packages/report-core/src/provenance.ts`
in distinct hunks (B adds marker kinds near `:269-289`, E rewrites `:226-233`):
whichever lands second rebases. Packet C must land before plan 138 packet J,
which deletes `synthetic-report-destination.svelte` and takes over the preview
threading C adds there. Chain 4 runs D, then E, then F on one branch: D and E both edit
`packages/report-core/src/provider-status.ts`,
`apps/web/src/lib/features/shell/provider-quota-rail.ts` and
`apps/web/src/lib/features/report/provider-status-model.ts`; E and F both edit
`apps/web/src/lib/features/work/work-attention-model.ts` and
`apps/web/src/lib/features/work/work-thread-model.ts`.

## Constraints that apply to every packet

- **Two planes (ADR 0009)**: only `apps/usage-engine` opens the usage store
  read-write; web and CLI read through `query_only` connections; the control
  plane never carries report data. No packet changes this. No packet changes a
  store schema: `USAGE_STORE_SCHEMA_VERSION` stays as it is and no `CREATE
  TABLE`/migration SQL changes.
- **Contract-first browser boundary (ADR 0076)**: browser code imports only the
  oRPC contract and `report-core` types; TanStack Query owns server state.
  Packet C changes a response shape: update the result validator in
  `report-core` that the contract uses (see packet C), nothing else.
- **ADR 0018** (quoted): "Each measurable concept has exactly one canonical
  aggregation, defined once in `report-core` and mirrored byte-for-byte by the
  SQLite projection; every surface reuses it." and "Parity between the pure and
  SQLite engines is pinned by tests."
- **ADR 0016** (quoted): "partial aggregates present as explicit lower bounds
  rather than being dropped or silently completed."
- **ADR 0015**: copy says "API value", never "cost", "spend" or "savings", for
  locally derived dollar figures. Do not add such words.
- **ADR 0019**: "The three engines that evaluate periods (pure model, SQLite
  projection, browser range model) are kept in parity by tests; a semantics
  change lands in all three or not at all."
- `CONTEXT.md` vocabulary is binding: **Harness** ("An installed AI coding tool
  … such as Claude Code, Codex, OpenCode, or Cursor"), **Provider** ("The
  billing or subscription route … such as Claude API, Claude sub …"), **Cost
  approximation** (avoid "bill, invoice, actual spend").
- Biome caps cognitive complexity at 20 and non-test files at 1,000 lines. Do
  not add a `legacy, plan 127` suppression. `focused-report-query.ts` (2,000+
  lines) and `session-query-sqlite.ts` already carry file-level debt: put new
  logic in the smallest function that owns it, and if a file-size rule fires
  on a file you grew, STOP.
- Extend before adding: every new export below names why no existing one fits.
- Tests assert through a model, store, HTTP or browser seam, never by reading a
  source file. No `.only`/`.skip`.
- Fixtures only. Never open a store under `$HOME/.config/ai-usage` or any real
  harness history.

## Commands you will need

| Purpose | Command (from the repository root unless a `cd` is shown) | Expected |
|---|---|---|
| Format + autofix before committing | `bun x ultracite fix` | exit 0 |
| Static checks | `bun run check` | exit 0 |
| Lint (Biome restricted imports + boundary checkers) | `bun run lint` | exit 0 |
| Type check | `bun run typecheck` | exit 0 |
| All unit tests | `bun run test` | exit 0 |
| Build | `bun run build` | exit 0 |
| Broad gate | `bun run verify` | exit 0 (check + lint + typecheck + test + build) |
| One `report-core` test file | `cd packages/report-core && bun test src/analytics.test.ts` | all pass |
| One `usage-store` test file | `cd packages/usage-store && bun test src/session-query-sqlite.test.ts` | all pass |
| One `report-data` test file | `cd packages/report-data && bun test src/project-projection.test.ts` | all pass |
| One CLI test file | `cd apps/cli && bun test src/quota.test.ts` | all pass |
| One web unit test file | `cd apps/web && bun --filter @ai-usage/design-system build && bun run dev:prepare && bun test src/lib/features/report/overview/timeline-window.test.ts` | all pass (`dev:prepare` creates `.svelte-kit`; without it Vite SSR tests fail with a misleading `node:module` resolve error) |
| One Playwright spec | `cd apps/web && bun --filter @ai-usage/design-system build && bun run dev:prepare && bun --bun playwright test e2e/time-range.spec.ts` | all pass |
| Full browser suite | `bun run test:e2e` | exit 0 |
| Demo browser suite | `bun run test:e2e-demo` | exit 0 |

Tooling pitfalls: inside `.claude/worktrees/*` `bun run check` inspects 0 files
and reports success (until plan 140 lands), so run gates from the main checkout
or a worktree outside `.claude/`. The Playwright stack uses fixed ports shared
by every worktree: never run two e2e suites at once on the machine; take the
shared e2e lock the repository's other plans use. Agent shells may lack
`node`; the repo expects Bun (put a `node` → `bun` shim first on `PATH` if
lefthook or a tool asks for `node`; do not skip hooks).

## Git workflow

- Branches: chain 1 `fix/cli-known-subtotal-and-payload-zone`; chain 2
  `fix/campaign-unknown-cost`; chain 3 `fix/activity-range-edge-buckets`;
  chain 4 `fix/quota-labels-and-formats` (one commit per packet).
- Conventional commits like the log, for example
  `fix(report-core): sum the known API subtotal in CLI analytics`,
  `fix(usage-store): keep unknown campaign actual and subscription value null`,
  `fix(cli): print an unmeasured quota window as unknown`,
  `refactor(web): one duration and age formatter`.
- Stage explicit paths only (`git add <path> …`), never `git add -A`: other
  sessions may write to the same worktree. Do not commit unless the operator
  asked; never push or open a pull request; no AI or tool attribution in any
  commit, branch or file.

---

## Packet A: CLI analytics and project groups use the known subtotal; `--payload-json` carries the stored zone

### Current state

- `packages/report-core/src/analytics.ts` — the grouping engine
  (`groupAnalytics`) and the CLI-facing summary (`calculateAnalytics`).
  - `:234-237` — an unpriced row adds `input.costLowerBound ?? 0`:
    ```ts
    if (input.pricedCost == null) {
      group.unpriced++;
      group.costSum += input.costLowerBound ?? 0;
    ```
  - `:321-339` `rowToAnalyticsInput` sets no `costLowerBound`, so "By
    provider" and "By harness" (`:378-379`, through `groupBy`) add 0 for a
    partially priced session; `groupModelAnalytics` (`:295-319`) sets
    `costLowerBound: segment.costApprox`, so "By model" adds the known part.
  - `:345-349` `calculateAnalytics`: `totalCost` sums fully priced rows only and
    is the "~API total" header and the share denominator for provider/harness.
- The canonical rule is already written in
  `packages/report-core/src/focused-report-query.ts:954-972`:
  ```ts
  // Known subtotal of every visible session — fully priced or not. Overview
  // groups, breakdown groups, project groups and `buildFocusedReportSummary` must
  // all sum this; only means use fully priced rows.
  const analyticsInput = (row: SessionPresentationRow): AnalyticsRowInput => ({
    ...
    costLowerBound: usageRowApiPriceMeasurement(row).knownCost,
  ```
  and `buildFocusedReportSummary` (`:577-607`) sets
  `totalCost = priceMeasurement.knownCost`, `meanCost` over fully priced rows.
- `apps/cli/src/render/analytics.ts` — terminal rendering:
  `:41` group cell `(group.priced ? `$${group.costSum…}` : '–') + (group.unpriced ? '*' : '')`;
  `:77` header `~API total $<totalCost>`; `:104-108` footer
  "* $API sums priced sessions only; …".
- Project-group cost, priced-only, in two places that both feed the payload:
  `apps/cli/src/usage-read-model.ts:124` and
  `packages/report-data/src/project-projection.ts:296`:
  `cost: rows.reduce((total, row) => total + (usageRowPricedCost(row) ?? 0), 0)`.
- `packages/report-core/src/report-data.ts:415-425` —
  `createUsageReportPayload(report, options, generatedAt, facets, warnings, projectGroups, projectGroupConfigs, datasets, timeZone = 'UTC')`.
  `apps/cli/src/usage-read-model.ts:164-173` (`createServedUsageReport`) passes
  8 arguments, so both `ai-usage --payload-json` and `--stored --payload-json`
  declare UTC. `input.support` is a `FocusedReportSupport`
  (`focused-report-query.ts:75`, `Omit<UsageReportPayload, 'rows' | 'tableRows'>`),
  so `input.support.timeZone` is the zone the engine stored at publication
  (`packages/report-data/src/report-assembly.ts:99-108` passes `input.timeZone`).
- `AnalyticsSummary` is part of the persisted payload (`report-data.ts:147`,
  validator `:295`). Its shape must not change: values only. Stored analytics
  from an older publication are replaced at the next publication.

### Files in scope

`packages/report-core/src/analytics.ts`, `packages/report-core/src/analytics.test.ts`,
`apps/cli/src/render/analytics.ts`, `apps/cli/src/report.test.ts`,
`apps/cli/src/usage-read-model.ts`, `apps/cli/src/usage-read-model.test.ts`,
`packages/report-data/src/project-projection.ts`,
`packages/report-data/src/project-projection.test.ts`.

### Steps

1. **Test first** in `analytics.test.ts` (model after the existing
   `'preserves a known model subtotal when attribution for that model is incomplete'`
   at `:252`): build three rows — one fully priced ($10), one partially priced
   (one segment priced $4, one unpriced), one with no known price ($0,
   `costKnown: false`). Assert: `totalCost === 14`; the sum of `costSum` over
   `byProvider`, over `byHarness` and over `byModel` each equals 14;
   `meanCost === 10`, `medianCost === 10`, `pricedCount === 1`,
   `unpricedCount === 2`; `costPer100Lines` is unchanged from today's formula
   on fully priced cost. Run it: it fails on the provider/harness sums and on
   `totalCost`.
2. In `rowToAnalyticsInput`, add
   `costLowerBound: priceMeasurement.knownCost` (the `usageRowApiPriceMeasurement(row)`
   it already computes). In `calculateAnalytics`, keep `pricedCosts` for
   `meanCost`, `medianCost`, `pricedCount`, `unpricedCount` and
   `costPer100Lines` (rename the local to `fullyPricedCost` for the latter), and
   set `totalCost` to the sum of `usageRowApiPriceMeasurement(row).knownCost`;
   pass that `totalCost` to `groupBy`. Do not change `AnalyticsSummary` or
   `AnalyticsGroup` fields.
   **Verify**: `cd packages/report-core && bun test src/analytics.test.ts` → all pass.
3. CLI presentation (`apps/cli/src/render/analytics.ts`), the same three states
   the web uses (`apps/web/src/lib/foundation/presentation/report-value.ts:35-60`):
   exact `$X`; lower bound `≥ $X` when the figure includes an unpriced row and
   `X > 0`; unknown `–` when the figure is 0 and includes an unpriced row.
   - header: lower bound when `unpricedCount > 0`;
   - group cell: lower bound when `group.unpriced > 0`; drop the `*` marker;
   - footer: replace "* $API sums priced sessions only;" with a sentence that
     says `≥` marks a known subtotal where some model prices are unavailable,
     keep the `n/a` and `$/sess & median` clauses.
   Add a test in `apps/cli/src/report.test.ts` (model after
   `'limit affects table rows while analytics rows remain complete'` at `:94`)
   that renders the terminal report for the step-1 rows with colour disabled
   and asserts the header contains `≥ $14.00`, and that the provider and
   harness tables show the same `≥ $14.00` total for a single provider.
4. Project groups: in both `usage-read-model.ts:124` and
   `project-projection.ts:296` replace `usageRowPricedCost(row) ?? 0` with
   `usageRowApiPriceMeasurement(row).knownCost` (import from
   `@ai-usage/report-core/usage-row`; keep `priced` as the fully priced count).
   Add a case to `project-projection.test.ts` with one partially priced row
   asserting `cost` equals its known subtotal.
5. Time zone: pass `input.support.timeZone` as the 9th argument at
   `usage-read-model.ts:164-173`. In `usage-read-model.test.ts`, extend the
   test that calls `createServedUsageReport` (`:82`) or add one: a support
   object with `timeZone: 'Europe/Paris'` yields `payload.timeZone === 'Europe/Paris'`.
   **Verify**: `cd apps/cli && bun test src/usage-read-model.test.ts src/report.test.ts` → all pass;
   `cd packages/report-data && bun test src/project-projection.test.ts` → all pass.

### Done criteria (A)

- `grep -n "usageRowPricedCost(row) ?? 0" apps/cli/src/usage-read-model.ts packages/report-data/src/project-projection.ts` → no match.
- `grep -n "sums priced sessions only" apps/cli/src/render/analytics.ts` → no match.
- The four test files above pass; `bun run typecheck` and `bun run lint` exit 0.

---

## Packet B: Campaign rows keep unknown actual and subscription value unknown

### Current state

- Every top-level Sessions row is a campaign row. Child rows carry
  `costActual: number | null` and `costQuota?: number | null`
  (`packages/report-core/src/types.ts:58`, `:63`). `costActual` is `null`
  when a session is not fully priced and reports no charged amount
  (`packages/report-core/src/usage-row.ts:182-187`); `costQuota` is set only
  by the Cursor export.
- Pure engine, `packages/report-core/src/session-query.ts`:
  - `:236`, `:241` — `SessionCampaignTotals.actualCost: number`, `costQuota: number`.
  - `:1265`, `:1270` — `actualCost: rows.reduce((sum, row) => sum + (row.costActual ?? 0), 0)`
    and the same for `costQuota`.
  - `:1231-1246` — `sumNullable` already returns `null` when no member has a
    value; it is used for `lineDelta`, `linesAdded`, `linesDeleted` (`:1273-1275`).
  - `:1386-1390` — campaign sort values `totals.actualCost`, `totals.costQuota`;
    child sort values `:1156-1159`: `row.costActual ?? Number.NEGATIVE_INFINITY`,
    `row.costQuota ?? 0`.
  - `:1484`, `:1487` — campaign row `costActual: totals.actualCost`, `costQuota: totals.costQuota`.
- SQLite mirror, `packages/usage-store/src/session-query-sqlite.ts`:
  - `:395-447` `campaignExactCostCtes` — recursive left-to-right sum
    (`COALESCE(cost_actual, 0)`, `total.cost_actual + COALESCE(next.cost_actual, 0)`,
    same for `cost_quota`), kept to match JavaScript addition order.
  - `:488-489` — `sort_actual`/`sort_quota` as `SUM(COALESCE(visible.cost_actual, 0))`
    (or `MAX(exact_cost.…)` with the exact sort).
  - `:498`, `:501` — `SUM(COALESCE(visible.cost_actual, 0)) AS cost_actual`, same for quota.
  - `:504-506` — the nullable form already used for lines:
    `CASE WHEN COUNT(visible.line_delta) = 0 THEN NULL ELSE SUM(visible.line_delta) END`.
  - `:556-559` — the campaign item validator throws on `cost_actual === null`
    and `cost_quota === null`.
  - `:665-692` — paged campaign totals: `total.actual += row.cost_actual ?? 0`,
    `total.quota += row.cost_quota ?? 0`.
  - Stored columns `cost_actual REAL`, `cost_quota REAL` are already nullable
    (`packages/usage-store/src/served-revision.ts:172`, `:175`): no schema change.
- Consumers: `apps/web/src/lib/features/sessions/table/session-columns.ts:148-162`
  format with `fmtMoney`, which already prints `—` for `null`
  (`apps/web/src/lib/foundation/presentation/format.ts:21-22`). The CSV export
  row (`apps/web/src/lib/features/report/dashboard-breakdown-export.ts:50`, `:53`,
  `costActual: row.costActual ?? null`) and its contract
  (`packages/report-core/src/csv.ts:107-108`: "Nullable metrics stay nullable")
  already accept `null`. `provenance.ts:269-289` emits the "Unknown actual cost"
  / "Unknown subscription value" markers only for `null`.
- `apps/web/src/lib/features/sessions/detail/session-drawer.svelte:459-462`
  documents the current workaround ("campaign totals reduce an absent quota to
  0"); packet E edits the same `{#if}` line. Do not touch the drawer here.

### Files in scope

`packages/report-core/src/session-query.ts`, `packages/report-core/src/session-query.test.ts`,
`packages/usage-store/src/session-query-sqlite.ts`, `packages/usage-store/src/session-query-sqlite.test.ts`,
`packages/report-core/src/provenance.ts` (+ `provenance.test.ts`; distinct hunk
from packet E's edit at `:226-233`), `packages/report-core/src/csv.ts` (+ test),
`apps/web/src/lib/features/report/dashboard-breakdown-export.ts`,
`apps/web/src/lib/features/sessions/table/session-columns.ts`,
and any existing test or e2e expectation that asserted `$0.00`/`0` for an
unknown campaign `$Actual`/`$Sub` (find them with
`rg -n "costActual|costQuota|\\$Sub|\\$Actual" apps/web/e2e apps/web/src packages --glob '*.test.ts' --glob '*.spec.ts'`).

### Steps

1. **Test first**, pure and SQLite parity, in `session-query-sqlite.test.ts`
   (model after `'keeps and pages campaign lower bounds by their known subtotal'`
   at `:608`, which compares `executeMaterializedSessionQuery` with
   `projectSessionPage` on the same fixture rows). Fixture campaigns:
   (a) all members `costActual: null`, no `costQuota`; (b) one member with
   `costActual: 2`, one with `null`; (c) a Cursor member with `costQuota: 0`
   and one without. Assert pure == SQLite for default sort, `actual` asc/desc
   and `quota` asc/desc, and on the campaign rows: (a) `costActual === null`,
   `costQuota === null`, no unknown-count field; (b) `costActual === 2` and
   `campaignActualUnknownCount === 1` (a known subtotal, ADR 0016: it must
   present as a lower bound, never as exact); (c) `costQuota === 0` (a
   measured zero stays zero) and `campaignQuotaUnknownCount === 1`; plus (d)
   two members `costActual: 1` and `3` → `4`, no unknown-count field (exact).
   Assert the sort order puts (a) where a child row
   with `costActual: null` would sort (`NEGATIVE_INFINITY` for `actual`, `0` for
   `quota`, the existing child rule at `session-query.ts:1156-1159`).
2. Pure engine: change `SessionCampaignTotals.actualCost` and `costQuota` to
   `number | null`; compute them with `sumNullable`; campaign sort values:
   `totals.actualCost ?? Number.NEGATIVE_INFINITY`, `totals.costQuota ?? 0`.
   Fix the compile errors this produces in callers (`git grep -n "actualCost\|\.costQuota"`):
   `apps/web/src/lib/foundation/dashboard/dashboard-model.ts:227-229`, `:347-350`
   is test-reached code owned for deletion by plan 144; adapt it minimally
   (`?? null` where a number is required is NOT acceptable; propagate `null`).
3. SQLite mirror: `cost_actual`/`cost_quota` become
   `CASE WHEN COUNT(visible.cost_actual) = 0 THEN NULL ELSE SUM(visible.cost_actual) END`
   (same for quota). In `campaignExactCostCtes`, carry a presence flag per
   field through the recursion (`cost_actual_present = MAX(…IS NOT NULL)`
   semantics: start `CASE WHEN cost_actual IS NULL THEN 0 ELSE 1 END`, OR it
   with the next row) and return `NULL` in `campaign_cost_summary` when the
   flag is 0; keep the left-to-right addition order unchanged. Sort columns:
   `sort_actual` uses `-1e999` when absent (the convention already used for
   `sort_cost` at `:486-487`), `sort_quota` uses `0`. Remove `cost_actual` and
   `cost_quota` from the null-rejecting validator (`:556-559`), and in the paged
   totals (`:665-692`) track presence the same way (`null` until a member has a
   value).
   **Verify**: `cd packages/usage-store && bun test src/session-query-sqlite.test.ts` → all pass;
   `cd packages/report-core && bun test src/session-query.test.ts` → all pass.
3b. **Mixed campaigns are lower bounds.** Add two optional campaign-row fields,
   `campaignActualUnknownCount?: number` and `campaignQuotaUnknownCount?: number`:
   the number of contributing members whose value is `null`, present only when
   the campaign value is non-null and the count is above 0. Pure engine: count
   in `buildSessionCampaignTotals` beside `sumNullable`; SQLite: `COUNT(*) -
   COUNT(visible.cost_actual)` (same for quota) over the contributing rows, in
   the aggregate, the exact-cost CTE and the paged totals. Add both keys to
   `SESSION_PRESENTATION_ROW_KEYS` (`session-query.ts:346-370`) and validate
   them as positive safe integers next to `campaignVisibleCount` (`:713-715`), and add them to the `SessionPresentationRow` type beside `campaignVisibleCount?` (`:205`):
   widen-only, no stored row changes (campaign rows are composed at query
   time). Presentation: `session-columns.ts` `$Actual`/`$Sub` render
   `≥ $X` when the count is present (reuse the `≥` form of
   `apps/web/src/lib/foundation/presentation/report-value.ts:46-48`);
   `provenance.ts` adds kinds `partial-actual-cost` / `partial-subscription-value`
   (label "Partial actual cost" / "Partial subscription value", description
   "This is a known subtotal; N sessions reported no amount."); the CSV export
   (`csv.ts:178-207`, `sessionCampaignCsv`, `SessionCampaignExportRow`) adds
   `cost_actual_complete` and `cost_quota_complete` boolean columns after
   `cost_quota` (empty when the value is `null`), filled from the counts in
   `dashboard-breakdown-export.ts`. Campaigns never cross harnesses (the key
   includes the harness, `session-query.ts:1215`), so a non-Cursor campaign has
   `costQuota: null` and never shows a partial quota.
4. Update the existing expectations found by the `rg` above that encoded the
   old `0` for unknown; each changed expectation must be an unknown campaign
   value becoming `null`/`—`. Any other expectation change is a STOP.
   **Verify**: `bun run test` → exit 0.

### Done criteria (B)

- `grep -n "sum + (row.costActual ?? 0)\|sum + (row.costQuota ?? 0)" packages/report-core/src/session-query.ts` → no match (the sort fallbacks `row.costQuota ?? 0` at `:1159` and `totals.costQuota ?? 0` stay by design).
- `grep -n "COALESCE(visible.cost_actual, 0)\|COALESCE(visible.cost_quota, 0)" packages/usage-store/src/session-query-sqlite.ts` → no match.
- The new parity test passes; `bun run test`, `bun run typecheck` exit 0.
- `bun run test:e2e` exits 0 (Sessions table and CSV export specs included).

---

## Packet C: Activity range totals cover exactly the selected days

### Current state

- The overview timeline deliberately ignores the selected range so the brush
  can address the whole domain. SQLite: `focused-report-query-sqlite.ts:945-950`
  builds `timelineFilter` with `range: { from: null, to: null }`; pure:
  `focused-report-query.ts:1474-1476` does the same. The summary (hero figure)
  honours the range.
- Timeline aggregates are per local day: SQLite groups by
  `strftime('%Y-%m-%d', active_time / 1000, 'unixepoch', 'localtime')`
  (`focused-report-query-sqlite.ts:581`) and stamps each aggregate with
  `timeForLocalDay(dayKey)` (`:612`); the pure path stamps each row's
  `activeTime` (`focused-report-query.ts:660-700`). Both go through
  `buildFocusedTimelineFromAggregates` (`focused-report-query.ts:749`), which
  folds aggregates into week buckets starting Monday or month buckets starting
  on the 1st (`bucketStartFor`, `:613-619`).
- Browser, `apps/web/src/lib/features/report/overview/timeline-window.ts`:
  - `:51-71` `timelineRangeForSelection` maps each brush edge to the bucket at
    or before it;
  - `:209-234` `visibleTimelineSummary` sums whole buckets — documented at
    `:204-208` as "Totals for the selected window only".
- Consumers of that summary:
  `apps/web/src/lib/features/report/overview/activity-timeline.svelte:222-226`
  (legend range total `[data-report-range-total]` at `:389-390`, shown in
  Sessions/Tokens mode, and the per-series legend totals/shares);
  `apps/web/src/lib/features/report/range/activity-explorer.svelte:238-242`
  (the live hero preview while dragging, sent through `onWindowPreview`) and
  `:278-281` (`selectedMetricSummary`). `ActivityTimeline` has one parent,
  `activity-explorer.svelte:461`.
- Effect: at Week or Month granularity (manual, or automatic above 120 days) a
  7-day range can count up to 14 days in the legend next to a hero figure for
  the exact range.
- The overview result is validated with exact keys by `assertFocusedTimeline`
  (`focused-report-query.ts:2008-2047`), which the web contract uses
  (`packages/web-contract/src/report.ts:309`, `parseFocusedReportQueryResult`).
- Range bounds produced by the web are local day boundaries
  (`apps/web/src/lib/foundation/date-range.ts:41`, `:48`, `:52-54`).
- Hero liveness (an operator decision recorded in working notes, not an ADR):
  dragging updates the API value from buckets in memory; qualifiers carry
  `aria-busy` while the handle moves; a lower bound keeps its `≥`
  (`apps/web/src/lib/features/report/overview/executive-overview.svelte:141-150`).
  The legend range total renders only in Sessions mode; do not restore it in
  value or share mode.

### Files in scope

`packages/report-core/src/focused-report-query.ts`,
`packages/report-core/src/focused-report-query.test.ts`,
`packages/usage-store/src/focused-report-query-sqlite.ts`,
`packages/usage-store/src/focused-report-query-sqlite.test.ts`,
`apps/web/src/lib/features/report/overview/timeline-window.ts`,
`apps/web/src/lib/features/report/overview/timeline-window.test.ts`,
`apps/web/src/lib/features/report/overview/activity-timeline.svelte`,
`apps/web/src/lib/features/report/range/activity-explorer.svelte`,
`apps/web/src/lib/features/report/overview/executive-overview.svelte`,
`apps/web/src/lib/features/report/overview/overview-page.svelte`,
`apps/web/src/lib/features/report/composition/live-report-destination.svelte`,
`apps/web/src/lib/features/report/composition/synthetic-report-destination.svelte`,
`apps/web/e2e/time-range.spec.ts`, and fixtures of tests that build a
`FocusedTimelineData` literal (they gain the new field).

### Steps

1. **Server, test first.** In `focused-report-query.test.ts` add a case for
   `projectFocusedOverviewFromPresentationRows` with sessions on every day of
   two consecutive weeks, `granularity: 'week'`, and a range from a Wednesday
   00:00 local to the next Tuesday 23:59:59.999 local. Assert the new
   `timeline.rangeTotals` (step 2) has `sessions === result.summary.sessionCount`,
   `total === result.summary.totalCost`, a `priceMeasurement` equal to
   `result.summary.priceMeasurement`, and per-key `byKey` sums equal to the
   rows of each key inside the range; that `rangeTotals` is `null` when
   both range bounds are `null`; and that it is `null` for a bound that is not
   a local-day boundary (the existing noon bound `'2026-04-14T12:00:00.000Z'`
   at `focused-report-query.test.ts:539` is such a request: the summary filters
   on the exact timestamp, `session-query.ts:1580-1585`, so day totals would
   disagree with it). Add a dimension with more than `MAX_TIMELINE_SERIES`
   keys and assert `rangeTotals.byKey` folds the aggregated members into the
   "Other" key exactly as the buckets do. Repeat with `granularity: 'month'` across a
   month boundary. In `focused-report-query-sqlite.test.ts`, extend
   `'keeps campaign, machine, origin, and project timelines in pure/SQLite parity'`
   (`:386`) or add a sibling with a week granularity and a mid-week range:
   SQLite `rangeTotals` equals the pure one.
2. Add to `FocusedTimelineData` (`focused-report-query.ts:202`):
   ```ts
   /** Totals of the requested range's local days; null when the request has no range bound. */
   rangeTotals: FocusedTimelineRangeTotals | null;
   ```
   with `FocusedTimelineRangeTotals = { firstDay: string; lastDay: string; byKey: Record<string, FocusedTimelineBucketEntry>; priceMeasurement: ApiPriceMeasurement; sessions: number; tokens: number; total: number; unclassified: FocusedTimelineGap | null }`
   (`firstDay`/`lastDay` are local `YYYY-MM-DD` keys). Compute it inside
   `buildFocusedTimelineFromAggregates`, which gains an optional third
   parameter `range: SessionQueryRange` (default `{ from: null, to: null }`):
   an aggregate counts when `dateKey(new Date(aggregate.time))` lies in
   `[dateKey(from), dateKey(to)]` (an open bound is unbounded on that side).
   Clipping by local day key, not by timestamp, is what keeps the pure path
   (exact `activeTime`) and SQLite (day-stamped aggregates) in parity. It is
   exact only when every present bound is a local-day boundary (`from` at
   local 00:00:00.000, `to` at local 23:59:59.999, what the web sends): when a
   present bound is anything else, return `rangeTotals: null` (the browser then
   falls back to the lower-bound rule of step 3). When the "Other" series is
   built (`focused-report-query.ts:836-901`), fold its `memberKeys` in
   `rangeTotals.byKey` into the aggregate key the same way the buckets are
   folded (`:847-867`). If the
   function's cognitive complexity passes 20, extract the range fold into its
   own function rather than suppressing. Pass `request.query.range` from
   `projectFocusedOverviewFromPresentationRows` (through `buildFocusedTimeline`)
   and from `runOverview` at `focused-report-query-sqlite.ts:964`; check
   `runAdvancedOverview` and pass it there too if it builds a timeline.
   Add `'rangeTotals'` to the exact-key list in `assertFocusedTimeline` and
   validate it (null, or the same checks the buckets get: safe-integer
   sessions/tokens, finite total, `assertApiPriceMeasurement` against `total`).
   **Verify**: `cd packages/report-core && bun test src/focused-report-query.test.ts` and
   `cd packages/usage-store && bun test src/focused-report-query-sqlite.test.ts` → all pass.
3. **Browser model, test first** in `timeline-window.test.ts`. Add
   `selectedWindowSummary(timeline, range, metric, mode)` to `timeline-window.ts`
   (it replaces the two call sites of `visibleTimelineSummary` outside the
   module; keep `visibleTimelineSummary` internal if nothing else needs it).
   It returns `VisibleTimelineSummary & { lowerBound: boolean }` by this rule:
   - `mode === 'committed'` and `timeline.rangeTotals` is not null and its
     `firstDay`/`lastDay` equal the selection's first and last day → totals
     from `rangeTotals` (exact), `lowerBound: false`;
   - `timeline.granularity === 'day'` → whole-bucket sums (exact, as today),
     `lowerBound: false`;
   - otherwise (a drag, or a committed selection the server did not total) →
     sum only buckets wholly inside the selection; `lowerBound: true` when an
     edge bucket was left out.
   Tests: day granularity unchanged; week granularity committed with matching
   `rangeTotals` returns them; week granularity dragging over a partial first
   bucket excludes it and sets `lowerBound`; a selection inside one week
   returns zero totals with `lowerBound: true`.
4. Wire it. `activity-explorer.svelte` computes the summary once
   (`mode` is `'committed'` when `controlState.interaction.type === 'idle'`,
   else `'dragging'`) and passes it to `ActivityTimeline` as a new prop instead
   of `activity-timeline.svelte:222-226` computing its own. The preview sent
   through `onWindowPreview` becomes `{ apiValue: number; lowerBound: boolean } | null`;
   thread it through `live-report-destination.svelte:168`, `:494`, `:872`,
   `synthetic-report-destination.svelte:185`, `:263`, `:628`,
   `overview-page.svelte:45`, `:65`, `:98` and `executive-overview.svelte:127-150`.
   In `executive-overview.svelte`, a preview with `lowerBound: true` renders
   `≥ $X` (or `—` when `X` is 0), exactly like a partially measured value.
   The legend range total in `activity-timeline.svelte:389-390` prefixes `≥ `
   when `summary.lowerBound`. Legend series and shares: the series filter at
   `activity-timeline.svelte:229-232` drops series whose window total is 0,
   and shares divide by the window total; over a truncated (lower-bound) total
   both would mislead (vanishing series, inflated shares). While
   `summary.lowerBound` is set, keep the legend membership and share figures of
   the last committed summary and mark the legend `aria-busy="true"`, like the
   hero qualifiers; they update on commit.
5. Browser regression in `apps/web/e2e/time-range.spec.ts` (model after the
   test reading `[data-report-range-total]` around `:1040`): open the report
   with `granularity` Week and a mid-week range in the URL; in Sessions mode
   assert the legend range total equals the session count of the spec's
   fixture rows whose active time falls inside that range, computed in the
   test from the fixture data the spec loads (the hero never states a session
   count, `time-range.spec.ts:1043-1045`). If the spec has no fixture data it
   can count from, STOP and report rather than hard-coding a number. Run axe through the existing accessibility helpers if the spec
   already does; do not add a new axe pattern.
   **Verify**: the web unit command on `timeline-window.test.ts` → all pass;
   `cd apps/web && … bun --bun playwright test e2e/time-range.spec.ts` → all pass;
   `bun run test:e2e-demo` → exit 0 (the synthetic destination goes through the
   pure path, so it receives `rangeTotals` without extra work; if it does not,
   STOP).

### Done criteria (C)

- `rg -n "visibleTimelineSummary\(" apps/web/src --glob '!*.test.ts'` → matches only inside `timeline-window.ts`.
- The new pure, SQLite, browser-model and Playwright tests pass.
- `bun run typecheck`, `bun run test`, `bun run test:e2e` exit 0.

---

## Packet D: Terminal quota — unmeasured is "—", one threshold, freshness, refresh failures visible

### Current state

- `apps/cli/src/quota.ts:59`:
  ```ts
  const usedPercent = window.usedPercent ?? (window.remainingPercent === null ? 0 : 100 - window.remainingPercent);
  ```
  then `:65` prints `bar(usedPercent)` and `${usedPercent.toFixed(0)}%`: both
  null reads as `0%` with an empty green bar. The history view already prints
  `—` for null (`:229-230`).
- Thresholds: CLI `quotaColor` (`:312-320`) red at 90, yellow at 70; web
  `provider-quota-rail.ts:53` `WARNING_USED_PERCENT = 80` (comment: "Shared with
  the Overview panel's `toneFor`, deliberately"), and
  `apps/web/src/lib/features/report/provider-status-model.ts:150` repeats the
  literal `80`. The web has no "danger by percentage": danger means blocked,
  `error` or `auth-required` (`provider-quota-rail.ts:90-104`).
- The web rail reads only `window.usedPercent` (`provider-quota-rail.ts:62-65`);
  the CLI derives it from `remainingPercent` when only that is present. One
  rule is needed for both.
- Freshness: the JSON feed applies `providerStatusWithFeedFreshness` (`:24-28`,
  ADR 0045); the terminal view `renderQuota` (`:33-72`) does not, so a stale
  reading prints as current.
- Refresh failures: `apps/cli/src/app.ts:305-323` fails only when there is no
  source or every source is paused; failed or timed-out refreshes fall through
  to printing stored readings with exit 0 and no stderr line. The report path
  already turns the same outcomes into warnings (`app.ts:219-223`,
  `sourceExecutionWarnings` at `apps/cli/src/usage-read-model.ts:395-420`) and
  prints them with `writeWarningsStderr` (`app.ts:539-542`). Source statuses:
  `'failed' | 'paused' | 'skipped' | 'success' | 'timed-out' | 'unavailable' | 'warning'`
  (`usage-read-model.ts:51`).
- The exit-code contract is documented: `docs/reports.md:128` ("If one refresh fails
  and a durable observation exists, the command renders the available
  observations … the command fails only when every provider quota source is
  paused") and `docs/reports.md:178` ("`quota --json` exits 1 when every provider
  source is paused and 0 for a degraded refresh"); ADR 0045 says refresh
  commands "keep their exit-code contract". A refresh timer outside this
  repository runs `quota --json` every 12 minutes.

### Files in scope

`packages/report-core/src/provider-status.ts` (+ its test file if present),
`apps/cli/src/quota.ts`, `apps/cli/src/quota.test.ts`, `apps/cli/src/app.ts`,
`apps/cli/src/main.integration.test.ts` (its two degraded-quota tests assert
`stderr === ''` at `:627` and `:657`; step 4 changes both),
`apps/web/src/lib/features/report/overview/provider-presentation.ts` (+ test),
`apps/web/src/lib/features/shell/provider-quota-rail.ts`,
`apps/web/src/lib/features/shell/provider-quota-rail.test.ts`,
`apps/web/src/lib/features/report/provider-status-model.ts`,
`apps/web/src/lib/features/report/provider-status-model.test.ts`; for
decision 1 option B only: `docs/reports.md` lines 128 and 178 and a dated amendment
note in `docs/adr/0045-desktop-quota-feed-through-the-cli.md` plus its row in
`docs/adr/README.md`.

### Steps

1. In `packages/report-core/src/provider-status.ts` (it owns `ProviderLimitWindow`
   and `remainingPercentFromUsed`), add and export:
   - `QUOTA_WARNING_USED_PERCENT = 80`;
   - `limitWindowUsedPercent(window): number | null` — `usedPercent`, else
     `100 - remainingPercent` when only that is present, else `null`;
   - `limitWindowRemainingPercent(window): number | null` — the mirror rule
     (`remainingPercent`, else `remainingPercentFromUsed(usedPercent)`);
   - `limitWindowSeverity(window): 'danger' | 'warning' | 'ok' | 'unknown'` —
     the body of today's web `severityForWindow` (`provider-quota-rail.ts:90-98`)
     applied to `limitWindowUsedPercent(window)` and `window.blocked`.
   These are new exports because the CLI cannot import `apps/web`; the web
   rule moves here and the web imports it. Unit-test them next to the module.
2. Web: `provider-quota-rail.ts` uses `limitWindowUsedPercent` in
   `worstUsedPercent` and per-window `usedPercent`, and `limitWindowSeverity`
   (keep `severityForWindow` only if a caller outside the file needs its
   current signature; otherwise delete it); `provider-status-model.ts:135-153`
   uses `limitWindowUsedPercent` and `QUOTA_WARNING_USED_PERCENT` instead of
   the literal `80`. The rail's per-window `remainingPercent`
   (`provider-quota-rail.ts:175`, today derived from `usedPercent` only) uses
   `limitWindowRemainingPercent`, and the Overview panel labels
   (`apps/web/src/lib/features/report/overview/provider-presentation.ts:4-21`,
   `providerPercentLabel`, `providerRemainingLabel` and the accessible
   sentence) read both helpers, so a remaining-only window never reads
   "Unknown usage" on one surface and "75%" on another. Existing rail and
   panel tests must pass unchanged; add one case each for a window that
   reports only `remainingPercent`.
3. CLI `renderQuota`: apply `providerStatusWithFeedFreshness(provider, now)`
   (add a `now: Date` parameter; `writeQuota` passes `new Date()`), and print a
   dim `stale` marker beside "observed …" when the state is `stale`. Per
   window: when `limitWindowUsedPercent` is `null`, print `—` and a fully grey
   bar; otherwise colour by `limitWindowSeverity` (red for `danger`, yellow for
   `warning`, green for `ok`); delete `quotaColor` thresholds 70/90 (the
   history sparkline `historyPercent`/`sparkGlyph` uses the same severity
   mapping on its value). Tests in `apps/cli/src/quota.test.ts` (model after
   `'emits no ANSI escapes when color is disabled'` at `:149`): both
   percentages null → line contains `—` and not `0%`; `remainingPercent: 25`
   only → `75%`; a `live-api` reading older than 15 minutes → `stale`.
4. Refresh failures, regardless of decision 1: after `writeQuota` in the
   refresh branch (`app.ts:319-321`), call
   `writeWarningsStderr(sourceExecutionWarnings(sources))`, so stdout stays the
   pure JSON feed and failures appear on stderr. Update the two
   `main.integration.test.ts` assertions `expect(result.stderr).toBe('')`
   (`:627`, `:657`) to expect the warning line instead. Then, **only if the
   operator chose option B of decision 1**: fail with a typed
   `CliArgumentError` (exit 1, message naming the sources) when at least one
   source ran (status not `paused`, `skipped` or `unavailable`), none ended
   `success`, and no printed reading is current under
   `providerStatusWithFeedFreshness` (every one is `stale`, or there is none).
   A `warning` status is not a refresh by itself: the test at
   `main.integration.test.ts:639-675` ends `warning` with zero observations
   (classified `failure`) and must exit 1, while the test at `:590-630` ends
   `warning` with a reading recovered from session logs 60 s earlier (current)
   and keeps exit 0. The stored readings and the JSON have already been
   printed. Document it at
   `docs/reports.md:128` and `:178`, and add a dated amendment note to ADR 0045
   ("refresh exits 1 when no provider refreshed") with its row status in
   `docs/adr/README.md`. Test through `app` with the existing CLI test
   runtime (see `apps/cli/src/test-support/`), asserting stdout, stderr and
   the exit code.
   **Verify**: `cd apps/cli && bun test src/quota.test.ts` → all pass;
   `cd apps/web && bun --filter @ai-usage/design-system build && bun run dev:prepare && bun test src/lib/features/shell/provider-quota-rail.test.ts src/lib/features/report/provider-status-model.test.ts` → all pass.

### Done criteria (D)

- `grep -n "pct >= 70\|pct >= 90" apps/cli/src/quota.ts` → no match.
- `grep -rn ">= 80" apps/web/src/lib/features/report/provider-status-model.ts apps/web/src/lib/features/shell/provider-quota-rail.ts` → no match.
- `cd apps/cli && bun test` → all pass; `bun run typecheck` exits 0.

---

## Packet E: Harness labels from the registry; provider-family labels in one table; CLI help derived

### Current state

- Registry: `packages/report-core/src/harness-metadata.ts:5-45` `HARNESS_METADATA`
  (`claude` → "Claude Code", `codex` → "Codex", `opencode` → "OpenCode",
  `cursor` → "Cursor"), with `harnessLabel(key)` (`:55`) and
  `harnessMetadataForLabel(label)` (`:57`).
- Harness labels redeclared in `apps/web`:
  - `apps/web/src/lib/features/work/work-attention-model.ts:402-410`
    `HARNESS_LABELS` (`claude: 'Claude'`, plus `gemini`), `workHarnessLabel`;
  - `apps/web/src/lib/features/work/work-thread-model.ts:443-445` `harnessName`
    (`claude` and `'claude-code'` → 'Claude');
  - `apps/web/src/server/session-detail.server.ts:49-53` `historyLabels`
    (`claude: 'Claude'`);
  - `apps/web/src/lib/features/delegation/delegation-model.ts:82-93`
    `harnessDisplayName` (switch, `'claude-code'` → 'Claude Code', default 'Cursor').
  The delegation catalogue spells Claude `'claude-code'`
  (`packages/report-core/src/delegation-vocabulary.ts:172`), the usage
  registry `'claude'`.
- Provider-family labels (a different concept: quota and billing route belong
  to the provider, `CONTEXT.md` **Provider**), redeclared twice:
  `apps/web/src/lib/features/shell/provider-quota-rail.ts:55-60`
  `RAIL_PROVIDER_LABELS` and
  `apps/web/src/lib/features/report/provider-status-model.ts:43-50`
  `KNOWN_PROVIDER_LABELS` (adds `gemini`, `rtk`).
- Branching on the label string: `packages/report-core/src/provenance.ts:226`
  and `:233` (`row.harness === 'OpenCode'`),
  `apps/web/src/lib/features/sessions/detail/session-drawer.svelte:459`
  (`row.harness === 'Cursor'`). `Row.harness` is the stored label
  (`types.ts:67`); `row.source?.harnessKey` is the key when a source is present
  (`types.ts:27`).
- CLI help: `apps/cli/src/cli.ts:186`
  `'  quota                  subscription quota per provider (Claude, Codex)\n'`,
  while `providerUsageSourceIds` (`packages/report-core/src/source-control.ts:195-197`)
  lists `codex.usage-limits`, `claude.usage-limits`, `opencode.usage-limits`.

### Files in scope

`packages/report-core/src/harness-metadata.ts` (+ test),
`packages/report-core/src/provider-status.ts` (+ test),
`packages/report-core/src/provenance.ts` (+ test),
`apps/web/src/lib/features/work/work-attention-model.ts`,
`apps/web/src/lib/features/work/work-thread-model.ts`,
`apps/web/src/server/session-detail.server.ts`,
`apps/web/src/lib/features/delegation/delegation-model.ts`,
`apps/web/src/lib/features/shell/provider-quota-rail.ts`,
`apps/web/src/lib/features/report/provider-status-model.ts`,
`apps/web/src/lib/features/sessions/detail/session-drawer.svelte`,
`apps/cli/src/cli.ts`, `apps/cli/src/command-surface.test.ts`, and the tests and
e2e expectations whose rendered "Claude" harness label becomes "Claude Code"
(find with `rg -n "'Claude'" apps/web/src apps/web/e2e --glob '*.test.ts' --glob '*.spec.ts'`).

### Steps

1. In `harness-metadata.ts` add `harnessDisplayLabel(value: string): string`:
   `'claude-code'` normalises to `'claude'`; a registry key returns
   `HARNESS_METADATA[key].label`; anything else returns `value` unchanged (the
   fallback every copy uses today). Add `rowHarnessKey(row: Pick<Row, 'harness' | 'source'>): HarnessKey | null`:
   `row.source?.harnessKey` when it is a registry key, else
   `harnessMetadataForLabel(row.harness)?.key ?? null`. New exports because the
   existing `harnessLabel` takes only a typed `HarnessKey` and no helper maps a
   row to its key.
2. Replace the four harness-label copies with `harnessDisplayLabel` and delete
   the tables and the switch. Visible effect: Work and session-detail messages
   say "Claude Code" instead of "Claude" (the registry and `CONTEXT.md` name).
   Update the expectations found by the `rg` above; any expectation change
   that is not this label is a STOP.
3. In `provider-status.ts` add `providerFamilyLabel(key: string): string` with
   the one table (`claude`, `codex`, `cursor`, `gemini`, `opencode`, `rtk`;
   fallback: the given label or key, as `providerLabelFromKey` does today) and
   use it in the rail and in `provider-status-model.ts`; delete both local
   tables. Provider labels stay "Claude" (a provider, not the harness).
4. Replace the label comparisons: `provenance.ts:226`, `:233` →
   `rowHarnessKey(row) === 'opencode'`; `session-drawer.svelte:459` →
   `rowHarnessKey(row) === 'cursor'`. Add a provenance test where `row.harness`
   is a different string but `source.harnessKey` is `'opencode'`.
5. CLI help: build the quota line from `providerUsageSourceIds` (family =
   id before the first `.`, label = `providerFamilyLabel(family)`, joined with
   `, `). Extend `apps/cli/src/command-surface.test.ts` to assert the help
   names every provider-usage source's family label, derived from
   `providerUsageSourceIds` in the test, not a literal list.
   **Verify**: `cd packages/report-core && bun test src/harness-metadata.test.ts src/provenance.test.ts src/provider-status.test.ts` (create `harness-metadata.test.ts`; it does not exist at `bd020477`) → all pass;
   `cd apps/cli && bun test src/command-surface.test.ts` → all pass;
   `bun run test` and `bun run test:e2e` → exit 0.

### Done criteria (E)

- `rg -n "harness === '(Claude Code|Codex|OpenCode|Cursor)'" apps packages --glob '!*.test.ts' --glob '!node_modules'` → no match.
- `rg -n "HARNESS_LABELS|historyLabels|RAIL_PROVIDER_LABELS|KNOWN_PROVIDER_LABELS" apps/web/src` → no match.
- `grep -n "(Claude, Codex)" apps/cli/src/cli.ts` → no match.

---

## Packet F: One duration, age and byte formatter in `apps/web`

### Current state

- `apps/web/src/lib/foundation/presentation/format.ts` owns web formatting
  (`fmtMoney`, `fmtNum`, `fmtCount`, `fmtDate`, …). Durations, three notations:
  - `format.ts:61-70` `fmtDuration` — `null`/`≤0` → `—`; `< 90 min` → `"45m"`;
    else `"1.5h"`;
  - `apps/web/src/lib/foundation/session/session-analysis-model.ts:476-491`
    `formatSessionDuration` — `≤0` → `"0s"`; `"40s"`, `"45m"`, `"1h 30m"`;
  - `apps/web/src/lib/features/work/work-thread-model.ts:1707-1717`
    `formatEpisodeDuration` — `"<1 min"`, `"45 min"`, `"1 h 30"`;
  - `apps/web/src/lib/features/work/attempts/work-attempts-model.ts:114-115`
    `formatDurationSeconds` — `"12.3 s"` (a sub-minute process timing).
- Ages, two notations and two thresholds:
  `apps/web/src/lib/features/sync/manual-transfer-model.ts:128-147`
  `formatFleetAge` ("3h ago", hours below 1 day, "No activity recorded" for
  null) and `apps/web/src/lib/features/work/work-attention-model.ts:364-383`
  `formatRelativeAge` ("3 h ago", hours below 2 days, "undated" for null).
- `formatBytes` identical in
  `apps/web/src/lib/features/work/delegations/work-delegations-model.ts:179-180`
  and `apps/web/src/lib/features/work/attempts/work-attempts-model.ts:161-162`.
- The CLI keeps its own terminal formatter (`apps/cli/src/render/format.ts:26`
  `fmtDur`); it is out of scope (terminal column widths, no shared rendering).

### Files in scope

`apps/web/src/lib/foundation/presentation/format.ts`,
`apps/web/src/lib/foundation/presentation/format.test.ts`, the four duration
sites, the two age sites, the two `formatBytes` sites, and the tests and e2e
expectations of the rendered text they change (find them with
`rg -n "formatSessionDuration|formatEpisodeDuration|fmtDuration|formatFleetAge|formatRelativeAge" apps/web --glob '*.test.ts' --glob '*.spec.ts'`).

### Steps

1. In `format.ts`, add `fmtMeasuredDuration(ms: number): string` for a
   measured value: `0` → `"0m"`; `< 60 s` → `"40s"` (at least `1s`);
   `< 60 min` → `"45m"`; else `"1h 30m"` or `"2h"` when minutes are 0 (no day
   unit). Change `fmtDuration(ms: number | null)` to keep its absence rule
   (`null` or `≤ 0` → `—`, for callers whose 0 means "not measured", such as
   the session table and drawer) and delegate positive values to
   `fmtMeasuredDuration`. Add `fmtAge(elapsedMs: number): string`: `< 1 min` → `"just now"`;
   `< 1 h` → `"12m ago"`; `< 48 h` → `"3h ago"`; else `"4d ago"`. Move
   `formatBytes` here as `fmtBytes`. Test every boundary in `format.test.ts`.
2. Replace `formatSessionDuration` and `formatEpisodeDuration` with
   `fmtMeasuredDuration`, never with `fmtDuration`: both callers distinguish a
   measured zero from a missing value (`episodeDuration` returns `'—'` only for
   `activeMs: null`, `work-thread-model.ts:1721-1722`, pinned by
   `work-thread-model.test.ts:812-817` "hours, zero and sub-minute recorded
   durations remain readable and distinct from missing";
   `formatSessionDuration` returns `"0s"` for 0). Update that test's expected
   strings to the shared notation (`'1h 14m'`, `'1h'`, `'0m'`, `'20s'`) and keep
   its distinct-from-missing assertions. Keep
   `formatDurationSeconds` (a different measure: sub-second process timing)
   and say so in its one-line comment.
3. Replace the bodies of `formatFleetAge` and `formatRelativeAge` with
   `fmtAge` and keep their own null wording ("No activity recorded",
   "undated") at the call site. Replace both `formatBytes` with `fmtBytes`.
4. Update rendered-text expectations found by the `rg` above; every change
   must be one of the three notations converging. `work-disk-model.ts` prose
   ("less than a day", "N days ago") is sentence text, not an age readout:
   leave it.
   **Verify**: the web unit command on `src/lib/foundation/presentation/format.test.ts` → all pass;
   `bun run test`, `bun run test:e2e` → exit 0. Visual-regression references
   (`apps/web/e2e/visual-regression.spec.ts-snapshots`) that show a duration
   (`session-drawer.svelte:610`, `records.svelte:126` use `fmtDuration`) may
   change: do not regenerate them locally (Linux references come from CI
   artifacts, not local Chrome). List each changed snapshot and the duration
   text that changed in the report; any snapshot diff that is not duration
   text is a STOP.

### Done criteria (F)

- `rg -n "formatSessionDuration|formatEpisodeDuration|const formatBytes" apps/web/src` → no match.
- `bun run test` exits 0.

---

## Packet G: A timeline key with two labels shows one deterministic label and says so

### Current state

- `packages/report-core/src/focused-report-query.ts:791-796`, inside
  `buildFocusedTimelineFromAggregates` (shared by both engines):
  ```ts
  const { cost, key, label, priceMeasurement, sessions, tokens } = aggregate;
  const knownLabel = labels.get(key);
  if (knownLabel !== undefined && knownLabel !== label) {
    throw new Error(`Timeline series ${key} has conflicting labels`);
  }
  ```
  It protects the invariant "one series key, one legend label".
- Which dimensions can reach it (SQLite projections,
  `packages/usage-store/src/focused-report-query-sqlite.ts:381-398`):
  `harness`, `model`, `provider` use the same column for key and label, and
  `origin` derives its label from the key (`:401-413`): unreachable.
  `campaign` (`campaign_label`), `machine` (`machine_label`) and `project`
  (`project_label`) carry a separate label.
  - **project — reachable from ordinary data.** `session-query.ts:1096-1100`:
    ```ts
    const projectLabel = row.project || '(unknown)';
    const projectKey =
      row.projectGroupId ??
      row.projectSourceId ??
      (normalizeProjectIdentity(row.rawProject ?? projectLabel) || '(unknown)');
    ```
    `normalizeProjectIdentity` (`project-group.ts:26-27`) applies NFKC,
    lowercases and folds separators, so two ungrouped projects "Notes" and
    "notes" (or "my-app" and "my_app") get one key and two labels.
  - **machine — reachable after merges**: the label is copied per row
    (`packages/usage-store/src/served-revision.ts:470`); local renames relabel
    every local row (`packages/usage-store/src/local-rows.ts:500-541`), but rows
    of another machine imported at two different times can keep two labels.
  - The SQLite read groups by day and key and takes `MIN(label)` per day
    (`focused-report-query-sqlite.ts:583`), so two labels on different days
    reach the check; the filter-option read already tolerates the same
    condition with `MIN(NULLIF(machine_label, ''))` (`:1362`).
- Caller: the error is not typed. `apps/web/src/lib/server/rpc/report.ts:196-207`
  maps any failure of `focusedOverview` to `IncompatibleStore` "The requested
  report overview is unavailable.", so the whole Overview for that dimension
  fails with a reason that blames the store. (That a failed read is then cached
  is NUM-13, owned by plan 138.)
- The web copy of the same check at `apps/web/src/lib/foundation/overview-model.ts:509`
  is test-reached code owned for deletion by plan 144: do not edit it.

### Files in scope

`packages/report-core/src/focused-report-query.ts`,
`packages/report-core/src/focused-report-query.test.ts`,
`packages/usage-store/src/focused-report-query-sqlite.ts`,
`packages/usage-store/src/focused-report-query-sqlite.test.ts`,
`apps/web/src/lib/features/report/overview/activity-timeline.svelte` and its
SSR test `activity-timeline.ssr.test.ts`.

Why a flag and not a count: the SQLite read collapses labels per day and key
with `MIN(timeline_label)` (`focused-report-query-sqlite.ts:583`) before the
shared builder sees them, so a count of variants would differ between engines
for two labels on the same day. A conflict flag can be computed exactly in
both: per day with `COUNT(DISTINCT …) > 1`, across days by comparing the
per-day labels.

### Steps

1. **Test first**, through the model seam, in `focused-report-query.test.ts`:
   `projectFocusedOverviewFromPresentationRows` with `dimension: 'project'` over
   two ungrouped rows "Notes" and "notes", in two fixtures: (a) on two
   different days, (b) on the same day. Today both throw. Expected in both:
   one series for the shared key, its `label` is the lexicographically
   smallest (`"Notes"`, matching SQL `MIN`), it carries `labelConflict: true`,
   and both rows' sessions are in it; a key with one label has no
   `labelConflict`. In `focused-report-query-sqlite.test.ts`, add both
   fixtures to the pure/SQLite timeline parity test (`:386`) and assert equal
   results; fixture (b) is the one that fails if SQLite only sees `MIN`.
2. SQLite: in `readTimeline` (`focused-report-query-sqlite.ts:545-663`) add
   `COUNT(DISTINCT timeline_label) AS label_count` beside `MIN(timeline_label)`
   and carry `labelConflict: true` on the series aggregate when
   `label_count > 1` (add the optional field to the series variant of
   `FocusedTimelineAggregate`; `readModelTimeline` uses the key as label and
   never sets it). The pure path (`timelineAggregatesForRow`) emits one
   aggregate per row and never sets it.
3. In `buildFocusedTimelineFromAggregates`, replace the throw: per key, keep
   the smallest label seen and a conflict flag that is set when an aggregate
   carries `labelConflict` or a label different from the one already seen.
   Extract this bookkeeping into a small function so the builder's complexity
   does not grow. Add `labelConflict?: true` to `FocusedTimelineSeries` with a
   doc comment ("present only when rows of this key carried more than one
   label; the label shown is the smallest"), and to the optional keys of
   `assertTimelineSeries` (`focused-report-query.ts:1921-1926`), validated as
   exactly `true`. The aggregated "Other" series never carries it.
4. Web: in `activity-timeline.svelte`, a legend entry whose series has
   `labelConflict` gets a visible per-metric hint, through the same
   provenance affordance the legend already uses for qualifiers (not a native
   `title=` only): "Several labels share this key; showing «label»". Add an
   SSR test case in `activity-timeline.ssr.test.ts` rendering a timeline with
   `labelConflict: true` and asserting the hint text.
   **Verify**: `cd packages/report-core && bun test src/focused-report-query.test.ts` → all pass;
   `cd packages/usage-store && bun test src/focused-report-query-sqlite.test.ts` → all pass;
   the web unit command on `src/lib/features/report/overview/activity-timeline.ssr.test.ts` → all pass.

### Done criteria (G)

- `grep -n "has conflicting labels" packages/report-core/src/focused-report-query.ts` → no match.
- The new model, parity and SSR tests pass; `bun run typecheck` exits 0.

### STOP conditions (G)

- The pure and SQLite engines pick different labels for the same fixture
  (for example a collation difference between JavaScript sort and SQLite
  `MIN`): report it, do not special-case one engine.
- The legend's provenance affordance cannot carry the hint without a new
  design-system component.

---

## Operator decisions

1. **Exit code of `ai-usage quota` when no provider refreshed (NUM-11).**
   The refresh timer outside this repository runs `quota --json` every 12
   minutes; the current contract (`docs/reports.md:128`, `:178`, ADR 0045) is exit 0 for a
   degraded refresh.
   - **A** — stderr warnings only, exit codes unchanged. Packet D step 4 stops
     after `writeWarningsStderr`; no doc change. The timer's journal shows the
     warnings; its unit never fails.
   - **B (recommended)** — stderr warnings, and exit 1 when at least one source
     ran, none ended `success`, and no printed reading is current under the
     feed freshness rule (packet D step 4 states it exactly); a run that
     recovered a current reading stays 0; paused/unavailable-only runs keep
     today's behaviour.
     Stored readings and JSON are still printed. Packet D step 4 implements the
     exit and amends `docs/reports.md` and ADR 0045. The timer unit goes "failed" when
     every provider refresh fails, which is the signal the audit found missing.
     Because the timer configuration lives outside this repository, confirm
     the timer tolerates a non-zero exit (or wants one) before merging.
   - **C** — exit non-zero when any source fails. Rejected as default: one
     experimental provider (Claude or OpenCode sources are flagged
     `experimental`) would fail the timer constantly.

## Design decisions (binding on the executor)

1. **The known subtotal is the CLI total (A).** ADR 0018 already makes the
   known subtotal canonical (`focused-report-query.ts:954-956`); the CLI adopts
   it and presents it as a lower bound (`≥`), the web's three states. Means,
   medians and `$/100 lines` stay on fully priced sessions, as in the web.
   `AnalyticsSummary`'s shape does not change, so stored payloads still parse.
2. **The payload zone is the stored zone (A).** `support.timeZone` is what the
   engine captured at publication; the CLI never substitutes UTC or its own
   process zone for a served revision. `merge --payload-json` keeps the system
   zone (`portable-report.ts:138`): it assembles a new report, not a served one.
3. **Unknown campaign value is `null`; a mixed one is a lower bound; a
   measured zero stays zero (B).** `sumNullable` (pure) and
   `CASE WHEN COUNT(x)=0 THEN NULL` (SQL) are the two existing forms of the
   null rule; a campaign summing known and unknown members carries the count
   of unknown members and presents `≥ $X` (ADR 0016), never an exact figure. Sort keys follow the child-row convention
   already in the code (`actual` unknown sorts as `-∞`, `quota` unknown as 0)
   so a campaign and a single session with the same unknown sort alike.
4. **RTK counters are not changed (B).** They are also summed with `?? 0`, but
   the stored columns are `NOT NULL` and written with `?? 0`
   (`served-revision.ts:183`, `:502`); fixing them is a schema change and out
   of scope (see "Findings re-checked").
5. **Range totals come from the server, by local day (C).** The chart keeps
   whole buckets as bars (a week bar is a week); only figures labelled as the
   selected window change. The server already holds per-day aggregates, so it
   totals the committed range at no extra read, in the one function both
   engines share (ADR 0018, ADR 0019 parity). Day-key clipping is exact only
   for local-day bounds (what the web produces); any other bound gets
   `rangeTotals: null`, never a widened total.
6. **A drag at Week/Month is a lower bound, not a guess (C).** While the brush
   moves, only buckets wholly inside the selection are summed and the figure
   is marked `≥`, the existing lower-bound presentation (ADR 0016). Prorating
   a partial bucket would fabricate a value. Day granularity is unchanged.
7. **One quota threshold, no percentage "danger" (D).** 80 % warns on every
   surface; red means blocked, as on the web rail. The rule lives in
   `report-core/provider-status.ts`, the module that owns the window type.
8. **Harness labels come from the registry; provider labels are a separate
   table (E).** `CONTEXT.md` defines both terms. Quota rows name the provider
   ("Claude"); Work and session rows name the harness ("Claude Code").
9. **Compound durations (F).** `"1h 30m"` reads unambiguously in tables and
   prose; decimal hours (`1.5h`) and `"1 h 30"` go. Ages switch from minutes
   to hours at 1 h and from hours to days at 48 h (the documented "coarse,
   honest ages" rule at `work-attention-model.ts:364`).

## Findings re-checked and dropped

- **DEBT-10, rail and Overview panel labels**: `provider-quota-rail.ts:55` and
  `provider-status-model.ts:44` are provider-family labels ("Claude
  subscription quota"), so "Claude" there is correct, not divergence. Kept only
  as a de-duplication (packet E step 3).
- **Campaign RTK counters summed with `?? 0`** (found while verifying NUM-08,
  `session-query.ts:1277-1280`): the served columns are `NOT NULL`
  (`packages/usage-store/src/served-revision.ts:183-186`) and filled with
  `row.rtkCommandCount ?? 0` (`:502`), so "unknown" is lost at publication.
  Fixing it needs a schema change under `docs/local-store-upgrade.md`; not
  planned here.
- **DEBT-09 extras**: the five local `plural` helpers and the eight `DAY_MS`
  constants produce identical text and values; no user-visible divergence.
  Not worth a packet.
- **Process local time vs stored zone for day buckets**: day buckets use the
  process's local time (`focused-report-query.ts:610-619`, SQLite
  `'localtime'`), the punchcard uses `support.timeZone`. On this
  single-operator machine both come from the same system zone
  (`systemReportTimeZone`, `packages/report-core/src/time-zone.ts:46`). No
  defect observed; recorded as a maintenance note.

## Test plan

| Packet | New or extended tests | Pattern to follow |
|---|---|---|
| A | `analytics.test.ts` known-subtotal case; `report.test.ts` terminal header/tables; `project-projection.test.ts` partial row; `usage-read-model.test.ts` zone | `analytics.test.ts:252`, `report.test.ts:94`, `usage-read-model.test.ts:82` |
| B | pure/SQLite parity for unknown, mixed and measured-zero campaign actual/quota, values and sorts | `session-query-sqlite.test.ts:608` |
| C | pure `rangeTotals` for week and month; SQLite parity; `selectedWindowSummary` rules; Playwright legend total = hero sessions | `focused-report-query-sqlite.test.ts:386`, `timeline-window.test.ts:71`, `time-range.spec.ts` near `:1040` |
| D | report-core window helpers; CLI unmeasured/remaining-only/stale; rail and panel remaining-only; (B) exit code through `app` | `quota.test.ts:149`, `provider-quota-rail.test.ts` |
| E | `harnessDisplayLabel`, `rowHarnessKey`, provenance by key; help lists every provider-usage family | `command-surface.test.ts:5-18` |
| F | `fmtDuration`, `fmtAge`, `fmtBytes` boundaries | `format.test.ts` |

All behaviour is asserted through a model, store, CLI output or browser seam.

## Done criteria (whole plan)

- [ ] Every packet's own done criteria hold.
- [ ] `bun run verify` exits 0 from the main checkout or a worktree outside `.claude/`.
- [ ] `bun run test:e2e` and `bun run test:e2e-demo` exit 0.
- [ ] `git status` shows only files listed in the packets' "Files in scope".
- [ ] No `legacy, plan 127` suppression added: `git diff bd020477 -- . | grep -c "legacy, plan 127"` counts only removed lines.

## STOP conditions

- An excerpt in "Current state" no longer matches the code (drift).
- Packet B or C needs a change to a `CREATE TABLE`, a migration, or
  `USAGE_STORE_SCHEMA_VERSION`.
- The pure and SQLite engines cannot be made to agree on a packet B or C
  fixture after two attempts: report the diverging field instead of special-
  casing one engine.
- Packet C: the synthetic (demo/e2e) destination does not go through
  `projectFocusedOverviewFromPresentationRows` and would need its own range
  arithmetic.
- An existing assertion must change for a reason other than the one its
  packet names (unknown → `null`/`—`, "Claude" → "Claude Code", duration
  notation, range totals).
- A visual-regression reference image changes for a reason other than
  packet F's duration text.
- Packet D step 4 option B is reached without the operator's answer to
  decision 1.
- A file grows past Biome's 1,000-line limit or a function past complexity 20
  and cannot be split without touching an out-of-scope file.

## Maintenance notes

- After packet A, any new CLI or payload figure that sums API value goes
  through `usageRowApiPriceMeasurement(row).knownCost` and presents `≥` when an
  unpriced row contributes. The two project-group projections
  (`usage-read-model.ts`, `project-projection.ts`) remain two copies of one
  computation; merging them is a structural change for a later plan.
- Plan 143 (PERF-01, Overview from SQL aggregates) rewrites the SQLite overview
  read; it must keep emitting `rangeTotals` with the packet C parity test.
  Plan 148 (Effect Schema) will replace `assertFocusedTimeline`; it must carry
  the `rangeTotals` field.
- Plan 144 owns the deletion of `dashboard-model.ts` (test-reached only) and
  the "Claude else Codex" ternaries (K43); packet E does not touch those
  ternaries. Plan 141 owns the `docs/architecture.md:739` half of K42.
- If the web process ever runs in a different time zone than the engine,
  day buckets (process local time) and `support.timeZone` disagree; the fix
  would be to bucket by `support.timeZone` in both engines.
- Reviewers: check that no stored-payload validator was tightened (stored
  rows are re-validated on read; a stricter guard can make persisted data
  unreadable), and that B's recursive CTE keeps its addition order.
