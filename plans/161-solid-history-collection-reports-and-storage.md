# Plan 161 — History fidelity and the SOLID audit follow-up

Planned on 2026-12-14 against `326e2b7f`. All eight packets merged on 2026-12-15.
The source links below point to that baseline. The first change fixes a
reproduced history read defect. The remaining work aligns the test adapter
with disk reads and localizes changes to collection, reports, engine commands,
Work and backups. Only A changes the intended production behavior.

## Implementation and verification

| Packet | Pull request | Evidence on synthetic data |
| --- | --- | --- |
| A, B, E | [History reads and directory operations](https://github.com/nalpri/ai-usage/pull/255) | The split-CRLF regression failed before A. Both 32 MiB alignments passed on disk and in memory for plain and Zstandard files. Each produced three visits, one stripped CR, the expected byte count and no oversized record. |
| C | [Session source catalogue](https://github.com/nalpri/ai-usage/pull/253) | 1,135 targeted tests passed, including source identity, order, refresh selection and RTK eligibility. |
| D | [Focused reports](https://github.com/nalpri/ai-usage/pull/254) | 252 tests passed, including SQL parity, query budgets and wire compatibility. The existing characterization fixtures and the 81 exported names were preserved. |
| F | [Command execution](https://github.com/nalpri/ai-usage/pull/252) | The command tests and runtime type check passed with the narrower dependencies. |
| G | [Work combinations](https://github.com/nalpri/ai-usage/pull/256) | 424 tests passed on temporary memory-backed storage, including stale previews and rejection without writes. |
| H | [Manual backups and migration snapshots](https://github.com/nalpri/ai-usage/pull/257) | 122 tests passed. The store's static value-import graph went from one cycle to zero. |

A, B and E share a branch because they build on the same reader and
fixtures. Each has a separate commit. The reporting changes are split into
coverage, projection and result-contract commits.

Review found two defects in the memory adapter. Listing a database with
a `bigint` row ID failed while calculating its size. Reading a directory
at the WAL path misclassified it as a missing file. Three regression cases
failed before correction. All 56 local history tests passed afterward.
Follow-up checks confirmed consistent sizes and refusal to cache a database
with a directory at its WAL path.

The integrated code passed `bun run verify` with 12,415 package tests,
320 tooling tests and 38 bundle tests. This includes results reused by
Turbo. The opt-in observation of installed CLIs stayed disabled.
`bun run test:e2e-demo` passed 11 tests. `bun run test:e2e-production`
passed 78 tests, including the 5,000-session scroll exercise.
All 611 functional browser cases passed with the Chromium revision
installed for Playwright. The system Chrome override produced the same
five screenshot differences and one CSS value difference on the audited
revision and on the integrated code. The reference images are unchanged.

The first eligible collection will rebuild the Claude and Codex session
caches. No live collection or store migration was run.

## Delivery order and scope

| Packet | Priority | Size | Depends on | Observable outcome |
| --- | --- | --- | --- | --- |
| A · History lines (L) | P1 | M | — | The byte limit has the same meaning at every chunk boundary, including after a cache hit on the next run |
| B · Test storage (L) | P1 | S | A | Memory and disk agree on records, limits and absent directories |
| C · Session sources (O) | P2 | M | — | Adding a session source leaves the refresh selector and scheduler unchanged |
| D · Focused reports (S) | P2 | L | — | Coverage rules, projections, wire validation and error diagnostics can change independently |
| E · History interfaces (I) | P3 | M | B | Traversal and the Claude listing cache require only directory operations |
| F · Command execution (I) | P3 | S | C if both are in flight | Command code has no store lifecycle capabilities |
| G · Work combinations (D) | P3 | M | — | A single pure decision serves preview and confirmation |
| H · Store backups (D) | P3 | S | — | The manual backup and migration paths share verified copy code without a circular import |

Start with A and B. Keep A independently releasable. Follow with C, then
D in the slices below. E through H can land separately. Serialize touches
to the same files, including source tests, package entry points and guides.
Keep each change independently testable. Record the actual checks and any
unfinished item in this plan and the [index](README.md) during execution.

Use [the architecture](../docs/architecture.md) and [package interfaces](../docs/public-package-interfaces.md)
as constraints. Preserve the single writer, read-only report access, typed
failures, immutable served revisions, bounded reads and the browser contract.
Keep existing public import paths. Use existing packages and dependencies.
No plugin system, new service container, new database format or live data
operation is part of this plan.

## A. Make history line limits independent of chunk boundaries

**Reproduction.** In [the emitter](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/local-machine/src/local-history.ts#L339),
a completed line loses one trailing CR before measurement. An incomplete
piece is charged for that CR and discarded immediately if it crosses the
limit. With a two-byte limit, one push of `"{}\r\n"` visits `"{}"`.
Pushing `"{}\r"` then `"\n"` instead reports one oversized record.

The audit also reproduced this with the [default limit](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/local-machine/src/history-budgets.ts#L12)
on regular and single-frame Zstandard files. Use three ASCII JSON records.
End the first with LF, the second with CRLF and the third with LF. Generate
the first two at the exact byte lengths below and use `{}` for the last.
All lengths exclude terminators.

| First payload | Second payload | Visited lengths before the fix | Expected after the fix |
| ---: | ---: | --- | --- |
| 65,533 | 33,554,432 | 65,533 / 33,554,432 / 2 | all three |
| 65,534 | 33,554,432 | 65,534 / 2, one oversized | all three |

1. Add a failing case in [local-history.test.ts](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/local-machine/src/local-history.test.ts#L263).
   Use every cut of short inputs, empty pushes and several pieces. Check
   literal visited strings and all counters. Include a multibyte character,
   a split between CR and LF, CR at EOF, two CRs, CR followed by content,
   empty lines, and actual overflows followed by a valid record. Split UTF-8
   bytes through the decoder, keeping emitter inputs valid decoded pieces.
   Use a smaller explicit limit and a 64 KiB alignment in the file test.
   Run the default-size pair above once as an integration check.
2. Keep one bounded emitter for both readers. When the pending payload
   exceeds the limit by exactly one byte and ends in CR, defer that decision.
   An empty push changes nothing. LF or EOF strips the pending CR. Further
   content makes the earlier CR part of the payload. Discard a true overflow
   once, resume after LF, and count only stripped CRs on visited records.
   Preserve linear work, bounded pending storage, raw decoded-byte accounting,
   typed failures, streaming cancellation and decompression budgets.
3. Invalidate stale **disposable** session readings. The old parser can
   cache a partial result against unchanged size and mtime. Advance the
   [Claude](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/local-collectors/src/collectors/claude-cache.ts#L143)
   and [Codex](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/local-collectors/src/codex-history.ts#L213) cache
   versions once each from the current baseline (30 and 32 at audit time).
   Update the [Claude](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/local-collectors/src/claude-collector-cache.test.ts#L272)
   and [Codex](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/local-collectors/src/codex-incremental-collection.test.ts#L1967)
   current-version assertions. Keep historical fixture versions pinned.
   Seed prior-version entries in temporary caches. Verify a cold reparse,
   corrected facts and warning counts, then a stable warm read with the new
   version. Cover Codex incremental collection and agreement with exact
   Session Analysis. Preserve unrelated observations and the rule that
   absence alone cannot retire a Session.
4. Exercise [archive quota offsets](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/local-collectors/src/codex-quota-history.ts#L299)
   and [Cursor CSV](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/local-collectors/src/collectors/cursor-csv.ts#L165).
   Keep the quota reader's refusal of unrecoverable offsets, including
   stripped CRs. A failed batch must not advance checkpoints. Keep CSV
   header and empty-record handling. Do not change the Cursor database
   cache or replay historical quota checkpoints.

**Exit.** Show red then green for the split case. Both alignments produce
three visits, one stripped CR, zero oversize counts and the original byte
total. A payload one byte too long still costs exactly one record. Document
the changed line semantics in [the collection guide](../docs/architecture.md#collection-and-reporting).
Add a dated note to the [upgrade guide](../docs/local-store-upgrade.md)
following the [existing cache example](../docs/local-store-upgrade.md#context-compaction-usage-2026-12-13),
covering the two cache versions, cold first pass and possible corrections
to published totals on the next eligible collection. This change alone
triggers no schema migration or automatic snapshot. Existing revisions
stay immutable. Missing inputs cannot be recovered by this change.
No manual cache deletion or live recollection.

## B. Give the history test adapter the same observable contract

[Memory storage](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/local-machine/src/testing/memory-storage.ts#L175)
currently splits a whole string, defaults to unlimited reads and reports
an empty listing for an absent directory. [The empty archive test](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/local-machine/src/local-history.test.ts#L1452)
even filters the extra visit. Start with failing expectations for each gap.

- Resolve fixture contents and check file sizes when the read Effect runs,
  matching [the disk reader](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/local-machine/src/local-history.ts#L840).
  Construct a read, remove the file, then run it. Both adapters must fail
  with `ENOENT` and zero visits for plain and archived inputs.
- Feed regular fixture bytes and streamed archive chunks through the same
  strict decoding and bounded line emission as A. Preserve synchronous plain
  reads and asynchronous archive reads, default byte and line limits,
  explicit overrides, original byte counts, invalid UTF-8 failures and
  `readLines.decompress` classification. Avoid collecting a whole decoded
  archive. Distinguish [early frame rejection](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/local-machine/src/local-history.test.ts#L1432)
  with zero visits from [late decoding failure](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/local-machine/src/local-history.test.ts#L1094)
  after a valid prefix has been delivered. Check cancellation between chunks.
- Run a shared, literal expectation table through disk and memory, plain
  and compressed. Include empty content (zero visits), `"{}\n"` (one),
  `"{}\n\n"` (two), no terminal newline, CRLF, BOM, oversized records and
  resumed reads. Distinguish an empty valid frame from a zero-byte archive.
  Replace the permissive empty-frame assertion. Keep A's independent
  emitter examples so shared code cannot validate itself.
- Define fixture directories explicitly. A fresh home exists. Writes to
  files and database fixtures establish their parents. Removing the last
  file leaves its parent empty. Allow fixtures to create an empty directory.
  Keep `exists` and `readDir` consistent. A missing path produces a typed
  `LocalHistoryError` with operation `readDir` and cause code `ENOENT`.
  An existing empty directory yields `[]`. Refuse a file as a directory.
  Retain listing metadata and deterministic ordering for the walk.
- Update callers relying on implicit empty directories to create them.
  Preserve the walk's initial absent-root check, failure when a listed
  root disappears, tolerance of a vanished child and propagation of other
  failures. Recheck sidecar and missing-input warnings.

**Exit.** Run both default-limit alignments from A through all four
combinations of disk or memory and plain or compressed input. Compare
visits, bytes, stripped CRs and oversized counts against the literal results.
Both adapters pass the shared cases. Existing collection, analysis and
warning suites pass without special branches for the fake in production.

## C. Let the collection catalogue drive session behavior

The [catalogue](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/report-core/src/source-control.ts#L58) already
describes the four session sources. The [engine registry](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/usage-engine-runtime/src/source-adapters.ts#L122),
[session input](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/usage-engine-runtime/src/session-sources.ts#L203),
[refresh selection](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/usage-engine-control/src/contracts.ts#L472)
and [RTK dependency](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/usage-engine-runtime/src/source-control-state.ts#L382)
repeat parts of it. The existing registry check verifies presence, leaving
room for two valid identifiers to be paired incorrectly.

1. Keep the ordered definitions as the authority for membership, ID,
   `harnessKey`, label and cadence. Require a harness key for a session
   entry. Derive the session definition and ID types from the literal
   entries. Retain the public ID tuple and [its ordered equality and
   uniqueness checks](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/report-core/src/source-control.test.ts#L63).
   Follow the `providerUsageSourceIds` precedent for derived lists. Keep
   them on the existing source-control entry point.
   Independently compare the sorted session keys, including duplicates,
   with [harnessKeys](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/report-core/src/harness-metadata.ts#L49).
   Every harness accepted by [the refresh command](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/usage-engine-control/src/contracts.ts#L393)
   must have exactly one session source, even if disabled. Exercise the
   explicit selection of each harness against that independent list.
2. Build session sources in catalogue order. Use a typed, exhaustive set
   of detection and input factories keyed by the catalogue's harness keys.
   Resolve the [collector](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/local-collectors/src/collectors/index.ts#L87)
   from that same key. Derive warning and retirement labels from the entry.
   Delete `SESSION_SOURCE_HARNESS`, the handwritten session ID union and
   repeated registrations. Update `createSessionSource` fixtures. Keep
   Cursor's config reread, managed exports and failure classifications.
   Keep Codex's incremental collector state per source and pass completeness.
3. Filter the ordered catalogue in `usageEngineReportSourceIdsFor`. Share
   that selection with the CLI, command execution and command coalescing.
   Preserve source policy and detection as independent decisions. Determine
   `sourceNeedsRtk` from membership in the sessions group. Keep the existing
   changed/enabled/detected gate, generation accounting and publication wake.
   Preserve the startup ordering of Desktop before the fact producers.

| Requested harness | Include Cursor | Expected ordered batch |
| --- | --- | --- |
| All | No | Claude, Codex, OpenCode, RTK |
| All | Yes | Claude, Codex, OpenCode, Cursor, RTK |
| One non-Cursor harness | Either | That harness, RTK |
| Cursor | No | Empty |
| Cursor | Yes | Cursor, RTK |

**Exit.** Test the literal matrix plus catalogue-wide checks of source IDs,
labels, actual collected harness and refresh eligibility. Run with missing,
misconfigured, disabled and repaired inputs. Verify a changed session waits
for available RTK, other groups do not acquire that dependency, and missing
or disabled RTK releases pending demand. Retain source snapshot, command and
protocol compatibility. A new harness still needs its own reader and detection
logic. It requires no edits to the common batch or publication algorithms.

## D. Separate report calculations, projections and wire contracts

[focused-report-query.ts](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/report-core/src/focused-report-query.ts)
owns request identity, calculations, presentation projections, schemas and
the historical first-error diagnostics. The [SQLite implementation](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/usage-store/src/focused-report-query-sqlite.ts)
depends on several of its builders. Keep the supported `./focused-report-query`
entry point and the behavior of all consumers. Make the following changes
in order, checking compatibility after each.

### D1. Share invariants and extract counter coverage

- Start with the duplicated condition on `pricedMeasuredSessions` in the
  [diagnostic](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/report-core/src/focused-report-query.ts#L2508)
  and [schema](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/report-core/src/focused-report-query.ts#L3569).
  A present value must be a nonnegative safe integer no larger than
  `sessionCount - unmeasuredSessions`. Share the numeric relation. Preserve
  diagnostic coercion, ordering and paths for malformed inputs and keep
  presence checks separate from arithmetic. Test absent, zero, equal,
  excessive and malformed values, including multiple simultaneous faults.
- Isolate campaign membership and counter coverage in a pure module.
  [Campaign identity and root](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/report-core/src/session-query.ts#L2324)
  come from all rows of the served revision, including rows outside the filter.
  The [CLI](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/apps/cli/src/render/analytics.ts#L121) keeps its supplied row set.
  Never elect a new root from a filtered subset. Only the measured roots that
  [cover a root-owned fork](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/report-core/src/focused-report-query.ts#L818)
  are local to each aggregate. Preserve missing counters, measured zero and
  unpriced tokens as distinct cases.
- Compare [bounded SQL aggregation](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/usage-store/src/counter-coverage-sql.ts)
  and pure results for roots inside and outside the selected period, previous
  period, model group, local day and hour. Include a classifier with a
  filtered-out parent. The [calendar](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/report-core/src/focused-report-query.ts#L2051)
  covers filtered history beyond the visible range. A root outside the
  selection can still cover a fork in the same calendar day.

### D2. Separate projection and request concerns

- Group request normalization, scope validation and fingerprint construction.
  Keep key order, defaults, aliases, range semantics and revision identity.
  Put timeline bucketing, series and gaps together. Separate Overview
  aggregates and view construction from Breakdown groups, selections and
  support projection. Keep shared vocabulary and limits below these modules.
- Keep real orchestration at the declared entry point. Preserve the exported
  types, schema values and overloads used by the CLI, report-data, store,
  web-contract and browser. Avoid forwarding layers, new public subpaths and
  reverse imports from implementations to the entry point. Keep static imports.
  Split moved complex functions along calculation steps to meet the existing
  Biome limits. Retire obsolete suppressions without copying them.

### D3. Isolate acceptance and refusal

- Move result shape decoding and diagnostics into focused modules by result
  family. Use shared predicates for rules repeated by the two paths. Keep
  successful decode and request matching distinct from refusal diagnosis.
  Run the ordered assertions only on refusal. Preserve the first fault's
  class, text and path, and retain request-specific checks for revision,
  fingerprint, timeline, advanced data, counter coverage, partitions and
  token flow. Keep earlier stored support decodable.
- Pin the distinction between a missing field and zero. Test requested
  counter coverage on nonempty buckets, absence on empty buckets and the
  previous summary, and the existing normalization of retired Cursor fields.
- Keep the [characterization corpus](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/report-core/src/focused-report-query.characterization.test.ts)
  and [Standard Schema comparison](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/report-core/src/contract-parity.characterization.test.ts)
  unchanged as external oracles. Compare exact success values, including
  missing versus undefined fields, and literal failures. Add focused cases
  separately for any uncovered rule.

**Exit.** All three slices pass pure/SQLite parity, the 50,000-row query and
byte budgets, stored revision and wire tests. The CLI and Web agree on
coverage. The report entry point no longer owns the calculation and diagnostic
implementations. No enlarged browser or query budget, new legacy suppression,
changed snapshot expectation or regenerated characterization baseline.

## E. Narrow history interfaces and the Claude listing cache

1. In [platform-paths.ts](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/local-machine/src/platform-paths.ts#L75),
   pass only `home` to path construction, retaining object call sites with
   `Pick` where useful. Give `firstExisting` only `exists`. Apply the same
   home-only requirement to `historyPath`, `machineConfigPath` and
   `aiUsageConfigPath`. Preserve platform ordering and error policy.
2. Type [history traversal](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/local-machine/src/history-walk.ts#L72)
   against `exists` and `readDir`. Narrow helpers further when they only list
   a directory. Keep depth, visit and result budgets and newest-file tie breaks.
3. Make [recordWalkedListings](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/local-collectors/src/collectors/claude-cache.ts#L279)
   expose the listing operations and recorded facts. Remove the unrelated
   file, config and database forwarders. The [collector](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/local-collectors/src/collectors/claude.ts#L896)
   currently supplies that wrapper as the entire Effect service. Pass the
   narrow listing dependency to the walk and to both sidecar fingerprinting
   and [transcript reading](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/local-machine/src/claude-session-analysis.ts#L345).
   Keep the original storage service for metadata, transcript and sidecar
   content. Exact analysis uses its own storage for directory access.
   Preserve the difference between an unvisited directory, a proven absence,
   an empty listing and an unreadable directory.

**Exit.** Call path and walk functions with minimal typed fixtures. Verify
listing reuse, nested workflow sidecars, a sidecar written mid-read becoming
visible next pass, unchanged warm-cache reads and agreement with exact
analysis. Check that no new listing or database open is needed for the same
walk. Do not cast a partial fixture to the full service.

## F. Give command execution its own dependency interface

[The executor](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/usage-engine-runtime/src/runtime-command-executor.ts#L59)
accepts all 16 [runtime dependencies](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/usage-engine-runtime/src/runtime.ts#L236).
Keep construction in `createUsageEngineRuntime`. Restrict the executor to
`delegation`, `mutation`, `now`, `observeCommand`, `reviewAttempts`,
`routingQualification`, `sourceControl` and `workThreads`. Retain optional
capabilities and exact command parameter types. Select only the source
operations used by commands and leave `discardFileInput` with the coordinator.
The lifecycle retains writer acquisition, store initialization, startup,
recovery, quiescence and shutdown.

**Exit.** Type-check construction from the narrow inputs. Exercise the
existing runtime entry point for all command families, unavailable ports,
abort before admission and after a durable write, coalescing, handoff cleanup,
soft failures and publication after a successful merge. Preserve observations,
terminal outcomes and ownership of cancellation. No new public runtime port.

## G. Extract the Work task combination decision

[Combination logic](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/usage-store/src/work-thread-combination.ts#L145)
reads SQL, decides eligibility and writes the preview explanations in one
function. [Preview](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/usage-store/src/work-thread-reads.ts#L517) and
[confirmation](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/usage-store/src/work-thread-commands.ts#L189)
already agree through that function. Preserve this property.

1. Keep machine-scoped candidate discovery, ticket evidence, active and
   detached link queries, membership, distinct counts and limits in the
   store. Collect the minimum facts for the candidate group in the existing
   read or write scope. Preserve key comparison rules, current bounds and
   query counts. Keep SQL and storage types out of the decision.
2. Place a pure decision in the existing `report-core/work-thread` domain.
   Choose the ticket's own task first, otherwise the oldest with the current
   thread-ID tie break. Produce ordered reasons for follow state, review
   intent, note, prior membership, participant and link bounds, and vetoes.
   Render the same messages once from those reasons. Apply the preview cap
   only to the preview. Document any newly exported domain operation in
   [the package guide](../docs/public-package-interfaces.md).
3. Recompute facts inside confirmation's current transaction. Revalidate
   participant identities, expected revisions and the kept task before
   applying changes. Preserve failure precedence, recorded command replay,
   events and revision increments. Never trust a client's preview as authority.

**Exit.** Test pure decisions with literal facts and store-level preview
versus confirmation. Include ties, notes added after preview, changed
membership, stale revisions, exact and exceeded bounds, vetoes, combined
members, detach and separate. A rejected operation leaves tasks, links and
events unchanged. Preserve existing command-result recording semantics.

## H. Break the backup import cycle

[connections.ts](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/usage-store/src/connections.ts#L5) needs the
synchronous pre-migration snapshot. [backup.ts](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/usage-store/src/backup.ts#L7)
needs the read-only manual source opener. Make the dependency direction
explicit using private modules in `usage-store`.

- Move the verified-copy primitives, shared types and destination error
  identity below both paths. Retain manual orchestration in `backup.ts`.
  Move pre-migration orchestration and `UsageStoreSnapshotError` together
  into an internal snapshot module. Connections import that module. Neither
  the snapshot nor shared copy code may import connections, directly or
  transitively. Point the existing [writer entry](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/usage-store/src/writer.ts#L1)
  at the owning modules. Keep the reader and public package exports unchanged.
- Keep manual backups read-only at any supported source version, including
  versions the report reader refuses. Preserve the lease-free open,
  `integrity_check` and typed destination errors.
- Keep [the migration callback](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/usage-store/src/migration.ts#L889)
  synchronous. For a store that already had tables, invoke it once when the
  probe or steps report a change, after running the steps and before setting
  `user_version` and committing. Skip it on creation and unchanged opens.
  Under the writer lease and inside that write
  transaction, [a separate read-only connection](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/usage-store/src/backup.ts#L481)
  sees the previously committed state. Resolve `bun:sqlite` at call time.
  Preserve `quick_check`, migration digest, per-store partial cleanup and
  the repeated-start limit. A snapshot failure must roll back the transaction
  and surface as `migration-failure`.
- Keep private permissions, exclusive naming, file and directory sync,
  copy verification, rename order, manifest last and cleanup on failure.

**Exit.** Inspect the relative static value-import graph again. Show that
the two modules no longer reach one another in both directions and no
replacement cycle exists. Run the backup, migration, reader and failure tests
on synthetic stores. Cover concurrent WAL writes, interrupted copies,
collisions, existing backups, [fresh and unchanged opens](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/usage-store/src/backup.test.ts#L381)
and repeated starts. Verify that the copy
contains the old committed rows even after a successful migration and
[force a snapshot failure](https://github.com/nalpri/ai-usage/blob/326e2b7f94efe39b63a487052f342655912dc372/packages/usage-store/src/backup.test.ts#L507)
to prove that the old schema and rows survive rollback. Keep file names,
manifests, restoration and the database schema unchanged.

## Verification and completion

Before each packet, rerun its baseline on the target checkout. For the
confirmed failures, record a failing regression before modifying production
code. Use temporary synthetic homes and stores, including old-version cache
fixtures. Run `bun x ultracite fix` on the edited sources. Run the suites
below with `bun --no-env-file test` and paths relative to the repository root.
Brace expressions below are shell expansions.

| Packet | Targeted test paths |
| --- | --- |
| A, B, E | `packages/local-machine/src/{local-history,claude-session-analysis,codex-session-reading,codex-session-analysis,machine-config}.test.ts` |
| A, B, E | `packages/local-collectors/src/{claude-collector-cache,claude-history,codex-history,codex-incremental-collection,codex-work-cache,codex-quota-history,cursor-csv-reconcile,db-collectors}.test.ts` |
| A, B | `packages/usage-engine-runtime/src/{codex-quota-backfill.integration,source-warnings,session-report-pipeline.integration}.test.ts` |
| C, F | `packages/report-core/src/source-control*.test.ts`, `packages/usage-engine-control/src/contracts*.test.ts`, `packages/usage-engine-runtime/src/{runtime,source-adapters*,source-control*}.test.ts` and `apps/cli/src/usage-read-model.test.ts` |
| D | `packages/report-core/src/{focused-report-query*,contract-parity.characterization}.test.ts`, `packages/usage-store/src/focused-report-query-sqlite.test.ts`, `packages/report-data/src/served-revision-query.test.ts`, `packages/web-contract/src/report.test.ts`, `apps/cli/src/report.test.ts` and `apps/web/src/lib/features/report/core/report-clients.test.ts` |
| G | `packages/report-core/src/work-thread*.test.ts`, `packages/usage-store/src/work-thread*.test.ts`, `packages/report-data/src/work-thread*.test.ts` and `packages/usage-engine-runtime/src/work-threads.test.ts` |
| H | `packages/usage-store/src/{backup,migration,migration-outcomes,reader}.test.ts` and `apps/usage-engine/src/process-child-stores.test.ts` |

Run new tests with their owner. Run `bun run verify` on the integrated
changes. It includes package boundaries, type checks, lint, build and client
checks. For D and any browser-visible change, run `bun run test:e2e`,
`bun run test:e2e-demo` and `bun run test:e2e-production` after building.
Check the missing-counter display, selection, keyboard access and isolation
of the demo. See [development](../docs/development.md#tests).

If an extraction changes a wire response, a stored fact's acceptance,
source order, transaction guarantees or a budget, hold that packet and
resolve the discrepancy against the baseline. Keep unrelated packets
independent. Split changes so each can be withdrawn in isolation. After A,
reverting code cannot undo a later collection. Any real data operation
requires separate approval and the [store procedure](../docs/local-store-upgrade.md).

Close only when A–H meet their exit criteria, relevant living guides match
and the integrated checks pass. Record review outcomes for behavior changes
and remaining verification gaps. This plan does not authorize a push,
publication, migration or deployment.
