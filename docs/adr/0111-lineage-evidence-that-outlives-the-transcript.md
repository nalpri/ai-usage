# ADR 0111: Claude launch instants outlive the transcript; declared cross-session lineage is a relation, not membership

- **Status**: Accepted
- **Date**: 2026-12-06
- **Extends**: 0040 (rounds derived once), 0050 (Work facts outside the served revision), 0075 (store schema evolution), 0089 (retirement by declaration only)

## Context

The session lineage view (plan 116) draws a connector on the campaign time axis
only when a harness declares the launch with a timestamp. Those timestamps live
in the harness's own files, which the session detail re-reads on demand
(`readLocalSessionAnalysis`). Claude Code deletes transcripts after 30 days by
default. Once a transcript is gone its detail answers `not-found`, and with it
go the launch instants, the link from a launch to its round, the messages to
children and their labels. The usage row stays in the store (ADR 0075, ADR 0089).

Evidence inventory at decision time:

- **Already durable.** The parent edge (`source.parentSourceSessionId` in
  `usage_rows.row_json`), so campaign membership, the indented Agent Map tree
  and the child span bars survive pruning and travel in merge bundles. Claude
  Desktop `spawnedFrom` (`claude_desktop_sessions.spawned_from_*`) and Codex
  `forkedFromId` (`codex_work_observations`), both read by Work only.
- **Lost with the transcript.** The launch instant, the round link
  (`spawnTurnIndex`, `turnIndex`), messages to children, child labels and agent
  types.
- **Who declares a timed launch.** Claude Code only, one `interactions[]` entry
  per `Agent`/`Task`/`Workflow`/message tool call. Codex children come from
  thread edges without a turn or instant, OpenCode declares no interaction, and
  Cursor collects no lineage. Claude is therefore the only harness that both
  declares timed launches and deletes its files. Its collector already parsed
  the instants and kept only the child ids.

## Decision

1. **Claude launch instants are stored at collection** (operator answer D1 = A,
   2026-12-05). One additive, text-free family under usage `user_version` 5:
   `session_launch_edges` (one row per launch or message tool call: machine,
   harness, parent session, `launch_key`, `kind`, `evidence`, nullable child,
   `occurred_at`, `first_observed_at`) and `session_launch_edge_sessions` (one
   coverage row per parent: `complete`, `first_observed_at`). The schema module
   is `session-launch-edge-schema.ts`; the migration step's key in
   `MIGRATION_STEPS` is `createSessionLaunchEdgeTables`. Like the other table
   families it reports no work itself: the probe's `additiveFamiliesMissing`
   detects the missing tables. So the key never enters the pre-migration
   snapshot digest (ADR 0094, decision 7), which lists only the steps that
   report work. The digest names this migration only by the store's state (its
   schema lacks the two tables): failed starts of an earlier code version from
   the same state count against the same snapshot limit, as they do for every
   additive table family.
2. **Text-free.** Identities, kind, instant and the native call id only. No
   label, agent type, prompt or tool input column, ever. `agentType` may come
   later as a nullable column under ADR 0075 if plan 116 needs it.
3. **No turn index.** The round link is reader-derived and changes with reader
   versions. The edge keeps the instant and the native call id
   (`launch_key` = Claude `toolUseId`); while the transcript exists the detail
   reader recomputes the round.
4. **Outside the served revision.** Launch edges are not report data (ADR 0018
   numbers stay identical). Importing them never moves
   `usage_store_metadata.generation` and never contributes to the session
   source's `changed` result, so it never publishes a revision. Plan 116 reads
   them by session identity, like Work facts (ADR 0050).
5. **Never deleted on absence.** A capture that no longer shows an edge leaves
   it stored (ADR 0089). Re-importing an unchanged transcript writes nothing:
   upsert on the natural key, update only a differing value, no heartbeat
   column (ADR 0046). A known child is never replaced by an unknown one.
6. **Coverage is the latest observation's.** `complete` is false when the
   parser's child discovery is partial, when the interaction budget was hit,
   or when anything that may be a launch record went unread: a malformed or
   oversized line the read dropped, records past the parser's record budget
   (`MAX_CLAUDE_RECORDS`), a record the parser could not place (undated), or a
   launch or message call without a call id. Each import overwrites it, so a transcript that
   gains an unresolved launch turns partial again while its earlier edges stay.
   A parent with no coverage row reads "launch evidence not captured", never
   "launched nothing" (ADR 0017). When one session has several transcript
   copies (a sub-agent copied under two parents), its evidence does not follow
   the copy that wins for usage rows: it is the union of every copy's edges,
   each launch key once (`mergeSessionLaunchEvidence`), and complete only when
   every copy's capture is complete. A copy parsed without usage holds no call;
   any other copy without a capture makes the evidence partial. A session
   whose rows a pass withholds because one of its copies failed to read or
   was left out past the file budget (ADR 0095) still emits the evidence of
   the copies it read, partial, so a launch only those copies hold is stored.
7. **One evidence value per producer.** Claude rows carry
   `evidence = 'claude-tool-call'`. `kind` and `evidence` have no CHECK: they
   are validated on read by `parseSessionLaunchEdge` and widen only (ADR 0075
   rule 3). A stored row that no longer validates is counted as `skipped`.
8. **Where the code lives.** Types, the parser and the Claude projection
   (`claudeLaunchEvidenceFromDetail`) in
   `@ai-usage/report-core/session-lineage`. The store in
   `session-launch-edge-store.ts` (`importSessionLaunchEvidence` from the
   writer facade, `querySessionLaunchEdges` from the reader facade). The
   per-file Claude result caches the evidence beside its skill observations
   (`ClaudeFileResult.launchEvidence`) and the collection carries it as
   `HarnessAdapterCollection.launchEvidence`. The engine imports it in
   `session-launch-evidence-import.ts`, after the work observations, and maps
   a store failure to the source's failure. The Claude collector cache version
   is the one plan 157 raised to 27 for plans 157, 153 and 154 together; a
   version 27 entry without `launchEvidence` is not revived, so every
   transcript is parsed once more while it still exists.
9. **Bounds.** At most 2,048 edges per parent (the detail contract's
   interaction budget), 512 parents per import transaction, 512 parent ids per
   read. Errors are typed `UsageStoreError`s. Evidence the store refuses is
   counted and surfaces as one source warning (`launchEvidence.storeRefused`).
10. **A fork's replayed spawns are not its edges.** The edges come from the
    parsed interactions, which plan 157 builds from the session's own records
    only (ADR 0099). The store never deletes, so a replayed spawn stored under
    the fork would stay there for good; a collector test pins that a fork
    replaying its origin's spawn declares no edge for it.
11. **Declared cross-session lineage is a relation between campaigns, not
    membership** (D2 = a). Plan 116 phase 2 shows Desktop `spawnedFrom`, Codex
    `forkedFromId` and, once collected, Claude transcript `forkedFrom` as a
    labelled "started from" / "forked from" link to the other campaign, with
    its own evidence kind. Campaign membership, `campaign_total_count` and the
    served grouping stay unchanged. Collecting Claude `forkedFrom` as lineage is
    a later collector change.
12. **Stored launch edges do not travel in merge bundles** (D3 = a). Bundles
    carry rows only; a merged machine's campaigns keep the parent-only gutter
    they already get (`not-local`). Revisit when a second machine's lanes
    matter; that needs its own bundle format plan.
13. **How plan 116 consumes it.** Detail when the transcript exists; otherwise
    the stored edges; otherwise the parent-only gutter labelled "launch time
    not recorded". Each source keeps its evidence label; tiers are shown side
    by side, never summed, and a launch instant is never inferred from the
    child's start.
14. **`querySessionLaunchEdges` has no production caller until plan 116 phase
    2.** A dead-export sweep (plan 144) must not delete it.

## Consequences

- The first engine start on this code creates the two tables (a schema change
  under the same `user_version`, so it takes a pre-migration snapshot, ADR
  0094) and, with the cache at version 27, re-parses every Claude transcript
  once. Evidence of transcripts already pruned is gone for good; their parents
  have no coverage row.
- An older binary at usage version 5 ignores the two tables.
- A future Claude reader change that alters `toolUseId` or the interaction
  shape must keep `claudeLaunchEvidenceFromDetail` and the collector cache
  version in step.
- A `Workflow` launch names no single child: it is stored with a null child
  until the interaction shape and sidecars at collection (plan 146) can name
  them.
- Codex and OpenCode producers join when plan 116 phase 1 reads their launch
  evidence: each adds one `evidence` value and a producer, no schema change.

## Rejected alternative

- **Lanes for recent history only (D1 = B).** No new family; older campaigns
  show the parent-only gutter with "launch time no longer readable". Rejected
  because the loss grows by one day every day and the collector already parses
  the instants it would keep.

## Evidence

- Projection and parser:
  [`session-lineage.ts`](../../packages/report-core/src/session-lineage.ts) and
  its [tests](../../packages/report-core/src/session-lineage.test.ts).
- Store: [`session-launch-edge-schema.ts`](../../packages/usage-store/src/session-launch-edge-schema.ts),
  [`session-launch-edge-store.ts`](../../packages/usage-store/src/session-launch-edge-store.ts),
  [tests](../../packages/usage-store/src/session-launch-edge-store.test.ts), and
  the "families added under the same version" case in
  [`migration-outcomes.test.ts`](../../packages/usage-store/src/migration-outcomes.test.ts).
- Collector: "launch evidence" in
  [`claude-collector-cache.test.ts`](../../packages/local-collectors/src/claude-collector-cache.test.ts)
  and the fork case in
  [`claude-collector-attribution.test.ts`](../../packages/local-collectors/src/claude-collector-attribution.test.ts).
- Engine: [`session-launch-evidence-import.ts`](../../packages/usage-engine-runtime/src/session-launch-evidence-import.ts)
  and "session launch evidence" in
  [`source-adapters.test.ts`](../../packages/usage-engine-runtime/src/source-adapters.test.ts).
- Decision record and measurements: [plan 154](../../plans/154-lineage-evidence-that-survives-the-transcript.md).
