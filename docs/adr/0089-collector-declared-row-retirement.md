# ADR 0089: Collector-declared usage row retirement

- **Status**: Accepted
- **Date**: 2026-11-10
- **Extends**: 0009 (sole-writer usage engine), 0016 (collect everything), 0075 (preservation)

## Context

Some sessions already stored as usage rows must stop counting: a session a
harness imports from another tool (Codex desktop importing Claude sessions), or
a session counted twice under two harnesses. `usage_rows.status` has always
allowed `deleted`, and the import classifier already knows the kind, but no
collector produced retired rows: once a local collector emitted a row, it
stayed `active` forever.

The obvious shortcut, retiring any row the collector no longer emits, is
unsafe. Local sources prune their own history (Claude deletes transcripts after
a retention window, Codex compresses rollouts, OpenCode moves between schemas),
and a collector that cannot read a file in one pass sees the same absence as a
genuine reclassification. The store is the operator's durable record; a source
forgetting a session must never erase it.

## Decision

Retirement is explicit and collector-declared. Each `collect<Harness>Result`
returns `retiredSourceSessionIds`: the source session ids the collector
positively observed in this pass and deliberately classifies as "not a usage
row of this harness". An id that is merely absent, unreadable or filtered for a
transient reason is never listed.

The engine's session source imports the emitted rows, then calls
`retireLocalRows` for the declared ids. In one IMMEDIATE transaction the store
marks `deleted` every active, local-observed row of that origin machine and
harness whose `source_session_id` is listed, rewriting the stored JSON and
content hash so every report read still validates the row. Portable rows,
other machines, other harnesses and superseded rows are never touched. The
write is idempotent and advances the report and fleet generations only when a
row changed. A session the collector later emits again as a normal row is
reactivated by the ordinary import (its status differs, so it classifies as
`updated`).

A collector that both emits and retires one id in the same pass is defective.
The emitted row wins, because it was observed as usage, and the conflict is
reported as a `rowRetirement.emittedAndRetired` source warning rather than
dropped.

No schema change: the `deleted` status, the classifier and the active-only
report reads already existed.

## Consequences

- Reports stop counting retired sessions on the next publication; the rows
  remain in the store as tombstones readable with `statuses: ['deleted']`.
- Collectors own the classification and must unit-test what they declare;
  the store and the engine own only the mechanics.
- Absence remains a gap (ADR 0017): source pruning changes nothing in the
  store, and a row no collector emits any more stays active until a collector
  positively retires it or the operator does.

## Rejected alternative

Absence-based retirement, where the store retires every active local row of a
harness that the pass did not emit. It would turn every retention purge,
unreadable file and transient parse failure into data loss, and it cannot
distinguish "reclassified" from "forgotten".

## Evidence

- [Store write and reactivation](../../packages/usage-store/src/local-rows.ts) (`retireLocalRows`, `classifyMergeRows`)
- [Engine session source](../../packages/usage-engine-runtime/src/source-adapters.ts) (`createSessionSource`)
- [Collector contract](../../packages/local-collectors/src/collectors/index.ts) (`HarnessAdapterCollection.retiredSourceSessionIds`)
- [Store regression](../../packages/usage-store/src/index.test.ts) ("targeted row retirement")
- [Engine regression](../../packages/usage-engine-runtime/src/source-adapters.test.ts) ("collector-declared row retirement")

## Amendment 2026-12-05: degraded observations

A degraded observation never replaces stored usage. An incoming `active` row
whose JSON carries `usageUnavailable: true` may insert a new row or replace a
stored row that is itself usage-unavailable; it never changes a stored row that
is not (an `active` row with usage, a `deleted` or a `superseded` row). The
import classifier counts such a row as `unchanged` and writes nothing for it:
no update, no `last_seen_at` touch (so `last_seen_at` keeps meaning "last time
the source showed this usage"), no fleet metadata repair with the incoming
JSON and no RTK contribution. No classification is added to the control
contract. A non-active incoming row (a retirement or a supersession carried by
a merge bundle) is never guarded, because a retired row keeps its
`usageUnavailable` flag in the stored JSON and must still reach a peer that
holds an active copy.

The classifier reads the stored flag with `json_extract` behind `json_valid`,
so a corrupt stored row reads as "not usage-unavailable": a degraded incoming
row leaves it alone, a real incoming row replaces it as before, and one corrupt
row never aborts an import or a peer-merge preview.

Why: the rule "source pruning changes nothing in the store" was broken by the
Claude prompt-history fallback. Once Claude Code deleted a transcript that
`history.jsonl` still named, the fallback emitted a zero-token row under the
same session id and the classifier rewrote the stored row with it, losing the
usage for good (audit finding NUM-01). The Cursor collector emits the same kind
of row for a token-less composer, and peer bundles go through the same
classifier, so the guard lives in the store, not in one collector.

Evidence:

- [Store regression](../../packages/usage-store/src/index.test.ts) ("usage-unavailable rows never replace stored usage")
- [Engine regression](../../packages/usage-engine-runtime/src/collected-usage-preservation.integration.test.ts) (pruned transcript on the same source and after a restart; a history-only session is still recorded)

## Amendment 2026-12-05: retirements travel in merge bundles

A merge bundle carries every local-observed row of its machine with its stored
status: `active`, `superseded` and `deleted` (retired). Both store exports
(`queryLocalMergeBundle`, read by the web `/sync` export, and `exportLocalMergeBundle`) read
all three statuses and count all three in the bundle row budget;
`USAGE_MERGE_BUNDLE_VERSION` stays 3, because bundle parsing has always
accepted non-active rows. An importer that holds a portable copy of a retired
row retires it (`deleted` in the preview and the import), so a retirement on
one machine reaches the machines that merged an earlier bundle. An incoming
retired or superseded row the importer never held is classified `unchanged`
and not stored: there is nothing to retire, and a tombstone for an unknown row
would show as "inserted" in the `/sync` preview.

Known limit: importing an older bundle after a newer one reactivates a retired
row, because the classifier does not order rows by source time and tombstones
for unknown rows are not kept. The `/sync` preview shows the rollback as
`updated` before confirmation. Ordering by each origin machine's bundle
`generatedAt` needs a stored per-machine watermark and is left to a later plan.
Amended 2026-12-07 (plan 159 packet F): the preview and the import now count
those rows as `reactivated`, a part of `updated`, and `/sync` names them
before confirmation; the ordering itself stays open.

Why: the export read active rows only and stamped every row active, so a
session retired on one machine stayed active on every machine that had merged
an earlier bundle (audit finding NUM-03).

Evidence:

- [Store regression](../../packages/usage-store/src/index.test.ts) ("merge bundles carry retirements", including the pinned known limit)
- [Bundle creation](../../packages/report-core/src/merge-bundle.test.ts) (statuses travel beside rows)
