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
  not part of `SourceControlView`.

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
`finishPublicationJobTransition`, `admitPublicationJob`), with tests in
`source-control.test.ts` and `source-control-state.test.ts`. Plan 132,
packet A.
