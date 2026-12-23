# Plan 163 · Move the backend to Rust and serve a static Svelte app

**In progress · Planned 15 December 2026 · Port started 23 December 2026** ([status](README.md#december-15-rust-backend-migration))

[Verification harness](163/verification.md) · [Coverage and migration map](163/coverage.md) · [Plan index](README.md)

## Decision and first milestone

Ship one local application for one operator. Keep quota collection and local
history current while the browser is closed. Make memory use predictable as
history grows. Preserve the meaning of the existing reports and the ability
to inspect missing evidence. The first page may take an additional request.
A faster first paint does not justify maintaining a second rendering path.

Build Rust implementations of the engine, store, reporting, HTTP API, CLI and
MCP server. Deliver Svelte as static assets. Generate the web client and its
runtime validators through OpenAPI. Keep the existing SQLite format during
the port. Build in small, independently verifiable packets and switch the
installed product once. No Bun proxy, paired production writers, per-request
fallback or transitional product that must be supported later.

**The first implementation milestone ends with a working verification
harness against the integrated TypeScript reference.** Prove that it detects
deliberate faults before writing a production Rust adapter. See
[H0 through H6](163/verification.md#delivery-packets). A separate decision
starts the port. Planning confers no authority to run either campaign, change
the daily installation, contact providers, use operator data or merge work.

## Establish the reference

The planning inputs are [main at 2bd48924](https://github.com/nalpri/ai-usage/commit/2bd48924a8ba4b3d1c09603ae114dffc4c469704)
and the [Quotas change at bb1fe28a](https://github.com/nalpri/ai-usage/tree/bb1fe28aa0703dba5076eb1eeaafcfc130725600).
The deliverable includes [#250](https://github.com/nalpri/ai-usage/pull/250).
Use the actual main commit containing the integrated change for H0. Verify
the merge on the forge and inspect the resulting tree, including conflict
resolutions. A squash can have a different commit ID. Record the full SHA
and the version that last wrote the daily store separately.

At these two revisions the web contract has 49 and 50 oRPC procedures
respectively. The Quotas branch adds a page and a quota announcements read.
Meanwhile main changed request validation, report projections, calendar
semantics, history ingestion and backup handling. Reconcile
[plan 161](161-solid-history-collection-reports-and-storage.md) and
[plan 162](162-report-maintenance.md). Recompute coverage from declarations
and real calls. Neither planning input alone defines expected behavior.

Use [domain vocabulary](../CONTEXT.md), the [current architecture](../docs/architecture.md)
and [store upgrade guide](../docs/local-store-upgrade.md) when a test
disagrees with a prose summary. In this plan a *verification harness* runs
migration tests. A *harness* in the product still means an installed coding
tool. One harness can contribute several independently scheduled sources.

## Why this scope

Preliminary local experiments on the Quotas branch used synthetic data.
They motivate the order of the work. They are unsuitable as acceptance
results for the integrated version.

| Workload | Observation | Consequence |
| --- | --- | --- |
| Publish 16,000 sessions, three fresh processes per variant | Median peak RSS was 642 MiB for Bun 1.4.5 source with Effect 4.0.5 and 425 MiB for a Bun 1.5 canary AOT executable. With Effect 4.2.1 the respective figures were 606 and 449 MiB. | Benchmark the entire publication path, including an unchanged reopen. An Effect upgrade or packaging change alone left a large peak. |
| Serve the same store with sources disabled | One short sample at 15 seconds showed 154 MiB for stable source and 105 MiB for AOT with Effect 4.0.5. | Measure steady state, heap retention, startup and child processes separately over a long run. |
| Insert and reread 50 synthetic quota readings without publication | AOT with Effect 4.0.5 peaked at a median 41.8 MiB. | Isolate quota work from Session publication. Test the absence of an implicit rebuild. |
| Validate and aggregate 160,000 simplified JSON records | The Rust release prototype peaked at 2.1 MiB. It exercised no SQLite, provider or report path. | Compare equal work before committing to the remaining port. |

The AOT experiment allowed loading code from disk for the repository
configuration. These observations do not imply a native backend will meet
the budgets. Preserve an executable Bun reference at the pinned revision
for differential tests. Canary and alternate Effect builds are optional
research controls and never part of the production dependency chain.

## Target boundaries

```text
Local histories and installed provider clients
                        |
                        v
                 Rust usage engine  --------->  SQLite, WAL
                        ^                       sole writer above
                        | private control              |
                        |                              | read only
                +-------+------------------------------+-------+
                |                      |                       |
             Rust CLI               Rust MCP             Rust web API
                |                      |                       |
         GNOME and scripts           stdio             same-origin HTTP
                                                               |
                                                Static Svelte + TanStack Query
```

The resident service owns the schedule and the writer lease. The web
process can start on demand and stop independently. A stored read remains
available when the engine is down. CLI, MCP and web use one Rust reader
library with query-only connections. They send engine mutations through
authenticated private control. API handlers never acquire a second writer.
The public web schema does not expose control credentials or raw SQL.

Keep one Git repository and two workspaces. Bun owns the web, design system,
code generation and test utilities. Cargo owns the native binaries and
libraries. Pin both toolchains and lockfiles. Give one root verification
entry point responsibility for ordering builds and checking both ecosystems.
Do not require a separate package orchestrator.

| Proposed ownership | Allowed dependencies and responsibilities |
| --- | --- |
| Domain library | IDs, time ranges, counters, pricing, provenance, coverage, report semantics and errors. Pure calculations take explicit inputs. |
| Source adapters | Bounded local readers, provider process adapters and normalization. Return evidence, warnings and checkpoints. No implicit publication. |
| Store | Versioned SQL, historical decoders, typed queries, projections, writer transactions and backup. Expose read and write capabilities separately. |
| Application services | Collection, reporting, merge, Work, Skills and configuration workflows. Accept only the ports each operation needs. |
| Engine executable | Writer construction, scheduler, publication, private commands, readiness, shutdown, diagnostics and backup modes. |
| API executable | Read services, control client, privileged file operations within policy, HTTP transport, static assets and event streams. |
| CLI and MCP executables | Arguments or stdio, application services, control client and protocol-specific errors. No browser server dependency. |
| Web | Svelte 5, routing, TanStack Query, view models, chart geometry, keyboard behavior and accessibility. No store, provider SDK or hand-copied wire model. |

Start with modules and a small set of crates matching real dependency
boundaries. Check the dependency graph in CI, including feature combinations.
Keep writer construction private to the engine build. Restrict generated
code to a documented boundary. Record the owner of every surviving package
and remove obsolete exports, scripts and CI tasks with their replacements.

### Rust and SQL choices to prove

Evaluate a small stack first. Candidates are Serde for wire data, Tokio and
Axum for local HTTP, a Rust OpenAPI producer such as utoipa, and SQLx with
SQLite. These are candidates for an approved dependency set. This plan adds
none. Record versions, feature flags, build inputs, footprint and reasons for
the selection. Obtain approval before adding dependencies.

Keep SQL migrations in the Rust store package and generate the database
for static query checks from migrations in an empty temporary directory.
If SQLx is selected, check offline metadata against that schema and the
pinned toolchain. Exercise dynamic queries, nullability, columns missing on
older stores, query plans, row limits and transaction behavior on disk.
A typed row alone cannot prove compatibility. Preserve historical migration
markers independently of the migration tool's own bookkeeping. Avoid adding
a parallel migration ledger to the daily database.

Compile with warnings denied in owned Rust code, require formatting and
Clippy, check exhaustive enums, forbid unsafe code in owned crates unless
separately justified, and surface typed errors at each boundary. No unchecked
unwraps on environmental input. Check strict TypeScript and Svelte types,
exhaustive handling, validation before cache writes and the current coverage
and client bundle budgets. Keep third-party and generated exceptions narrow
and independently reviewed.

### Public API and static web

1. Own request, success and error DTOs in Rust. Keep database and internal
   domain types private. Emit one versioned OpenAPI description with stable
   operation IDs, error codes, bounds, formats, content types and documented
   stream and file behavior. Record the selected dialect and supported subset.
2. Generate TypeScript types, fetch bindings and runtime decoders from that
   artifact in a clean build. Reject an unsupported schema construct during
   generation. Prove regeneration byte stability, compatibility against the
   approved schema and a typed failure on an incompatible client. Follow
   [generated output ownership](../docs/generated-tooling-ownership.md).
3. Preserve operation-specific size limits, demo eligibility, trust and CSRF
   policy. Keep numeric loopback binding, host and origin validation, Fetch
   Metadata checks, response headers and a CSP compatible with the static
   build. Keep the current local trust model explicit. A user on the same
   machine may reach the listener. Test browser and private control
   protections independently.
4. Replace server loads with route-aware client queries. Preserve request
   fingerprints, exact revisions, cancellation, deduplication, stale data and
   coordinated expiry recovery. Keep the last complete screen on refresh.
   Fail optional decorations independently. Serve deep links through the
   app shell only for document routes. Unknown APIs and missing assets keep
   their real errors.
5. Keep shared report semantics in Rust. Leave presentation-only calculations
   in TypeScript. For Quotas, pin the classification, filtering, forecast and
   chart outputs before moving any calculation. A shared business rule gets
   one production owner. Exercise the generated client against the running
   Rust API before converting the remaining screens.

### Resident collection

Keep the [source catalogue](../packages/report-core/src/source-control.ts)
as the initial specification. Preserve detection, policy, last outcome,
current activity and publication state separately. The existing catalogue
already sets a five-minute quota cadence. A periodic CLI invocation has a
different lifetime from a running scheduler.

- Start with one heavy job at a time. Stream bounded batches per collection
  source. Set budgets for bytes, rows, elapsed time, memory, queue length
  and child output. Commit progress only with its observations. Requeue a
  continuation fairly and check due quota work between batches. Instrument
  the longest non-yielding step, including SQL and publication.
- Protect pending quota deadlines from long scans, enrichment and report
  construction. Bound provider calls, terminate and reap stuck children,
  join duplicate demand and let an individual waiter cancel independently.
  A failing provider has its own backoff and diagnostics. Preserve the
  scheduler's ordering dependencies, including RTK and Work inputs.
- Coalesce changes by generation. Publish only when report inputs require
  it. A quota-only tick, a stored panel read or a Work status change must
  cause zero full report builds. An unchanged scan may renew freshness.
  Measure startup on an already valid store as a separate path.
- Separate a monotonic scheduling clock from wall-clock observation dates.
  On resume reassess deadlines and request one fresh reading per eligible
  source. Backfill recoverable local records by checkpoint. Keep unobserved
  provider intervals unknown. Never bridge them with fabricated samples.
- Record scheduled, started, completed, observed and confirmed times plus
  a bounded reason for a miss. Distinguish suspension, service stopped,
  paused, absent input, authentication required, unavailable provider,
  time budget and write failure. Preserve existing source controls. Tune
  optional polling only after measuring its cost.

## Delivery sequence

Each row names prerequisites, the scope that owns the change and a release
condition. Record packet status in the [plan index](README.md) when execution
starts. Keep precise evidence per commit in the verification register.
A green packet authorizes only the next work allowed by the campaign mandate.

| Packet | Requires | Owner and work | Exit evidence |
| --- | --- | --- | --- |
| H0–H6 | Integrated #250 and harness mandate | Independent verification, synthetic environments, comparison, fault injection, coverage and resume | Reference reproduces, wrong answers fail for the right reasons, independent runner can resume. Stop for the harness handoff. |
| A | H6 and port mandate | Architecture owner updates current project instructions, dependency checks and build ownership for the candidate. Approve dependencies, budgets and compatibility policy. | Existing production checks still guard the reference. Candidate rules detect forbidden dependencies. No release path selected by accident. |
| B1 | A | Provider owner proves live quota acquisition from Rust for each required source, with deterministic substitutes in CI. | Supported interface, field coverage, availability when idle, cancellation and memory recorded per source. Unverified access remains explicit. |
| B2 | A | Configuration owner replaces executable installation configuration with validated data and proves conversion. | Effective values, field ownership, relative paths and precedence match for all supported fixtures. Nonconvertible logic fails visibly. |
| B3 | A | Store owner opens historical synthetic databases read-only, then proves writer lease, transactions, migrations and backup on separate disposable copies. | Compatibility matrix and interruption tests pass. No schema redesign. |
| B4 | A | API owner proves one operation end to end, including an error, a discriminated union and a paged result. | Stable OpenAPI, generated types and decoders, real HTTP, negative compiler cases and compatibility checks. |
| Q | B1–B4 for the tested sources | Engine, CLI, web and API owners deliver the first vertical slice on the isolated candidate. | Quota scenario below passes with no legacy runtime dependency and no report publication. |
| P | Q | Report owner delivers a large incremental Session source through storage, publication, pagination, filtering and refresh under concurrent quota demand. | Same observable facts, bounded memory and fair scheduling on both scales. Decide whether to proceed with broad porting. |
| C1 | P | Collection owner ports remaining histories, enrichment, analysis, source control and provenance. | All source families and replay, deletion, partial-read and recovery cases pass. |
| C2 | P | Reporting owner completes projections, costs, campaigns, support, revision queries and portable merge. | Exact totals, attribution, identity, capacity and transfer checks pass. |
| C3 | P | Work owner ports local facts, remote adapters, executor policy, review lifecycle, delegation and MCP. | Every privileged action has refusal and idempotence evidence using fake executors. |
| C4 | P | Skills and configuration owner ports discovery, reconciliation, file operations and concurrent edits. | Filesystem effects, stale-write refusal and demo isolation pass. |
| C5 | P, then corresponding C packets | Client owners convert remaining routes, CLI commands, streams, transfers and errors. | Every surface in the regenerated inventory has an exercised target or an approved disposition. |
| I | C1–C5 | Integrator builds one candidate with all interfaces and retires the TypeScript backend from the shipped dependency graph. | Full scenario matrix, browser and package checks, no missing capability or hidden fallback. |
| R | I | Release owner rehearses packaging, lifecycle, backups, restore, delta recovery and endurance. | Synthetic release dossier complete. Record any separately authorized local or provider checks and outstanding blockers. |
| L | R and explicit release approval | Operator coordinates the one installed switch. | Sole writer, current quotas, working clients and recovery path verified. |

### Resolve feasibility before expanding the port

**Provider access.** The current [Claude adapter](../packages/local-collectors/src/claude-agent-sdk.ts)
calls an experimental JavaScript SDK method. Check for an officially
supported way to obtain the required data through the installed client,
with that client retaining authentication. The [status line](https://code.claude.com/docs/en/statusline)
can provide observations after an API response in a session. A push-only
source cannot on its own establish a fresh idle reading. Compare every
required window, reset, account scope, error and freshness state. Do not
read credentials or make a model request to manufacture activity. If
equivalence needs a JS bridge, reduced coverage or a new provider agreement,
report the decision to the operator. Keep unrelated work moving. An
unproven live source blocks a claim of full parity and the release.

**Configuration.** The [current loader](../packages/local-machine/src/machine-config.ts)
imports [executable TypeScript](../ai-usage.config.ts). Prefer validated JSON
with an editor schema. Preserve home overrides, installation-relative paths,
machine identity, defaults and field-scoped concurrent updates. Support a
one-time export using the approved old installation if needed. Never execute
arbitrary project code in the Rust service. Require a reviewed mapping and
a reversible backup before any real conversion.

**Storage.** Keep the integrated SQLite schema, IDs, canonical byte formats,
hashes, migration keys and forward-only upgrade rules. Verify the lock across
both versions, including distinct state directories pointing at the same
database. Preserve WAL snapshots and the retired store boundary. On the
Quotas planning branch, [reset credits](https://github.com/nalpri/ai-usage/blob/bb1fe28aa0703dba5076eb1eeaafcfc130725600/docs/local-store-upgrade.md#saved-codex-resets)
use a nullable column under schema 5. Exercise both shapes. Unknown balance,
zero credits and later expiry differ. Reading an older row must never delete
or invent evidence.

### The two proofs before broad porting

**Q · Quotas.** Start the resident service with no browser, controlled
provider clients and an existing report. Feed events through real adapters.
Read the saved JSON from a separate CLI process, open the static Quotas URL
directly, change provider, machine and period, exercise forecast and resets,
then stop the web process. Interrupt and resume the engine. Verify stored
reads with the engine down, deduplication after restart, the
[confirmation-time fault](163/verification.md#mandatory-quota-scenario)
and zero full publications. Reproduce provider errors and a slow source.
Record which live cases still need separate permission.

**P · Sessions.** Start at 16,000 synthetic Codex Sessions across 20 projects,
then run at 160,000. Include compressed history, one oversized record, one
split record, duplicates, unknown token counts and a mutable tail. Append
while publishing, keep an older page open, expire that revision, restart,
then reopen unchanged. Compare normalized facts, exact reads, campaign
membership, costs, round trips and resource measurements. A streaming JSON
parser alone cannot pass this gate. A failed gate triggers diagnosis and a
new measurement before authorizing the remaining conversion.

## Coordinating autonomous work

Agree on the mandate before each unattended campaign. Name the last allowed
packet, protected files, resource budget, checkpoint interval, stop conditions
and permitted Git actions. Check available usage and active work before
parallel work or review. Start with one owner on the shared harness. Use
parallel work only on independent write scopes within the current machine
limits. One integrator owns shared manifests, lockfiles, generated contract
policy, CI and cross-cutting changes.

Use isolated worktrees and reviewable branches. During the port, keep the
daily version installed independently from any checkout that can change.
Stack dependent PRs against the integration lineage. Rehearse the combined
tree regularly. Keep the integrated candidate off the production path until
the full release gate passes. Keep the pinned reference and verifier usable
without the MCP service, quota feed or delegation implementation under test.
Separate testing infrastructure may use Bun throughout.

The coordinator selects ready packets from evidence, assigns an exclusive
scope, collects focused results and arranges an independent review for each
behavior change. Confirm findings, correct defects and check the final commit
under the current review rules. A new session must discover the exact next
step from the register. Publish progress at least every two hours during
unattended work. Include completed work, remaining work, estimate, evidence
and blockers. A time or usage limit leaves a resumable state.

Block the affected scope on an unexplained difference, unreliable reference,
missing permission, new dependency outside the approved set, lost capability,
unverifiable provenance or two attempts without new diagnostic information.
Stop the entire run on isolation failure, access to a real store or credential,
concurrent writer risk, invalid verifier integrity or exhausted budget.
Preserve safe diagnostic evidence. No automatic changes to expected behavior,
thresholds, credentials, branches under review or the installed system.

## Integration, release and recovery

### Build and distribution rehearsal

1. Build pinned release binaries, generated web bindings and static assets
   from a clean checkout. Inspect the runtime dependency closure in a clean
   environment with no Bun or Node available to AI Usage. Test each declared
   external provider executable separately and include its descendants in
   resource measurements. Exercise development reload without restarting
   the writer. Keep demo and production roots disjoint.
2. Check installed paths, assets, version handshake, accidental CLI startup
   of a second engine, readiness, shutdown, cancellation and stale discovery
   files. Smoke-test quota refresh, stored feed, a report and a fake MCP
   consumer independently of a development checkout.
3. Prepare the separate NixOS integration change under its own mandate.
   Replace checkout-based Bun CLI and MCP launchers, keep the feed command
   and JSON stable, and replace periodic foreground refresh with one
   supervised user service. Keep GNOME reads cheap and side-effect free.
   Define the intended logged-in lifetime and test lock, sleep, wake, logout,
   restart and browser closure. Boot-time collection before login requires
   an explicit scope decision.
4. Update the living architecture, development, reporting, storage, MCP,
   Skills and operations guides alongside each changed behavior. Remove
   obsolete startup paths, generated outputs and exclusions only after
   their new checks run. Document how to inspect a missed quota deadline
   without logging report content or provider responses.

### Rehearse failure before touching real data

Follow the [backup](../docs/local-store-upgrade.md#backup) and
[recovery](../docs/local-store-upgrade.md#recover) procedures on disposable
stores. Pair the previous binaries, configuration, launchers and schema with
a consistent backup, its manifest and verified digest. Restore into an empty
root and compare a representative set of reads before counting the backup
as usable. Do not copy an active SQLite file alone.

Define the recovery boundary at the last confirmed pre-switch write.
Introduce post-switch changes, including a quota that cannot be replayed, a
Work mutation, a configuration edit and a pending operation. Stop the new
writer, retain the post-switch state, restore the original pair elsewhere,
and prove how every durable change can be retained or reconciled without
duplicating external actions. Use the existing version's supported recovery
path. An older reader opening a file is insufficient proof of safe downgrade.
If the delta cannot be recovered, block release and request a product decision.

### One operator-controlled switch

Only after separately authorized real-data and provider checks, explicit
merge decisions and activation approval, freeze mutations and drain jobs.
Stop existing producers, including the periodic refresh path. Verify the
final matching backup, install the tested package and start one engine.
Verify lease ownership, latest revision, source policy, GNOME feed, CLI, MCP,
web deep links and the next two scheduled cycles. Keep the prior artifacts.

Stop on a second writer, data discrepancy, unaccounted missed deadline,
unexpected migration, incompatible client or resource regression. Preserve
both states and the recovery boundary. Require explicit permission before
restoring, changing any real schema or activating a different system
configuration. Never overwrite the sole copy of post-switch observations.

## Completion evidence

The release dossier links the reference and candidate commits, dependency
locks, approved differences, complete coverage register, CI and independent
review results, benchmark distributions including failures, endurance log,
client compatibility, restoration and post-switch delta proof. Separate
synthetic, provider, copy-based and installed evidence. Unrun gates stay
visible. Remove the old production backend only from the candidate until
the single switch. Retain the reproducible reference for regression work.
