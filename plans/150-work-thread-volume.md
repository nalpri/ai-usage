# Plan 150: Give a Work thread its volume of work

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. Step 1 is an operator decision gate: after Step 0, stop, report
> the Step 0 table and wait for the operator's answers before writing any
> production code. If anything in "STOP conditions" occurs, stop and report;
> do not improvise. When done, update the status row for this plan in
> `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat bd020477..HEAD -- packages/usage-store/src/work-thread-session-evidence.ts packages/usage-store/src/work-thread-store.test.ts packages/report-core/src/work-thread-view.ts packages/report-data/src/work-thread-read.ts packages/report-data/src/work-thread-assembly.ts packages/report-data/src/work-thread-read.test.ts packages/web-contract/src/work-threads.ts packages/web-contract/src/work-threads.test.ts apps/web/src/server/work-threads-e2e-fixture.server.ts apps/web/src/lib/features/work/threads/ apps/web/e2e/work-threads.spec.ts`
> Plan 137 is expected to have changed several of these files (it reshapes the
> Work read). If any changed, re-locate every symbol named below by name and
> compare the "Current state" excerpts with the live code. A named symbol that
> no longer exists, or a session read that no longer goes through one evidence
> query, is a STOP.

## Status

- **Priority**: P3
- **Effort**: M (Step 0: S; slice: M)
- **Risk**: LOW–MED (read-only, no schema change; the risk is a misleading
  figure, which the coverage rules below exist to prevent)
- **Depends on**: plan 137 (same Work read files; land after it). Soft: plan
  134 (one rule for unknown cost; reuse its helper if it has landed), plan 129
  (stored Claude rows no longer overwritten by zero-token rows; the volume is
  only as faithful as the store).
- **Category**: direction (design and first slice)
- **Planned at**: commit `bd020477`, 2026-12-03
- **Origin**: two-pass audit of 2026-12-03 (read-only, main at bd020477)

## Why this matters

The Work view (`/work`) tracks durable tasks across sessions, branches, pull
requests and Jira issues, but a task shows only "N linked sessions · M
delegated" and per-session recorded durations. It never shows how much work
the task took. The product thesis (ADR 0015) is that the API value is a
legibility proxy for work volume; the Work view and that thesis never meet.
Every number needed is already a plain column of the served Session rows that
the Work read joins today. This plan verifies that the data is faithful per
harness, asks the operator what to show, and ships the smallest honest slice:
one API-value figure per task, a lower bound whenever any part of the task's
usage is unmeasured, and never additive across tasks.

## Findings covered

| Label | Statement | Resolved by | Audit verification / what this plan confirmed |
|---|---|---|---|
| DIR-02 | A Work thread carries session counts and durations, no tokens and no API value, although the rows it joins carry them | Step 0 (fidelity), Step 1 (decision), Steps 2–7 (slice) | Audit: re-read. Confirmed at `bd020477`, with one correction: the join to extend is `work-thread-session-evidence.ts`, not `work-session-join.ts` (see "Findings re-checked and dropped") |

## Current state

### Files and their roles

- `packages/usage-store/src/work-thread-session-evidence.ts` — the only
  session read of the Work thread view. `queryWorkThreadSessionEvidence`
  (`:632-680`) resolves each linked session (and branch-derived session) to its
  served row in the current revision, plus its direct children, in one read
  transaction. Called from `packages/report-data/src/work-thread-read.ts:1069`,
  `:1116`, `:1188`.
- `packages/report-core/src/work-thread-view.ts` — Work view read model types
  (`WorkThreadRow` `:141-167`, `WorkThreadEpisode` `:231-262`), bounds.
- `packages/report-data/src/work-thread-read.ts` — at `bd020477` it assembles
  rows and episodes from the evidence (`readRow` `:684-922`, `sessionCountsOf`
  `:362-380`), 1,234 lines under a `legacy, plan 127` file-size suppression.
  **Plan 137 lands first** and moves the pure half (`episodesOf`, `readRow`
  and their helpers, `sessionCountsOf` among them) unchanged into a new
  `packages/report-data/src/work-thread-assembly.ts`, exported as
  `assembleWorkThreadRows(scopes, facts, now)`; `work-thread-read.ts` keeps the
  gathering half and re-exports the assembly. This plan's row change targets
  `work-thread-assembly.ts`. If plan 137 has not landed, the same functions are
  still in `work-thread-read.ts`: STOP and ask the orchestrator rather than
  editing the oversized file.
- `packages/web-contract/src/work-threads.ts` — valibot `strictObject` wire
  schemas (`workThreadRowSchema` `:140-166`).
- `apps/web/src/lib/features/work/threads/work-thread-list.svelte` (`:340-349`)
  and `work-thread-detail.svelte` (`:694-699`) — render the session count line.
- `apps/web/src/server/work-threads-e2e-fixture.server.ts` — synthetic Work
  store for the default e2e suite and demo. At `bd020477` it builds
  `WorkThreadRow` objects itself (`toRow`, around `:935`); after plan 137 it
  seeds evidence records and calls the production assembly, so new evidence
  fields must be seeded here.

### The evidence query reads the served row but selects no volume

```ts
// packages/usage-store/src/work-thread-session-evidence.ts:141-154
const EVIDENCE_MEMBER_DETAILS = `
  CASE WHEN json_type(metadata.source_row_json, '$.source.delegatedSessions') IS NULL
  ...
  CASE WHEN json_type(metadata.source_row_json, '$.durationMs') IN ('integer', 'real')
    THEN json_extract(metadata.source_row_json, '$.durationMs') END AS duration_ms,
  json_extract(metadata.source_row_json, '$.sessionLabel') AS title,
  json_extract(metadata.source_row_json, '$.titleSource') AS title_source`;
```

`metadata` is `served_report_rows` joined by ordinal: an inner join for roots
(`:298-300`), a `LEFT JOIN` for children (`:401-403`). Both queries end with
`SELECT ranked.*, ${EVIDENCE_MEMBER_DETAILS}`, so adding columns to
`EVIDENCE_MEMBER_DETAILS` reaches both.

The served row already holds the volume as plain columns:

```sql
-- packages/usage-store/src/served-revision.ts:173-195 (excerpt)
    cost_approx REAL NOT NULL,
    cost_known INTEGER NOT NULL CHECK (cost_known IN (0, 1)),
    ...
    fresh_tokens REAL NOT NULL,
    unpriced_fresh_tokens REAL NOT NULL,
    ...
    token_total REAL NOT NULL,
    ...
    usage_unavailable INTEGER NOT NULL CHECK (usage_unavailable IN (0, 1)),
```

`sort_partial INTEGER NOT NULL` (`:170`) holds `row.partial ? 1 : 0` (see
`sortValueForSessionColumn`, `packages/report-core/src/session-query.ts:1124`,
`case 'partial'` at `:1172-1173`).
`unpriced_fresh_tokens` is written as
`usageRowApiPriceMeasurement(sourceRow).unpricedFreshTokens`
(`served-revision.ts:497`); `cost_approx` is `row.costApprox` (`:492`).

### What the evidence can and cannot resolve

- A linked session resolves only when exactly one served row matches
  `(machine, harness, sourceSessionId)`; zero or two matches set
  `truncated = true` and drop the session (`:562-567`).
- A Claude Desktop session known only from the Desktop registry (no served
  row) becomes a session with `rowId: null`, `durationMs: null` (`:535-561`).
  It has no usage at all.
- Children are the direct children only (`parent_session_id = session_id`,
  `:381`), plus Desktop-spawned and attested Codex delegations; at most
  `WORK_THREAD_VIEW_BOUNDS.maxEpisodeChildren` (20) per root, overflow sets
  `truncated` (`:569-571`). A child with no served row (`ordinal === null`) or
  an ambiguous identity sets `truncated` (`:573-575`). Grandchildren are not
  read and nothing flags their absence.
- Branch-derived sessions are bounded by `MAX_BRANCH_SESSIONS_PER_TASK = 60`
  (`packages/usage-store/src/work-thread-branches.ts:39`) and scoped to the
  task's machine; explicitly linked sessions resolve on the machine their link
  names, so sessions of an imported machine resolve if they are in the served
  revision.
- Two harness shapes store zero tokens with a flag:
  `packages/local-collectors/src/collectors/claude.ts:905-933` (session found
  in prompt history only: `tokens: { in: 0, out: 0, cr: 0, cw: 0 }`,
  `usageUnavailable: true`) and `collectors/cursor.ts:530`
  (`usageUnavailable: true`); Cursor also emits `partial: true` rows
  (`cursor.ts:495`). Summing their zeros without counting them would present
  missing usage as zero work.
- A third shape stores zero tokens with the same flag but is **not** missing
  usage: a Codex fork child whose usage its root already owns
  (`isCodexUsageOwnedByRoot`, `packages/local-machine/src/internal/codex-history.ts:2174-2187`).
  The collector writes it with zero tokens, `costApprox: 0`, `costKnown: true`,
  no `modelSegments` and `usageUnavailable: true`
  (`packages/local-collectors/src/codex-history.ts:1360`, `:1371`, `:1377-1389`).
  The same flag is also set for a Codex session with no token usage at all
  (`usageUnavailable: usageOwnedByRoot || !session.hasTokenUsage`, `:1389`).
  The served row carries no explicit "owned by root" marker; Step 0 decides
  how the two are told apart.
- Codex classifier (guardian) sessions join their root's campaign through
  `source.rootSourceSessionId` without a `parentSourceSessionId`
  (`packages/local-collectors/src/codex-history.ts:1334-1335`,
  `:1357`), so the evidence children query (`parent_session_id = session_id`,
  `:381`) never reads them, and the Work view neither shows nor counts them.
- A campaign key comes from `source.rootSourceSessionId`, falling back to the
  row's own id (`sessionCampaignIdentityForRow`,
  `packages/report-core/src/session-query.ts:1219-1228`). That root is derived
  from the parent chain only by `normalizeSessionLineage`, called by
  `packages/report-data/src/report-assembly.ts:96`; a test that publishes rows
  directly must set `rootSourceSessionId` itself.

### A session can belong to several tasks

```sql
-- packages/usage-store/src/work-thread-schema.ts:53-54
  CREATE UNIQUE INDEX IF NOT EXISTS idx_work_thread_active_link
    ON work_thread_links(thread_id, kind, link_key) WHERE detached_at IS NULL;
```

Uniqueness is per thread. The same session can be linked to two tasks, and a
branch-derived session can also be linked elsewhere. Per-task volumes are
therefore not additive.

### The row already has a coverage precedent

```ts
// packages/report-data/src/work-thread-read.ts:709-721 (excerpt)
  const nativeRequestCoverage =
    evidence.truncated ||
    omitted ||
    allRequests.length > nativeRequests.length ||
    nativeSessions.some( ... )
      ? 'partial'
      : 'complete';
```

and the counts are computed over the resolved episode tree:

```ts
// packages/report-data/src/work-thread-read.ts:362-380 (excerpt)
const sessionCountsOf = (episodes, links, delegatedKeys) => {
  ...
  const sessionCount = [...resolved].filter((key) => linked.has(key) && !delegatedKeys.has(key)).length;
  return { sessionCount, delegatedSessionCount: resolved.size - sessionCount };
};
```

### The canonical API-value aggregation

ADR 0018 (`docs/adr/0018-one-canonical-number-per-concept.md`): "Each
measurable concept has exactly one canonical aggregation, defined once in
`report-core` ... A new surface may not derive its own sum, share, or
duration; it consumes the canonical query result." The canonical API-value
aggregate is `ApiPriceMeasurement`:

```ts
// packages/report-core/src/provenance.ts:101-117 (excerpt)
export const combineApiPriceMeasurements = (measurements: Iterable<ApiPriceMeasurement>): ApiPriceMeasurement => {
  ...
    knownCost += parsed.knownCost;
    partiallyMeasured ||= parsed.state === 'partially measured';
    unpricedFreshTokens += parsed.unpricedFreshTokens;
```

The SQLite engine builds the same aggregate from the same served columns:

```ts
// packages/usage-store/src/focused-report-query-sqlite.ts:189-198
const priceMeasurementFromSql = (knownCost, partialPriceRows, unpricedFreshTokens) =>
  apiPriceMeasurement({ costKnown: partialPriceRows === 0, freshTokens: unpricedFreshTokens, knownCost });
```

with `SUM(cost_approx)` as the known cost and `cost_known = 0` rows counted as
partial (`:267-270`). A per-session measurement built with
`apiPriceMeasurement({ costKnown: cost_known === 1, freshTokens:
unpriced_fresh_tokens, knownCost: cost_approx })` and combined with
`combineApiPriceMeasurements` is that same aggregation, row-wise.

Precedent for summing a group of Session rows with a completeness flag:
`packages/report-core/src/campaign-map.ts:373-375` (`tokenTotal` summed,
`usageComplete` false when members were omitted or any row is `partial` or
`usageUnavailable`).

### Presentation helpers that already exist

- `aggregateApiValuePresentation(measurement)` in
  `apps/web/src/lib/foundation/presentation/report-value.ts:49-62` renders an
  `ApiPriceMeasurement` as `$x`, `≥ $x` or `—` with its hint text.
- `ProvenanceMarker` from `@ai-usage/design-system/svelte` (used in
  `apps/web/src/lib/features/sessions/table/session-cell.svelte:86` and
  `apps/web/src/lib/features/work/attention/work-attention-detail.svelte:348`)
  is the per-metric provenance affordance.
- `apps/web/src/lib/features/work/work-thread-model.ts` is 1,956 lines under a
  `legacy, plan 127` suppression: do not add to it.

### Binding vocabulary and rules (inlined)

- `CONTEXT.md` **Work thread**: "The Work view calls it a task". UI copy says
  "task"; code keeps `WorkThread*` names.
- `CONTEXT.md` **Cost approximation** _Avoid_: "bill, invoice, actual spend".
  ADR 0015: "Copy says 'API value', never 'cost', 'spend', or 'savings' ...
  the value presents as a lower bound where provenance is incomplete."
- ADR 0016: "data limitations are carried per metric, at the surface where the
  metric appears — never as one global 'data quality' flag; partial aggregates
  present as explicit lower bounds."
- ADR 0017: absence is a gap, not a category: an unmeasured session is never
  shown as `$0`.
- ADR 0063: "Sessions a linked session delegated nest under it and count as
  sessions of the thread, never as separate threads." The volume includes them.
- ADR 0050: Work facts stay outside the served revision. This plan only reads
  the served revision from the Work side; it adds nothing to it.
- ADR 0092: ranking uses known facts; the volume must not enter ranking,
  sorting or "ready to close".
- `CONTEXT.md` retired vocabulary lists **Work episode**: do not use
  "episode" in new UI copy or docs (the existing `WorkThreadEpisode` type name
  stays).
- Two planes (ADR 0009): the read goes through the existing `query_only`
  reader; no writer, no control-plane change. Contract-first boundary (ADR
  0076): the browser reads the new field through the oRPC contract only.

## Commands you will need

| Purpose | Command (from the repository root unless noted) | Expected on success |
|---|---|---|
| Usage-store single file | `cd packages/usage-store && bun test src/work-thread-store.test.ts` | all pass |
| Report-core single file | `cd packages/report-core && bun test src/work-thread-view.test.ts` | all pass |
| Report-data single file | `cd packages/report-data && bun test src/work-thread-read.test.ts` | all pass |
| Web-contract single file | `cd packages/web-contract && bun test src/work-threads.test.ts` | all pass |
| Web unit/SSR files | `cd apps/web && bun --filter @ai-usage/design-system build && bun run dev:prepare && bun test src/lib/features/work/threads` | all pass |
| Work e2e (default suite, synthetic store) | `cd apps/web && bun --filter @ai-usage/design-system build && bun run dev:prepare && bun --bun playwright test e2e/work-threads.spec.ts` | all pass, axe included |
| Format and autofix | `bun x ultracite fix` | exit 0 |
| Fast checks | `bun run check` | exit 0 |
| Lint | `bun run lint` | exit 0 |
| Typecheck | `bun run typecheck` | exit 0 |
| Broad gate | `bun run verify` | exit 0 |

Notes: run gates from the main checkout or a worktree outside `.claude/`
(inside `.claude/worktrees/*`, `bun run check` inspects 0 files and passes
until plan 140 lands). The e2e stack uses fixed ports shared by all worktrees:
do not run two e2e suites at once. Agent shells may lack `node`; the repository
expects Bun.

## Scope

**In scope** (the only files you may modify):

- `packages/usage-store/src/work-thread-session-evidence.ts`
- `packages/usage-store/src/work-thread-store.test.ts` (fixture columns + tests)
- `packages/report-core/src/work-thread-view.ts`
- `packages/report-core/src/work-thread-view.test.ts` (create if absent)
- `packages/report-data/src/work-thread-assembly.ts` (created by plan 137; Step 4)
- `packages/report-data/src/work-thread-assembly.test.ts` (created by plan 137)
- `packages/report-data/src/work-thread-read.test.ts`
- Test files that build typed `WorkThreadRow` literals, **only to add the new
  `volume` field to their fixtures** (no assertion changes):
  `packages/report-core/src/work-thread-situation.test.ts`,
  `apps/web/src/server/work-threads.server.test.ts`,
  `apps/web/src/lib/features/work/work-thread-model.test.ts`,
  `apps/web/src/lib/features/work/disk/work-disk-model.test.ts`,
  `apps/web/src/lib/features/work/disk/work-disk.ssr.test.ts`,
  `apps/web/src/lib/features/work/timeline/work-timeline-model.test.ts`,
  `apps/web/src/lib/features/work/timeline/work-timeline-load.test.ts`.
  Find any others with `rg -ln "delegatedSessionCount" packages apps --glob '*.test.ts'`
  and treat them the same way; if one needs more than the added field, STOP.
- `packages/web-contract/src/work-threads.ts`, `packages/web-contract/src/work-threads.test.ts`
- `apps/web/src/server/work-threads-e2e-fixture.server.ts`
- `apps/web/src/lib/features/work/threads/work-thread-volume.ts` (create)
- `apps/web/src/lib/features/work/threads/work-thread-volume.test.ts` (create)
- `apps/web/src/lib/features/work/threads/work-thread-list.svelte`
- `apps/web/src/lib/features/work/threads/work-thread-detail.svelte`
- `apps/web/src/lib/features/work/threads/work-threads.ssr.test.ts`
- `apps/web/e2e/work-threads.spec.ts`
- `docs/adr/<next free number>-work-thread-volume-is-read-not-stored.md` (create)
- `docs/adr/README.md` (index row), the header line of
  `docs/adr/0063-durable-work-threads-and-personal-follow-up.md` ("Amended
  by"), `CONTEXT.md` (one sentence under **Work thread**)

**Out of scope** (do not touch):

- `served_report_rows` and any store schema or migration: every column needed
  exists; a schema change would bring `docs/local-store-upgrade.md` duties for
  no gain.
- `packages/usage-store/src/work-session-join.ts` (`queryRecentServedHarnessSessions`,
  `MEMBERS_SQL`): it feeds the Work attention board (`/work/sessions`, called
  from `packages/report-data/src/work-attention-read.ts:1514`), not tasks.
- `apps/web/src/lib/features/work/work-thread-model.ts`: over the file-size cap.
- Timeline, Disk and Pilot lenses, the session cascade, episode rows: deferred.
- MCP `work.context` and the CLI: plan 151 owns harness-side Work reads.
- Ranking, sorting, filters, "ready to close" (`work-thread-situation.ts`).
- The restructuring of the Work read and the e2e fixture: plan 137.

## Git workflow

- Branch: `feat/work-thread-volume`.
- Commits, conventional style as in the log, for example
  `feat(work): read each linked session's volume from its served row`,
  `feat(work): show a task's API value as a lower bound when usage is unmeasured`,
  `docs(adr): record that a task's volume is read, not stored`.
- Stage explicit paths only (never `git add -A`). Do not commit unless the
  operator asked; do not push; no PR; no AI or agent attribution anywhere.

## Steps

### Step 0: Verify data availability and fidelity per harness (synthetic only)

Goal: prove, through the real publication path, that every value the slice
will read is present and faithful on the served row, per harness shape, and
record what the evidence query does not reach. No production code changes.

Add a `describe('Work thread volume evidence (characterization)', ...)` block
to `packages/report-data/src/work-thread-read.test.ts`, reusing its helpers
`session(...)` (`:77`), `publish(...)`, `create(...)` (`:70`) and
`sessionLink(...)` (`:174`). Publish one served revision with these rows
(all synthetic):

1. Claude, priced: `harness: 'Claude'`, `source.harnessKey: 'claude'`,
   non-zero `tokIn/tokOut/tokCr/tokCw`, `costApprox > 0`, `costKnown: true`.
2. Claude, prompt-history only: shaped like `claude.ts:905-933`
   (`usageUnavailable: true`, zero tokens, `model: 'usage unavailable'`).
3. Codex, unpriced model: `costKnown: false`, `costApprox: 0`, non-zero fresh
   tokens, with a `modelSegments` entry for an unpriced model so
   `unpriced_fresh_tokens > 0`.
4. Codex child of row 3 (`source.parentSourceSessionId` = row 3's id) and a
   Codex grandchild (parent = the child). The `publish` helper calls
   `publishServedReportRevision` directly and skips `normalizeSessionLineage`,
   and `session(...)` defaults `rootSourceSessionId` to the row's own id, so
   set `source.rootSourceSessionId` = row 3's id on every Codex row below
   explicitly; otherwise each row is its own campaign.
5. Cursor partial: `harness: 'Cursor'`, `partial: true`, non-zero tokens.
6. OpenCode, priced.
7. Codex fork child whose usage the root owns, shaped like
   `codex-history.ts:1366-1389` with `usageOwnedByRoot` true: parent and root
   = row 3, zero tokens, `costApprox: 0`, `costKnown: true`, no
   `modelSegments`, `usageUnavailable: true`.
8. Codex child with no token usage at all (`!hasTokenUsage`): parent and root
   = row 3, zero tokens, `usageUnavailable: true`, with whatever
   `modelSegments` the collector would emit for such a session (read
   `codexModelSegments`, `packages/local-machine/src/internal/codex-history.ts:2079`,
   to shape it faithfully).
9. Codex classifier (guardian): `origin: 'classifier'`, root = row 3, **no**
   `parentSourceSessionId` (`codex-history.ts:1334-1335`).

Also import one Claude Desktop registry session with no served row (copy the
`importClaudeDesktopSessions` usage at `:444-452`).

Create one task linking rows 1, 2, 3, 5, 6 and the Desktop-only session. Then:

- Open the store read-only (`new Database(dbPath, { readonly: true })`) and
  read, for each row, `cost_approx, cost_known, unpriced_fresh_tokens,
  fresh_tokens, token_total, usage_unavailable, sort_partial,
  campaign_key, campaign_root, campaign_total_count`. Assert:
  - `cost_approx` equals `usageRowApiPriceMeasurement(row).knownCost` for the
    published source row, and `cost_known === 1` exactly when
    `usageRowApiPriceMeasurement(row).state !== 'partially measured'`;
  - `unpriced_fresh_tokens > 0` only on row 3;
  - `usage_unavailable === 1` on row 2 with `token_total === 0`;
  - `sort_partial === 1` on row 5 only;
  - row 3 is `campaign_root = 1` with `campaign_total_count = 6` (rows 3, 4
    child, 4 grandchild, 7, 8, 9);
  - **discriminator**: read `json_type(source_row_json, '$.modelSegments')`
    and `model_key` on rows 7 and 8 and record whether anything on the served
    row tells a root-owned fork (row 7) from a session with no usage (row 8).
- Call `queryWorkThreadSessionEvidence({ dbPath, machineId: MACHINE, links })`
  and assert: the Desktop-only session has `member.rowId === null`; the child
  of row 3, row 7 and row 8 are present; the grandchild and the classifier
  (row 9) are absent (current behaviour, recorded so Step 4's campaign check
  has a failing case and a case it must ignore).

Report to the operator a table: harness shape × {API value known, unpriced
tokens, usage unavailable, partial, reached by the evidence}, plus the
discriminator result. This table is the input of Step 1.

**Verify**: `cd packages/report-data && bun test src/work-thread-read.test.ts`
→ all pass, including the new block.

Optional, operator-run only (the executor never opens real data): the operator
may check legibility on real numbers. First make a copy of the usage store
following `docs/local-store-upgrade.md` § Backup (`VACUUM INTO`, owner-only
`0600`), or with plan 133's backup command if it has landed. Then save this
script outside the repository, for example as `volume-check.ts` in a private
scratch directory, and run `bun volume-check.ts <path-to-copy>`:

```ts
import { Database } from 'bun:sqlite';

const db = new Database(process.argv[2] ?? '', { readonly: true });
db.exec('PRAGMA query_only = ON');
const rows = db
  .query(`
    WITH cur AS (SELECT revision FROM served_report_current WHERE singleton = 1),
    served AS MATERIALIZED (
      SELECT r.machine_id, r.campaign_root, r.campaign_total_count, r.cost_approx, r.cost_known,
        r.fresh_tokens, r.usage_unavailable, r.sort_partial,
        json_extract(r.source_row_json, '$.source.harnessKey') AS harness,
        json_extract(r.source_row_json, '$.source.sourceSessionId') AS session_id,
        json_extract(r.source_row_json, '$.source.parentSourceSessionId') AS parent_id
      FROM served_report_rows r JOIN cur USING (revision)
    ),
    linked AS (
      SELECT l.thread_id, s.* FROM work_thread_links l
      LEFT JOIN served s ON l.link_key = 'session:' || s.machine_id || '/' || s.harness || '/' || s.session_id
      WHERE l.kind = 'session' AND l.detached_at IS NULL
    )
    SELECT substr(thread_id, 1, 8) AS task, COUNT(*) AS linked, COUNT(session_id) AS resolved,
      SUM((SELECT COUNT(*) FROM served c WHERE c.machine_id = linked.machine_id
        AND c.harness = linked.harness AND c.parent_id = linked.session_id)) AS direct_children,
      SUM(CASE WHEN campaign_root = 1 THEN campaign_total_count ELSE 0 END) AS campaign_members,
      ROUND(SUM(cost_approx), 2) AS api_value_linked_only, SUM(cost_known = 0) AS partially_priced,
      SUM(usage_unavailable) AS usage_unavailable, SUM(sort_partial) AS partial, SUM(fresh_tokens) AS fresh
    FROM linked GROUP BY thread_id ORDER BY api_value_linked_only DESC LIMIT 40`)
  .all();
console.table(rows);
```

It covers explicitly linked sessions only (no children, no branch-derived
sessions), so it under-states what the slice would show; `direct_children` far
above 20 per task, or `campaign_members` well above `resolved +
direct_children`, means the bounded evidence would mark many tasks partial
(see Operator decision D3). `campaign_members` includes classifier
(guardian) rows, which the slice ignores, so it over-states the shortfall on
Codex roots.

### Step 1: Operator decision gate (STOP here)

Stop and present the Step 0 table and the decisions in "Operator decisions"
below. Continue only with the operator's answers. If the operator answers D1
"do not build", record the verdict in the plan's status row as REJECTED with
the reason and stop: Step 0's characterization tests stay, since they pin
facts other plans (129, 151, 155) rely on.

### Step 2: Read each session's volume in the evidence query

In `packages/report-core/src/work-thread-view.ts`, add:

```ts
/** One linked session's usage as its served row carries it; `null` on the session when it has no served row. */
export interface WorkThreadSessionVolume {
  readonly apiValue: ApiPriceMeasurement;
  readonly freshTokens: number;
  readonly partial: boolean;
  readonly usageUnavailable: boolean;
  /**
   * The row has the shape of a Codex fork whose usage its root owns (Codex harness, usage
   * unavailable, cost known, a declared parent, plus the Step 0 discriminator if one exists).
   * Only a candidate: the assembly confirms it against a measured root in the same task.
   */
  readonly rootOwnedCandidate: boolean;
}
```

(`ApiPriceMeasurement` from `./provenance`.) No new package export: the file
is already exported as `@ai-usage/report-core/work-thread-view`.

In `packages/usage-store/src/work-thread-session-evidence.ts`:

1. Append to `EVIDENCE_MEMBER_DETAILS` the plain columns
   `metadata.cost_approx AS volume_cost_approx, metadata.cost_known AS volume_cost_known,
   metadata.unpriced_fresh_tokens AS volume_unpriced_fresh_tokens,
   metadata.fresh_tokens AS volume_fresh_tokens, metadata.usage_unavailable AS volume_usage_unavailable,
   metadata.sort_partial AS volume_partial`, plus whatever served field Step 0
   identified as the root-owned discriminator (none if Step 0 found none).
   Add `campaign_key` to the `members` CTE column list in `memberCte`
   (`:274-280`), and for `campaign_root = 1` rows a scalar
   `campaign_shown_members`: `(SELECT COUNT(*) FROM served_report_rows c
   WHERE c.revision = ? AND c.campaign_key = members.campaign_key AND
   (c.origin IS NULL OR c.origin <> 'classifier'))` (served by
   `idx_served_report_rows_campaign`). Classifier members are excluded because
   the Work view never reads them (they join a campaign through
   `rootSourceSessionId` only); including them would mark every Codex root
   with guardians partial.
2. Add to the evidence session entry type (`WorkThreadSessionEvidence['sessions'][number]`,
   `:93-117`) two siblings of `member` (do not touch `ServedHarnessSessionMember`;
   it belongs to the attention read): `readonly volume: WorkThreadSessionVolume | null;`
   and `readonly campaign: { readonly key: string; readonly root: boolean;
   readonly shownMembers: number | null } | null`, set on **every** entry that
   has a served row (`shownMembers` only on campaign roots), so the assembly
   can count evidence sessions per campaign key.
3. In `add()` (`:486-529`) build `volume` with a small pure parser
   `sessionVolumeOf(row, harness)`: `cost_approx` and `fresh_tokens` must be
   finite and `>= 0`; `unpriced_fresh_tokens` must be a non-negative **safe
   integer** (`parseApiPriceMeasurement` throws otherwise,
   `packages/report-core/src/provenance.ts:66-69`, and the column is `REAL`);
   the flags `0` or `1`. Then
   `apiValue = apiPriceMeasurement({ costKnown: cost_known === 1, freshTokens: unpriced_fresh_tokens, knownCost: cost_approx })`,
   wrapped so any throw also yields `null`. Any out-of-shape value returns
   `null` (the session is then counted as unmeasured, Step 3). Never let it
   throw out of the read: one bad row must not fail the Work read (the
   persisted-row re-validation pitfall; ADR 0075 widens reads).
   `rootOwnedCandidate` is `harness === 'codex' && usage_unavailable === 1 &&
   cost_known === 1 && parent declared` (and the Step 0 discriminator, if any).
4. The native Desktop-only entry (`:540-561`) gets `volume: null`,
   `campaign: null`.

Tests in `packages/usage-store/src/work-thread-store.test.ts`: the evidence
fixture creates a hand-made `served_report_rows` (`:414-415`) without these
columns. Add them to that `CREATE TABLE` with defaults (`cost_approx REAL
DEFAULT 0, cost_known INTEGER DEFAULT 1, unpriced_fresh_tokens REAL DEFAULT 0,
fresh_tokens REAL DEFAULT 0, usage_unavailable INTEGER DEFAULT 0, sort_partial
INTEGER DEFAULT 0, campaign_key TEXT`), then add tests modelled on "keeps
recorded active duration ... separate from session spans" (`:830-870`): a root
and child with set values return the expected `volume` and `campaign`; an
out-of-shape value (`-1`, `NULL` via `UPDATE`) returns `volume: null` and the
read still succeeds; `unpriced_fresh_tokens = 0.5` returns `volume: null` and
the read still succeeds; a classifier row in the root's campaign is not
counted in `shownMembers`; the Desktop-only session returns `volume: null`.

**Verify**: `cd packages/usage-store && bun test src/work-thread-store.test.ts`
→ all pass. `bun run typecheck` → exit 0.

### Step 3: One pure aggregation in report-core

In `packages/report-core/src/work-thread-view.ts`, add:

```ts
export interface WorkThreadVolume {
  /** Canonical API-value aggregate of the measured sessions (ADR 0018). */
  readonly apiValue: ApiPriceMeasurement;
  /** 'partial' when any session of the task is unmeasured, unread or bounded out. */
  readonly coverage: 'complete' | 'partial';
  readonly freshTokens: number;
  /** Sessions whose served row carried usage counters. */
  readonly measuredSessions: number;
  /** Codex forks whose usage is already counted in their measured root in this task. */
  readonly rootOwnedSessions: number;
  /** Counted sessions with no usage: no served row, usage unavailable, unreadable values. */
  readonly unmeasuredSessions: number;
}

export const workThreadVolumeOf = (input: {
  readonly sessions: readonly {
    readonly volume: WorkThreadSessionVolume | null;
    /** Set by the assembly: the candidate's campaign root is a measured session of this task. */
    readonly rootMeasuredInTask: boolean;
  }[];
  readonly incomplete: boolean;
}): WorkThreadVolume => { ... };
```

Rules (binding):

- `apiValue = combineApiPriceMeasurements(...)` over the sessions whose volume
  is non-null and not `usageUnavailable`; an empty set gives
  `apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 0 })`.
- `freshTokens` sums the same set.
- A session with `volume.rootOwnedCandidate && rootMeasuredInTask` counts in
  `rootOwnedSessions`, adds nothing to the sums (its usage is in the root's)
  and does **not** lower coverage. A candidate whose root is not a measured
  session of the task is unmeasured.
- Any other `null` volume or `usageUnavailable: true` counts in
  `unmeasuredSessions` and contributes nothing to the sums.
- A `partial: true` session counts in `measuredSessions` and in the sums (its
  counters are real but incomplete) and forces `coverage: 'partial'`.
- `coverage` is `'partial'` when `incomplete`, or `unmeasuredSessions > 0`, or
  any session is `partial`. The price state (`apiValue.state`) stays separate:
  it says "some tokens have no published price", which is a different gap.

Tests: `packages/report-core/src/work-thread-view.test.ts` (create; model on
`packages/report-core/src/campaign-label.test.ts` structure): all measured and
priced → `complete`, value equals `combineApiPriceMeasurements` of the parts;
one usage-unavailable session → `partial`, value excludes it, never `$0`
because of it; one `null` → `partial`; one partial Cursor-shaped session →
`partial`, value includes it; one unpriced session → `coverage: 'complete'`
with `apiValue.state === 'partially measured'`; `incomplete: true` alone →
`partial`; a root-owned candidate with `rootMeasuredInTask: true` →
`rootOwnedSessions: 1`, `coverage: 'complete'`, value unchanged; the same
candidate with `rootMeasuredInTask: false` → unmeasured, `partial`.

**Verify**: `cd packages/report-core && bun test src/work-thread-view.test.ts`
→ all pass.

### Step 4: Put the volume on the task row

1. `WorkThreadRow` (`work-thread-view.ts:141-167`) gains
   `readonly volume: WorkThreadVolume;` with a doc comment: "Usage of the
   sessions counted in `sessionCount` and `delegatedSessionCount`; not additive
   across tasks, since a session may be linked to several."
2. In `packages/report-data/src/work-thread-assembly.ts` (plan 137's home of
   `readRow`, called through `assembleWorkThreadRows`): compute the volume over
   exactly the session set that `sessionCountsOf` counts (the resolved episode
   keys), so the count and the volume describe the same sessions. Extend
   `sessionCountsOf` to return the resolved key set, look the sessions up with
   the existing `keyOf`, and call `workThreadVolumeOf`.
   - `rootMeasuredInTask` for a session: some evidence session of the same
     task has the same `campaign.key`, `campaign.root === true` and a non-null
     volume that is not `usageUnavailable`.
   - `incomplete` is `evidence.truncated || omitted || campaignShortfall`,
     where `campaignShortfall` is true when, for any evidence session with
     `campaign.root` and a non-null `shownMembers`, `shownMembers` exceeds the
     number of evidence sessions carrying that `campaign.key` (this catches the
     grandchildren Step 0 showed are not read; classifiers are already outside
     `shownMembers`).
   - Keep the file under 1,000 lines and every function under the complexity
     cap; if the helper does not fit, put it in `work-thread-view.ts` next to
     `workThreadVolumeOf`.
3. `work-thread-read.ts` needs no change beyond what the re-export already
   provides.

Tests in `packages/report-data/src/work-thread-read.test.ts`, in a new
`describe('Work thread volume', ...)` reusing the Step 0 publication:

- the detail row's `volume.apiValue` equals
  `combineApiPriceMeasurements` of `usageRowApiPriceMeasurement` over the
  measured source rows (canonical parity, ADR 0018);
- the Desktop-only and prompt-history sessions are in `unmeasuredSessions`,
  coverage `partial`;
- the grandchild makes coverage `partial` through the campaign shortfall;
- row 7 counts in `rootOwnedSessions`, not in `unmeasuredSessions`; row 8
  counts in `unmeasuredSessions` if Step 0 found a discriminator, otherwise it
  is indistinguishable from row 7 and the test records that residual (see
  Maintenance notes);
- a complete Codex family (a separate root with one priced child, root set
  explicitly, plus one classifier row) is `complete`: the classifier does not
  trigger the shortfall;
- a task linking only rows 1 and 6 is `complete`;
- a task whose only linked session has no served row (an unknown id) has
  `measuredSessions: 0`, `unmeasuredSessions: 0`, `coverage: 'partial'`;
- the same session linked to two tasks appears in both tasks' volume
  (non-additivity is intended), and `queryWorkThreadList` returns the same
  `volume` per row as `queryWorkThreadDetail`;
- a task with no linked session has `measuredSessions: 0`,
  `unmeasuredSessions: 0`, `coverage: 'complete'`.

Pure cases of the shortfall and `rootMeasuredInTask` rule also go in
`packages/report-data/src/work-thread-assembly.test.ts` (plan 137's records
fixture), so they run without SQLite.

**Verify**: `cd packages/report-data && bun test src/work-thread-read.test.ts src/work-thread-assembly.test.ts`
→ all pass.

### Step 5: Extend the wire contract and the synthetic store

1. `packages/web-contract/src/work-threads.ts`: add to `workThreadRowSchema`
   `volume: strictObject({ apiValue: <strict schema of ApiPriceMeasurement>,
   coverage: picklist(['complete', 'partial']), freshTokens: duration,
   measuredSessions: count, rootOwnedSessions: count, unmeasuredSessions: count })`. For `apiValue`, use
   the existing `frozenSchema` helper (`:57-68`) around a nullable-returning
   wrapper of `parseApiPriceMeasurement` from
   `@ai-usage/report-core/provenance`, so the domain parser stays the authority.
   `web-contract` may import `@ai-usage/report-core`
   (`tools/package-boundary-reviewed-rules.ts:180`); `bun run lint` must stay
   green. If plan 148 has already moved this file to Effect Schema, express the
   same shape in its convention instead.
2. Tests in `packages/web-contract/src/work-threads.test.ts`: a row with a
   valid volume parses; a row without `volume`, with an extra key inside it,
   with a negative `freshTokens`, or with an inconsistent measurement
   (`state: 'zero'`, `knownCost: 1`) is refused.
3. `apps/web/src/server/work-threads-e2e-fixture.server.ts`: after plan 137
   the fixture seeds `WorkThreadSessionEvidence` records and calls the
   production assembly, so give its seeded evidence sessions `volume` and
   `campaign` values (fictional) and let the assembly compute the row volume;
   do not write a row-level `volume` by hand. Seed at least one task with a
   `partial` coverage (one session with `volume: null`), one `complete` task,
   and one partial task whose measured subtotal is zero (for Step 6's `$0`
   rule). Fix the typed `WorkThreadRow` literals in the test files listed in
   Scope by adding the field only.

**Verify**: `cd packages/web-contract && bun test src/work-threads.test.ts` →
all pass; `bun run typecheck` → exit 0.

### Step 6: Show the figure (as decided in Step 1)

Default shape (apply the operator's D2/D4 answers if they differ):

1. Create `apps/web/src/lib/features/work/threads/work-thread-volume.ts`
   (new module: `work-thread-model.ts` is over the file-size cap). Export one
   function `workThreadVolumePresentation(volume: WorkThreadVolume)` returning
   `null` only when `measuredSessions === 0 && unmeasuredSessions === 0 &&
   coverage === 'complete'` (a task with no session: nothing to say),
   otherwise `{ label, facts }`. Label rules, in order (ADR 0017: unknown is
   never shown as zero):
   - `coverage === 'partial'` and `measuredSessions === 0`:
     `Usage not measured` (this includes a task whose only linked session
     could not be read: both counts are 0, coverage is partial).
   - `coverage === 'partial'` and `apiValue.knownCost === 0`: `—` (never
     `$0.00`, never `≥ $0.00`).
   - `coverage === 'partial'` and `knownCost > 0`: `≥ ` + the formatted value,
     once (if `aggregateApiValuePresentation` already returned a `≥` label for
     unpriced tokens, do not add a second one).
   - `coverage === 'complete'`: `aggregateApiValuePresentation(volume.apiValue).label`
     as is (it already renders `≥ $x` or `—` for unpriced tokens and `$x`
     otherwise; a complete, fully priced `$0.00` is a genuine zero).
   - `facts`: `ProvenanceMarkerFact[]` (from `@ai-usage/design-system/svelte`)
     naming each gap with its count: unmeasured sessions ("N sessions without
     local usage counters"), unread sessions (`coverage === 'partial'` not
     explained by unmeasured or partial sessions: "Some sessions of this task
     could not be read; the value is a lower bound"), unpriced tokens (reuse
     `aggregateApiPriceProvenance`). Severity `warning` for any lower bound.
     `rootOwnedSessions > 0` adds an `info` fact ("N Codex forks: usage
     counted in their root session"). If plan 134 has landed a shared
     unknown-value helper, use it instead.
2. `work-thread-list.svelte` (`:340-349`): append ` · <label> API value` to
   the existing meta line, followed by `<ProvenanceMarker facts={facts} />`
   when `facts` is non-empty. `work-thread-detail.svelte` (`:694-699`): the
   same after the session count. No total over the list or the page.
3. Tests:
   - `work-thread-volume.test.ts`: complete → `$x`, no facts; partial with
     value → `≥ $x` and a warning fact naming the unmeasured count; all
     unmeasured → `Usage not measured`; one zero-cost measured session plus
     one unmeasured session → `—` with a warning fact, never `$0.00`; only
     linked session unreadable (0/0, partial) → `Usage not measured`, not
     `null`; unpriced only → the existing partially measured wording, single
     `≥`; root-owned forks only add an info fact; no sessions and complete →
     `null`.
   - `work-threads.ssr.test.ts` (model on its existing row tests, `:234`): a
     rendered partial row contains `≥` and an accessible marker; a complete row
     does not.
   - `apps/web/e2e/work-threads.spec.ts`: on the synthetic store, the partial
     task's row shows the lower-bound value and its marker is reachable by
     keyboard; the existing axe check passes on the list and the detail.

**Verify**: the web unit/SSR command and the Work e2e command from the table →
all pass.

### Step 7: Record the decision

1. Create `docs/adr/<NNNN>-work-thread-volume-is-read-not-stored.md`, taking
   the next free number in `docs/adr/` at execution time (0093 is the last on
   main at planning time; do not reuse 0086–0088, which collide with an
   unmerged branch). Follow `docs/adr/README.md`'s format. Decision: a task's
   volume is read at request time from the current served revision through the
   canonical `ApiPriceMeasurement` aggregation; it covers the sessions the task
   counts (delegated included); it is a lower bound whenever a session is
   unmeasured, unread, bounded out or partial; it is not additive across tasks
   and no surface sums it; Codex forks whose usage their root owns are counted
   in the root; classifier (guardian) sessions, which the Work view does not
   show, are not included; it never enters ranking (ADR 0092) or the served
   revision (ADR 0050). Extends 0015, 0016, 0018, 0063.
2. Add its row to `docs/adr/README.md` and add the new number to the
   "Amended by" header line of
   `docs/adr/0063-durable-work-threads-and-personal-follow-up.md` (that header
   already lists 0078–0083 the same way). Both files are in scope for this
   one line each.
3. `CONTEXT.md`, **Work thread**: one sentence, "Its volume is the API value of
   the sessions it counts, read on request and shown as a lower bound when any
   of them is unmeasured; volumes of two tasks do not add up, since a Session
   may belong to both."

**Verify**: `bun run check` → exit 0; `git diff --stat` lists only in-scope
paths.

### Step 8: Gates

Run `bun x ultracite fix`, then `bun run verify`.

**Verify**: `bun run verify` → exit 0. Run the Work e2e command once more →
all pass.

## Operator decisions

**D1. Build the slice at all?** Options: (a) build as planned; (b) stop after
Step 0. Recommendation: (a). Every number is already collected and joined;
the slice adds no store, no query and no schema, and it is the first surface
where the product thesis meets the Work view. Choose (b) if the optional
real-store check shows most tasks would read "Usage not measured" or `≥` on
nearly every row (then the figure informs nothing until plans 129/146 improve
collection).

**D2. Which figures?** Options: (a) API value only, with its coverage marker;
(b) API value plus fresh tokens; (c) fresh tokens only. Recommendation: (a) on
the list and the detail. The report's headline figure is the API value, and
the operator wants hierarchy, not more numbers. `freshTokens` is still carried
in the contract (it is needed for the marker's wording only if (b) is chosen;
if (a) is chosen, drop `freshTokens` from `WorkThreadVolume` and the contract
to avoid an unused field).

**D3. What to do about bounded evidence?** The evidence reads at most 20
children per linked session and no grandchildren; both make a task `partial`.
Options: (a) accept and show `≥` (the slice as planned); (b) add, in the same
read transaction, an unbounded `SUM` per linked root over its campaign
(`campaign_key`) so the value is complete for campaign roots. Recommendation:
(a) now, (b) as a follow-up only if the operator's real-store check shows
`direct_children > 20` or campaign shortfalls on many tasks. (b) changes Step
2 (one more grouped query per page) and Step 4 (campaign totals replace the
shortfall flag for roots).

**D4. Wording and placement.** Default: list meta line and detail summary line,
"`≥ $12.40 API value`", marker beside it. Alternative: detail only. ADR 0015
fixes the words "API value"; the label itself is the operator's.

## Design decisions (binding on the executor)

- **Read, not stored.** No column, table, projection or served-revision
  change; the values come from the served row the evidence already joins.
  Reason: ADR 0050 keeps Work out of the served revision, and the columns
  exist (`served-revision.ts:173-195`).
- **One aggregation.** Per-session measurement mirrors the SQLite engine's
  `priceMeasurementFromSql` row-wise; the sum is `combineApiPriceMeasurements`,
  defined in `work-thread-view.ts` next to the read model. Reason: ADR 0018.
- **Same set as the counts.** The volume covers exactly the sessions behind
  `sessionCount + delegatedSessionCount`. Reason: a figure next to "3 linked
  sessions · 2 delegated" must describe those five sessions.
- **Unmeasured is counted, never zero.** A session with no served row,
  `usage_unavailable = 1`, or unreadable volume values adds to
  `unmeasuredSessions` and makes coverage `partial`. Reason: ADR 0016, 0017;
  `claude.ts:905-933` stores zeros for such sessions.
- **A root-owned Codex fork is covered, not unmeasured.** Its zeros mean "counted
  in the root" (`codex-history.ts:1377-1389`); it lowers nothing only when its
  campaign root is a measured session of the same task. Reason: otherwise every
  task with Codex forks would show a false lower bound.
- **Classifier members are outside the task's volume.** Guardian sessions join a
  campaign through `rootSourceSessionId` only and the Work view neither shows
  nor counts them; the shortfall check ignores them and the ADR names this.
  Reason: same set as the counts; including them would mark every Codex root
  with guardians partial.
- **Unknown never renders as zero.** Partial coverage with a zero subtotal
  renders `—`; a task whose only session is unreadable renders "Usage not
  measured". Reason: ADR 0017, product thesis.
- **Unreadable values degrade one session, not the read.** Reason: the
  persisted-row re-validation pitfall; ADR 0075.
- **Coverage and price are two gaps.** `coverage` (sessions missing) and
  `apiValue.state` (tokens without a price) are carried separately and named
  separately in the marker. Reason: per-metric provenance (ADR 0016).
- **Not additive.** No list, page or project total of task volumes. Reason:
  `idx_work_thread_active_link` allows one session in several tasks.
- **No ranking effect.** Reason: ADR 0092.
- **No new package export.** Types and the aggregation live in the existing
  `@ai-usage/report-core/work-thread-view`; the web helper is a new file only
  because `work-thread-model.ts` exceeds the 1,000-line cap.

## Findings re-checked and dropped

- Audit pointer `packages/usage-store/src/work-session-join.ts:116`, `:259`
  (`ServedHarnessSessionMember`, `MEMBERS_SQL`) as the join to extend:
  corrected. That query is `queryRecentServedHarnessSessions`, read only by the
  attention board (`packages/report-data/src/work-attention-read.ts:1514`); it
  reads a root plus at most 5 members per family, so a sum there would be
  wrong. The task read is `queryWorkThreadSessionEvidence`
  (`work-thread-session-evidence.ts:141-154`, `:274-280`), which this plan
  extends.
- Audit trade-off "sessions on another machine make the sum partial":
  narrowed. Explicitly linked sessions resolve on the machine their link names
  if that machine's rows are in the served revision; only branch-derived
  sessions are scoped to the task's machine
  (`work-thread-session-evidence.ts:55-60`). A linked session absent from the
  revision is already flagged through `truncated` (`:562-567`).

## Test plan

- Step 0: characterization block in `packages/report-data/src/work-thread-read.test.ts`
  (served columns per harness shape; what the evidence reaches).
- Step 2: `packages/usage-store/src/work-thread-store.test.ts` (evidence
  volume per session; out-of-shape and Desktop-only give `null`), modelled on
  `:830-870`.
- Step 3: `packages/report-core/src/work-thread-view.test.ts` (eight
  aggregation cases, root-owned forks included).
- Step 4: `packages/report-data/src/work-thread-read.test.ts` (canonical
  parity, coverage causes, root-owned forks, classifier ignored, unreadable
  only session, list/detail equality, non-additivity) and
  `work-thread-assembly.test.ts` (pure shortfall cases).
- Step 5: `packages/web-contract/src/work-threads.test.ts` (accept/refuse).
- Step 6: `work-thread-volume.test.ts`, `work-threads.ssr.test.ts`,
  `apps/web/e2e/work-threads.spec.ts` (render, keyboard reach of the marker,
  axe).
- No test reads source text; no `.only`/`.skip`; all data synthetic.

## Done criteria

- [ ] `cd packages/report-data && bun test src/work-thread-read.test.ts src/work-thread-assembly.test.ts` exits 0 with the Step 0 and Step 4 blocks present
- [ ] `cd packages/usage-store && bun test src/work-thread-store.test.ts` exits 0
- [ ] `cd packages/report-core && bun test src/work-thread-view.test.ts` exits 0
- [ ] `cd packages/web-contract && bun test src/work-threads.test.ts` exits 0
- [ ] the web unit/SSR command and the Work e2e command exit 0
- [ ] `bun run verify` exits 0
- [ ] `rg -n "volume" packages/usage-store/src/work-session-join.ts` returns nothing (attention read untouched)
- [ ] `git diff bd020477..HEAD | rg '^\+.*legacy, plan 127'` returns nothing (no new suppression)
- [ ] `git diff --name-only bd020477..HEAD` lists only in-scope paths and `plans/README.md`
- [ ] a new ADR exists under the next free number and is indexed in `docs/adr/README.md`

## STOP conditions

- Step 0 shows `cost_approx` differs from `usageRowApiPriceMeasurement(row).knownCost`,
  or `cost_known` disagrees with the measurement state, on any synthetic row:
  the served columns are not the canonical value; report it, do not build.
- Step 0 shows `usage_unavailable` rows carrying non-zero cost or tokens, or
  `unpriced_fresh_tokens` set on a fully priced row.
- Step 0 shows the root-owned fork (row 7) served with `cost_known = 0` or
  without `usage_unavailable = 1`: the candidate rule of Step 2 does not hold.
- Plan 137 has not landed (no `work-thread-assembly.ts`): do not edit the
  oversized `work-thread-read.ts`; ask the orchestrator.
- The operator has not answered D1–D4: do not start Step 2.
- After plan 137, the Work read no longer goes through one evidence query per
  page, or `sessionCountsOf` no longer exists under any name: the session set
  must be re-identified; report instead of guessing.
- Any step seems to need a store schema change, a change to
  `served-revision.ts`, or a write path: out of scope.
- A verification fails twice after a reasonable fix attempt.

## Maintenance notes

- If plan 129 changes how a pruned Claude transcript's row is kept, the
  prompt-history (`usageUnavailable`) case in Step 0 may stop occurring on real
  data; the code path must stay.
- Residual if Step 0 finds no served discriminator: a Codex child with no
  token usage at all (`!hasTokenUsage`) under a measured root is read as a
  root-owned fork, so the value may miss usage that was never recorded anyway
  (the session has zero counters in both cases). The clean fix is an explicit
  collector field (owned by plan 146's collection seams or a follow-up), not a
  heuristic here.
- If plan 146 makes the evidence read grandchildren or raises the 20-child
  bound, the campaign shortfall flag will fire less; keep it as the check.
- If plan 151 exposes tasks to harness sessions over MCP, it should reuse
  `WorkThreadVolume` from the row rather than re-sum.
- Reviewers: check that no surface sums task volumes, that `$0` never appears
  for an all-unmeasured task, and that the volume and the session counts are
  computed over the same set.
- Deferred, explicitly: per-session values on session rows and in the cascade;
  summed recorded active time per task; volume in the Timeline, Disk and Pilot
  lenses; sorting or filtering by volume (would conflict with ADR 0092); an
  unbounded per-campaign aggregate (D3 option b); a task dimension in the
  report (rejected: ADR 0050 keeps Work facts out of the served revision);
  per-route delegation volume (plan 152; no cost per route, ADR 0077).

## Execution notes

### 2026-12-07: Step 0 (synthetic results only)

Characterization: `describe('Work thread volume evidence (characterization)')` at the end of
`packages/report-data/src/work-thread-read.test.ts`, two tests, passing on main `aae2afbb`.
Each row is built through the collector's own normalization (`normalizeUsageRow`, then
`serializeUsageRow`), published with `publishServedReportRevision`, and read back from the
served columns read-only. Collector shapes re-located on this tree: Claude prompt-history
rows in `collectors/claude.ts` (`readClaudeHistoryFallbacks` loop, around `:864`), Codex
rows in `local-collectors/src/codex-history.ts` (`codexCollectedSession`, around
`:1432-1478`), `codexModelSegments` in `local-machine/src/internal/codex-history.ts`
(around `:2125`), `isCodexUsageOwnedByRoot` (around `:2220`).

| Harness shape | API value known (`cost_known`) | Unpriced tokens | Usage unavailable | Partial | Reached by the evidence |
|---|---|---|---|---|---|
| 1 Claude, priced | yes (1), `cost_approx` > 0 | 0 | 0 | 0 | yes (linked) |
| 2 Claude, prompt history only | **0**, `cost_approx` 0, zero tokens | 0 | 1 | 0 | yes (linked) |
| 3 Codex root, one priced + one unpriced model | 0, `cost_approx` > 0 (priced part) | 500 | 0 | 0 | yes (linked) |
| 3b Codex root, only an unpriced model | 0, `cost_approx` 0 | 500 | 0 | 0 | yes (linked) |
| 4a Codex direct child | yes (1) | 0 | 0 | 0 | yes (direct child) |
| 4b Codex grandchild | yes (1) | 0 | 0 | 0 | **no** |
| 5 Cursor, partial, composer names a priced model | yes (1), `cost_approx` > 0 | 0 | 0 | 1 | yes (linked) |
| 5b Cursor, partial, fallback model `cursor` | 0, `cost_approx` 0 | 1050 (all fresh tokens) | 0 | 1 | yes (linked) |
| 5c Cursor, no per-bubble tokens, fallback model `cursor` | **0**, `cost_approx` 0, zero tokens | 0 | 1 | 0 | yes (linked) |
| 5d Cursor, no per-bubble tokens, priced model | yes (1), `cost_approx` 0, zero tokens | 0 | 1 | 0 | yes (linked) |
| 6 OpenCode, priced | yes (1) | 0 | 0 | 0 | yes (linked) |
| 7 Codex fork, usage owned by root | yes (1), `cost_approx` 0, zero tokens | 0 | 1 | 0 | yes (direct child) |
| 8 Codex child, no token usage | yes (1), `cost_approx` 0, zero tokens | 0 | 1 | 0 | yes (direct child) |
| 9 Codex classifier (guardian) | yes (1) | 0 | 0 | 0 | **no** |
| Claude Desktop only (no served row) | no served row | n/a | n/a | n/a | yes, `member.rowId === null` |
| Codex withheld / ownership undecided (plan 130) | never emitted, no served row | n/a | n/a | n/a | **no** (an explicit link to one is unresolved) |

- `cost_approx` equals `usageRowApiPriceMeasurement(row).knownCost` and
  `unpriced_fresh_tokens` equals its `unpricedFreshTokens` on every row; no
  `usage_unavailable` row carries cost or tokens; row 7 is served with
  `cost_known = 1` and `usage_unavailable = 1`.
- **Disagreement (plan STOP, first condition)**: on rows 2 and 5c `cost_known = 0` while
  `usageRowApiPriceMeasurement(row).state` is `zero`. The collector leaves
  `costKnown` to `priceFor(model).known`, false for the `usage unavailable` sentinel and
  for the Cursor fallback model `cursor`, while the canonical measurement treats a
  zero-token segment as priced. Among the shapes tested, these two (usage-unavailable
  rows on an unpriced model) are the only ones that disagree; row 5d, the same Cursor
  shape on a priced model, agrees.
- Whether a Cursor row has a known API value depends on whether the composer names a
  priced model (rows 5 and 5b; 5c and 5d), not on the Cursor shape itself.
- Rows are priced at their own end (2026-10-24 in the fixture), as `normalizeUsageRow`
  and the Codex collector price them.
- Row 3 is `campaign_root = 1` with `campaign_total_count = 6` (root, child,
  grandchild, rows 7, 8 and the classifier).
- Discriminator: rows 7 and 8 have the same volume columns and the same `model_key`.
  Only `json_type(source_row_json, '$.modelSegments')` differs: `NULL` on the
  root-owned fork, `array` (one zero segment) on the session without token usage.
- The single form (`machineId`, `links`) and the batched form (`threads`) of
  `queryWorkThreadSessionEvidence` reach the same sessions for this task; neither
  sets `truncated`.

### 2026-12-07: Step 0 gate (operator decision D1)

The real-store check ran on a read-only copy of the operator's store, deleted afterwards.
Of the tasks that have at least one linked session, about two thirds would show an exact
figure, about a third a lower bound (`≥`), and none "Usage not measured". The causes of a
lower bound do not overlap: a linked session with more than 20 direct children (the most
frequent), a row whose sort data is partial, and a model without a price. No link was
unresolved and no campaign fell short. Caveats: the check reads explicitly linked sessions
only, so it under-counts children and branch sessions, and the population is small.
Verdict: D1's test for stopping ("most tasks would read 'Usage not measured' or `≥` on
nearly every row") is not met, so the slice is built as planned (D1 (a)). D3 stays (a);
its follow-up (b) is worth planning after the slice, since the bound of 20 direct children
is the first cause of a lower bound. The STOP of Step 0 that fired on a synthetic row (a
Claude session found only in prompt history is served with `cost_known = 0` while its
measured state is zero) does not block the gate: that row is `usage_unavailable`, which
the slice keeps out of the API value. Step 2 no longer waits for plan 143 packet C, which
was not taken.

### 2026-12-07: Steps 2 to 5 (synthetic results only)

Built on main `f9f963c1`, read-only on the store (no schema, migration, served-revision or cache change).

- Step 2: the Work evidence query (`work-thread-session-evidence.ts`) reads each session's served volume
  columns (`cost_approx`, `cost_known`, `unpriced_fresh_tokens`, the four token counters,
  `usage_unavailable`, `sort_partial`, `campaign_key`) and the Step 0 discriminator
  (`json_type(source_row_json, '$.modelSegments') IS NULL`). Each evidence session gains `volume`
  (`WorkThreadSessionVolume | null`, from report-core's `work-thread-view.ts`) and `campaign`
  (`{ key, root, shownMembers } | null`). A campaign root's `shownMembers` is a scalar count of its
  served campaign members without classifiers, served by `idx_served_report_rows_campaign`
  (`SEARCH campaign_member USING INDEX idx_served_report_rows_campaign (revision=? AND campaign_key=?)`).
  It sits in the shared member details rather than the materialized `members` CTE, so it runs only for
  the rows the read keeps. An out-of-shape column gives that session `volume: null`, never a failed read.
- The `costKnown` rule: a session's price is known when `cost_known = 1` or its four token counters
  are all zero. The canonical measurement treats a zero-token segment as priced (`segmentCostKnown`)
  while the collector writes `cost_known = 0` for zero tokens on an unpriced model, so this rule keeps
  each session's measurement equal to `usageRowApiPriceMeasurement` of its source row (ADR 0018).
  A zero-token, `cost_known = 0` row that is not usage-unavailable proves it (store and read tests).
- Step 3: `workThreadVolumeOf` in `work-thread-view.ts` sums the measured sessions with
  `combineApiPriceMeasurements`. `WorkThreadVolume` has no `freshTokens` (D2 (a)).
- Step 4: `WorkThreadRow.volume`. The row's session tally moved from `work-thread-assembly.ts` (at the
  file-size cap) to a new sibling, `packages/report-data/src/work-thread-session-tally.ts`, which counts
  and sums one resolved session set. No existing module fits: report-core cannot see the store's
  evidence type or the episode keys, and `work-thread-read.ts` is the store-reading half. `keyOf` moved
  with it and the assembly imports it back (no cycle). A linked root with more than 20 direct children
  is `partial`, its value the root plus the 20 children read (D3 (a)).
- Step 5: the strict Work contract carries `volume` (its `apiValue` through `parseApiPriceMeasurement`);
  the synthetic store seeds session volumes and campaigns, and the production assembly computes each
  row's volume. The fixture holds complete tasks, a partial task with a known value, and a partial task
  whose known part is zero. Nothing renders the volume yet.

Steps 6 (presentation), 7 (ADR 0115, index, the 0063 header line, `CONTEXT.md`) and 8 remain.

### 2026-12-07: later item: report aggregate (synthetic results only)

Not a plan step: the `cost_known = 0` disagreement inside the report's SQLite aggregates
(`packages/usage-store/src/focused-report-query-sqlite.ts`), recorded while Step 0 ran.

- The rule is the Work volume's: a session row or model segment leaves a price measurement partial
  only when `cost_known = 0` and its four token counters are not all zero (`segmentCostKnown`,
  ADR 0018). One SQL fragment, `partialPriceSql`, carries it to every site.
- Sites that disagreed with the pure engine, shown by a new pure/SQLite parity test (a priced session,
  a prompt-history Claude session, a usage-unavailable Cursor session, then a session with tokens on an
  unpriced model): the summary (and the previous-period summary), and the Overview campaign item's
  `costKnown` (`MIN(cost_known)` over the campaign; the pure item takes its campaign totals' measurement).
- Sites that already agreed: the four segment coverages (model timeline, other timelines, days) and the
  executive model groups. A served segment's `cost_known` is written from `usageRowModelContributions`,
  which already applies `segmentCostKnown`; the fragment there changes no served answer.
- Left on the row's own `cost_known`, because the pure engine counts it there too: the executive harness
  groups (`focusedExecutiveGroupFromAnalytics`, `group.unpriced === 0`), the Breakdown priced and unpriced
  counts, the mean, the priced-session count and the Overview session item's `costKnown`. A harness
  whose only unpriced sessions carry no tokens still reads "partially measured" on both engines; aligning
  that is a report-core change.

### 2026-12-07: later item: sessions without token counters named beside the total

Not a plan step: the follow-up of the report aggregate note above, recorded by ADR 0118 (operator
decision of 2026-12-07). A report total that holds sessions without token counters stays a lower bound of
real usage and says so in words beside it, "N of M sessions without token counters"; "≥" on a total's API
value now means only tokens without a price.

- The root-owned fork test of this plan's Work volume moved into one report-core predicate,
  `codexForkUsageOwnedByRoot` (`packages/report-core/src/usage-row.ts`). `sessionVolumeOf` calls it with
  its former inputs, so no Work result changes. Report-core's `unmeasuredSessionCount` counts an
  aggregate's usage-unavailable sessions minus the candidates whose campaign root is a measured session of
  the same aggregate; the SQLite engine mirrors it with `rootOwnedForkCandidateSql` and a measured-roots set
  per aggregate.
- The Overview summary, the previous-period summary and every Overview session item carry
  `unmeasuredSessions` (request-time results; nothing stored, served or fingerprinted changes). The Overview
  headline, its previous-period line, the Top sessions campaign rows and the Top session card show the
  sentence; a headline with no measured session reads "—" and gives no percentage.
- Gate G1: the frozen 50,000-row Overview read test now allows `source_row_json` only inside the candidate
  fragment's guard (Codex usage-unavailable, cost-known, non-root campaign members); `LIMIT 50001` stays
  forbidden and the byte budgets stay.
- An empty `modelSegments` list counts as segments, as this plan's `json_type ... IS NULL` test reads it;
  the store never holds one (normalization drops it and publication refuses it).
- The harness, provider, project and model groups, the Breakdown CSV exports and the CLI report follow in
  `r9-report-partial-price-one-rule`; the Work task volume in this plan's Step 6.

### 2026-12-11: Steps 6 to 8 (synthetic results only)

Built on main `825dad77`, read-only on the store (no schema, migration, served-revision or cache change).

- Gate W1: `WorkThreadVolume` (`packages/report-core/src/work-thread-view.ts`) carries two request-time fields
  beside `coverage`, computed by `workThreadVolumeOf` from what it already had: `incomplete` (the read was bounded,
  a linked session was unread, or a campaign fell short) and `partialSessions` (measured sessions whose row is
  marked partial). `coverage` keeps its value. The strict Work contract requires both keys. Nothing is stored.
- Step 6: `apps/web/src/lib/features/work/threads/work-thread-volume.ts`, `workThreadVolumePresentation`, built on
  the shared helpers of `report-value.ts` (`aggregateApiValuePresentation`, `aggregateApiValueMarkerFacts`,
  `sessionsWithoutTokenCountersLabel`, `noMeasuredSession`). ADR 0118 applied to the task volume (coordinator
  decision of 2026-12-07): unmeasured sessions are named in words, "N of M sessions without token counters", with M
  the sessions the volume covers (measured, covered Codex forks, unmeasured); they never make the value a lower bound
  by themselves; a task none of whose sessions is measured reads "— API value" with the sentence. "≥" keeps three
  causes, each named by a provenance marker: tokens without a price, bounded or unread evidence ("Sessions not
  read"), partial counters ("Partial session counters"). A lower bound whose known part is zero reads "—". A task none
  of whose sessions could be read reads "Usage not measured" alone. Covered Codex forks add an `info` fact. A task
  with no session states nothing. Step 6.1's warning fact for unmeasured sessions was never built: the sentence
  replaces it.
- Placement (D4): the task list's meta line and the task summary line, after the session counts:
  "4 linked sessions · 1 delegated · $1.68 API value · 1 of 5 sessions without token counters". Copy decision: the
  suffix " API value" follows a figure; "Usage not measured" stands alone; no "cost" or "spend".
- Synthetic fixture as served: payments reads `$1.68 API value · 1 of 5 sessions without token counters` (its only
  gap is one session without token counters, seeded with `volume: null`; it is read, not unread, so no `≥` and no
  marker under ADR 0118); uploads reads
  `$0.00 API value · 1 of 2 sessions without token counters` (a measured zero beside an unmeasured session is a known
  zero); complete tasks read `$0.42 API value`; tasks with no session are unchanged. No synthetic task carries a
  Work lower-bound cause, so the browser test reads the payments task through an intercepted detail answer marked
  bounded to reach its marker by keyboard.
- Step 7: ADR 0117 (`docs/adr/0117-work-thread-volume-is-read-not-stored.md`; the plan's 0115 was taken by the design
  token scales), its index row, 0117 in ADR 0063's "Amended by" line, and one sentence under **Work thread** in
  `CONTEXT.md`.
- Captures (before on `825dad77`, after on the branch head; synthetic store; light and dark; 1600, 1280, 1024, 768,
  375 and 320 px) were taken.
- Step 8: `bun run check` checked 1995 files with no fixes; the web type check found 0 errors; the volume and Work
  SSR tests 67 pass; the Work thread browser spec 56 passed; `bun run verify` exit 0 (web 3448 tests, report-core
  2064, usage-store 1263, local-collectors 949 (1 skipped), web-contract 777, usage-engine-runtime 708, local-machine 696, skills
  435, report-data 363, usage-engine 318, usage-engine-control 204, cli 162, effect-runtime 111, design-system 111,
  mcp-adapter 95, mcp 25, usage-merge 4). Before the closing round: Work, Pilot and lenses specs 83 passed, the Work
  pagination config 3 passed, the production browser runs 78 passed, the default browser suite 594 passed with one
  known local-Chrome failure (the Punchcard `flow-end` row). Report first load +679 B gzip; Work route static closure
  372,741 → 377,485 B gzip (+4,744 B, 59 → 63 assets: the Work page node +860 B, new popover, `report-value`,
  styles and toggle chunks and the popover stylesheet, and a regrouping of shared chunks).

### 2026-12-11: closing round

- Copy: one partial session and one Codex fork read in the singular; a task none of whose sessions could be read
  ("Usage not measured") has its own "Sessions not read" fact without a lower bound; the incomplete-read fact named
  two kinds of cause; the last retouch dropped that list (below).
- ADR 0117 tells an unread session (a link resolving to no served row or to several) from an unmeasured one (a
  Claude Desktop session known only from its Desktop record, a usage-unavailable or unreadable row), names every
  cause of an incomplete read, amends 0063 in one word everywhere, and rows 0015, 0016 and 0018 of the index say
  "extended by 0117".
- The open marker's popover is the shared marker's placement (centred under its trigger, kept inside the viewport,
  not inside the pane), as on every other provenance marker.

### 2026-12-11: last retouch

- Copy: the incomplete-read fact now reads "Some sessions of this task were not reached by the read: the API value
  is a lower bound." It names no cause, since an incomplete read also comes from a campaign shortfall and from
  assembly gaps (a lineage cycle, an unplaced session, an episode that cannot be built). The test pinning the whole
  text failed on the previous wording before the change.
- ADR 0117 lists one more cause of truncated evidence: a Claude session whose list of delegated sessions is too large
  or cannot be decoded. "More than 20 checkouts of a branch" stays: a branch link with more than 20 checkout paths
  sets the evidence's `truncated` in the usage store's session evidence read, which the task's session tally reads
  into the volume's `incomplete`.
- Gates and captures rerun on the new head.

### Left open

- Volume in the Pilot, compact row, Timeline and Disk lenses.
- The synthetic fixture's comment on the uploads task still says "a lower bound whose known part is zero". So does the one above the payments session without counters ("the task's value is a lower bound"): payments now reads an exact figure with the mention.
- `coverage` is read by no page and the contract does not check it against `incomplete`, `partialSessions` and
  `unmeasuredSessions`.
- A lineage cycle in the assembly sets `incomplete` although every session was counted.
- The Work route closure delta was measured with a local script, not the CI tool (which measures the report only).
- axe ran on the Work list and task in the light scheme only for this change.
- No capture of "Usage not measured", "— API value · N of N", "Partial session counters", the Codex forks fact, or a
  marker in a list row.

# Plan 150 note: report groups, one partial-price rule (r9-report-partial-price-one-rule)

Date: 2026-12-11. Branch `report-partial-price-needs-unpriced-tokens`, base 825dad77. This note stands in for the
step-5 note at the end of `plans/150-work-thread-volume.md`; the branch changes nothing under `plans/`.

Later item: report groups, one partial-price rule (ADR 0018, ADR 0118).

## What changed

- **One partial-price rule.** These report groups are a lower bound only when one of their sessions has tokens on a
  model without a price:
  - the Overview executive harness and model groups;
  - the five Breakdown lists and the project groups;
  - the Breakdown CSV exports;
  - the CLI Data analysis.

  The pure engine computes it with report-core `groupApiPriceMeasurements`. SQLite uses the one fragment
  `partialPriceSql`, including in the Sessions campaign cost sort.
- **What no longer marks a group.** A session without token counters no longer makes a group "partially measured" or
  "≥". No API value, token or session figure changed; priced and unpriced counts are unchanged.
- **Where the sentence shows.** "N of M sessions without token counters" appears beside the value of:
  - the Overview harness rows;
  - the Breakdown harness, provider, harness-provider and project rows;
  - the Analysis Models table;
  - the Breakdown CSV exports (an appended `sessions_without_token_counters` column);
  - the CLI's totals and its harness and provider tables.

  The Overview's Top models and the CLI's model table carry no sentence.
- **Who counts.** A Codex fork whose usage its root holds is left out only when that root is a measured campaign root
  in the same group, on both engines. A group with no measured session keeps "—" and says "M of M".
- **Analysis → Models.**
  - The missing-counter "≥" and "partially measured" state are gone.
  - The existing words "N of M sessions without token counters · API value is a lower bound" carry the bound.
  - The count leaves covered Codex forks out.
- **Projects table.** At 1024 px the sentence wraps in a narrow box at the end of the Sessions cell. A value stays on
  one line with its "≥".
- **ADR 0118** records the new state of the group totals. Its Decision is unchanged.

## Decisions and reasons

- **`partialPriceSql` moved to its own module** (`packages/usage-store/src/price-measurement-sql.ts`).
  `focused-report-query-sqlite.ts` imports `session-query-sqlite.ts`, and the sort statements are built when that
  module loads, so either host module made an import cycle.
- **New export `groupApiPriceMeasurements`** (report-core `analytics.ts`). No existing export measures rows by group:
  `usageRowModelApiPriceMeasurements` works per row and per model.
- **New export `unmeasuredSessionCounter`** (report-core `focused-report-query.ts`). The CLI counts its totals and
  groups with the same campaign resolution as the Breakdown, and the exported `unmeasuredSessionCount` takes sessions whose campaign is already resolved; the campaign resolution is private.
- **Type export `FocusedBreakdownGroup`.** The web Breakdown models and tests name the group that now carries
  `priceMeasurement` and `unmeasuredSessions`.
- **The SQLite count starts from the fork candidates.** It uses MATERIALIZED CTEs and skips the measured-root scan
  when there is no candidate. The projects query materializes its projected rows once. A first version that joined
  every measured root to every row was O(roots × rows).
- **Bench (synthetic store of 50,000 rows, median of 5).** The Breakdown takes 878 ms with no fork candidate and 967 ms with 5,000. Base
  takes about 810 ms in both cases. The Overview takes about 55–60 ms more than base.

## Closing round

The closing round added:
- tests that pin the measured-root condition of the SQLite cover (an unmeasured root, and a measured non-root member,
  cover nothing);
- tests that pin the Models count beside a covered fork;
- the bench-confirmed cost cut;
- an unread sort expression put back to the base's;
- a narrowing in place of a type assertion;
- the Projects layout fix at 1024 px;
- the ADR 0118 status update.

## Left open

- The Overview and Sessions zeros for sessions without token counters are left to a later change:
  - the Busiest day card's `$0.00`;
  - the Punchcard and calendar heatmap tooltip's `$0.00`;
  - the session drawer's "API value $0.00" for a campaign made only of such sessions;
  - the Overview's Pricing coverage, which still counts such a session as not fully priced.
- The Models row still says "API value is a lower bound" beside the sentence, while the Harnesses row says the
  sentence alone.
- A remaining read cost: the fork scan runs on every Breakdown and Overview read (about +8% on the Breakdown with no
  candidate).
- The captures were taken in the light theme only.
