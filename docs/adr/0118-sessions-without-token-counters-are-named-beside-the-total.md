# ADR 0118: Sessions without token counters are named beside the total

- **Status**: Consolidated under [ADR 0018](README.md#collection-and-reporting) (2026-12-12)
- **Date**: 2026-12-07
- **Extends**: 0015 (the API value is a legibility proxy), 0016 (collect everything, present faithfully), 0018 (one canonical number per concept)

## Context

Some collected sessions have no token counters. The Claude collector emits a
session known only from prompt history (model `usage unavailable`,
`packages/local-collectors/src/collectors/claude.ts`), and the Cursor collector
emits a composer without usage (`collectors/cursor.ts`). Both rows carry
`usageUnavailable: true` and zero tokens; the Claude row, and a Cursor row
whose model has no price, also carry `costKnown: false`.

The two report engines disagreed about them in the Overview summary and
campaign items. The pure engine (report-core) already read a model segment
with no tokens as priced, so such a session never made those totals partial.
The SQLite aggregates counted every `cost_known = 0` row, so their totals
marked such a session as a lower bound. That mark was reachable only through
the non-advanced Overview read, which no production caller sends: the web
Overview always asks for the advanced view, which projects the stored rows
through the pure engine. So the live Overview already showed these totals as
an exact figure, or `$0.00` when no session was measured, with nothing said,
although they remain lower bounds of real usage. Pull request #176 aligned the
SQLite aggregates with the pure engine (`partialPriceSql`, now in
`packages/usage-store/src/price-measurement-sql.ts`), and found that the
zero-token unpriced rows it stopped marking are exactly the rows with missing
counters.

The operator decided on 2026-12-07, choosing among three options: "≥" is
reserved for price: it marks only tokens on a model without a price. Sessions
without token counters get their own mention beside the same totals, with the
wording the Models table already uses ("N of M sessions without token
counters"). Pull request #176 is kept and the rule is extended to the groups by
harness, provider and project.

The coordinator then settled two cases the decision left open. Who counts: the
unmeasured sessions, as plan 150's Work volume counts them, so a Codex fork
whose usage its root already holds is not counted when that root is in the same
total. A total made only of unmeasured sessions: it reads "—" with the mention,
not `$0.00`, as the Breakdown's all-usage-unavailable row already does and as
plan 150 rules for Work volume ("Unknown never renders as zero").

## Decision

A report total that includes sessions without token counters (rows collected
with `usageUnavailable`, such as a Claude session known only from prompt
history or a Cursor composer without usage) remains a lower bound of real
usage, and the report says so in words. Beside that total, in the place where
its surface already puts qualifiers, it reads "N of M sessions without token
counters", where M is the session count the surface names for that total and N
counts its unmeasured sessions: the sessions flagged `usageUnavailable`, except
a Codex fork whose usage its root owns when that root is a measured session of
the same total. The fork is recognized by the test plan 150 gives the Work
volume (a Codex session with a declared parent, usage unavailable, a known
cost and no model segments, covered only when its campaign root is measured),
shared by both engines; its zeros mean "counted in the root",
so it lowers nothing. A total with no measured session reads "—" beside the
same sentence, never a zero it does not know. The count is computed at request
time by report-core and mirrored by the SQLite engine (ADR 0018); nothing
stored changes.

On the API value of a report total (Overview, Breakdown, CSV export, CLI
report), "≥", the "Partially measured" state and the "—" of an unknown known
part keep one meaning: some tokens in the total are on a model without a price
(report-core `segmentCostKnown`; usage-store `partialPriceSql`). A session
without token counters has no tokens to price, so it never produces those marks
by itself.

## Consequences

- This is how ADR 0015 ("the value presents as a lower bound where provenance
  is incomplete") and ADR 0016 ("partial aggregates present as explicit lower
  bounds") read for missing counters: the explicit lower bound is the sentence,
  not the symbol.
- The Overview totals carry it now: the headline value, its previous-period
  explanation, the Top sessions campaign rows and the Top session card. A
  headline with no measured session reads "—" and its comparison gives no
  percentage ("No percentage: no session in this period has token counters."),
  unless an earlier reason applies, such as no previous period or a previous
  period that is only partly recorded.
- The group totals follow with the same count (item
  `r9-report-partial-price-one-rule`): the Overview harness rows, the
  Breakdown harness, provider, harness-provider and project rows, the Analysis
  Models table, the Breakdown CSV exports (a `sessions_without_token_counters`
  column) and the CLI report's totals and harness and provider tables. The
  Overview's Top models and the CLI's model table carry no mention. The
  Models table's number leaves covered Codex forks out, so it can be smaller
  than the stored usage-unavailable count. The rule of the Decision's second
  paragraph holds for every group total: a group, on either engine, is
  "partially measured" only when one of its sessions has tokens on a model
  without a price, and the priced and unpriced session counts are unchanged.
  The Work task volume follows (item `r9-150-6-7`).
- Left to a later change: the Overview and Sessions values that still print a
  zero for sessions without token counters, with no mention beside them. The
  Busiest day card reads `$0.00` for a day made only of such sessions, even
  beside a headline that reads "—" for the same range; a Punchcard or calendar
  heatmap cell holding only such sessions reads `$0.00` in its tooltip; the
  session drawer of a campaign made only of such sessions, a one-session
  campaign included, reads "API value $0.00" beside "Usage data: Unavailable".
  The Overview's Pricing coverage also still counts a session without token
  counters whose own row has no price, such as a Claude session known only
  from prompt history, as not fully priced, because it counts a session by its
  own price flag.
- Known boundary, older than this decision: an automated review that the
  filters or the range hide still adds to its campaign's value, but not to its
  session count, so it is in neither N nor M. A campaign whose counted
  sessions all lack token counters can therefore show that review's measured
  value in Top sessions, the Top session card and its Sessions row and drawer,
  while the headline reads "—" for the same range.
- One predicate carries the root-owned fork test:
  `codexForkUsageOwnedByRoot` in `packages/report-core/src/usage-row.ts`, used
  by the Work volume (`packages/usage-store/src/work-thread-session-evidence.ts`)
  and by report-core's `unmeasuredSessionCount`
  (`packages/report-core/src/focused-report-query.ts`). The SQLite engine
  mirrors it with one fragment, `rootOwnedForkCandidateSql`
  (`packages/usage-store/src/focused-report-query-sqlite.ts`); `partialPriceSql`
  lives in `packages/usage-store/src/price-measurement-sql.ts`.
- The Overview read parses `source_row_json` for Codex fork candidates only:
  the frozen 50,000-row read test allows `source_row_json` only inside that
  fragment's guard (gate G1).
- One sentence, one predicate in the web app:
  `sessionsWithoutTokenCountersLabel` and `noMeasuredSession` in
  `apps/web/src/lib/foundation/presentation/report-value.ts`, which the Models
  table also uses.
- Not decided here: the other existing `≥` uses that are not about missing
  counters keep their meaning (a dragged timeline window that leaves out days,
  a Sessions campaign amount that leaves members out, token totals of rows
  marked `partial` per ADR 0090 and 0095, skill counts per ADR 0022, a Work
  volume bounded by its evidence or holding a row marked partial), and the `≥`
  on token totals for missing counters (the Models table's processed tokens,
  the Campaigns page and agent map token totals) is left for a later decision.

## Rejected alternatives

- **"≥" on every total that includes such a session** (ADR 0015 and 0016 as
  written). "≥" would carry two meanings, and a reader could not tell a missing
  price from missing counters.
- **Exact totals with no mention.** They silently complete an aggregate, which
  ADR 0016 forbids.
- **Counting every `usageUnavailable` row.** A covered Codex fork would mark
  nearly every total with Codex sub-agents, for usage the root already holds.
- **`$0.00` for a total with no measured session.** It sums the unknown as
  zero.

## Evidence

- Operator decision of 2026-12-07 and the coordinator decisions of the same
  day (campaign records).
- Pull request #176: the SQLite engine's price rule for sessions without
  tokens, and its finding that zero-token unpriced rows are the rows with
  missing counters.
- Plan 150 (`plans/150-work-thread-volume.md`), "Unmeasured is counted, never
  zero" and "A root-owned Codex fork is covered, not unmeasured".
- The parity test "prices zero-token sessions on unpriced models as the pure
  engine does in every focused aggregate" in
  `packages/usage-store/src/focused-report-query-sqlite.test.ts` compares both
  engines' Overview, including the new counts.
