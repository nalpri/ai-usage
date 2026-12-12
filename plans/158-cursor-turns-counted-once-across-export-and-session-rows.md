# Plan 158: Count each Cursor export turn once, whichever row holds it

> **Executor instructions**: This plan has three code packets (A, B, C) and
> one operator-run packet (D). Execute the code packets in the order A, B, C,
> one branch each, inside each packet's write scope. Run every verification
> command and confirm the expected result before the next step. If a STOP
> condition occurs, stop and report; do not improvise. Never open a real store,
> a real harness history directory or anything under `$HOME/.config/ai-usage`:
> every test runs on a temporary directory. Packet D is for the operator only;
> do not run it. When done, update this plan's status row in `plans/README.md`,
> unless the orchestrator that dispatched you said it maintains the index.
>
> **Drift check (run first)**:
> `git diff --stat e96531fa..HEAD -- packages/local-collectors/src/collectors/cursor.ts packages/local-collectors/src/collectors/cursor-reconcile.ts packages/local-collectors/src/collectors/cursor-csv.ts packages/local-collectors/src/collectors/index.ts packages/usage-store/src/local-rows.ts packages/usage-store/src/migration.ts packages/usage-store/src/writer.ts packages/usage-store/src/testing.ts packages/usage-engine-runtime/src/source-adapters.ts packages/report-core/src/types.ts packages/report-core/src/report-budgets.ts packages/report-core/src/merge-bundle.ts docs/adr/0098-reproduced-export-rows-are-superseded.md docs/adr/0094-engine-owned-store-backup-and-pre-migration-snapshot.md`
> If any of these changed, compare the "Current state" excerpts of the packet
> you execute against the live code. A mismatch in a cited symbol is a STOP.
> A changed line number alone is not.

## Status

- **Priority**: P1
- **Effort**: M overall (A: M, B: S–M, C: M, D: operator, about one hour on
  each of two machines)
- **Risk**: MED. The change lowers stored Cursor totals on the machine that
  collected them, on the first Cursor pass after the upgrade. Other machines get
  the change through a merge bundle, whose `/sync` preview shows it before
  confirmation. Every rule supersedes a row only on proof. A row it cannot
  prove stays active, and a recorded row becomes active again when a later
  pass leaves one of its turns counted nowhere.
- **Depends on**: plan 129 packets B and C and plan 133 packet A. Both are on
  `plans-wave-b-data-correctness`, pull request #119, not merged at planning
  time. Execute after that branch is on `main`, and rebase on it. Plan 142
  packet A (frozen identities) must pass unchanged: no packet changes a row key.
- **Category**: bug (data correctness)
- **Planned at**: commit `e96531fa` (head of `plans-wave-b-data-correctness`),
  2026-12-05
- **Origin**: plan 129 packet D, check D4 (2026-12-05); the future work of
  ADR 0098; the measurement below.
- **ADR**: [0100](../docs/adr/0100-source-turn-records-prove-cursor-duplicates.md),
  drafted with this plan (status Proposed). Number 0099 is left to the parallel
  Claude cross-transcript dedupe plan. Re-check both numbers when merging, as
  `plans/README.md` asks.

## Why this matters

The usage store is the operator's only durable record of Cursor usage, and the
other machine's Cursor numbers are wrong today. Plan 129 stopped one kind of
double count: an export row that a newer export rebuilds exactly. It left a
larger one. When the turns of a stored row now sit in another row, both rows
stay active and the turns count twice. That happens to a sessionless export row
whose turns a composer session now holds, and to a session row whose turns
became an export row. On the other machine's data, the export rows overlapping
session rows carry 729 M tokens, about 19 % of that machine's Cursor total. For
140 sessions, the overlapping export rows reproduce the session's tokens and
call count to the unit. After this plan, a Cursor row that a pass no longer
emits is superseded when every turn it holds is proved to be held by a row of
that pass. The proof comes from a record of its turns, or, for rows stored
before this plan, from an exact match of its totals. A row whose turns are no
longer read stays active. A superseded row becomes active again when a later
pass leaves one of its recorded turns counted in no active row. Usage stays
hidden in two cases only. The first is an exact collision on the legacy rule's
compared fields (design decision 3), the residual ADR 0098 already accepts.
The second is a row ADR 0098 superseded, which has no record and is never
reactivated (see "Maintenance notes").

## Measurement (2026-12-05, counts only)

Taken on a `VACUUM INTO` copy of the real store in an owner-only scratch
directory, read with `bun:sqlite` in read-only mode, then deleted. Nothing
wrote the real store. The real engine still runs code from before plan 129, so
every stored row is active. "The other machine" is the single origin of every
portable Cursor row.

| What | Rows | Tokens |
|---|---:|---:|
| Cursor rows in the store | 1,949 | |
| … local, this machine (all session rows without an export turn) | 87 | 17,749,736 |
| … portable, the other machine: sessionless with an export artifact | 1,497 | 2,783,222,376 |
| … portable: sessionless without an artifact (an older row shape, active 2025-08 to 2026-01) | 100 | 287,761,642 |
| … portable: session rows holding export turns | 212 | 717,777,686 |
| … portable: session rows without an export turn | 53 | 6,999,720 |
| D4: portable sessionless rows overlapping an active session row of the same origin (distinct rows) | 347 | 729,284,758 |
| … of which inside a session row's interval | 307 | 575,944,713 |
| … of which containing a session row's interval | 17 | 50,995,630 |
| … of which overlapping partially | 23 | 102,344,415 |
| Session rows involved in D4 | 211 | 716,855,375 |
| Session rows with export rows inside whose inside rows match their tokens and calls exactly | 140 of 168 | 439,484,123 |
| Session rows whose overlapping export rows match their tokens and calls exactly | 150 of 210 | 535,341,548 |
| Sessionless rows overlapping another sessionless row of the same origin | 154 | 386,734,648 |
| Older-shape rows overlapping a newer-shape export row | 61 | 229,995,098 |

More facts:

- 222 of the 347 D4 rows cover a single instant. None lies inside two session
  intervals. All 347 carry an export artifact.
- By active month, the D4 export rows add up exactly to the session rows'
  tokens: 53,989,488 in 2026-03, 31,459,293 in 2026-04, 7,385,508 in 2026-05
  and 20,942,060 in 2026-06. The two figures are within 3 % of each other from
  2025-12 to 2026-02.
- The other machine's last bundle reached this store on 2026-12-01. Its
  sessionless rows are active up to 2026-06, and it has session rows up to
  2026-11. So it still collects and still sends bundles, and its Cursor
  database was readable after June 2026.
- Size of a per-row turn record: sessionless rows hold 6,836 calls in all
  (p50 1, p90 6, p99 74, max 351); session rows holding export turns hold 616
  (max 18). At about 33 bytes per turn, records for the whole store take about
  250 KB.

The current reconciliation cannot emit a sessionless row inside a session row's
interval. A turn inside `[date, endDate]` of a session row is inside that
composer's window (`cursor-reconcile.ts:18-33`) and is assigned to the nearest
window that contains it (`:104-133`). So in each of the 307 pairs, one side is
stale. Either the export rows were built while the pass saw no window, or the
session rows stayed behind after their composer left the Cursor database. The
store cannot tell which, but the collector of the other machine can. This
machine has no Cursor export of its own: its 87 Cursor rows are session rows
without an export turn.

## Packet status

| Packet | What | Branch | Status |
|---|---|---|---|
| A | Store: source turn records and held-turn supersession; ADR 0098 limited to unrecorded rows | `fix/source-turn-records-store` | MERGED to main as #135 (`9929579e`, 2026-12-06) |
| B | Cursor collector declares which emitted row holds each export turn | `fix/cursor-declares-held-turns` | MERGED to main as #135 (`9929579e`, 2026-12-06) |
| C | Engine wiring, end-to-end regressions, ADR 0100 accepted, upgrade note | `fix/cursor-held-turn-supersession` | MERGED to main as #135 (`9929579e`, 2026-12-06) |
| D | Operator-run: counts and upgrade on the other machine, then the bundle on this machine | none (no code) | TODO |

Order: A, then B (it imports the type A adds), then C (it needs both). Cut each
branch from the previous one once it has merged, or from `main` with the
earlier packets merged. D runs only after C is merged and the other machine
runs a build that contains it.

## Findings covered

| Label | Statement | Resolved by | Evidence |
|---|---|---|---|
| D4 (plan 129) | Export rows overlap session rows of the same origin: 347 rows, 729 M tokens; ADR 0098 does not cover them | A + B + C, then D on the origin machine | Measurement above; per-session exact equality for 140 sessions |
| ADR 0098 residual of 2026-12-05 | Supersession proves equal aggregates, not equal turns: a replaced configured export can make a row with other turns look rebuilt, an undercount | A (step A4) for every row recorded after this plan; C flips the pinned engine test | `collected-usage-preservation.integration.test.ts:290-319` |
| Stale session rows (found here) | A session row stays active after its composer left the database while its turns became an export row | A + B + C (operator decision 2) | Same geometry as D4; the store cannot tell which side is stale |
| Older-shape export rows (found here) | 61 rows of an older shape overlap newer export rows (230 M tokens, upper bound) | The legacy rule supersedes the ones it proves; D counts what remains | Measurement above |

## Current state

### How export turns become rows

`packages/local-collectors/src/collectors/cursor-reconcile.ts` (150 lines):

- `cursorSessionWindows` (`:18-33`) gives each composer the window
  `[start − reconcileWindowMs, min(next start − 1, start + maxSessionSpanMs)]`.
  The defaults are 3 and 60 minutes (`cursor.ts:178-182`).
- `reconcileCursorSessions` (`:96-150`) assigns each turn to the nearest window
  that contains it (`:131`) or makes it an orphan (`:126`). It merges each
  composer's turns into its session (`mergeClusterIntoSession`, `:37-68`) and
  clusters the orphans into sessionless rows (`sessionFromCluster`, `:70-94`).
  It returns `[...cursorOutput, ...newSessions]` (`:149`). Each turn lands in
  exactly one output row, but the function does not return which.
- A merged session's usage is its turns only:

```ts
// packages/local-collectors/src/collectors/cursor-reconcile.ts:52-58 (abridged)
    model: cluster.dominantModel,
    ...(models ? { models } : {}),
    modelSegments: cluster.modelSegments,
    project: session.project ?? '',
    tokens: cluster.tokens,
    cost: actualCost(cluster.costActual),
    costQuota: cluster.costQuota,
```

A merged session keeps `date` (the composer start, `:46`), takes
`endDate: cluster.endDate` (the last turn, `:47`), and takes the artifact path
of its first turn (`:44`). A composer that receives no turn keeps its database
tokens and no artifact path.

`packages/local-collectors/src/collectors/cursor-csv.ts` (409 lines):

```ts
// packages/local-collectors/src/collectors/cursor-csv.ts:70-71
export const cursorCsvTurnKey = (turn: CursorCsvTurn): string =>
  `${turn.date.toISOString()}|${turn.model}|${tokenTotal(turn.tokens)}|${turn.costActual}|${turn.costQuota}`;
```

`dedupeCursorCsvTurns` (`:74-87`) keeps one turn per key across all files.
`clusterTurns` (`:346-362`) sorts turns and splits them at gaps larger than
`clusterGapMs`. `clusterFromTurns` (`:291-344`) sums tokens, costs, calls and
per-model segments.

`packages/local-collectors/src/collectors/cursor.ts` (885 lines, 5
`legacy, plan 127` suppressions):

- `reconcileCursorRows` (`:633-648`) wraps `reconcileCursorSessions`, and keeps
  a cached row object unchanged when the export did not touch it.
- `collectCursorCsv` (`:792-830`) reads the exports. When the database read
  failed, it returns no reconciled row and a `cursorCsv.deferred` warning
  (`:812-819`). Otherwise it reconciles and builds ADR 0098's pairs
  (`cursorExportSupersession`, `:747-790`).
- `collectCursorResult` (`:832-885`) returns `supersededSessionlessRows` only
  when `collectCursorCsv` produced them.

`packages/local-collectors/src/collectors/index.ts:54-59` documents
`HarnessAdapterCollection.supersededSessionlessRows`. Grep the field
(`rg -n supersededSessionlessRows packages --glob '!*.test.ts'`): it passes
through `cursor.ts` and `source-adapters.ts` only.

### Store: supersession today

`packages/usage-store/src/local-rows.ts` has 910 lines, against a cap of
1,000. Its supersession lives at `:758-910`: `prepareSupersessionStatements`,
`isSessionlessRowOf`, `storedFormOf`, `supersedeOnePair` and
`supersedeReproducedLocalRows`. Every one of its candidates must be sessionless:

```sql
-- packages/usage-store/src/local-rows.ts:768-772 (candidate statement)
    SELECT content_hash, row_json
    FROM usage_rows
    WHERE row_key = ? AND origin_machine_id = ? AND harness_key = ? AND source_authority = 'local-observed'
      AND status = 'active' AND source_session_id IS NULL
```

The status rewrite in `supersedeOnePair` (`:823-850`) decodes the stored JSON,
checks `isSerializedMergeRow`, recomputes the content hash with
`status: 'superseded'`, runs the `supersede` statement (`:773-777`, which needs
no sessionless condition), and re-validates fleet metadata. The function is
exported from `writer.ts:120` and `testing.ts:14`.

The JSON of a merge row is a strict allowlist:

```ts
// packages/report-core/src/merge-bundle.ts:57
const MERGE_ROW_KEYS = new Set([...SERIALIZED_USAGE_ROW_KEYS, 'contentHash', 'rowKey', 'sourceFingerprint', 'status']);
```

`isSerializedUsageRowWithSource` checks `hasOnlyKeys(value, allowedKeys)`
(`serialized-usage-validation.ts:411-418`). So a row carrying a new field fails
validation in every binary that does not know the field. That covers peers
importing a bundle, and older readers re-validating stored rows
(`report-rows.ts`, ADR 0075 rule 3).

`usage_row_enrichments` (`migration.ts:215-228`) holds RTK contributions keyed
by `(row_key, source_id)`. The report read loads only RTK's source id
(`report-rows.ts:113-124`). CONTEXT.md defines an "Enrichment contribution" as
a value that report reads compose with the base row.

### Migration and snapshot

- `additiveFamiliesMissing` (`migration.ts:91-108`) lists the additive table
  families. A family is created when absent, under the current `user_version`
  (ADR 0075 rule 2). `review-attempt-schema.ts` is the pattern for a family
  file: table names, SQL, and a migrate function. It imports no store module.
- `MIGRATION_STEPS` (`migration.ts:823-845`) runs every step on every open. A
  step that returns `true` makes `migrate` call `beforeChange` (`:869-890`).
  The writer open wires that hook to the pre-migration snapshot
  (`connections.ts:89`, ADR 0094 decision 4).
- `migration-outcomes.test.ts:1047-1156` pins the full table and index list of
  a fresh schema 5 store. `FRESH_SCHEMA_DIGEST` (`:1161`) pins the SHA-256 of
  the fresh DDL, and its tripwire test (`:1240-1252`) fails on any DDL change
  until the digest is updated. `describe('families added under the same version')`
  (`:1595-1630`) proves that an existing store gains a missing family empty,
  other rows unchanged. `:1279-1320` covers reopening and versions.

### Engine: one Cursor pass

`packages/usage-engine-runtime/src/source-adapters.ts` has 2,629 lines, under a
file-level `legacy, plan 127` suppression, so add as few lines as possible.

- `SessionPassCollection` (`:347-361`) carries `supersededSessionlessRows`.
- `supersedeReproducedSessionRows` (`:650-681`) normalizes pairs with
  `stripProjectPath(stripRtkContribution(row))`, keeps those whose holder's
  `sessionRowFingerprint` (`:261`) is emitted, and calls the store under a perf
  span.
- The pass (`:813-870`) runs the import (`:821`), then
  `retireDeclaredSessions` (`:822-829`), then `supersedeReproducedSessionRows`
  (`:830-836`). `changed` adds `superseded > 0` (`:861`).

### The pinned residual

`packages/usage-engine-runtime/src/collected-usage-preservation.integration.test.ts:290-319`
asserts the ADR 0098 residual: a configured export replaced by an exactly
colliding cluster lets the stored row be superseded, leaving 60 active tokens
where the inputs once held 75. Its comment says that turn digests "would refuse
this". Packet C changes the assertion on purpose.

### Vocabulary and decisions to honour

- CONTEXT.md: "Usage row", "Session", "Merge bundle" (it "carries retired and
  superseded rows with their status"), "Store backup". "Round" lists "turn (as
  the reading unit)" under Avoid. An export turn is a billing record, not a
  reading unit, so packet C adds a "Source turn" entry that says so.
- ADR 0089: the collector declares, the store owns the mechanics, absence never
  retires, and a row emitted again becomes active through the ordinary import.
- ADR 0098: supersession is a status write. It never changes a key, leaves
  `last_seen_at` alone, and advances the generations once when a row changed.
- ADR 0075: rule 2 (additive tables keep the version), rule 3 (reads only
  widen), rule 5 (disposable stores prove code, not stores).
- ADR 0094: a migration step that reports work triggers the pre-migration
  snapshot.
- ADR 0009: only the engine writes the store.

## Operator decisions

1. **Rows stored before this plan (the legacy interval rule).** Every row in
   the D4 measurement predates this plan, so it has no turn record. Without a
   rule for such rows, this plan fixes only future duplicates.
   - Option 1 (recommended, written into the packets): supersede a row without
     a record when the turns held this pass inside its interval add up exactly
     to its call count, four token counts, actual and quota costs, per-model
     segments, and last instant, plus the first instant for a sessionless row
     (design decision 3). This is the same kind of proof as ADR 0098, which
     you accepted for plan 129: equal aggregates, not equal turns. But it
     compares less than ADR 0098, which matches the full content hash. It
     leaves out the artifact path, `costApprox` and `costKnown`. It allows a
     cost difference of 1e-9 relative. It compares only the model set for a
     row without segments. For a session row it skips the first instant,
     because that row's `date` is when the composer was created, not a turn.
     In exchange, it does not depend on file order. Its residual is a
     collision on the compared fields. That residual applies to legacy rows
     only, and the reactivation of design decision 2 does not undo it.
   - Option 2: no legacy rule. The 347 rows stay active, and only rows recorded
     after the upgrade are ever resolved.
   With option 2, skip the legacy parts of steps A1, A3 and C2, and note in
   ADR 0100 that legacy rows stay under ADR 0098 alone.
2. **Stale session rows.** A session row that a pass no longer emits (its
   composer left the database), whose turns are all held by other rows, still
   counts them.
   - Option 1 (recommended): supersede it like an export row. The tokens stay
     counted once, in rows that may carry no project or title.
   - Option 2: only sessionless rows are candidates. The stale side of a D4
     pair is then resolved only when it is the export row.
   With option 2, filter candidates to `source_session_id IS NULL` in A3, and
   drop the session cases of A1 and C2.
3. **Where the fix runs.** The 347 rows belong to the other machine. This
   machine cannot prove them: it has neither their turns nor their composer
   windows. The fix runs on the other machine, and its next merge bundle
   carries the statuses here (design decision 8). Packet D needs you on both
   machines. If the other machine no longer holds the exports that built a
   legacy row, it stays active. You can then export the Cursor usage CSV for
   the months concerned from the Cursor dashboard and import it on that machine
   (`cursor import <file>`), so the next pass can prove the row (packet D,
   step D4). Nothing is re-exported unless you choose to.

## Design decisions (binding on the executor)

1. **The source turn record.** A new table, additive under usage version 5:

   ```sql
   CREATE TABLE IF NOT EXISTS usage_row_source_turns (
     row_key TEXT PRIMARY KEY,
     harness_key TEXT NOT NULL CHECK (length(harness_key) > 0),
     turn_key_version INTEGER NOT NULL CHECK (turn_key_version > 0),
     row_content_hash TEXT NOT NULL CHECK (length(row_content_hash) = 64),
     turn_count INTEGER NOT NULL CHECK (turn_count > 0),
     turn_digest TEXT NOT NULL CHECK (length(turn_digest) = 64),
     turn_keys TEXT NOT NULL,
     recorded_at TEXT NOT NULL
   );
   ```

   It is a rowid table, not `WITHOUT ROWID`, because a record can hold
   kilobytes. `turn_keys` holds the sorted, distinct turn keys joined by `\n`.
   A turn key is 32 lowercase hex characters: the first 128 bits of the SHA-256
   of the collector's native key. For Cursor, that is `cursorCsvTurnKey`, under
   key version 1. `turn_digest` is the SHA-256 hex of `turn_keys`.
   `row_content_hash` is the content hash of the **active form** of the stored
   row the record describes. For an active row, that is its `content_hash`.
   For a superseded row, it is the hash of its stored JSON with
   `status: 'active'`, which is the hash the row had before it was superseded.
   A record is **valid** when four things hold:
   - its `row_content_hash` equals that hash;
   - its `turn_key_version` equals the declared version;
   - it splits into `turn_count` distinct keys, each matching
     `^[0-9a-f]{32}$`, in strictly ascending order;
   - its digest matches.

   A record with a stale content hash or another version is treated as
   absent. A record that fails the parse or the digest check is corrupt: it
   counts as `skipped`, its row keeps its status, and the legacy rule is not
   tried. No code of this plan deletes a record: a record is replaced only
   when its row is a verified holder again. A record
   is plain text, not JSON, so it adds no stored-JSON parse site (plan 133
   packet C). No record leaves the machine: merge bundles, served revisions and
   usage snapshots read `usage_rows` only. Bound: `MAX_SOURCE_TURNS_PER_ROW =
   65_536` in `packages/report-core/src/report-budgets.ts`. The measured
   maximum is 351. Why not the row JSON, a digest alone, a `usage_rows` column
   or `usage_row_enrichments`: see ADR 0100, "Rejected alternatives".
2. **Recorded rule.** A candidate is a stored row that is active,
   local-observed, of this machine and harness, and whose key this pass did not
   emit. A candidate with a valid record is decided by its record alone. When
   every recorded key is held by a verified holder (decision 5), it is
   superseded, and `superseded_by` names the holder of most of its keys, ties
   broken by the smallest row key. When some but not all of its keys are held,
   it counts as `partiallyHeld` and stays active. When none are held, it counts
   as `unmatched`.

   **Reactivation.** A supersession lasts only while it holds. A
   reactivation candidate is a stored row that meets three conditions:
   - it is superseded, local-observed, and of this machine and harness;
   - this pass did not emit its key;
   - it has a valid record, matched against its active form.

   A key is **counted** in any of three cases:
   - a verified holder holds it;
   - it is recorded in the valid record of another row of this machine and
     harness that is active after this pass's supersessions, or that this
     step has already reactivated;
   - it is recorded in the record, even a stale one, of a row this pass
     emitted that holds no turn. A composer whose turns left the input comes
     back with its database tokens (`cursor-reconcile.ts:147`,
     `cursor.ts:640-647`), and the import overwrites the merged session with
     them. Those tokens stand for the same requests, so reactivating the rows
     it superseded would count those requests twice.

   Candidates are decided in ascending row-key order. Each reactivated row's
   keys are counted before the next candidate is decided, so two superseded
   rows that recorded the same lost key are not both reactivated. A
   candidate with any recorded key that is not counted is reactivated. Its JSON
   is rewritten with `status: 'active'` and a recomputed content hash, which
   must equal the record's `row_content_hash` (otherwise `skipped`). Its
   `superseded_by` is cleared, its fleet metadata is re-validated as the
   forward rewrite does (the update trigger clears it, `migration.ts:664-670`),
   `last_seen_at` is left alone, and it counts as `reactivated`.

   This covers a pass whose inputs shrank. For example, a narrower export
   replaced the configured one, and the session row that held the superseded
   row's turns now holds fewer of them. The reactivated row is then
   `partiallyHeld` on the next pass: the turns still held elsewhere count
   twice, and none counts nowhere. A row that ADR 0098 superseded has no
   record of its active form (decision 4), so this rule never reactivates it.
3. **Legacy interval rule** (operator decision 1). A candidate without a valid
   record qualifies when it is sessionless, or (operator decision 2) a session
   row whose stored `source.artifactPath` is set. Let `H` be the turns of
   verified holders. For a sessionless row, test `U_all` = the turns of `H` with
   `date ≤ at ≤ endDate ?? date`, then `U_orphan` = those of `U_all` whose
   holder is sessionless. For a session row, test `U_all` over
   `[date − sessionLeadMs, endDate ?? date]`. A non-empty `U` proves the row
   when every one of these holds:
   - `U.length === calls`;
   - for a sessionless row, `min(at)` equals `date` and `max(at)` equals
     `endDate ?? date`, to the millisecond; for a session row, `max(at)`
     equals `endDate ?? date` and `min(at) ≥ date − sessionLeadMs`;
   - the sums of `tokIn`, `tokOut`, `tokCr` and `tokCw` equal the row's;
   - the sum of `costActual` equals the row's within
     `1e-9 × max(1, |row value|)`, and so does `costQuota` when the row carries
     `costQuota`;
   - when the row has `modelSegments`, the turn models equal the segment
     models as a set, and the per-model token sums equal each segment's four
     token counts; otherwise the turn models equal `models ?? [model]` as a
     set.

   Sum in ascending `(at, key)` order. `costApprox` and `costKnown` are not
   compared: pricing is recomputed and changes between versions. The artifact
   path is not compared either: the holder may come from another export file.
   A session row's first instant is not pinned, because its `date` is the
   composer's creation, not a turn. These omissions make the rule weaker than
   ADR 0098's full content match (operator decision 1).
   `superseded_by` names the holder of most turns of the matching `U`. The
   superseded row gets a record of the keys of `U`, tied to its active content
   hash. Reactivation (decision 2) then covers it like any recorded row. Every
   other legacy candidate counts as `unmatched`. A session row without an
   artifact path (database tokens) is never a legacy candidate.
4. **ADR 0098 applies to unrecorded rows only.** `SupersedeReproducedLocalRowsInput`
   gains an optional `sourceTurnKeyVersion`, which the engine sets from the
   same collection's `sourceTurns.keyVersion`. When it is set,
   `supersedeReproducedLocalRows` counts a pair `unmatched` when
   `usage_row_source_turns` holds a record of that version whose
   `row_content_hash` equals the candidate's stored `content_hash`. A record of
   another version is treated as absent here too, as in decision 1. When it is
   not set, nothing changes. Its other conditions do not change.
5. **The collector declares, the store re-checks.** Add to
   `packages/report-core/src/types.ts`, beside `UsageRowWithOptionalSource`:

   ```ts
   /** One native usage record a usage row aggregates, such as one line of a Cursor usage-events export (ADR 0100). */
   export interface SourceTurn {
     /** 32 lowercase hex characters: the first 128 bits of the SHA-256 of the harness's native turn key. */
     readonly key: string;
     readonly atMs: number;
     readonly model: string;
     readonly tokIn: number;
     readonly tokOut: number;
     readonly tokCr: number;
     readonly tokCw: number;
     readonly costActual: number;
     readonly costQuota: number;
   }

   /** Every source turn one pass read, grouped by the emitted row that holds it (ADR 0100). */
   export interface HeldSourceTurns<Row> {
     /** Version of the native turn key; a record of another version is treated as absent. */
     readonly keyVersion: number;
     /** How far before a session row's `date` its turns may lie (Cursor: the reconcile window). */
     readonly sessionLeadMs: number;
     /** Each turn read this pass appears in exactly one holder; a holder holds at least one turn. */
     readonly holders: readonly { readonly row: Row; readonly turns: readonly SourceTurn[] }[];
   }
   ```

   `HarnessAdapterCollection.sourceTurns?: HeldSourceTurns<CollectorRow>`.
   Cursor sets it only when the CSV read succeeded and the database was absent
   or read without failure, the same condition as ADR 0098's pairs. Absent
   means "record nothing, supersede nothing". A holder above
   `MAX_SOURCE_TURNS_PER_ROW` is left out, with a warning
   `{ harness: 'cursor', operation: 'cursorCsv.sourceTurnsSkipped' }`.

   The store verifies the declaration. A turn key that appears twice across
   holders fails the call with `invalid-input`, and so does a holder above the
   bound: both are collector bugs, and nothing is written. A holder is verified
   when the stored form of its row (`storedFormOf`: `prepareMergeRow` of
   `toSerializedMergeRow`) is stored with the same key and content hash, and is
   active, local-observed, of this machine and harness. An unverified holder's
   turns are not held. It counts in `unverifiedHolders` (0 is expected, since
   the import of the same pass stored it).
6. **One transaction, few writes.** `supersedeHeldSourceTurnRows` runs in one
   `BEGIN IMMEDIATE`:
   1. verify the holders;
   2. write a record for each verified holder whose record is absent or
      differs (digest, version or row content hash), setting `recorded_at`;
      leave unchanged records untouched;
   3. decide the active candidates (decisions 2 and 3);
   4. rewrite each superseded row exactly as ADR 0098 does, and write the
      record of each row the legacy rule superseded (decision 3);
   5. decide the reactivation candidates (decision 2) against the state after
      step 4, and rewrite each reactivated row;
   6. when `superseded + reactivated > 0`, run the fleet-order check of
      `supersedeReproducedLocalRows` (`usageMachineFleetOrderChanged`, then
      `rebuildUsageMachineFleetOrder` when it changed).

   Records never advance a generation: they are not report data. The report
   and fleet generations advance once when `superseded + reactivated > 0`.
   `last_seen_at` is never touched. Result:
   `{ partiallyHeld, reactivated, recordsWritten, skipped, superseded, supersededLegacy, unmatched, unverifiedHolders }`.
   The engine adds `superseded + reactivated > 0` to `changed`. It warns
   `rowSupersession.storeRefused` when `skipped > 0`, as plan 129 does. It
   reports every count as perf-span attributes and raises no warning for them.
   `partiallyHeld` and `unmatched` are expected residuals; plan 155 owns
   showing such facts.
7. **Schema and compatibility.** Add a family file
   `packages/usage-store/src/source-turn-schema.ts` exporting
   `SOURCE_TURN_TABLES = ['usage_row_source_turns'] as const`, the SQL, and a
   step that creates the table when absent and returns whether it did.
   Register the step in `MIGRATION_STEPS` after `createCodexWorkTables`, and the
   family in `additiveFamiliesMissing`. `USAGE_STORE_SCHEMA_VERSION` stays 5 and
   `USAGE_MERGE_BUNDLE_VERSION` stays 3. The first engine open with this code
   creates the table, so the step reports work and the engine takes its
   pre-migration snapshot (ADR 0094). That snapshot holds the store before any
   row is superseded under these rules. An older binary at version 5 opens the
   upgraded store, ignores the table (ADR 0075 rule 2) and reads superseded
   rows as non-active, as it has since plan 129. Readers (Web, CLI, MCP) never
   read the table, and no reader check requires it.
8. **Portable rows.** No code on a consumer supersedes another machine's rows.
   The origin supersedes its own rows. Its next merge bundle carries the
   `superseded` status, and the consumer's import classifies the portable copy
   `superseded` (plan 129 packet C). A reactivation travels the same way, as a
   status change back to `active`. The consumer's copy keeps
   `superseded_by` null, because bundles carry the status, not the pointer.
   Carrying the pointer would change the row shape and the bundle version; that
   is out of scope.
9. **Where the code goes.** The store function and its pure helpers go to a new
   module, `packages/usage-store/src/source-turn-records.ts`. `local-rows.ts`
   would pass 1,000 lines, and `enrichment.ts` owns report-composed
   contributions. Move the status rewrite of `supersedeOnePair` (from the decode
   to `validateFleetMetadata`) into one function in `local-rows.ts`,
   `rewriteActiveRowAsSuperseded(statements, rowKey, storedJson, supersededByKey, supersededAt, scope, { requireSessionless })`.
   It returns `'superseded' | 'skipped'`. It checks `isSerializedMergeRow`,
   `status === 'active'`, the machine and the harness. With
   `requireSessionless: true`, it also checks
   `parsed.source.sourceSessionId === null`, which is today's check.
   `supersedeOnePair` passes `true`, so its behaviour does not change.
   `supersedeHeldSourceTurnRows` passes `false`, so session rows can be
   superseded (operator decision 2). Export it package-internally (not
   from `writer.ts`, `testing.ts` or `reader.ts`). The reverse rewrite,
   `rewriteSupersededRowAsActive`, lives in `source-turn-records.ts`, which is
   its only caller. It clears `superseded_by`, its statement requires
   `status = 'superseded'` in the `WHERE` clause, and it runs the same
   `validateFleetMetadata` statement as the forward rewrite.
   Export `supersedeHeldSourceTurnRows` and its input and result
   types from `writer.ts` and `testing.ts`, beside
   `supersedeReproducedLocalRows`.
10. **ADRs and vocabulary.** ADR 0100 records decisions 1–8. Packet C sets it
    to Accepted, fills its Evidence section, and amends ADR 0098 with a dated
    note: "applies to rows without a source turn record (ADR 0100)". CONTEXT.md
    gains:
    "**Source turn**: one native usage record a usage row aggregates, such as a
    line of a Cursor usage-events export. A stored row records the source turns
    it holds, so a stale copy of them can be proved and superseded. _Avoid_:
    round (a source turn is a billing record, not a reading unit)".
11. **Tests go through seams**: the store API on `mkdtempSync` stores, the
    collector through `TestMemoryStorage`, and the real `cursor.sessions` source
    on a temporary home. No test reads a source file. Raw `bun:sqlite` writes
    in tests only simulate legacy or corrupt stored state, as plan 129's tests
    do.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| One store test file | `bun run --cwd packages/usage-store test src/index.test.ts` | all pass |
| Migration outcomes | `bun run --cwd packages/usage-store test src/migration-outcomes.test.ts` | all pass |
| Filter by test name | append `-t "<substring>"` to any `bun test` command | the named tests run and pass |
| Collector tests | `bun run --cwd packages/local-collectors test src/db-collectors.test.ts src/cursor-csv-reconcile.test.ts` | all pass |
| Engine integration file | `bun run --cwd packages/usage-engine-runtime test src/collected-usage-preservation.integration.test.ts` | all pass |
| Report-core tests | `bun run --cwd packages/report-core test` | all pass |
| Format and autofix | `bun x ultracite fix` | exit 0 |
| Static checks | `bun run check` | exit 0 |
| Lint (Biome, boundaries, exports) | `bun run lint` | exit 0 |
| Typecheck | `bun run typecheck` | exit 0 |
| All package and tool tests | `bun run test` | exit 0 |
| Broad gate | `bun run verify` | exit 0 |

No browser surface changes; `bun run test:e2e` is not required. Tooling
pitfalls: inside `.claude/worktrees/*`, `bun run check` inspects 0 files and
still exits 0, so run the gates from the main checkout or from a worktree
outside `.claude/`. Agent shells may have no `node`. Put a `node` shim pointing
at `bun` first on `PATH` if a hook needs it; do not skip hooks. In a fresh
worktree, run `bun install --frozen-lockfile` first, or `@ai-usage/*` resolve to
another checkout.

## Git workflow

- One branch per packet (names in "Packet status").
- Conventional commits as in the log. For example:
  `fix(usage-store): record the source turns each Cursor row holds`,
  `fix(collectors): declare which Cursor row holds each export turn`,
  `fix(usage-engine-runtime): supersede Cursor rows whose turns another row holds`,
  `docs(adr): accept source turn records for Cursor duplicates`.
- Stage explicit paths only; never `git add -A` (other sessions share
  worktrees). No commit unless the operator asked; no push; no PR; no AI or
  agent attribution in any commit, branch or file.

---

## Packet A: source turn records and held-turn supersession in the store

### Scope

In scope:
- `packages/report-core/src/types.ts` (`SourceTurn`, `HeldSourceTurns`)
- `packages/report-core/src/report-budgets.ts` (`MAX_SOURCE_TURNS_PER_ROW`)
- `packages/usage-store/src/source-turn-schema.ts` (create)
- `packages/usage-store/src/source-turn-records.ts` (create)
- `packages/usage-store/src/migration.ts` (register the step and the family)
- `packages/usage-store/src/local-rows.ts` (`rewriteActiveRowAsSuperseded`; the
  ADR 0098 restriction)
- `packages/usage-store/src/writer.ts`, `packages/usage-store/src/testing.ts`
  (exports)
- `packages/usage-store/src/index.test.ts` (new `describe` block)
- `packages/usage-store/src/migration-outcomes.test.ts` (the pinned table list,
  one new test)

Out of scope: the collector, the engine, `merge-bundle.ts`, the control
contract, the bundle version, docs (packet C).

### Steps

**A1. Write the failing store tests first.** In
`packages/usage-store/src/index.test.ts`, add
`describe('held source turn supersession', ...)` after
`describe('sessionless row supersession')` (`:3415`). Reuse its helpers and
its Cursor row builder. A "turn" is a `SourceTurn` built by a local helper
`sourceTurn(minute, tokens, model = 'gpt-5')`, with keys from a fixed
`sha256(label).slice(0, 32)`. "Declare" means one call of
`supersedeHeldSourceTurnRows({ dbPath, harnessKey: 'cursor', machine, emittedRows, heldTurns: { keyVersion: 1, sessionLeadMs: 180_000, holders }, supersededAt })`
after importing the emitted rows with `importLocalRows`, as the engine will.
Cases:
1. Recorded export row, fully held. Pass 1 emits export row `E` with turns
   `t1, t2` and declares it, which records it. Pass 2 emits session row `S`
   holding `t1, t2` and not `E`. Expected: `E` is superseded,
   `superseded_by` names `S`'s key, the active read returns `S` only, and the
   superseded read returns `E` with `skipped: 0`. The generations advance by
   one. The result is `{ superseded: 1, supersededLegacy: 0 }`.
2. Recorded, partly held: pass 2 holds `t1` only. `E` stays active, the
   result is `{ partiallyHeld: 1, superseded: 0 }`, and the generations do not
   move.
3. Split holders: `E` was recorded with `t1, t2, t3`. Pass 2 holds `t1, t2`
   in `S` and `t3, t4` in a new export row `E2`. `E` is superseded and
   `superseded_by` is `S`, the holder of most of its keys. Tie variant: `E`
   recorded with `t1, t2`, pass 2 holds `t1` in `S` and `t2` in `E2`.
   `superseded_by` is the smaller of the two row keys, computed in the test
   (`[S.rowKey, E2.rowKey].sort()[0]`), not assumed.
4. Stale record: after pass 1, re-import `E` with other tokens (same key). Its
   record's content hash no longer matches, so in pass 2 `E` is treated as
   legacy. Its totals no longer match the held turns, so the result is
   `unmatched: 1` and `E` stays active.
5. Version: pass 2 declares `keyVersion: 2`. `E`'s record is treated as absent
   and the legacy rule decides it.
6. Legacy sessionless, all turns. Import `E` without declaring (no record).
   Pass 2 holds `t1, t2` in `S`. Expected: superseded, `supersededLegacy: 1`,
   and `E` now has a record of `t1, t2` whose `row_content_hash` is `E`'s
   content hash before the supersession. Variants that stay active: one token count off by 1, a call count off by
   1, `costActual` off by `1e-6`, a model swapped between two turns with equal
   totals (the segments differ), and the first turn 1 ms later. A variant with
   `costActual` off by `1e-12` is superseded.
7. Legacy sessionless, orphan turns only: the held turns in `E`'s interval are
   `t1, t3` in export row `E3` and `t2` in session row `S`, and `E` aggregated
   `t1, t3`. `U_all` fails, `U_orphan` matches, so `E` is superseded.
8. Legacy session row (operator decision 2): import session row `S0` with
   `source.artifactPath` set, `date` 10:00 and `endDate` 10:02, aggregating
   turns at 09:58 and 10:02, without a record. Pass 2 emits export row `E4`
   holding both turns. `S0` is superseded. The same row without
   `artifactPath` stays active (`unmatched`).
9. Unverified holder: declare a holder whose row was not imported. Its turns
   are not held, a candidate needing them stays active, and the result has
   `unverifiedHolders: 1`.
10. Invalid declarations: the same turn key under two holders, and a holder
    with `MAX_SOURCE_TURNS_PER_ROW + 1` turns, each fail with
    `reason: 'invalid-input'`. The store is unchanged (raw row and record
    counts are equal before and after).
11. Scope: none of these is ever a candidate, each with an exact copy of `E`'s
    turns held: a portable row of another machine, a row of another harness,
    an emitted row, a retired row, and an already superseded row (which stays
    superseded: every key is counted, so case 16 does not apply).
12. Writes only on change: a second identical pass 2 call writes no record
    (raw `recorded_at` unchanged), supersedes nothing, and leaves the
    generations alone.
13. Corrupt record: overwrite `E`'s `turn_keys` with `'xyz'` through a raw
    write. Pass 2 counts `skipped: 1`, `E` stays active, and the legacy rule
    is not tried.
14. Bundle travel: machine A supersedes `E` as in case 1 and exports a bundle
    (`exportLocalMergeBundle`). Machine B, which had imported A's earlier
    bundle, previews and imports it: `superseded: 1`. B's active read no longer
    has `E`, and B's raw `superseded_by` for `E` is null. Then A reactivates
    `E` as in case 16 and exports again: B's import makes `E` active again.
15. ADR 0098 restriction: a recorded `E` paired exactly with an emitted row in
    `supersedeReproducedLocalRows` with `sourceTurnKeyVersion: 1` is
    `unmatched` and stays active. The same pair is superseded, as today, in
    three variants: `E` unrecorded, `E` recorded under version 1 but the
    call passes `sourceTurnKeyVersion: 2`, and the call passes no version.
16. Reactivation: `E` (recorded `t1, t2, t3`) is superseded by `S` as in case 1.
    Pass 3 emits `S` holding `t1, t3` only (a narrower input). Expected: `E`
    is active again with its original content hash, its raw `superseded_by`
    is null, its raw `fleet_metadata_valid` is 1, the result has
    `reactivated: 1`, and the generations advance by one. A pass 4 identical
    to pass 3 counts `E` `partiallyHeld` and changes nothing. The same
    scenario with `E` superseded by the legacy rule (case 6) is reactivated the
    same way. Variant: two superseded rows `E` and `E'` both recorded
    `t1, t2, t3` and `t2` is lost. Only the one with the smaller row key is
    reactivated (`reactivated: 1`).
17. No reactivation while a key is still counted, in two variants, each after
    `E` is superseded by `S` as in case 1:
    - pass 3 emits neither `S` nor any holder of `t1, t2` (an unrelated export
      row `E5` holds `t9`). `S` stays active with its valid record, so every
      key of `E` is counted;
    - pass 3 emits `S` with other content (its database tokens) and no held
      turn. Its record is now stale, but `S` is emitted with no turn, so its
      recorded keys still count.

    In both, `E` stays superseded (`reactivated: 0`).

**Verify**: `bun run --cwd packages/usage-store test src/index.test.ts -t "held source turn supersession"` → fails to compile (function missing).

**A2. Types, bound and schema.** Add `SourceTurn` and `HeldSourceTurns`
(design decision 5) to `packages/report-core/src/types.ts`, and
`MAX_SOURCE_TURNS_PER_ROW = 65_536` to `report-budgets.ts`, with a comment
giving the measured maximum (351). Create
`packages/usage-store/src/source-turn-schema.ts` on the pattern of
`review-attempt-schema.ts`, with the DDL of design decision 1 and the step
`migrateSourceTurnRecords`. The step creates the table when
`sqlite_schema` has no `usage_row_source_turns` table and returns `true`; it
returns `false` otherwise. Register it in `MIGRATION_STEPS` after
`createCodexWorkTables`, and add `SOURCE_TURN_TABLES` to
`additiveFamiliesMissing`. In `migration-outcomes.test.ts`, three changes:
- Add the table to `FRESH_TABLES` (`:1047-1094`). The table has no explicit
  index.
- Update `FRESH_SCHEMA_DIGEST` (`:1161`) to the value the tripwire test
  (`:1240-1252`) reports. Its message asks for proof that an existing store
  converges, which the next change provides.
- Add an entry to the `test.each` of
  `describe('families added under the same version')` (`:1595-1630`):
  `{ name: 'source turn records', sql: 'DROP TABLE usage_row_source_turns;', tables: ['usage_row_source_turns'] }`.

Then add a test to the same `describe`: "a schema 5 store without source turn
records gets the table and a pre-migration snapshot". It drops the table from a
freshly created store through a raw write, reopens with the writer, and
expects `user_version` 5, the table present, and exactly one new
`pre-migration` manifest. Model it on the snapshot tests in `backup.test.ts`.
A second reopen takes no snapshot.

**Verify**: `bun run --cwd packages/usage-store test src/migration-outcomes.test.ts` → all pass, including the new test; `bun run --cwd packages/usage-store test src/backup.test.ts` → all pass.

**A3. Implement `supersedeHeldSourceTurnRows`** in `source-turn-records.ts`,
shaped like `supersedeReproducedLocalRows` (`local-rows.ts:863-910`):
`invalid-input` for an empty machine id or harness key. An absent or empty
holder list still runs: candidates are decided against no held turns, which
supersedes nothing but keeps the call uniform. Then `withUsageStoreWriter` and
one `BEGIN IMMEDIATE`, with the order of design decision 6. Keep every function
under the complexity cap of 20, with no suppression. Suggested split:
- `validateDeclaration` (duplicates, bound);
- `verifyHolders` (one batched `IN` query of `row_key, content_hash, status,
  source_authority, origin_machine_id, harness_key` per
  `IMPORT_EXISTING_ROW_LOOKUP_BATCH_SIZE` keys);
- `writeRecords`;
- `loadCandidates`: `row_key, content_hash, source_session_id` of active
  local-observed rows of this machine and harness, minus the emitted keys;
  then records and `row_json` for those only, batched;
- `decodeRecord`;
- `provenByRecord`;
- `provenByInterval`, the pure aggregate test of design decision 3, taking the
  decoded stored row, `U` and the kind;
- `pickHolder`;
- `loadReactivationCandidates`: superseded local-observed rows of this machine
  and harness that have a record of the declared version, minus the emitted
  keys, with their `row_json`. The active-form hash is computed from the
  decoded JSON;
- `countedKeys`: the keys of verified holders, the keys of valid records of
  rows of this machine and harness that are active after step 4, and the keys
  of any record of an emitted row that holds no turn. Reactivated rows add
  their keys as step 5 proceeds in row-key order;
- `rewriteSupersededRowAsActive`.

The status write goes through `rewriteActiveRowAsSuperseded` (step A4) with
`requireSessionless: false`, and the reverse through
`rewriteSupersededRowAsActive` (design decision 9). Stored
JSON is decoded with `decodeStoredJson` and validated with
`isSerializedMergeRow`. A row that fails counts as `skipped`. Export the
function and its types from `writer.ts` and `testing.ts`.

**A4. Share the status rewrite; limit ADR 0098.** Extract
`rewriteActiveRowAsSuperseded` from `supersedeOnePair` (design decision 9).
`supersedeOnePair` calls it with `requireSessionless: true`, so its behaviour
does not change: the `sourceSessionId === null` check moves into the helper
behind that flag and is not dropped. Add the optional `sourceTurnKeyVersion` to
`SupersedeReproducedLocalRowsInput` (design decision 4). When it is set, and
after the content hash matches, `supersedeOnePair` counts `unmatched` when a
record of that version with that `row_content_hash` exists for the key. This
uses one prepared statement, added to `SupersessionStatements`. The statement
needs the table, which the migration guarantees.

**Verify**: the A1 command → all 17 cases pass; `bun run --cwd packages/usage-store test` → all pass, including `describe('sessionless row supersession')` unchanged.

**A5. Gates**: `bun x ultracite fix`, then `bun run lint` and
`bun run typecheck` → exit 0.

### Done criteria (A)

- [ ] The 17 store tests, the new `families added under the same version`
  entry and the snapshot test exist and pass;
  `bun run --cwd packages/usage-store test` and
  `bun run --cwd packages/report-core test` exit 0.
- [ ] `rg -n "USAGE_STORE_SCHEMA_VERSION = 5" packages/usage-store/src/migration.ts`
  and `rg -n "USAGE_MERGE_BUNDLE_VERSION = 3" packages/report-core/src/merge-bundle.ts`
  each print one match.
- [ ] `git diff main -- packages/report-core/src/merge-bundle.ts` is empty.
- [ ] `rg -n "legacy, plan 127" packages/usage-store/src/local-rows.ts | wc -l`
  prints the same number as before (4 at `e96531fa`), and
  `rg -n "legacy, plan 127" packages/usage-store/src/source-turn-records.ts`
  prints nothing.
- [ ] `wc -l packages/usage-store/src/local-rows.ts` is under 1,000.
- [ ] `git status --short` lists only in-scope files.

---

## Packet B: the Cursor collector declares which row holds each export turn

### Scope

In scope:
- `packages/local-collectors/src/collectors/cursor-csv.ts` (turn groups; the
  source turn mapping)
- `packages/local-collectors/src/collectors/cursor-reconcile.ts` (return held
  turns)
- `packages/local-collectors/src/collectors/cursor.ts` (`reconcileCursorRows`,
  `collectCursorCsv`, `collectCursorResult`, `CursorCollectionResult`). If it
  would pass 1,000 lines, move the declaration builder to a new
  `cursor-source-turns.ts` beside it.
- `packages/local-collectors/src/collectors/index.ts`
  (`HarnessAdapterCollection.sourceTurns` and its doc)
- `packages/local-collectors/src/db-collectors.test.ts`,
  `packages/local-collectors/src/cursor-csv-reconcile.test.ts`

Out of scope: clustering and window rules (no behaviour change), ADR 0098's
rebuild, the store, the engine.

### Steps

**B1. Tests first.** In `db-collectors.test.ts`, add
`describe('Cursor declares held source turns', ...)` after
`describe('Cursor export supersession')` (`:1578`), using `TestMemoryStorage`,
`cursorCsv(...)`, `writeDatabaseRows(CURSOR_DB, CURSOR_COMPOSER_SQL, ...)` and
`runWithStorage(collectCursorResult(options), storage)`, as the tests around
`:1406-1578` do. Cases:
1. A composer at 10:00, and turns at 10:01, 10:30 (inside its window) and
   12:00 (orphan). `sourceTurns.holders` has the session row with the 10:01
   and 10:30 turns, and one export row with the 12:00 turn. Every turn appears
   exactly once. `keyVersion` is 1 and `sessionLeadMs` is 180,000.
2. Keys: each key is `sha256(cursorCsvTurnKey(turn)).slice(0, 32)` in hex. The
   same turn in two files yields one key, and two runs over the same input
   yield the same keys.
3. No database: every turn is held by export rows.
4. Database read failure: `sourceTurns` is absent, and the existing
   `cursorCsv.deferred` warning is present.
5. CSV read failure: `sourceTurns` is absent.
6. A composer that received no turn is not a holder.
7. With `MAX_SOURCE_TURNS_PER_ROW` lowered through a test seam: do not change
   the constant. Build a holder above it by calling the declaration builder
   directly with a bound argument; the builder takes the bound as a parameter
   defaulting to the constant. That holder is left out with the
   `cursorCsv.sourceTurnsSkipped` warning, and the other holders are declared.

In `cursor-csv-reconcile.test.ts`, add one test: `heldTurns` runs parallel to
`sessions`, is empty for an untouched session, and lists each turn once across
the outputs.

**Verify**: `bun run --cwd packages/local-collectors test src/db-collectors.test.ts -t "Cursor declares held source turns"` → fails.

**B2. Return the turns.** In `cursor-csv.ts`, extract the grouping loop of
`clusterTurns` (`:346-362`) into an exported
`groupCursorCsvTurns(turns, clusterGapMs): CursorCsvTurn[][]`, and make
`clusterTurns` map it through `clusterFromTurns` (no behaviour change). In
`cursor-reconcile.ts`, change `reconcileCursorSessions` to return:

```ts
export interface ReconciledCursorSessions {
  /** The input sessions, merged where turns were assigned, followed by one session per orphan cluster. */
  readonly sessions: CollectedSession[];
  /** Parallel to `sessions`: the export turns each one holds, in date order; empty for a session no turn reached. */
  readonly heldTurns: readonly (readonly CursorCsvTurn[])[];
}
```

Update every caller (`rg -n reconcileCursorSessions packages`) mechanically.
`reconcileCursorRows` in `cursor.ts` returns `{ rows, heldTurns }` the same way.
ADR 0098's rebuild uses `.rows` only.

**B3. Map and declare.** In `cursor-csv.ts`, add
`CURSOR_SOURCE_TURN_KEY_VERSION = 1` and
`cursorSourceTurn(turn): SourceTurn`, with
`key = createHash('sha256').update(cursorCsvTurnKey(turn)).digest('hex').slice(0, 32)`,
`atMs = turn.date.getTime()`, the four token counts, `costActual` and
`costQuota`. A comment states that changing `cursorCsvTurnKey` requires raising
the version (ADR 0100). In `collectCursorCsv`, on the reconciled path only
(not on `dbReadFailed`, not on a CSV failure), build
`sourceTurns: { keyVersion, sessionLeadMs: options.reconcileWindowMs, holders }`
from the rows with a non-empty `heldTurns` entry, applying the bound. Carry it
on every path `supersededSessionlessRows` takes, through
`CursorCollectionResult` and `collectCursorResult` (`rg -n supersededSessionlessRows packages --glob '!*.test.ts'`).
Document the field on `HarnessAdapterCollection` with the wording of design
decision 5. Keep new functions under the complexity cap, with no suppression.

**Verify**: `bun run --cwd packages/local-collectors test src/db-collectors.test.ts src/cursor-csv-reconcile.test.ts` → all pass, 7 + 1 new; `describe('Cursor export supersession')` passes unchanged.

**B4. Gates**: `bun x ultracite fix`, `bun run lint`, `bun run typecheck` →
exit 0.

### Done criteria (B)

- [ ] The 8 new collector tests pass, and every existing Cursor test passes
  unchanged (only mechanical call-site updates for the new return shape).
- [ ] `rg -n "legacy, plan 127" packages/local-collectors/src/collectors/cursor.ts | wc -l`
  prints 5, as before.
- [ ] `git status --short` lists only in-scope files.

---

## Packet C: engine wiring, end-to-end regressions and docs

### Scope

In scope:
- `packages/usage-engine-runtime/src/source-adapters.ts`
  (`SessionPassCollection.sourceTurns`, one helper, one call, `changed`)
- `packages/usage-engine-runtime/src/collected-usage-preservation.integration.test.ts`
- `docs/adr/0100-source-turn-records-prove-cursor-duplicates.md` (Accepted,
  Evidence), `docs/adr/0098-reproduced-export-rows-are-superseded.md` (dated
  amendment), `docs/adr/README.md` (rows 0098 and 0100)
- `docs/local-store-upgrade.md` (one version-history section and the
  "Verify" totals bullet)
- `CONTEXT.md` ("Source turn")

Out of scope: the store and collector internals (packets A and B), the control
contract, the web and CLI.

### Steps

**C1. Wire the pass.** In `source-adapters.ts`, add
`sourceTurns?: HeldSourceTurns<CollectorRow>` to `SessionPassCollection`. Add
`supersedeHeldSourceTurnSessionRows` beside `supersedeReproducedSessionRows`.
It returns `{ superseded: 0, warnings: [] }` when `sourceTurns` is absent.
Otherwise it:
- normalizes each holder's row with the same
  `stripProjectPath(stripRtkContribution(row))`;
- keeps holders whose `sessionRowFingerprint` is among this pass's `rows`;
- calls `supersedeHeldSourceTurnRows({ dbPath, harnessKey, machine, emittedRows: rows, heldTurns, supersededAt: input.now() })`
  under `withPerfSpan(\`aiUsage.engine.${input.id}.supersedeHeldSourceTurnRows\`, ...)`,
  with every result count as an attribute;
- maps store errors with `sourceFailure(input.id, cause)`;
- warns `rowSupersession.storeRefused` when `skipped > 0`.

Call it after `retireDeclaredSessions` and **before**
`supersedeReproducedSessionRows`, add its `superseded + reactivated > 0` to
`changed`, and add its warnings to the sanitized list. Pass
`sourceTurnKeyVersion: collection.sourceTurns?.keyVersion` to
`supersedeReproducedLocalRows` inside `supersedeReproducedSessionRows`
(design decision 4). Keep the addition under 60 lines.

**C2. Engine regressions through the real `cursor.sessions` source.** In
`collected-usage-preservation.integration.test.ts`, add
`describe('a Cursor turn counts once whichever row holds it', ...)` next to
`describe('overlapping Cursor exports count each turn once')` (`:172`), reusing
its fixture (`withCursorFixture`, `turn`, `exportText`, `cursorRows`,
`activeTotal`). Extend the fixture with
`writeCursorDb(composers: { id: string; createdAtMs: number }[])`. It writes a
real SQLite file at
`<home>/.config/Cursor/User/globalStorage/state.vscdb`, with a table
`cursorDiskKV(key TEXT PRIMARY KEY, value BLOB)`. For each composer it holds
`composerData:<id>` → `{ name, createdAt }` **and** at least one user bubble
(`type: 1`, with text) plus one assistant bubble with a `tokenCount`. The
collector maps a composer to a session row only when it has token bubbles or
a user turn (`cursor.ts:466-527`: a composer with neither is skipped). The
fixture also sets a fresh mtime, so the collector cache sees a new database.
Copy the bubble shapes from `seedHarnessHome`
(`packages/local-machine/src/testing/harness-home.ts:750-770`), which the
`db-collectors.integration.test.ts:302` test uses; do not invent them.
`withoutRecords(dbPath)` deletes every row of `usage_row_source_turns` through
a raw `bun:sqlite` write, to simulate a store written before this plan. Export
A holds turns at 10:00 and 10:02 (30 tokens); the composer starts at 10:00.
Each case runs pass 1, pass 2, and a pass 3 with nothing new, and expects pass 3
to report `changed: false`:
1. Stale export rows, legacy. Pass 1 runs without a database: one export row.
   Run `withoutRecords`, then write the database. Pass 2: the session row holds
   both turns. After pass 2 the active total is 30, one row is superseded, and
   pass 2 reported `changed: true`.
2. The same with records kept: superseded by the recorded rule, active total
   30.
3. Stale session row, recorded (operator decision 2). Pass 1 runs with the
   composer: one session row. Rewrite the database without that composer, with
   one composer at 2026-07-29 so the database still reads. Pass 2: the export
   row holds both turns, the session row is superseded, active total 30.
4. The same as 3 with `withoutRecords` after pass 1: superseded by the legacy
   rule.
5. Turns no longer read. Pass 1 stores the export row. For pass 2, delete the
   managed export file and write the database. Nothing holds the turns, so the
   export row stays active and nothing is superseded.
6. Partly held, recorded. Pass 1 holds 10:00, 10:01 and 10:02 in one export
   row. Pass 2 reads a replaced configured export (10:00, 10:01:30, 10:02) and
   a staged export with 10:04. The stored row stays active (`partiallyHeld`),
   nothing is superseded, and the active total is 105. That is 45 stored plus
   60 current: the 10:00 and 10:02 turns count twice, a recorded overcount that
   never hides usage.
7. Reactivation after a narrower input. Pass 1 runs without a database, with
   a configured export holding 10:00, 10:01 and 10:02 (the configured-export
   setup of the pinned test below): one export row (45).
   Pass 2 writes the database: the session row holds all three turns and the
   export row is superseded (active total 45). Pass 3 replaces the configured
   export with 10:00 and 10:02 only. The session row is re-merged with 30, the
   export row is active again, and the active total is 75. No turn counts
   nowhere; the 10:00 and 10:02 turns count twice. Pass 3 reports
   `changed: true`.

Then change the pinned test at `:290-319`. Rename it to "a row whose configured
export was replaced by an exactly colliding cluster stays active once its turns
are recorded" and expect what case 6 expects. Add its legacy twin, "… is
superseded when it was stored before turn records", which runs
`withoutRecords` after pass 1 and keeps today's assertions (60 active, the row
superseded). Rewrite the comment above both tests to say that ADR 0100 removed
this residual for recorded rows and keeps it for legacy rows.

8. No reactivation when the composer falls back to its database tokens.
   Passes 1 and 2 as in case 7. The composer's assistant bubble carries a
   `tokenCount` of 7 tokens. Pass 3 replaces the configured export with one
   turn at 14:00 only, outside every window, so the composer receives no turn
   and the session row is stored with its database tokens. Expected: the
   export row stays superseded, and the active total is 7 + 15 = 22. The
   10:00–10:02 requests count once, through the database measure.

Cases 7 and 8 run a pass 4 with nothing new instead, which reports
`changed: false`.

**Verify**: `bun run --cwd packages/usage-engine-runtime test src/collected-usage-preservation.integration.test.ts` → all pass; temporarily remove the C1 call locally (do not commit the change), confirm that cases 1–4, 7 and 8 fail, then restore it.

**C3. Docs.**
- ADR 0100: set the status to `Accepted` with the execution date, and replace
  the Evidence placeholder with links to the three test blocks and the two
  modules.
- ADR 0098: append `## Amendment <execution date>: recorded rows`, stating
  design decision 4 and pointing to ADR 0100.
- `docs/adr/README.md`: the 0100 row already exists (status "Proposed (plan
  158)", added with this plan). Change its status cell to "Accepted; extends
  0075, 0089, 0094, 0098", and append "amended <date> (0100)" to the 0098
  status cell. Add no new row.
- `docs/local-store-upgrade.md`, in "Version history" after "Superseded Cursor
  export rows (2026-12-05, plan 129)", add a section
  `## Source turn records (<execution date>, plan 158)` stating:
  - the additive table under usage version 5, so an older binary still opens
    the store;
  - the pre-migration snapshot taken on the first start;
  - on a machine that reads Cursor exports, the first Cursor pass records
    each row's turns and supersedes the rows it proves, which lowers Cursor
    totals by those duplicates only, while rows it cannot prove stay active;
  - other machines get the statuses through that machine's next merge bundle,
    which the `/sync` preview shows as `superseded`;
  - back up first;
  - validated on disposable stores only.
- `docs/local-store-upgrade.md`, "Verify": the bullet "the report Overview
  renders the same totals" becomes true only on a machine that reads no
  Cursor exports. Amend it to say that totals match, except where the version
  history of this upgrade announces a change, and that this release lowers
  Cursor totals by the superseded duplicates (the `superseded` attribute of
  the engine's wide event).
- `CONTEXT.md`: add the "Source turn" entry (design decision 10) after
  "Round".

**Verify**: `rg -n "Source turn records" docs/local-store-upgrade.md` → one match; `rg -c "0100-source-turn-records" docs/adr/README.md` → 1; `rg -n "0100-source-turn-records.*Accepted" docs/adr/README.md` → one match; `rg -n "^\*\*Source turn\*\*" CONTEXT.md` → one match.

**C4. Gates**: `bun x ultracite fix`, then `bun run verify` → exit 0.

### Done criteria (C)

- [ ] The 8 new engine regressions and both versions of the pinned test pass.
  Each of cases 1–4, 7 and 8 fails without the C1 call.
- [ ] `rg -n "legacy, plan 127" packages/usage-engine-runtime/src/source-adapters.ts | wc -l`
  prints 4, as before.
- [ ] `bun run verify` exits 0; `git status --short` lists only in-scope files.

---

## Packet D: operator-run, on the other machine, then on this one

For the operator only. The executor does not run this packet. Every count reads
a `VACUUM INTO` copy in an owner-only scratch directory, prints counts and
token sums only, and the copy is deleted afterwards. Never print a prompt,
title, path or project. Nothing writes the live store except the upgraded
engine itself (D1) and the confirmed `/sync` import (D3).

**D0. Counting script.** Save this as `count-cursor-overlap.ts` in a scratch
directory outside every checkout. It needs only Bun.

```ts
import { Database } from 'bun:sqlite';
const db = new Database(process.argv[2], { readonly: true });
type R = { s: boolean; a: string; t: number; b: number; e: number; c: number; csv: boolean };
const rows: R[] = (db.query("SELECT source_session_id s, source_authority a, token_total t, row_json j FROM usage_rows WHERE harness_key = 'cursor' AND status = 'active'").all() as { s: string | null; a: string; t: number; j: string }[])
  .map((r) => { const j = JSON.parse(r.j); return { s: r.s !== null, a: r.a, t: r.t, b: Date.parse(j.date), e: Date.parse(j.endDate ?? j.date), c: j.calls, csv: Boolean(j.source?.artifactPath) }; });
const sum = (xs: R[]) => xs.reduce((n, r) => n + r.t, 0);
const sessions = rows.filter((r) => r.s && r.csv);
for (const authority of ['local-observed', 'portable-opaque']) {
  const exports = rows.filter((r) => !r.s && r.a === authority);
  const d4 = exports.filter((x) => sessions.some((s) => x.b <= s.e && x.e >= s.b));
  const inside = d4.filter((x) => sessions.some((s) => s.b <= x.b && x.e <= s.e));
  console.log(authority, 'D4 rows', d4.length, 'tokens', sum(d4), 'inside a session', inside.length, sum(inside));
}
let exact = 0, exactTokens = 0;
for (const s of sessions) {
  const inner = rows.filter((x) => !x.s && s.b <= x.b && x.e <= s.e);
  if (inner.length && sum(inner) === s.t && inner.reduce((n, x) => n + x.c, 0) === s.c) { exact++; exactTokens += s.t; }
}
console.log('session rows reproduced exactly by export rows inside them', exact, exactTokens);
for (const row of db.query("SELECT source_authority a, count(*) n FROM usage_rows WHERE harness_key = 'cursor' AND status = 'superseded' GROUP BY source_authority").all() as { a: string; n: number }[]) {
  console.log(row.a, 'superseded rows', row.n);
}
```

It pairs rows across origin machines too; with a single origin of Cursor rows,
as measured, that changes nothing.

**D1. On the other machine (the origin of the Cursor rows), before and during the upgrade.**

```sh
CHECK=$(mktemp -d) && chmod 700 "$CHECK"
bun -e "new (require('bun:sqlite').Database)(process.argv[1], { readonly: true }).run(\"VACUUM INTO '$CHECK/store.sqlite'\")" "$HOME/.config/ai-usage/usage-store.sqlite"
bun count-cursor-overlap.ts "$CHECK/store.sqlite"
rm "$CHECK/store.sqlite"
ls "$CONFIG_DIR/.ai-usage/cursor-exports" | wc -l
```

Use `AI_USAGE_DATABASE_PATH` instead of the default path if it is set.
`CONFIG_DIR` is the directory the engine loads its configuration from (its
`configCwd`). The managed export directory is resolved from it
(`input-file.ts:565`). Under `bun run start` from a checkout, that is the
checkout root; a packaged or otherwise started engine may use another one.
Record the `local-observed` line: on that machine its rows are local, and its
figures should be close to this machine's `portable-opaque` line. Record the
number of staged exports. Then follow `docs/local-store-upgrade.md`: Backup steps 1–3,
Update, Start. After the start,
`ls "$HOME/.config/ai-usage/backups/pre-migration/"*.json | wc -l` must have
grown by one.

**D2. On the other machine, after the first Cursor pass.** Read the
`aiUsage.engine.cursor.sessions.supersedeHeldSourceTurnRows` attributes in the
engine's wide events (`docs/architecture.md` has the log recipes). Record
`superseded`, `supersededLegacy`, `reactivated`, `partiallyHeld`,
`unmatched` and `unverifiedHolders`. Also record `superseded` from the
`aiUsage.engine.cursor.sessions.supersedeReproducedLocalRows` span of the same
passes (ADR 0098). `unverifiedHolders` must be 0, or report it; `reactivated`
should be 0 on the first pass. Copy again with the D1 command and re-run the
script: the `local-observed` D4 figure should fall by about the superseded
rows' tokens, and what remains is the residual. Delete the copy and its
directory (`rm "$CHECK/store.sqlite" && rmdir "$CHECK"`).

**D3. On this machine.** On the other machine, export a merge bundle from
`/sync`. Import it here. The preview's `superseded` count covers every status
change since this machine last imported from the other one. That includes
the ADR 0098 supersessions recorded in D2, and any later pass, so it can be
larger than either D2 figure. Right before exporting the bundle, copy the other
machine's store once more and re-run the script there. The preview must not
exceed the number of superseded `local-observed` Cursor rows that this last
run printed. A larger preview is a STOP: report it before confirming. Confirm
the import. Copy this store as in
D1, re-run the script, and record the `portable-opaque` line: the D4 figure
falls by the same rows. Delete the copy.

**D4. Optional (operator decision 3).** If D2 left legacy rows unproven and the
other machine no longer holds the exports that built them, export the Cursor
usage CSV covering those months from the Cursor dashboard. Import it there
with `cursor import <file>`, wait for the next Cursor pass, and repeat D2 and
D3. An export whose format or values differ from the original proves nothing,
and the rows stay active.

**D5. Record** the figures (counts and token sums only) in this plan's
execution note.

---

## Test plan (all packets)

- Store behaviour through `@ai-usage/usage-store/writer` and
  `@ai-usage/usage-store/testing` on `mkdtempSync` stores, modelled on
  `describe('sessionless row supersession')` (`index.test.ts:3415`), plus the
  migration outcome and snapshot tests.
- Collector behaviour through `TestMemoryStorage` in `db-collectors.test.ts`,
  and the reconcile unit in `cursor-csv-reconcile.test.ts`.
- The real `cursor.sessions` source on a temporary home with staged exports and
  a real temporary Cursor database. The scenarios are: stale export rows,
  stale session rows (each recorded and legacy), turns no longer read, the
  partly held row, the reactivation after a narrower input, and the fallback
  to database tokens that reactivates nothing.
- Each regression is checked against the code without the fix (C2 Verify).
- No `.only`/`.skip`; no test reads a source file; every fixture is synthetic.

## STOP conditions

- Any step would change `mergeRowIdentity`, `stableIdentityParts`,
  `USAGE_STORE_SCHEMA_VERSION`, `USAGE_MERGE_BUNDLE_VERSION`, `MERGE_ROW_KEYS`,
  or the control contract keys in `usage-engine-control/src/contracts.ts`.
- A reader (Web, CLI, MCP) would need to read `usage_row_source_turns`.
- A new `legacy, plan 127` suppression would be needed.
- An existing test outside this plan's new blocks starts failing. Three
  failures are expected: the pinned `FRESH_TABLES` list and the
  `FRESH_SCHEMA_DIGEST` tripwire in `migration-outcomes.test.ts` (step A2),
  and the pinned residual test (step C2).
- `isSerializedMergeRow` rejects a row written by the shared status rewrite
  (`skipped > 0` in a test read).
- Plan 142's frozen identity tests change.
- The C2 database fixture cannot make the collector read a database written in
  the temporary home (for example, because the platform's Cursor path differs).
  Report the path the collector probed instead of moving the case to another
  seam.
- Any need to read `$HOME/.config/ai-usage`, `$HOME/.config/Cursor` or any real
  harness directory from a test or a script.

## Maintenance notes

- Residuals, by design, stay active and are counted in the wide event:
  - a recorded row whose turns are only partly held (`partiallyHeld`);
  - a legacy row whose turns are no longer read, or whose interval also held
    turns another row claimed when it was built;
  - rows of a machine that does not run this code;
  - the legacy rule's collision on its compared fields, which are fewer than
    ADR 0098's (design decision 3);
  - a reactivated row, which is `partiallyHeld` until its inputs return;
  - a row superseded by ADR 0098, plan 129's rows before this plan included.
    It has no record, so it is never reactivated. When its holder is later
    emitted again with the same key but without one of the interior turns,
    that turn counts nowhere. No collision is needed;
  - a record left behind by a rewrite that recorded nothing. A pass of an
    older version-5 binary, or a pass interrupted between the import and the
    record write, can rewrite a row with content whose hash equals the
    recorded one but whose turns differ. This needs an exact collision of the
    whole content.
  - the turn key compares the token total, not its split
    (`cursorCsvTurnKey`). Two turns that differ only in their
    input/output split are the same turn, so a holder's per-type tokens and
    priced cost can differ from the superseded row's, while its total does not.
  Plan 155 is the first place that could show `partiallyHeld` and superseded
  rows.
- `superseded_by` stays null on a peer's portable copy. Carrying it in bundles
  needs a row field and a bundle version: a separate plan, if plan 155 wants
  it.
- A change to `cursorCsvTurnKey` must raise `CURSOR_SOURCE_TURN_KEY_VERSION`.
  Otherwise recorded rows can never be proved again.
- Once D2 shows no unproven legacy rows on any machine, ADR 0098's prefix
  rebuild covers nothing that the records do not. Removing it is then a
  separate decision (an ADR 0098 amendment), not part of this plan.
- Reviewers: check that every status write goes through
  `rewriteActiveRowAsSuperseded` or `rewriteSupersededRowAsActive`, that
  records never advance a generation, that a row with a valid record never
  reaches the legacy rule, that reactivation is decided after the
  supersessions of the same pass, and that `changed` includes both.
- Plans 145 (store unit of work) and 146 (collection seams) touch
  `source-adapters.ts` and the store's write paths. Whichever lands second
  rebases onto the other. Plan 156 and plan 143 name "usage schema 6". This
  plan does not use it, and its additive table is independent of their
  version.

## Execution notes (2026-12-06, second integration pass)

- Packet C's engine step calls `supersedeHeldSourceTurnRows` after the
  import, as a second store transaction. That step changed: a declared pass
  is one store call. `supersedeHeldSourceTurnRows` takes the rows to import
  (`rows`) and imports them and decides their source turns in one IMMEDIATE
  transaction (ADR 0100, decision 3). The engine calls it from
  `importDeclaredSessionRows`, before `retireDeclaredSessions` (only the
  Cursor collector declares source turns, and it declares no retirement),
  even when it leaves every row in the store. A pass without a declaration
  still calls `importLocalRows`.
- D2 is unaffected: the span `aiUsage.engine.cursor.sessions.supersedeHeldSourceTurnRows`
  keeps its name and every attribute D2 reads. It also carries the import's
  counts (`inserted`, `updated`, `unchanged`, `rows`, `leftInStore`,
  `fleetChanged`); a declared pass emits no separate `importLocalRows` span.
