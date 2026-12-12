# Plan 155: Surface facts that are collected and shown nowhere

> **Executor instructions**: This is a design-and-first-slice plan. Packet 0
> adds characterization tests only. Packets A, B and C each depend on an entry
> in "Operator decisions": do not start a packet whose decision is still open.
> Run every verification command and confirm its expected result before
> moving on. If a STOP condition occurs, stop and report; do not improvise.
> When done, update the status row for this plan in `plans/README.md`, unless
> a reviewer dispatched you and told you they maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat bd020477..HEAD -- packages/usage-store/src/report-rows.ts packages/usage-store/src/reader.ts packages/usage-store/src/local-rows.ts packages/usage-store/src/claude-desktop-session-store.ts packages/usage-store/src/work-thread-branches.ts packages/usage-store/src/machine-fleet.ts packages/usage-store/src/served-revision.ts packages/usage-store/src/served-report-store.ts packages/local-machine/src/claude-session-analysis.ts packages/report-core/src/session-detail.ts packages/report-core/src/types.ts packages/report-core/src/usage-row.ts packages/report-core/src/serialized-usage-validation.ts packages/report-core/src/provenance.ts packages/report-data/src/index.ts packages/usage-engine-runtime/src/source-adapters.ts apps/web/src/server/session-detail.server.ts apps/web/src/server/usage-read-model.server.ts apps/web/src/server/e2e/sync-fixture.server.ts apps/web/src/lib/features/sessions apps/web/src/lib/features/sync docs/adr/0050-work-attention-facts-outside-the-served-revision.md`
> If any in-scope file changed, compare the "Current state" excerpts with the
> live code; a mismatch is a STOP.

## Status

- **Priority**: P3
- **Effort**: Packet 0 S · A S · B M · C S (C is not recommended)
- **Risk**: LOW for 0 and A; MED for B (amends ADR 0050, changes the served revision's content and the row identity of affected rows)
- **Depends on**: none for 0 and A. B: plan 142 packet "frozen identities" first (B intentionally changes the `rowId` of some rows); coordinate with plans 143 (PERF-04) and 145 (ARCH-07), which touch the same Desktop source adapter.
- **Category**: direction
- **Planned at**: commit `bd020477`, 2026-12-03
- **Origin**: two-pass audit of 2026-12-03 (read-only, main at bd020477)

## Why this matters

The product is a dataviz overview of usage that presents collected facts
faithfully (ADR 0016) and treats absence as a gap, never a value (ADR 0017).
Three facts are stored and never reach a reader. Claude sessions without an
AI title appear as `claude 1a2b3c4d` in every list although the store holds
the title Claude Desktop gave the session. Each usage row records when local
history last confirmed it, so the store knows the date a session left its
harness's history, but the Session analysis only says the history is gone.
Retired rows (ADR 0089) are kept as tombstones and nothing counts them. This
plan verifies how faithful each fact is, asks the operator what to show, and
builds the smallest honest slice. Two of the four candidate surfaces are judged
not worth building; the plan says why.

## Findings covered

| Label | Statement | Resolved by | Audit verification / what this plan confirmed |
|---|---|---|---|
| UNSEEN-TITLE | Claude Desktop session titles are collected; report rows of id-titled Claude sessions fall back to `claude` + 8 id characters | Packet B (after D1) | re-read. Confirmed: fallback at `packages/local-machine/src/claude-session-facts.ts:2168`; title stored at `packages/usage-store/src/claude-desktop-session-schema.ts:34`. Correction: Work already reuses it for its branch index (`packages/usage-store/src/work-thread-branches.ts:108-119`, `:184-188`), so it is shown in Work, not nowhere. |
| UNSEEN-SEEN | `first_seen_at`/`last_seen_at` per row; "source removed since" is knowable per session | Packet A (`last_seen_at`); `first_seen_at` dropped | re-read. Confirmed: `first_seen_at` is written only (`packages/usage-store/src/local-rows.ts:163`); `last_seen_at` is read only as a per-machine `MAX` (`packages/usage-store/src/machine-fleet.ts:109`). Correction: the per-session absence IS shown, on demand, by Session analysis (`apps/web/src/server/session-detail.server.ts:101-107`, reason `not-found`); only the date is missing. |
| UNSEEN-RETIRED | Retired rows are readable per ADR 0089 and no caller reads them | Operator decision D2 (default: not built); Packet C only if D2 = build | re-read. Confirmed: `queryReportRows` accepts `statuses` (`packages/usage-store/src/report-rows.ts:51`, `:76`) and no caller passes it (`packages/report-data/src/index.ts:377`, `packages/usage-store/src/report-rows.ts:338`). ADR 0089 states a capability, not a missing reader: not a defect. |

Cross-references, owned elsewhere: the native session id of a delegation job
(plan 152), Codex `launchMode` (plan 153), declared lineage
`spawned_from_session_id` / `forkedFromId` (plan 154).

## Current state

### Last read from local history (`usage_rows.last_seen_at`)

- `packages/usage-store/src/migration.ts:160-183` — `usage_rows` has
  `first_seen_at TEXT NOT NULL`, `last_seen_at TEXT NOT NULL`,
  `status IN ('active','superseded','deleted')`, `source_authority IN
  ('local-observed','portable-opaque')`, and `origin_machine_id`,
  `harness_key`, `source_session_id`. Index
  `idx_usage_rows_origin_status ON usage_rows(origin_machine_id, status)`.
- `packages/usage-store/src/local-rows.ts:307-313` — an unchanged row's
  `last_seen_at` moves only when the import falls in a later clock-hour bucket
  (ADR 0046, `USAGE_ROW_FRESHNESS_HEARTBEAT_MS`):
  ```ts
  const heartbeatDue =
    observedAt !== undefined &&
    (Number.isNaN(lastSeenAt) ||
      Math.floor(Date.parse(observedAt) / USAGE_ROW_FRESHNESS_HEARTBEAT_MS) >
        Math.floor(lastSeenAt / USAGE_ROW_FRESHNESS_HEARTBEAT_MS));
  ```
- `packages/usage-engine-runtime/src/source-adapters.ts:552-553` — the engine
  imports every collected row at least once per hour bucket
  (`importEveryRow = complete || memory.completeImportBucket !== importBucket || ...`).
  So while a session is still in local history its row's `last_seen_at` stays
  within about one hour of now; once the harness removes it, the collector
  stops emitting it and the value freezes. Not verified for every harness:
  Packet 0 proves it.
- `packages/usage-store/src/local-rows.ts:616` — retirement rewrites
  `last_seen_at` to the retirement time. Retired rows are not in the served
  revision (active rows only), so Session analysis never reaches one.
- For a `portable-opaque` row `last_seen_at` is the import time of the bundle,
  not a source observation. Session analysis already answers `not-local` for
  rows of another machine (`apps/web/src/server/session-detail.server.ts:85-91`).
- `apps/web/src/server/session-detail.server.ts:101-107` — the only place the
  absence is said:
  ```ts
  const analysis = await activeDependencies.readAnalysis(anchor.harnessKey, anchor.sourceSessionId, options.signal);
  ...
  if (!analysis) {
    return unavailable(
      'not-found',
      `The local ${historyLabels[anchor.harnessKey]} history for this session is no longer available.`,
    );
  }
  ```
  `anchor` carries `harnessKey`, `machineId`, `sourceSessionId`.
- `packages/report-core/src/session-detail.ts:330-342` — the response type;
  `:1093-1110` the parser, which asserts exact keys
  `['message', 'reason', 'status']` for the unavailable variant.
  `packages/web-contract/src/session.ts:109-110` wraps this parser
  (`parserSchema(parseSessionDetailResponse)`), so the contract follows it.
- `apps/web/src/lib/features/sessions/detail/session-analysis.svelte:334-353`,
  `:499-506` — renders `unavailableTitles[reason]` and `message`.
- `apps/web/src/server/usage-read-model.server.ts:58-80` — `UsageReadModel`,
  the web's read port onto the usage store (`readLocalMachine`,
  `readLocalMergeBundle`, ...); its e2e implementation is
  `getSyncE2EUsageReadModel` in `apps/web/src/server/e2e/sync-fixture.server.ts`
  (selected by `apps/web/src/server/usage-read-model-resolver.server.ts:20-23`).

### Claude Desktop titles

- `packages/local-machine/src/claude-session-facts.ts:2166-2174`:
  ```ts
  const name = title ?? `${sidechain ? 'subagent ' : 'claude '}${input.sourceSessionId.slice(0, 8)}`;
  let titleSource: ClaudeReportFacts['titleSource'] = 'id';
  if (title) {
    titleSource = 'ai';
  ```
  `title` comes only from an `ai-title` transcript record (`:1812-1814`).
- `packages/report-core/src/types.ts:10` —
  `export type TitleSource = 'ai' | 'first-prompt' | 'agent-role' | 'id';`
  validated by `isTitleSource` at
  `packages/report-core/src/serialized-usage-validation.ts:251-252`, which
  also guards served rows (`packages/usage-store/src/served-report-store.ts:687-690`).
  The same validator requires `sessionLabel === name`
  (`serialized-usage-validation.ts:309-310`).
- `packages/report-core/src/session-query.ts:1062-1077` — `sessionRowIdentity`
  hashes `row.sessionLabel` among other fields: a changed label changes the
  served `rowId`. This already happens today when Claude writes an `ai-title`
  late.
- `packages/report-core/src/provenance.ts:205-213` — any `titleSource !== 'ai'`
  gets the "Derived title" provenance note.
  `apps/web/src/lib/features/sessions/table/session-cell-projection.ts:124-125`
  treats `agent-role` and `id` as generic (a child then shows its campaign
  root's label). `packages/report-core/src/campaign-map.ts:80-85` likewise.
- `packages/usage-store/src/claude-desktop-session-schema.ts:20-74` —
  `claude_desktop_sessions(machine_id, desktop_session_id, cli_session_id,
  prior_cli_session_ids_json, title, title_source, last_activity_at, ...)`;
  index `idx_claude_desktop_sessions_cli ON (machine_id, cli_session_id)`. The
  Desktop `title_source` vocabulary is `auto | tool | unknown`
  (`packages/report-core/src/work-attention.ts:76`).
- `packages/usage-store/src/work-thread-branches.ts:108-119` — the one join
  that already exists (Work's branch index):
  ```ts
  for (const value of db
    .query(`SELECT machine_id, cli_session_id, title FROM claude_desktop_sessions
      UNION ALL SELECT desktop.machine_id, prior.value, desktop.title
      FROM claude_desktop_sessions desktop, json_each(desktop.prior_cli_session_ids_json) prior`)
    .all()) {
  ```
  Map insertion order makes the winner undefined when one CLI id appears in
  two Desktop sessions.
- ADR 0050 (`docs/adr/0050-work-attention-facts-outside-the-served-revision.md`)
  decides: "The rows never enter `served_report_rows`, the replication outbox
  or the merge bundle", "An import never advances the store generation and the
  `claude.desktop-sessions` source never reports a change". Its rejected
  alternative was folding the whole Desktop declaration into the Session row,
  because every turn would re-assemble the report and free text would enter
  the exported capture. Putting the title into the served revision therefore
  requires amending ADR 0050 first.
- `packages/usage-engine-runtime/src/source-adapters.ts:966-1043` — the
  Desktop source returns `changed: false` always and wakes three fact producers
  when rows changed.
- `packages/usage-store/src/claude-desktop-session-store.ts:359-...` —
  `importClaudeDesktopSessions`; its module note (`:27-31`) restates "an import
  does not advance the store generation".
- `packages/report-data/src/index.ts:263-276` — `createStoredReportCapture`
  calls `queryStoredReportCapture` (`packages/usage-store/src/report-rows.ts:294-331`),
  which reads generations, rows and fleet in one `BEGIN` ... `COMMIT` reader
  transaction. `packages/usage-engine-runtime/src/live.ts:1241-1274` rejects
  the capture if generations moved during assembly.
- Merge bundles are built from `usage_rows`, not from served rows
  (`packages/usage-store/src/report-rows.ts:335-345`): a title overlaid at
  capture time never enters a bundle.

### Retired rows

- Three collectors declare retirements, each with its own rule: Codex external
  imports (`packages/local-collectors/src/codex-history.ts:1283-1299`), Claude
  transcripts parsed without usage
  (`packages/local-collectors/src/collectors/claude.ts:778-803`), OpenCode
  (`packages/local-collectors/src/collectors/opencode.ts:117-126`). Cursor never
  retires. No retirement reason is stored per row.
- The engine already reports each retirement as a progress message
  (`source-adapters.ts:626-632`).

### Constraints that apply

- Two planes (ADR 0009): only `apps/usage-engine` writes the store; web reads
  through `withUsageStoreReader` (`query_only`). Packet A is a read; Packet B's
  store write is in the engine's Desktop import.
- Contract-first browser boundary (ADR 0076): the browser sees the session
  detail response only through `@ai-usage/web-contract/session`.
- Vocabulary (`CONTEXT.md`): **Local history** ("the files or databases written
  by a harness on this machine"), **Session**, **Session analysis**. Do not call
  removal "purge" or "deletion" in UI copy: the harness removed its history,
  the store kept the row.
- Biome: cognitive complexity 20, 1,000 lines per non-test file; no new
  `legacy, plan 127` suppression. `session-detail.ts` (1,163 lines) and
  `source-adapters.ts` (2,576 lines) carry file-level legacy suppressions: add
  as few lines as possible and put new logic in a function of its own.
  `importClaudeDesktopSessions` carries a legacy complexity suppression: put the
  title-change test in a separate helper.

## Operator decisions

### D1 — Where does a Claude Desktop title appear? (gates Packet B)

- **(a) A labelled fact in Session analysis only.** The row keeps
  `claude 1a2b3c4d`; Session analysis adds "Claude Desktop title: ...". No ADR
  change, effort S. The list, search, sort, campaign labels and the campaign
  map stay unreadable, and the list and the drawer name the session
  differently.
- **(b) Name id-titled Claude Sessions with their Desktop title in the served
  revision (recommended).** At capture time, a Claude row whose `titleSource`
  is `id` takes the Desktop title as `name`/`sessionLabel` with a new
  `titleSource: 'desktop'`. Search, sort, CSV, campaign labels and the campaign
  map all read it. Requires a new ADR amending ADR 0050 (the title, and only
  the title, enters the served revision; bundles stay untouched), and a
  Desktop import that advances the store generation when a joined title
  changes. Effort M. The `rowId` of each affected row changes once.
- **(c) Do not build.**

Recommendation: (b). The pain is in the lists, not the detail; (a) adds a
second name for the same Session. Choose (a) or (c) if the operator does not
want registry text in the served revision. Packet B steps are written for (b);
for (a) execute only B-a below.

### D2 — Count retired rows anywhere? (gates Packet C)

- **(a) Do not build (recommended).** Retirement is rare and one-off (the
  Codex desktop import of Claude sessions, Claude transcripts without usage,
  OpenCode sessions with no OpenCode usage). The engine already announces it
  in source progress. No reason is stored per row, so a count could only say
  "retired by the Codex collector". ADR 0018 also argues against a second set
  of totals beside the canonical ones.
- **(b) One count per machine and harness on the Sync page's machine fleet:**
  "N sessions retired by the collector, not counted". Effort S, Packet C.

### D3 — Wording of the Session analysis line (Packet A)

Recommended copy, used unless the operator gives another:
"The local Claude history for this session is no longer available. Its usage
was last read from local history on <date, time>; the stored usage is kept."
The first sentence is today's message unchanged. The added sentence states
only what the store recorded, so it holds for every cause of `not-found`
(design decision 1); it must not say the history was removed or deleted.

## Design decisions (binding on the executor)

1. **Packet A reads the date only after the exact `not-found` answer.** The
   date is attached only when `readAnalysis` returned `null` for a local row.
   `null` has several causes at `bd020477`. Claude
   (`packages/local-machine/src/claude-session-analysis.ts`): an id that fails
   `SAFE_CLAUDE_SESSION_ID` (`:92-93`), no transcript found (`:119-121` region,
   `findClaudeTranscript`), and a transcript that exists but yields no facts
   (`:127` and the final `facts ? ... : null`). Codex
   (`codex-session-analysis.ts:104`, `:142`, `:176`) and OpenCode
   (`opencode-session-analysis.ts`, several `return null`) have similar
   branches; the executor lists them in the execution note. For every cause the
   date stays true: it is the store's record of the last collection that
   confirmed this row (heartbeat or change), independent of why the on-demand
   reader found nothing. That is why the copy (D3) says "last read from local
   history" and never "removed". Distinguishing the causes in the response is
   out of scope (it would change three readers). No list-level "removed from local history" count is built (see dropped
   findings): it would be a heuristic that a paused source, a per-file read
   failure (plan 130) or the hourly heartbeat lag can fake.
2. **The new store read is one function in `report-rows.ts`**, the module that
   already owns `usage_rows` reads, exported through
   `packages/usage-store/src/reader.ts` (the read-only entry point; no existing
   export reads one row's observation dates). Signature:
   `queryLocalRowLastSeen(input: { dbPath; machineId; harnessKey; sourceSessionId }):
   Effect.Effect<string | null, UsageStoreError>`. It selects `last_seen_at`
   `WHERE origin_machine_id = ? AND harness_key = ? AND source_session_id = ?
   AND source_authority = 'local-observed' AND status = 'active'`, returns
   `null` when no row matches, and fails with a typed `UsageStoreError` when the
   stored value is not a valid ISO instant. Never fall back silently.
3. **Contract shape for A**: the unavailable variant gains one optional key,
   `lastReadFromLocalHistoryAt` (ISO string), accepted by the parser only when
   `reason === 'not-found'`. A store read failure for this date does not hide
   the `not-found` answer: the response keeps today's message without the key
   and the server logs nothing new (plan 131 owns event fields). This is the
   one tolerated omission, because the date is supplementary to a fact already
   stated; write it in a code comment.
4. **Packet B overlay is pure and in report-core.** Add
   `withClaudeDesktopTitles(rows, titles)` to `packages/report-core/src/usage-row.ts`
   (owner of row construction and `usageRowSessionLabel`). It changes only
   rows with `source.harnessKey === 'claude'` (never `row.harness`, which
   holds the display label `'Claude Code'`: `harness: harnessLabel(source.harnessKey)`
   at `packages/local-collectors/src/collected-session.ts:22`, label at
   `packages/report-core/src/harness-metadata.ts:8`), `titleSource === 'id'`, and a
   `source.machineId`/`source.sourceSessionId` present in `titles`; it sets
   `name` and `sessionLabel` to the trimmed title (bounded by
   `WORK_ATTENTION_BOUNDS` title max, as the Desktop collector already clamps)
   and `titleSource` to `'desktop'`. Rows with `ai`, `first-prompt` or
   `agent-role` are never overwritten.
5. **One Desktop title read, shared.** Move the SQL of
   `work-thread-branches.ts:108-119` into one exported function of
   `claude-desktop-session-store.ts`, `readClaudeDesktopTitlesWithDatabase(db)`,
   returning a `Map<'<machine>/<cliSessionId>', string>`. Deterministic winner:
   order by `last_activity_at DESC, id DESC`, first title wins; empty titles
   skipped. Work's branch index and the capture both call it.
6. **The capture reads titles in its existing transaction**: extend
   `QueryStoredReportCaptureResult` with `claudeDesktopTitles` read inside
   `queryStoredReportCapture`, and apply the overlay in
   `createStoredReportCapture` before `buildProjectProjection`.
7. **Publication freshness for B**: the Desktop import advances the existing
   `generation` counter in `usage_store_metadata` only when the resolved
   title map (design decision 5: CLI id → winning title) differs before and
   after the import, computed inside the import transaction with
   `readClaudeDesktopTitlesWithDatabase`. Comparing resolved titles, not raw
   columns, matters: the winner is ordered by `last_activity_at`, which every
   turn rewrites (`claude-desktop-session-store.ts:419`), so a turn-only update
   can change which title wins. The Desktop source then returns
   `changed: true` for that run only. Any other Desktop change keeps today's
   behaviour (no generation, `changed: false`). No new metadata key.
8. **Upgrade applies existing titles**: a served revision with unchanged
   generations and config is renewed without reassembly
   (`packages/usage-store/src/served-report-store.ts:1344-1358`), unless its
   `projection_schema_version` differs from
   `SERVED_REPORT_PROJECTION_SCHEMA_VERSION` (`:552`; value 17 at
   `packages/usage-store/src/served-revision.ts:27`). Packet B bumps that
   constant by one so the first publication after the upgrade reassembles and
   applies titles already in `claude_desktop_sessions`. This is not a usage
   store schema change (`USAGE_STORE_SCHEMA_VERSION` stays).
9. **`'desktop'` widens `TitleSource`** in `types.ts` and `isTitleSource`
   (widen-only, ADR 0075). `provenanceForUsageRow` gives it its own note:
   kind `title-desktop`, label "Claude Desktop title", description "This title
   comes from the Claude Desktop session list, not from the transcript."
   `sessionTitleIsGeneric` and `campaign-map.ts` `genericTitle` keep treating
   only `agent-role` and `id` as generic.

## Findings re-checked and dropped

- **Show `first_seen_at`**: not worth building. It records when this store
  first wrote the row: for local rows that is the install or backfill date
  (the operator's store captured most history on one day), for portable rows
  the bundle import date. It says nothing about the Session.
  Evidence: written at `packages/usage-store/src/local-rows.ts:163`, never
  updated by `update` (`:170-189`).
- **List-level "removed from local history" count**: not worth building now.
  The per-session exact answer already exists (`session-detail.server.ts:101-107`);
  a count would compare `last_seen_at` against the harness's newest heartbeat,
  which a disabled source policy, a per-file read failure (plan 130) or the
  pruned-transcript overwrite (plan 129) would distort. Revisit after plans
  129 and 130 land, if the operator asks.
- **"Retired rows have no reader" as a defect**: not a defect. ADR 0089
  `## Consequences` says the rows "remain in the store as tombstones readable
  with `statuses: ['deleted']`", a capability `report-rows.ts:51,76` provides.
  Surfacing is D2.

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Format and autofix | `bun x ultracite fix` | exit 0 |
| Fast static check | `bun run check` | exit 0 (run from the main checkout or a worktree outside `.claude/`; inside `.claude/worktrees/*` it inspects 0 files) |
| Lint | `bun run lint` | exit 0 |
| Typecheck | `bun run typecheck` | exit 0 |
| One usage-store test file | `cd packages/usage-store && bun test src/<file>.test.ts` | all pass |
| One report-core test file | `cd packages/report-core && bun test src/<file>.test.ts` | all pass |
| One report-data test file | `cd packages/report-data && bun test src/<file>.test.ts` | all pass |
| One engine-runtime test file | `cd packages/usage-engine-runtime && bun test src/<file>.test.ts` | all pass |
| One web test file | `bun run --cwd apps/web dev:prepare` once, then `cd apps/web && bun test src/<path>.test.ts` | all pass |
| All package tests | `bun run test` | exit 0 |
| Browser regressions | `bun run test:e2e` | exit 0 (fixed ports shared by all worktrees: never two runs at once) |
| Full gate | `bun run verify` | exit 0 |

Agent shells may lack `node`; the repo expects Bun. Put a `node` → `bun`
symlink first on `PATH` rather than skipping hooks.

## Git workflow

- Branch: `feat/surface-collected-session-facts` (Packet 0 and A);
  `feat/claude-desktop-session-titles` (Packet B).
- Conventional commits like the log, e.g.
  `test(usage-engine-runtime): pin last_seen_at freezing when local history removes a session`,
  `feat(web): say when a Session's usage was last read from local history`,
  `feat(report-data): name id-titled Claude sessions with their Desktop title`.
- Stage explicit paths only (never `git add -A`). No commit unless the
  operator asked; no push, no PR. No AI attribution anywhere.

## Packet status

| Packet | What | Gate | Status |
|---|---|---|---|
| 0 | Characterization tests: data availability and fidelity per harness | none | MERGED to main as #133 (`cc84abe8`, 2026-12-06) |
| A | Session analysis says when the usage was last read from local history | D3 (default copy) | MERGED to main as #133 (`cc84abe8`, 2026-12-06) |
| B | Claude Desktop title names id-titled Claude Sessions | D1 | MERGED to main as #133 (`cc84abe8`, 2026-12-06) |
| C | Retired-row count on the Sync machine fleet | D2 = (b) only | NOT BUILT (D2 (a)) |

Order: 0 → A → B. A and B both touch `report-rows.ts` and `reader.ts`: run
them sequentially. C touches `machine-fleet.ts` and the sync feature only and
may run in parallel with B.

## Packet 0 — Verify data availability and fidelity per harness

No production code changes. These tests stay as regressions.

### Files in scope
- `packages/usage-engine-runtime/src/source-adapters.incremental.test.ts` (extend)
- `packages/usage-store/src/claude-desktop-session-store.test.ts` (extend)

### Steps

0.1 **Heartbeat and freeze, per harness.** In
`source-adapters.incremental.test.ts`, model on the test "imports every row
again after a failed pass, an hour boundary, or a rewrite by another writer"
(`:317`) and the block "the Codex collector behind a session source" (`:637`);
the retirement wiring test in `source-adapters.test.ts` (search
`retiredSourceSessionIds: ['reclassified'`) shows how a registry source is
driven.
For each of Claude, Codex (through its incremental collector) and OpenCode,
on a synthetic local-history fixture with two sessions:
pass 1 at `t0`; remove session 2's file (OpenCode: its rows in the fixture
database); pass 2 at `t0 + 2 h`. Read both rows with `queryReportRows`
plus a direct `SELECT last_seen_at` through the test helper the file already
uses. Assert: session 1's `last_seen_at` is in the `t0 + 2 h` hour bucket;
session 2's row is still `active` and its `last_seen_at` is still `t0`.

**Verify**: `cd packages/usage-engine-runtime && bun test src/source-adapters.incremental.test.ts` → all pass.

0.2 **Desktop join keys.** In `claude-desktop-session-store.test.ts`, import
two Desktop sessions where the second lists the first's CLI id in
`priorCliSessionIds`, with titles, and assert the rows hold both ids
(`cli_session_id`, `prior_cli_session_ids_json`) and the titles. Use the
fixtures in `packages/report-core/src/claude-desktop-sessions.test-fixture.ts`.

**Verify**: `cd packages/usage-store && bun test src/claude-desktop-session-store.test.ts` → all pass.

0.3 **Operator-run counts (the executor does not run these).** Write them into
the execution note for the operator. On a COPY made as
`docs/local-store-upgrade.md` § Backup describes (`VACUUM INTO`), never on the
live store:
```sql
-- id-titled Claude rows, and how many a Desktop title could name
SELECT COUNT(*) FROM usage_rows WHERE harness_key = 'claude' AND status = 'active'
  AND json_extract(row_json, '$.titleSource') = 'id';
SELECT COUNT(DISTINCT u.row_key) FROM usage_rows u
  JOIN (SELECT machine_id, cli_session_id AS id, title FROM claude_desktop_sessions
        UNION ALL SELECT d.machine_id, p.value, d.title
        FROM claude_desktop_sessions d, json_each(d.prior_cli_session_ids_json) p) t
    ON t.machine_id = u.origin_machine_id AND t.id = u.source_session_id
  WHERE u.harness_key = 'claude' AND u.status = 'active'
    AND json_extract(u.row_json, '$.titleSource') = 'id' AND trim(t.title) <> '';
-- retired rows per harness (input to D2)
SELECT origin_machine_id, harness_key, COUNT(*) FROM usage_rows
  WHERE status = 'deleted' GROUP BY 1, 2;
```
Threshold for D1: if the second count is under about 20, recommend (c).

### Done criteria (Packet 0)
- [ ] New tests pass; `git diff --stat` shows only the two test files.
- [ ] If 0.1 fails for a harness (the row is not re-imported each hour, or
      removal does not freeze it), record which harness and STOP before Packet A.

## Packet A — Session analysis says when the usage was last read from local history

### Files in scope
- `packages/usage-store/src/report-rows.ts`, `packages/usage-store/src/reader.ts`
- `packages/usage-store/src/reader.test.ts` (extend)
- `packages/report-core/src/session-detail.ts` and its test (find with
  `rg -l "parseSessionDetailResponse" packages/report-core/src --glob '*.test.ts'`)
- `packages/web-contract/src/session.test.ts` (extend)
- `apps/web/src/server/usage-read-model.server.ts`,
  `apps/web/src/server/e2e/sync-fixture.server.ts`
- Typed `UsageReadModel` test doubles that must gain the new method:
  `apps/web/src/server/report-payload.server.test.ts` (`readModelWith`, `:50`),
  `apps/web/src/server/sync.server.test.ts` (`readModel`, `:15`); re-run
  `apps/web/src/server/usage-read-model.server.test.ts`,
  `sync-e2e-fixture.server.test.ts` and `demo-boundary.server.test.ts` (no
  edit expected; edit only if typecheck names them). Find any other double
  with `rg -l "UsageReadModel" apps/web/src`.
- `apps/web/src/server/session-detail.server.ts`,
  `apps/web/src/server/session-detail.server.test.ts`
- `apps/web/src/lib/features/sessions/detail/session-analysis.svelte`,
  `apps/web/src/lib/features/sessions/detail/components.ssr.test.ts`

### Steps

A.1 Add `queryLocalRowLastSeen` (design decision 2) beside `queryReportRows`
in `report-rows.ts`, using `withUsageStoreReader` and `usageStoreReadError`
exactly as `queryReportRows` (`:154-160`) does. Export it from `reader.ts`.
Test in `reader.test.ts` (model on its existing `queryReportRows` cases):
active local row → its `last_seen_at`; portable row → `null`; retired row →
`null`; unknown id → `null`; corrupt `last_seen_at` → typed failure.

**Verify**: `cd packages/usage-store && bun test src/reader.test.ts` → all pass.

A.2 Widen the response in `packages/report-core/src/session-detail.ts`: add
`lastReadFromLocalHistoryAt?: string` to the unavailable variant (`:340-342`)
and let the parser (`:1093-1110`) accept the key only with
`reason === 'not-found'` and a valid ISO instant; any other combination throws
`SessionDetailValidationError`. Tests: accepted with `not-found`; rejected
with `not-local`; rejected when not an instant; absent key still accepted.
Extend `packages/web-contract/src/session.test.ts` with one accepted and one
rejected case through `sessionDetailResponseSchema`.

**Verify**: the two test files → all pass.

A.3 Add `readLocalRowLastSeen(input, options)` to `UsageReadModel`
(`usage-read-model.server.ts`) delegating to `queryLocalRowLastSeen`, and to
the e2e read model (`getSyncE2EUsageReadModel`) returning a fixed fixture
date. Add `readLastSeen` to `SessionDetailServerDependencies`
(`session-detail.server.ts:18-26`), wire the default through
`resolveUsageReadModelForServer`, and in the `!analysis` branch (`:103-107`)
call it with `anchor.machineId`, `anchor.harnessKey`, `anchor.sourceSessionId`.
On success with a value, add `lastReadFromLocalHistoryAt`; on `null` or
failure, return today's response unchanged (design decision 3).
Tests in `session-detail.server.test.ts` (model on its existing `not-found`
case): date present → key set; `null` → key absent; dependency throws → key
absent, `reason` still `not-found`; `available` path never calls it.

**Verify**: `cd apps/web && bun test src/server/session-detail.server.test.ts` → all pass.

A.4 In `session-analysis.svelte`, when `unavailable.reason === 'not-found'`
and the key is present, append the D3 sentence to the state message, using
the date formatter the file already uses (`fmtDateTime`). Keep it in the same
`statePanel`; no new component, no `title=` attribute. Extend
`components.ssr.test.ts` (model on its existing unavailable-state render) to
assert the sentence renders with the key and does not without it.

**Verify**: `cd apps/web && bun test src/lib/features/sessions/detail/components.ssr.test.ts` → all pass.

A.5 Gates: `bun x ultracite fix`, `bun run check`, `bun run lint`,
`bun run typecheck`, `bun run test` → all exit 0. Run `bun run test:e2e` once
(axe runs there, ADR 0013) → exit 0.

### Done criteria (Packet A)
- [ ] `rg -n "lastReadFromLocalHistoryAt" packages/report-core/src apps/web/src` shows the type, parser, server and component uses.
- [ ] All commands of A.5 exit 0.
- [ ] No file outside Packet A's list is modified (`git status`).

## Packet B — Claude Desktop title names id-titled Claude Sessions (D1 = b)

**B-a (only if D1 = a)**: instead of B.1–B.6, add a `desktopTitle` field read
at request time to the Session analysis response, through the same read-port
pattern as Packet A (one `UsageReadModel` method using design decision 5's
read), rendered as a labelled line "Claude Desktop title". No ADR, no
generation change. Then run B.7.

### Files in scope
- `docs/adr/<next free number>-claude-desktop-title-names-id-titled-sessions.md` (create),
  `docs/adr/0050-work-attention-facts-outside-the-served-revision.md` (status line only),
  `docs/adr/README.md` (index row)
- `packages/usage-store/src/claude-desktop-session-store.ts` and its test
- `packages/usage-store/src/work-thread-branches.ts` (call the shared read)
- `packages/usage-store/src/report-rows.ts` and `reader.test.ts`
- `packages/usage-store/src/served-revision.ts` (projection version only) and
  `packages/usage-store/src/served-report-store.test.ts`
- `packages/report-core/src/types.ts`, `usage-row.ts`,
  `serialized-usage-validation.ts`, `provenance.ts` and their tests
- `packages/report-data/src/index.ts`, `packages/report-data/src/report-assembly.test.ts`
- `packages/usage-engine-runtime/src/source-adapters.ts`, `source-adapters.test.ts`

### Steps

B.1 **ADR first.** Take the next free number in `docs/adr/` at execution time
(0093 is the last on main; do not use 0086–0088, which collide with an
unmerged branch). Status "Accepted; amends 0050". Decision: design decisions
4–9 in prose; the title is the only Desktop field that enters the served
revision; it never enters `usage_rows` or a merge bundle; a title change
advances the store generation once. Consequences: a Session's `rowId` changes
when its title arrives (as it already does for a late `ai-title`); exports
built from the served revision carry the title. Amend ADR 0050's status line
to "amended by ADR NNNN (Desktop title in the served revision)" and add the
row to `docs/adr/README.md`. Get the operator's go-ahead on the ADR text
before B.2.

**Verify**: `rg -n "NNNN" docs/adr/README.md docs/adr/0050-*.md` → both reference the new ADR.

B.2 **Shared title read.** Implement `readClaudeDesktopTitlesWithDatabase`
(design decision 5) in `claude-desktop-session-store.ts`; replace the inline
query in `work-thread-branches.ts:108-119` with it. Test in
`claude-desktop-session-store.test.ts`: current and prior CLI ids map to the
title; empty title skipped; a CLI id in two Desktop sessions resolves to the
most recently active one. The existing Work branch tests must still pass
(`cd packages/report-data && bun test src/work-thread-branches.test.ts`).

B.3 **Generation on resolved-title change.** In `importClaudeDesktopSessions`,
inside its `BEGIN IMMEDIATE` transaction, call
`readClaudeDesktopTitlesWithDatabase(db)` before and after the upserts and
compare the maps in a new helper `resolvedTitlesChanged(before, after)` (keeps
the legacy-suppressed function's complexity flat). When they differ, run
`UPDATE usage_store_metadata SET value = value + 1 WHERE key = 'generation'`
once. Return `titleIdentityChanged: boolean` in
`ClaudeDesktopSessionImportResult`. Update the module note (`:27-31`) to state
the exception. Tests: unchanged re-import → generation unchanged; status-only
change → unchanged; title change → +1; new session with title → +1; new
session with empty title → unchanged; two Desktop sessions sharing a CLI id
with different titles, where a turn-only update moves the other one's
`last_activity_at` ahead → +1 (the winner changed).

B.4 **Engine.** In `createClaudeDesktopSessionSource` return
`changed: imported.titleIdentityChanged` and update its doc comment
(`source-adapters.ts:966-972`). Test in `source-adapters.test.ts` (model on the
existing Desktop source tests, search `claude.desktop-sessions`): a title
change reports `changed: true`; a turn-only change reports `changed: false`.

B.5 **Vocabulary and overlay.** Add `'desktop'` to `TitleSource` and
`isTitleSource`; add the provenance note (design decision 9); add
`withClaudeDesktopTitles` (design decision 4) with unit tests: overlays an
`id` Claude row; leaves `ai`, `first-prompt`, `agent-role` rows; leaves
non-Claude rows; leaves rows of another machine; the result passes
`isSerializedUsageRow` (so `sessionLabel === name` holds). At least one test
row must come from the collector path (`sessionToUsageRow` in
`packages/local-collectors/src/collected-session.ts`, or a row the Claude
collector returns for a synthetic transcript), not be built by hand, so the
overlay is proven on `harness: 'Claude Code'` with `source.harnessKey: 'claude'`.

B.6 **Capture.** Read `claudeDesktopTitles` inside `queryStoredReportCapture`
and apply the overlay in `createStoredReportCapture` before
`buildProjectProjection`. Test in `report-assembly.test.ts` (or the report-data
test that already builds a stored capture on a disposable store; find it with
`rg -l "createStoredReportCapture" packages/report-data/src --glob '*.test.ts'`):
a disposable store with one id-titled Claude row and one Desktop session
yields a served row labelled with the title and `titleSource: 'desktop'`;
`exportLocalMergeBundle` on the same store still carries `claude <id8>`.

B.6b **Projection version and upgrade.** Bump
`SERVED_REPORT_PROJECTION_SCHEMA_VERSION`
(`packages/usage-store/src/served-revision.ts:27`, value 17) by one (design
decision 8). Upgrade test in `packages/usage-store/src/served-report-store.test.ts`
(model on its existing renewal cases, search `renewed`): a disposable store
holding a revision published at the old projection version, a Desktop title
for an id-titled Claude row, and unchanged generations and config; one
publication with the new code reassembles (`changed: true`, not `renewed`)
and the served row carries the Desktop title.

B.7 Gates: `bun x ultracite fix`, `bun run check`, `bun run lint`,
`bun run typecheck`, `bun run test`, `bun run test:e2e` → all exit 0. If plan
142's frozen-identity test fails for a Claude `id` row, that is the intended
change only if the fixture has a Desktop title for it: update the frozen
value and say so in the commit message; any other identity change is a STOP.

### Done criteria (Packet B)
- [ ] New ADR present, indexed, ADR 0050 status amended.
- [ ] `rg -n "claude_desktop_sessions" packages/usage-store/src/work-thread-branches.ts` → no match (it calls the shared read).
- [ ] All B.7 commands exit 0.
- [ ] No usage store schema change: `rg -n "USAGE_STORE_SCHEMA_VERSION =" packages/usage-store/src` shows the same value as at `bd020477`; `SERVED_REPORT_PROJECTION_SCHEMA_VERSION` is 18.

## Packet C — Retired-row count on the Sync machine fleet (D2 = b only)

Files: `packages/usage-store/src/machine-fleet.ts` (+ test),
`packages/web-contract/src/sync.ts` (+ test),
`apps/web/src/lib/features/sync/manual-transfer-model.ts` (`SyncFleetMachineView`
at `:37`, consumed by `machine-fleet.svelte:23`) and its
`manual-transfer-model.test.ts`, `apps/web/src/lib/features/sync/machine-fleet.svelte`,
`apps/web/src/lib/features/sync/sync-render.test.ts`, and the sync e2e fixture
(`apps/web/src/server/e2e/sync-fixture.server.ts`) where typecheck requires.
Add a per-machine `retiredByHarness` count (`status = 'deleted'` and
`source_authority = 'local-observed'`, grouped by `harness_key`) to the fleet
read inside its existing reader transaction; render "N sessions retired by
the <Harness> collector, not counted" only when N > 0. Tests: zero renders
nothing; counts per harness; portable rows excluded. Gates as A.5.

## Test plan

- Packet 0: per-harness heartbeat-and-freeze tests (engine seam), Desktop
  join-key test (store seam).
- Packet A: store read (5 cases), parser (4 cases), contract (2), server (4),
  SSR render (2).
- Packet B: shared title read (3), generation rule (5), engine `changed` (2),
  overlay (5), capture vs bundle (1).
- No test reads a source file's text; no `.only`/`.skip`. All fixtures are
  synthetic; never copy a real transcript or registry file.

## STOP conditions

- Packet 0.1 shows a harness whose still-present session is not re-imported
  each hour, or whose removed session's row changes: the date in Packet A
  would be wrong for that harness.
- A `null` cause in a session analysis reader (`claude-session-analysis.ts`,
  `codex-session-analysis.ts`, `opencode-session-analysis.ts` under
  `packages/local-machine/src`) looks up a different session than the stored
  row keyed by the anchor's `(machineId, harnessKey, sourceSessionId)`, so the
  date would belong to another row. The causes listed in design decision 1
  are known and are not a STOP.
- Any need to open a store under `$HOME/.config/ai-usage` or any real harness
  directory.
- Packet B would need a served-revision column, a `USAGE_STORE_SCHEMA_VERSION`
  change, a new `usage_store_metadata` key, or a write to `usage_rows`. The
  one-step `SERVED_REPORT_PROJECTION_SCHEMA_VERSION` bump of B.6b is allowed.
- A durable table stores a served `rowId` that the B label change would orphan
  (check with `rg -n "row_id|rowId" packages/usage-store/src/*-schema.ts packages/usage-store/src/migration.ts`
  before B.6; at `bd020477` only `served_report_rows` holds one).
- A new `legacy, plan 127` suppression would be needed.
- The operator has not decided D1 (for B) or D2 (for C).

## Maintenance notes

- Packet A's date has the precision of ADR 0046's heartbeat (up to one hour
  plus one cycle). If the heartbeat granularity changes, the copy stays true;
  if retirement stops rewriting `last_seen_at`, nothing here changes because
  retired rows never reach Session analysis.
- After plans 129 and 130 land, a list-level "kept after local history
  removed" count becomes measurable; it was deferred, not rejected.
- Packet B ties report freshness to Desktop title changes only. If plan 145
  (ARCH-07) moves "did this run change the report's inputs" into the store,
  `titleIdentityChanged` is one of its inputs. Plan 143 (PERF-04) edits the
  same Desktop source's `wake` list: merge carefully.
- Plan 148 (Effect Schema) must keep `TitleSource` widen-only, including
  `'desktop'`.
- A reviewer should check that no path writes the Desktop title into
  `usage_rows`, `row_json` or a merge bundle.
