# Plan 129: Never overwrite or double count collected usage

> **Executor instructions**: This plan has three code packets (A, B, C) and
> one operator-run packet (D). Execute one code packet per branch, in the
> order given in "Packet status", inside that packet's write scope. Run every
> verification command and confirm the expected result before the next step.
> If a STOP condition occurs, stop and report; do not improvise. Never open a
> real store, a real harness history directory or anything under
> `$HOME/.config/ai-usage`: every test runs on a temporary directory. Packet D
> is for the operator only; do not run it. When done, update this plan's
> status row in `plans/README.md`, unless the orchestrator that dispatched you
> said it maintains the index.
>
> **Drift check (run first)**:
> `git diff --stat bd020477..HEAD -- packages/usage-store/src/local-rows.ts packages/usage-store/src/report-rows.ts packages/usage-store/src/writer.ts packages/usage-store/src/testing.ts packages/report-core/src/merge-bundle.ts packages/local-collectors/src/collectors/cursor.ts packages/local-collectors/src/collectors/cursor-reconcile.ts packages/local-collectors/src/collectors/cursor-csv.ts packages/local-collectors/src/collectors/claude.ts packages/local-collectors/src/collectors/index.ts packages/usage-engine-runtime/src/source-adapters.ts docs/adr/0089-collector-declared-row-retirement.md`
> If any of these changed, compare the "Current state" excerpts of the packet
> you execute against the live code. A mismatch in a cited symbol is a STOP.

## Status

- **Priority**: P1
- **Effort**: M overall (A: S, B: M, C: S–M, D: operator, about one hour)
- **Risk**: MED. A and C are narrow store changes. B changes which stored
  Cursor rows count in reports on the first pass after it lands (intended: it
  removes double counts), so the operator runs packet D's Cursor count first.
- **Depends on**: plan 142 packet "frozen identities" should land first: it
  pins `mergeRowIdentity` on hard-coded values, and no packet here may change a
  row key. A and C do not need it to start. Order with plan 133 packet C
  (one decoder for every stored `JSON.parse`): if 133 C has landed, packet B's
  new stored-row parse in `local-rows.ts` and packet C's reader change in
  `report-rows.ts` use its decoder; if 133 C lands later, it absorbs these
  sites into its list of allowed parse sites.
- **Category**: bug (data correctness)
- **Planned at**: commit `bd020477`, 2026-12-03
- **Origin**: two-pass audit of 2026-12-03 (read-only, main at bd020477)

## Why this matters

The usage store is the operator's only durable record of sessions a harness
has since purged (ADR 0075, ADR 0089). Three paths break that record today.
A pruned Claude transcript lets the prompt-history fallback replace the stored
row with a zero-token "usage unavailable" row, and the usage is gone for good.
A newer Cursor CSV export that overlaps an older one re-keys export-only rows
and both copies stay active, so the same tokens count twice. A session retired
on one machine stays active on a machine that merged an earlier bundle. For a
tool whose output is a number, a wrong number that looks right is the worst
failure. After this plan, a degraded observation never replaces a richer one,
an export row rebuilt exactly from a newer read stops counting (other
export duplicates stay a recorded residual), and retirements
travel between machines.

## Packet status

| Packet | What | Findings | Branch | Status |
|---|---|---|---|---|
| A | A usage-unavailable row never replaces a stored row | P01, NUM-01 | `fix/usage-unavailable-never-replaces-usage` | TODO |
| B | An export row rebuilt exactly from a newer read is superseded (partial fix); no orphans from a failed database read | NUM-02 | `fix/cursor-export-rows-superseded` | TODO |
| C | Merge bundles carry retired and superseded rows | NUM-03 | `fix/merge-bundles-carry-retired-rows` | TODO |
| D | Operator-run, read-only checks on a copy of real data | NUM-15, damage counts for NUM-01/02 | none (no code) | TODO |

Parallelism: A, B and C may run in parallel worktrees, but they share files.
A and C both edit `classifyMergeRows` in `packages/usage-store/src/local-rows.ts`;
B adds a new function to the same file. Merge in the order A, C, B and rebase
each later branch on the merged one. D is independent of the code; run its
Cursor and Claude counts before the operator upgrades the real store with B
and A.

## Findings covered

| Label | Statement | Resolved by | Audit verification / what this plan confirmed |
|---|---|---|---|
| P01 | Stop an empty row from overwriting the real usage of a Claude session | Packet A | Reproduced on disposable data. Re-read at `bd020477`: same path as NUM-01. |
| NUM-01 | Pruned Claude transcript: the history fallback emits a zero-token `usageUnavailable` row under the same session id; the store classifies it `updated` and rewrites the real row | Packet A | Reproduced on disposable data through the real `claude.sessions` source: 7,300 stored tokens became 0 after the transcript was deleted, on the same and on a fresh source instance, also 31 days later; controls (history line removed too, or only `/clear` in history) left the row intact. Re-read: `claude.ts:365`, `:837`, `:912-934`; `local-rows.ts:289-304`. |
| NUM-02 | Overlapping Cursor exports double count export-only rows | Packet B (partial: provable cases only; residual recorded, full fix is operator decision 1 option 2) | Reproduced on disposable data through the real `cursor.sessions` source and `stageCursorUsageExport`: a newer export extending a cluster left 30 + 45 tokens active for 45 real; a newer export sorting first left 30 + 30 + 15 for 45 real, even when its extra turn was in a separate cluster. Re-read and corrected below. |
| NUM-02 (extension, found here) | When the Cursor database exists but fails to read, every CSV turn becomes an orphan row next to the stored session rows that already hold the same tokens | Packet B, step B5 (operator decision 2) | Re-read only: `cursor.ts:668-704` keeps `rows = []` on a database failure and reconciles CSV turns against nothing; the test `db-collectors.test.ts:1538` pins that behaviour. Not reproduced. |
| NUM-03 | Retired rows do not travel in bundles: the export reads active rows only and stamps every row active | Packet C | Re-read: `report-rows.ts:75-77`, `:215-221`, `merge-bundle.ts:180-193`; the importer already classifies `deleted` (`local-rows.ts:298-299`). Not reproduced. |
| NUM-15 | Points to verify on real data before fixing | Packet D (items 1, 2); items 3–6 routed, see "Findings re-checked and routed" | Not measured. Each cited line re-read and still as described. |

Correction to NUM-02 as the audit wrote it: the export-only row key is not
"end date and CSV path" only. `stableIdentityParts`
(`packages/report-core/src/merge-bundle.ts:119-128`) hashes `activeDate`
(which is `endDate ?? date`, `usage-row.ts:253`), `name` (which embeds the
cluster start, `cursor-reconcile.ts:77`), `model` (the cluster's dominant
model), `models`, `provider`, `project` and the artifact path of the cluster's
first turn (`cursor-csv.ts:301`). The audit's fix "key on cluster start and
harness" would still re-key a cluster whose start moves earlier or that a new
turn merges with its neighbour, and it would invalidate every stored
export-only row, because the store re-derives and checks the key on every read
(`merge-bundle.ts:217-222`). Packet B therefore keeps the key and supersedes only
rows it can rebuild exactly from current turns (operator decision 1).

## Current state

### Store: how a row reaches `usage_rows`

- `packages/usage-store/src/local-rows.ts` (699 lines) — import, classify,
  write, and the ADR 0089 retirement `retireLocalRows` (`:589`).
- `packages/usage-store/src/report-rows.ts` — report reads and the merge
  bundle export.
- `packages/report-core/src/merge-bundle.ts` — row identity, content hash,
  bundle (de)serialization and validation.

Every local row and every bundle row goes through `importMergeRows`
(`local-rows.ts:415-445`), which calls `classifyMergeRows` then
`writeClassifiedMergeRows`. The classifier loads only columns, never the
stored JSON:

```ts
// packages/usage-store/src/local-rows.ts:262-266
      SELECT row_key, content_hash, status, source_authority, fleet_metadata_valid
        , active_date, last_seen_at, machine_label, origin_machine_id
      FROM usage_rows
      WHERE row_key IN (${placeholders})
```

```ts
// packages/usage-store/src/local-rows.ts:289-304
    let classification: MergeRowClassification;
    if (!existing) {
      classification = 'inserted';
    } else if (
      existing.content_hash === row.contentHash &&
      existing.status === row.status &&
      existing.source_authority === incomingAuthority
    ) {
      classification = 'unchanged';
    } else if (row.status === 'deleted') {
      classification = 'deleted';
    } else if (row.status === 'superseded') {
      classification = 'superseded';
    } else {
      classification = 'updated';
    }
```

Any classification other than `inserted` and `unchanged` runs
`updateMergeRow`, which rewrites `row_json`, `status`, `token_total`, `model`
(`local-rows.ts:388-390`, statement at `:170-189`). `unchanged` with
`repairFleetMetadata` also rewrites the row with the incoming JSON
(`local-rows.ts:380-383`). `classifyMergeRows` already carries a
`legacy, plan 127` complexity suppression (`:283`): new logic goes into a
named helper, not into its body.

The row key (`merge-bundle.ts:130-137`):

```ts
export const mergeRowIdentity = (row: SerializedUsageRow, source: SerializedMergeRow['source']): MergeRowIdentity => {
  const sourceFingerprint = usageContentHash(identityParts(row, source));
  const sourceId = source.sourceSessionId ?? usageContentHash(stableIdentityParts(row, source));
  return {
    sourceFingerprint,
    rowKey: ['v1', source.machineId, source.harnessKey, sourceId].join(':'),
  };
};
```

Stored rows are re-validated on every read: `isSerializedMergeRow`
recomputes the row key and content hash and a mismatch counts the row as
`skipped` (`merge-bundle.ts:196-226`, read at `report-rows.ts:142`). Any write
that changes a row's status must rewrite `row_json` and `content_hash`
together, as `retireLocalRows` does (`local-rows.ts:666-673`).

Schema facts (`packages/usage-store/src/migration.ts:172-182`): `status` is
`CHECK (status IN ('active', 'superseded', 'deleted'))` and a nullable
`superseded_by TEXT` column exists. Only the importer writes
`status = 'superseded'`, when a bundle row carries that status
(`local-rows.ts:300-303`, written by `updateMergeRow` at `:388-390`); no
collector produces it, and nothing writes `superseded_by` today. `USAGE_STORE_SCHEMA_VERSION` is 5 (`migration.ts:30`).
No packet changes the schema.

The control contract counts the merge result with exact keys and requires
the counts to sum to the bundle's row count
(`packages/usage-engine-control/src/contracts.ts:1458-1484`): `deleted`,
`fleetChanged`, `inserted`, `superseded`, `unchanged`, `updated`, `warnings`.
No packet adds a classification.

### Engine: one session-source pass

`packages/usage-engine-runtime/src/source-adapters.ts` (2,576 lines, already
under a file-level `legacy, plan 127` line-count suppression; add as few lines
as possible there). One pass: collect, `importSessionRows` (`:540-590`), then
`retireDeclaredSessions` (`:599-646`), then auxiliary facts; `changed` is
computed at `:808-816`. Sessionless rows have no remembered identity
(`sessionRowIdentity`, `:257-258`, returns `null`), so they are imported on
every pass.

### Packet A context: the Claude prompt-history fallback

```ts
// packages/local-collectors/src/collectors/claude.ts:837
  const existingSessionIds = new Set(files.map((filePath) => path.basename(filePath, '.jsonl')));
```

```ts
// packages/local-collectors/src/collectors/claude.ts:912-934 (abridged)
  for (const session of yield* readClaudeHistoryFallbacks(storage, existingSessionIds, paths)) {
    rows.push(
      sessionToUsageRow({
        source: { harnessKey: 'claude', sourceSessionId: session.sessionId, sourcePath: session.project },
        ...
        model: 'usage unavailable',
        tokens: { in: 0, out: 0, cr: 0, cw: 0 },
        ...
        usageUnavailable: true,
      }),
    );
  }
```

The fallback skips only ids that still have a transcript on disk
(`claude.ts:365`). Once Claude Code deletes a transcript and `history.jsonl`
still names the session, the fallback row carries the same row key as the
stored real row and the classifier rewrites it. The Cursor collector emits the
same kind of row for a token-less composer (`cursor.ts:498-531`), so the bug
is not Claude-only. ADR 0089 already states the rule the code breaks:

> "Absence remains a gap (ADR 0017): source pruning changes nothing in the
> store" (`docs/adr/0089-collector-declared-row-retirement.md:56-58`)

The fallback itself stays useful for sessions the store never held (test
`packages/local-collectors/src/db-collectors.test.ts:276`, "collects Claude
prompt-history fallbacks when detailed usage files are missing").

### Packet B context: Cursor export-only rows

- `packages/local-collectors/src/collectors/cursor.ts:650-714` —
  `collectCursorResult`: database rows, then CSV turns reconciled into them.
- `packages/local-collectors/src/collectors/cursor-reconcile.ts:70-95` —
  `sessionFromCluster`: a cluster of CSV turns no composer window claims
  becomes a row with `sourceSessionId: null`.
- `packages/local-collectors/src/collectors/cursor-csv.ts:340-378` —
  `collectCursorCsvTurnsResult`: reads every configured path and every
  managed export, deduplicates turns across files by
  `date|model|tokens|costActual|costQuota` (`:358`), returns `missingInputs`.
- `packages/usage-engine-runtime/src/input-file.ts:598` — managed exports
  (`<configCwd>/.ai-usage/cursor-exports/<sha256-prefix>-<name>.csv`) are
  listed in name order, that is content-hash order, not time order.

```ts
// packages/local-collectors/src/collectors/cursor-reconcile.ts:72-77
  return {
    source: { harnessKey: 'cursor', sourceSessionId: null, artifactPath: cluster.artifactPath },
    date: cluster.startDate,
    endDate: cluster.endDate,
    provider: 'Cursor sub',
    name: `Cursor export ${cluster.startDate.toISOString()}`,
```

```ts
// packages/local-collectors/src/collectors/cursor.ts:668-684, 712 (abridged)
      if (dbPath) {
        const dbResult = yield* collectCursorRowsFromDb(storage, dbPath, workspaceStorageDir).pipe(matchFailure());
        if (dbResult._tag === 'failure') {
          warnings.push(localHistoryWarningFromError(dbResult.error, { harness: 'cursor', message: 'Failed to read Cursor database' }));
        } else {
          rows = dbResult.value.rows;
          ...
      return { retiredSourceSessionIds: [], rows, warnings };
```

Every database-derived Cursor row carries the composer id as
`sourceSessionId` (`cursor.ts:477`, `:513`); only CSV orphan clusters are
sessionless. Clusters are built over the union of all turns, sorted, split at
gaps larger than `clusterGapMs` (default 5 min, `cursor-csv.ts:310-327`), so
adding turns can only merge or extend clusters, never split one. Cursor never
retires anything, and retirement is keyed by `source_session_id`
(`local-rows.ts:629-641`), so it cannot reach a sessionless row.

### Packet C context: the merge bundle export

```ts
// packages/usage-store/src/report-rows.ts:75-77
const readReportRows = (db: SqliteDatabase, input: QueryReportRowsInput): QueryRowsResult => {
  const statuses = input.statuses?.length ? input.statuses : (['active'] satisfies StoredUsageRowStatus[]);
```

`queryLocalMergeBundle` (`report-rows.ts:193-240`, read-only, used by the web
`/sync` export through `apps/web/src/server/usage-read-model.server.ts:202`)
and `exportLocalMergeBundle` (`report-rows.ts:335-350`, writer-side, used by
tests) call it without statuses and pass the rows to `createUsageMergeBundle`,
which stamps each row with the default status:

```ts
// packages/report-core/src/merge-bundle.ts:186-191
  return {
    version: USAGE_MERGE_BUNDLE_VERSION,
    machine: input.machine,
    generatedAt: (input.generatedAt ?? new Date()).toISOString(),
    rows: input.rows.map((row) => toSerializedMergeRow(row, input.machine)),
```

The bundle row budget counts active rows only (`report-rows.ts:162-191`,
`MAX_PORTABLE_USAGE_ROWS = 50_000`, `portable-usage.ts:1`). Bundle parsing
already accepts `superseded` and `deleted` rows (`merge-bundle.ts:209`), so an
older binary can import a bundle that carries them: no bundle version bump is
needed.

### Vocabulary and decisions to honour

- `CONTEXT.md` "Merge bundle": "A portable, versioned file of normalized
  machine-scoped usage facts." "Usage row", "Session", "Local history" are
  the binding terms. Say "retired" for `deleted` rows (ADR 0089 wording) and
  "superseded" for `superseded` rows.
- ADR 0089 (collector-declared retirement), ADR 0090 and ADR 0091: the
  collector owns the classification, the store owns the mechanics, absence
  never retires, and a re-emitted row becomes active again through the normal
  import. ADR 0075 rule 3: reads only widen; rule 5: disposable stores prove
  code, not stores.
- ADR 0009: only `apps/usage-engine` writes the store; web and CLI read with
  `query_only` connections. Nothing here moves a write.

## Operator decisions

1. **How export-only Cursor rows stop double counting (packet B).**
   - Option 1 (recommended, written into packet B): keep the row key and
     supersede only stored rows the collector can rebuild exactly from turns
     it read this pass (design decision 3). No schema change. Safe by
     construction, but partial: rows it cannot rebuild stay active and may
     still double count (residuals in decision 3). A superseded row becomes
     active again if a later pass emits it.
   - Option 2 (the full fix, later): usage schema 6 records each export row's
     turn set (or a digest of its turn keys) so supersession can prove
     membership for every row. Needs a widened row shape or a side table, a
     migration, a `docs/local-store-upgrade.md` entry and an update of the
     migration markers read by `peer-merge.ts:184-208`. Rows stored before it
     carry no turn set and stay under option 1's rule. A separate plan.
   - Rejected: re-keying orphan clusters on start and harness. It rewrites
     every stored export row's key and still double counts when a cluster's
     start moves or two clusters merge.
   If the operator rejects option 1, STOP before packet B.
2. **What a failed Cursor database read does to CSV turns (packet B, step B5).**
   - Option 1 (recommended): when the database exists but fails to read,
     emit no orphan clusters this pass and warn; the exports stay on disk and
     the next pass with a readable database reconciles them. A gap, recoverable.
   - Option 2: keep today's behaviour (test `db-collectors.test.ts:1538`
     "keeps Cursor CSV import when Cursor database read fails"). Each such
     pass stores orphan rows next to session rows holding the same tokens,
     and nothing ever removes them.
   With option 2, skip step B5 and keep that test.
3. **Usage already lost by NUM-01 on the real store.** Packet A stops new
   losses; it cannot restore rows already overwritten. Packet D, check D2,
   counts them against an earlier backup. Whether to restore them from a
   backup is a separate operator decision and a separate plan: it writes the
   real store.

## Design decisions (binding on the executor)

1. **The NUM-01 guard lives in the store classifier**, not in the Claude
   collector: the collector cannot see the store, the Cursor collector emits
   the same kind of row, and peer bundles go through the same classifier.
   Rule: an incoming `active` row whose JSON has `usageUnavailable: true` may insert a
   new row or replace a stored row that is itself `usageUnavailable`; it never
   changes a stored row that is not (`active` with usage, `deleted` or
   `superseded`). Such a row is classified `unchanged` and nothing is written
   for it: no update, no `last_seen_at` touch (so `last_seen_at` keeps meaning
   "last time the source showed this usage", which plan 155 reads), no fleet
   metadata repair with the incoming JSON, no RTK contribution. Reason: no new
   classification crosses the control contract, and the store stays exactly
   as it was. A non-active incoming row (a retirement or supersession carried
   by a bundle, packet C) is never guarded: retirement keeps
   `usageUnavailable` in the stored JSON (`local-rows.ts:667-669`), so a
   guarded `deleted` row would never reach a peer holding an active copy.
2. **The stored flag is read with `json_extract` behind `json_valid`** in
   `loadExistingRows`:
   `CASE WHEN json_valid(row_json) THEN json_extract(row_json, '$.usageUnavailable') END AS usage_unavailable`.
   A bare `json_extract` raises on malformed JSON, so one corrupt stored row
   would abort a whole import or peer-merge preview (`peer-merge.ts:224`),
   where today the classifier never parses `row_json` and report reads skip
   and count bad rows (`report-rows.ts:135-141`). A corrupt stored row reads
   as "not usage-unavailable": a degraded incoming row leaves it alone, a
   real incoming row replaces it as today. No column, no schema change.
3. **Packet B never changes a row key.** Supersession is a status write like
   retirement: one IMMEDIATE transaction, `row_json` and `content_hash`
   rewritten with `status: 'superseded'`, `superseded_by` set, report and
   fleet generations advanced only when a row changed.
   **Only a row reproduced from turns read this pass is superseded (proof of
   turn membership).** Interval containment is rejected: an export row holds
   totals, an interval and its first turn's file, not its turns
   (`cursor-csv.ts:300-313`), and configured CSV paths are re-read on every
   pass (`cursor-csv.ts:343-353`), so after an operator replaces a configured
   CSV with a different export, other turns in the same interval would
   supersede a row whose turns exist nowhere any more.
   Rule. The collector orders the CSV files it read this pass by file mtime
   (staging time for a managed export) and, for each prefix of that order,
   rebuilds the rows that pass would have produced: the prefix's files read in
   the same order and deduplicated the same way as
   `collectCursorCsvTurnsResult` (`cursor-csv.ts:348-366`), reconciled against
   this pass's composer rows with the same options (`reconcileCursorRows`,
   `cursor.ts:623-638`). Each rebuilt sessionless row whose key is not emitted
   this pass is a candidate. Orphan status is decided per turn from the
   composer windows alone (`cursor-reconcile.ts:107-133`), and clustering a
   superset of turns only extends or merges clusters (`cursor-csv.ts:310-327`),
   so every candidate's turns lie in exactly one emitted sessionless row: pair
   it with that row by interval, and drop the candidate when none or more
   than one matches. The store supersedes a stored row only when its row key
   **and** content hash equal the candidate's, computed after the same
   normalization the engine applies to emitted rows (`stripRtkContribution`,
   `stripProjectPath` at `source-adapters.ts:773`, then
   `toSerializedMergeRow` and `prepareMergeRow`), and the paired row is stored
   active. Identical content means the stored row aggregates exactly the
   candidate's turns, all counted in the paired row; anything else stays
   active. Above 64 CSV inputs the collector builds no candidates and warns
   (`cursorCsv.supersessionSkipped`), to bound the work.
   Covered: the reproduced cases (a newer export staged after an older one,
   extending a cluster or sorting first), while the older export is still
   read; existing duplicates of that shape on the first pass. Not covered,
   left active (a known residual that may still double count): rows built from
   an input that is no longer read or has changed, rows built when composer
   windows differed (packet D, check D4), inputs whose mtimes do not follow
   staging order. The full fix records each row's turn set and is operator
   decision 1, option 2.
4. **The collector declares, the store owns the mechanics** (the ADR 0089
   split). New optional field on `HarnessAdapterCollection`:
   `supersededSessionlessRows?: readonly { readonly row: CollectorRow; readonly supersededBy: CollectorRow }[]`.
   Cursor sets it only when the CSV read succeeded and the database was absent
   or read without failure; absent means "supersede nothing". The engine keeps
   only pairs whose `supersededBy` is among this pass's emitted rows and calls
   the store; the store re-checks every condition of decision 3 itself.
5. **Packet C exports every local-observed row of the machine with its stored
   status** (`active`, `superseded`, `deleted`), counts all three in the row
   budget, and keeps `USAGE_MERGE_BUNDLE_VERSION` at 3. On import, an incoming
   non-active row with no stored row is classified `unchanged` and not
   written: there is nothing to retire, and a tombstone for a row the machine
   never held would show as "inserted" in the `/sync` preview. `QueryRowsResult`
   keeps its shape; the status travels through an internal reader.
6. **ADRs.** Packets A and C amend ADR 0089 with dated notes (the ADR index
   convention: "**amended** when a clause changes in a dated note"). Packet B
   writes a new ADR with the next free number in `docs/adr/` at execution time
   (0093 is the last on main; 0086–0088 are taken by an unmerged branch, do not
   use them) and adds its row to `docs/adr/README.md`. Plans 129, 130 and 133
   each write a new ADR and may run in parallel worktrees: re-check the number
   at merge time and, if another plan took it first, renumber the ADR file and
   every reference to it.
7. **Tests go through seams**: the store API on a temporary store, the real
   scheduled source on a temporary home, the collector through
   `TestMemoryStorage`. No test reads a source file.

## Findings re-checked and routed (NUM-15 items 3–6)

These are code paths, not counting questions, and no real data is needed to
confirm them. Each line was re-read at `bd020477`. They are owned elsewhere:

- Item 3: `sessionRowIdentity` hashes `model`, `models`, `activeDate` and the
  label (`packages/report-core/src/session-query.ts:1062-1078`), so a drawer
  open on a running session loses its identity at the next publication.
  Owned by plan 138, packet K.
- Item 4: the timeline throws when one series key carries two labels
  (`packages/report-core/src/focused-report-query.ts:792-795`). Owned by
  plan 134, packet G.
- Item 5: `executeBoundedProcess` settles only on `close` after its SIGKILL
  (`packages/local-machine/src/bounded-process.ts:134-137`, `:186-191`).
  Owned by plan 132, packet B.
- Item 6: the quota refresh owner's exit, abort included, completes the
  deferred its waiters await (`packages/usage-engine-runtime/src/provider-quota-refresh.ts:341-353`).
  Re-checked by plan 132 and dropped there: intended behaviour that
  production cannot reach.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| One store test file | `bun run --cwd packages/usage-store test src/index.test.ts` | all pass |
| Filter by test name | append `-t "<substring>"` to any `bun test` command | the named tests run and pass |
| One collector test file | `bun run --cwd packages/local-collectors test src/db-collectors.test.ts` | all pass |
| One engine test file | `bun run --cwd packages/usage-engine-runtime test src/<file>.test.ts` | all pass |
| One report-core test file | `bun run --cwd packages/report-core test src/<file>.test.ts` | all pass |
| Format and autofix | `bun x ultracite fix` | exit 0 |
| Static checks | `bun run check` | exit 0 |
| Lint (Biome, boundaries, exports) | `bun run lint` | exit 0 |
| Typecheck | `bun run typecheck` | exit 0 |
| All package and tool tests | `bun run test` | exit 0 |
| Broad gate | `bun run verify` (check + lint + typecheck + test + build) | exit 0 |

No browser surface changes; `bun run test:e2e` is not required. Tooling
pitfalls: inside `.claude/worktrees/*`, `bun run check` inspects 0 files and
still exits 0, so run the gates from the main checkout or from a worktree
outside `.claude/`. Agent shells may have no `node`; the repository runs on
Bun, so put a `node` shim pointing at `bun` first on `PATH` if a hook needs it,
do not skip hooks. In a fresh worktree run `bun install --frozen-lockfile`
first, or `@ai-usage/*` resolve to another checkout.

## Git workflow

- One branch per packet (names in "Packet status"), cut from `main`.
- Conventional commits as in the log, for example
  `fix(usage-store): keep stored usage when a usage-unavailable row arrives`,
  `fix(collectors): supersede Cursor export rows a newer export contains`,
  `fix(usage-store): carry retired rows in merge bundles`,
  `docs(adr): record supersession of sessionless rows`.
- Stage explicit paths only; never `git add -A` (other sessions share the
  worktree). No commit unless the operator asked; no push; no PR; no AI or
  agent attribution in any commit, branch or file.

---

## Packet A: a usage-unavailable row never replaces a stored row

### Scope

In scope:
- `packages/usage-store/src/local-rows.ts`
- `packages/usage-store/src/index.test.ts` (new `describe` block)
- `packages/usage-engine-runtime/src/collected-usage-preservation.integration.test.ts` (create)
- `docs/adr/0089-collector-declared-row-retirement.md` (dated amendment)
- `docs/adr/README.md` (status cell of the 0089 row: "Accepted; extends 0009, 0016, 0075; amended <date>")

Out of scope: `packages/local-collectors/src/collectors/claude.ts` (the
fallback keeps working for sessions the store never held; plan 130 owns
per-file failure isolation in this file), the control contract, the schema.

### Steps

**A1. Write the failing store tests first.** In
`packages/usage-store/src/index.test.ts`, add
`describe('usage-unavailable rows never replace stored usage', ...)`, modelled
on `describe('targeted row retirement')` at `:2750` (same `makeRow`,
`machineA`, `importLocalRows`, `queryReportRows`, `queryUsageStoreGenerations`
helpers). Cases:
1. Import a Claude row with tokens for session `s1`; import a row for `s1`
   with `usageUnavailable: true`, zero tokens, model `usage unavailable`.
   Expect the second result `{ unchanged: 1, updated: 0 }`, the report row
   still has the original tokens and model, `usageStoreGeneration` and
   `machineFleetGeneration` unchanged, and the raw `last_seen_at` and
   `updated_at` of the row unchanged.
2. Retire `s1` with `retireLocalRows`, then import the usage-unavailable row:
   the row stays `deleted` (`queryReportRows` with `statuses: ['deleted']`).
3. Import a usage-unavailable row for `s2` (not stored): inserted. Import it
   again with more `turns`: `updated`. Import a real row for `s2`: `updated`,
   and the report row carries the tokens.
4. Peer bundle: import a bundle from `machineB` carrying `s3` with tokens, then
   a bundle carrying `s3` usage-unavailable: the second is `unchanged`.
5. Fleet repair: set `fleet_metadata_valid = 0` on the stored `s1` row with a
   raw `bun:sqlite` write in the test (the existing tests open the database
   the same way at `:2758`), import the usage-unavailable row: `row_json`
   still holds the tokens.
6. Corrupt neighbour: store rows `s4` (valid) and `s5`, then overwrite
   `s5.row_json` with `'{'` through a raw write. Import a batch carrying
   usage-unavailable rows for `s4` and `s5` and a new real row `s6`: the
   import succeeds (no throw), `s4` and `s5` are `unchanged` and untouched,
   `s6` is inserted. A peer-merge preview over the same store also succeeds.
7. Incoming retirement: a peer holds an active real copy of `s7`; import a
   bundle row for `s7` with `status: 'deleted'` and `usageUnavailable: true`:
   classified `deleted`, the peer's copy is retired.

**Verify**: `bun run --cwd packages/usage-store test src/index.test.ts -t "usage-unavailable rows never replace"` → cases 1, 2, 4, 5 and 6 fail, cases 3 and 7 pass.

**A2. Load the stored flag.** In `ExistingRow` add
`usage_unavailable: number | null`; in `loadExistingRows` select
`CASE WHEN json_valid(row_json) THEN json_extract(row_json, '$.usageUnavailable') END AS usage_unavailable`
(never a bare `json_extract`: it raises on a malformed row). When
`classifyMergeRows` records an incoming row into `existingRows` (`:332-345`),
set `usage_unavailable` from the incoming row (`row.usageUnavailable === true ? 1 : null`)
so two rows with one key in one batch classify consistently.

**A3. Add the guard as a named helper** next to `classifyMergeRows`:

```ts
/** An active degraded observation (usage unavailable) never replaces a stored row that is not one (ADR 0089, amended). */
const keepsStoredRow = (existing: ExistingRow | undefined, row: SerializedMergeRow): boolean =>
  existing !== undefined &&
  row.status === 'active' &&
  row.usageUnavailable === true &&
  existing.usage_unavailable !== 1;
```

In `classifyMergeRows`, before the classification chain, when
`keepsStoredRow(existing, row)` return
`{ classification: 'unchanged', fleetProjectionChanged: false, repairFleetMetadata: false, reportProjectionChanged: false, row }`
plus a new boolean `kept: true` on `ClassifiedMergeRow` (false on every other
path), and do not update `existingRows` for that row. In
`writeClassifiedMergeRows`, `continue` before any statement when `kept` is
true, including the RTK contribution. `summarizeClassifications` is unchanged
(the row counts as `unchanged`).

**Verify**: the A1 command → all seven cases pass. `bun run --cwd packages/usage-store test` → all pass.

**A4. Engine regression through the real Claude source.** Create
`packages/usage-engine-runtime/src/collected-usage-preservation.integration.test.ts`,
modelled on `codex-work-chain.integration.test.ts:1-15, 98-112`
(`createScheduledSourceRegistry({ ...isolatedSourceOptions, machine, dbPath, now })`
provided with `LocalHistoryStorage` from `createLocalHistoryStorage(home)` on
a `mkdtempSync` home, `registry.get('claude.sessions')`, `source.run({ reportProgress: () => Effect.void })`).
Fixture, all synthetic, under the temp home:
- `.claude/projects/-work-fixture/<uuid>.jsonl` with one user record and one
  assistant record (`message.id`, `requestId`, `model: 'claude-sonnet-4-6'`,
  `usage: { input_tokens: 1200, output_tokens: 800, cache_read_input_tokens: 5000, cache_creation_input_tokens: 300 }`),
  both with `sessionId`, `cwd`, `timestamp`, `uuid`.
- `.claude/history.jsonl` with one line
  `{ display: 'Build the usage report', pastedContents: {}, timestamp: <ms>, project: <cwd>, sessionId: <uuid> }`.
Tests:
1. Pass 1 stores the row (token total 7,300). Delete the transcript. Pass 2 on
   the same source: `changed` is `false`; the stored row (through
   `queryReportRows` from `@ai-usage/usage-store/testing`) still has 7,300
   tokens and model `claude-sonnet-4-6`, and has no `usageUnavailable`.
   Why `changed` must be `false` here: the other inputs of `changed`
   (`source-adapters.ts:808-816`) cannot move in this fixture. It has no skill
   use, so no observation is inserted or updated, and
   `importedObservations.stateChanged` compares only the rejected and
   truncated counts of the collection state (`skill-observation-store.ts:463`,
   Claude's counts come from `claude.ts:479-485`), which stay 0; the transcript
   is absent, not retired, so `retired` is 0; work observations are Codex-only.
   The audit's reproduction confirms it: deleting the transcript and the
   history line together gave `changed: false`. If `changed` is `true` with the
   guard in place, report which input moved instead of loosening the assertion.
2. Same, but pass 2 on a new registry built over the same home and store
   (an engine restart).
3. A session that only `history.jsonl` names, never stored: pass 1 stores a
   usage-unavailable row with zero tokens (the fallback still works).
Run each test under `try { ... } finally { rmSync(home, { recursive: true, force: true }) }`
as `source-adapters.test.ts:3141` does.

**Verify**: `bun run --cwd packages/usage-engine-runtime test src/collected-usage-preservation.integration.test.ts` → 3 pass. Temporarily revert the A3 guard locally (do not commit the revert) and confirm tests 1 and 2 fail, then restore it.

**A5. Amend ADR 0089.** Append a section `## Amendment <execution date>: degraded observations`
stating the rule of design decision 1, why (NUM-01: a pruned transcript let
the history fallback replace stored usage), and the evidence (the store test
block and the engine test file). Update the status cell of the 0089 row in
`docs/adr/README.md`.

**Verify**: `rg -n "Amendment" docs/adr/0089-collector-declared-row-retirement.md` → one match.

**A6. Gates**: `bun x ultracite fix`, then `bun run verify` → exit 0.

### Done criteria (A)

- [ ] `bun run --cwd packages/usage-store test` and `bun run --cwd packages/usage-engine-runtime test` exit 0, with the 7 + 3 new tests.
- [ ] `rg -n "legacy, plan 127" packages/usage-store/src/local-rows.ts | wc -l` prints the same number as before the packet (4 at `bd020477`).
- [ ] `bun run verify` exits 0.
- [ ] `git status --short` lists only the in-scope files.

---

## Packet B: a Cursor export row rebuilt from a newer read is superseded

Applies only with operator decision 1 = option 1. Step B5 applies only with
operator decision 2 = option 1.

### Scope

In scope:
- `packages/local-collectors/src/collectors/index.ts` (`HarnessAdapterCollection` field and doc)
- `packages/local-collectors/src/collectors/cursor.ts` (`CursorCollectionResult`, `collectCursorResult`, a helper that rebuilds earlier rows; move it to a new `cursor-supersession.ts` beside it if `cursor.ts` would pass 1,000 lines)
- `packages/local-collectors/src/collectors/cursor-csv.ts` (`CursorCsvTurnsResult` gains `turnsByFile`: per file read, in read order, the turns it contributed before cross-file deduplication; clustering unchanged)
- `packages/local-collectors/src/db-collectors.test.ts`
- `packages/usage-store/src/local-rows.ts` (new `supersedeReproducedLocalRows`)
- `packages/usage-store/src/writer.ts`, `packages/usage-store/src/testing.ts` (export it next to `retireLocalRows`)
- `packages/usage-store/src/index.test.ts`
- `packages/usage-engine-runtime/src/source-adapters.ts` (`SessionPassCollection`, one call after `retireDeclaredSessions`, `changed`)
- `packages/usage-engine-runtime/src/collected-usage-preservation.integration.test.ts` (create if A has not landed, else extend)
- `docs/adr/<next>-reproduced-export-rows-are-superseded.md` (create), `docs/adr/README.md`
- `docs/local-store-upgrade.md` (one version-history paragraph)

Out of scope: `packages/report-core/src/merge-bundle.ts` (no identity change),
`cursor-reconcile.ts` and `cursor-csv.ts` clustering, the schema, every other
harness.

### Steps

**B1. Store tests first.** In `packages/usage-store/src/index.test.ts`, add
`describe('sessionless row supersession', ...)` beside the retirement block.
Rows: `harness: 'Cursor'`, `source: { harnessKey: 'cursor', sourceSessionId: null, artifactPath: '/fixture/a.csv' }`,
dates and tokens set per case. "Pair" means `{ row, supersededBy }` passed to
the new function. Cases:
1. Stored R1 `[10:00, 10:02]` 30 tokens and active R2 `[10:00, 10:04]` 45
   tokens; pair `{ row: R1, supersededBy: R2 }` with R1 identical to the stored
   row: R1 becomes `superseded`, `superseded_by` is R2's key, `queryReportRows`
   (active) returns only R2, `queryReportRows({ statuses: ['superseded'] })`
   returns R1 with `skipped: 0`, and the generations advance by one.
2. Same key, different content: the pair's `row` has R1's key but 25 tokens
   (the stored row aggregates other turns): untouched.
3. `supersededBy` not stored or not active: untouched.
4. Stored row with a `sourceSessionId`, a portable row from another machine,
   a Codex sessionless row and an already `deleted` row, each paired with an
   exact copy: all untouched.
5. Idempotence: the second identical call changes nothing and leaves the
   generations alone.
6. Reactivation: after case 1, `importLocalRows` with R1 again classifies it
   `updated` and it is active again (existing classifier).

**Verify**: `bun run --cwd packages/usage-store test src/index.test.ts -t "sessionless row supersession"` → fails to compile or fails (function missing).

**B2. Implement `supersedeReproducedLocalRows`** in `local-rows.ts`, shaped like
`retireLocalRows` (`:589-699`):

```ts
export interface SupersedeReproducedLocalRowsInput {
  readonly dbPath: string;
  readonly harnessKey: string;
  readonly machine: UsageMachine;
  /** Rows the collector rebuilt from turns read this pass, each with the emitted row holding those turns. */
  readonly pairs: readonly { readonly row: UsageRowWithOptionalSource; readonly supersededBy: UsageRowWithOptionalSource }[];
  readonly supersededAt?: Date;
}
export interface SupersedeReproducedLocalRowsResult {
  readonly skipped: number;     // stored JSON failed strict validation; left active
  readonly superseded: number;
  readonly unmatched: number;   // no stored active row with the same key and content; left as is
}
```

Inside `withUsageStoreWriter` and one `BEGIN IMMEDIATE`: for each pair, keep
it only if both rows are sessionless and of `input.harnessKey`; compute both
serialized rows with `prepareMergeRow(toSerializedMergeRow(row, input.machine)).row`
(the exact path `importLocalRows` takes, so key and content hash match what an
import would have stored); load the stored row by `row_key` with
`origin_machine_id = ? AND harness_key = ? AND source_authority = 'local-observed' AND status = 'active' AND source_session_id IS NULL`;
require `content_hash` equal to the rebuilt row's (else `unmatched`); require
the `supersededBy` key to be stored `active` (else `unmatched`); parse and
validate the stored JSON with `isSerializedMergeRow` (count `skipped`
otherwise; if plan 133 packet C has landed, parse through its stored-JSON
decoder instead of a new `JSON.parse`); then
rewrite `row_json`/`content_hash` with `status: 'superseded'` exactly as
`retireLocalRows` rewrites with `deleted` (`:666-673`), set
`status = 'superseded', superseded_by = ?, updated_at = ?`, re-validate fleet
metadata, and advance `generation` and `machine_fleet_generation` once when
`superseded > 0`. Do not touch `last_seen_at` (the row was not observed).
Keep each helper under the complexity cap of 20; no suppression. Export it
from `writer.ts` and `testing.ts` beside `retireLocalRows`.

**Verify**: the B1 command → 6 pass; `bun run --cwd packages/usage-store test` → all pass.

**B3. Collector rebuilds earlier rows.** Add to `HarnessAdapterCollection`
(`collectors/index.ts:37-56`):

```ts
  /**
   * Sessionless rows an earlier pass may have stored, rebuilt exactly from turns read in THIS pass,
   * each paired with the emitted row that now holds those turns. The store supersedes a stored row
   * only when its key and content equal `row` (ADR <next>). Absent means "supersede nothing".
   */
  supersededSessionlessRows?: readonly { readonly row: CollectorRow; readonly supersededBy: CollectorRow }[];
```

In `cursor-csv.ts`, record per file read, in read order, the turns it yielded
before the cross-file `seen` filter (`turnsByFile`); keep `turns` exactly as
today. In the Cursor collector, when the CSV read returned `success` and the
database was absent (`dbPath` null) or read without failure, and at most 64
files were read: order the files by `fs.lstatSync(path).mtimeMs` (as
`claude.ts:321-327` reads fingerprints; ties broken by read order); for
k = 1 … n−1, take the first k files by mtime, re-apply the read-order
deduplication of `cursor-csv.ts:358-363` over those files only, run
`reconcileCursorRows(dbRows, prefixTurns, options)` with this pass's database
rows, and keep every sessionless result whose identity (`mergeRowIdentity`
through `toSerializedMergeRow` with any machine, since only the
machine-independent part is compared) is not among this pass's emitted
sessionless rows. Pair each with the one emitted sessionless row whose
`[date, endDate ?? date]` contains it; drop it when zero or several match.
Deduplicate pairs by rebuilt key. Over 64 files, emit no pairs and push a
warning `{ harness: 'cursor', operation: 'cursorCsv.supersessionSkipped' }`.
Add the field to `CursorCollectionResult` (`cursor.ts:67-76`) and to
`SessionPassCollection` (`source-adapters.ts:346-359`). Keep every new function
under the complexity cap; no suppression.

Collector tests in `db-collectors.test.ts`, modelled on the Cursor CSV tests at
`:1406` and `:1460` (`TestMemoryStorage`, `cursorCsv(...)`,
`runWithStorage(collectCursorResult(options), storage)`), with explicit
mtimes set through `utimesSync` on the written files:
1. Export A (10:00, 10:02) older than export B (A's turns + 10:04): one pair,
   whose `row` equals the row a run over A alone emits, `supersededBy` the
   10:00–10:04 row.
2. B's extra turn at 11:00 instead: one pair (the A-only 10:00–10:02 row,
   artifact A) only if its key differs from the emitted 10:00–10:02 row,
   otherwise none.
3. A configured CSV path whose content is replaced between two runs by a
   different export with other turns in the same interval: no pair names the
   old content (the old row cannot be rebuilt).
4. Database present but failing: no pairs.
5. 65 files: no pairs and the `cursorCsv.supersessionSkipped` warning.

**Verify**: `bun run --cwd packages/local-collectors test src/db-collectors.test.ts -t "Cursor"` → all pass, 5 new. If file mtimes cannot be set or read for the storage under test, STOP and report.

**B4. Engine calls the store.** In `source-adapters.ts`, after
`retireDeclaredSessions` (`:782-789`), when
`collection.supersededSessionlessRows` is present, normalize each pair's two
rows with the same `stripRtkContribution` and `stripProjectPath` maps applied
to emitted rows (`:773`), keep pairs whose normalized `supersededBy` is among
this pass's normalized rows, and call
`supersedeReproducedLocalRows({ dbPath, harnessKey, machine, pairs, supersededAt: input.now() })`
under `withPerfSpan(\`aiUsage.engine.${input.id}.supersedeReproducedLocalRows\`, ...)`,
map errors with `sourceFailure(input.id, cause)` like the retirement call, add
`superseded.superseded > 0` to `changed`, and add a
`{ operation: 'rowSupersession.storeRefused', rejectedRecords: skipped }`
warning when `skipped` is positive (`unmatched` is expected and not a warning). Keep the addition small (one helper
function is fine; prefer placing it beside `retireDeclaredSessions`).

Engine regressions in `collected-usage-preservation.integration.test.ts`
through the real `cursor.sessions` source: build the registry with
`configCwd: root` (a temp root holding `home/` and `state/inbox/` at mode
`0700`), stage each CSV with `stageCursorUsageExport({ filePath, kind: 'operator-file' }, { configCwd: root, inboxDirectory, operatorCwd: root })`
from `./input-file` (as `input-file.test.ts:187` does), no Cursor database
in the home. CSV header:
`Date,User,Kind,Model,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Cost`;
a turn line: `2026-07-30T10:00:00.000Z,user,On-Demand,gpt-5,0,10,0,5,0.01`
(15 tokens). Export A has turns at 10:00 and 10:02. Cases, each with pass 1
(A staged), pass 2 (B staged), pass 3 (nothing new):
1. B = A's turns + 10:04 (extends the cluster): after passes 2 and 3 the
   active Cursor token total is 45 and one row is `superseded`.
2. B = A's turns + 11:00 (a separate cluster), with B's managed name sorting
   before A's: active total 45 (30 + 15), one row superseded. To force the
   order, append a zero-token `Included` line with a varying cost to B until
   `<sha256-prefix-12>-<name>.csv` of B sorts before A's; zero-token lines are
   skipped by the parser and only change the digest.
3. Replaced configured CSV (finding of the review round): configure
   `cursor.usageExportPaths: ['<root>/export.csv']` in an `ai-usage.config.ts`
   under `root` instead of staging, write A there for pass 1, overwrite it with
   a different export holding turns at 10:00 and 10:03 (other tokens) for
   pass 2: the pass-1 row stays `active` (no row superseded), documenting that
   a row whose turns are no longer read is never hidden. If the config file
   cannot be placed in the temp root without touching the operator's
   configuration, use `TestMemoryStorage` for this case in
   `db-collectors.test.ts` instead and say so.

**Verify**: `bun run --cwd packages/usage-engine-runtime test src/collected-usage-preservation.integration.test.ts` → all pass.

**B5. No orphans from a failed database read** (operator decision 2 = option 1).
In `collectCursorResult`, when `dbPath` is set and `dbResult._tag === 'failure'`,
skip `reconcileCursorRows` for CSV turns and push a warning with
`harness: 'cursor'`, `operation: 'cursorCsv.deferred'` and the message
`Cursor CSV export not reconciled: the Cursor database could not be read`.
Replace the test `db-collectors.test.ts:1538` ("keeps Cursor CSV import when
Cursor database read fails") by one asserting zero rows, `status: 'warning'`,
and both warnings. Check that the warning operation passes
`sanitizeSourceWarnings` unchanged (see `source-warnings.test.ts`); if the
sanitizer needs a known-operation list, extend it in the same way as
`rowRetirement.emittedAndRetired`.

**Verify**: `bun run --cwd packages/local-collectors test src/db-collectors.test.ts` → all pass.

**B6. ADR and upgrade note.** Create the ADR (format of ADR 0089: Status,
Date, Extends 0089 and 0075; Context with the NUM-02 mechanism and the
reproduction figures; Decision = design decisions 3 and 4; Consequences:
duplicates of the reproduced shape superseded on the first pass, a superseded
row reactivates if emitted again, and the residuals of decision 3 stated as a
known double count; Rejected alternatives: interval containment (hides usage
when a configured CSV is replaced), re-keying on start, absence-based
replacement of the whole sessionless set; the full fix (stored turn sets,
schema 6) named as future work; Evidence: the tests). Add its row to
`docs/adr/README.md`. In `docs/local-store-upgrade.md` "Version history", add
one paragraph: no schema change; the first Cursor pass marks `superseded` the
export rows it can rebuild exactly from current exports, which lowers Cursor
totals by those duplicates only; back up first (see Backup); packet D, check
D3, gives an upper bound beforehand.

**Verify**: `rg -n "superseded" docs/local-store-upgrade.md docs/adr/README.md` → matches in both.

**B7. Gates**: `bun x ultracite fix`, `bun run verify` → exit 0.

### Done criteria (B)

- [ ] The 6 store, 5 collector and 3 engine tests exist and pass; the B5 test replaced the old one (if option 1).
- [ ] `git diff main -- packages/report-core/src/merge-bundle.ts` is empty.
- [ ] Plan 142's frozen identity tests, if landed, pass unchanged.
- [ ] `bun run verify` exits 0; `git status --short` lists only in-scope files.

---

## Packet C: merge bundles carry retired and superseded rows

### Scope

In scope:
- `packages/usage-store/src/report-rows.ts` (`readReportRows` internals, `assertLocalMergeBundleRowBudget`, `queryLocalMergeBundle`, `exportLocalMergeBundle`)
- `packages/report-core/src/merge-bundle.ts` (`createUsageMergeBundle` input only)
- `packages/usage-store/src/local-rows.ts` (one classifier case)
- `packages/usage-store/src/index.test.ts`, `packages/report-core/src/merge-bundle.test.ts` (or the existing report-core test that covers `createUsageMergeBundle`; find it with `rg -ln "createUsageMergeBundle" packages/report-core/src`)
- `docs/adr/0089-collector-declared-row-retirement.md` (second dated amendment), `docs/adr/README.md`
- `CONTEXT.md` ("Merge bundle" entry: one sentence)

Out of scope: `QueryRowsResult` shape, bundle version, the web `/sync` UI, the
control contract.

### Steps

**C1. Tests first** in `packages/usage-store/src/index.test.ts`, new
`describe('merge bundles carry retirements', ...)`, modelled on the export test
at `:352` and the retirement block at `:2750`:
1. Machine A store: import `keep`, `retire-me`; export bundle 1 (both active).
   Machine B store imports bundle 1. A retires `retire-me` (`retireLocalRows`)
   and exports bundle 2: bundle 2 has `retire-me` with `status: 'deleted'`.
   B imports bundle 2: preview and import both report `deleted: 1`; B's
   active report no longer has `retire-me`; B's `statuses: ['deleted']` read
   has it with `skipped: 0`.
2. Machine C (never imported bundle 1) imports bundle 2: `retire-me` is
   `unchanged`, not stored (raw count of `usage_rows` for that key is 0).
3. Budget: with `MAX_PORTABLE_USAGE_ROWS` not reachable in a test, assert
   through a store whose active rows fit but whose active + deleted rows are
   counted: call the export and check the bundle row count equals all
   local-observed rows of the machine, and that `queryLocalMergeBundle` and
   `exportLocalMergeBundle` return the same rows and statuses.
4. Rows of other machines (portable) and portable rows of A held by B are not
   exported by B (unchanged behaviour).
5. Known limit, pinned: B imports bundle 2 (the retirement) and then the
   older bundle 1: `retire-me` is active again (`updated: 1` in the preview
   and the import). The classifier has no ordering by source time
   (`local-rows.ts:289-304`); the preview shows the rollback before confirm.
   The test asserts this behaviour so a later fix changes it on purpose.
If packet B has landed, add a superseded row to case 1 and expect
`superseded: 1` on B.

**Verify**: `bun run --cwd packages/usage-store test src/index.test.ts -t "merge bundles carry retirements"` → cases 1–3 fail.

**C2. Carry the status.** (If plan 133 packet C has landed, keep its decoder
for the stored JSON; otherwise 133 C absorbs this reader.) In `report-rows.ts`, add `status` to the selected
columns and to an internal record type (extend `StoredRowRecord` in
`stored-usage-row.ts` only if it stays internal to the store), split
`readReportRows` into an internal reader that returns `{ row, sourceAuthority, status }[]`
and the existing public mapping, so `QueryRowsResult` is unchanged. Bundle
paths read `statuses: ['active', 'superseded', 'deleted']`. In
`createUsageMergeBundle`, accept `rows` items as today plus an optional
parallel `statuses?: readonly UsageRowStatus[]` (same pattern as
`sourceAuthorities` beside `rows` in `report-data/src/index.ts:187-193`); throw
when its length differs from `rows`; pass `statuses[index] ?? 'active'` to
`toSerializedMergeRow`. Count all three statuses in
`assertLocalMergeBundleRowBudget` (`report-rows.ts:162-191`).

**C3. Do not store a tombstone for an unknown row.** In `classifyMergeRows`,
when `existing` is undefined and `row.status !== 'active'`, classify
`unchanged` with `kept: true` (the flag from packet A; add it here if A has
not landed) so nothing is written.

**Verify**: C1 command → all pass; `bun run --cwd packages/usage-store test` and `bun run --cwd packages/report-core test` → all pass.

**C4. Docs.** Second dated amendment to ADR 0089: retired (and superseded)
local rows travel in merge bundles with their status; an importer retires its
portable copy; a non-active row it never held is not stored; known limit:
importing an older bundle after a newer one re-activates a retired row,
because the classifier does not order rows by source time (`local-rows.ts:289-304`)
and tombstones for unknown rows are not kept; the `/sync` preview shows it as
`updated` before confirmation. Ordering by the bundle's `generatedAt` per origin
machine needs a stored per-machine watermark and is left to a later plan. One sentence in
`CONTEXT.md` "Merge bundle": "It carries retired and superseded rows with
their status, so a retirement on one machine reaches the machines that merged
an earlier bundle."

**C5. Gates**: `bun x ultracite fix`, `bun run verify` → exit 0.

### Done criteria (C)

- [ ] 5 new store tests pass; `rg -n "USAGE_MERGE_BUNDLE_VERSION = 3" packages/report-core/src/merge-bundle.ts` → one match.
- [ ] `rg -n "rows: CollectedUsageRow\[\];" packages/usage-store/src/report-rows.ts` still matches (`QueryRowsResult` unchanged).
- [ ] `bun run verify` exits 0; `git status --short` lists only in-scope files.

---

## Packet D: operator-run, read-only checks on a copy of real data

For the operator only. The executor does not run this packet. Every command
reads copies in a private scratch directory; nothing writes the live store or
a harness directory. Needs `sqlite3` (3.38 or later, for `json_extract` and
`VACUUM INTO`), `jq` and, for D5, `zstd`.

**D0. Make the copies.**

```sh
CHECK=$(mktemp -d) && chmod 700 "$CHECK"
sqlite3 "file:$HOME/.config/ai-usage/usage-store.sqlite?mode=ro" "VACUUM INTO '$CHECK/store.sqlite'"
cp -a "$HOME/.claude/projects" "$CHECK/claude-projects"
mkdir -p "$CHECK/codex" && cp -a "$HOME/.codex/sessions" "$HOME/.codex/archived_sessions" "$CHECK/codex/" 2>/dev/null
```

`VACUUM INTO` from a read-only connection yields a consistent snapshot while
the engine runs (WAL). If `AI_USAGE_DATABASE_PATH` is set, use that path. For
D2 also pick the newest backup made before the transcripts in question were
purged (for example under `$HOME/.config/ai-usage/backups/`) and copy it to
`$CHECK/backup.sqlite` the same way.

**D1. NUM-01 suspects without a backup.** Claude rows that are now
usage-unavailable but were rewritten after they were first stored:

```sh
sqlite3 "$CHECK/store.sqlite" "SELECT COUNT(*) FROM usage_rows WHERE harness_key='claude' AND status='active' AND source_authority='local-observed' AND json_extract(row_json,'\$.usageUnavailable')=1 AND updated_at > first_seen_at;"
```

**D2. NUM-01 losses recoverable from a backup.**

```sh
sqlite3 "$CHECK/store.sqlite" "ATTACH '$CHECK/backup.sqlite' AS b; SELECT COUNT(*), SUM(o.token_total) FROM b.usage_rows o JOIN main.usage_rows n ON n.row_key=o.row_key WHERE n.harness_key='claude' AND json_extract(n.row_json,'\$.usageUnavailable')=1 AND json_extract(o.row_json,'\$.usageUnavailable') IS NULL AND o.token_total>0;"
```

A non-zero count is usage packet A cannot bring back: operator decision 3.

**D3. NUM-02 duplicates by interval containment** (an upper bound: packet B
supersedes only the subset it can rebuild exactly; two rows
with the same interval and tokens also pair both ways):

```sh
sqlite3 "$CHECK/store.sqlite" "SELECT COUNT(DISTINCT s.row_key), SUM(s.token_total) FROM usage_rows s JOIN usage_rows e ON e.origin_machine_id=s.origin_machine_id AND e.harness_key='cursor' AND e.source_session_id IS NULL AND e.status='active' AND e.source_authority='local-observed' AND e.row_key<>s.row_key AND json_extract(s.row_json,'\$.date')>=json_extract(e.row_json,'\$.date') AND COALESCE(json_extract(s.row_json,'\$.endDate'),json_extract(s.row_json,'\$.date'))<=COALESCE(json_extract(e.row_json,'\$.endDate'),json_extract(e.row_json,'\$.date')) AND s.token_total<=e.token_total WHERE s.harness_key='cursor' AND s.source_session_id IS NULL AND s.status='active' AND s.source_authority='local-observed';"
```

**D4. Cursor residual: export rows overlapping session rows** (the case
packet B does not cover: turns that moved between an orphan cluster and a
composer session, or orphans stored during a failed database read):

```sh
sqlite3 "$CHECK/store.sqlite" "SELECT COUNT(DISTINCT o.row_key), SUM(o.token_total) FROM usage_rows o JOIN usage_rows s ON s.origin_machine_id=o.origin_machine_id AND s.harness_key='cursor' AND s.source_session_id IS NOT NULL AND s.status='active' AND json_extract(o.row_json,'\$.date')<=COALESCE(json_extract(s.row_json,'\$.endDate'),json_extract(s.row_json,'\$.date')) AND COALESCE(json_extract(o.row_json,'\$.endDate'),json_extract(o.row_json,'\$.date'))>=json_extract(s.row_json,'\$.date') WHERE o.harness_key='cursor' AND o.source_session_id IS NULL AND o.status='active';"
```

A large count justifies a follow-up plan for this residual.

**D5. NUM-15 item 1: Claude messages shared across transcripts.** The
collector deduplicates `message.id:requestId` per transcript only
(`packages/local-machine/src/claude-session-facts.ts:779-782`) and copies with
the same file name across `subagents/` folders (`claude.ts:772-806`). Count
keys present in transcripts with different file names:

```sh
find "$CHECK/claude-projects" -name '*.jsonl' -print0 | while IFS= read -r -d '' f; do
  b=$(basename "$f" .jsonl)
  jq -R -r --arg b "$b" 'fromjson? | select(.type=="assistant" and (.message.id|type)=="string") | "\($b)\t\(.message.id):\(.requestId // "")\t\((.message.usage.input_tokens//0)+(.message.usage.output_tokens//0)+(.message.usage.cache_read_input_tokens//0)+(.message.usage.cache_creation_input_tokens//0))"' "$f"
done | sort -u > "$CHECK/claude-keys.tsv"
cut -f1,2 "$CHECK/claude-keys.tsv" | sort -u | cut -f2 | sort | uniq -d | wc -l
```

Non-zero means a resumed or forked session counts a replayed prefix twice;
the third column gives the token weight of those keys.

**D6. NUM-15 item 2: Codex threads split across rollouts.** The emitted row
is the last rollout by start (`packages/local-collectors/src/codex-history.ts:1399-1410`),
lineage uses the largest counter (`:1302-1312`). List ids with more than one
rollout and the last cumulative total of each file:

```sh
find "$CHECK/codex" -name 'rollout-*.jsonl*' | sed -E 's/.*-([0-9a-f-]{36})\.jsonl(\.zst)?$/\1 &/' | sort > "$CHECK/codex-files.txt"
cut -d' ' -f1 "$CHECK/codex-files.txt" | uniq -d > "$CHECK/codex-split-ids.txt"; wc -l < "$CHECK/codex-split-ids.txt"
grep -F -f "$CHECK/codex-split-ids.txt" "$CHECK/codex-files.txt" | while read -r id f; do
  case "$f" in *.zst) r="zstd -dc";; *) r="cat";; esac
  printf '%s\t%s\t' "$id" "$(basename "$f")"
  $r "$f" | jq -R -r 'fromjson? | select(.payload.type=="token_count") | .payload.info.total_token_usage.total_tokens // empty' | sed -n '1p;$p' | paste -sd' '
done
```

Compare, per id, the first and last totals of each file with the stored row
(`SELECT token_total FROM usage_rows WHERE harness_key='codex' AND source_session_id='<id>'`).
If a later file restarts near zero while an earlier one ended high and the
stored row matches the later file only, the earlier usage is lost: write a
follow-up plan.

**D7. Clean up**: `rm -rf "$CHECK"`. Record the figures (counts and token
sums only, no paths or prompt text) in the plan's execution note.

---

## Test plan (all packets)

- Store behaviour through `@ai-usage/usage-store/writer` and
  `@ai-usage/usage-store/testing` on `mkdtempSync` stores, modelled on
  `packages/usage-store/src/index.test.ts:2750-2830`.
- Real sources on a temporary home through `createScheduledSourceRegistry`
  with `isolatedSourceOptions` (`packages/usage-engine-runtime/src/source-test-fixtures.ts:5-14`),
  modelled on `codex-work-chain.integration.test.ts`. The scenarios are the
  ones reproduced by the audit: pruned transcript on the same and a fresh
  source instance, history-only session, extending export, earlier-sorting
  export, missing input.
- Collector behaviour through `TestMemoryStorage` in
  `packages/local-collectors/src/db-collectors.test.ts`.
- No `.only`/`.skip`; no test reads a source file; fixtures are synthetic.

## STOP conditions

- Any step would change `mergeRowIdentity`, `stableIdentityParts`,
  `USAGE_STORE_SCHEMA_VERSION`, `USAGE_MERGE_BUNDLE_VERSION` or the control
  contract keys in `usage-engine-control/src/contracts.ts:1458-1484`.
- A new `legacy, plan 127` suppression would be needed.
- An existing test outside this plan's new blocks starts failing and the
  cause is not the B5 behaviour change (for example a merge preview count, a
  served-revision test, or a frozen identity from plan 142).
- `isSerializedMergeRow` rejects a row written by `supersedeReproducedLocalRows`
  or by the packet C export (`skipped > 0` in a test read).
- Packet B with operator decision 1 not equal to option 1.
- Any need to read `$HOME/.config/ai-usage`, `$HOME/.claude`, `$HOME/.codex`
  or a Cursor installation from a test or a script.

## Maintenance notes

- Packet A covers only rows flagged `usageUnavailable`. A real row with fewer
  tokens than the stored one still replaces it, by design (a corrected parse
  can lower a total). If a harness starts rewriting transcripts with fewer
  records, that is a new finding.
- Packet B's residuals, documented in its ADR: it never hides usage, but it
  leaves double counts it cannot prove. A stored export row stays active when
  it cannot be rebuilt from this pass's files: an input it was built from is no
  longer read or has changed (including a replaced configured CSV), the
  composer windows differed when it was built (packet D, check D4), or file
  mtimes do not follow staging order. The full fix is a stored turn set per
  export row (operator decision 1, option 2, schema 6).
- Reviewers: check that every status write rewrites `row_json` and
  `content_hash` together, that guarded rows write nothing at all, and that
  `changed` reflects supersession so the engine publishes.
- Plan 146 (collection seams) and plan 145 (store unit of work, `changed:`
  sites) touch the same files and come after this plan. Plan 133 (one JSON
  column decoder) may move the stored-row parsing used here; plan 155 is the
  first reader of retired and superseded rows in the UI.
- Packet D's results decide two possible follow-up plans (Claude cross-file
  dedupe, Codex split threads) and whether to recover NUM-01 losses.
