# ADR 0100: A Cursor row records the export turns it holds, so a stale copy of them is superseded

- **Status**: Accepted (2026-12-06, plan 158; operator answers below)
- **Date**: 2026-12-05
- **Extends**: [ADR 0098](0098-reproduced-export-rows-are-superseded.md) (its future
  work: per-row turn sets), [ADR 0089](0089-collector-declared-row-retirement.md)
  (the collector declares, the store owns the mechanics),
  [ADR 0075](0075-local-store-schema-evolution.md) rule 2 (an additive table
  keeps `user_version`), [ADR 0094](0094-engine-owned-store-backup-and-pre-migration-snapshot.md)
  (the pre-migration snapshot covers the first start)

## Context

A Cursor usage-events export becomes usage rows in two ways
(`packages/local-collectors/src/collectors/cursor-reconcile.ts`). A turn inside
a composer window is merged into that composer's session row, whose tokens,
costs and call count then come from its turns only. A cluster of turns no
window claims becomes a sessionless export row. Each turn read in one pass goes
to exactly one row.

Rows outlive the pass that built them. A row a later pass no longer emits stays
active: absence never retires (ADR 0089), and Cursor declares no retirement.
When the same turns now sit in another row, they count twice. ADR 0098
supersedes a stored export row only when a prefix of this pass's files rebuilds
it with the same key and content. That proves equal aggregates, not equal
turns, and it never covers a row built under other composer windows.

Plan 129's packet D measured that gap on a store copy (2026-12-05). 347
sessionless Cursor rows, all from the other machine, overlap an active session
row of the same origin: 729,284,758 tokens. 307 of them lie inside a session
row's interval. The current reconciliation cannot emit such a row, because a
turn inside a session row's interval is inside its window. For 140 session rows
(439,484,123 tokens), the export rows inside them add up exactly to the
session's own tokens and calls. For March to June 2026, the overlapping export
rows add up exactly to the session rows, month by month. So one side of each
pair is stale. Two histories produce this. In the first, export rows were built
while a pass saw no window: the database was absent, or unreadable while CSV
import continued, as code before plan 129 did, or the reconciliation rules
changed. In the second, session rows stayed behind after their composer left
the Cursor database. Stored data cannot tell the two apart. The collector of
the origin machine can: it knows which rows it still emits and which turns each
one holds.

A row's JSON cannot carry its turns. Merge rows are validated against a strict
key allowlist (`MERGE_ROW_KEYS` in `packages/report-core/src/merge-bundle.ts`,
`hasOnlyKeys` in `serialized-usage-validation.ts`). A new field would make
every older binary and peer reject the row, and would change the content hash
of every Cursor row. `usage_row_enrichments` holds report-composed
contributions (CONTEXT "Enrichment contribution"), which a turn set is not.

## Decision

1. **A row records the turns it holds.** Each Cursor row that holds at least
   one export turn gets a source turn record in a new local table,
   `usage_row_source_turns`, one row per usage row key. The record holds the
   sorted turn keys, their count and SHA-256 digest, the harness, the key
   version, the content hash of the active form of the stored row it
   describes (for a superseded row, the hash it had while active), and
   whether it is coverage-only (decision 3). A turn key
   is the first 32 hexadecimal characters of the SHA-256 of the collector's
   native turn key (`cursorCsvTurnKey`), under key version 1. The digest only
   detects change; membership is proved from the keys. A record is valid only
   while four things hold:
   - the row's active form still has the content hash the record holds;
   - its version equals the version the collector declares;
   - its keys parse as sorted, distinct keys, as many as its count;
   - its digest matches.

   A record with another content hash or version is treated as absent. A
   record that fails to parse or whose digest differs is corrupt: its row is
   counted as refused, keeps its status, and no other rule decides it.
   Records never leave the machine: no merge bundle, served revision or usage
   snapshot carries them.
2. **The collector declares, the store re-checks.** When the CSV read succeeded
   and the database was absent or read without failure, the Cursor collector
   declares which emitted row holds each turn read in the pass
   (`HarnessAdapterCollection.sourceTurns`). Each turn is in exactly one
   holder. A holder with more turns than the store bound is left out, with a
   warning. In one IMMEDIATE transaction, the store keeps only holders stored
   active with exactly this pass's content (verified holders). It writes their
   records when they changed, then decides the stored rows this pass did not
   emit: active, local-observed rows of this machine and harness. An emitted
   row whose stored form the import kept (an incoming usage-unavailable row
   never replaces stored usage, ADR 0089) is decided the same way when it has
   a record that decides it: the pass rebuilt it without its turns, which
   another composer may now hold.
3. **Recorded rule.** A record proves which turns its row holds. A row with
   a valid record is superseded when every recorded turn is held by a verified
   holder. Its `superseded_by` names the holder of most of them, ties broken
   by the smallest row key. When only some of its turns are held, the row
   stays active and is counted (`partiallyHeld`). Its other turns are in no
   input any more, so superseding it would hide them.

   A coverage-only record proves less: only that its row is taken to still
   count the recorded turns. A record becomes coverage-only when the import
   rewrites a session row, stored active, to content that carries no export
   artifact and differs from what the record names: a composer whose turns
   left the input falls back to its database measure, and Cursor never
   retires its row. The import moves the record to the row's new content hash
   and marks it (`coverage_only`) in its own transaction, whatever kind of
   pass ran it, so a pass that stops after its import leaves no fallen-back
   composer's record naming content its row no longer has. A session row
   rebuilt from export turns gets no move: those turns may be fewer than, or
   other than, the recorded ones, and keeping turns it no longer holds counted
   would hide a superseded row whose turns then count nowhere. Its record
   stays stale, so it counts as absent until a declared pass writes the
   record of the turns the row now holds. A declared pass writes a fresh
   record for each verified holder. A pass without a
   declaration (the export read failed, or no export is configured) does
   nothing more: it supersedes and reactivates nothing. A sessionless row's
   record is never moved, because an export row holds only what its export
   holds. A coverage-only record never decides its row: the row is decided as
   a row without a valid record (decision 4), so a database measure that
   counts more requests than the recorded turns is never superseded by them.
   A record written for a verified holder or by the legacy rule decides again.

   That a fallen-back composer still counts its recorded turns is an
   assumption the store cannot check. The collector assigns an export turn
   to a composer by its time window, and the composer's database tokens are
   a separate aggregate, marked partial, that may leave the turn out. In
   that case the coverage-only record keeps a superseded export row hidden
   while the turn counts nowhere. This loss risk is accepted: reactivating
   the export row instead would count the turn twice whenever the measure
   does include it, and the store cannot tell the two cases apart. The
   sequence test's database measure always includes the turn, so it does not
   pin this case.

   A supersession lasts only while it holds. In the same transaction, after
   the supersessions, a superseded row with a valid record is reactivated when
   one of its recorded keys is counted nowhere. This includes a row this pass
   emitted but the import kept superseded (an incoming usage-unavailable row
   never replaces stored usage). A key is counted in two cases:
   - a verified holder holds it;
   - the valid record of another active row of this machine and harness
     records it, coverage-only or not.

   Candidates are decided in row-key order, and a reactivated row's keys count
   for the next one. The reactivated row then counts its held turns twice
   (`partiallyHeld`), and no turn counts nowhere. This covers inputs that
   shrank, such as a configured export replaced by a narrower one.

   Two residuals follow. A database measure that counts a turn, and possibly
   more, stays active next to an export row that holds the turn, so the turn
   counts twice. The store cannot split a database measure, and a row built
   from database tokens carries no export artifact, so decision 4 never
   supersedes it either. And a declared pass that stops after its import (the
   engine is stopped, the process dies, or the supersession transaction
   fails) leaves the rows it imported undecided and without a record of
   their turns. A row it imported holding a turn stays active next to the
   row that records it, or a superseded row recording that turn comes back
   next to it, so the turn counts twice. That is a duplicate, never a loss.
   It ends when a completed pass proves one of the two rows held elsewhere:
   by its record, or, for the row left without a record, by the exact
   aggregates of decision 4. When the turns later held in that row's
   interval no longer add up to its fields (a wider export adds a turn
   inside it), decision 4 cannot prove it, and the duplicate lasts until the
   row is emitted again and recorded.
4. **Legacy interval rule.** A row without a valid record (stored before this
   decision, or since rewritten), or whose record is coverage-only, is
   superseded when the held turns in its interval add up exactly to its
   observed fields. It must be a sessionless row, or a session row whose
   source carries an export artifact. The fields are the
   call count, the four token counts, the actual and quota costs (within 1e-9
   relative), the per-model token segments (or the model set for rows without
   segments), and the last turn instant. A sessionless row is also compared on
   its first turn instant. A session row's `date` is the composer's creation,
   not a turn, so its first instant is only bounded. A sessionless row is
   tested against all held turns in `[date, endDate]`, then against those
   whose holder is sessionless. A session row is tested against all held turns
   in `[date − lead, endDate]`, with `lead` the collector's reconcile window.
   `costApprox`, `costKnown` and the artifact path are left out: pricing is
   recomputed and can change between versions, and the holder may come from
   another export file. This is the same kind of proof as ADR 0098 (equal
   aggregates, not equal turns), but weaker: ADR 0098 matches the full
   content hash. In exchange it does not depend on file order. It proves what
   neither ADR 0098 nor a turn set alone can reach: rows built under other
   composer windows, and session rows left behind by a vanished composer. A
   row it supersedes gets a record of the matched turns, so the reactivation
   of decision 3 covers it.
5. **ADR 0098 applies to unrecorded rows only.** When the collector declares a
   key version, `supersedeReproducedLocalRows` leaves a row alone when a
   record of that version matches its content hash. A record of another
   version is treated as absent, as in decision 1. For recorded rows this
   removes ADR 0098's residual: superseding a row whose stored turns differ
   from the rebuilt ones. ADR 0098 keeps one case for legacy rows that the
   interval rule misses: a newer export that adds a turn inside an older
   cluster's interval.
6. **Session rows are candidates.** A stored session row that this pass does
   not emit (its composer left the database), whose turns are all held by
   other rows, is superseded like an export row. Its tokens stay counted in
   the holders, which may carry no project or title.
7. **No schema version, no bundle version.** The table is additive under usage
   version 5 (ADR 0075 rule 2). Its migration step reports work on the first
   open, so the engine takes its pre-migration snapshot (ADR 0094) before any
   row can be superseded under this rule. `USAGE_STORE_SCHEMA_VERSION` and
   `USAGE_MERGE_BUNDLE_VERSION` do not change. An older binary at version 5
   ignores the table and keeps reading superseded rows as non-active.
8. **The origin machine resolves its rows; peers follow.** Only the store that
   observed a row supersedes it. A machine holding another machine's rows as
   portable copies has neither their turns nor their composer windows, and
   applies no rule of its own. The origin's next merge bundle carries the new
   statuses, reactivations included (ADR 0089, amended 2026-12-05). The
   `/sync` preview shows them before confirmation. A peer's copy keeps
   `superseded_by` null: bundles carry the status, not the pointer.

## Consequences

- On the first Cursor pass after the upgrade on the origin machine, the stale
  rows the interval rule proves are superseded. That lowers Cursor totals by
  those duplicates only. Records are written for every holder. Later passes
  write a record only when it changed, and advance the generations only when
  a row was superseded or reactivated.
- A superseded row becomes active again when a later pass emits it, through
  the ordinary import, or when one of its recorded turns is counted nowhere
  (decision 3). Its record then describes it again.
- Residuals, left active and counted where the store knows them:
  - A recorded row whose turns are only partly held (`partiallyHeld`), a
    reactivated row included: the held part counts twice.
  - A legacy row whose turns are no longer read, or whose interval also held
    turns that another row claimed when it was built.
  - A row of a machine that no longer runs this code.
- A residual that can hide usage without a collision: a row ADR 0098
  superseded, plan 129's rows before this decision included, has no record
  and is never reactivated. When its holder is emitted again with the same
  key but without one of its interior turns, that turn counts nowhere.
- Residuals that can hide usage, each needing an exact collision:
  - The legacy rule's collision: a row whose input changed is superseded when
    the current turns in its interval collide with it on every compared
    field. That is the residual ADR 0098 accepted, on fewer fields, for
    unrecorded rows only. Reactivation does not undo it: the record written
    at supersession holds the colliding turns.
  - A stale record that looks valid. A pass that records nothing (an older
    version-5 binary, or a pass interrupted between the import and the record
    write) rewrites a row with content of the same hash but other turns. The
    record then describes turns the row no longer holds.
- A turn key compares the token total, not its split between input, output
  and cache tokens (`cursorCsvTurnKey`). Two turns that differ only in that
  split are the same turn. A holder's per-type tokens and priced cost can then
  differ from those of the row it supersedes; its total does not.
- Records cost about 33 bytes per turn. The measured store would hold about
  7,500 turns, about 250 KB.
- A change to `cursorCsvTurnKey` must raise the key version. Records of the old
  version are then ignored, and their rows fall back to the legacy rule.

## Rejected alternatives

- **A digest of each row's turns, without the keys.** It proves that two sets
  are equal, not that a row's turns are all held elsewhere, which is the D4
  case (a cluster's turns split between a session row and another export row).
- **Turn keys in the row JSON.** Every older binary and peer rejects the row
  (strict key allowlist), every Cursor row is rewritten, and peers, which never
  supersede another machine's rows, gain nothing from it.
- **Usage schema 6 with a column on `usage_rows`.** It forbids older binaries
  from opening the store and widens the hottest table, for data only the writer
  reads. An additive table needs neither.
- **Reusing `usage_row_enrichments`.** It holds values that report reads compose
  with the base row. A turn set is proof material that no report reads.
- **Resolving another machine's rows on the consumer by interval overlap.**
  Without the turns, overlap is not proof: a sandwiched composer window
  legitimately places a session row inside an export row's interval, and
  superseding on overlap would hide usage.
- **A data-quality flag on overlapping rows.** Provenance is per metric, never
  a global flag (ADR 0016). A residual is counted in the source's wide event.

## Operator answers (2026-12-06)

Given at `fe3dfec1` for plan 158's three operator decisions:

1. **Rows stored before records**: option 1, the legacy interval rule of
   decision 4 (equal aggregates on the compared fields).
2. **Stale session rows**: option 1, a session row is a candidate like an
   export row (decision 6).
3. **Where the fix runs**: on the machine that collected the rows (decision 8).
   The code lands now; counting and upgrading on that machine, then importing
   its bundle here, stays the operator's (plan 158, packet D).

## Execution notes (2026-12-06)

- A declared holder counts as verified only when the same pass also emitted
  it, besides being stored active with exactly that content. A declaration
  with an empty holder, a row declared twice, a malformed turn key or a
  non-finite turn value is refused like a duplicated turn (`invalid-input`).
- `supersededLegacy` is the part of `superseded` the legacy rule proved; the
  engine adds `superseded + reactivated > 0` to the pass's `changed`.
- The migration step is named `migrateSourceTurnRecords` in the migration
  digest of the pre-migration snapshot.
- When the store supersedes a row, the engine forgets what it imported for
  every session the pass did not emit. A superseded session row that a later
  pass emits unchanged then reaches the store and becomes active again,
  instead of being left out as already imported.
- Renaming the machine rewrites the content hash of every local row, so the
  same transaction moves each record that described the row's active form
  to the new active-form hash. A record that was already stale stays stale.
- Coverage is kept by the import itself (`importLocalRows`, in its
  transaction, for the rows it updated); the engine makes no separate call
  for it.
- The rule is checked by an exhaustive sequence test at the store seam: one
  composer and one export turn, every pass (export holds the turn, lacks it,
  fails, or is not configured; composer in the database, gone, or with usage
  unavailable; a declared pass may stop after its import) and one machine
  rename, explored until no new store state
  appears. After every step it checks that no collected request is lost, that
  the turn counts twice only in the residuals of decision 3, that no
  superseded row is reactivated while another active row counts the turn
  outside the interrupted-pass residual, and that a pass without a
  declaration decides nothing. Its one-turn, one-composer world cannot
  replace or narrow an export, or move a turn between composers: separate
  store regressions pin those sequences (a composer rebuilt from other turns
  by a pass that stops after its import; a turn taken by a closer composer
  while the import keeps the first one's stored form).

## Evidence

- [Store module](../../packages/usage-store/src/source-turn-records.ts) (`supersedeHeldSourceTurnRows`) and
  [table](../../packages/usage-store/src/source-turn-schema.ts); coverage kept by the import in
  [`source-turn-coverage.ts`](../../packages/usage-store/src/source-turn-coverage.ts) (`keepSourceTurnCoverage`);
  the shared status rewrite and the ADR 0098
  restriction in [`local-rows.ts`](../../packages/usage-store/src/local-rows.ts) (`rewriteActiveRowAsSuperseded`)
- [Cursor declaration](../../packages/local-collectors/src/collectors/cursor-csv.ts) (`cursorSourceTurn`,
  `declareCursorSourceTurns`) and [reconciliation](../../packages/local-collectors/src/collectors/cursor-reconcile.ts)
- [Engine session pass](../../packages/usage-engine-runtime/src/source-adapters.ts) (`supersedeHeldSourceTurnSessionRows`)
- [Store regressions](../../packages/usage-store/src/index.test.ts) ("held source turn supersession", with
  "every pass sequence of one composer and one export turn") and
  [migration](../../packages/usage-store/src/migration-outcomes.test.ts) ("families added under the same version")
- [Collector regressions](../../packages/local-collectors/src/db-collectors.test.ts) ("Cursor declares held source turns")
- [Engine regressions](../../packages/usage-engine-runtime/src/collected-usage-preservation.integration.test.ts)
  ("a Cursor turn counts once whichever row holds it", and the two "exactly colliding cluster" tests)
