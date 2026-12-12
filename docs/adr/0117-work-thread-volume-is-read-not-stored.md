# ADR 0117: A Work task's volume is read, not stored

- **Status**: Consolidated under [ADR 0018](README.md#collection-and-reporting) (2026-12-12)
- **Date**: 2026-12-11
- **Extends**: 0015 (the API value is a legibility proxy), 0016 (collect everything, present faithfully), 0018 (one canonical number per concept)
- **Amends**: 0063 (durable Work threads: a task now shows the volume of its sessions)
- **Cites**: 0050 (Work facts outside the served revision), 0092 (known facts rank a task), 0118 (sessions without token counters are named beside the total)
- **Plan**: [150](../../plans/150-work-thread-volume.md)

## Context

A Work thread (a task in the Work view) gathers sessions across harnesses, but
showed only "N linked sessions · M delegated". It never said how much work the
task took, although the served Session rows the Work read already joins carry
each session's API value as plain columns. Plan 150 verified those columns per
harness shape on synthetic rows, the operator chose to build the figure
(2026-12-05 and 2026-12-07: the API value only, on the task list and the task
summary, a bounded read shown as a lower bound), and the Work read now carries
the volume on every task row (`WorkThreadRow.volume`,
`packages/report-core/src/work-thread-view.ts`).

Three facts shape how the figure can be read honestly:

- A session can be linked to several tasks (`idx_work_thread_active_link` is
  unique per task), and a session a task's branch derives can be linked
  elsewhere as well.
- The Work read does not always reach every session of a task. A linked
  session that resolves to no served row, or to several, is unread (except a
  Claude Desktop session known only from its Desktop record: it is read, with
  no served row). The read is also bounded: at most 20 direct children per
  linked session (`WORK_THREAD_VIEW_BOUNDS.maxEpisodeChildren`), at most 60
  sessions derived from a task's branch (`MAX_BRANCH_SESSIONS_PER_TASK`), at
  most 100 top-level sessions per task (`maxEpisodes`), and no grandchildren.
- Some sessions have no token counters (`usageUnavailable`), some harnesses
  record counters only in part (`partial`), and a Codex fork whose usage its
  root owns is served with zeros and `usageUnavailable`.

## Decision

A task's volume is read at request time from the current served revision,
through the evidence query the Work read already runs. Nothing is stored: no
column, table, projection, cache or served-revision change, and Work facts stay
outside the served revision (ADR 0050).

- **One aggregation.** Each session's measurement is its row's canonical
  `ApiPriceMeasurement`, and the task sums them with
  `combineApiPriceMeasurements` (`workThreadVolumeOf`, ADR 0018). A session's
  price is known when its row's `cost_known` is 1 or its four token counters
  are all zero, so each session's measurement equals `usageRowApiPriceMeasurement`
  of its source row.
- **Same set as the counts.** The volume covers exactly the sessions behind
  "N linked sessions · M delegated", delegated sessions included (ADR 0063).
- **Unmeasured is counted, never zero.** A session the read reached but whose
  usage it cannot state adds nothing to the value and counts as unmeasured: a
  served row flagged `usageUnavailable`, a served row whose values the read
  cannot parse, or a Claude Desktop session known only from its Desktop record
  (in the evidence with no served row and `volume: null`). A session the read
  did not reach is not unmeasured: it makes the read incomplete (below). Following ADR 0118, unmeasured sessions are named
  in words beside the value, "N of M sessions without token counters", where M
  is every session the volume covers (measured, covered forks and unmeasured).
  They never make the value a lower bound by themselves; a task none of whose
  sessions is measured reads "—" with that sentence.
- **A root-owned Codex fork is covered.** A Codex fork whose usage its root
  owns (`codexForkUsageOwnedByRoot`, `packages/report-core/src/usage-row.ts`)
  lowers nothing when its campaign root is a measured session of the same task;
  its marker says it is counted in the root. Otherwise it is unmeasured.
- **Classifier sessions are outside the volume.** Codex classifier (guardian)
  sessions join a campaign only through its root and the Work view neither
  shows nor counts them; the read's campaign check ignores them.
- **Work's own lower bounds.** "≥" on a task's value means one of three gaps,
  each named by the provenance marker beside it: tokens on a model without a
  price (the report's meaning, ADR 0118); an incomplete read (the volume's
  `incomplete`); or a counted session whose counters are partial
  (`partialSessions`). The read is incomplete
  (`packages/report-data/src/work-thread-session-tally.ts`) when the evidence
  is truncated (a linked session that resolves to no served row or to several,
  more than 20 direct children, a child without exactly one served row, more
  than 20 checkouts of a branch, more than 60 branch sessions, or a Claude
  session whose list of delegated sessions is too large or cannot be decoded),
  when the
  assembly leaves sessions out (an episode it cannot build, a parent past its 20
  children, a lineage cycle, a delegated or linked session left unplaced, more
  than 100 top-level sessions), or when a campaign root has more members than
  the read reached, classifier sessions excepted. A lower bound whose known part is zero reads "—".
  A task none of whose sessions could be read at all reads "Usage not measured".
  ADR 0118 does not decide the last two causes (its "Not decided here"); they
  are Work's.
- **Not additive.** No surface sums task volumes: no list, page, band, project
  or report total. Two tasks may count the same session.
- **No ranking effect.** The volume never enters ranking, sorting, filters or
  "ready to close" (ADR 0092).

The copy says "API value" after the figure, never "cost" or "spend"
(ADR 0015). The Pilot, compact row, Timeline and Disk lenses do not show the
volume yet.

## Consequences

- The task list's meta line and the task summary read, for example,
  "3 linked sessions · $12.40 API value · 1 of 3 sessions without token
  counters", with a marker only when a Work lower-bound cause or a covered
  Codex fork needs naming.
- The volume carries what made it partial (`incomplete`, `partialSessions`,
  `unmeasuredSessions`) beside `coverage`, so the presentation names each gap
  without guessing; the Work contract requires every key.
- The bound of 20 direct children is the most frequent cause of a lower bound
  on the operator's store (plan 150, step 0 gate). An unbounded per-campaign
  sum (plan 150, D3 option b) would remove it; it is a follow-up, not decided
  here.

## Rejected alternatives

- **Store the volume with the task.** It would put report data into Work facts
  (ADR 0050) and go stale with every publication.
- **A total over the task list.** It would count shared sessions twice.
- **"≥" for unmeasured sessions.** ADR 0118 reserves the sign for other gaps and
  names missing counters in words; Work follows it.
- **`$0.00` for a task none of whose sessions is measured.** It sums the unknown
  as zero (ADR 0016, 0118).
