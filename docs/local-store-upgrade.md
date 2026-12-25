# Local store upgrade

This is the operator procedure for moving the local usage store across code
versions. It applies to every checkout that runs the real store, not to the
demo runtime.

The engine opens one store.

| Store | Location | Writer | Lock file |
| --- | --- | --- | --- |
| usage store | `AI_USAGE_DATABASE_PATH` (default `~/.config/ai-usage/usage-store.sqlite`) | `apps/usage-engine` only | `<database>.engine.lock` |

It uses WAL. Web, CLI, and MCP open it read-only (`query_only`); they never
migrate it. While it runs, the engine publishes one rendezvous file,
`rendezvous.json` (control plane), in its state directory
(`AI_USAGE_ENGINE_STATE_DIR`, default `~/.config/ai-usage/engine/`).

**Retired Memory store.** Revisions before usage schema 5 also opened
`<state directory>/memory.sqlite` (accepted Memory, Project and Checkout
identities, and the rows of the retired Session distillation) behind a second
lease, `memory.sqlite.engine.lock`, and published `memory-service.json`. The
current engine never opens, migrates, locks or deletes that file. It stays on
disk untouched with its WAL siblings, and
reading its content again means running a revision from before usage schema 5
against a copy. A `memory-service.json` or `memory.sqlite.engine.lock` left by
an older engine is inert and may be removed by hand once no older engine runs.
Keep `memory.sqlite` itself: it is the other half of the backup pair a rollback
to a revision before usage schema 5 needs.

Schema versions are the SQLite `user_version` pragma:

| Store | Before PR #53 (`main` at `b2411c21`) | After PR #53 | Current |
| --- | ---: | ---: | ---: |
| usage store | 3 | 4 | 5 |
| Memory store (retired) | absent | 6 | 8, frozen: no code opens it |

Migrations are forward-only and run inside one transaction, so an interrupted
upgrade leaves the previous version in place. The engine refuses a store newer
than it supports with `Usage store schema <n> is newer than supported schema
<m>` (`packages/usage-store/src/migration.ts`) and releases its writer lease, so
`check` reports no lock afterwards; its writer open fails with the
reason `schema-too-new`, and any other failure raised while migrating (an
incompatible projection, the quota stream budget, an SQL error) with
`migration-failure`, except lock contention (`SQLITE_BUSY`/`SQLITE_LOCKED`),
which keeps `storage-failure`. Read-only readers (Web, CLI, MCP)
require an exact version match. An older store answers
`schema-too-old` until the engine has migrated it, a newer one
`schema-too-new`. An older binary therefore cannot reopen a migrated store;
rollback means restoring the backup together with the code that wrote it.

## Changing the schema

Only the engine migrates a store. Back up before migration and keep old rows
readable, including formats that collectors no longer produce. A stricter
decoder can hide valid history even when no SQL row changes.

- An additive table or index can keep the version if older binaries can
  ignore it. Check for its presence on open. A nullable column with no default
  or backfill also qualifies if all readers and writers use named columns.
- Advance the version for other changes to existing tables or to the meaning
  of stored rows. Record one-time data rewrites at the same version with a
  named `migration.*` key in `usage_store_metadata`.
- Preserve stored shapes, vocabulary and bounds. Narrow them only through a
  versioned migration that handles all affected rows. Report refused rows in
  the read result. Served revisions have their own projection schema check.
- Retiring a feature removes its writers and UI while preserving its tables
  and rows. Leave retired stores unopened and keep their files. Dropping a
  table requires an explicit operator decision, row counts on a copy,
  disposable-store tests and a versioned forward migration after backup.
- Exercise old and upgraded fixtures, including an interrupted migration.
  Upgrading a real store requires operator authorization. Use the
  [backup](#backup), [verification](#verify) and [recovery](#recover) procedures below.

## Saved Codex resets

The quotas page adds a nullable `reset_credits_json` column to
`provider_quota_observations` under schema 5. Existing stores remain readable
before the engine adds the column. Older rows retain an unknown balance.
New Codex observations can carry the available count and bounded grant dates,
expiration dates and statuses. No redemption IDs or provider messages are stored.
The normal engine backup and upgrade procedure applies.

## Version history

The entries below record what each change did when it landed and are kept as
history. Where they mention the Memory store, the replication outbox or
backing up both stores, they describe the code of their date; the current
procedure is in [Backup](#backup) and the sections after it.

Usage version 4 adds `replication_outbox_state` and
`replication_outbox_events` (empty in local-only mode). Memory version 6
rebuilds `repositories_provider_identity_unique` with a Space-scoped key for
#53-era version-5 stores, without changing their rows.

Memory version 7 adds empty `distillation_jobs`, `session_analyses`, and
`session_analyses_fts` tables for local Session distillation ([ADR 0042](adr/0042-local-session-distillation.md)).
This additive migration preserves existing identities, Memory and outbox rows.
Generated analyses are not accepted Memory and never enter Memory export or
replication through these tables. The usage schema and served report revisions
are unchanged. A version-6 binary cannot reopen the upgraded Memory store.

Memory version 8 adds progressive distillation checkpoints, bounded segments,
withdrawal tombstones and explicit local analysis promotion provenance. Existing
version-1 analyses and their exact IDs remain readable. A version-7 binary cannot
open a version-8 store. Publication policy is independent from sensitivity;
knowledge explicitly promoted from a local analysis stays excluded from both
live replication and later backfill.

## Additive tables under usage version 4 (2026-10-21)

2026-10-22 (Work continuation, plan 122): `review_attempts` gains nullable
`native_turn_id`, `stop_requested_at` and `stop_confirmed_at` columns. Existing
attempts keep their identity, reservation, result and Claude guarantee; unknown
native/stop observations remain null. Query-only readers report a store not yet
upgraded instead of adding columns. Only the engine applies the additive upgrade.
The campaign validates this on disposable databases; it does not authorize or
prove an upgrade of the operator's daily stores.

The same continuation adds `codex_work_observations` for bounded native request
and client-provenance evidence (ADR 0061). Only the engine creates it, under
usage version 4. The table is excluded from usage rows, served revisions,
merge bundles and replication; importing observations does not advance report
generations. Readers of an older store report that it has not been upgraded.
The Codex parser cache is versioned separately so a warm cache cannot silently
omit the new evidence. Campaign verification uses disposable stores only.

2026-10-26 (PR #74 corrective coverage): `codex_work_collection_coverage`
records the current Codex collection identity and each successfully parsed
session's membership, under the same usage version 4. Only the engine creates
this additive table; no historical observation is rewritten or backfilled.
A missing or interrupted pass, an omitted session, or an older store without
coverage is read as incomplete while retaining previously observed requests.
Query-only readers never create the table. Recollection restores coverage for
the sessions actually read, independently of unchanged native timestamps.
These auxiliary rows do not enter served revisions, exports or replication.
Validation uses disposable stores; no daily-store upgrade is authorized here.

2026-10-26 (ADR 0079): `work_jira_intake` records assigned Jira issues and the
operator's dismissals, under the same usage version 4. Only the engine creates
it; existing tasks, links and Jira-origin threads are left as they are, and no
issue is backfilled until the next successful assigned-issue search. Query-only
readers of a store without the table report it as not yet upgraded. Validation
uses disposable stores; no daily-store upgrade is authorized here.

2026-10-26 (ADR 0080): `work_thread_combinations` records combined tasks and
their separation, under the same usage version 4. Only the engine creates it; no
existing task, link or event is rewritten. An older binary ignores the table and
lists combined members as separate tasks again. Validation uses disposable
stores; no daily-store upgrade is authorized here.

The Claude Desktop session fact family (ADR 0050) adds `claude_desktop_sessions`
and `claude_desktop_collection_state` to the usage store without changing
`user_version`, following the `skill_observations` precedent: the engine
creates them on the next open when they are absent, moves no existing row, and
does not advance the store generation. They hold one bounded row per Claude
Desktop session registry file (`local_<uuid>.json`), never a proposal's prompt,
and they stay outside the served report revision, the replication outbox and
the merge bundle. A binary from before this change reopens the upgraded store
unchanged and ignores the two tables.

PR #53 also raised the engine control-plane protocol from 2 to 3. A Web or
CLI process from the previous revision fails closed against the new engine,
so the whole supervised stack restarts together.

## Additive tables under usage version 4 (2026-10-21)

### Additive tables under usage version 4 (2026-10-21, executor observations)

The `executors.capabilities` source adds one table, `executor_observations`
(machine, harness, observed time, binary path, version, sign-in state, bounded
evidence, outcome), created `IF NOT EXISTS` on the next engine start without
changing `user_version`. Absence of the table is the migration signal, exactly
as for the skill-observation tables. Rows are retained ten per machine and
harness, never advance the store generation, and never enter a served revision,
a snapshot, or replication. An older binary ignores the table; after a restore
from a pre-table backup the source simply recreates it on its next run.

2026-10-22: the table gained a nullable `auth_method` column (the sign-in
method word the CLI reports, such as `claude.ai` or `api-key`). A store whose
table predates it receives `ALTER TABLE … ADD COLUMN` on the next open, under
the same `user_version`; existing rows read as "no method recorded".

2026-10-22 (ADR 0057): the table gained a nullable `account_fingerprint`
column (the 16-character hexadecimal hash of the account `claude auth status`
reports; the organization id and email themselves are never stored). Same rule
as `auth_method`: a store whose table predates it receives
`ALTER TABLE … ADD COLUMN` on the next engine open, under the same
`user_version`, with no backfill and no store-generation change; existing rows
read as "no identity reported", so a pinned declaration stays conditional
until the next executor observation. The query-only Web and CLI readers cannot
add the column: against a store the engine has not reopened since, they detect
its absence (`PRAGMA table_info`) and read every row as carrying no
fingerprint. An older binary opens the upgraded store and ignores the column.
There is no downgrade path: back up before the first start with the new code
(see [Backup](#backup)); rollback means restoring that backup together with the
code that wrote it.

### Additive tables under usage version 4 (2026-10-21, external and local facts)

The Work view's external and local fact family (ADR 0051) adds three tables to
the usage store without changing `user_version`: `pull_request_observations`
(dated `gh pr view` reads of explicitly linked pull requests),
`checkout_status_observations` (dated `git status --porcelain=v2` reads of
known checkouts) and `work_fact_run_state` (one row per producing source).
The engine creates them on its next start when they are absent, the way the
skill-observation tables were added; no backfill runs, existing rows and the
served report revisions are untouched, and the store generation does not move.
Rows are re-validated on read with the shared contract parsers; the readers
keep the latest observation and the latest successful one apart, and
retention keeps the five newest rows per pull request or checkout plus the
newest successful one. These tables are outside the served revision, the
export and the replication outbox: they describe this machine only and never
leave it. A binary from before this change opens the store normally and
ignores the tables; nothing is stored in them that an older reader needs.

### Additive table under usage version 4 (2026-10-22, Jira issue observations)

The Jira fact producer (ADR 0054) adds one more table to the same family,
`jira_issue_observations` (dated `acli jira workitem view` reads of issues a
Desktop session linked explicitly, with the ten newest comments stored as
JSON), and a third `work_fact_run_state` source id, `jira.issues`. The same
rules apply: created by the engine on its next start when absent, no
backfill, no change to `user_version` or to the store generation, rows
re-validated on read (a row whose comments column no longer parses is counted
as skipped, never shown), retention of five rows per issue plus the newest
success, outside the served revision, the export and the replication outbox.
A binary from before this change ignores the table; a binary from after it
reads an older store with no Jira rows as "not observed".

### Additive table and column under usage version 4 (2026-10-22, declaration history)

The Claude Desktop family (ADR 0056) adds one table,
`claude_desktop_turn_declarations` (the distinct turn declarations of each
desktop session, at most eight per session, with the session's own dates and the
time of a message recorded after each), and one nullable column,
`claude_desktop_sessions.latest_user_frame_at`. The engine creates the table
and adds the column on its next open when they are absent, without changing
`user_version` or the store generation; no backfill runs: the history starts
with the next sweep, and older rows read as "no message recorded". Both stay
outside the served revision, the export and the replication outbox. An older
binary opens the store normally and ignores the table and the column: a session
row it inserts leaves the column empty, and a row it updates keeps the value the
newer binary last wrote. There is no downgrade path: back up before the first
start with the new code (see [Backup](#backup)).

### Additive table under usage version 4 (2026-10-22, review attempts)

The first execution launched by the product (ADR 0053) adds one table,
`review_attempts`, without changing `user_version`: one row per attempt the
engine recorded (identity, target, checkout, the declaration it rested on,
state, timestamps, pid, native session id, bounded result excerpt, executed
validations, acceptance, failure reason), with a partial unique index that
keeps one live attempt per idempotency key. The engine creates it on its next
start when it is absent, the way the executor-observation table was added;
nothing is backfilled and the store generation does not move. Rows are
re-validated on read with the shared parser. At every engine start, rows still
`requested`, `starting` or `running` are marked `lost`: a restarted engine
holds no pipe to a process the previous one started, and nothing is relaunched.
The table is outside the served revision, the export and the replication
outbox; an older binary opens the store normally and ignores it.

2026-10-22 (ADR 0055): the table gains five nullable columns,
`launch_session_id`, `released_at`, `release_evidence` (`process-absent`,
`outcome-recorded-late` or `recorded-before-reservations`), `scope_json` and
`guarantee_json`, through `ALTER TABLE … ADD COLUMN` on the next engine open,
under the same `user_version` and without moving the store generation. The
same open drops the first version's live-only unique index
`idx_review_attempts_live_identity` and creates
`idx_review_attempts_reserved_identity`, which also covers `lost` rows not yet
released, so a lost attempt keeps its target reserved. Rows the first version
had marked `lost` were recorded under a rule that kept no reservation: the
migration releases them as `recorded-before-reservations` at the instant they
were marked lost, never with a process fact nobody observed. The migration is
idempotent (column and index presence are the signals; a second open changes
nothing). An older binary still opens the upgraded store, recreates its old
index beside the new one and ignores the new columns, but a launch it attempts
on a held identity fails visibly. There is no downgrade path: back up before
the first start with the new code (see [Backup](#backup)).

The same day the release evidence gained `operator-declared-ended`: the
operator's declaration, from the Work view, that a lost attempt's review no
longer runs, recorded with its time where the engine cannot look (a first
version row without a launch marker, or a machine whose process list does not
show the engine itself). SQLite cannot alter a column check, so a table whose
`release_evidence` check predates that value is rebuilt on the next engine open:
a new table with the current definition, every row copied, the old table
dropped and the new one renamed, then its two indexes recreated, all inside the
migration transaction and under the same `user_version`. The rebuild is
idempotent (the stored table definition is the signal). A first-version row
that was still live at an unclean stop is marked `lost` at the next start and
stays reserved until that declaration or a process check releases it. A binary
from before the rebuild opens the store and reads an operator-released row as a
row it refuses on re-validation, counted, never shown.

Until the engine has reopened an upgraded store, the query-only Web reads of
`review_attempts` (missing reservation columns) and of
`claude_desktop_turn_declarations` (missing table) cannot add them: they answer
a typed `schema-too-old`, shown on the Work view as "not upgraded for this
version yet; the engine upgrades it when it next starts", never as a raw
storage failure.

### Additive tables under usage version 4 (2026-10-25, delegation)

Delegation (`packages/usage-store/src/delegation-store.ts`, tables defined in
`packages/usage-store/src/delegation-schema.ts`) adds three tables
without changing `user_version`: `delegation_jobs` (one row per job a caller
handed to AI Usage: request, frozen scope SHAs, chosen route, state, result,
usage, harness guarantee, reservation release), `delegation_evaluations`
(append-only verifications and acceptances) and `delegation_qualifications`
(the admissible-route qualifications a selector chose from, pruned to the
newest 500 per machine and 7 days unless a job cites them). The engine creates
them on its next start when they are absent (`CREATE TABLE IF NOT EXISTS`,
absence is the signal, ADR 0075); nothing is backfilled and the store
generation does not move. A partial unique index keeps one reserving job per
(machine, action, checkout, base SHA, head SHA); `lost` rows keep that
reservation until release evidence is recorded, as review attempts do. Rows
are re-validated on read with the shared `parseDelegationJob` and
`parseDelegationEvaluation`; a row that no longer parses is counted in
`skipped`. The three tables stay outside the served revision, the export, the
merge bundle and the replication outbox; an older binary opens the store
normally and ignores them. Until the engine has created them, the query-only
reads (`readDelegationJobs`, `readDelegationJob`) answer a typed
`store-not-upgraded`, never a raw storage failure.

### Review fixes under usage version 4 (2026-10-25, PR #73 review)

Two additive changes, both on the engine's next open, inside the migration
transaction, without changing `user_version` or moving the store generation,
and idempotent (presence of the column or the table is the signal):

- `review_attempts` gains two nullable columns, `base_sha` and `head_sha`
  (`ALTER TABLE … ADD COLUMN` through the same additive-column list as ADR
  0055). The engine writes them only for a `requested` attempt that passed the
  common review policy: the frozen revision it reviews and reserves. No
  existing row is rewritten, no `lost` row is released or ended, and nothing is
  backfilled. The shared reservation rule
  (`packages/usage-store/src/review-reservations.ts`) reads what an older row
  recorded: its launch scope's SHAs when it has one, otherwise its whole
  checkout, or every review of the machine when it named no checkout. A row
  whose declaration does not parse counts against every pool of its harness.
  The query-only reads of `review_attempts` do not select the new columns, so
  a store the engine has not reopened still reads. An older binary ignores
  them.
- A new table `executor_account_changes` (one row per machine and harness: the
  last account fingerprint observed, the newest observation carrying it, and
  the time of the latest observed change) keeps the account-change barrier
  that makes a quota observed before the change unattributable. The engine
  advances it in the same transaction as each executor-observation import, and
  the observation pruning never touches it. On creation it is backfilled once
  from the retained `executor_observations` with the same rule, so a change
  still visible at upgrade time is kept. A null fingerprint (unknown identity)
  never moves it; Codex fingerprints observed through app-server follow the
  same barrier rule as Claude Code. The table is
  outside the served revision, the export and the outbox. Query-only readers
  answer "not persisted" while it is absent (only the history-derived change
  then applies), and an older binary ignores it.

There is no downgrade path: back up before the first start with the new code
(see [Backup](#backup)).
### Additive tables and columns under usage version 4 (2026-10-24, Work threads)

Durable Work threads (ADR 0063) add four tables without changing
`user_version`: `work_threads` (identity, title, intent, origin and its unique
`origin_key`, follow state and revision, waiting and done fields, note,
`last_activity_at`), `work_thread_links` (qualified keys, provenance,
`detached_at`; one active link per thread, kind and key), `work_thread_events`
(every follow-state, link, note and rename change) and `work_thread_commands`
(one recorded answer per client command id). The same open adds nullable
columns to the fact family: `discovery_role`, `mergeable` and
`merge_state_status` on `pull_request_observations`, `counts_changed_at` on
`checkout_status_observations` and `outcome_code` on `work_fact_run_state`,
through `ALTER TABLE … ADD COLUMN`. On 2026-10-25 (plan 123) the same rule added
`created_at`, `closed_at` and `unresolved_review_threads` to
`pull_request_observations` (ADR 0075 amendment): rows written before carry
null, read as "not observed", never as zero unresolved threads. Nothing is backfilled, the store generation
does not move, and the tables are outside the served revision, the export and
the replication outbox. Table and column presence are the signals; a second
open changes nothing. Collections and projection rebuilds never write the
thread tables, so a thread's follow state, links and history survive them.

The first engine run after the upgrade may create Following threads for the
operator's open pull requests (author or review requested) and assigned Jira
issues the CLIs return. An older binary opens the upgraded store and ignores
the new tables and columns; threads created meanwhile are kept for the next
upgrade, not deleted. Until the engine has reopened the store, the Work view's
query-only read answers `schema-too-old` ("not upgraded for this version yet"),
never an empty list.

## Work artifact browser links (2026-10-26)

The engine adds a nullable `url` column to `jira_issue_observations` under usage
version 4. Existing rows remain unchanged and query-only readers tolerate the
missing column. New observations retain only a public browser URL: the Jira REST
`self` URL for self-hosted instances, or the CLI's authenticated public site when
Atlassian returns an internal backend hostname. No auth status output or credential
is stored. Back up both stores before restarting the engine with this change.

## Branch evidence (2026-10-27)

ADR 0081 adds three tables under usage version 4, created by the engine on its next open
when absent: `work_session_branches` (which session recorded which repository branch, derived
from the served revision and rebuilt with it), `work_session_branch_builds` (the revision and
host aliases it was built from) and `work_branch_reconciliation` (one creation cutoff per
machine, fixed three weeks before the first reconciliation). The first two are disposable: the
engine deletes and rebuilds them, and nothing operator-owned lives there. The same open adds a
nullable `cross_repository` integer column to `pull_request_observations`; rows written before
carry null and give no head branch until the PR is observed again. Task links stay where they
were: the engine adds `branch` links and `session`-origin tasks through its normal writer, never
rewrites existing rows, and a detached link remains a veto. The Work view's reader requires the
three tables, so it answers `schema-too-old` until the engine has reopened the store. An older
binary ignores them. Collector caches move to new versions (Claude 22, Codex 28), so the first
collection after the upgrade re-reads transcripts and rollouts once. Back up both stores before
restarting the engine with this change.

## Handed-off Jira statuses (2026-10-27)

The engine adds a nullable `handed_off` integer column to
`jira_issue_observations` under usage version 4, through the same
presence-based `ALTER TABLE … ADD COLUMN`. It holds `1` when the observed status
was one the home config names in `jira.handedOffStatuses` at observation time,
and null otherwise; rows written before carry null and read as "not handed
off". Nothing is backfilled: a change to the setting applies from the next Jira
read. Query-only readers tolerate the missing column, and an older binary
ignores it. Pull request discovery now records a third `discovery_role` value,
`team-review-requested`, in the existing column; an older binary reading such a
row treats the observation as invalid for that field, so upgrade the web and the
engine together. Back up both stores before restarting the engine with this
change.

## Pull request status history (2026-10-27)

ADR 0083 adds a nullable `history` text column (JSON) to `pull_request_observations` under
usage version 4, through the same presence-based `ALTER TABLE … ADD COLUMN` on the engine's
next open. Rows written before carry null and read as "history not read"; nothing is rewritten.
Query-only readers tolerate the missing column, and an older binary ignores it. The engine reads
each followed pull request merged before the upgrade once more to fill its history, then stops
re-reading it as before. Upgrade the web and the engine together: the Work view's wire contract
gains the milestone fields. Back up both stores before restarting the engine with this change.

## Usage schema 5 (2026-10-27, plan 120 phase B)

[ADR 0084](adr/0084-retire-memory-checkout-resolution-and-replication.md)
removes accepted Memory, Checkout resolution and replication. On its next start
the engine migrates the usage store to `user_version` 5. Inside the migration
transaction it drops `replication_outbox_state`, `replication_outbox_events`,
`idx_replication_outbox_ready` and `idx_replication_outbox_fact_history`. The
outbox tables were documented as empty in local-only mode, but the migration
does not check: it drops them whatever they contain. A version-3 store goes
straight to 5 without ever creating them, and a fresh store never has them.
The schema-5 step changes nothing else: usage rows, served revisions and every
other table are left as they are. A store newer than 5 is refused.

The migration is forward-only and there is no downgrade path. A binary from
before this change refuses the migrated store (`Usage store schema 5 is newer
than supported schema 4`). Readers from this revision (Web, CLI, MCP) refuse a
version-4 store as `schema-too-old` until the engine has migrated it, so start
the engine first; `bun run start` and `bun run dev` start it with the web. The
engine control protocol moves from 3 to 4 (the `replication-status` command is
gone), so a Web or CLI process from an earlier revision fails closed against
the new engine and the whole supervised stack restarts together.

The engine no longer opens `memory.sqlite`: it takes no Memory writer lease,
publishes no `memory-service.json`, and runs no Checkout observation or
replication runtime. The file stays untouched. CLI `memory search` and
`replication status`, the Web `/memory` and `/projects` pages, the Sources
replication panel, and the MCP tools `memory.search`, `memory.get` and
`memory.project_context` are gone.

Before the first start with this code, back up both files, the usage store and
`memory.sqlite`, as one pair (see [Backup](#backup)). This revision needs only
the usage store, but a rollback to a revision before schema 5 needs both: that
code reopens `memory.sqlite`, and would create a new one with new identities if
it were missing.

## Incremental Jira synchronization (2026-10-28)

ADR 0088 adds `jira_sync_state` at usage version 5. Its one row per machine
holds a validated, bounded JSON checkpoint: scan start, full verification date,
known keys and pending detail keys. The engine creates the table when absent;
there is no backfill and no existing fact changes. The first run performs a full
verification, then incremental searches resume from this durable state.
An older binary ignores the table. Ordinary report readers do not require it.
Back up the usage store (and retained Memory store, if present) before restarting.
Restart Web and engine together: the source catalogue changes Jira cadence from
ten to two minutes, and control-plane snapshot validation requires agreement.
Disposable-store tests prove checkpoint persistence and additive creation, not
that a real local store has been backed up or upgraded.

## Run state rebuild and backfill order (2026-11-22)

Two migration fixes under usage version 5; `user_version` does not move.

`work_fact_run_state` was first created without `outcome_code` by `b6bf3074`
(2026-10-21), on the Work resume branches; that table reached `main` with
`4088634a` (2026-10-25, PR #67). The column first appeared in `6033c2d5`
(2026-10-24), on the `work-unit-*` branches, and reached `main` with `fbb8c50b`
(2026-10-26, PR #74). Those builds declare the column with
`CHECK (outcome_code IS NULL OR outcome_code = 'unauthenticated')` in a fresh
store, but add it to an existing table through a bare
`ALTER TABLE … ADD COLUMN outcome_code TEXT`, which carries no CHECK. A store
whose table was created by a build from `b6bf3074` up to, but not including, a
build that has the column in its fresh definition, whether from `main` or from
one of those branches, holds the column without the CHECK once any later build
opened it. On its next open the engine reads the table's stored
definition in `sqlite_schema`; when the CHECK is absent, it creates a new table
with the current definition (still `WITHOUT ROWID`), copies the rows, drops the
old table and renames the new one, inside the migration transaction, after the
additive columns. A store whose table still lacks the column gets it first and is
rebuilt in the same open. Rows whose `outcome_code` is null or `unauthenticated`
are copied unchanged. A row with any other code is not copied: copying it with a
null code would make an invalid row look valid, and failing the migration would
make the whole store unopenable over one row. Every writer in the repository's
history checks the code before writing, so such a row can only come from editing
the store by hand. The drop is visible. Before the rebuild, the reader skips and
counts such a row, and the Work view shows a source with no valid run as
unavailable, with the message "Some source run records could not be read.".
After the rebuild the row is gone, and that source shows as never run, with no
message, until its next run writes its one row again. No index, trigger, view
or foreign key refers to the table. A store that has the CHECK, fresh or already rebuilt, is not touched: a
second open changes nothing. An older binary at usage version 5 opens the rebuilt
store; it finds the column and changes nothing.

The skill collection-state backfill now runs directly after the step that adds
`usage_rows.source_authority`, which it reads. Before, a store whose `usage_rows`
predated that column and which had no `skill_observation_collection_state` table
failed the writer open with `no such column: source_authority` and was rolled
back; such a store now opens and converges. Its existing usage rows receive the
column's default, `portable-opaque`, so the backfill marks incomplete only the
Claude, Codex and OpenCode machine and harness pairs its skill observations name,
not the pairs only its usage rows name. No other store is affected by the order.

There is no downgrade path: back up the usage store before restarting the engine
with this change (see [Backup](#backup)). These changes were validated on
disposable stores only; that validation does not show that a real local store has
been backed up or upgraded, and it authorizes no upgrade of one.

## Superseded Cursor export rows (2026-12-05, plan 129)

No schema change under usage version 5. On its first Cursor pass, the engine
marks `superseded` the sessionless export rows it can rebuild exactly from the
exports it reads now and whose turns a row of this pass already holds
([ADR 0098](adr/0098-reproduced-export-rows-are-superseded.md)). It rewrites
each such row's JSON and content hash with the new status and sets
`superseded_by`; it never changes a row key. Cursor totals drop by those
duplicates only; an export row it cannot rebuild stays active, even if it may
still double count. The same change keeps a stored row with usage when a
usage-unavailable row of the same session arrives, and carries retired and
superseded rows in merge bundles (ADR 0089, amended 2026-12-05). There is no
downgrade path, and an older binary keeps reading superseded rows as
non-active: back up the usage store first (see [Backup](#backup)). Plan 129's
packet D gives an upper bound beforehand (check D3, interval containment).
These changes were validated on disposable stores only.

## Claude replayed calls, launch mode and launch evidence (2026-12-06, plans 157, 153, 154)

Plans 157, 153 and 154 land together and share one first start. Usage stays at
version 5: no row key change and no merge bundle version change. That first
start does four things:

1. **One re-read of every Claude transcript.** The Claude collector cache
   version rises to 27 once for the three plans, so the first Claude pass
   parses every transcript still on disk once.
2. **Two new empty tables, so a pre-migration snapshot is taken.** The start
   creates `session_launch_edges` and `session_launch_edge_sessions` empty (see
   [Pre-migration snapshot](#pre-migration-snapshot)).
3. **Stored usage of replaying sessions is lowered.** The pass rewrites those
   rows as `updated`.
4. **Claude root rows gain a launch mode.** It is written by the same pass.

The rest of this section gives each change in detail.

**Replayed calls** (plan 157,
[ADR 0099](adr/0099-replayed-claude-calls-belong-to-their-origin.md)). The
re-read rewrites, as `updated`, the rows of sessions that replay another
session's calls after a fork or a resume. Their tokens, calls, rounds and tools
drop, and their start dates move to their first own record. On the operator's
store on 2026-12-06 that was 73 rows and 1,496,170,653 tokens. A transcript
holding only replayed records, possibly followed by undated housekeeping, is
retired; on 2026-12-05 the one such transcript had no stored row, and on
2026-12-06 none was left.

Skill observations are not rewritten: a declared observation already stored
for a replayed `Skill` call under the fork's session id stays stored (ADR 0099,
residuals). On 2026-12-06 the operator's store held none under the fork's
session id; that count did not cover a replayed `Skill` call whose `tool_use`
block has no id: the origin's observation is shared by a kept-origin copy only
when the block carries an id.

**Launch mode** (plan 153,
[ADR 0110](adr/0110-launch-mode-is-each-harness-declaration.md)). A root
Claude row whose own first `entrypoint` is `sdk-cli` gains the launch mode
`exec`: it shows "Non-interactive" in the Sessions table and no longer creates
a Work task from its branch. A root row whose own first `entrypoint` is `cli`
gains `interactive`, which changes nothing visible. Every other value, and
every sub-agent transcript, keeps no launch mode. Codex rows are not rewritten;
their stored `exec` value now shows "Non-interactive" as well.

**Launch evidence** (plan 154,
[ADR 0111](adr/0111-lineage-evidence-that-outlives-the-transcript.md)).
`session_launch_edges` holds the dated launches and messages a Claude session
declared, text-free. `session_launch_edge_sessions` records whether the latest
capture of a parent session was complete. The re-read stores the edges of every
transcript still on disk. Edges of transcripts Claude Code already deleted are
gone, and their parents have no coverage row. Edges are never deleted
afterwards, even when Claude Code prunes the transcript. The edges are not
report data: no row, total or store generation changes because of them.

Rollback: an older binary ignores the newer cache version and re-reads every
transcript. It stores the old totals again, which brings back the double
count but loses no data; running the newer code fixes it again. At usage
version 5 it ignores both tables and keeps them. Back up the usage store first
(see [Backup](#backup)). These changes were validated on disposable stores
only. Packet C of plan 157 gives the expected counts on a copy.

## Source turn records (2026-12-06, plan 158)

An additive table, `usage_row_source_turns`, under usage version 5
([ADR 0100](adr/0100-source-turn-records-prove-cursor-duplicates.md)): an
older binary still opens the store and ignores the table. Creating it counts as
migration work, so the first start takes a pre-migration snapshot (see
[Pre-migration snapshot](#pre-migration-snapshot)) before any row changes.

On a machine that reads Cursor exports, the first Cursor pass records the
export turns each emitted row holds and marks `superseded` the stored Cursor
rows it does not emit whose turns it proves held elsewhere: by their record, or,
for rows stored before this change, by an exact match of their totals with the
turns in their interval. Session rows left behind by a vanished composer count
too. That lowers Cursor totals by those duplicates only; a row it cannot prove
stays active, and a superseded row becomes active again when a later pass
leaves one of its recorded turns counted nowhere. The engine's wide event
reports the counts as attributes of the
`aiUsage.engine.cursor.sessions.supersedeHeldSourceTurnRows` span. Other
machines get the new statuses through that machine's next merge bundle, which
the `/sync` preview shows as `superseded`. There is no downgrade path: back up
the usage store first (see [Backup](#backup)). These changes were validated on
disposable stores only.

## GPT-6.2 Sol priced (2026-12-07, plan 159 packet E)

The price list gains `gpt-6.2-sol` at its published Standard short-context
rate. Usage stays at version 5: no schema change, no migration, no row key
change, so the first start takes no pre-migration snapshot. Stored rows of that
model, which carried no API value, get one on the first pass of each harness:

- **OpenCode and Cursor** keep costed rows in their database caches, whose
  versions rise (OpenCode 19, Cursor 10). (The Claude sub-agent sidecars
  section below raises them once more, to 20 and 11.) The first pass re-reads
  the OpenCode and Cursor databases once, with the CPU and time of a cold pass.
- **Codex** keeps token counts, not costs, in its session cache and prices
  every row again on each pass, so its cache version does not move and no
  rollout is re-read: the first pass prices the cached sessions. (The Claude
  sub-agent sidecars section below raises it to 31 for another reason.)

Only rows of `gpt-6.2-sol` change, and only their cost fields (`costApprox`,
`costKnown`, `costActual` where it is the approximate API cost, and the same
fields of each model segment); the engine rewrites a row only when its content
hash changed, so the other rows are re-emitted but not rewritten. No row is
accepted or rejected differently. The other machine receives the re-costed rows
of this machine through its next merge bundle, which the `/sync` preview counts
as `updated`, and re-costs its own rows only when it runs this code. Rollback:
an older binary ignores the newer OpenCode and Cursor cache versions and
re-reads those databases, and in every harness it stores those rows without an
API value again, losing no data. Back up the usage
store first (see [Backup](#backup)). This change was validated on disposable
stores only.

## Claude sub-agent sidecars (2026-12-07, plan 146 packet A)

Collection and the session detail now read a Claude transcript the same way:
one parse, given the `agent-<id>.meta.json` sidecars of the session's
sub-agents (its `subagents` directory and each `workflows/<run>/` directory).
Usage stays at version 5: no table, column, row key or merge bundle change, so
no migration and no pre-migration snapshot. The first start does six things:

1. **One re-read of every Claude transcript.** The Claude collector cache
   version rises to 29, so the first Claude pass parses once every transcript
   within the walk's file budget (`HISTORY_SCAN_MAX_FILES`), as the raise to 27
   did. A later pass re-reads a transcript when a sidecar of its session is
   added, changed or removed. The re-read
   also re-costs the Claude rows cached before GPT-6.2 Sol had a price: Claude
   rows are priced when parsed and the cost is stored in the entry, so such an
   entry held that model's rows without an API value. Version 29, not 28,
   because an earlier build of this change wrote such entries at 28.
2. **Child rows gain their parent where only a sidecar proves it.** A
   sub-agent launched by a Workflow fan-out, or by a call whose result was not
   recorded, gains its parent session, and the parent's
   `claude.lineage-partial` warning drops accordingly. Those rows are rewritten
   as `updated`. A sidecar never overrides a parent the child's own transcript
   records or a launch the parent declares; a child that only the sidecars of
   two sessions name (for example a sidecar copied under a second session) gets
   no parent and is reported as a lineage conflict (`claude.lineage-conflict`),
   which the older collector, reading no sidecar, could not raise for it. A
   sub-agent whose own transcript records no parent can lose the parent the
   older collector gave it from a launch result. When a second session holds
   the same launch without its result and a sidecar whose `toolUseId` names
   that launch, both sessions declare the child: the row shows no parent and
   `claude.lineage-conflict` counts it. When the children named by sidecars of
   earlier calls (the agents of an earlier Workflow run, or a launch named only
   through a sidecar's `toolUseId`), together with the parent's other earlier
   children, fill its bound of 512 children before the launch, the launched
   child is not retained: the row shows no parent and the parent raises
   `claude.lineage-partial`.
3. **Launch evidence changes in both directions.** A launch call whose result
   was not recorded gains its child when a sidecar's `toolUseId` names it; a
   child only a sidecar names (a Workflow fan-out's agents) gets its parent
   link but no launch edge, since edges come from the parent's own calls. A
   parent's coverage row flips from partial to complete when the sidecars
   complete its capture. It can also flip from complete to partial: a sidecar
   collection cannot read (not a JSON object, unreadable, a directory it cannot
   list) or past the budget (512 sidecars, 64 Workflow runs per session) may
   hide a child, so the capture is partial and the parent raises
   `claude.lineage-partial`. A child that a readable sidecar names but whose
   transcript is not on disk raises `claude.lineage-unresolved`, unless
   `~/.claude/history.jsonl` names it: collection then holds a row without
   token counters for it, and that row gains the sidecar's parent with no
   warning. Edges are still never deleted.
4. **Codex rows of a session that two rollouts carry may switch copy once**
   (packet C1). Collection and the session detail now read a Codex session the
   same way: the same size limits, the same reading of Codex's state database,
   and one choice when two rollouts carry one session id (a thread and the
   rollout it was resumed into): the copy with the larger cumulative token
   counter, and on equal counters the later rollout by file name. Collection
   used to emit the last copy in session order, which could be the shorter
   one. Such a row is rewritten once as `updated` when its kept copy changes,
   and the row takes the kept copy's whole reading (tokens, cost, rounds,
   tools, dates, duration, model, title); it is a fidelity gain, not new
   usage. A child session of such a session takes its parent's subscription
   and usage ownership from the kept copy, so its row may be rewritten once
   with it. No other Codex row changes, and the Codex row count does not
   change.
5. **One re-read of every OpenCode and Cursor database** (packet F). The
   OpenCode and Cursor collector caches move to one entry layout (OpenCode
   cache version 20, Cursor 11: one above the GPT-6.2 Sol raise to 19 and 10
   in the section above, because an earlier build of this change wrote entries
   at 19 and 10 in the new layout before GPT-6.2 Sol had a price, and the raise
   retires them; an entry the GPT-6.2 Sol change wrote at 19 or 10 has the
   older layout and is never served), so the first start reads every OpenCode
   and Cursor database once more, whatever version the previous start wrote
   (18 and 9 before the GPT-6.2 Sol change, 19 and 10 after it). The Claude
   cache change rides the re-read version 29 already announces. A pass that
   reuses the cache now reports the same warnings as the pass that read the
   files (a Cursor pass served from its cache used to drop them). The OpenCode
   entry also carries the count of messages of a type the reader does not
   recognize (plan 159 packet D), under the same version 20. This change alters
   no OpenCode or Cursor row; when the GPT-6.2 Sol change arrives in the same
   update, only its re-cost of the section above changes rows.
6. **One re-read of every Codex rollout** (packet F, plan 159 packet D). Codex
   uses the same cache rule as the other harnesses: a cached entry keeps
   everything a read found, and the check that a rollout is unchanged goes
   through the same file access as everything else. The key is still the
   rollout's path, size and mtime, with the same values as before. An entry now
   also holds how many lines of the rollout the reader dropped without
   recognizing their type or layout, and their type names, so the Codex cache
   version rises to 31 and the first start reads every Codex rollout once. A
   reading made while the rollout was being written is no longer stored; as
   before, the next pass reads that rollout again. No Codex row changes. Codex
   and OpenCode now raise one warning, listed after their other warnings, when
   their history holds records of a type or layout the reader does not
   recognize; nothing collected depends on those records. A history that holds
   such records shows that source as needing attention on every pass (a
   `degraded` run outcome), a pass served from the cache included, for as long
   as its history holds such records, as Claude's already does.

Claude's tokens, calls and rounds do not change, nor its cost outside the
GPT-6.2 Sol rows point 1 re-costs; Codex totals change only on the rows of
point 4 and their children. OpenCode and Cursor rows do not change because of
this section (the GPT-6.2 Sol re-cost above is separate).

Rollback: an older binary ignores cache version 29 and re-reads every
transcript. It stores the rows again without the sidecar links and loses no
usage; the launch edges already stored stay. Coverage rows return to what the
older reading finds: those the sidecars completed flip back to partial, and
those an unread sidecar made partial flip back to complete. An older binary
emits the last Codex copy in session order again and rewrites the rows of
point 4 back once; no usage is lost. The OpenCode and Cursor cache files keep
their names; their content is new (versions 20 and 11, the new entry layout),
which an older binary ignores, so it reads those databases once more. It
ignores the Codex cache entries this change wrote (version 31) and re-reads
every Codex rollout once. Back up the usage
store first (see [Backup](#backup)). These changes were validated on
disposable stores only.

## Reactivated rows in the merge preview (2026-12-07, plan 159)

No store change: no schema, migration or row changes. The merge preview and
the import count the updated rows they bring back to active from `deleted` or
`superseded` (`reactivated`), and `/sync` names them before confirmation.
The engine control protocol moves from 4 to 5 for that new count, so a Web or
CLI process from an earlier revision fails closed against the new engine and
the whole supervised stack restarts together.

## Pricing refresh (2026-12-13)

The catalog adds [GPT-6.3 Astra and GPT-6.1 Terra](https://developers.openai.com/api/docs/pricing),
[GPT-6.2 Astra](https://developers.openai.com/api/docs/models/gpt-6.2-astra),
[Claude Fable and Mythos 5.2](https://platform.claude.com/docs/en/about-claude/pricing),
[GLM-5.4](https://docs.z.ai/guides/overview/pricing),
[Kimi K3.1 Pro and Highspeed](https://platform.kimi.ai/),
[MiniMax M4 and M3.1 Flash](https://platform.minimax.io/docs/pricing/overview) and
[Gemini 4 Carbon, Neon and Hydrogen](https://ai.google.dev/gemini-api/docs/pricing).
From December 1, 2026, Gemini 2.5 Pro follows the Gemini 3.8 Flash rates
and Carbon shares Argon's price change. All four Gemini 4 models
use the [new cache write rate](https://ai.google.dev/gemini-api/docs/changelog)
from January 12, 2027, using UTC day boundaries.

The first collection with this version rebuilds the Claude (30), OpenCode
(21) and Cursor (12) caches because they store priced rows. Allow time for
a cold pass. Codex recalculates costs from cached token counts. Previously
unpriced sessions can gain an estimated API cost without a schema migration.

## Context compaction usage (2026-12-13)

The first collection rebuilds the Codex session cache (32) and OpenCode
database cache (22). Allow time for a cold pass. The usage store stays at
schema 5. There is no migration or automatic pre-migration snapshot.

Sessions with confirmed Codex summarization responses or OpenCode v2
compaction calls can gain tokens and estimated API value on recollection.
These are observed model counters. They do not establish how a subscription
meters the call. See [session sources](session-analysis-sources.md) for the
identity, ownership and timing rules.

## History records at the line limit (2026-12-14)

The first eligible collection rebuilds the Claude session cache (31) and
the Codex session cache (33). Allow time for a cold pass. A record exactly
32 MiB long could previously be skipped when a read ended between CR and LF.
If the input is still available, the next published report can include
the recovered usage. Earlier revisions keep their original totals.

This change leaves the store at schema 5 and triggers no migration or
automatic snapshot. No manual cache deletion is needed.

## Launch evidence for Codex and OpenCode (2026-12-23, plan 116 phase 1)

No schema change and no new table. `session_launch_edges` already existed; it now
also holds the launches Codex and OpenCode sessions declare. The first start does
two things:

1. **One re-read of the Claude, Codex and OpenCode histories.** Their collector
   cache versions rise to 33, 35 and 23, because a cached entry now carries the
   session's launches and, for Claude, the corrected agent start described
   below. Cursor is not re-read.
2. **Launch edges appear for Codex and OpenCode.** The Claude session detail also
   says when a sidecar declares that another agent, not the session itself,
   launched a child. A launch made
   by a transcript that is no longer on disk cannot be recovered.

No token, cost, round or tool count changes: the edges are not report data. The
start, elapsed time and branch span of a few Claude agents do change. Their
transcripts repeat commands queued in the parent session, sometimes days
earlier, and these no longer date the agent.

Rollback: an older binary ignores the newer cache versions, re-reads the
histories and leaves the added edges in place without reading them.

## Backup

1. Back up before updating the checkout, with the revision that last wrote the
   store still checked out: the backup and that revision are one pair. The
   engine may keep running.
2. Take a store backup:
   `bun --no-env-file apps/usage-engine/src/main.ts backup --to <directory>`.
   It works whether the engine runs or is stopped: it opens the store
   read-only, at any schema version, and never takes the writer lease. A
   relative `<directory>` is resolved against the current directory; an absent
   one is created `0700`, and an existing one must be a real directory you own
   with mode `0700`. It writes the copy
   (`usage-store-<UTC time>-schema<n>-manual.sqlite`, `0600`, checked with
   `PRAGMA integrity_check`) and its manifest (same name, `.json`: `kind`,
   `createdAt`, `sourceSchemaVersion`, `bytes`, `sha256`; no path), and prints
   one JSON line, `{"ok":true,"file":…,"manifest":…}` with exit code 0. A
   failure prints `{"ok":false,"reason":…}` with exit code 1 and leaves no
   partial copy: `invalid-input` for an unusable destination or a taken name,
   `store-missing` when there is no store. A copy without its manifest is not a
   backup.
   **Fallback for a revision without the `backup` mode:** stop the supervised
   stack (`bun run start` or `bun run dev`) with SIGTERM and wait until
   `<database>.engine.lock` and `rendezvous.json` are gone (with a revision
   before usage schema 5, also `memory.sqlite.engine.lock` and
   `memory-service.json`); `bun --no-env-file apps/usage-engine/src/main.ts check`
   must report `lock` and `rendezvous` as `absent`, `store` as `compatible`,
   and `ok: true` (run it before updating the checkout: a newer revision
   reports an older store as `unavailable`, `schema-too-old`, until its engine
   has migrated it). Then copy the store with `VACUUM INTO` from the `sqlite3`
   shell or any SQLite client, for example `bun:sqlite`:
   `VACUUM INTO '<backup>/usage-store.sqlite'`.
   When the state directory holds a `memory.sqlite` from an earlier revision,
   copy it with `VACUUM INTO '<backup>/memory.sqlite'` and keep it with the
   usage store copy; no code opens it since usage schema 5, but stop an older
   revision that still runs first. Never copy a live database file or its
   `-wal`/`-shm` siblings by hand. Keep every copy owner-only (`0600`).
3. Record, next to the copies, the code revision that last wrote the store
   (`git rev-parse HEAD`), the `PRAGMA user_version` of each copy (the
   manifest's `sourceSchemaVersion` for a store backup), and a checksum of the
   live `memory.sqlite` taken after the copy (for example `sha256sum`). The
   backup and that revision are one pair.

### Pre-migration snapshot

The engine also takes a store backup on its own. When its writer
open finds migration work on an existing store, it copies the store as it was
before committing the migration, under the writer lease. The copy goes to
`<store dir>/backups/pre-migration/` (for the default store,
`~/.config/ai-usage/backups/pre-migration/`, kept `0700`; an existing
`backups/` directory keeps its mode), named
`usage-store-<UTC time>-schema<n>-pre-migration.sqlite`, checked with
`PRAGMA quick_check`, with a manifest that also records the
`targetSchemaVersion`. It is on by default and never deleted by code: remove
old snapshots by hand. A snapshot that fails stops the migration: the engine
fails to start with `migration-failure` and the store keeps its previous
version. So do three snapshots of the same migration within 24 hours (the same
store, in the same state, changed by the same steps), which means earlier
starts failed after their snapshot: inspect the store before starting again.
Successive upgrades that each migrated the store do not count against each
other. The first start that migrates takes time proportional to the
store size (about 2 s per GiB measured). Restoring a snapshot follows the
Restore steps below, with the code revision that wrote the snapshot's schema.
A pre-migration snapshot does not replace step 3: it does not record the code
revision.

A start killed while it took the snapshot can leave a `.sqlite` without its
`.json` manifest in `backups/pre-migration/`:

- An empty `.sqlite` (0 bytes), often beside a `<same stem>.<key>.partial`:
  the file that reserved the copy's name. It is not a snapshot. The next
  snapshot of the same store removes it with its `.partial`; one without a
  `.partial` is never removed by code and may be deleted by hand.
- A non-empty `.sqlite` with no `.partial` of the same stem: the copy, already
  verified with `PRAGMA quick_check` and renamed into place, whose manifest
  was not written (no `.json`, or an empty one). It is a complete snapshot,
  kept like any other.

Before relying on a snapshot without a manifest, check that the file is not
empty (an empty file passes the check below too), then run
`bun --print 'new (require("bun:sqlite").Database)(process.argv.at(-1), { readonly: true }).query("PRAGMA quick_check").get().quick_check' <file>`,
which must print `ok`. The check uses Bun because the `sqlite3` command line
is not part of the development shell (`flake.nix`).

## Update

- Check out the target revision and run `bun install --frozen-lockfile`
  (`bun run build` for a production start).
- To test a branch without touching the real store, point the engine at a
  copy: `AI_USAGE_DATABASE_PATH=<copy>` plus a distinct, `0700`, owned
  `AI_USAGE_ENGINE_STATE_DIR`, and a distinct `AI_USAGE_HOME` if the harness
  caches must stay separate too. Two engines targeting one database are refused
  by the writer lock.

## Start / migrate

The engine is the only migrator. On start it acquires the usage writer lease
and migrates the usage store in one transaction; it opens no other store. Start
Web, CLI and MCP from the same revision after the engine is up: until it has
migrated the store, their read-only connections refuse it as `schema-too-old`.

## Verify

- The engine's stderr carries no `usage-engine startupFailureKind=…` line;
  `<database>.engine.lock` and `rendezvous.json` exist while it runs; the
  `check` command reports `ok: true` (`lock` `live`, `rendezvous` `valid`,
  `store` `compatible`). `check` covers the usage store, its lock and the
  control rendezvous only.
- `PRAGMA user_version` reads 5, `PRAGMA integrity_check` returns `ok`, and
  `sqlite_schema` lists no `replication_outbox` object.
- The `usage_rows` count matches the pre-upgrade figure, and the report
  Overview renders the same totals, except where the version history above
  announces a change for this upgrade. The source turn records release
  (plan 158) lowers Cursor totals, on a machine that reads Cursor exports, by
  the duplicates it supersedes (the `superseded` attribute of the engine's
  wide event).
- `memory.sqlite`, when present, still has the checksum recorded at backup.

## Recover

An engine start or `once` run that fails with an error prints
`Usage engine failed to start or complete its command.` on stderr, then one
line:
`usage-engine startupFailureKind=<kind>[ startupPhase=<phase>][ startupReason=<reason>]`,
where `<kind>` is `startup-failure | writer-lock-contended | command-failure`.
`startupPhase=` names the startup step that failed; `startupReason=`, when
present, is a closed reason such as the usage store's `schema-too-new` or
`storage-failure`. A `once` run whose command was rejected at admission or did
not succeed prints no such line as long as releasing the store afterwards
succeeds: it writes its JSON outcome on stdout and exits with code 1, so a
missing stderr line does not mean success. If that release fails, the run
writes the JSON outcome and then prints the `command-failure` line below.

- `startupFailureKind=writer-lock-contended`: another engine is alive on the
  usage store. Stop it; do not delete a lock whose PID is alive.
- `startupFailureKind=startup-failure` with `check` reporting the store as
  `unavailable`: a schema or store problem. Stop and restore; do not edit the
  database.
- `startupFailureKind=command-failure`: a `once` run whose engine had started,
  then failed in its command or while releasing the store after it. The line
  has no `startupPhase=`, and has `startupReason=` only when a usage store
  error caused the failure, naming its closed reason (for example
  `storage-failure` for a disk I/O error or a full disk). The store's last
  committed revision is intact. Check free space, and run `check` before
  running the command again; a
  store it reports as `unavailable` with `store.reason` `busy` is in use by
  another process, so run `check` again once that process has stopped; any
  other `unavailable` store is handled as above.
- Restore: stop the engine, put the backup files back (the usage store, and
  `memory.sqlite` when the target revision predates usage schema 5), remove
  any `-wal`/`-shm` siblings left beside the restored files, check out the
  recorded code revision, then start.
- A binary from before the lease release described above that was pointed at a
  migrated usage store refuses it but can leave a dead `<database>.engine.lock`
  behind; the next compatible start recovers that lease automatically. The same
  holds for the lock and `rendezvous.json` an engine of an earlier protocol
  left after a crash: the
  next start checks only that the rendezvous belongs to the dead lock owner,
  whatever its protocol version, and removes both. Until then `check` reports
  that rendezvous as `unsafe`.

Never edit `user_version` by hand, never run an older revision against a
migrated store, and never restore one file of a backup pair without the other.

## Limits

- Forward-only: there is no downgrade migration.
- The procedure covers the usage store, and the retired `memory.sqlite` only as
  backup payload for a rollback. The harness caches beside the usage store
  (`*-cache.json`, `codex-session-cache.sqlite`, `machine.json`) are not part
  of the store and are not covered here.
- Migration, preservation and rollback tests use disposable stores. They do
  not establish that an operator's real store has been backed up, migrated or
  validated. Real-history reading and provider processing require separate
  authorization from a code change or isolated migration test.
- Proof of the paths above lives in `packages/usage-store/src/migration.test.ts`
  (the schema-5 outbox drop, 3 to 5, rollback of a failed migration, refusal
  of a newer store), `packages/usage-store/src/backup.test.ts` (store backups
  and pre-migration snapshots) and
  `apps/usage-engine/src/process-child-stores.test.ts` (real engine processes
  on one store, a backup beside a serving engine, the snapshot of a schema-4
  upgrade, with the files of the retired Memory store left untouched).
