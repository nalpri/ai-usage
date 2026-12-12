# ADR 0099: A replayed Claude call belongs to the session it was replayed from

- **Status**: Consolidated under [ADR 0089](README.md#collection-and-reporting) (2026-12-12)
- **Date**: 2026-12-06
- **Extends**: 0089 (collector-declared retirement), 0090 (cross-harness usage ownership)

## Context

When a Claude Code session is forked or resumed, the new session's transcript
starts with a copy of the session it continues. The copy repeats every model
call of that prefix with the same request identity (`message.id` and
`requestId`), the same timestamps and the same token counts. The parser
deduplicates calls only inside one transcript, so every copied call counted
again in the new session's usage row.

Claude Code writes two encodings on a copy, measured on 2026-12-05 from
transcript metadata only:

- a `forkedFrom` object (fields `sessionId`, `messageUuid`) on each copied
  `user`, `attachment` and `assistant` record. The copy's own `sessionId` and
  `uuid` are rewritten to the new session. Seen in 64 top-level `sdk-ts`
  transcripts (5,863 copied calls);
- the origin's `sessionId` kept unchanged on each copied record of a top-level
  transcript (22 record types). Seen in 9 top-level `claude-desktop`
  transcripts (1,266 copied calls).

On the operator's machine 7,129 calls counted twice: 1,496,170,653 tokens,
5.48 % of the machine's active Claude tokens and 3.09 % of all active Claude
tokens in the store. Every marked call named an origin transcript that was
present and held the same call. In every replaying transcript the marked
records formed one leading block. The forks also re-declared the child
sessions their origin launched (129 declarations), giving one child two
declared parents.

## Decision

1. **A call belongs to the session that made it.** Its identity stays the one
   the parser already uses: `message.id:requestId`.
2. **The owner is decided from the replaying transcript alone, by the mark on
   the copy.** A record carries a replay mark when it has a `forkedFrom`
   object, or when the transcript is not a sub-agent transcript and the
   record's `sessionId` is a string other than the transcript's name. A
   sub-agent transcript (the `isAgentFile` flag, or a name starting with
   `agent-`) carries its parent's `sessionId` by design, so that id is never a
   mark there.

   The replayed prefix is read in file order from the first record. A marked
   record extends the prefix to itself. A record without a `sessionId` field
   whose type is `file-history-snapshot`, `file-history-delta`, `started` or
   `launched` (sessionless housekeeping) lets the scan go on. Any other record
   ends the scan: an own record, a sessionless conversation record, a record
   whose `sessionId` is not a string, or a value that is not an object. The
   prefix ends at the last marked record read. A sessionless conversation
   record never joins the replay: nothing proves it is a copy. A marked record
   after the prefix is kept and counted, because the measured shape never
   writes one and counting it keeps the earlier behaviour instead of dropping
   usage on unproven evidence.
3. **One seam for every reader.** `claudeReplayedPrefixLength`
   (`packages/local-machine/src/claude-replayed-records.ts`) returns the
   prefix length. The usage parser reads the records after it, so the report
   collector and the session analysis read the same records and their
   projections stay identical. The skill extraction starts its loop at that
   index over the full list, so the position key of an id-less `Skill` call
   does not move. Both run the seam before their record budget, which then
   counts the session's own records only. A dated replayed prefix followed by
   nothing the session did (no dated and no unreadable own record, within the
   budget) is observed empty: its usage is its origin's.
4. **No store change.** Usage schema 5, the row key, merge bundle version 3
   and the control contract stay as they are. The Claude collector cache
   version rises (to 27, shared with plans 153 and 154), so the first pass
   re-reads every Claude transcript and the import classifies the replaying
   rows `updated` under their unchanged keys. Peers receive the lower rows
   through the next merge bundle.

`forkedFrom` and a kept origin `sessionId` are read only as replay marks. No
parent link is derived from them here; fork lineage is separate work (plans
154 and 116).

## Consequences

- The first pass after the upgrade lowers the replaying rows (73 rows and
  1,496,170,653 tokens on 2026-12-05). Their calls, tokens, rounds and tools
  drop and their start date moves to their first own record. End date,
  dominant model, first folder and title did not change in any measured row.
- A transcript holding only replayed records, possibly followed by undated
  housekeeping, parses as empty and is retired like any empty transcript
  (ADR 0089). The one such transcript on 2026-12-05 had no stored row.
- A fork's session detail starts at its first own record. This departs from
  ADR 0090's rule that the detail still lists foreign-owned turns: those turns
  exist only in that one transcript, whereas replayed rounds are copies of
  rounds the origin's own detail already shows.
- The rule needs no other file and no store state: pruning the origin, or
  leaving it out by the file budget (ADR 0095), changes nothing, and the
  per-file cache stays valid.
- Residuals, recorded and not fixed here:
  - **Unmarked replays.** Some fork paths write copies without a mark. At the
    first count 119 calls in 9 transcripts stayed counted twice
    (18,278,179 tokens); thirty minutes later, after one new `claude-desktop`
    fork, 126 calls in 11 transcripts (18,921,440 tokens). Such a fork may
    carry a `derived-from` record with `via: fork`, which proves it is a fork
    but not where its copy ends.
  - **An origin never stored.** If an origin was pruned before ai-usage ever
    stored it, the calls its forks replayed count nowhere. On 2026-12-05 every
    marked call's origin was present.
  - **Rows from other machines** change only when their machine exports a
    bundle from this code.
  - **Skill observations stored before the upgrade.** The skill extraction
    stamps a call with its record's `sessionId`. A kept-origin copy carries the
    origin's id and the same `tool_use` id, so it shared the origin's
    observation when the `tool_use` block carries an id; without one, the
    observation key falls back to the record and block index, which this
    decision does not cover. A `forkedFrom` copy carries the fork's id, so a cache 26 pass
    stored a replayed `Skill` call as a declared observation of the fork. The
    upgraded extraction no longer emits it, but the skill store only upserts
    declared observations and never deletes them, so such a row would survive
    and count that invocation twice. On 2026-12-06 no replayed `Skill` call
    carried the fork's id (2 carried the origin's) and the store held 0 such
    rows; that count covered the observations stored under the fork's session
    id only. Removing stale observations would be a store change, outside this
    decision; the count is repeated after the first start.
  - **Format drift.** A third replay encoding would count twice again. A future
    top-level record carrying a foreign `sessionId` without being a replay
    would have its calls dropped. The metadata census of plan 157 packet C is
    the check to repeat after a Claude Code change to resume or fork.

## Rejected alternatives

- **Excluding a copy only while its origin transcript is present.** The fork
  row would grow back when the origin is pruned, while the origin's row stays
  stored (ADR 0089): the double count would return for every pruned origin.
- **An owner chosen across the pass** (first seen, earliest start). Same
  pruning and walk-order dependence, and the cache would need every call key
  of every file.
- **A store-level call ledger.** Usage schema 6 and a bundle change for a share
  the in-record marks already resolve.
- **Time order as evidence.** Measured not to separate replays: 6,897 of the
  7,129 marked copies follow every earlier record in time.
- **A first-call detector with a source warning** for unmarked forks. It found
  7 of the first 9 residual transcripts and would raise a warning on every
  pass, the global data-quality flag this project avoids.

## Evidence

- Seam: [`claude-replayed-records.ts`](../../packages/local-machine/src/claude-replayed-records.ts)
  and its [tests](../../packages/local-machine/src/claude-replayed-records.test.ts).
- Parser and skill extraction:
  [`claude-session-facts.ts`](../../packages/local-machine/src/claude-session-facts.ts),
  tests under "replayed prefix of a forked or resumed session" in
  [`claude-session-facts.test.ts`](../../packages/local-machine/src/claude-session-facts.test.ts).
- Collector: "Claude replayed calls" in
  [`claude-collector-attribution.test.ts`](../../packages/local-collectors/src/claude-collector-attribution.test.ts);
  cache upgrade and analysis parity in
  [`claude-history.test.ts`](../../packages/local-collectors/src/claude-history.test.ts).
- Engine: "a replayed Claude call counts once" in
  [`collected-usage-preservation.integration.test.ts`](../../packages/usage-engine-runtime/src/collected-usage-preservation.integration.test.ts).
- Measurement and design: [plan 157](../../plans/157-claude-replayed-calls-counted-once.md).
