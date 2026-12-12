# Architecture

`ai-usage` reports usage from local coding-tool history. Provider quota sources
are the narrow provider-facing exception: the usage engine may invoke the
installed Codex CLI's supported local app-server interface, the experimental
Claude Agent SDK, or the installed OpenCode CLI's experimental local
usage-limits route. Those provider clients own communication and authentication.
`ai-usage` does not read provider credentials, call private provider HTTP
endpoints, or persist raw provider payloads.

The current usage-report runtime keeps a strict split between two planes:

- the durable usage SQLite database is the existing **data plane**;
- authenticated numeric-loopback HTTP is the **control plane**.

`apps/usage-engine` is the only production composition root that may open the
usage database read-write. Web and CLI query durable revision-keyed projections
through read-only, query-only SQLite connections. The control plane carries
commands, status, and bounded SSE events only; it is not a report data API.

## Delivery status

The product is local-only. PR #53 integrated the plan 101–107 platform runtime;
plan 120 removed it. Phase A deleted `apps/server`, the PostgreSQL store, GitHub
login, and the organization authorization model. Phase B
([ADR 0084](adr/0084-retire-memory-checkout-resolution-and-replication.md))
deleted the outbound replication client and its outboxes, accepted Memory,
Checkout resolution, and the local identity kernel; the engine now opens one
store. The sections below describe the code that remains. Performance
measurements remain the evidence recorded by their dated snapshots. Moving the
local usage store across code versions follows
[`local-store-upgrade.md`](local-store-upgrade.md).

## Feature boundaries

The report can stand on its own. Keep the following capabilities separate so
a failure or a new requirement in one has a bounded effect on the others.

- [Work](work.md#background-collection) answers what needs attention. It
  trades background reads for fresh information at first open. Its facts
  update independently of a report revision.
- [Delegation](delegation.md) acts on an explicit review request. Capability
  probes help choose a route. They do not authorize a launch. Work and MCP
  share admission and reservations while keeping their launcher guarantees.
- [Skills](skills-management.md) manages files on this machine. A usage
  signal can help evaluate a Skill. File changes require a separate action.
- The [layout](../apps/web/src/routes/+layout.server.ts) currently awaits
  quota and activity data concurrently on a non-demo document request.
  Each can fail independently. Keep the dashboard usable without decoration
  and measure first render before adding more work to this request.

## Data flow

1. `@ai-usage/local-collectors` reads supported harness inputs through the
   hardened neutral primitives in `@ai-usage/local-machine` and produces
   normalized contributions. Collector-private caches may be used only inside
   the production engine process (and isolated collector tests).
2. `apps/usage-engine` composes one scoped `UsageEngineRuntime`. It acquires a
   writer lock keyed to the canonical database path, opens the writer, applies
   migrations, recovers incomplete work, and owns collection, enrichment,
   checkpoints, scheduling, mutations, publication, retention, and shutdown.
3. A successful publication writes a complete immutable served revision into
   SQLite and atomically advances the current-revision pointer. An exact reader
   of revision A never observes rows from a later revision B.
4. `@ai-usage/report-data` assembles stored reports and executes bounded focused,
   Session, and quota projections using `@ai-usage/usage-store/reader`. It also
   provides pure portable snapshot assembly. It neither collects nor writes.
5. Web and CLI open the existing database read-only and query either the current
   compatible revision or an explicitly named retained revision. They do not
   copy databases, create revision files, acquire query leases, or spawn Bun
   subprocesses per query.
6. Fresh or mutating requests go to the usage engine. Web uses the authenticated
   control client. CLI uses a compatible running daemon when present, otherwise
   launches one bounded `once` engine process and waits for its committed
   result. There is no legacy one-shot writer fallback.

For unchanged usage rows, the [collector import](../packages/usage-engine-runtime/src/session-sources.ts)
uses hourly freshness buckets to avoid writing the same evidence every
collection cycle. A material change still goes through immediately.

Codex quota history belongs to `codex.usage-limits`. App-server collection and
rollout backfill emit provider-neutral observations that the engine imports
transactionally. One Effect-native single flight owns query, collection,
import/checkpoint, attempt recording, and final projection in the scheduler
fiber. Joiners wait without owning cancellation; owner interruption aborts the
provider child before another durable phase begins. Quota history is not part
of `UsageReportPayload`, served report revisions, snapshots, or merge bundles.

Rollout checkpoints are looked up by bounded groups of file keys, not loaded as
one lifetime catalogue. The 1,000-checkpoint store budget applies to each read
or import batch, not to the number of files previously visited. A normal backfill
pass processes at most 20 files and 2 MiB; if a record crosses that byte budget,
one additional read is capped by the shared history line limit and commits only
that record. An unfinished tail waits for a file change without blocking later
files. Observations and byte checkpoints still commit in the same transaction.

## Local topology

The product has one composition: the local, offline one below.

### Local/offline composition

```text
apps/usage-engine
  sole writer of the usage SQLite store
  owns collection, enrichment, publication, and retention
  runs session review attempts and delegation jobs

usage SQLite store
  served report revisions and quota observations
  skill observations, Work facts and Work threads, delegation jobs

apps/web / apps/cli / apps/mcp
  read the usage store through read-only query_only connections
  send commands to the engine over the control plane
```

The engine opens one store, the usage store. Since
[ADR 0084](adr/0084-retire-memory-checkout-resolution-and-replication.md) it no
longer opens `memory.sqlite`, takes a Memory writer lease, serves a Memory
service, observes Checkouts into a Project registry, or starts replication. A
`memory.sqlite` file written by an older engine stays on disk untouched; no code
reads it ([local store upgrade](local-store-upgrade.md)).

Session distillation was retired by ADR 0049, and ADR 0084 deleted the
contracts, evidence extractor and Memory-side storage it had left behind. Its
stored jobs, accounts and evidence remain only in that untouched file. Native harness memory and native Session analysis remain.
There is no replacement summary library; future automatic interpretation
remains possible.

### Local guarantees

The local composition provides Usage, Skills, the Work view, delegation, manual
transfer, and the local MCP server without an account, login, or shared server.

## Data ownership

Every logical resource has one mutation authority.

| Concern | Mutation authority |
| --- | --- |
| Harness raw history | Native harness; read locally, never published |
| Usage checkpoints and report revisions | `apps/usage-engine` + usage SQLite |
| Work threads, review attempts, and delegation jobs | `apps/usage-engine` + usage SQLite |
| Skills source and projections | Existing Skills filesystem domain |

## Application services and trusted capabilities

Web/oRPC, CLI, MCP, and jobs are edge adapters over explicit application
services and ports. Route handlers and MCP tools never instantiate write
repositories. SQLite adapters validate domain commands/results at runtime while
their inferred storage rows remain private. The MCP tools, registration, and
retrieved-content rules are documented in [Local MCP server](mcp.md).

Trusted capability modules contribute routes, jobs, MCP tools, and navigation
through normal composition. They share one reviewed migration sequence, run no
arbitrary third-party code, and expose no public plugin SDK (ADR 0074, carrying
the guardrail of the retired ADR 0025). A generic registry is introduced only
when at least two real consumers would otherwise duplicate composition logic.
Every real package remains subject to the TypeScript project registry,
package-boundary checks, and declared public exports; speculative empty
packages are not architecture.

## Runtime and process ownership

### Usage engine

`apps/usage-engine` has three internal modes:

- `serve`: persistent scheduler plus the authenticated control listener;
- `once <command-request-json>`: the same runtime and writer lock for one bounded
  CLI action;
- `check`: path, lock, rendezvous, and schema compatibility diagnostics without
  collection.

The writer lock is keyed to the canonical durable database path, not the state
directory. Two engines targeting one database therefore contend even if their
rendezvous directories differ. Lock and rendezvous recovery validate identity,
ownership, file type, link count, PID liveness, and process start time and fail
closed when evidence is suspicious. Because liveness is read from the process id
and start time, one store is written from one host and one PID namespace; a
start in another PID namespace sharing the store directory is not supported
(ADR 0009, amended 2026-12-07). A writer start that creates store
directories (a directory is the start's only when its own `mkdir` created it)
resolves only once it synced the parent of every directory it created, or could
not open that parent, as on Windows; a start refused before its store directory
is validated and synced removes what it created, and says so in the refusal when
it could not. This holds for crashes, refused
starts and two honest starts at once, not for a process of the same user that
replaces path components during the start (the full rule is the doc comment of
`apps/usage-engine/src/created-store-directories.ts`).

The engine owns all usage-domain mutations, including source policies, machine
identity/label, project groups, Cursor imports, merge preview/confirmation,
collection, enrichment, and publication. It is also the only process that runs
work on the operator's behalf: session review attempts (ADR 0053) and
delegation jobs (ADR 0077), whose workers it spawns, tracks, cancels and marks
lost after a restart, which pass one admission policy and share one target
and pool reservation rule, and whose routing and delegation configuration it writes
section by section on an expected revision. It replaces the project groups by
reference only while the config still holds the groups of the served revision
the save read, and refuses otherwise (ADR 0116). The unrelated Skills control plane
remains web-owned and may update only the `skills` field through a field-scoped
config store that preserves unrelated configuration.

A failed Source publication keeps its demand and is retried after 1 s,
doubling to at most 60 s, for at most six automatic retries in a row; after
that only new demand (a source wake or an explicit request) starts an attempt.
An explicit request is admitted during the backoff (ADR 0097). While RTK
savings are enabled, detected and behind the session data and an RTK run is
queued or running, every publication attempt waits, an explicit one included.
When an attempt is still owed and no publication is queued or running, the
step that ends that wait asks for a publication wake: an RTK run that finishes
having caught up with every change that needs it, whatever its outcome; RTK
disabled or reported no longer detected; its queued run dropped, or a rerun it
needs refused. A wake starts an attempt only while one is owed when it is
admitted, so a wake that arrives after another attempt served its demand starts
none unless other demand became owed in the meantime (ADR 0097).

A review or delegation worker the engine stops (a cancel, a shutdown, a
timeout or its deadline) receives SIGTERM, then SIGKILL after 5 s. Once it has
exited, its stdout is read for at most 10 s more, so a descendant that holds
the pipe cannot keep it open (`local-collectors/src/review-worker-process.ts`).

The engine holds one writer lease, on the usage store, and serves one listener,
the control plane below (ADR 0084).

### Control plane

The engine binds only to a numeric loopback address and publishes an owner-only
rendezvous file containing protocol identity, target identity, port, and bearer
token. Clients validate protocol/target binding while loading the rendezvous
before connecting. The HTTP server validates loopback peer/host, method, media
type, protocol header, authentication, body budget, runtime schema, deadline,
and abort propagation on every request.

The surface contains only:

- command admission/identity responses;
- current engine/source status;
- bounded sanitized SSE status, publication, and terminal command-completion
  events. Foreground `once` emits one separately bounded completion record.

It never returns report rows, focused results, Session pages, quota history,
SQLite bytes, or arbitrary files. Bounded web uploads use an owner-only,
no-follow inbox file plus an opaque server-generated handoff ID; the engine
revalidates identity, containment, ownership, and size before consuming it.

Source control resolves each command with the terminal outcome of what it
admitted or joined, never by inferring it from status snapshots: a source run
resolves after the run and, when it changed served inputs, the publication
covering them; a publication request resolves when an attempt that captured it
succeeds and fails with `SourcePublicationError` when one fails (plan 132
packet F, `usage-engine-runtime/src/source-control-requests.ts`). A client
waits for a command's completion at most its ceiling: the source run timeout
plus two minutes for a collection command, five minutes for any other
(`usageEngineCommandCompletionCeilingMs` in
`usage-engine-control/src/completion.ts`); the CLI uses the same ceiling as
the deadline of a foreground `once`.

### Web listener

The web listener authenticates no local caller
([ADR 0102](adr/0102-web-listener-trusts-every-local-process.md)). It binds
`127.0.0.1` only and checks a loopback `Host`, Fetch Metadata and `Origin`
when present, and the CSRF rule on mutations: these stop browsers on other
sites, not local processes. Every process on this machine that can reach the
port, including other OS users and sandboxed agents allowed loopback TCP, can
read every report and perform every UI mutation, worker launches included.
The engine token protects the control plane only from processes that cannot
reach the web listener.

### Read path

`@ai-usage/usage-store/reader` opens only an existing compatible database with
SQLite read-only and `query_only` enabled, a finite busy timeout, and no create,
migration, journal-mode, checkpoint, or retention side effect. Typed failures
distinguish missing, old/new schema, unavailable/expired revision, busy, and
corrupt data.

Served report support, Overview, Breakdown, Sessions, campaign children,
neighbors, and detail anchors are bounded direct queries against revision-keyed
durable projections. Quota history is a separate bounded direct read of durable
provider-quota observations and does not name a served revision. Skill
observations are a second such read (see below). SSR reads the current manifest
and bounded support bootstrap in one transaction; destination queries after
hydration name that same revision. The browser owns destination fingerprinting,
supersession, atomic commit, and one expiry retry.

#### Skill observations

Skill observations are an auxiliary fact family with their own tables, their own
collector pass, and a read path that never touches the report bootstrap
(ADR 0022). One observation records that a named skill was invoked, or offered,
in one session of one harness, and carries an **observation tier** —
`declared`, `inferred`, or `exposed` — that is part of the fact rather than a
qualifier on it.

The read path is:

`skill_observations` + `skill_observation_collection_state` (durable rows plus
producer completeness, written together even for an empty observation batch)
→ `querySkillObservations` (`@ai-usage/usage-store/reader`, bounded, `query_only`,
reading the invocation tiers against the full budget before spending the
remainder on exposure, reporting the two bounds separately, and deriving
`producerProofValidUntil` from the producer cutoff rather than completion time)
→ `querySkillObservationDataset` (`@ai-usage/report-data/skill-observation-read`,
which classifies rows the presentation edge cannot render by their known tier,
folds producer/read/refusal facts through
`@ai-usage/report-core/skill-observation-evidence`, then folds and clamps to the
caps it is given, reporting count loss as `lowerBound` and invocation or
unknown-tier loss as `invocationLowerBound`)
→ `UsageReadModel.readSkillObservations`
(`apps/web/src/server/usage-read-model.server.ts`, which supplies those caps,
stated as the contract's own numbers)
→ `joinSkillObservations` (`apps/web/src/server/skill-observation-join.ts`,
which adds the inventory side and then clamps the *assembled response* to the
contract's caps, again reporting any clamp as `lowerBound` — the upstream clamp
cannot bound a payload the join grows — while preserving the proof deadline)
→ the `skills.observations` oRPC procedure
→ the `skill-observations` query family under the `collection-swr` policy.

These properties are load-bearing:

- **The tiers get separate read budgets, and separate bounds.** Exposure is
  written once per catalogue entry per session and outnumbers real invocations
  by roughly 50:1, so a pooled recency-ordered budget returns catalogue rows and
  nothing else. `lowerBound` says some count is a floor; `invocationLowerBound`
  says the `declared`/`inferred` evidence was itself cut short, and only that
  one makes an absence verdict provisional (ADR 0022).

- **One pure evidence policy decides what each loss can weaken.** Producer
  incompleteness, bounded reads, categorized refused rows, and later response
  clamps enter `skill-observation-evidence`; callers consume its claim-ready
  result instead of reconstructing the Boolean protocol. A known `exposed`
  loss weakens counts only. A `declared`, `inferred`, or unknown-tier loss also
  weakens invocation absence. The durable facts remain in SQLite and the final
  inventory join remains Web-owned.

- **Producer bounds are data-plane facts, not transient warnings.** Extractor
  rejection/truncation is persisted per machine and harness, split between
  invocation and exposure. A completeness-only change advances the store
  generation; a complete later rescan can clear it. This prevents an empty,
  truncated sweep from turning into an exact "never invoked" verdict after the
  source-control warning disappears or the process restarts.

- **Global completeness requires every observable producer to answer recently.**
  The Web composition always supplies Claude, Codex, and OpenCode for the
  current machine. Persisted source policy can mark one of those expected
  producers incomplete, but never remove it from the proof roster; disabling
  collection is not evidence of absence. The store accepts a producer answer
  only while its persisted `collected_at` is within the four-minute server-read
  window; the browser cache owns the final minute of the five-minute end-to-end
  proof budget. The store publishes that deadline as
  `producerProofValidUntil`; folds and inventory scans cannot renew it. Missing,
  stale, disabled, malformed, rejected, truncated, or state-read-overflow
  answers make absence provisional. A harness-filtered read intersects the
  roster with that harness, and Cursor remains `not-observable`, so it requires
  no producer state (ADR 0037).

- **Invocation history is durable; exposure is windowed.** The scarce
  `declared` and `inferred` facts survive age-based recovery and rescans. Only
  the high-volume `exposed` catalogue stream is pruned at 400 days, and only
  exposure receives the matching import cutoff, so a sweep cannot resurrect
  expired catalogue rows (ADR 0037).

- **A completed publication *cycle* or a Skills inventory mutation invalidates
  it — not only a new report revision.** The query policy also revalidates every
  minute and on window focus, because the producer proof can expire even
  when a stopped or disabled collector emits no invalidation. Mount always
  refetches so recreating a TanStack observer cannot restart the interval beyond
  the proof's remaining lifetime. Independently, its data-aware stale time is
  capped at one minute and ends at `producerProofValidUntil`; stale or in-flight
  retained data is fail-closed rather than presented as settled exact evidence.
  The fast freshness signal is keyed on the cycle
  (`publishedGeneration` and `lastPublishedAt` in the source-control snapshot),
  not on the revision, because a cycle that leaves the report rows identical
  renews the current revision instead of publishing a new one — and an
  observation-only sweep is exactly that shape. See `publicationIdentity` in the
  source-control service and `publicationInvalidatedKeys` (ADR 0037).
- **It is independent of the report revision.** Observations answer a question
  about the skills inventory, not about a published report, so `/skills` stays
  answerable before the first publication and after every revision expires.
- **Counts never leave their tier or their harness.** The dataset's smallest
  unit is one count plus the tier and harness that produced it. There is no
  per-skill or per-harness total to sum `declared` into `inferred`.
- **Harness coverage is enumerated, not inferred.** Every harness appears with
  an observability marker derived from the harness itself. Cursor has no
  collector and renders as *not observable*, never as `0`.

The inventory↔observation join happens entirely in the web server layer —
`apps/web/src/server/skills.server.ts` reads both sides and
`skill-observation-join.ts` decides every verdict — never inside
`@ai-usage/skills`, which stays a filesystem-projection domain with no
usage-store dependency, and never in the browser, which receives one
already-decided answer and imports only the contract (ADR 0076). A store this read
cannot open fails the observation section explicitly rather than degrading to an
empty dataset, because an empty dataset would draw every observable harness as a
zero.

Engine availability and stored-data availability are independent. If the
engine stops after a compatible revision is committed, Web and `--stored` CLI
reads continue; fresh and usage-domain mutating actions are disabled or fail
explicitly. Web-owned Skills reads/mutations remain independent. A live
protocol/target mismatch fails closed and is never raced by a foreground writer.

### Supervision and build outputs

`bun run dev` supervises persistent engine and web tasks. UI HMR does not
restart the engine or trigger collection, publication, migration, or
checkpointing. `bun run start` supervises the production engine and built web
server, forwards signals, reports the first child failure, and reaps both
process trees. `bun run start:web-only` is an explicit diagnostic mode that
reads an existing store and never starts an engine.

SvelteKit check, development, and production phases use separate
`.svelte-kit/{check,dev,build}` trees. The Bun adapter writes the production
server to `.output-build/sveltekit`. A narrow production-build lock prevents
concurrent builders; production cleanup never targets active development
output.

Demo runs web alone with committed synthetic data. Its import boundary rejects
production store readers, control clients, engine modules, local history, and
mutations.

### SQLite backup and recovery

Never copy the database file or its `-wal`/`-shm` siblings by hand while an
engine may have an active WAL. A store backup (ADR 0094) is a consistent,
owner-only SQLite copy written by `VACUUM INTO` with a manifest beside it, and
there are two supported ways to get one:

- **On demand:** `bun --no-env-file apps/usage-engine/src/main.ts backup --to
  <directory>`, whether the engine runs or is stopped. It opens the store
  read-only at any schema version and never takes the writer lease.
- **Before every migration:** when the writer open finds migration work on an
  existing store, the engine copies the store as it was into
  `<store dir>/backups/pre-migration/` before it commits the migration. A
  snapshot that fails stops the migration (`migration-failure`). Snapshots are
  never deleted by code.

Web and CLI have no backup path, and must never migrate, checkpoint, retain,
repair, or back up the live database through a write-capable connection.

The database backup does not include machine/config files; back those up
separately when desired. Writer locks, rendezvous, inbox files, logs, and other
engine runtime state are not backup payload.

SQLite recovery/retention removes abandoned incomplete served revisions inside
the database. Separately, startup filesystem scavenging removes only verified
ai-usage-owned legacy temporary artifacts under the expected temporary root. It
checks exact prefixes, UID, regular-file/directory identity, symlinks, age, and
live owners; suspicious entries are preserved and reported with counts and byte
totals only.

## Package ownership

### `@ai-usage/effect-runtime`

Owns domain-free schema-v2 wide-event contracts, boundary/hop measurement,
sanitize-on-emit, capture/no-op sinks, and Node console/NDJSON delivery with
private permissions, bounded locking, rotation, retention, and diagnostics. It
imports no other `@ai-usage/*` package.

Application adapters own boundary names, annotation allowlists, tagged-error
policies, process-resource configuration, and semantic terminal projectors.
Historical schema-v1 files remain valid append-only records and are not
rewritten to add schema-v2 resource fields.

Source, enrichment, publication, migration, retention, and engine-command
boundaries use surface `engine`; Web keeps HTTP/SSR/direct-read boundaries on
`web`; CLI keeps command/render events file-only. Event state is scoped per real
execution even when bounded workers are long-lived.

### `@ai-usage/report-core`

Owns pure domain data and deterministic calculations: usage rows, provenance,
pricing, analytics, project grouping, report/query contracts, provider status
and quota contracts, session detail/VCS contracts, portable snapshots, merge
bundles, and serialization. It reads no filesystem, SQLite database, host
identity, process environment, browser global, or app runtime state: callers
pass host facts in, such as the platform and host name a snapshot records. It
may hash, manipulate paths as strings, generate identifiers, default a clock
that callers can pass, and default the report time zone to the host's
(`systemReportTimeZone`). A Biome override in `biome.json` guards these
properties against an accidental host read: it rejects host modules and denies
host, network, worker and browser globals. It is a deny list, not a proof: what
it does not name passes lint and is kept out by review
([public package interfaces](public-package-interfaces.md#ai-usagereport-core)
says which command reports what).

### `@ai-usage/mcp-adapter`

Owns the harness-neutral MCP protocol edge, strict runtime input schemas,
bounded serialization, tool annotations, cancellation, stable error
sanitization, retrieved-data labeling, and safe registration helpers. It
registers the read tools (`work.context`, `delegation.status`,
`delegation.list`) and the delegation command tools (`delegation.qualify`,
`delegation.start`, `delegation.cancel`, `delegation.evaluate`) behind
adapter-owned ports, with annotations that state their real effects, and
imports no storage adapter, engine client or report-core module (ADR 0077).
Harness configuration reuses identity-checked Skills projection locking and
refuses unmanaged same-name entries ([Local MCP server](mcp.md)).

### `@ai-usage/local-machine`

Owns collector-independent local-machine primitives:

- hardened bounded/no-follow history and private-file reads;
- exact on-demand Claude, Codex, and OpenCode session analysis;
- shared pure harness fact parsers, paths, text, local Git, labels, and metric
  validation;
- serialized machine/config transactions and the field-scoped Skills config
  seam;
- deterministic synthetic test homes and memory storage.

It does not collect reports, cache Codex rollout data, import usage rows, open
the usage store, schedule work, or depend on collectors/runtime/apps. Exact
detail readers are read-only and bypass collector caches.

Local history access enforces explicit byte/file/depth budgets, no-follow
regular-file checks, strict UTF-8 decoding, and WAL-coherent SQLite reads.
Codex rollouts that Codex compressed in place (`.jsonl.zst`) and rollouts
under `archived_sessions` are read by the same line reader with the same file
hardening and per-line bound, but an archive is decompressed whole, so its
declared size is refused above a dedicated 256 MiB archive budget before
anything is decoded. A plain rollout wins over its archive, a rollout that
moved after the listing is followed to its new form, and a corrupt archive or
an unlistable `archived_sessions` is a reported per-file or per-directory
failure, not a source failure (ADR 0047).
Usage-bearing runtime values are finite and non-negative before aggregation.
ai-usage-owned private state is owner-only; harness-owned files are never
chmodded or otherwise normalized by a reader.

Machine and config writes take an exclusive `<file>.lock` beside the file and
wait at most 15 s for it. A lock is stale when its owner process on this host
has exited or when it is at least a minute old. A writer removes a stale lock
only after re-checking that it is still the lock it judged stale, which
narrows, but does not close, the race between two writers reclaiming the same
lock. Right before its atomic write, a writer checks by owner id that it still
holds the lock; otherwise the write fails (`ConfigLockLostError`)
(`machine-config.ts`, `withConfigFileLock`).

Local executables run for reads (`git`, `gh`) go through `bounded-process.ts`:
a deadline and an output ceiling enforced with SIGKILL and, once the process
has exited, at most 1 s without output and 5 s in all for its pipes to close;
past that the call fails as `stdio-held`, unless it had already been aborted,
timed out or passed its output ceiling, which is reported instead.

### `@ai-usage/local-collectors`

Owns collection-only adapters for Claude, Codex, OpenCode, Cursor, Cursor CSV,
Codex and experimental Claude/OpenCode quota batches, RTK savings, and local
Work facts. It may use collector-private caches and the neutral fact parsers
from `local-machine`, but it does not own machine configuration, report
assembly, usage-store access, scheduling, commands, or output rendering.
Production apps never import it; only `usage-engine-runtime` composes it.

Claude, Codex, and OpenCode collection plus exact detail share one semantic
facts/parser owner per harness rather than competing interpretations, and for
Claude and Codex one reading module in `local-machine` also owns file
selection (which copy of a session counts), per-file budgets and side inputs
(Claude sidecars, the Codex state database), and for Codex also usage
ownership, so the detail compares with the collected row instead of a second
reader. Claude's
recorded turn activity remains distinct from the full Session span, and effort
remains unavailable. OpenCode report/detail attribution, parent kinds, turns,
tools, costs, and intervals come from the same facts implementation.

A Claude transcript or Codex rollout that cannot be read costs itself, not the
source: the pass reports it in one counted warning, withholds the Sessions
that file may hold, and reads it again on the next pass (ADR 0095, ADR 0047).

### `@ai-usage/report-data`

Owns stored-only and pure report assembly:

- complete compatibility payloads and stored publication captures from an
  explicit database path, config, and machine;
- bounded revision-keyed support/focused/Session query validation;
- read-only provider-quota history projection;
- pure multi-machine snapshot merge/project-source assembly.

It depends on report-core and `usage-store/reader`, not collectors, the engine
runtime, or `usage-store/writer`. It exposes no one-shot collection, scheduler,
source adapter, artifact runner, or filesystem lease.

### `@ai-usage/usage-store`

Owns the durable SQLite schema and explicitly separate exports:

- `./reader`: existing-store compatibility and bounded query-only reads, plus
  the parent-directory sync the engine lock runs on the store directory it
  creates (`syncParentsOfCreatedDirectories`, an fsync of existing directories,
  no store write);
- `./performance-testing`: benchmark-only, server-only Session query
  instrumentation. It is inert unless `AI_USAGE_PERF=1`, may be imported only
  by the Web server hook (plus repository benchmark tooling), and is never a
  browser or general production API;
- `./writer`: migrations, normalized imports, enrichment, merge mutations,
  checkpoints, atomic served-revision publication, recovery, and retention;
- `./testing`: mixed temporary-store fixtures for tests only.

There is no mixed root export. Production writer calls are owned by
`usage-engine-runtime` and its deep `usage-merge` dependency; the runtime itself
is composed only by `apps/usage-engine`.

Served revision content is immutable once complete: support JSON,
revision-keyed report rows, Session query columns, and private source authority
are never rewritten. Unchanged publication may renew current metadata/expiry
without rematerializing that content. Publication validates the complete
projection and semantic/config fingerprints before atomically changing the
current pointer. Retention always preserves current, tolerates WAL readers,
bounds retained work, and removes abandoned incomplete revisions.

The store distinguishes `local-observed` authority from `portable-opaque`
authority. Every local/peer/preview/confirm preparation splits validated
portable RTK values into a hash-recomputed base row plus a separate
`rtk.savings` contribution in the same transaction. A bounded, versioned,
opaque, stateless `confirmationToken` binds the canonical merge bundle and
relevant logical store state. First preview may initialize an empty
current-schema private store; preview of an existing store may migrate it, but
preview never imports rows or advances semantic generation. A document or
logical-state change returns `preview-stale` and requires another preview.
Generation advances only when the active semantic report projection changes;
observation timestamps and identical imports do not invalidate captures.

### `@ai-usage/usage-merge`

Owns the manual merge bundle parser, byte digest, preview/confirmation workflow,
bounded warning projection, and store-error mapping. Engine-runtime owns file
and command adaptation and must not duplicate these semantics. Only
engine-runtime may import this writer-capable package.

### `@ai-usage/usage-engine-control`

Owns strict protocol contracts, client, completion tracking, private rendezvous
parsing, and in-memory test adapters. Its Node handoff seam stages bounded
bytes, fsyncs owner-only/no-follow inbox files, returns opaque IDs, and cleans
them; the engine independently revalidates/consumes the file and owns document
semantics. The control protocol is version 5; ADR 0084 removed the
`replication-status` command. The package imports no
runtime, data, collector, store, or app package. Its contracts are operational
only and enforce fixed byte/count/time/path budgets.

### `@ai-usage/usage-engine-runtime`

Owns the deep write-side application service: source state and cadence,
adapters, quota refresh, enrichment, source-policy/config mutations, transfer
workflows, publication, recovery, and sanitized engine events. It may import
collectors, report-data assembly, `usage-store/writer`, and control contracts,
but no app. Only `apps/usage-engine` may compose its live implementation.

### `@ai-usage/skills`

Owns Skills contracts, scans, diagnostics, source repository state, target
observation, and identity-checked projection workflows. Skills inventory is
local-machine scoped and independent from served report revisions. The web
Skills route is the intentional non-usage-domain filesystem control plane.

Portable source-repository state is JSON data, never executable TypeScript.
Projection plans capture a non-symlink target's canonical/device/inode identity
and revalidate it under a cross-process lock. Target creation walks and
validates every component instead of recursively creating an unobserved tree.
Reconciliation takes the source-state lock before any target projection lock
and revalidates the current enabled intent before mutation, so a concurrently
superseded create, repair, or unlink plan becomes a no-op. No projection path
acquires those locks in the opposite order.
Portable Node APIs narrow common races but do not claim complete protection
from a hostile same-UID actor inside every syscall window.

Skills inventory is local-machine scoped. Imported rows, snapshots, and
non-local machine IDs never decide what to scan. Discovery uses explicit config
plus one focused query of locally observed project paths; broad root scans are
opt-in and no personal directory convention becomes a default. User Skills
config shares `~/.config/ai-usage/config.json`; portable source state lives in
the configured source repository.

### `apps/cli`

Owns argument parsing, terminal/CSV/JSON/payload rendering, bounded portable
files, and CLI diagnostics. Stored reads use the SQLite
reader without an engine. Fresh or mutating operations use one engine client or
one bounded foreground engine, then read the committed revision. The CLI never
imports collectors, engine-runtime, or `usage-store/writer`. The retired
`analyses`, `memory search`, and `replication status` commands have no CLI
entry point.

`quota` refreshes through `collect-fresh-quota` on the engine seam, then reads
the newest stored observation per provider; `quota --stored` and
`quota --history` read stored observations only and start no engine.
`quota --json` prints that newest-observation read as a `ProviderStatusDataset`
with freshness applied by the CLI, and `quota --stored --json` is the
supported seam for desktop and status-bar consumers
([ADR 0045](adr/0045-desktop-quota-feed-through-the-cli.md)). The latest-heads
read every reader shares omits a superseded unscoped head: an unscoped head
of a provider and machine whose scoped head was confirmed at or after it
([ADR 0085](adr/0085-superseded-unscoped-quota-heads.md)); history reads keep
every stream.

Portable snapshot/output files remain explicit CLI writes performed after
bounded reads. CLI wide-event delivery is file-only: it never writes event or
sink diagnostics to stdout/stderr and drains its scoped appender before an
explicit exit so structured output and warning order remain unchanged.

### `apps/mcp`

Owns the local stdio process and explicit registration command
([Local MCP server](mcp.md)). It composes `@ai-usage/mcp-adapter` with ports
that read the usage store only through read-only `query_only` connections
(`work.context`, delegation status and lists) and send delegation commands to a
running engine located from the AI Usage installation (never from the caller's
working directory). It never writes a database, never starts an engine and
never spawns a worker. Failure to reach the store or the engine is explicit;
the process does not change modes.

### `apps/web`

Owns SvelteKit SSR/UI, browser Query composition, the explicit oRPC
endpoint at `apps/web/src/routes/rpc/[...rest]/+server.ts`, source-control SSE
routes, manual-transfer file leaves, `/sync`, web read observability, and the
unrelated `/skills` route. Report queries use the read-only server facades over
`usage-store/reader`; commands use `usage-engine-control`. Web never imports
collectors, engine-runtime, source adapters, or `usage-store/writer`. The
`/memory` and `/projects` destinations and the Sources replication panel were
removed by ADR 0084; the left rail has nine destinations.

The SSR support bootstrap shares a 512 KiB budget across filter options,
provider representative rows/statuses, and warnings. It returns exact omission
counts and the UI identifies truncation; row-derived Overview, Breakdown, and
Session destination queries remain independent from those omissions.

One root document-scoped TanStack Svelte Query client is the sole browser owner
of remote results, freshness, request and mutation status, errors,
cancellation, retained data, invalidation, hydration, and bounded collection.
The shared contract-first oRPC client transports typed calls and exposes one
generated Svelte Query utility tree; it does not decide visibility or
freshness. Client-visible modules must not import `*.server.*`.

Each procedure is declared once in `@ai-usage/web-contract` through
`rpcProcedure` (method, transport, size classes, error families, demo policy);
the request policy, its path table, the demo set and the browser's GET table
are derived from those declarations (ADR 0076). Server loads acquire through an
in-process router client (`createInProcessWebRpcClient`) with the dependencies
`/rpc` builds for the document request, so SSR makes no HTTP subrequest and no
code manufactures trust headers. That client refuses mutations: a document load
only reads.

The Skills shell derives one immutable `SkillsPresentationProjection` from the
accepted inventory, Project, selection, and observation Query values. Workspace,
global, health, matrix, and observation renderers consume that projection rather
than rebuilding cross-surface joins. One shell-lived management-operation
episode owns the Query mutation observer, contract dispatch, snapshot
publication, dependent invalidation, pending state, reconcile plan, and scoped
outcome notice. Configuration drafts remain local presentation state; neither
module introduces another server-state cache.

Current report aliases and finite reads use named 30-second SWR policies.
Exact report and Session keys include the immutable revision and canonical
request fingerprint, remain fresh indefinitely, and are never swept by
publication invalidation. The composite report-destination Query publishes one
validated descriptor plus Overview and optional Breakdown or complete requested
Session window atomically. Its single typed expiry recovery refreshes the
bootstrap once. Failed background work retains the last complete Query value.

Initial document loads create an isolated request Query client, await bounded
Report, Skills, Sync, and quota data where useful, dehydrate the same keys, and
clear the request cache. SPA route loads return empty hydration deltas rather
than prefetching business data. The persistent browser client therefore serves
fresh tab revisits immediately and revalidates stale entries in the background.
Search, filter, range, sort, and report destination changes stay client-side and
request no route data.

Session paging rows and cursors remain in exact Query page data. Components own
only requested depth, expansion, selection, focus, URL intent, and
virtualization. The source EventSource retains one explicit connection and
writes its latest bounded snapshot into Query. A completed publication cycle
invalidates the current report aliases and the skill-observation identity, and
nothing else; the aliases are included because a renewal rewrites the served
revision's `publishedAt` and `expiresAt`, which the manifest carries.

On-demand Session Analysis first resolves a private `local-observed` anchor
from the exact served revision, validates its local machine identity, and only
then invokes a neutral `local-machine` exact reader. Portable rows remain
opaque even if identifiers match. Browser Session requests carry only revision
and row identity, never machine/session/repository/remote/branch/path authority;
paths and prompts are neither anchor fields nor comparison inputs. Provider
stderr and resolved URLs are never persisted. Explicit CLI operator-file
commands may carry paths, which the engine canonicalizes and validates under
fixed budgets.

### `@ai-usage/design-system`

Owns reusable Panda/Svelte primitives, report style slots, and generated Panda
consumer exports. Its tested Svelte component surface is exported through
`@ai-usage/design-system/svelte`. See
[generated tooling ownership](generated-tooling-ownership.md).

## Wide-event observability

Each real boundary emits one exhaustive bounded schema-v2 record. Its resource
identifies one process lifetime (`instanceId`), runtime mode, ai-usage version,
and `engine`/`web`/`cli` surface. Trace and span IDs remain scoped to that
boundary. Source-to-publication causality uses monotonic domain generations:
`previousPublishedGeneration < publicationDataGeneration <= dataTarget`
identifies source changes consumed by one coalesced publication without
inventing a cross-boundary trace.

NDJSON and JSON console output remain one object per physical line. Pretty TTY
output is an application-owned projector: success routes to info,
degraded/interrupted/timed-out to warn, and failure to error. `LOG_LEVEL`
filters only console presentation; debug expands the complete bounded hop tree,
annotations, and resource. Engine/Web delivery warnings use fixed,
rate-limited kinds and direct console writes so they never recurse into the
file sink. CLI event delivery and loss summaries remain file-only/silent.

A failure's cause reaches the record only as the error slot's closed
vocabulary (ADR 0014, 2026-12-05 amendment): `tag` is a key of the
application's failure-cause table (`engineFailureCauseRules` in
`usage-engine-runtime/src/runtime-errors.ts`, `webFailureCauseRules` in
`apps/web/src/server/web-read-observability.server.ts`), `code` is a reason
read from the field the rule names (or a Node errno or SQLite code of the own
cause), and `operation` names the step. A class without a row is recorded as
`unclassified`; a message, path or SQL text never is. `engine.command` events
carry `commandId`, publication events carry row and byte counts with their
deltas, and Web adds one `web.rpc` event per procedure call (`caller` is
`http` or `in-process`) and `web.unexpected-error` for server errors
SvelteKit reports as unknown and for an `/rpc` request that fails before any
procedure runs (route `/rpc/[...rest]`, for example its router dependencies
could not be created). The report, session, sync and delegation procedures
attach the failure they caught as the declared error's server-only `cause`,
which the `web.rpc` event projects; the answer never carries it.

Scheduler investigations group `source.run` by bounded source ID/trigger and
compare queue delay with boundary/source execution duration. The 2026-07-22
audit observed queue delay on 147 records; 40 exceeded one second, the maximum
was 5,054 ms. Those aggregate values intentionally
omit event IDs, revisions, fingerprints, paths, and payload data. They motivate
a separate scheduler performance plan and do not change worker count,
admission, cadence, dependencies, or publication ordering here.

### Reading the logs

Records are one JSON object per line in `logs/wide-events-*.ndjson` (or under
`$AI_USAGE_LOG_DIR`). Every unit of work that did not succeed, with its cause
and source:

```sh
jq -c 'select(.outcome != "success") | {emittedAt, boundary, outcome, error, sourceId: .annotations.sourceId, failureKind: .annotations.failureKind}' logs/wide-events-*.ndjson
```

Each engine command, correlated by the `commandId` its client chose:

```sh
jq -c 'select(.boundary == "engine.command") | {emittedAt, commandId: .annotations.commandId, command: .annotations.command, outcome, error}' logs/wide-events-*.ndjson
```

Each publication and how much its row count moved (`null` when no previous
complete revision existed):

```sh
jq -c 'select(.boundary == "publication") | {emittedAt, revision: .annotations.revision, rowCount: .annotations.rowCount, rowCountDelta: .annotations.rowCountDelta}' logs/wide-events-*.ndjson
```

## Preserved domain invariants

- Stable sources are `claude.sessions`, `codex.sessions`,
  `opencode.sessions`, `cursor.sessions`, `codex.usage-limits`, and `rtk.savings`.
  `claude.usage-limits` is a
  default-enabled experimental source whose upstream API may change, and
  `opencode.usage-limits` is another on the same terms: it runs
  `opencode api --standalone experimental.usage.limits` and needs OpenCode
  2.2.0 or later.
  `executors.capabilities` is a default-enabled source that runs
  harness CLI metadata commands every fifteen minutes and never changes the
  served report.
  `checkouts.status` and `github.pull-requests` (ADR 0051) are two further
  default-enabled producers that read known checkouts and explicitly linked
  pull requests for the Work view; their facts stay outside the served
  revision and never mark the report dirty.
  `claude.desktop-sessions` is a ninth, default-enabled enrichment that reads
  the Claude Desktop session registry into its own tables outside the served
  revision (ADR 0050); its runs never wake a publication.
- Sparse source-policy overrides are read only from user-home config. Repository
  config cannot authorize background work or provider communication.
- Policy, availability, lifecycle, outcome, and progress are independent.
  Disablement, missing input, empty output, failure, redetection, and restart do
  not delete prior contributions.
- The queue is finite, one worker remains the default, cadence is
  completion-relative, RTK waits for session producers, picked jobs own
  cancellation, and publication has one owner. Monotonic request/data
  generations preserve demand that arrives while publication is running.
- Pure source-control transitions own admission, detection, policy, source
  completion, RTK, and publication generations; the Effect runtime applies
  decisions atomically. Queue deduplication remains separate from monotonic
  demand, so a request arriving during publication produces a successor attempt.
- Cancellation is checked before every later durable phase. Disabling a source
  after its job is picked does not abort that picked run. Runtime queue/lifecycle
  state is ephemeral; contributions, policy, checkpoints, and semantic
  generation are durable. There is no source-delete command.
- Source/status/SSE events are strictly decoded, bounded, and sanitized. They
  contain no paths, prompts, rows, credentials, provider payloads, or tokens.
- Browser snapshot replacement requires the complete source catalogue
  (`collectionSourceIds` in `packages/report-core/src/source-control.ts`), each
  source exactly once, canonical labels/cadences, consistent
  policy/availability/lifecycle/outcome/generation axes, and explicit
  operational bounds before accepting state.
- Publication uses a canonical semantic capture fingerprint that excludes only
  observation time. An unchanged forced capture retains/renews current and
  skips Session rematerialization.
- Skill observations carry their tier and harness through every derived count.
  An unobservable harness is `not-observable`, never `0`, and an observation
  that resolves to no inventory entry is retained and labelled rather than
  dropped (ADR 0022). Skill argument text is never persisted.
- Portable snapshot and merge-bundle rows carry credential-free display facts
  with `portable-opaque` authority. They never authorize local filesystem or
  provider access.
- Session VCS facts remain bounded and path/credential-free. Provider resolution
  is explicit, ephemeral, fixed-argv/no-shell, timeout/output-bounded, and not a
  collection or publication step.
- Portable schema-v3 snapshots/bundles preserve Session VCS display facts while
  changing authority to `portable-opaque`; v1/v2 readers migrate with VCS
  absent. VCS changes semantic content hashes but not `sessionRowIdentity`.
  Provider resolution additionally requires strict GitHub URL validation and
  capped output; stderr and resolved URLs are never persisted or exported.
- Production listeners bind only to numeric loopback. Multi-machine
  transfer remains explicit files copied out of band; there is no peer discovery
  or LAN transport.
- Web pages carry a nonce Content-Security-Policy (scripts need the nonce,
  nothing loads from another origin), and every response that passes through
  `handle` carries `nosniff` and `referrer-policy: same-origin`; static assets
  and SvelteKit's form-CSRF refusal are served before `handle`
  ([ADR 0101](adr/0101-web-responses-nonce-csp-and-baseline-headers.md)).

## Guardrails

- Cross-package imports use only exports documented in
  [public package interfaces](public-package-interfaces.md).
- Relative workspace imports and private `@ai-usage/*/src/**` imports are
  forbidden.
- Boundary tooling checks direct imports and the production dependency closure
  of Web and CLI. It rejects collector, writer, and runtime side doors.
- Sole-writer searches must find `usage-store/writer` only behind
  `usage-engine-runtime` and its one app composition root.
- `bun run lint` runs Biome restricted-import rules plus workspace-path,
  public-export, and package-boundary checks.
