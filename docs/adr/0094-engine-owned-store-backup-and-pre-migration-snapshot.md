# ADR 0094: Engine-owned store backup and pre-migration snapshot

- **Status**: Consolidated under [ADR 0075](README.md#product-and-storage) (2026-12-12)
- **Date**: 2026-12-05
- **Amends**: [ADR 0009](0009-sole-writer-usage-engine-and-direct-sqlite-readers.md)
  (its backup sentence: a clean engine stop is no longer the only supported
  file-level backup path)
- **Extends**: [ADR 0075](0075-local-store-schema-evolution.md) rule 1 (rollback
  restores a backup: the engine now takes one before every migration)

## Context

The usage store is the only copy of usage rows whose harness files have since
been purged (ADR 0089), of the operator's Work threads, and of quota history.
Its backup was a manual procedure that required stopping the stack, and nothing
copied the store before the engine migrated it on an upgrade, although
migrations are forward-only. A code comment justified relaxed durability by
saying the store "is rebuilt from local session files", which is false.

`bun:sqlite` exposes no online backup API: `serialize` loads the whole database
into memory. Copying the file and its `-wal`/`-shm` siblings is unsafe. SQLite's
`VACUUM INTO` writes a transactionally consistent copy from one read
transaction, so it is correct on a live WAL store while the engine writes, and
it never writes its source. Measured on 2026-12-05 (SQLite 3.53.4, Bun 1.4.4),
on scratch stores: `VACUUM INTO` of a 1 GiB WAL store took 0.9 s on a
`mode=ro` connection, the copy excluded the uncommitted rows of a concurrent
`BEGIN IMMEDIATE` writer, and its `integrity_check` returned `ok`; on a 1.2 GiB
store of 256 Ki rows, copy, `quick_check` and SHA-256 together took 2.0 s. A
connection with `PRAGMA query_only = ON` refuses `VACUUM INTO` ("attempt to
write a readonly database"), even though it writes only the destination.

## Decision

1. **Mechanism: `VACUUM INTO`.** A store backup is a SQLite copy written by
   `VACUUM INTO` into a file created empty and `0600` first, with
   `O_CREAT|O_EXCL`, so it is owner-only from its first byte and never
   overwrites anything.
2. **Manual mode in the engine.** `bun --no-env-file apps/usage-engine/src/main.ts
   backup --to <directory>` takes a backup whether the engine runs or is
   stopped. It opens the store read-only (`mode=ro` URI,
   `SQLITE_OPEN_READONLY|URI|NOFOLLOW`, the same file-identity checks as the
   reader) without `query_only`, which refuses `VACUUM INTO`; `mode=ro` still
   forbids writing the source. It never takes the writer lease, so it cannot
   contend with a running engine. Unlike a reader it accepts any
   `user_version`: backing up an older store before an upgrade is its main use.
   A relative directory is resolved against the operator's working directory.
   An absent directory is created `0700`; an existing one must be a real
   directory owned by the current user with mode `0700`. The process writes one
   JSON line, `{ ok: true, file, manifest }` (exit 0) or `{ ok: false, reason }`
   (exit 1), with the typed reason only: a message carries paths.
3. **Where the code lives.** `packages/usage-store/src/backup.ts` produces
   copies. `backupUsageStore` is exported from the usage-store `./writer`
   facade, never `./reader`, and reaches `apps/usage-engine` through
   `@ai-usage/usage-engine-runtime/recovery`, so web and CLI gain no backup
   path. The snapshot function is internal to the package.
4. **The migration says whether it has work.** Several migration steps detect
   their own work under the current `user_version`, so a predicate computed
   before the migration cannot see every change. `migrate(db, { beforeChange })`
   runs its steps in its `BEGIN IMMEDIATE` as before and, when the probe or any
   step reported a change on a store that had tables before the open, calls
   `beforeChange` before it commits, with the names of the steps that reported
   a change. An open with nothing to do commits once and never calls it; a
   fresh store never calls it.
5. **The snapshot copies the store as it was.** The pre-migration snapshot
   runs under the writer lease, inside the writer open, while the migration
   transaction is held: it opens a read-only connection of its own and copies
   from it. A WAL reader sees committed data only, so the copy is exactly the
   store before the migration, and no other writer can interleave between the
   copy and the commit. `VACUUM` cannot run on a connection with an open
   transaction, which is why the copy uses its own connection.
6. **The manifest is the commit marker.** Order: reserve the copy's name with
   an empty `0600` file, `VACUUM INTO` a partial file beside it (created empty
   and `0600` the same way, named
   `<copy stem>.<16 hex digits of the SHA-256 of the store's file name>.partial`),
   `fsync` it, verify it (`PRAGMA quick_check` for the snapshot,
   `PRAGMA integrity_check` for the manual mode; it must answer `ok`, and its
   `user_version` must equal the source's), rename it onto the reserved name and
   `fsync` the directory, write the manifest exclusively and `fsync` it, then
   `fsync` the directory again. A start killed while it copies therefore leaves
   a partial file, never a complete-looking copy. Any failure removes
   what the attempt created, the manifest first, and fails typed; no manifest
   stands beside a bad copy. The copy is
   `usage-store-<UTC yyyyMMddTHHmmssSSSZ>-schema<n>-<kind>.sqlite` and its
   manifest has the same name with `.json`. The manifest holds no path: `kind`
   (`manual` | `pre-migration`), `createdAt`, `sourceSchemaVersion`,
   `targetSchemaVersion` and `migrationDigest` (snapshots only, decision 7),
   `bytes`, and the `sha256` of the copy.
   A manual backup refuses a taken name (`invalid-input`); a snapshot moves to
   the next free millisecond, so two stores sharing a directory, or a frozen
   clock, never fail a migration over a name.
7. **A failed snapshot stops the migration.** The writer open fails with the
   existing reason `migration-failure`, and the store stays at its previous
   version. No new `UsageStoreErrorReason` exists. Repeated failing starts are
   bounded: at three or more snapshot manifests of the same migration created
   in the last 24 hours, the open takes no further copy and fails with
   `migration-failure` (snapshot limit reached, inspect the store). One failure
   episode therefore keeps at most three copies. The same migration means the
   same store (its file name), in the same state (its schema, `user_version`
   and `migration.*` markers), about to be changed by the same steps toward the
   same target version; the manifest records their SHA-256 as
   `migrationDigest`. A failing start repeats all of them. A migration that
   committed changed the schema or a marker, or ran other steps, so successive
   code versions that each migrate the store, under one schema version or
   across several, do not count against each other, and neither do two stores
   of one directory. The exception is a later version's step of the same name
   that changes rows only, without a marker, from the same state. A manifest
   without a digest is not counted.
8. **Snapshot directory.** Snapshots go to `<store dir>/backups/pre-migration/`.
   `<store dir>/backups/` may already exist with any mode, as the operator's own
   backups directory: it must be a real directory (not a symlink) owned by the
   current user, is created `0700` if absent, and is never chmodded.
   `pre-migration/` is created `0700`, or must be a real directory owned by the
   current user and is chmodded to `0700`. Anything else is a snapshot failure.
9. **On by default, never deleted by code** (operator decision of 2026-12-05).
   Every migration that changes an existing store takes a snapshot; no setting
   turns it off, and no code prunes snapshots. What a snapshot attempt killed
   while it copied leaves, its partial file and the empty file that reserved
   its name, has no manifest and is not a snapshot: the next snapshot of the
   same store removes it before copying, so killed starts never pile up full
   copies. That snapshot runs inside the store's migration transaction, so no
   other attempt of the same store can be writing it, and another store's
   partial files carry another name and stay. A manual backup killed while it
   copies leaves the same two files in its destination, where nothing removes
   them: concurrent manual backups may share a destination. A kill between the
   rename and the manifest, a window of milliseconds, leaves a copy without a
   manifest that nothing removes or counts.
10. **`synchronous = NORMAL` stays.** In WAL mode it can lose the most recent
    commits on power loss, never corrupt the file. Rows from harness files that
    still exist are collected again; an operator Work command or a delegation or
    review state change of the last moments before the cut can be lost. That
    trade is accepted.
11. **The retired Memory store is not backed up by code.** The engine no longer
    opens `memory.sqlite` (ADR 0084, ADR 0075 rule 4); the operator procedure
    keeps its manual copy.

## Consequences

- Rollback (ADR 0075 rule 1) can always restore the snapshot taken before the
  migration it undoes, with the code revision that wrote the store.
- The first start after an upgrade with migration work takes time proportional
  to the store size. At the measured rate this stays far below the 30 s
  production readiness deadline for any plausible store.
- Snapshots accumulate under `backups/pre-migration/` until the operator removes
  them; the operator owns that space.
- Every migration step must keep returning `true` exactly when it changes the
  store, and `false` on a store that already has its change; a step that
  reported a change on every open would snapshot on every start.

## Rejected alternatives

- **A pure `pending(db)` predicate per self-detecting step.** It duplicates
  each step's detection logic and drifts the first time a step is added.
- **Snapshot on the writer's own connection after rolling the first pass back,
  then migrating again.** The writer lease is released between the two
  transactions, so a second writer can interleave, and every migration does its
  work twice. Reading through a separate connection while the transaction is
  held gives the same copy without either cost.
- **Pruning to the last N snapshots, or an opt-in switch.** Deleting operator
  data automatically is hard to reverse, and an opt-in is off at the moment it
  matters.

## Evidence

- [`packages/usage-store/src/backup.ts`](../../packages/usage-store/src/backup.ts)
  and its tests; `migrate` in
  [`packages/usage-store/src/migration.ts`](../../packages/usage-store/src/migration.ts);
  the writer open in
  [`packages/usage-store/src/connections.ts`](../../packages/usage-store/src/connections.ts).
- The engine mode in
  [`apps/usage-engine/src/process-backup.ts`](../../apps/usage-engine/src/process-backup.ts)
  and the real-process proof in
  [`apps/usage-engine/src/process-child-stores.test.ts`](../../apps/usage-engine/src/process-child-stores.test.ts).
- Operator procedure: [`docs/local-store-upgrade.md`](../local-store-upgrade.md).
- Plan: [`plans/133-store-backup-and-durable-writes.md`](../../plans/133-store-backup-and-durable-writes.md),
  packet A.
