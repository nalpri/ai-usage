# Plan 133: Back up the usage store, write config durably, and keep one bad JSON value from bricking a read

> **Executor instructions**: This plan is a program of six packets (A–F). One
> packet per agent, in the order given in "Packet status". Stay inside the
> packet's write scope. Run every verification command and confirm the
> expected result before moving on. If a STOP condition occurs, stop and
> report; do not improvise. When done, update this plan's status row in
> `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat bd020477..HEAD -- packages/usage-store/src apps/usage-engine/src packages/local-machine/src/machine-config.ts packages/usage-engine-runtime/src/jira-sync.ts packages/usage-engine-runtime/src/provider-quota-refresh.ts packages/report-data/src/work-thread-read.ts packages/report-core/src/work-thread-view.ts packages/web-contract/src/work-threads.ts apps/web/src/lib/features/work docs/local-store-upgrade.md docs/architecture.md docs/adr/0009-sole-writer-usage-engine-and-direct-sqlite-readers.md CONTEXT.md`
> If a file your packet touches changed since `bd020477`, compare the
> "Current state" excerpts of that packet with the live code before
> proceeding. A cited symbol that no longer exists is a STOP.

## Status

- **Priority**: P1
- **Effort**: L overall (A: M, B: S, C: M, D: M, E: S, F: M)
- **Risk**: MED. A adds a step to every writer open that finds a pending
  migration; C and D change what a corrupt stored value does on purpose
  (listed per site); everything else preserves behaviour.
- **Depends on**: none. Plan 142 packet "frozen identities" is independent
  (row identity is not in this plan).
- **Category**: bug (reliability, store safety)
- **Planned at**: commit `bd020477`, 2026-12-03
- **Origin**: two-pass audit of 2026-12-03 (read-only, main at bd020477)

## Why this matters

The usage store is the only copy of usage rows whose harness files have since
been purged (ADR 0089, ADR 0075 context), of the operator's own Work threads,
and of quota history. Its backup is a manual procedure that requires stopping
the stack, and nothing snapshots the store before the engine migrates it on
an upgrade, although migrations are forward-only. A code comment even justifies
relaxed durability by saying the store "is rebuilt from local session files",
which is false. Separately, the operator config and machine identity files are
replaced by `rename` without `fsync`, and one malformed JSON value in a stored
column can fail a whole read (the Work page) or block a source forever (Jira
sync), while other columns silently read as `null`. After this plan: one
command takes a consistent copy of a live store, the engine snapshots the store
before any migration, config writes survive power loss, and every stored JSON
column is decoded by one module whose failure policy is named per column.

## Findings covered

| Label | Finding (English) | Resolved by | Audit verification / what this plan confirmed |
|---|---|---|---|
| P03 | Add a backup command: the store is the only copy of purged sessions, Work tasks and quota history | Packet A | re-read · confirmed: no backup code anywhere (`rg -n "VACUUM INTO" packages apps` → nothing); procedure is manual in `docs/local-store-upgrade.md:505-525` |
| K13 | No backup command; `connections.ts:96-97` claims the store is rebuilt from session files | Packet A (steps A5, A6) | re-read · confirmed `packages/usage-store/src/connections.ts:96-97`; ADR 0009 line 69 and `docs/architecture.md:348-359` record "clean engine stop, then copy" as the only supported path |
| K13 (same premise) | `collectors/claude.ts:408` says the report "is rebuilt from those transcripts", false since the store keeps rows after pruning (ADR 0089) | Packet A (step A5b) | reported by plan 154's writer · confirmed `packages/local-collectors/src/collectors/claude.ts:407-408` |
| K18 (third item) | Config rename without fsync | Packet B | re-read · confirmed `packages/local-machine/src/machine-config.ts:179-198` (`writeFileSync` then `renameSync`, no `fsync` of file or directory); also writes `machine.json` (`:334`, `:378`) |
| K16 (event_json) | One invalid `work_thread_events.event_json` fails the whole Work read | Packet D | re-read · confirmed `packages/usage-store/src/work-thread-reads.ts:386-401` + `work-thread-rows.ts:59-72` (`validated` throws `corrupt`, `json` throws `SyntaxError`) |
| K16 (state_json) | Invalid `jira_sync_state.state_json` blocks every sync, no reset | Packet D | re-read · confirmed `packages/usage-store/src/work-fact-store.ts:514-535`; `packages/usage-engine-runtime/src/jira-sync.ts:28-30` passes every reason but `store-missing` through, so every run fails |
| K16 (projection) | Projection-version mismatch is untyped; the constant exists twice | Packet E | re-read · confirmed `served-report-store.ts:552` + `:556` (plain `Error`, mapped to `corrupt` by `errors.ts:108-114`) and `session-query-sqlite.ts:63` (`SESSION_QUERY_SCHEMA_VERSION = 17`, a second copy of `served-revision.ts:27`) |
| K16 (corpus) | No frozen corpus of persisted payloads guards ADR 0075 rule 3 ("reads only widen") | Packet F | re-read · confirmed: no test feeds literal stored JSON text to a reader (row identity goldens are plan 142, TEST-02) |
| DEBT-03 | One JSON-column decoder in the store with a named failure policy | Packet C (+ D for the behaviour changes) | re-read · confirmed 37 `JSON.parse` in 21 non-test files of `packages/usage-store/src` and five behaviours (table in packet C) |

Also found while verifying (same root cause as K16, folded into packet D): a
corrupt `provider_quota_source_state.cursor_json` throws a `SyntaxError` out of
`queryProviderQuotaSourceState(s)` (`provider-quota-store.ts:710`, `:771`), so
the quota refresh of that provider fails on every run, exactly like Jira.

## Packet status

| Packet | What | Depends on | Status |
|---|---|---|---|
| A | Store backup mode + automatic pre-migration snapshot + ADR + docs | — | TODO |
| B | Durable replacement of `config.json` and `machine.json` | — | TODO |
| C | One stored-JSON decoder; every durable-fact column declares its policy | — | TODO |
| D | Work events skip-and-count (surfaced); resumption checkpoints reset with a warning | C | TODO |
| E | Typed projection-version mismatch; one constant | — | TODO |
| F | Frozen corpus of persisted JSON | C, D | TODO |

Parallelism: A, B, C and E have disjoint write scopes and may run in parallel.
D starts after C is merged (it uses C's decoder and edits files C touches). F
runs last. A edits `connections.ts` and `migration.ts`; no other packet does.
C and E never touch the same file (C excludes the served-projection sites that
E owns).

## Operator decisions

1. **Automatic pre-migration snapshot: default, location, retention.**
   - (a) **Recommended**: on, always; written to `<directory of the usage
     store>/backups/pre-migration/` (for the default store,
     `$HOME/.config/ai-usage/backups/pre-migration/`); never deleted by code.
     Cost: one copy of the store per migration that has work to do (rare),
     and startup time proportional to store size on that start. Repeated
     failing starts are bounded by decision 6.
   - (b) On, but kept only for the last N snapshots. Changes step A4 (adds a
     pruning step and its tests). Deleting operator data automatically is a
     hard-to-reverse choice; not recommended.
   - (c) Off by default, enabled by an env switch. Changes A4 (gate) and the
     ADR text. Not recommended: the moment it matters is the one nobody
     remembers to enable it.
   Executor: implement (a) unless the operator has decided otherwise.
2. **Readiness deadline.** `tools/start-production.ts:12` gives the engine
   30 s to become ready, and runtime start (which opens the writer and thus
   takes the snapshot) completes before the rendezvous exists. If the
   measurement of step A0 shows the snapshot cannot fit for a plausible store
   size, the executor STOPs (see STOP conditions) and the operator chooses
   between raising the deadline and accepting that the first start after an
   upgrade can time out. The executor cannot measure the real store; the
   operator can report its size with `ls -l` on the store file.

## Design decisions (binding on the executor)

1. **Mechanism: SQLite `VACUUM INTO`.** It writes a transactionally consistent
   snapshot of the source from one read transaction, so it is correct on a
   live WAL store while the engine keeps writing; it never writes the source.
   `bun:sqlite` (Bun 1.4.4) exposes no online backup API
   (`node_modules/bun-types/sqlite.d.ts` has `serialize`, which loads the
   whole database into memory, and no `backup`). Copying the file and its
   `-wal`/`-shm` siblings is unsafe (the docs forbid it). `VACUUM INTO`
   requires the destination to be absent or an empty file: create it first
   as an empty `0600` file (exactly like `preparePrivateStoreFile`,
   `private-storage.ts:93-130`, with `O_CREAT|O_EXCL|O_WRONLY`) so the copy
   is owner-only from the first byte.
2. **Who runs it.** A new engine process mode `backup --to <directory>` in
   `apps/usage-engine` (next to `check`), working whether the engine is
   running or stopped. It opens the store **read-only** (`mode=ro` URI, same
   file-identity checks as `openValidatedReadOnlyUsageStore`,
   `connections.ts:160-231`) and never takes the writer lease, so it cannot
   contend with a running engine. Unlike the reader opener it accepts **any**
   `user_version`: backing up an older store before an upgrade is the main
   use, and the reader refuses `schema-too-old`. Whether `PRAGMA query_only =
   ON` permits `VACUUM INTO` is unverified; step A0 settles it (if it is
   refused, the backup connection omits `query_only` and keeps `mode=ro`,
   which already forbids writing the source).
   The pre-migration snapshot runs inside the writer open, on the writer's own
   connection, after the lease is held and outside any transaction (`VACUUM`
   cannot run inside one); see decision 4 for how it fits around `migrate()`.
3. **Where the code lives.** `packages/usage-store/src/backup.ts` (new: no
   existing module owns producing a copy of the store; `connections.ts`
   owns opening it and stays the caller). Export `backupUsageStore` from the
   `./writer` facade, **not** `./reader`: web and CLI may import the reader
   (`tools/check-package-boundaries.ts:236-247`), and they must gain no
   backup path. Only `usage-engine-runtime` and `usage-merge` may import the
   writer (`:251-256`), and only `apps/usage-engine` may compose
   `usage-engine-runtime` (`:258-259`), so re-export it from the existing
   `@ai-usage/usage-engine-runtime/recovery` entry (store maintenance already
   lives there) and call it from `apps/usage-engine`. The snapshot function is
   internal (called by `connections.ts`), not exported.
4. **Trigger of the automatic snapshot: the migration itself says whether it
   has work.** A predicate computed before the migration cannot see every
   step: several steps detect their own work under `user_version` 5 and are
   invisible to the probe, among them `rebuildWorkFactRunStateForOutcomeCode`
   (`work-fact-schema.ts:163-181`, which rebuilds `work_fact_run_state` and
   drops rows that fail the accepted-outcome SQL), the column additions of
   `migrateReviewAttemptSchema` (`review-attempt-schema.ts:127-138`),
   `migrateExecutorObservations` (`migration.ts:468-481`),
   `addClaudeDesktopMessageTime` (`:544-551`) and `addUsageRowColumns`
   (`:629+`). `migrate()` learns that work happened only after the steps ran
   (`:847-858`). So: `migrate(db, options?: { beforeChange?: () => void })`.
   It runs the steps inside its `BEGIN IMMEDIATE` as today; if the result is
   "changed" (`schemaChanged` from the probe or any step returning `true`) and
   `beforeChange` is given and has not run yet, it `ROLLBACK`s, calls
   `beforeChange()` (the snapshot, outside any transaction), then runs the
   steps again in a new `BEGIN IMMEDIATE` and commits. Steps are idempotent
   and deterministic over the store, so the second pass does the same work.
   An open with nothing to do commits once, as today, and pays nothing extra.
   A store with no tables before the open (a fresh store) never calls
   `beforeChange`. Rejected alternative: a pure `pending(db)` predicate per
   self-detecting step duplicates each step's detection logic and drifts the
   first time someone adds a step.
5. **Commit marker.** A backup is complete only when its manifest exists. Order:
   create empty `0600` file → `VACUUM INTO` → `fsync` the copy → verify the
   copy (`PRAGMA quick_check` for the pre-migration snapshot, `PRAGMA
   integrity_check` for the manual mode; both must return `ok`; its
   `user_version` must equal the source's) → write the manifest with `wx`,
   `fsync` it → `fsync` the directory. On any failure remove the partial copy
   and fail typed; never leave a manifest beside a bad copy. The manifest
   holds no absolute path (privacy): `kind` (`manual` | `pre-migration`),
   `createdAt` (ISO), `sourceSchemaVersion`, `targetSchemaVersion`
   (pre-migration only), `bytes`, `sha256` of the copy.
6. **Failure of the automatic snapshot stops the migration.** The writer open
   fails with reason `migration-failure` (existing reason; route it through
   `migrateWriterDatabase`'s mapping, `connections.ts:67-85`); the store stays
   at its previous version. No new `UsageStoreErrorReason` is added in any
   packet. **Bound on repeated failing starts:** a start whose migration fails
   after its snapshot would take another full snapshot on every restart, and
   snapshots are never deleted. Before snapshotting, count the manifests in
   `backups/pre-migration/` with the same `sourceSchemaVersion` and
   `targetSchemaVersion` created in the last 24 hours; at 3 or more, take no
   new snapshot and fail the open with `migration-failure` (message: snapshot
   limit reached, inspect the store). This keeps the open fail-closed and caps
   one failure episode at three copies.
6b. **Snapshot directory.** Snapshots go to `<store dir>/backups/pre-migration/`.
   `<store dir>/backups/` may already exist (it is where operators keep manual
   backups) with any mode: accept it as long as it is a real directory (not a
   symlink) owned by the current user, create it `0700` if absent, and never
   chmod it. The `pre-migration/` subdirectory is created `0700`; if it already
   exists, it must be a real directory owned by the current user, and it is
   chmodded to `0700` (as `preparePrivateStoreFile` does for the store
   directory, `private-storage.ts:93-102`). Anything else is a snapshot failure
   (decision 6).
7. **`synchronous = NORMAL` stays.** In WAL mode NORMAL can lose the most
   recent commits on power loss, never corrupt the file. The rows of those
   commits come from harness files that still exist at that moment and are
   collected again; what can be lost is an operator Work command or a
   delegation/review state change of the last moments before the power cut.
   That trade is acceptable; the comment at `connections.ts:96-97` is
   rewritten to say exactly this instead of the false "rebuilt" claim.
8. **Retired Memory store is not backed up by code.** ADR 0084 / ADR 0075 rule
   4: the engine no longer opens `memory.sqlite`. The docs keep its manual
   copy step.
9. **Decoder seam (packet C).** `decodeStoredJson(column, text, parse)`, where
   `parse: (value: unknown) => T | null` is the existing guard or parser of
   that column. It returns a typed result; policies are small named functions
   over that result. Plan 148 later replaces `parse` with an Effect Schema
   decoder; that swap must touch only the `parse` argument at each call site
   and the decoder's internals, never the policies.
10. **Scope of the decoder.** Durable fact columns only. Excluded on purpose,
    with the reason recorded in a comment at the decoder: JSON built in memory
    as map keys (`executor-observation-store.ts:201`,
    `executor-observation-schema.ts:167`); the client cursor
    (`work-thread-reads.ts:248`, an input, already validated as such); legacy
    rewrites inside `migration.ts:704`, `:756`; SQL-produced JSON from
    `json_extract` (`work-thread-branches.ts:167`, guarded by
    `json_array_length`); and served-revision projection content
    (`served-report-store.ts`, `focused-report-query-sqlite.ts`,
    `session-query-sqlite.ts`), which is derived, validated at publication and
    already fails typed `corrupt`, and sits on hot paths of up to 50,001 rows.
11. **Corrupt is never the same as absent.** A column that holds text that does
    not parse is a refused record, not SQL `NULL`. The record-level decoder
    then takes its existing invalid-record path (for example `jobFromRecord`
    returns `null` and `queryDelegationJobs` counts it in `skipped`,
    `delegation-store.ts:1164-1173`), which is ADR 0075 rule 3. Exception:
    decision 11b.
11b. **Delegation jobs and review attempts fail loudly; they are never skipped.**
    Reservations are judged in SQL from the row state alone: a row in a live
    state, or `lost` without `released_at`, reserves its target
    (`review-reservations.ts:110-111`). Lost-worker recovery finds such rows
    only through the decoding reads `queryReviewAttempts` and
    `queryDelegationJobs` (`packages/usage-engine-runtime/src/review-attempts.ts:694-705`,
    `delegation.ts:1498-1505`). A skipped row would never be marked lost, so
    nothing could release it, and it would hold its target and pool slot for
    good. A corrupt JSON column in these two families therefore fails the read
    with `corrupt`, naming the column. The existing skip of a row that parses
    but fails its shape check (`jobFromRecord` returns `null`) is older than
    this plan and has the same blind spot. It is not changed here and is
    recorded in the maintenance notes.
12. **Resumption checkpoints reset and warn.** A Jira sync checkpoint or a
    quota backfill cursor that does not decode is treated as absent (the
    conservative path: a full scan / a fresh backfill) and produces a visible
    source warning; the next successful run overwrites it. A checkpoint is
    progress, not history, so discarding it loses no fact.

## Findings re-checked and dropped

- **K18 (first item), "immutable" revision has `published_at`/`expires_at`
  rewritten in place** (`served-report-store.ts:1322-1342`): documented
  behaviour. ADR 0002, Plan 066 amendment (`docs/adr/0002-immutable-focused-report-revisions.md:25`):
  "unchanged current metadata may be renewed without rewriting projection
  content". Projection content is untouched; the audit itself called
  immutability triggers speculative with a single writer.
- **K18 (second item), command dedupe does not survive a restart**: runtime
  queue state is ephemeral by decision (`docs/architecture.md:734-736`), and the
  commands whose repetition matters are durably idempotent: Work commands
  replay from `work_thread_commands` (`work-thread-commands.ts:459-464`),
  delegation requests by idempotency key (`delegation-store.ts:699-711`), merge
  confirmation by preview token (`preview-stale`). The client rejects a result
  from another instance (`packages/usage-engine-control/src/client.ts:726`),
  and no caller acts on the `same-command-id` retry disposition (defined only
  at `contracts.ts:2412`, `:2436`). The remaining commands set state to a value.
- **K16, `config.json` is unversioned**: the parser keeps unknown top-level
  keys (`machine-config.ts:385-389` checks only known fields;
  `updateAiUsageConfig`, `:617-636`, rewrites what it parsed), so a version
  field would change no behaviour today. The real guard, "today's parser still
  accepts yesterday's file", is packet F's corpus.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| One usage-store test file | `cd packages/usage-store && bun test src/<file>.test.ts` | all pass |
| One engine test file | `cd apps/usage-engine && bun test src/<file>.test.ts` | all pass |
| One local-machine test file | `cd packages/local-machine && bun test src/<file>.test.ts` | all pass |
| One engine-runtime test file | `cd packages/usage-engine-runtime && bun test src/<file>.test.ts` | all pass |
| One report-data / report-core / web-contract test file | `cd packages/<pkg> && bun test src/<file>.test.ts` | all pass |
| Web unit tests (one file) | `cd apps/web && bun --filter @ai-usage/design-system build && bun run dev:prepare && bun test <path>` | all pass |
| Format + autofix | `bun x ultracite fix` | exit 0 |
| Fast static checks | `bun run check` | exit 0 |
| Lint (incl. boundary + export checks) | `bun run lint` | exit 0 |
| Typecheck | `bun run typecheck` | exit 0 |
| All package tests | `bun run test` | exit 0 |
| Full gate | `bun run verify` | exit 0 |
| Work browser regressions (packet D) | `bun run test:e2e` | exit 0 |

Tooling pitfalls: inside `.claude/worktrees/*`, `bun run check` inspects 0
files and still reports success (until plan 140 lands): run gates from the main
checkout or a worktree outside `.claude/`. The e2e stack uses fixed ports shared
by every worktree: never run two e2e suites at once. Agent shells may lack
`node`; the repo expects Bun.

## Global constraints

- Two planes (ADR 0009): only `apps/usage-engine` opens the usage store
  read-write. The backup mode opens it read-only. Web and CLI gain no backup
  path. The control plane carries nothing new.
- Effect code: typed `UsageStoreError` failures with an existing reason,
  bounded reads, no silent fallback (every skip is counted and surfaced, every
  reset produces a warning).
- Biome: cognitive complexity ≤ 20, non-test files ≤ 1,000 lines; never add a
  `legacy, plan 127` suppression. New code in a file that already carries one
  must not need it.
- Store safety: executors work on disposable stores only and never open
  `$HOME/.config/ai-usage` or any harness directory. No packet changes the
  store schema. Fixture tests do not establish that a real store has been
  backed up; running the new command on the real store is an operator step.
- Tests assert through a store, model, process or browser seam, never by
  reading a source file. No `.only` / `.skip`.

## Git workflow

- Branch per packet, from `main`: `feat/store-backup` (A),
  `fix/durable-config-writes` (B), `refactor/stored-json-decoder` (C),
  `fix/tolerant-stored-json-reads` (D), `fix/typed-projection-mismatch` (E),
  `test/persisted-json-corpus` (F).
- Conventional commits as in the log, for example
  `feat(usage-store): back up the store with VACUUM INTO before every migration`,
  `fix(local-machine): fsync config replacements`.
- Stage explicit paths only (never `git add -A`: parallel sessions share the
  worktree). Run `bun x ultracite fix` before committing. Commit only when the
  operator asked; never push or open a PR; no AI attribution anywhere.

---

## Packet A: Store backup mode and pre-migration snapshot

### Current state

- `packages/usage-store/src/connections.ts` — opens the writer and readers.
  The false durability comment, `:96-98`:
  ```ts
  // NORMAL only relaxes durability of the most recent commits; the store is rebuilt from
  // local session files, so WAL integrity is the property that matters here.
  db.exec('PRAGMA synchronous = NORMAL');
  ```
  Writer open order, `:87-108`: `preparePrivateStoreFile` → open → busy
  timeout → WAL → synchronous → sort pragmas → `foreign_keys` →
  `migrateWriterDatabase(db, dbPath)` (`:79-85`, maps failures to
  `schema-too-new` / `storage-failure` / `migration-failure`).
  Read-only opener `openValidatedReadOnlyUsageStore`, `:160-231`: identity
  check, `mode=ro` URI with `SQLITE_OPEN_READONLY|URI|NOFOLLOW`,
  `query_only`, then refuses any `user_version` other than
  `USAGE_STORE_SCHEMA_VERSION` (`:196-213`).
- `packages/usage-store/src/migration.ts` — `USAGE_STORE_SCHEMA_VERSION = 5`
  (`:30`); `probeStore` (`:110-145`) computes `schemaChanged`;
  `createBaseSchema` seeds four `migration.*` keys with value 0
  (`:210-213`: `machine-fleet-metadata-v1`, `machine-fleet-order-v1`,
  `rtk-contributions-v1`, `merge-row-v3-vcs`); `migrate()` (`:847-863`)
  probes, then runs every step inside `BEGIN IMMEDIATE`.
- `packages/usage-store/src/private-storage.ts` — owner-only file and
  directory helpers (`preparePrivateStoreFile`, `:93-130`; exclusive-create
  flags `:8`).
- `apps/usage-engine/src/process-arguments.ts` — modes `serve | once | check`
  (`:7-10`, parser `:39-63`). `apps/usage-engine/src/process.ts` —
  `UsageEngineProcessDependencies.check` (`:50`) and `run` dispatch
  (`:444-455`). `apps/usage-engine/src/process-check.ts` is the model for a
  store-touching foreground mode. `apps/usage-engine/src/main.ts:69-101` wires
  production dependencies.
- Docs that state the current policy and must change together:
  `docs/adr/0009-sole-writer-usage-engine-and-direct-sqlite-readers.md:69-73`
  ("The supported file-level backup path is a clean engine stop followed by a
  database copy"), `docs/architecture.md:348-359` ("ai-usage currently exposes
  no online-backup command"), `docs/local-store-upgrade.md:505-525`
  (manual `VACUUM INTO` after stopping the stack). `CONTEXT.md:205-211` lists
  "backup" and "database backup" as words to avoid for *Usage snapshot* and
  *Merge bundle*, so the new concept needs its own term.

### Files in scope

`packages/usage-store/src/backup.ts` (create), `packages/usage-store/src/backup.test.ts`
(create), `packages/usage-store/src/connections.ts`,
`packages/usage-store/src/migration.ts`, `packages/usage-store/src/writer.ts`,
`packages/usage-engine-runtime/src/recovery.ts` (re-export only),
`packages/local-collectors/src/collectors/claude.ts` (comment at `:407-408` only),
`packages/usage-store/src/migration.test.ts` (only if an existing assertion
counts files in the store directory), `apps/usage-engine/src/process-arguments.ts`,
`apps/usage-engine/src/process-arguments.test.ts`, `apps/usage-engine/src/process.ts`,
`apps/usage-engine/src/process.test.ts`, `apps/usage-engine/src/process-backup.ts`
(create), `apps/usage-engine/src/main.ts`,
`apps/usage-engine/src/process-child-stores.test.ts`, a new ADR in
`docs/adr/` + `docs/adr/README.md` index row, `docs/adr/0009-…md` (status line
"Amended by"), `docs/architecture.md`, `docs/local-store-upgrade.md`,
`CONTEXT.md`.

### Steps

**A0. Settle the two unknowns on scratch data (no repo change).** In a scratch
directory outside the repository, write a Bun script that (1) creates a WAL
SQLite file with ~1 GiB of rows (for example one table of 1 MiB random blobs),
(2) opens it with the same flags and URI as `openValidatedReadOnlyUsageStore`
plus `PRAGMA query_only = ON`, (3) runs `VACUUM INTO '<empty pre-created 0600 file>'`
while a second connection holds an open `BEGIN IMMEDIATE` with uncommitted
inserts, and (4) times it. Record: `sqlite_version()`, whether `query_only`
refuses `VACUUM INTO`, whether the uncommitted rows are absent from the copy,
the elapsed seconds, and the copy's mode.
**Verify**: the copy exists, `PRAGMA integrity_check` on it returns `ok`, the
uncommitted rows are absent. Write the four facts into your execution note.

**A1. `backup.ts`: the copy primitive.** Implement
`backupUsageStore(input: { dbPath: string; directory: string; kind: 'manual' })`
returning `Effect.Effect<UsageStoreBackupResult, UsageStoreError>` with
`UsageStoreBackupResult = { file: string; manifest: UsageStoreBackupManifest }`
(`file` is the base name). Follow decisions 1, 2 and 5:
- missing store → `store-missing`; destination directory created `0700` if
  absent, refused if it is a symlink, not a directory, or not owned
  owner-only → `invalid-input`;
- file name `usage-store-<UTC yyyyMMddTHHmmssSSSZ>-schema<n>-<kind>.sqlite`
  and the manifest beside it with `.json` instead of `.sqlite`; an existing
  name → `invalid-input` (exclusive create, never overwrite);
- the read-only backup connection accepts any `user_version` and records it;
- IO and SQLite failures → `storage-failure`, `SQLITE_BUSY` → `busy` (reuse
  `usageStoreReadError` from `errors.ts`).
Also implement the internal
`snapshotUsageStoreBeforeMigration(db: SqliteDatabase, dbPath: string): void`
that runs the same sequence on an already-open connection with
`kind: 'pre-migration'` and directory
`path.join(path.dirname(dbPath), 'backups', 'pre-migration')` prepared per
decision 6b, applying the repeated-failure bound of decision 6 first, and
throwing on failure. Keep both under the complexity cap by sharing one
`writeVerifiedCopy` helper.
**Verify**: `cd packages/usage-store && bun test src/backup.test.ts` → the A1
tests listed in the test plan pass.

**A2. Expose the manual primitive to the engine only.** Add `backupUsageStore`
and its two types to `packages/usage-store/src/writer.ts`, and re-export them
from `packages/usage-engine-runtime/src/recovery.ts` (decision 3). Do not add
them to `reader.ts`.
**Verify**: `bun run lint` → exit 0 (the public-export and boundary checks
pass); `rg -n "backupUsageStore" packages/usage-store/src/reader.ts apps/web apps/cli` → no match.

**A3. Let `migrate()` call a hook before it changes anything.** Implement
decision 4 in `migrate()` (`migration.ts:847-863`): optional
`{ beforeChange?: () => void }`; first pass inside `BEGIN IMMEDIATE`; on a
changed result with a hook that has not run, `ROLLBACK`, call the hook, run the
steps again in a fresh `BEGIN IMMEDIATE`, commit. Record whether the store had
any table before the first pass (`SELECT 1 FROM sqlite_schema WHERE type =
'table' LIMIT 1`) and skip the hook when it had none. Do not change any
migration step or its SQL text (the comment at `migration.ts:148-150` requires
migration statements to stay byte-identical): in particular keep the literal
`INSERT OR IGNORE … 'migration.*'` statements of `createBaseSchema`
(`:210-213`).
**Verify**: `cd packages/usage-store && bun test src/migration.test.ts src/migration-outcomes.test.ts` → all pass.

**A4. Snapshot inside the writer open.** `migrateWriterDatabase`
(`connections.ts:79-85`) passes
`beforeChange: () => snapshotUsageStoreBeforeMigration(db, dbPath)` to
`migrate()`. A snapshot failure (including the decision-6 limit) must surface
as `migration-failure` and leave the store unchanged.
**Verify**: `cd packages/usage-store && bun test src/backup.test.ts src/connections.test.ts src/migration.test.ts` → all pass.

**A5. Rewrite the durability comment** at `connections.ts:96-97` per decision 7
(no code change to the pragma).
**Verify**: `rg -n "rebuilt from" packages/usage-store/src` → no match.

**A5b. Rewrite the second false comment.** `packages/local-collectors/src/collectors/claude.ts:407-408`
says:
```ts
// Surface a heads-up when Claude Code is configured to delete transcripts, since
// this report is rebuilt from those transcripts: anything pruned is unrecoverable.
```
The report is not rebuilt from transcripts: the usage store keeps collected
rows after Claude Code prunes their transcript (ADR 0089), so it is the only
copy of that usage. Rewrite the comment to say so: the warning matters because
usage not yet collected when a transcript is pruned is lost, and for usage
already collected the store becomes the only copy. Comment only, no code
change. Plans 129 and 130 edit this file too: whichever lands second rebases
over this comment-only change.
**Verify**: `rg -n "rebuilt from" packages/local-collectors/src/collectors/claude.ts` → no match;
`git diff --stat -- packages/local-collectors/src/collectors/claude.ts` → comment lines only.

**A6. Engine `backup` mode.** Add `{ mode: 'backup'; directory: string }` to
`UsageEngineProcessMode`; syntax `backup --to <directory>` (exactly two
arguments; the directory is resolved against `paths.operatorCwd`, absolute
paths kept). Add `backup` to `UsageEngineProcessDependencies` (production:
`process-backup.ts` calling `backupUsageStore`, imported from
`@ai-usage/usage-engine-runtime/recovery`, with `paths.databasePath`).
`run` writes one JSON line `{ ok: true, file, manifest }` and returns 0, or
`{ ok: false, reason }` (the `UsageStoreError` reason only, never the message,
which carries paths) and returns 1. Update the error message of the mode parser
to list four modes.
**Verify**: `cd apps/usage-engine && bun test src/process-arguments.test.ts src/process.test.ts src/process-child-stores.test.ts` → all pass.

**A7. ADR and docs.** Write a new ADR, number = the next free number in
`docs/adr/` at execution time (0093 is the last on main at planning time;
0086–0088 collide with an unmerged branch, never reuse them), title
"Engine-owned store backup and pre-migration snapshot", status Accepted,
amending ADR 0009's backup sentence and extending ADR 0075 rule 1 (rollback
restores a backup). Record decisions 1–8 (including 6b) and operator decision 1 as taken.
Add the index row in `docs/adr/README.md` and "Amended by" on ADR 0009.
Replace `docs/architecture.md:348-355` with the new supported paths. Rewrite
`docs/local-store-upgrade.md` "Backup" so step 2 is
`bun --no-env-file apps/usage-engine/src/main.ts backup --to <directory>`
(engine may run), keep the manual `VACUUM INTO` as the fallback for a revision
without the mode, keep the `memory.sqlite` step and the code-revision note, and
add a "Pre-migration snapshot" paragraph (location, manifest, never deleted,
restore = the existing Restore steps). Add a `CONTEXT.md` term **Store backup**
("A consistent, owner-only SQLite copy of the usage store with a manifest,
taken by the engine's backup mode or before a migration. It is not portable
and is never merged." _Avoid_: usage snapshot, merge bundle, export).
**Verify**: `rg -n "exposes no online-backup command" docs` → no match;
`rg -n "Store backup" CONTEXT.md` → one match; `git diff --stat -- docs CONTEXT.md`
lists only the files named here.

### Test plan (packet A)

Model `backup.test.ts` on `packages/usage-store/src/migration.test.ts` (it
builds older-version stores, `shapeSchemaFourStore` at `:263`) and on the
disposable-store setup of `apps/usage-engine/src/process-check.test.ts:22-59`.
- A1: backup of a current store: copy has mode `0600`, same `user_version`,
  same `usage_rows` count, `integrity_check` `ok`, manifest present with the
  right `sha256` and `bytes` and no `/` in any value.
- A1: consistency: with a writer holding uncommitted inserts, the copy excludes
  them; after commit the copy is unchanged.
- A1: backup of a schema-4 store succeeds and records `sourceSchemaVersion: 4`
  (the reader would refuse this store).
- A1: destination is a symlink / a file → `invalid-input`, nothing written.
- A1: forced failure (destination directory made read-only after its
  creation, or a pre-existing non-empty target name) → typed failure, no
  manifest, no partial copy left.
- A4: writer open on a schema-4 store writes exactly one `pre-migration`
  snapshot whose copy reads `user_version` 4; a second open writes none (this
  also proves no step reports a change on every open); a fresh store writes
  none; a store with one `migration.*` key reset to 0 writes one.
- A4 (self-detecting step at the current version): a schema-5 store whose
  `work_fact_run_state` was recreated without the `outcome_code` CHECK and
  holds one row the accepted-outcome SQL rejects (build it like the existing
  outcome_code migration test, `rg -n "outcome_code" packages/usage-store/src/*.test.ts`)
  → one snapshot is written, the snapshot still contains that row, the
  migrated store does not.
- A4: a fresh store's `migration.*` keys (`SELECT key FROM usage_store_metadata
  WHERE key LIKE 'migration.%'`) equal the set of literal keys this test
  declares, so a new key added to `createBaseSchema` without a test update
  fails loudly.
- A4: `backups` path occupied by a regular file → writer open fails with
  `migration-failure`, store `user_version` still 4.
- A4: a pre-existing `backups/` at `0755` owned by the user → the snapshot
  lands in `backups/pre-migration/` (`0700`), and `backups/` keeps `0755`.
- A4: three pre-migration manifests for 4→5 dated within the last 24 hours
  already present → the open takes no fourth snapshot and fails with
  `migration-failure`.
- A6: argument parsing (accepts `backup --to <dir>`, rejects missing/extra
  arguments); `run` with an injected `backup` dependency writes the JSON line
  and the exit code; one real-process test in `process-child-stores.test.ts`
  takes a backup while a `serve` engine runs on the same store and the copy's
  row count matches the engine's committed rows.

### Done criteria (packet A)

- [ ] `cd packages/usage-store && bun test` exits 0, new tests present.
- [ ] `cd apps/usage-engine && bun test` exits 0.
- [ ] `bun run lint` and `bun run typecheck` exit 0.
- [ ] `rg -n "rebuilt from" packages/usage-store/src packages/local-collectors/src/collectors/claude.ts` → no match.
- [ ] New ADR file exists and is indexed; `docs/local-store-upgrade.md`
      contains `main.ts backup --to`.

---

## Packet B: Durable replacement of `config.json` and `machine.json`

### Current state

`packages/local-machine/src/machine-config.ts:179-198`:
```ts
const writeJsonAtomically = (filePath: string, value: unknown) => {
  ...
  const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, {
      encoding: 'utf8', mode: 0o600, flag: 'wx',
    });
    fs.renameSync(temporaryPath, filePath);
```
No `fsync` of the temporary file before `rename`, no `fsync` of the directory
after. After a power loss the rename can be durable while the data is not,
leaving an empty `config.json` (operator config) or `machine.json` (machine
identity, written at `:334` and `:378`). Callers: `updateAiUsageConfig`
(`:617-636`), `writeAiUsageConfig` (`:638-651`), machine identity creation.
The config lock already syncs its metadata (`:166-167`), so the file-handle
`sync()` idiom is established in this file; `apps/usage-engine/src/rendezvous-file.ts:168`
and `packages/usage-engine-control/src/handoff.ts:155` sync before rename too.

### Files in scope

`packages/local-machine/src/machine-config.ts`,
`packages/local-machine/src/machine-config.test.ts`.

### Steps

**B1.** Rewrite `writeJsonAtomically` as: `openSync(temporaryPath, 'wx', 0o600)`
→ `writeSync` the whole text → `fsyncSync(fd)` → `closeSync` → `renameSync` →
`chmodSync(filePath, 0o600)` (kept from today, `machine-config.ts:190-192`; not
on `win32`) → open the directory (`openSync(directory, 'r')`), `fsyncSync`, `closeSync`
(skip the directory step on `win32`, where it is not supported). Keep the
existing private-file checks and the cleanup of the temporary file on failure.
To make the order testable, the function takes an optional file-system port
(`{ openSync, writeSync, fsyncSync, closeSync, renameSync, rmSync, chmodSync }`,
default `node:fs`) and is exported for its test only, with the comment used at
`packages/usage-store/src/connections.ts:77-78` ("Exported for its test only;
not part of the package interface").
**Verify**: `cd packages/local-machine && bun test src/machine-config.test.ts src/machine-config.campaign-label.test.ts` → all pass.

### Test plan (packet B)

In `machine-config.test.ts` (model: its existing `describe` blocks):
- a recording port sees, in order: open temp `wx` `0o600`, write, fsync(temp
  fd), close, rename(temp → target), chmod(target, `0o600`), open(directory),
  fsync(dir fd), close;
- a port whose `fsyncSync` throws on the temp fd leaves the original file
  byte-identical and no temporary file behind, and the error propagates;
- the existing concurrency and lock tests still pass unchanged.

### Done criteria (packet B)

- [ ] `cd packages/local-machine && bun test` exits 0, two new tests present.
- [ ] `bun run check` and `bun run typecheck` exit 0.

Out of scope: `packages/local-collectors/src/private-storage.ts:39-60`
(`writePrivateJson`, collector caches that are rebuilt from harness files) and
`packages/skills/src/filesystem.ts:360-375` (`atomicWriteFile` already syncs
the file; only its directory sync is missing). Name both in the maintenance
notes; do not touch them.

---

## Packet C: One stored-JSON decoder with a named policy per column

### Current state

37 `JSON.parse` in 21 non-test files of `packages/usage-store/src`
(`rg -n "JSON.parse" packages/usage-store/src --glob '!*.test.ts'`). Five
behaviours for the same event, "this column does not parse":

| Behaviour today | Sites |
|---|---|
| Returns `null`, indistinguishable from SQL `NULL` | `review-reservations.ts:127-136`, `delegation-store.ts:454-462`, `review-attempt-store.ts:295-303` (three identical helpers) |
| Sentinel symbol, record refused | `claude-desktop-session-store.ts:268-290` (`JSON_PARSE_FAILED`) |
| Returns the raw text so re-validation fails | `work-fact-store.ts:423-429` (`jsonFromColumn`, used `:336`, `:436`) |
| Throws (whole read fails) | `work-thread-rows.ts:71-72` (`json`), `work-fact-store.ts:527`, `provider-quota-store.ts:710`, `:771` |
| Skips and counts | `codex-work-store.ts:198-205`, `report-rows.ts:114-120`, `:135-141`, `enrichment.ts:127-131`, `:195-199`, `local-rows.ts:514-519`, `:649-654` |
| Degrades a field visibly | `work-session-join.ts:44-52` (corrupt → `delegatedSessionsTruncated: true`) |
| Returns `undefined` (caller skips) | `machine-fleet-order.ts:22-27` |

Excluded sites (decision 10): `executor-observation-store.ts:201`,
`executor-observation-schema.ts:167`, `work-thread-reads.ts:248`,
`migration.ts:704`, `:756`, `work-thread-branches.ts:167`, and every site in
`served-report-store.ts`, `focused-report-query-sqlite.ts`,
`session-query-sqlite.ts`.

Error vocabulary: `packages/usage-store/src/errors.ts:4-19`; `corrupt` exists.

### Files in scope

`packages/usage-store/src/stored-json.ts` (create),
`packages/usage-store/src/stored-json.test.ts` (create), and the non-excluded
files of the table above, plus their existing test files if an assertion
changes: `review-reservations.ts`, `delegation-store.ts`,
`review-attempt-store.ts`, `claude-desktop-session-store.ts`,
`work-fact-store.ts` (only `jsonFromColumn` and its two call sites; `:527` is
packet D), `work-thread-rows.ts` (keep `json` for D to replace),
`codex-work-store.ts`, `report-rows.ts`, `enrichment.ts`, `local-rows.ts`,
`work-session-join.ts`, `machine-fleet-order.ts`.
Not in scope: `provider-quota-store.ts`, `work-thread-reads.ts`,
`work-fact-store.ts:514-535` (all packet D).

### Steps

**C1. The decoder.** `stored-json.ts` exports:
```ts
export type StoredJsonFailure = 'unparseable' | 'invalid';
export type StoredJson<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly column: string; readonly failure: StoredJsonFailure };
export const decodeStoredJson: <T>(column: string, text: unknown, parse: (value: unknown) => T | null) => StoredJson<T>;
/** Policy fail-read: throws UsageStoreError reason 'corrupt' naming the column (never the value). */
export const storedJsonOrFail: <T>(decoded: StoredJson<T>, operation: string) => T;
/** Policy nullable: SQL NULL reads as null; corrupt text is a failed decode, never null. */
export const decodeNullableStoredJson: <T>(column: string, text: unknown, parse: (value: unknown) => T | null) => StoredJson<T | null>;
```
`text` that is not a string is `invalid`. The skip-and-count policy is the
caller branching on `ok` and incrementing its existing counter; do not add a
counter abstraction. This is a new module because no existing usage-store
module owns column decoding (the three private helpers are what it replaces);
it is internal (not exported from `reader.ts` / `writer.ts`).
**Verify**: `cd packages/usage-store && bun test src/stored-json.test.ts` → pass.

**C2. Convert the sites, preserving behaviour except where marked.** For each
site, the target policy:

| Site | Policy | Behaviour change |
|---|---|---|
| `codex-work-store.ts:198-205`, `report-rows.ts` ×2, `enrichment.ts` ×2, `local-rows.ts` ×2, `machine-fleet-order.ts:22-27` | skip-and-count (unchanged counters) | none |
| `claude-desktop-session-store.ts` six columns | refuse record via `ok === false` (replace the sentinel) | none |
| `work-fact-store.ts` `jsonFromColumn` (`history`, `comments_json`) | nullable for `history`, record refused for corrupt text through the existing skip path | none observable: corrupt text already failed re-validation |
| `work-session-join.ts:44-52` | degrade-field: keep `delegatedSessionsTruncated: true` on `ok === false` | none |
| `delegation-store.ts` `parseJsonOrNull` (all uses `:466-518`, `:1083`) | nullable decode, then **fail-read**: a failed decode throws `corrupt` naming the column (`storedJsonOrFail`); it is never skipped | **yes**: a corrupt optional column now fails the read instead of reading as absent (decisions 11 and 11b) |
| `review-attempt-store.ts` `parseJsonOrNull` (`:307-341`) | same as delegation | **yes**, same reason |
| `review-reservations.ts` `parseJson` (`:140`, `:150`) | nullable; on failure the legacy scope/declaration reads as not recorded, exactly as an unparseable value does today, but through `ok === false` | none (legacy-row reader; document why at the site) |

Delete the three private helpers and the sentinel. Every remaining
`JSON.parse` in `packages/usage-store/src` must be either inside
`stored-json.ts` or at an excluded site.
Order with plan 129: this packet lands first, and plan 129's new parses (a
supersede step in `local-rows.ts`, changes in `report-rows.ts`) use
`decodeStoredJson`. If plan 129 has landed first, convert its new `usage_rows`
parses here with the skip-and-count policy; the allow-list below does not grow.
**Verify**: `rg -n "JSON.parse" packages/usage-store/src --glob '!*.test.ts'`
lists only `stored-json.ts`, the excluded sites of decision 10, and the four
sites packet D owns (`work-thread-rows.ts:72`, `work-fact-store.ts:527`,
`provider-quota-store.ts:710`, `:771`); then
`cd packages/usage-store && bun test` → all pass.

### Test plan (packet C)

- `stored-json.test.ts`: valid; unparseable; parse returns `null` → `invalid`;
  non-string → `invalid`; `storedJsonOrFail` throws `UsageStoreError` with
  reason `corrupt` and a message that contains the column name and not the
  column value; nullable: `null` → ok null, `'{'` → failed.
- Behaviour change, through the store seam (model: the corrupt-row tests of
  `packages/usage-store/src/work-fact-store.test.ts:280-292` and the raw
  `UPDATE` with `PRAGMA ignore_check_constraints` at `:663-666`): a running
  delegation job whose `result_json` is set to `'{'` makes `queryDelegationJobs`
  fail with reason `corrupt`, and the message names `delegation_jobs.result_json`;
  the same for a running review attempt's `scope_json` through
  `queryReviewAttempts`. In `packages/usage-engine-runtime`, recovery
  (`recoverLost`) over that store surfaces the failure instead of completing
  silently (model: `review-attempts.test.ts` / `delegation.test.ts`).
- Every existing usage-store test still passes unchanged.

### Done criteria (packet C)

- [ ] The `rg` command of C2 shows only the allowed sites.
- [ ] `cd packages/usage-store && bun test` exits 0.
- [ ] `bun run lint`, `bun run typecheck` exit 0.

---

## Packet D: Work events skip and count; resumption checkpoints reset and warn

Requires packet C on `main`.

### Current state

- `packages/usage-store/src/work-thread-reads.ts:386-401`,
  `queryWorkThreadEvents` returns `readonly WorkThreadEvent[]` and maps each
  row through `validated(parseWorkThreadEvent(json(record(value).event_json)), 'event')`;
  any bad row throws and the whole read fails. Its only production callers are
  in `packages/report-data/src/work-thread-read.ts` (`:428`, `:1134`, `:1187`),
  which feed both the Work list (`queryWorkThreadList`) and the detail
  (`queryWorkThreadDetail`). `WorkThreadListDataset` and
  `WorkThreadDetailDataset` are in `packages/report-core/src/work-thread-view.ts:211-224`,
  `:308-318`; their wire schemas are strict objects in
  `packages/web-contract/src/work-threads.ts` (detail `:269-288`). The fact
  queries already return `{ items, skipped, truncated }`
  (`work-thread-read.ts:521-538`): follow that precedent.
- `packages/usage-store/src/work-fact-store.ts:514-535`,
  `queryJiraSyncState`: invalid JSON or an invalid shape throws, mapped to
  `storage-failure`; `packages/usage-engine-runtime/src/jira-sync.ts:28-30`
  fails the run for every reason but `store-missing`. ADR 0088 (`:27-36`)
  defines the checkpoint as cursor + full-scan date + known and pending keys.
- `packages/usage-store/src/provider-quota-store.ts:710`, `:771`:
  `JSON.parse(row.cursor_json)` throws out of
  `queryProviderQuotaSourceState(s)`; consumer
  `packages/usage-engine-runtime/src/provider-quota-refresh.ts:187-193`
  (live state) and `:245-252` (backfill cursors); the refresh already
  collects `warnings: string[]` (`:183`).

### Files in scope

`packages/usage-store/src/work-thread-reads.ts`, `work-thread-rows.ts`,
`work-fact-store.ts`, `provider-quota-store.ts`, `writer.ts` / `reader.ts`
(only if a type export is needed), their tests
(`work-thread-store.test.ts`, `work-fact-store.test.ts`,
`quota-reader.test.ts` or `provider-quota-retention.test.ts`, whichever
already covers `queryProviderQuotaSourceState`); `packages/report-data/src/work-thread-read.ts` and its test;
`packages/report-core/src/work-thread-view.ts`;
`packages/web-contract/src/work-threads.ts` and `work-threads.test.ts`;
`packages/usage-engine-runtime/src/jira-sync.ts`, `jira-sync.test.ts`,
`provider-quota-refresh.ts`, `provider-quota.ts` (wires the persistence port, `:118-123`), `provider-quota.test.ts`;
`apps/web/src/lib/features/work/threads/work-thread-detail.svelte`,
`apps/web/src/lib/features/work/work-threads-page.svelte`, the Work fixtures
that build these datasets (find them with
`rg -ln "factEvents|combineSuggestions" apps/web/src apps/web/e2e packages/report-data/src`),
and one Work SSR test.

### Steps

**D1. Events skip and count.** `queryWorkThreadEvents` returns
`{ events: readonly WorkThreadEvent[]; skipped: number }`, decoding each
`event_json` with `decodeStoredJson('work_thread_events.event_json', …, parseWorkThreadEvent)`
and counting failures. The list page orders threads in SQL with
`json_extract(e.event_json, …)` (`threadActivitySql`,
`work-thread-reads.ts:142-150`, used by `queryWorkThreadsPage` at `:273`).
SQLite's `json_extract` raises an error on malformed JSON, so one `'{'` event
would still fail the whole list before any count. Guard every extraction in
that fragment with `json_valid(e.event_json)`, for example
`CASE WHEN json_valid(e.event_json) THEN json_extract(e.event_json, '$.kind') END`.
An invalid event then gives no activity time and is counted by D1's decoder.
Replace `json` in `work-thread-rows.ts` by
`storedJsonOrFail(decodeStoredJson(…))` for its remaining callers (thread and
link rows keep fail-read: a Work thread or link the operator wrote must not
vanish silently; only history entries are skippable).
**Verify**: `cd packages/usage-store && bun test src/work-thread-store.test.ts` → pass.

**D2. Carry the count.** Add `readonly skippedEvents: number` to both
`WorkThreadListDataset` and `WorkThreadDetailDataset`; `work-thread-read.ts`
sums the `skipped` of every `queryWorkThreadEvents` call of that read. Add
`skippedEvents: pipe(number(), integer(), minValue(0))` (match the valibot
style of the file) to both strict schemas. Update every fixture the
typechecker or contract tests flag.
**Verify**: `cd packages/report-data && bun test` and
`cd packages/web-contract && bun test src/work-threads.test.ts` → pass.

**D3. Show it.** When `skippedEvents > 0`, the detail renders, directly above
its history, one sentence: "{n} history entr{y|ies} could not be read and
{is|are} not shown." The list page renders the same sentence once, next to its
source availability details. Plain text in the page flow (not a toast, not a
`title=`), so it is read by assistive technology in order.
**Verify**: the new SSR test (test plan) passes.

**D4. Jira checkpoint reset.** `queryJiraSyncState` returns
`{ kind: 'absent' } | { kind: 'present'; state: JiraSyncState } | { kind: 'unreadable' }`
(decoded with `decodeStoredJson('jira_sync_state.state_json', …, guard)` where
the guard wraps `validJiraSyncState`). `prepareJiraSync` treats `unreadable`
as `previous = null` (full scan) and adds the warning
`{ code: 'jira-checkpoint-reset', message: 'The stored Jira synchronization checkpoint could not be read; a full check runs and replaces it.' }`.
The existing `recordJiraSyncState` call (`jira-sync.ts:127`) then overwrites the
bad row.
**Verify**: `cd packages/usage-engine-runtime && bun test src/jira-sync.test.ts` → pass.

**D5. Quota cursor reset.** In `provider-quota-store.ts`, decode `cursor_json`
with the nullable decoder; a failed decode yields `cursor: null` and
`cursorDiscarded: true` on that `ProviderQuotaSourceState` (add the field,
`false` otherwise). `provider-quota-refresh.ts` pushes one warning
`'<providerLabel> quota cursor could not be read and was reset.'` per refresh
in which any state it read had `cursorDiscarded`. The reset must be
**persisted in that same refresh**. Nothing else rewrites the column: the live
path imports with `checkpointUpdates: []` (`provider-quota-refresh.ts:202-216`),
`recordAttempt`'s upsert leaves `cursor_json` untouched
(`provider-quota-store.ts:930-941`), and the Codex backfill skips files older
than `from` without writing a checkpoint
(`packages/local-collectors/src/codex-quota-history.ts:155-160`). Add a writer
function `clearProviderQuotaCursors({ dbPath, providerKey, machineId, sourceKey, cursorKeys })`
(it sets `cursor_json = NULL`, `updated_at = now` for exactly those keys). Add it
to the refresh's persistence port (`provider-quota-refresh.ts:84-92`), and call
it for the discarded keys of both the live state and the backfill cursors
before the refresh returns, even when the source collects nothing.
**Verify**: `cd packages/usage-engine-runtime && bun test src/provider-quota.test.ts` and
`cd packages/usage-store && bun test` → pass.

### Test plan (packet D)

- Store (model: `work-thread-store.test.ts`, raw `new Database(dbPath)` at
  `:408` for corruption): a thread with three events, one `event_json` set to
  `'{'` and another to `'{"kind":"unknown"}'` → `queryWorkThreadEvents`
  returns one event and `skipped: 2`; a corrupt `work_threads` row still fails
  with reason `corrupt`.
- report-data: `queryWorkThreadList` and the detail of that thread succeed with
  `skippedEvents: 2` (this exercises the `json_valid` guard of the list SQL).
  Also: combine that thread into another, so the corrupt event belongs to a
  member, and check that the list and the kept task's detail still succeed
  and count it.
- web-contract: a dataset without `skippedEvents` or with `-1` is rejected.
- Web SSR (model: `apps/web/src/lib/features/work/threads/work-threads.ssr.test.ts`):
  detail with `skippedEvents: 1` renders the singular sentence; `0` renders
  none.
- Jira (model: `jira-sync.test.ts:157`): with `state_json` set to `'{'`, two
  consecutive `prepareJiraSync` runs succeed, the first returns the
  `jira-checkpoint-reset` warning and full-scan keys, the second does not
  warn.
- Quota, two paths: (1) the live-state row has a corrupt `cursor_json`;
  (2) a backfill cursor is corrupt for a file whose mtime is older than
  `from`, so the backfill skips it. In both cases the first refresh succeeds
  with one warning and leaves `cursor_json` `NULL` in the store, and the
  second refresh does not warn.
- Run `bun run test:e2e` once at the end (Work pages render with the new
  field, axe stays clean).

### Done criteria (packet D)

- [ ] `rg -n "JSON.parse" packages/usage-store/src --glob '!*.test.ts'` lists
      only `stored-json.ts` and the excluded sites of decision 10.
- [ ] `bun run test` exits 0; `bun run test:e2e` exits 0.
- [ ] `bun run lint`, `bun run typecheck` exit 0.

---

## Packet E: Typed projection-version mismatch, one constant

### Current state

- `packages/usage-store/src/served-revision.ts:27`:
  `export const SERVED_REPORT_PROJECTION_SCHEMA_VERSION = 17;`
- `packages/usage-store/src/session-query-sqlite.ts:63`:
  `const SESSION_QUERY_SCHEMA_VERSION = 17;`, compared at `:1025` with
  `revisions.projection_schema_version AS schema_version` (the same column,
  `served-revision.ts:571`). The file already imports from `./served-revision`
  (`:40`), and `served-revision.ts` does not import it back.
- `packages/usage-store/src/served-report-store.ts:535-557`,
  `manifestFromServedRevisionRecord`: one boolean test covers malformed
  metadata **and** `projection_schema_version !== SERVED_REPORT_PROJECTION_SCHEMA_VERSION`,
  then `throw new Error('Served report revision metadata is invalid')`;
  `usageStoreServedReadError` (`errors.ts:108-114`) turns it into `corrupt`.
  A revision written by another code version is not corrupt: the engine
  reassembles it (`validateCurrentRevision`, `:1300-1321`, catches and
  reassembles).
- Consumers of `revision-unavailable`: web retries once
  (`apps/web/src/server/revision-query-runner.server.ts:151-156`), Skills and
  Sync show "unavailable" (`skills.server.ts:485`, `sync-data.server.ts:20`),
  the CLI treats it as absent (`apps/cli/src/app.ts:203-215`), Work fact
  sources treat it as "no served inputs" (`source-adapters.ts:1197-1209`).

### Files in scope

`packages/usage-store/src/served-revision.ts`, `served-report-store.ts`,
`session-query-sqlite.ts`, `errors.ts`, and their tests
(`served-revision.test.ts` or the served report store test that covers
`readServedReportRevision`).

### Steps

**E1.** Delete `SESSION_QUERY_SCHEMA_VERSION`; compare with the imported
`SERVED_REPORT_PROJECTION_SCHEMA_VERSION`.
**E2.** In `manifestFromServedRevisionRecord`, test the projection version
first and throw a new `ServedRevisionProjectionMismatchError` (a plain class
next to `ServedRevisionSchemaValidationError` in `served-revision.ts`, carrying
`stored` and `supported` numbers, and a message that names both). In
`errors.ts`, `readFailureReason` maps it to **`corrupt`, unchanged**: the gain
of this packet is a typed, identifiable cause, not a new reason. The rest of
the metadata test keeps its current failure.
**Why not `revision-unavailable` (decided, do not change):** Work fact sources
read "revision unavailable" as "no served inputs"
(`servedInputsOrEmpty`, `packages/usage-engine-runtime/src/source-adapters.ts:1197-1209`).
With empty inputs the pull-request source still seeds Work threads with empty
`declarations` (`source-adapters.ts:1840-1848`, `:1912-1930`), and once a PR
link exists later reconciliation skips it (`work-thread-seeding.ts:238-240`),
so a PR could be split into its own task for good. Mapping the mismatch to
`revision-unavailable` is a follow-up that first needs PR seeding deferred
while declarations are unavailable; it is out of scope here (maintenance
notes).
**Verify**: `cd packages/usage-store && bun test` → pass; `rg -n "= 17;" packages/usage-store/src --glob '!*.test.ts'` → one match (`served-revision.ts`).

### Test plan (packet E)

Through the store seam (model: the served revision read tests in
`packages/usage-store/src/served-revision.test.ts:529-700`): publish a
revision, rewrite its `projection_schema_version` to `16` with a raw
connection, read it → `UsageStoreError` with reason `corrupt` whose `cause`
is a `ServedRevisionProjectionMismatchError` with `stored: 16` and
`supported: SERVED_REPORT_PROJECTION_SCHEMA_VERSION`; corrupt another metadata field (`row_count = -1` via
`PRAGMA ignore_check_constraints`) → still `corrupt`, with a cause that is not
a `ServedRevisionProjectionMismatchError`.

### Done criteria (packet E)

- [ ] The two tests above exist and pass; `cd packages/usage-store && bun test` exits 0.
- [ ] `bun run typecheck` exits 0.

---

## Packet F: Frozen corpus of persisted JSON

Requires packets C and D on `main`.

### Current state

ADR 0075 rule 3 (`docs/adr/0075-local-store-schema-evolution.md`, "Reads only
widen"): a persisted shape, vocabulary or bound may only widen; narrowing
needs a versioned migration. Nothing pins it for JSON columns: tests build
stored values with today's serializers, so a parser that tightens stays green
while real stores stop reading. Row identity and content hashes of
`usage_rows` are plan 142 (TEST-02); do not duplicate them here.

### Files in scope

`packages/usage-store/src/persisted-json-corpus.test.ts` (create),
`packages/local-machine/src/machine-config-corpus.test.ts` (create).

### Steps

**F1. Generate the samples once, then freeze them as literals.** On a
disposable store, call the public writers to produce one row per shape:
every `WORK_THREAD_EVENT_KINDS` value (`packages/report-core/src/work-thread.ts:52-62`)
in `work_thread_events.event_json`; one `jira_sync_state.state_json`; one
complete delegation job and one evaluation (all JSON columns filled); one
review attempt with every JSON column filled; one Claude Desktop session
observation with all six JSON columns; one Codex work observation; one
`work_thread_commands.result_json`. Select the raw column text and paste it
into the test file as string literals, each with a comment
`// written by <commit short SHA>, <date>`. Do the same for `config.json`
(one file using every top-level field `isAiUsageConfig` accepts) and
`machine.json`. Samples are synthetic: invented ids, `example.test` hosts,
no real paths or names.
**F2. Assert.** Each test inserts the literal text into a fresh disposable
store with raw SQL and reads it back through the **public reader or writer
function** of that family (never by calling the parser directly), asserting
the decoded value equals a literal expected object. The config test writes the
literal file into a temporary `$HOME` and reads it through
`readAiUsageConfig` / the machine reader.
Header comment of both files: samples are append-only; a change that makes one
fail needs a migration under ADR 0075, not an edit of the sample.
**Verify**: `cd packages/usage-store && bun test src/persisted-json-corpus.test.ts` and
`cd packages/local-machine && bun test src/machine-config-corpus.test.ts` → pass.

### Done criteria (packet F)

- [ ] Both files exist; every event kind appears at least once
      (`rg -c "\"kind\":\"" packages/usage-store/src/persisted-json-corpus.test.ts` ≥ 9).
- [ ] `bun run test` exits 0.

---

## Done criteria (whole plan)

- [ ] Every packet's done criteria hold.
- [ ] `bun run verify` exits 0 on the final `main`.
- [ ] `bun run test:e2e` exits 0 after packet D.
- [ ] `git status` shows no file outside the packets' scopes.
- [ ] `plans/README.md` status row updated.

## STOP conditions

- A0 shows that `VACUUM INTO` is refused on a read-only (`mode=ro`) connection
  even without `query_only`: the backup mode would need a write-capable
  connection, which ADR 0009 forbids outside the engine writer. Stop and
  report the SQLite version and error.
- A0 shows the uncommitted rows of the concurrent writer inside the copy
  (the snapshot is not consistent).
- A0 measures more than 15 s for 1 GiB: report the figure (operator decision
  2) before wiring A4.
- The writer open is reached before the engine writer lock is held (check
  where `initializeUsageStore` / the writer open is first called in
  `packages/usage-engine-runtime/src/live.ts:1127` relative to the lock
  acquisition): a snapshot taken without the lease could race a second engine.
- Any migration step or its SQL text would have to change (A3), or a step
  reports a change on every open (the second-open test of A4 fails for a
  reason other than the hook).
- A packet C site's behaviour cannot be preserved with the decoder and is not
  marked as a change in the C2 table.
- A step would need a new `UsageStoreErrorReason`, a store schema change, or
  an edit to a file outside its packet's scope.
- Any step would read or write `$HOME/.config/ai-usage`, a harness directory or
  any real store.

## Maintenance notes

- Running `backup` on the real store, and the first real start that takes a
  pre-migration snapshot, are operator steps; fixture tests prove the code only.
- The snapshot trigger is "a migration step reported a change", so a new step
  must return `true` whenever it changes schema or data, and `false` on a
  store that already has its change (A4's second-open test catches a step that
  reports a change on every open). A new `migration.*` key also needs the
  fresh-store key test of A4 updated.
- Plan 137 rewrites `packages/report-data/src/work-thread-read.ts`; it must keep
  summing `skippedEvents`. Plan 129 edits `local-rows.ts` / `report-rows.ts`
  after packet C: keep the decoder at those sites. Plan 145 (store unit of
  work) moves connection handling; the snapshot must stay before the migration
  transaction.
- Plan 148 swaps column validation to Effect Schema on the decoder of packet C:
  only the `parse` argument and `stored-json.ts` internals should change, and
  packet F's corpus is its safety net (stored-row guards stay
  non-transforming and widen-only).
- Deferred, same defect class, not in scope: directory `fsync` in
  `packages/skills/src/filesystem.ts:360-375` and file `fsync` in
  `packages/local-collectors/src/private-storage.ts:39-60` (rebuildable
  caches).
- Deferred: mapping a projection-version mismatch to `revision-unavailable`
  (packet E keeps `corrupt`). It first needs the pull-request source to defer
  Work seeding while served declarations are unavailable
  (`source-adapters.ts:1840-1848`, `:1912-1930`; `work-thread-seeding.ts:238-240`).
- Known residual risk, not changed here: a delegation job or review attempt
  whose JSON parses but fails its shape check is skipped by the lifecycle reads
  (`delegation-store.ts:1164-1173`), so recovery never marks it lost and its
  reservation stays held (decision 11b). Candidate owner: plan 132 or 145.
- Reviewers should check: the backup connection never opens the source
  read-write; no manifest can exist beside a failed copy; the decoder never
  turns corrupt text into `null`; the UI sentence is in reading order.
