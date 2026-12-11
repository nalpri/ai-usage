# Plan 143: Serve report reads from SQL aggregates and stored identity

> **Executor instructions**: This plan is six independent packets (A–F). Run one
> packet per branch, in the order given under "Packet status". Each packet
> starts with a **Step 0 measurement** on a disposable synthetic store and a
> stated threshold: below the threshold, the packet is not worth doing; record
> the numbers in your report, mark the packet `REJECTED (measured)` and stop
> that packet. Run every verification command and confirm the expected result
> before moving on. If a STOP condition occurs, stop and report; do not
> improvise. When done, update this plan's status row in `plans/README.md`,
> unless a reviewer dispatched you and told you they maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat bd020477..HEAD -- packages/usage-store/src/focused-report-query-sqlite.ts packages/usage-store/src/session-query-sqlite.ts packages/usage-store/src/served-query-catalog.ts packages/usage-store/src/served-revision.ts packages/usage-store/src/connections.ts packages/usage-store/src/migration.ts packages/usage-store/src/migration-outcomes.test.ts packages/usage-store/src/work-thread-schema.ts packages/usage-store/src/work-thread-session-evidence.ts packages/usage-store/src/work-session-join.ts packages/usage-store/src/work-fact-store.ts packages/report-core/src/focused-report-query.ts packages/report-core/src/session-query.ts packages/usage-engine-runtime/src/source-adapters.ts docs/adr/0075-local-store-schema-evolution.md docs/local-store-upgrade.md`
> If a file of your packet changed, compare that packet's "Current state"
> excerpts with the live code. A mismatch is a STOP for that packet only.
> Plans 137 (Work read), 144 (hash copies) and 145 (store seams) touch some of
> the same files; their expected interaction is written in each packet.

## Status

- **Priority**: P2
- **Effort**: M overall (A: M, B: M, C: S–M, D: S, E: S, F: S)
- **Risk**: MED for A and B (report output must stay identical; parity tests are the oracle); LOW–MED for C (additive index on a derived table); LOW for D, E, F
- **Depends on**: plan 142 packet "frozen identities" for packet E (soft: packet E freezes its own golden vectors first, so it can run without 142); packet C after plan 137 (same Work read files); packet F before plan 145 (145 absorbs it)
- **Category**: perf
- **Planned at**: commit `bd020477`, 2026-12-03
- **Origin**: two-pass audit of 2026-12-03 (read-only, main at bd020477)

## Why this matters

The home Overview, the Sessions page, the Work view and every engine
publication pay costs that grow with the whole served revision instead of
with what is shown. The Overview always asks for the "advanced" projection,
which parses the JSON of every row in JavaScript (up to 50,001 rows) although
an SQL aggregate path already exists; plan 126 measured that one query at
52 % of the publication's 683 ms validation step at 10,326 rows. Campaign
rows on a Sessions page re-parse every member's JSON; Work reads filter the
revision with unindexed `json_extract`; the row identity hash multiplies a
`BigInt` per character; one Claude Desktop turn wakes three fact producers
every minute; every store open re-runs ~50 schema assertions or the whole
migration. None of this was measured on synthetic data by the audit, so each
packet measures first and is dropped if the gain is small.

## Findings covered

| Label | Statement | Packet | Audit verification / what this plan confirmed at `bd020477` |
|---|---|---|---|
| PERF-01 | The Overview tab always requests the advanced projection, which reads and parses every row's JSON and projects in JS; the SQL aggregate path is skipped. The engine runs the same query at each publication. | A | not measured by the audit (cost quoted from plan 126). Confirmed: `report-search.ts:102`, `focused-report-query-sqlite.ts:913-933`, `:942`, `served-query-catalog.ts:184-191`. |
| PERF-07 | Each Sessions page (and each Overview campaign item) re-reads and `JSON.parse`s every member row of every campaign it shows to rebuild chronology and price coverage. | B | not measured. Confirmed: `session-query-sqlite.ts:643-697` (parse at `:672`), called at `:831-832`. |
| PERF-02 | Work reads filter `served_report_rows` by `json_extract` on harness, session id and parent id; no index covers these. | C | not measured ("to confirm with a query plan"). Confirmed: `work-thread-session-evidence.ts:274-284`, `work-session-join.ts:361-371`; index list `served-revision.ts:224-237`. |
| PERF-04 | Any inserted or updated Claude Desktop registry row wakes `checkouts.status`, `github.pull-requests` and `jira.issues`, with no other condition. | D | measured indirectly (plan 126: 11 runs of `github.pull-requests` in 26 min against a 10-min cadence); the causal link is an audit inference. Confirmed the wake rule: `source-adapters.ts:1029-1040`; admission refuses only queued/running sources: `source-control-state.ts:368`. |
| PERF-06 | The row identity hash does one `BigInt` multiply per character, for every row, at every publication. | E | measured by plan 126 (four fifths of presentation enrichment). Confirmed: `session-query.ts:598-607`, called by `sessionRowIdentity` `:1062-1078`, used at `:1111`. |
| K15 | Every reader open runs about 50 schema assertions; every writer open replays the whole migration in a write transaction. | F | re-read, not measured. Confirmed: reader `connections.ts:158-218` calls `assertServedReportSchema` (`served-revision.ts:791-851`: 1 + 14 + 9 + 21 + 1 queries, plus 3 in `connections.ts`); writer `connections.ts:87-121` calls `migrate()` (`migration.ts:846-863`, 20 steps in `BEGIN IMMEDIATE`). 35 `withUsageStoreWriter` and 41 `withUsageStoreReader` call sites in `packages/usage-store/src`. |

## Packet status

| Packet | What | Branch | Runs after | Shares files with | Status |
|---|---|---|---|---|---|
| E | Fast FNV-1a 64 behind golden vectors | `perf/row-identity-hash` | — | plan 144 (DEBT-04) | MERGED to main as #129 (`aaa892c2`, 2026-12-06) |
| F | Validate or migrate a store once per schema state | `perf/store-open-once-per-schema` | — | plans 133, 145 (`connections.ts`) | MERGED to main as #129 (`aaa892c2`, 2026-12-06) |
| D | Wake fact producers only for new targets | `perf/desktop-registry-wake` | — | plans 131, 145 (`source-adapters.ts`) | MERGED to main as #129 (`aaa892c2`, 2026-12-06) |
| B | Campaign chronology and price without parsing members | `perf/campaign-summary-without-json` | — | A (`session-query-sqlite.ts`) | MERGED to main as #129 (`aaa892c2`, 2026-12-06), below its B3 target, kept as B3 allows (execution note of 2026-12-06) |
| A | Overview from SQL aggregates only | `perf/overview-sql-aggregates` | B | B | REJECTED (measured) at step A0 (execution note of 2026-12-06) |
| C | Index Work session identity lookups | `perf/work-session-identity-index` | plan 137 packet A | plan 137; plan 133 (`migration.ts`, snapshot trigger); F (`migration.ts` untouched by F) | NOT MERGED: stopped at its measured variant by operator decision 1, option (a), 2026-12-07 (execution note of 2026-12-07) |

E, F, D and B may run in parallel (disjoint files). A runs after B (A reuses
B's campaign hydration). C runs after plan 137 has merged.

## Current state (shared facts)

- **Two planes (ADR 0009)**: only `apps/usage-engine` opens the usage store
  read-write; Web and CLI read through `query_only` connections
  (`connections.ts:186`). Nothing in this plan changes who opens what.
- **Served revision** (`CONTEXT.md`): "One complete immutable report
  projection stored under a revision key … its projected content is not
  rewritten." Readers address `session_rows`, `session_model_segments`,
  `metadata` as logical names rewritten to the physical `served_report_*`
  tables (`served-revision.ts:549-591`).
- **Campaign** (`CONTEXT.md`): "a root Session and the related Sessions
  resolved by collected lineage … A standalone Session is a one-session
  Campaign." Use "Campaign", never "work thread", for these rows.
- **Store schema rules (ADR 0075 rule 2)**: "A change that only adds tables
  and their indexes may keep `user_version` … A change that alters, rebuilds
  or drops an existing table … advances `user_version`." Readers re-validate
  the served schema by exact normalized SQL of every statement in
  `servedReportSchemaSql` (`served-revision.ts:251-260`, `:803-811`); a
  mismatch is a `ServedRevisionSchemaValidationError`, which readers report as
  `corrupt` (`errors.ts:53-55`). Therefore: **no packet edits
  `servedReportSchemaSql`, `USAGE_STORE_SCHEMA_VERSION` (5) or
  `SERVED_REPORT_PROJECTION_SCHEMA_VERSION` (17)**. A served-table column is
  an operator decision (see "Operator decisions").
- **Effect code**: typed errors, bounded reads, no silent fallback. Biome caps
  cognitive complexity at 20 and non-test files at 1,000 lines; never add a
  `legacy, plan 127` suppression. `focused-report-query-sqlite.ts` (1,417
  lines by `wc -l`) and `session-query-sqlite.ts` (1,133) carry no size
  suppression; they pass Biome's `noExcessiveLinesPerFile` (`biome.json:48-51`,
  `maxLines` 1000) because Biome counts lines differently from `wc -l`. They
  sit near the cap, so a packet must not grow either file: put new SQL readers
  and helpers in a new sibling module, and say so in the commit body ("extend
  before adding": the sibling is the same module family, split only for the
  size cap). The size gate is `bun run lint`, not a `wc -l` count.
- **Measurement tooling**: `AI_USAGE_PERF=1` enables the Sessions perf phases
  (`packages/usage-store/src/session-query-perf.ts:49`, phases `identity`,
  `projection`, `slice`, `materialize`), read through
  `@ai-usage/usage-store/performance-testing`. A synthetic served store is
  built the way `packages/usage-store/src/focused-report-query-sqlite.test.ts`
  does it (`publishFixture` at `:45`, `openServedFixture` at `:79`, a
  50,000-row example at `:1354-1372`), using `publishServedReportRevision`
  from `./writer` and `row(...)` fixtures. Measurement probes are throwaway:
  write them under `.agent-memory/plan-143/` (gitignored, `.gitignore:12`) or a
  temporary directory, run them with `bun <probe>.ts` from the repository
  root, never commit them, never point them at `~/.config/ai-usage` or any
  real store. Report median of 5 runs after 1 warm-up run.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Format and autofix | `bun x ultracite fix` | exit 0 |
| Fast static checks | `bun run check` | exit 0 |
| Lint (Biome + repo checkers) | `bun run lint` | exit 0 |
| Type check | `bun run typecheck` | exit 0 |
| All unit tests | `bun run test` | exit 0 |
| Build | `bun run build` | exit 0 |
| Broad gate | `bun run verify` | exit 0 |
| One usage-store test file | `cd packages/usage-store && bun test src/<file>.test.ts` | all pass |
| One report-core test file | `cd packages/report-core && bun test src/<file>.test.ts` | all pass |
| One engine-runtime test file | `cd packages/usage-engine-runtime && bun test src/<file>.test.ts` | all pass |
| Browser regressions (packet A only) | `bun run test:e2e` | all pass |

Tooling pitfalls: inside `.claude/worktrees/*`, `bun run check` inspects 0
files and reports success (until plan 140 lands), so run gates from the main
checkout or a worktree outside `.claude/`. Agent shells may lack `node`; the
repository expects Bun (put a `node` symlink to `bun` first on `PATH` if
lefthook or a gate needs it). The e2e stack uses fixed ports shared by all
worktrees: run one e2e suite at a time.

## Git workflow

- One branch per packet (names in "Packet status"), cut from current `main`.
- Conventional commits like the log, for example
  `perf(usage-store): serve the Overview punchcard and session shape from SQL aggregates`,
  `perf(report-core): hash row identities on 16-bit limbs`,
  `perf(usage-engine-runtime): wake fact producers only for new Desktop targets`.
- Stage explicit paths only (never `git add -A`). Commit only if the operator
  asked; no push, no PR. No AI or tool attribution in commits or branch names.

## Operator decisions

1. **Served projection columns (only if packet B or C misses its threshold
   after its no-schema variant).** Packets B and C first try variants that do
   not change the served schema. If one still exceeds its threshold, the next
   step would be stored columns on `served_report_rows`
   (`harness_key`, `source_session_id`, `parent_source_session_id` for C;
   campaign chronology on the root row for B). That alters an existing table:
   usage schema 6, a migration that drops and recreates the derived served
   tables (the engine waits for an initial publication at start,
   `packages/usage-engine-runtime/src/live.ts:214-226`; that it rebuilds empty
   served tables is not verified and would be that packet's first check), readers answering
   `schema-too-old` until the engine has migrated, an upgrade note and a
   backup step for the real store.
   - Option (a), recommended: stop at the no-schema variant, record the
     numbers in this plan's execution notes, and plan the column change
     separately together with the deferred "shared-rows revision schema" of
     plan 126 (`plans/README.md:100`), so the real store migrates once.
   - Option (b): do the column change inside this plan. It needs a new packet
     written from the numbers, following `docs/local-store-upgrade.md`.
   Default: (a). The executor never takes (b) without the operator's word.

## Design decisions (binding on the executor)

1. **Parity with the pure projection is the oracle.** Packets A and B must
   leave every existing parity test in
   `packages/usage-store/src/focused-report-query-sqlite.test.ts` and
   `packages/usage-store/src/session-query-sqlite.test.ts` green without
   editing their expected values. Only SQL-shape assertions (query counts,
   trace patterns) may change, and each change is listed in the commit body.
2. **The JS reference projection stays.**
   `projectFocusedOverview` / `projectFocusedOverviewFromPresentationRows`
   (`packages/report-core/src/focused-report-query.ts:1468-1528`) remain: the
   demo and e2e destinations use them
   (`apps/web/src/lib/features/report/composition/synthetic-report-destination.svelte:291`,
   `focused-report-e2e-fixture.ts:350`) and the tests use them as the oracle.
3. **One shape algorithm.** Session shape binning lives in one function in
   report-core, used by both the JS projection and the SQL path; it is not
   re-implemented in SQL or copied.
4. **No contract change.** `includeAdvanced` stays in the overview request
   (`focused-report-query.ts:464-479`) and the web keeps sending it; only the
   server path changes.
5. **Packet C uses expression indexes owned by the Work family, created by
   their own migration step placed after `createServedReportTables`**, not
   declared in `servedReportSchemaSql` nor in `workThreadSchemaSql` (that SQL
   runs in `createWorkThreadTables`, before the served tables exist on a fresh
   store: `migration.ts:823-834`). Readers' exact-schema validation is
   untouched and an older binary ignores the indexes. ADR 0075 rule 2 is
   amended in one dated sentence to say an index added to an existing table
   is additive.
6. **Packet D wakes on new targets, kept in the source's memory.** The
   Desktop source remembers, per process, the target sets it last woke for;
   the first run after start keeps today's behaviour (wake when rows
   changed), so `work-fact-startup.integration.test.ts` stays valid.
7. **Packet E is bit-identical.** Row ids appear in URLs and cursors; the new
   hash must return the same string for every input, including astral
   characters and lone surrogates, proven by literal golden vectors written
   from the old implementation before it is replaced.
8. **Packet F keys its memo on the SQLite schema cookie.** A validation or
   migration result is reused only for the same canonical path, device,
   inode, `PRAGMA user_version` and `PRAGMA schema_version` (the cookie SQLite
   bumps on every schema change). Anything else re-validates or re-migrates.

---

## Packet A: Serve the Overview from SQL aggregates only (PERF-01)

### A — Current state

- `apps/web/src/lib/features/report/composition/report-search.ts:100-103`:
  ```ts
  focused:
    primary === 'overview'
      ? { includeAdvanced: true, kind: 'overview', query: scopes.focused, timeline }
  ```
- `packages/usage-store/src/focused-report-query-sqlite.ts:913-933`
  (`runAdvancedOverview`): `SELECT row_json FROM session_rows ORDER BY ordinal
  LIMIT 50001`, then `parsePresentationRow` per row and
  `projectFocusedOverviewFromPresentationRows`. `:942`:
  `if (request.includeAdvanced) { return runAdvancedOverview(...) }`. The
  aggregate path (`:945-980`) returns `advancedSummary: null`,
  `punchcard: null`, `sessionShape: null`; everything else (summary,
  timeline, heatmap, executive, records, top sessions, previous summary) is
  already SQL and parity-tested.
- `packages/usage-store/src/served-query-catalog.ts:184-191`: publication
  validation runs the overview with `includeAdvanced: true`.
- The three advanced fields in the JS reference
  (`packages/report-core/src/focused-report-query.ts`):
  - `buildPunchcard` (`:1327-1342`): per visible row with `activeTime`,
    cell `(weekday, hour)` from `localTimeCellForTimestamp`, cost
    `row.costKnown ? row.costApprox : 0`, fed to the exported
    `buildFocusedPunchcardFromAggregates` (`:1311-1325`). The served table
    stores both cells (`local_time_weekday`, `local_time_hour`, indexed by
    `idx_served_report_rows_local_time_cell`).
  - `buildSessionShape` (`:1224-1309`): over Overview session items
    (`overviewSessionItems`, `:1175-1209`: Campaign items first, then
    sessions outside campaigns), keeps items with `costKnown`, `durationMs > 0`,
    `costApprox > 0`; returns `null` under 3 items; bins per harness
    (≤ 240 bins), picks one representative per bin and 6 outliers; every point
    and outlier carries a full `row`.
  - `advancedSummary` (`:1486-1505`): derived from the two above and the
    visible session count.
- The SQL path already builds Overview items in one CTE
  (`readOverviewSessionSelections`, `:724-889`): `items` with `item_kind`,
  `campaign_key`, `root_ordinal`, `cost_approx`, `cost_known`, `duration_ms`,
  `session_count`, `kind_order`, `item_ordinal`. Campaign item rows are
  hydrated one Campaign at a time by `campaignRow` (`:854-874`), which runs a
  full materialized Sessions query filtered to that Campaign.
- The web renders `item.row.rowId` for points and outliers
  (`apps/web/src/lib/features/report/overview/session-shape.svelte:66`, `:119`).
- Unrelated JSON read in the same file: `readTokenFlow` (`:1288-1294`) uses
  `json_extract(row_json, '$.partial')` although `sort_partial` stores
  `row.partial ? 1 : 0` (`packages/report-core/src/session-query.ts:1172-1173`).

### A — Scope

In scope: `packages/usage-store/src/focused-report-query-sqlite.ts`, a new
sibling `packages/usage-store/src/focused-overview-advanced-sqlite.ts` if the
file would grow, a new sibling `packages/usage-store/src/session-campaign-rows-sqlite.ts`
holding the batch helper of A3 (`session-query-sqlite.ts` may only gain the
`export` keyword on the functions that helper reuses; it must not grow),
`packages/report-core/src/focused-report-query.ts` (refactor of
`buildSessionShape` only), their test files.
Fields added by plan 134 that this packet must keep: if plan 134 has landed,
the focused timeline result carries `rangeTotals` (134 packet C) and
`labelConflict` (134 packet G) with their validators in
`packages/report-core/src/focused-report-query.ts`. Packet A leaves the
timeline read and those fields and validators unchanged; the parity tests
cover them. If either is missing from the SQL Overview result after A, STOP.
Out of scope: the oRPC contract and `apps/web` (no change needed); the
Breakdown query; `served-query-catalog.ts` (it keeps calling the overview
with `includeAdvanced: true`, which now takes the SQL path).

### A — Steps

**A0. Measure.** Probe: publish synthetic revisions of 10,000 and 50,000 rows
(about 10 % of rows in Campaigns of 2–20 members, several harnesses, dated
over 60 days), then time `executeFocusedReportQuery(db, 'overview', request)`
with `includeAdvanced: true` and `false`, same query.
Threshold: continue only if, at 10,000 rows, the advanced call takes at
least 1.5× the basic call **and** at least 50 ms more.
**Verify**: the probe prints both medians for both sizes; record them.

**A1. Extract the shape algorithm onto scalar items.** In
`focused-report-query.ts`, split `buildSessionShape` into a pure function
over a scalar item (`key`, `kind`, `harness`, `costApprox`, `costKnown`,
`durationMs`, `sessionCount`) that returns the shape with item keys in place
of rows, plus a small step that maps keys to `FocusedOverviewSessionItem`s.
Keep input order semantics exactly (ties keep the first item seen; the three
rankings sort a copy of the filtered list). `buildSessionShape` becomes
"scalar items from session items → algorithm → map back".
**Verify**: `cd packages/report-core && bun test src/focused-report-query.test.ts`
→ all pass, unchanged expectations.

**A2. Punchcard from SQL.** Add a read:
`SELECT local_time_weekday AS day, local_time_hour AS hour, COUNT(*) AS sessions,
SUM(CASE WHEN cost_known = 1 THEN cost_approx ELSE 0 END) AS cost FROM session_rows
WHERE <visible filter> AND active_time IS NOT NULL GROUP BY 1, 2`, fed to
`buildFocusedPunchcardFromAggregates`. Confirm that a row with `active_time`
non-null always has non-null cells (insert at `served-revision.ts:453`); if not,
STOP.
**Verify**: the punchcard parity test (`focused-report-query-sqlite.test.ts:581`)
run with `includeAdvanced: true` through the SQL path matches the pure projection.

**A3. Session shape from SQL items.** Extend the Overview item read to return,
for the session-shape candidates (`cost_known = 1 AND duration_ms > 0 AND
cost_approx > 0`), the scalar fields plus the item's harness (the root row's
`harness` column) in the same order `overviewSessionItems` produces (Campaign
items first, then sessions, each in their existing order key). Run the A1
algorithm on them. Hydrate only the selected keys: session rows by one
`SELECT ordinal, row_json … WHERE ordinal IN (…)`; Campaign display rows in
one batch. For the batch, add one helper in the sibling
`session-campaign-rows-sqlite.ts`
that returns Campaign display rows for a set of Campaign keys under one
Sessions request, built from the existing projection
(`resolveSessionQueryProjection`, `:780-809`) and the existing
`hydrateCampaignRoots` / `hydrateCampaignSummaries` (`:618-697`), exactly as
`runSessionPage` builds a page (`:829-844`). Use this helper for the top
sessions and longest item too, replacing the per-Campaign `campaignRow`
queries.
**Verify**: a new parity test (A-T1) passes; the query-count assertion at
`focused-report-query-sqlite.test.ts:243-247` is updated to the new bound and
the change is named in the commit body.

**A4. Advanced summary and the switch.** Build `advancedSummary` exactly as
`focused-report-query.ts:1486-1505` does (visible count = SQL summary
`sessionCount`). Make `runOverview` compute the three fields when
`includeAdvanced` is true and delete `runAdvancedOverview` with its 50,001-row
read. Replace `json_extract(row_json, '$.partial') = 1` in `readTokenFlow` with
`sort_partial = 1`.
**Verify**: `rg -n "runAdvancedOverview|LIMIT \\$\\{MAX_PORTABLE_USAGE_ROWS \\+ 1\\}|'\\$\\.partial'" packages/usage-store/src/focused-report-query-sqlite.ts`
→ no match; `cd packages/usage-store && bun test src/focused-report-query-sqlite.test.ts src/session-query-sqlite.test.ts`
→ all pass.

**A5. Re-measure** with the A0 probe.
**Verify**: the advanced call at 10,000 rows is within 1.2× of the A0 basic
call; record both numbers.

### A — Tests

- A-T1 (`focused-report-query-sqlite.test.ts`, model after the test at `:195`):
  for a fixture with Campaigns, unpriced sessions, undated sessions and three
  harnesses, `executeFocusedReportQuery(..., { includeAdvanced: true })` equals
  `projectFocusedOverview(rows, support, request)`; no traced SQL matches
  `UNBOUNDED_PRESENTATION_SCAN_PATTERN` or contains `LIMIT 50001`.
- A-T2: a fixture with more than 240 timed priced items across two harnesses
  (binning and outlier selection exercised), same equality.
- A-T3: fewer than 3 qualifying items → `sessionShape: null`, and a filter
  matching nothing → all three advanced fields `null`, equal to the pure
  projection.
- The existing 50,000-row test (`:1354`) gains an `includeAdvanced: true`
  request and keeps its frozen result budgets.
- E2E: `bun run test:e2e` stays green (Overview punchcard and session shape
  render from the same payload).

### A — Done criteria

- [ ] A0 and A5 numbers recorded; threshold met at A0.
- [ ] `rg -n "runAdvancedOverview" packages/` → no match.
- [ ] `cd packages/usage-store && bun test src/focused-report-query-sqlite.test.ts` → all pass including A-T1..A-T3.
- [ ] `cd packages/report-core && bun test src/focused-report-query.test.ts` → all pass.
- [ ] `bun run verify` → exit 0; `bun run test:e2e` → exit 0.
- [ ] `git diff --numstat main -- packages/usage-store/src/focused-report-query-sqlite.ts packages/usage-store/src/session-query-sqlite.ts`
      shows added ≤ deleted lines for both files; `bun run lint` → exit 0 (Biome's size cap).
- [ ] If plan 134 has landed: `rangeTotals` and `labelConflict` are still produced and validated (parity tests green).

---

## Packet B: Campaign chronology and price without parsing members (PERF-07)

### B — Current state

`packages/usage-store/src/session-query-sqlite.ts:643-697`
(`hydrateCampaignSummaries`), per page:

```ts
const sql = `SELECT campaign_key, cost_actual, cost_approx, cost_known, cost_quota, row_json,
    ((${filter.where}) OR origin = 'classifier') AS contributes_to_totals
  FROM session_rows
  WHERE campaign_key IN (...)
  ORDER BY campaign_key, campaign_root DESC, ordinal`;
...
const member = parsePresentationRow(row.row_json);   // :672
total.timing.add(member);                             // chronology: every member
if (row.contributes_to_totals === 1) {
  total.priceMeasurement = combineApiPriceMeasurements([total.priceMeasurement,
    usageRowApiPriceMeasurement(member)]);            // price: filtered members
```

- Chronology (`packages/report-core/src/campaign-chronology.ts:30-75`) reads
  only `date` and `endDate` of each member, skips timing for non-strict ISO
  values, and is filter-independent.
- Price coverage is filter-dependent and must stay bit-identical to the
  JS reference, which adds in order, left to right. Two traps rule out SQL
  `SUM`s here:
  - Float order: `session-query-sqlite.test.ts:585-605` ("orders campaign cost
    near-ties with JavaScript left-to-right addition before paging") pins
    0.3 + 0.1 + 0.2 against 0.6; an SQL `SUM` can give 0.6 where JS gives
    0.6000000000000001.
  - Effective coverage: the per-row measurement treats a zero-token segment as
    priced whatever its raw flag (`segmentCostKnown`,
    `packages/report-core/src/usage-row.ts:88-90`, used at `:271-276`), so the
    stored raw `cost_known` column is not the measurement's coverage.
- What `usageRowApiPriceMeasurement` reads (`ModelSegmentRow`,
  `usage-row.ts:65-78`): `modelSegments`, and for the fallback segment
  `costApprox`, `costKnown`, `tokCr`, `tokCw`, `tokIn`, `tokOut` (`model` and
  `models` only pick a label, which the measurement ignores). Every one except
  `modelSegments` is a served column (`cost_approx`, `cost_known`, `tok_cr`,
  `tok_cw`, `tok_in`, `tok_out`), written from the same presentation row the
  loop parses today (`served-revision.ts:491-509`). `cost_actual` and
  `cost_quota` are already read from columns, in loop order (`:676-682`).
- The benchmark fixture cannot see this cost: 4,999 Campaigns for 5,000
  sessions (`docs/performance/web-session-deferred-optimizations.md:85`).

### B — Scope

In scope: `packages/usage-store/src/session-query-sqlite.ts`,
`packages/usage-store/src/session-query-sqlite.test.ts`.
Out of scope: `served-revision.ts` and any served schema (Operator decision 1).

### B — Steps

**B0. Measure.** Probe: 10,000 rows in 50 Campaigns of 200 members; a
Sessions page (`pageSize` 50, default sort) with `AI_USAGE_PERF=1`; read the
`materialize` phase from `readSessionQueryPerformanceCapture()`.
Threshold: continue only if `materialize` ≥ 50 ms or ≥ 30 % of the page time.
**Verify**: probe prints the phase table; record it.

**B1. Price from columns, accumulated in JavaScript in the same order.** Keep
the member loop, its query order (`ORDER BY campaign_key, campaign_root DESC,
ordinal`, i.e. root first, then ordinal) and its `contributes_to_totals` test.
Select `cost_approx, cost_known, tok_cr, tok_cw, tok_in, tok_out` and
`json_extract(row_json, '$.modelSegments') AS model_segments_json` in place of
`row_json`. For each contributing member build a `ModelSegmentRow`
(`modelSegments` = `JSON.parse(model_segments_json)` when non-null, else
absent; `model: ''`, `models: undefined`) and pass it to the existing
`usageRowApiPriceMeasurement`, combined with `combineApiPriceMeasurements`
exactly as today. No SQL `SUM`, no count of raw `cost_known` flags. If the
`ModelSegmentRow` type is not importable from report-core, STOP rather than
redefining it.
**Verify**: `cd packages/usage-store && bun test src/session-query-sqlite.test.ts src/focused-report-query-sqlite.test.ts`
→ all pass, unchanged expectations, including the near-tie test at `:585`.
**Verify**: `cd packages/usage-store && bun test src/session-query-sqlite.test.ts src/focused-report-query-sqlite.test.ts`
→ all pass, unchanged expectations.

**B2. Chronology from two extracted fields.** Replace `JSON.parse` of each
member with `json_extract(row_json, '$.date') AS date,
json_extract(row_json, '$.endDate') AS end_date` for every member (no filter),
fed to the existing `createCampaignChronologyAccumulator` (strict ISO checks
stay in JS). Remove the `row_json` column from the member query.
**Verify**: `rg -n "parsePresentationRow\\(row\\.row_json\\)" packages/usage-store/src/session-query-sqlite.ts`
→ no match; tests as in B1 → all pass.

**B3. Re-measure** with the B0 probe.
Threshold: `materialize` drops by at least 50 %. If it does not, keep B1–B2
(they are correct and cheaper), record the numbers, and raise Operator
decision 1 for stored chronology. Do not add columns.

### B — Tests

In `session-query-sqlite.test.ts` (model after its pure/SQLite parity tests):
- B-T1: a 200-member Campaign whose members mix priced, unpriced and
  token-only rows, filtered so only part of the members match: page item
  `chronology`, `priceMeasurement`, `costApprox`, `costKnown`, `costActual`,
  `costQuota` equal the pure `buildSessionCampaignViews` result.
- B-T2: members with invalid or missing `date`/`endDate` and one with
  `endDate < date`: chronology equals `buildCampaignChronology` over the same
  rows.
- B-T3: a classifier member outside the filter still contributes to totals,
  as today.
- B-T4: a member whose stored row has `costKnown: false` and zero tokens on
  every segment (and one with no `modelSegments`, zero tokens, raw
  `costKnown: false`): the Campaign's `priceMeasurement.state` equals the
  pure projection's (not "partially measured" because of that member).
- B-T5: the existing near-tie test (`:585`) stays green unedited; add one
  Campaign whose filtered members sum 0.1 + 0.2 + 0.3 in ordinal order and
  assert `costApprox` equals the pure result exactly (`toBe`).

### B — Done criteria

- [ ] B0/B3 numbers recorded.
- [ ] B-T1..B-T5 pass; `bun run verify` → exit 0.- [ ] `git diff --numstat main -- packages/usage-store/src/session-query-sqlite.ts` shows added ≤ deleted lines; `bun run lint` → exit 0.

---

## Packet C: Index Work session identity lookups (PERF-02)

### C — Current state

- `packages/usage-store/src/work-thread-session-evidence.ts:274-284`:
  ```ts
  json_extract(source_row_json, '$.source.sourceSessionId') AS source_session_id,
  json_extract(source_row_json, '$.source.parentSourceSessionId') AS parent_session_id,
  json_extract(source_row_json, '$.source.harnessKey') AS harness_key
  FROM served_report_rows WHERE revision = ? AND (${identityFilter})
  ...
  (machine_id, json_extract(source_row_json, '$.source.harnessKey'), json_extract(source_row_json, '$.source.${identity}'))
    IN (SELECT machine, harness, session_id FROM requested)
  ```
  and the branch path query `:431-437` (four more extracted paths).
- `packages/usage-store/src/work-session-join.ts:361-371`: `WHERE revision = ?
  AND machine_id = ? AND json_extract(source_row_json, '$.source.harnessKey') = ?
  AND json_extract(source_row_json, '$.source.sourceSessionId') IN (…)`.
- Served indexes (`served-revision.ts:224-237`): campaign, active_time,
  local_time_cell, facets, provider_scope, model segments, retention. None
  covers session identity. `packages/usage-store/src` holds 51 such
  `json_extract` sites (`work-thread-session-evidence.ts` 15,
  `work-thread-branches.ts` 17, `work-session-join.ts` 14,
  `review-attempt-store.ts` 4, `focused-report-query-sqlite.ts` 1).
- Work schema DDL: `packages/usage-store/src/work-thread-schema.ts`
  (`workThreadSchemaSql`), executed by the migration step
  `createWorkThreadTables` (`migration.ts:463-466`) on every writer open,
  under `CREATE … IF NOT EXISTS`. Step order (`MIGRATION_STEPS`,
  `migration.ts:823-844`): `createWorkThreadTables` is 3rd and
  `createServedReportTables` (`:567-570`) 11th. On a fresh store,
  `served_report_rows` does not exist while the Work step runs, so an index on
  it cannot live in `workThreadSchemaSql`.
- Fresh-schema tripwire: `packages/usage-store/src/migration-outcomes.test.ts`
  freezes the fresh store's index names (list ending `:1085`) and
  `FRESH_SCHEMA_DIGEST` (`:1091`); the test at `:1167-1180` fails on any fresh
  DDL change and asks for a legacy shape proving existing stores converge.
- Schema-5 store fixtures: `packages/usage-store/src/migration.test.ts:1375`
  (fresh) and `:1403` ("reopening a schema-5 store changes nothing",
  `createPopulatedStore`).
- Plan 133 adds an automatic pre-migration snapshot triggered when a migration
  step will change the store; the new step must be visible to that trigger.
- EXPLAIN precedent: `packages/usage-store/src/session-query-sqlite.test.ts:735-743`.

### C — Scope

In scope: `packages/usage-store/src/work-thread-schema.ts` (the index DDL
constant), `packages/usage-store/src/migration.ts` (one new step and its place
in `MIGRATION_STEPS`), `work-thread-session-evidence.ts`, `work-session-join.ts`
(predicate text only, to match the index expressions),
`packages/usage-store/src/migration-outcomes.test.ts` (index list, digest, one
legacy shape), `packages/usage-store/src/migration.test.ts`, one new test file,
`docs/adr/0075-local-store-schema-evolution.md`
(one dated amendment sentence), `docs/local-store-upgrade.md` (one dated
entry). Out of scope: `servedReportSchemaSql`, the branch query and
`work-thread-branches.ts` (measure only), connection and snapshot structure of
the Work read (plan 137).

### C — Steps

**C0. Measure.** Probe: 10,000 served rows, 300 session link keys and 300
child sessions with `parentSourceSessionId`; run `EXPLAIN QUERY PLAN` on the
root lookup and the attention join, and time `queryWorkThreadSessionEvidence`.
Threshold: continue only if the plan shows `SCAN served_report_rows` (or a
search on `revision` alone) for those lookups **and** the evidence read takes
≥ 20 ms at 10,000 rows.
**Verify**: probe prints the plan details and the median.

**C1. Add two expression indexes in their own migration step.** In
`work-thread-schema.ts`, export a separate constant (not part of
`workThreadSchemaSql`) with `CREATE INDEX IF NOT EXISTS` statements for
`(revision, machine_id, json_extract(source_row_json, '$.source.harnessKey'),
json_extract(source_row_json, '$.source.sourceSessionId'))` and the same with
`'$.source.parentSourceSessionId'`, named `idx_work_served_rows_session` and
`idx_work_served_rows_parent_session`. In `migration.ts`, add a step
`createWorkServedRowIndexes` placed in `MIGRATION_STEPS` directly after
`createServedReportTables` (so 12th, before `assertLocalMachineProjection`).
The step reads `sqlite_schema` for the two names, creates the missing ones,
and returns `true` when it created any (like `addClaudeDesktopMessageTime`,
`:544-552`), `false` otherwise. Make the absence visible to plan 133's
pre-migration trigger: if plan 133 has landed, extend its probe the way it
requires (absence of either index means "this migration will change the
store"); if it has not, add the absence to `probeStore` as a
`workServedRowIndexesMissing` flag so 133 finds it. Make every predicate that
should use the indexes spell the expression exactly as the index does.
**Verify**: C-T4 and C-T5 pass (fresh store migrates; schema-5 store gains
the indexes), and C-T1 passes (EXPLAIN shows `USING INDEX idx_work_served_rows_session`
for the root lookup and the attention join, `idx_work_served_rows_parent_session`
for children). If the row-value `IN (SELECT …)` form does not use the index,
rewrite it as a join on `requested`; if neither form does, STOP.

**C2. Publication cost check.** Time `publishServedReportRevision` of the
10,000-row fixture with and without the indexes.
**Verify**: the insert step grows by ≤ 10 %. If more, STOP and raise
Operator decision 1.

**C3. Fresh-schema tripwire.** In `migration-outcomes.test.ts`, add the two
names to the frozen index list (alphabetical), add a legacy shape "schema-5
store without the Work served-row indexes" that converges to the fresh store,
then set `FRESH_SCHEMA_DIGEST` to the received value. The commit body answers
the tripwire's question: existing stores receive the change through
`createWorkServedRowIndexes`, proven by that shape.
**Verify**: `cd packages/usage-store && bun test src/migration-outcomes.test.ts src/migration.test.ts` → all pass.

**C4. Records.** Amend ADR 0075 rule 2 with one dated sentence: an index
added to an existing table is additive under the same `user_version` when no
reader requires it. Add a dated section to `docs/local-store-upgrade.md`
("Work session identity indexes"): the engine creates
`idx_work_served_rows_session` and `idx_work_served_rows_parent_session` on
`served_report_rows` on its next open (migration step
`createWorkServedRowIndexes`, after the served tables), in the migration
transaction; the build parses `source_row_json` of every stored served row
once, so that first open takes longer; no backfill, no `user_version` change,
no store-generation change; readers do not require the indexes; an older
binary ignores them and SQLite keeps them maintained; back up before the
first start with this code (see Backup); rollback means restoring that
backup with its code, or `DROP INDEX` of the two names.
**Verify**: `git diff --stat` lists only the in-scope files.

### C — Tests

- C-T1 (in `packages/usage-store/src/work-thread-store.test.ts` or a new
  `work-session-identity-index.test.ts`, model after
  `session-query-sqlite.test.ts:735-743`): on a disposable store, EXPLAIN of
  the traced queries uses the two indexes.
- C-T2: `queryWorkThreadSessionEvidence` and the attention join return the
  same results before and after (existing tests in
  `packages/report-data/src/work-thread-read.test.ts` and
  `packages/usage-store/src/work-session-join.test.ts` stay green unchanged).
- C-T3: a reader opened on a store migrated by the previous code (indexes
  absent) still answers the Work read (no schema error).
- C-T4 (`migration.test.ts`, model after `:1375`): a fresh store migrates
  (`initializeUsageStore`) and `sqlite_schema` lists both indexes.
- C-T5 (`migration.test.ts`, model after `:1403`): a populated schema-5 store
  built without the indexes (drop them after `createPopulatedStore`, or build
  it with the step absent) gains both on the next writer open,
  `user_version` stays 5, row counts and the served revision are unchanged, and
  the open reports a schema change (`migrate` returns `true`); a second open
  returns `false`.
- C-T6: the fresh-schema tripwire and the new legacy shape in
  `migration-outcomes.test.ts` pass with the updated digest.

### C — Done criteria

- [ ] C0 threshold met and numbers recorded; C2 within 10 %.
- [ ] C-T1..C-T6 pass; `bun run verify` → exit 0.
- [ ] `rg -n "idx_work_served_rows" packages/usage-store/src/work-thread-schema.ts` matches only the new constant, not `workThreadSchemaSql`.
- [ ] `docs/local-store-upgrade.md` has the "Work session identity indexes" section.
- [ ] `git diff bd020477 -- packages/usage-store/src/served-revision.ts` → empty.

---

## Packet D: Wake fact producers only for new Desktop targets (PERF-04)

### D — Current state

`packages/usage-engine-runtime/src/source-adapters.ts:1029-1040`:

```ts
// New or changed registry rows name checkouts and pull requests the two fact producers have
// not observed yet: wake them once rather than leave the Work view without facts until
// their cadence. Neither producer wakes anything, so this never chains.
const changedRows = imported.inserted + imported.updated;
return {
  ...
  ...(changedRows > 0 ? { wake: ['checkouts.status', 'github.pull-requests', 'jira.issues'] as const } : {}),
```

- A registry row counts as updated when its file mtime or normalized content
  changes (`packages/usage-store/src/claude-desktop-session-store.ts:355-358`),
  so a live Desktop session updates its row on most turns
  (`completed_turns`, `last_activity_at`, turn summary).
- What the three producers read from the registry is computed by
  `desktopWorkFactInputs` (`source-adapters.ts:1334-1420`, window
  `DESKTOP_WORK_FACT_WINDOW_MS` = 14 days at `:1214`): checkout paths
  (`worktreePath ?? cwd`), pull request links (`declaredPullRequests`), Jira
  keys (`explicitJiraKeys`, `packages/report-core/src/work-attention-facts.ts:260`,
  from branch names only), and declarations, i.e. (pull request key, session
  key) pairs for a session's own pull requests (`:1369-1392`). The pull
  request source consumes those declarations on every run to seed threads and
  attach the declaring session (`seedWorkThreads` and
  `attachDeclaredWorkThreadSessions`, `:1912-1940`). So a new session declaring
  an already-known pull request changes no link, yet it is new input for
  `github.pull-requests`.
- Admission refuses a woken source only when queued or running
  (`source-control-state.ts:368`); cadences: Desktop 1 min, checkouts 5 min,
  pull requests 10 min, Jira 2 min (`packages/report-core/src/source-control.ts:130-180`).
- Tests: `source-adapters.test.ts:735-786` (first import wakes the three; an
  unchanged registry wakes nothing); `work-fact-startup.integration.test.ts`
  relies on the startup wake.

### D — Scope

In scope: `packages/usage-engine-runtime/src/source-adapters.ts`,
`packages/usage-engine-runtime/src/source-adapters.test.ts`.
Out of scope: batching `gh` calls per pull request
(`packages/local-collectors/src/github-pull-requests.ts`), cadences, the
scheduler.

### D — Steps

**D0. Reproduce.** Add test D-T1 first, asserting today's behaviour: after a
first import, rewrite the registry file so only the turn count and activity
time change; the second run returns `wake` with all three ids.
Threshold: the test passes on current code (mechanism confirmed); then flip
its expectation in D2. Optional operator check (real data, operator runs it,
not the executor): count `source.run` events of `github.pull-requests` by
`annotations.trigger` in the engine's wide-event `.ndjson` files (directory
from `resolveWideEventLogDirectory` in `apps/usage-engine/src/main.ts:110`),
for example `jq -r 'select(.boundary=="source.run" and .annotations.sourceId=="github.pull-requests") | .annotations.trigger' <dir>/*.ndjson | sort | uniq -c`.
**Verify**: `cd packages/usage-engine-runtime && bun test src/source-adapters.test.ts` → D-T1 passes.

**D1. Extract the target sets.** Move the path, pull-request-link,
declaration and Jira-key extraction out of `desktopWorkFactInputs` into one pure function
over observations (same window, same order), used by `desktopWorkFactInputs`
and by the Desktop source. No behaviour change.
**Verify**: the test file passes unchanged.

**D2. Wake per producer on new targets.** In `createClaudeDesktopSessionSource`
(`:973-1042`), keep per-process memory of the last
woken target sets. After an import with `changedRows > 0`: on the first run
of the process, wake all three (today's behaviour) and remember the sets; on
later runs, wake `checkouts.status` only if a path is new, `github.pull-requests`
only if a pull request link **or a declaration pair** is new, `jira.issues`
only if a Jira key is new, and update the memory. A new declaration on a known
pull request therefore still wakes `github.pull-requests` at once; no
case that wakes today is left to wait for a cadence, except a change that
adds no new target (turn count, activity time, turn summary), which no
producer reads. Update the comment at `:1029-1033` accordingly.
**Verify**: D-T1 (flipped) and D-T2..D-T5 pass.

### D — Tests (`source-adapters.test.ts`, model after `:735`)

- D-T1: turn-only change on the second run → no `wake` key.
- D-T2: a new worktree path → `wake: ['checkouts.status']` only.
- D-T3: a new declared pull request whose branch names a Jira key →
  `github.pull-requests` and `jira.issues`, not `checkouts.status`.
- D-T4: first run after source creation with changed rows → all three (startup
  wake preserved); `bun test src/work-fact-startup.integration.test.ts` green.
- D-T5: a second session in the same checkout declares, as its own, a pull
  request another session already declared (same link, new session key) →
  `wake: ['github.pull-requests']`.

### D — Done criteria

- [ ] D-T1..D-T5 pass; `cd packages/usage-engine-runtime && bun test` → all pass.
- [ ] `bun run verify` → exit 0.

---

## Packet E: Hash row identities on 16-bit limbs (PERF-06)

### E — Current state

`packages/report-core/src/session-query.ts:598-607`:

```ts
const fnv1a64 = (value: string): string => {
  let hash = 0xcbf29ce484222325n;
  for (const character of value) {
    // biome-ignore lint/suspicious/noBitwiseOperators: The bitwise operation is intrinsic to this hash.
    hash ^= BigInt(character.codePointAt(0) ?? 0);
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, '0');
};
```

- It XORs whole code points (up to 21 bits), iterating with `for…of`
  (lone surrogates come through as single units). `sessionRowIdentity`
  (`:1062-1078`) hashes a JSON array per row → `session-row-v1:<16 hex>`,
  used by `enrichSessionPresentationRow` (`:1111`) for every row at every
  publication and in the demo projection.
- Identical copies: `packages/report-core/src/session-detail-request.ts:32-40`,
  `packages/report-core/src/focused-report-query.ts:506-514`,
  `packages/usage-store/src/session-query-sqlite.ts:200-209`. Merging them is
  plan 144 (DEBT-04); this packet replaces the hot one and leaves the module
  ready for 144.
- No test freezes a literal `session-row-v1:` value today
  (`rg "session-row-v1:[0-9a-f]{16}"` → no match).

### E — Scope

In scope: `packages/report-core/src/session-query.ts`, a new internal module
`packages/report-core/src/fnv1a64.ts` (no `package.json` `exports` entry; it
exists because no hash module exists in report-core and plan 144 will route
the three copies to it), `packages/report-core/src/fnv1a64.test.ts` (create),
`packages/report-core/src/session-query.test.ts`. If plan 144 has already
merged the copies into one function, replace that function's body instead
and skip the new module.

### E — Steps

**E1. Golden vectors first.** With the current BigInt code, compute and
paste as literals into `fnv1a64.test.ts`: at least 12 inputs including `''`,
ASCII, a 4 KB string, BMP non-ASCII (`é`, CJK), astral (`😀`, `𝄞`), a lone
high and a lone low surrogate, a NUL character; and 3 `sessionRowIdentity`
values for literal rows in `session-query.test.ts`. Commit nothing yet.
**Verify**: `cd packages/report-core && bun test src/fnv1a64.test.ts src/session-query.test.ts` → pass against the old code.

**E0. Measure.** Probe: hash 10,326 `sessionRowIdentity` inputs built from
synthetic rows with the BigInt version and with the new one (E2).
Threshold: continue only if the BigInt version takes ≥ 20 ms per 10,326 rows
and the new one ≤ 50 % of it.

**E2. Implement on four 16-bit limbs.** State `h0..h3` (low to high), offset
basis `0xcbf29ce484222325` → `h3=0xcbf2, h2=0x9ce4, h1=0x8422, h0=0x2325`. Per
code point `cp`: `h0 ^= cp & 0xffff; h1 ^= cp >>> 16`. Multiply by
`0x100000001b3 = 2^40 + 0x1b3`:
`t0 = h0*0x1b3; t1 = h1*0x1b3; t2 = h2*0x1b3 + h0*256; t3 = h3*0x1b3 + h1*256`,
then carry `t1 += t0 >>> 16 … t3 &= 0xffff` (all values stay below 2^27, exact
in doubles). Output `h3..h0` each as 4 hex digits. Keep `for…of` iteration.
Bitwise lines carry the same reasoned `biome-ignore lint/suspicious/noBitwiseOperators`
as the current code (not a `legacy, plan 127` suppression). Point
`session-query.ts` at it and delete its local copy.
**Verify**: E1 tests pass unchanged; E-T2 passes.

### E — Tests

- E-T1: the literal golden vectors (E1).
- E-T2: a differential test against a BigInt reference kept inside the test
  file only: 2,000 seeded pseudo-random strings mixing ASCII, BMP, astral and
  lone surrogates; all equal.

### E — Done criteria

- [ ] E0 numbers recorded; `rg -n "0x100000001b3n" packages/report-core/src/session-query.ts` → no match.
- [ ] E-T1, E-T2 pass; `bun run verify` → exit 0.

---

## Packet F: Validate or migrate a store once per schema state (K15)

### F — Current state

- Reader open, `packages/usage-store/src/connections.ts:158-218`: opens a new
  read-only connection, checks `PRAGMA user_version` (`:189-205`), then
  `assertUsageLocalMachineSchema` (`:123-151`, 2 queries) and
  `assertServedReportSchema(db)` (`:207`;
  `served-revision.ts:791-851`: one table-presence query, 14 exact-SQL
  queries, 9 `PRAGMA table_info`, 21 `PRAGMA index_info`, 1
  `PRAGMA foreign_key_list`). About 50 queries per open, 41 reader call sites.
- Writer open, `connections.ts:87-121`: `migrateWriterDatabase` → `migrate()`
  (`migration.ts:846-863`): `probeStore`, `BEGIN IMMEDIATE`, 20 steps
  (`MIGRATION_STEPS`, `:823-844`; DDL `IF NOT EXISTS`, `PRAGMA table_info`,
  marker reads), `PRAGMA user_version = 5`, `COMMIT`. 35 writer call sites,
  including per-minute imports.
- Importers re-run part of it after the open already did:
  `migrateWorkFactSchema(db)` at `packages/usage-store/src/work-fact-store.ts:659`,
  `:751`, `:907` (acknowledged at `migration.ts:453-455`).
- Store identity helpers: `inspectPrivateStoreForConfirmation`
  (`packages/usage-store/src/private-storage.ts:38`) returns device and inode.
- Boundary: plan 133 edits the comment at `connections.ts:96-97`; plan 145
  (ARCH-09) will replace per-function connections with a unit of work and
  must keep this memo's guarantee. This packet changes only the two open
  functions and the three importer calls.

### F — Scope

In scope: `packages/usage-store/src/connections.ts`,
`packages/usage-store/src/work-fact-store.ts` (three call removals),
`packages/usage-store/src/connections.test.ts`. Out of scope: `migration.ts`
steps and their SQL, `served-revision.ts`.

### F — Steps

**F0. Measure.** Probe on a disposable migrated store (with a published
10,000-row revision): median time of (a) a reader open + close, (b) the same
without `assertUsageLocalMachineSchema`/`assertServedReportSchema` (copy the
open sequence into the probe), (c) a writer open + close, (d) `migrate()` on
an already migrated store.
Threshold: continue only if (a − b) ≥ 2 ms or (d) ≥ 3 ms.

**F1. Memo for readers.** Inside `connections.ts`, keep a process-local
`Set` of validated keys `${canonicalPath}\0${device}\0${inode}\0${userVersion}\0${schemaVersion}`
(device/inode from the identity already inspected at `:162`;
`PRAGMA schema_version` read after `user_version`). Skip the two assertion
calls when the key is present; add it only after both pass.

**F2. Memo for the writer.** Same idea for `migrateWriterDatabase`: before
`migrate`, read `user_version` and `schema_version`; if the key was recorded
by a successful migration in this process, skip `migrate` and return
`false`; otherwise migrate, then record the key read **after** the commit.
Keep failure typing (`migrationFailureReason`) unchanged. Bound both sets
(for example 64 entries, oldest evicted): tests create many temporary stores.

**F3. Remove the three importer re-runs** of `migrateWorkFactSchema` in
`work-fact-store.ts` and the import, since every importer opens through
`withUsageStoreWriter`. If any caller reaches those functions with a
connection not opened by `withUsageStoreWriter`, STOP.

**F4. Re-measure** with the F0 probe.

### F — Tests (`connections.test.ts`, model after its existing open tests)

- F-T1: two reader opens of an unchanged valid store both succeed.
- F-T2: after a first valid reader open, another connection drops
  `idx_served_report_rows_facets`; the next reader open fails with reason
  `corrupt` (the cookie changed, validation ran again).
- F-T3: after a writer open, another connection drops an index the migration
  creates (for example `idx_usage_rows_fleet`); the next writer open recreates it.
- F-T4: the store file is replaced at the same path by a schema-4 store; the
  next reader open fails `schema-too-old` and the next writer open migrates it.
- Existing `migration.test.ts`, `migration-outcomes.test.ts` and the
  work-fact store tests stay green unchanged.

### F — Done criteria

- [ ] F0/F4 numbers recorded; threshold met at F0.
- [ ] F-T1..F-T4 pass; `rg -n "migrateWorkFactSchema\\(db\\)" packages/usage-store/src/work-fact-store.ts` → no match.
- [ ] `cd packages/usage-store && bun test` → all pass; `bun run verify` → exit 0.

---

## Findings re-checked and dropped

- PERF-04 "batch per-pull-request `gh` calls" (second half of the audit fix
  sketch): dropped from this plan. The wake fix removes the burst frequency;
  batching changes the GitHub read path
  (`packages/local-collectors/src/github-pull-requests.ts:632-640`, two
  sequential processes per pull request) and is only worth planning if the
  operator log check in D0 still shows long single-worker holds at cadence.
- PERF-06 "four copies of the function": not a performance finding; owned by
  plan 144 (DEBT-04). This plan replaces only the hot copy.
- PERF-02 audit claim "every list page parses each row two to three times":
  not re-measurable without EXPLAIN on data; reframed as C0's threshold.

## STOP conditions

- Any need to edit `servedReportSchemaSql`, `USAGE_STORE_SCHEMA_VERSION`,
  `SERVED_REPORT_PROJECTION_SCHEMA_VERSION` or the oRPC contract.
- A parity test of packet A or B needs a changed expected value (not a query
  count) to pass.
- Packet A: a row with non-null `active_time` can have null local time cells;
  or the Sessions projection does not carry the Overview's Campaign keys, so
  the batch helper cannot produce their display rows.
- Packet C: neither the row-value `IN` nor the join form uses the index; or
  publication insert grows by more than 10 %.
- Packet E: any golden vector differs.
- Packet F: a test shows a stale memo (a schema change not followed by
  re-validation), or an importer reaches `migrateWorkFactSchema` outside
  `withUsageStoreWriter`.
- Any probe or test would open a store under `~/.config/ai-usage` or another
  real store.
- A file would cross 1,000 lines or need a new `legacy, plan 127` suppression.

## Maintenance notes

- After A, the 50,001-row ceiling is no longer reached by the Overview; the
  JS reference projection serves only demo, e2e and tests. A new Overview
  field must get an SQL reader and a parity test, not a JS-only branch.
- After B, chronology still reads two JSON fields per member. Stored
  chronology belongs with the served column change of Operator decision 1.
- C's indexes follow the exact `json_extract` spelling; a reworded predicate
  silently loses the index. C-T1 is the guard.
- D's memory is per process: an engine restart wakes the producers once, as
  before.
- E: plan 144 routes the three other copies to `fnv1a64.ts`; if a future hash
  input changes, the golden vectors must change in the same commit with a
  stated reason (row ids are user-visible in URLs).
- F's memo is the "migrate once" half of plan 145's store unit of work (ARCH-09);
  145 must keep F-T2..F-T4 passing.
- Reviewers: check that every changed SQL-count assertion is named in its
  commit body, and that no packet touched the served schema.

## Execution notes

### 2026-12-06 — packets E, F, D and B done; A rejected (measured); C waiting

Executed on the branch `plan-143-report-read-performance` (one branch for the
wave, not the per-packet branches named under "Packet status"). Measurements
were taken on disposable synthetic stores, median of 5 after one warm-up,
before and after interleaved, under machine load.

- **Packet A: REJECTED (measured) at A0.** At 10,000 rows the basic call
  (`includeAdvanced: false`, the SQL path) took 307–335 ms and the advanced
  call (`includeAdvanced: true`, the JS path) 174–191 ms: advanced/basic ratio
  0.54–0.57. At 50,000 rows: 2,016 ms basic, 880 ms advanced (ratio 0.44). The
  threshold (advanced at least 1.5× basic and at least 50 ms more) fails: the
  advanced call is the faster one, so nothing was built. A per-statement
  profile of the SQL path at 10,000 rows puts its time in the existing
  aggregates the JS path does not run (Overview item selection, timeline,
  range reads, executive dimensions, day buckets, summary).
- **Packet B: done, below its B3 target, kept as B3 allows.** `materialize`
  went from 17.1–18.1 ms to 14.5–15.0 ms (about −15 %, against the 50 %
  target); the page from 17.9–19.1 ms to 15.2–15.8 ms. SQLite still parses
  each member's JSON for the extracted fields. Operator decision 1 was raised
  for the record; the operator's answer is the default, so no column was added.
- **Packet C: not started.** It waits for plan 137 packet A.
- Packets E and F met their thresholds; their measurements are in their commit
  bodies. Packet D met its D0 threshold, which is a reproduction test, not a
  number.

### 2026-12-07 — packet C stopped at the measured variant (operator decision 1, option (a))

Packet C ran after plan 137 packet A (#147) and is not merged. The figures come from disposable synthetic stores, measured on a
branch that was not published.

- **Before the indexes**: at 10,000 served rows, the Work session evidence read took 132 ms and the attention join
  69 ms, so packet C's step C0 threshold to continue was met.
- **With the two expression indexes**: the evidence read took 25–33 ms and the join about 1 ms.
- **Publication cost**: what the indexes add to the publication's insert step is not demonstrably within the packet's
  10 % limit, in measurements dominated by noise.
- **Without the indexes**, the query form the indexes need took 8.7 s on short rows for the same evidence read (an
  unmigrated store, or one after the documented undo), so a reader would have to choose between two query shapes.
- An expression index makes SQLite refuse a write of malformed JSON, which two existing tests outside the packet's
  write scope do on purpose.
- Decision: operator decision 1 applies, and the operator answered option (a) on 2026-12-07: stop at the measured
  variant and record the numbers. No index, column or store schema change is merged.
