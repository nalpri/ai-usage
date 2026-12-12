# ADR 0097: A failed Source publication retries with bounded backoff

- **Status**: Accepted
- **Date**: 2026-12-05
- **Extends**: 0048

## Context

A failed publication attempt does not acknowledge the generations it captured,
so demand stays pending. Source control re-queued the next attempt at once,
with reason `request`, which the settle window never defers. With a durable
failure (a full disk, a projection that fails validation) the single
control-plane worker published in a tight loop: one attempt per event-loop
turn, each holding the writer permit and emitting one failure event.

## Decision

A failed attempt keeps its demand (`CONTEXT.md`, **Source publication**). The
next automatic attempt waits: 1 s after the first failure, doubling to at most
60 s, for at most six automatic retries in a row (1, 2, 4, 8, 16 and 32 s,
about one minute in total). After that only new demand starts an attempt: a
source wake (at most one per source cadence while sources keep changing) or an
explicit request. A success resets the count.

- Explicit requests are never delayed. A request admitted as its own job runs
  at once during a backoff; a request that joined a failing attempt is
  attempted right after it, whatever the retry budget.
- A source wake before the retry is due is refused: the scheduled retry covers
  its data, which is already recorded as demand. A retry timer that outlives
  its backoff (a success or an explicit attempt ended it) admits nothing.
- The wait never runs on the worker or under the writer permit (ADR 0048). The
  publication body stays uninterruptible and only returns its decision; the
  follow-up runs after it on the worker, and a retry sleeps on its own
  interruptible timer fiber, which scope close interrupts.
- The backoff state (`consecutiveFailures`, `retryDueAt`) stays internal: it is
  not part of `SourceControlView`. Each backoff has an identity, the timer
  armed for it carries that identity, and only the open backoff's timer admits
  its retry.
- A command never waits past the last attempt. An attempt settles the waiters
  it captured, and later ones wait for the attempt that follows it; when it
  fails and nothing follows it (the retries are spent and no request joined
  it), every pending waiter fails with it (`SourcePublicationError`,
  `attempt-failed`). That includes a source run that finished during the
  attempt, whose wake the running attempt refused; this happens only with
  more than one source-control worker, since the engine runs one. (Added
  2026-12-05 after review.)
- Any attempt, an explicit one included, waits for RTK savings while RTK is
  enabled, detected and behind the session data, with a run queued or running
  to catch up. That wait ends when an RTK run catches up with every change that
  needs it (whatever its outcome), when RTK is disabled or no longer detected,
  or when its queued run is dropped or a rerun it needs is refused; when an
  attempt is still owed and no publication is queued or running, the step that
  ends it asks for a publication wake through the admission above. (Added
  2026-12-07, amended after review.)
- The admission starts an attempt only while one is owed at that moment: data
  or a request that no successful attempt covered. A wake that arrives after
  another attempt served its demand starts none unless other demand became
  owed in the meantime, so a wake with nothing owed spends no step of the retry
  budget; a pending explicit request is always owed. (Added 2026-12-07 after
  review, amended after review.)

## Consequences

- A durable publication failure costs at most seven attempts in the first
  minute, then one per new demand, instead of a hot loop.
- A transient failure (a busy store, generations that changed during assembly)
  recovers within a second or two.
- Served data can lag by up to the current backoff when a failure clears
  without new demand; an explicit request ends the wait at once.

## Rejected alternative

Retrying forever at a fixed long delay was rejected: a transient failure would
wait the full delay, and a durable one would still attempt indefinitely
without new demand.

## Evidence

`packages/usage-engine-runtime/src/source-control.ts`
(`PUBLICATION_RETRY_BASE_MS`, `PUBLICATION_RETRY_MAX_DELAY_MS`,
`PUBLICATION_MAX_AUTOMATIC_RETRIES`, `followPublicationAttempt`) and
`source-control-state.ts` (`publicationRetryDelayMs`,
`finishPublicationJobTransition`, `admitPublicationJob`,
`publicationDemandPending`), with tests in
`source-control.test.ts` and `source-control-state.test.ts`. Plan 132,
packet A. The last-attempt rule: `settlePublication` in
`source-control-requests.ts`, test "fails a source run whose wake the last
failed attempt refused" in `source-control.test.ts`.
