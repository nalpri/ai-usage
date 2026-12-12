# ADR 0098: Export rows a newer read reproduces exactly are superseded

- **Status**: Consolidated under [ADR 0100](README.md#collection-and-reporting) (2026-12-12)
- **Date**: 2026-12-05
- **Extends**: 0089 (collector-declared retirement), 0075 (preservation)

## Context

A Cursor usage-events CSV export turns into usage rows in two ways. A turn
that falls inside a composer window of the Cursor database is merged into that
composer's session row. A cluster of turns no composer claims (turns split at
gaps larger than five minutes) becomes a sessionless "export row". Its row key
hashes its active date (the cluster end), its name (which embeds the cluster
start), its dominant model, models, provider, project and the file of its first
turn. Every pass re-reads every configured export and every staged one, and
deduplicates turns across files.

When a newer export overlaps an older one, the clusters change. A newer export
that extends a cluster moves its end, and with it the row key. A newer export
read first lends its own file to the cluster's first turn, which also moves the
key. The import then stores the new row under its new key, and the old row,
which no pass emits any more, stays active: absence never retires a row
(ADR 0089), and retirement is keyed by source session id, which an export row
does not have. The same tokens count twice. Reproduced on disposable data
through the real `cursor.sessions` source (audit finding NUM-02): an export
extending a cluster left 30 + 45 tokens active for 45 real ones; an export that
sorted first left 30 + 30 + 15 for 45 real ones, even when its extra turn
formed a separate cluster.

Changing the key does not fix it. Keying export rows on cluster start and
harness would rewrite the key of every stored export row, which the store
re-derives and checks on every read, and would still double count when a
cluster's start moves earlier or two clusters merge.

## Decision

1. **The key never changes.** Supersession is a status write, like
   retirement: one IMMEDIATE transaction rewrites `row_json` and
   `content_hash` with `status: 'superseded'`, sets `superseded_by` to the key
   of the row now holding the turns, leaves `last_seen_at` alone (the row was
   not observed), and advances the report and fleet generations only when a row
   changed. A superseded row that a later pass emits again becomes active
   through the ordinary import, which also clears `superseded_by`.
2. **Only a row reproduced from turns read in this pass is superseded (proof
   of turn membership).** An export row stores totals, an interval and its
   first turn's file, not its turns. So the collector orders the CSV files it
   read by modification time (staging time for a managed export) and, for each
   proper prefix of that order, rebuilds the rows a pass that had read only
   those files would have produced: the same read order, the same cross-file
   deduplication, and the same reconciliation against this pass's composer rows.
   Each rebuilt sessionless row whose key this pass does not emit is a
   candidate. Orphan status is decided per turn from the composer windows
   alone, and clustering a superset of turns only extends or merges clusters,
   so a candidate's turns all lie in exactly one emitted sessionless row: the
   collector pairs it with the one emitted row whose interval contains it and
   drops it when none or several do. Above 64 CSV inputs the collector builds
   no candidates and warns (`cursorCsv.supersessionSkipped`).
3. **The collector declares, the store owns the mechanics** (the ADR 0089
   split). `HarnessAdapterCollection.supersededSessionlessRows` carries the
   pairs; absent means "supersede nothing". Cursor sets it only when the CSV
   read succeeded and the database was absent or read without failure. The
   engine keeps the pairs whose holding row this pass emitted, normalizes both
   rows as it normalizes emitted rows, and calls
   `supersedeReproducedLocalRows`. The store re-checks everything: both rows
   sessionless and of the harness; the stored row active, local-observed, of
   this machine, with the key **and** content hash an import of the rebuilt
   row would store; the holding row stored active; the stored JSON valid.
   Identical content is taken to mean the stored row aggregates exactly the
   candidate's turns, all of them counted in the holding row; it proves equal
   aggregates, not equal turns (see the residual of 2026-12-05 under
   Consequences). Anything else stays active
   (`unmatched`); a matched row whose stored JSON fails validation stays active
   and is counted (`skipped`, surfaced as `rowSupersession.storeRefused`).
4. **A failed database read defers the export.** When the Cursor database
   exists but cannot be read, the pass reconciles no CSV turn and warns
   (`cursorCsv.deferred`). Otherwise every turn would become an orphan row
   beside the stored session row that already holds it, and nothing would ever
   remove it. The exports stay on disk; the next pass with a readable database
   reconciles them.

No schema change: the `superseded` status and the `superseded_by` column
already existed. No bundle version change: bundles already carry superseded
rows (ADR 0089, amended 2026-12-05).

## Consequences

- On the first pass after this change, export rows of the reproduced shape
  already stored twice are superseded, which lowers Cursor totals by those
  duplicates only.
- A superseded row reactivates if a later pass emits it again.
- Known residual, a double count this rule cannot prove and leaves active:
  a row built from an input that is no longer read or has changed (including a
  configured CSV replaced by another export), a row built while the composer
  windows differed (a turn that moved between an export row and a session row,
  or an orphan stored during a failed database read before this change), and
  inputs whose modification times do not follow staging order. Apart from the
  collision below, the rule never hides usage; it leaves the duplicates it
  cannot prove.
- Known residual, recorded 2026-12-05 after review: the store's proof is equal
  key and content hash, and an export row's content holds aggregates only (its
  first and last turn times, call count, per-type tokens, costs, per-model
  segment totals, models, and the file of its first turn), not its member
  turns. A stored row whose input changed (typically a configured CSV
  replaced by another export at the same path) is therefore superseded
  when a prefix of this pass's inputs rebuilds a cluster that collides with
  it on every one of those fields while holding at least one different turn
  (the same first and last turn and totals, a middle turn moved or swapped).
  The stored row's turns that no current input holds then count nowhere: an
  undercount, the opposite of the residual above. It needs an exact
  collision on all of those fields at once, so it is not expected from real
  exports, and it is not detectable from stored data. The fix is the turn
  digest of the future work below (usage schema 6, deferred by the operator);
  no schema change is made for it now. Pinned by the engine regression "a row
  whose configured export was replaced by an exactly colliding cluster is
  superseded".
- Each pass with n CSV inputs runs up to n − 1 extra reconciliations, bounded
  by the 64-input cap.

## Rejected alternatives

- **Interval containment**: supersede any stored export row whose interval
  lies inside an emitted one. Configured CSV paths are re-read on every pass,
  so after an operator replaces a configured export with a different one,
  other turns in the same interval would hide a row whose turns exist nowhere
  any more.
- **Re-keying export rows on cluster start and harness**: rewrites the key of
  every stored export row and still double counts when a start moves or two
  clusters merge.
- **Absence-based replacement of the whole sessionless set**: retires every
  stored export row a pass does not emit, so a deleted or unreadable export
  would erase usage (ADR 0089, rejected alternative).

Future work, the full fix: record each export row's turn set (or a digest of
its turn keys) in usage schema 6, so supersession can prove membership for
every row. Rows stored before it stay under this rule.

## Evidence

- [Store write](../../packages/usage-store/src/local-rows.ts) (`supersedeReproducedLocalRows`)
- [Cursor collector](../../packages/local-collectors/src/collectors/cursor.ts) (`rebuildSupersededSessionlessRows`, `collectCursorCsv`)
- [Engine session pass](../../packages/usage-engine-runtime/src/source-adapters.ts) (`supersedeReproducedSessionRows`)
- [Store regression](../../packages/usage-store/src/index.test.ts) ("sessionless row supersession")
- [Collector regression](../../packages/local-collectors/src/db-collectors.test.ts) ("Cursor export supersession", "defers Cursor CSV import while the Cursor database cannot be read")
- [Engine regression](../../packages/usage-engine-runtime/src/collected-usage-preservation.integration.test.ts) ("overlapping Cursor exports count each turn once")

## Amendment 2026-12-06: recorded rows

This decision applies to rows without a source turn record ([ADR 0100](0100-source-turn-records-prove-cursor-duplicates.md)).
When the collection that carries the pairs also declares a source turn key version,
`supersedeReproducedLocalRows` counts a pair `unmatched` when the stored row has a record of
that version for its exact content hash; a record of another version is treated as absent. Such
a row is decided by its record alone, which removes the residual above (a stored row whose
turns differ from the rebuilt ones) for every row recorded since. The status rewrite itself is
shared with ADR 0100 (`rewriteActiveRowAsSuperseded`), still restricted to sessionless rows here.
