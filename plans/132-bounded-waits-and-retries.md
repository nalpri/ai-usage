# Plan 132: Bound every wait and every retry

> **Executor instructions**: This plan is six packets (A–F). One packet per
> agent, in the order given in "Packet status". Stay inside the packet's write
> scope. Run every verification command and confirm the expected result before
> moving on. If a STOP condition occurs, stop and report; do not improvise.
> When a packet is done, update this plan's status row in `plans/README.md`
> unless the orchestrator told you it maintains the index.
>
> **Drift check (run first)**:
> `git diff --stat bd020477..HEAD -- packages/usage-engine-runtime/src/source-control.ts packages/usage-engine-runtime/src/source-control-state.ts packages/usage-engine-runtime/src/live.ts packages/usage-engine-runtime/src/source-snapshot-broker.ts packages/usage-engine-runtime/src/delegation.ts packages/local-collectors/src/review-worker-process.ts packages/local-machine/src/bounded-process.ts packages/local-machine/src/machine-config.ts packages/usage-engine-control/src/completion.ts packages/report-core/src/source-control.ts apps/cli/src/usage-engine.ts`
> Plan 131 (events carry the cause) lands before this plan and edits
> `source-control.ts`; its diff there is expected (notably the
> `PublicationAttempt` return type of `runPublicationJobBody`). Re-locate every cited symbol by name. If a
> "Current state" excerpt no longer matches the code for any other reason,
> STOP.

## Status

- **Priority**: P1
- **Effort**: L overall (A M, B S, C S, D S, E S, F L)
- **Risk**: MED (A, F change the engine's scheduling and the way commands
  learn that their work finished; B–E are local)
- **Depends on**: plan 131 (`plans/131-engine-events-carry-the-cause.md`)
  lands first: it rewrites the same publication code in `source-control.ts`
  (its packet A5). Packets B, C and D do not touch that code and may start
  before plan 131 lands. Packet F must follow packet A.
  Plan 145 (engine and store seams) depends on this plan.
- **Category**: bug (reliability)
- **Planned at**: commit `bd020477`, 2026-12-03
- **Origin**: two-pass audit of 2026-12-03 (read-only, main at bd020477)

## Why this matters

The usage engine is a single long-lived process with one control-plane worker
under one writer permit. Five waits in it have no bound: a failed Source
publication re-runs immediately and forever; a stopped review or delegation
worker can keep `end` pending forever when a grandchild holds its stdout; a
delegation start never re-checks a lost job that still holds a reservation; a
config lock whose PID was reused never expires; and the CLI gives up on a
collection after 5 minutes while the engine allows a source run 10. Commands
also learn that their work finished by diffing snapshots, which makes an
explicit `publish` fail at once after any earlier failed attempt. After this
plan every retry has a delay and a ceiling, every wait has a bound, and source
control itself answers "finished and published?".

## Findings covered

| Label | Statement | Resolved by | Audit verification / what this plan confirmed |
|---|---|---|---|
| P05, K02 | A failed publication is requeued at once, no backoff, no attempt bound | Packet A | re-read, not reproduced. Confirmed: `source-control.ts:549-561` requeues on `remainsPending`; `source-control-state.ts:736-756` returns `pending = true` after a failure because `dirtyGeneration > publishedGeneration` stays true. The requeue uses reason `'request'`, which `publicationSettleDecision` never defers (`source-control-state.ts:418`). Only `yieldToHost` separates attempts. |
| K03 (a) | Publication is uninterruptible with no deadline | Dropped (see "Findings re-checked and dropped") | re-read. Confirmed deliberate; no change. |
| K03 (b) | Writer gate has no acquisition timeout | Dropped (see below) | re-read. Waiters are interruptible; holders are bounded. |
| K03 (c) | Source timeout (10 min) exceeds the client completion timeout (5 min) | Packet E (operator decision O1) | re-read. Confirmed: `source-control.ts:128` vs `usage-engine-control/src/completion.ts:11`; `collect-fresh-report` runs several sources one after another (`runtime-command-executor.ts:77-94`). |
| K04 | Review/delegation worker `end` waits for stdout EOF with no bound after the kill | Packet B | re-read, not reproduced. Confirmed `review-worker-process.ts:113-138`. Same defect in `local-machine/src/bounded-process.ts:134-137`, `:191` (settles on `close`, which waits for every stdio pipe). The audit lists the second one under NUM-15 (owned by plan 129); it is the same rule and the same fix, so it is done here. |
| K05 | Delegation `start` never settles lost reservations, unlike review attempts | Packet C | re-read. Confirmed: `delegation.ts:898-963` (`startJob`) goes straight to `assess`; review attempts call `settleLostReservation` before deciding (`review-attempts.ts:470-474`). ADR 0055 requires it: "a new start on the target settles lost reservations first". |
| P08, K21 | Config lock with valid metadata and a live PID never expires | Packet D | re-read. Confirmed `machine-config.ts:104-127`: the 5-minute expiry applies only when metadata is `undefined`. A lock written on another hostname also never expires. |
| ARCH-08 | Source control answers "admitted?" with booleans; callers rebuild "finished and published?" from snapshots | Packet F | re-read. Confirmed `requestPublication` always returns `true` (`source-control.ts:246-252`), `publish` targets `requestedGeneration + 1` (`live.ts:397`), completion is inferred by diffing lifecycles (`source-snapshot-broker.ts:73-81`), and the failure predicate is repeated at `live.ts:267`, `:364`, `:388`, `:403`, `:436`. New evidence found while verifying: see "Current state F". |

## Packet status

| Packet | What | Shares files with | Status |
|---|---|---|---|
| A | Bounded backoff for a failed Source publication | E, F (`source-control.ts`) | TODO |
| B | Bound the end of a stopped child process | none | TODO |
| C | Delegation admission settles lost delegation reservations | none | TODO |
| D | Every config lock expires after a hard age | none | TODO |
| E | One budget relation between a source run and the command that waits for it | A, F (`source-control.ts`, one constant) | TODO (needs operator decision O1) |
| F | Source control resolves each request with a terminal outcome | A, E | TODO (after A) |

B, C and D are independent of everything and may run in parallel with any
packet. A, E and F touch `source-control.ts` and start only after plan 131
has landed; run them in the order A → E → F
(E may also run after F; it changes one constant). Each packet is one
reviewable commit and leaves the repository green.

## Repository rules that apply to every packet

- Two planes (ADR 0009): only `apps/usage-engine` opens the usage store
  read-write. Nothing here changes a store schema or opens a store outside the
  engine. No packet touches `docs/local-store-upgrade.md` concerns.
- Effect code: typed errors, no silent fallback. Biome caps cognitive
  complexity at 20 and non-test files at 1,000 lines. Never add a
  `biome-ignore ... legacy, plan 127` suppression to new code; when a function
  you touch already carries one and your change removes the complexity,
  remove the suppression.
- Extend before adding: each packet names the module that owns its concern.
  Packet F adds one module and says why.
- Wide-event fields belong to plan 131, which lands first. Do not add event
  annotations here; keep the failure cause and classification plan 131 added.
- Tests assert through the state transitions, the `SourceControlService`, the
  delegation service, real child processes or the config file seam, never by
  reading source text. No `.only` / `.skip`.
- New durable decision → ADR with the next free number in `docs/adr/` at
  execution time (0093 is the last on main; never reuse 0086–0088, they
  collide with an unmerged branch). Add its row to the index in
  `docs/adr/README.md`.
- Inside `.claude/worktrees/*` `bun run check` inspects 0 files and reports
  success; run gates from the main checkout or a worktree outside `.claude/`.
  Agent shells may lack `node`; the repository runs on Bun.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| One engine-runtime test file | `cd packages/usage-engine-runtime && bun test src/source-control-state.test.ts` (any `src/*.test.ts`) | all pass |
| Engine-runtime package | `cd packages/usage-engine-runtime && bun test --parallel` | all pass |
| One local-machine test file | `cd packages/local-machine && bun test src/machine-config.test.ts` | all pass |
| One local-collectors test file | `cd packages/local-collectors && bun test src/review-worker-process.test.ts` | all pass |
| One control test file | `cd packages/usage-engine-control && bun test src/completion.test.ts` | all pass |
| One CLI test file | `cd apps/cli && bun test src/usage-engine.test.ts` | all pass |
| Package typecheck | `cd <package> && bun run check` | exit 0 |
| Format and autofix | `bun x ultracite fix` | exit 0 |
| Fast static checks | `bun run check` | exit 0 |
| Lint (incl. package boundaries) | `bun run lint` | exit 0 |
| Typecheck all | `bun run typecheck` | exit 0 |
| All tests | `bun run test` | exit 0 |
| Broad gate | `bun run verify` | exit 0 |

## Git workflow

- Branch: `fix/bounded-waits-and-retries` (one branch, one commit per packet),
  unless the orchestrator gives one branch per packet.
- Commit messages in the repository's style, for example
  `fix(usage-engine): retry a failed publication with bounded backoff`,
  `fix(local-collectors): bound a stopped worker's end after its exit`,
  `fix(delegation): settle lost delegation reservations before admission`,
  `fix(local-machine): expire every config lock after a hard age`.
- Stage explicit paths only; never `git add -A` (peer sessions share the
  worktree). Run `bun x ultracite fix` before committing.
- Commit only if the operator asked. No push, no PR. No AI or tool attribution
  in branch names, commit messages or trailers.

---

## Packet A: Bounded backoff for a failed Source publication (P05, K02)

### Current state A

- `packages/usage-engine-runtime/src/source-control-state.ts` — pure
  transitions of the control state. `finishPublicationJobTransition`
  (`:722-757`) decides whether demand remains:

  ```ts
  // source-control-state.ts:736-738
  const pending =
    state.publication.dirtyGeneration > publishedGeneration ||
    state.publication.requestedGeneration > acknowledgedRequestGeneration;
  ```

  After a failed attempt `publishedGeneration` does not move, so `pending` is
  `true` whenever data was dirty.
- `packages/usage-engine-runtime/src/source-control.ts` — the scheduler and
  workers. After a finished attempt:

  ```ts
  // source-control.ts:549-561
  const remainsPending = yield* modifyControlState(runtime, (state, finishedAt) =>
    finishPublicationJobTransition(state, decision.startedAt, decision.requestTarget, decision.dataTarget, result, finishedAt),
  );
  if (remainsPending) {
    yield* scheduler.ensurePublicationQueued('request');
  }
  ```

  This runs inside `Effect.uninterruptible(runPublicationJobBody(...))`
  (`:615`). A job with reason `'request'` is never deferred
  (`publicationSettleDecision`, `source-control-state.ts:418`). With a durable
  failure (store full, a validation error in the projection) the single worker
  publishes in a tight loop, holding the writer permit on every attempt and
  emitting one failure event per attempt.
- ADR 0048 (`docs/adr/0048-publication-settle-window.md`) governs publication
  scheduling: the settle wait "never runs on the worker or under the writer
  permit"; explicit requests are never deferred. Keep both rules.
- `CONTEXT.md`, **Source publication**: "Requests advance monotonic demand
  even while publication is queued or running; only a successful attempt
  acknowledges the generations it captured." Backoff must not drop demand.
- Existing tests: `source-control-state.test.ts:347-367` ("preserves
  publication demand after failure") and `source-control.test.ts:1560-1581`
  (waits for the first failure only).

### Files in scope A

- `packages/usage-engine-runtime/src/source-control-state.ts`
- `packages/usage-engine-runtime/src/source-control.ts`
- `packages/usage-engine-runtime/src/source-control-state.test.ts`
- `packages/usage-engine-runtime/src/source-control.test.ts`
- `docs/adr/<next>-bounded-publication-retry.md` (create) and its row in
  `docs/adr/README.md`

### Steps A

1. **State.** Add to `InternalPublicationState`:
   `readonly consecutiveFailures: number;` (initial `0` in
   `initialSourceControlState`) and `readonly retryDueAt?: number;`
   (milliseconds; internal only). Do not add either to `sourceControlView`:
   the `SourceControlView` contract in `report-core` stays unchanged (the web
   presentation of publication state is plan 138's).
2. **Retry policy as a pure function.** In `source-control-state.ts` export
   `publicationRetryDelayMs(consecutiveFailures, policy)` where
   `policy = { baseMs, maxDelayMs, maxAutomaticRetries }`. It returns
   `undefined` when `consecutiveFailures > maxAutomaticRetries`, else
   `Math.min(baseMs * 2 ** (consecutiveFailures - 1), maxDelayMs)`.
3. **Finish decision.** Change `finishPublicationJobTransition` to take the
   policy and `finishedAt`, and return a decision type
   `PublicationFinishDecision = { readonly requeue: 'none' } | { readonly requeue: 'now' } | { readonly requeue: 'after'; readonly delayMs: number }`:
   - success: `consecutiveFailures = 0`, clear `retryDueAt`; `requeue: 'now'`
     when `pending` (today's successor behaviour), else `'none'`;
   - failure with an explicit request that arrived during the attempt
     (`state.publication.explicitRequestPending` is `true`: it is cleared at
     start, `source-control-state.ts:708`, and set again only by
     `requestPublicationTransition` when it joins a running job, `:455`):
     `consecutiveFailures + 1`, clear `retryDueAt`, return `'now'` whatever
     the retry budget. That request queued no job of its own and its
     generation lies beyond this attempt's `requestTarget`; without this it
     would wait for the backoff or, once retries are exhausted, never be
     attempted. Use the explicit marker, not `requestedGeneration >
     requestTarget`: a finishing source also advances `requestedGeneration`
     (`:663`), and keying on it would bypass the backoff whenever sources
     are active;
   - other failures: `consecutiveFailures + 1`; when `pending` and the delay
     is defined, set `retryDueAt = finishedAt + delayMs` and return
     `{ requeue: 'after', delayMs }`; otherwise clear `retryDueAt` and return
     `'none'` (retries exhausted; the next new demand starts an attempt).
4. **Admission during a backoff.** In `admitPublicationJob`, refuse
   (`decision: undefined`, state unchanged) a `'source-wake'` job while
   `retryDueAt !== undefined && queuedAt < retryDueAt`: the scheduled retry
   will cover its data, and demand is already recorded in `dirtyGeneration`.
   `requestPublicationTransition` is unchanged: an explicit request is
   admitted at once, as ADR 0048 requires. Also refuse a `'retry'` job when
   `retryDueAt === undefined` (the backoff was ended by a success or an
   explicit attempt) or when no demand is pending (`dirtyGeneration <=
   publishedGeneration && requestedGeneration <= acknowledgedRequestGeneration`).
   Today `admitPublicationJob` refuses only while a job is queued or running
   (`source-control-state.ts:395`), so an obsolete timer would otherwise
   admit a spurious attempt after an explicit success.
5. **A `'retry'` reason.** Extend `PublicationJob['reason']` with `'retry'`.
   In `publicationSettleDecision` replace `job.reason === 'request'` with
   `job.reason !== 'source-wake'`, so a retry is not deferred again.
6. **Schedule outside the uninterruptible region.** In `source-control.ts`:
   - add constants next to the settle constants:
     `PUBLICATION_RETRY_BASE_MS = 1000`, `PUBLICATION_RETRY_MAX_DELAY_MS = 60_000`,
     `PUBLICATION_MAX_AUTOMATIC_RETRIES = 6` (delays 1, 2, 4, 8, 16, 32 s,
     about one minute in total, then one attempt per new demand: at most one
     per source cadence while sources keep changing);
   - add `publicationRetry: FiberHandle.FiberHandle` to
     `SourceControlRuntime` (created like `publicationSettle`, `:194`);
   - plan 131 (packet A5) already changed `runPublicationJobBody` to return
     the module-local union
     `PublicationAttempt = { _tag: 'published'; result } | { _tag: 'failed'; cause }`
     and made `classifyPublicationOutcome` read it. Build on it: make
     `runPublicationJobBody` return `{ attempt: PublicationAttempt, finish: PublicationFinishDecision }`
     (pass `attempt._tag === 'published' ? attempt.result : undefined` to
     `finishPublicationJobTransition`, as plan 131 does) and move the
     follow-up out of `Effect.uninterruptible` into `processPublicationJob`,
     after `runBoundaryEffect` returns: `'now'` →
     `scheduler.ensurePublicationQueued('request')`; `'after'` →
     `FiberHandle.run(runtime.publicationRetry, Effect.interruptible(Effect.sleep(Duration.millis(delayMs)).pipe(Effect.andThen(scheduler.ensurePublicationQueued('retry')), Effect.asVoid)))`;
     `'none'` → nothing. `classifyPublicationOutcome` keeps classifying the
     `attempt` exactly as plan 131 left it (adapt only its input
     projection, `exit.value.attempt`). If plan 131 has not landed, STOP.
   - `cancelJobAfterWriterGateClosed` (`:625-643`) passes the policy and
     ignores the decision (the gate is closed; nothing is retried).
   - On a successful attempt, clear the retry timer
     (`FiberHandle.clear(runtime.publicationRetry)`) in
     `processPublicationJob`; on `'now'` after a failure, clear it as well.
     The admission rule of step 4 is the second guard: a timer that still
     fires finds no `retryDueAt` and is refused.
7. **ADR.** Write the ADR (Status Accepted, Extends 0048): a failed attempt
   keeps its demand; automatic retries back off exponentially from 1 s to
   60 s, at most 6 in a row; after that only new demand (a source wake or an
   explicit request) starts an attempt; explicit requests are never delayed;
   the wait never runs on the worker or under the writer permit. Name the
   constants and the evidence files as ADR 0048 does.

### Tests A

In `source-control-state.test.ts` (model after `:347-367`):
- `publicationRetryDelayMs` returns 1000, 2000, 4000, …, capped at 60 000,
  and `undefined` after the sixth retry.
- a failure with pending demand returns `{ requeue: 'after', delayMs: 1000 }`
  and sets `retryDueAt`; a second consecutive failure returns 2000; a success
  resets `consecutiveFailures` to 0 and clears `retryDueAt`.
- a `'source-wake'` admission before `retryDueAt` is refused; at or after it
  is admitted; an explicit `requestPublicationTransition` during the backoff
  still returns `shouldQueue: true` and `admitPublicationJob(..., 'request')`
  admits it.
- a failure without pending demand returns `'none'`; the existing
  "preserves publication demand after failure" assertions still hold.
- a failure after `requestPublicationTransition` joined the running attempt
  returns `'now'`, also when `consecutiveFailures` already exceeds the retry
  budget; a failure after only a source finish advanced
  `requestedGeneration` returns `'after'`.
- a `'retry'` admission is refused when `retryDueAt` is undefined (after a
  success) and when no demand is pending.

In `source-control.test.ts` with `TestClock` (model after the settle tests at
`:1408-1513`):
- a publication port that always fails, counted with a `Ref`, and
  `sources: new Map()` (no source can wake a publication, as in the test at
  `:1560`; with sources, cadence wakes would add attempts): after the
  first failure no second call happens until `TestClock.adjust(1 s)`; then
  after 2 s, 4 s …; after 7 calls in total, adjusting the clock by 10 minutes
  causes no further call; then `control.requestPublication` causes exactly one
  more call without adjusting the clock.
- a port that fails once then succeeds: the second call happens after 1 s,
  `lastOutcome` becomes `'success'` and `pendingDemand` is `false`.
- scope shutdown during a retry sleep leaves `pendingDemand: true` and ends
  without hanging (model after `:1408`).
- an explicit `requestPublication` made while a failing attempt runs (hold
  the attempt with a `Deferred`, as in `:1515-1557`): after the attempt fails
  the next call happens without adjusting the clock, including when the
  retry budget is already spent.
- a port that fails once, then an explicit `requestPublication` succeeds
  before the 1 s retry is due: after `TestClock.adjust(2 s)` the call count
  is still 2 (the obsolete timer admits nothing).

### Verification A

- `cd packages/usage-engine-runtime && bun test src/source-control-state.test.ts src/source-control.test.ts` → all pass, new tests included.
- `cd packages/usage-engine-runtime && bun test --parallel && bun run check` → exit 0.
- `bun run lint` → exit 0.

### Done criteria A

- [ ] No call to `ensurePublicationQueued` remains inside
      `Effect.uninterruptible` in `source-control.ts`
      (`rg -n "uninterruptible" packages/usage-engine-runtime/src/source-control.ts`
      shows only the publication body and `setEnabled`, and the body no
      longer calls the scheduler).
- [ ] The new tests exist and pass; the ADR file exists and is indexed.

---

## Packet B: Bound the end of a stopped child process (K04)

### Current state B

- `packages/local-collectors/src/review-worker-process.ts` — the one runner
  for review and delegation workers (Claude Code, Codex). `stop()` sends
  SIGTERM, then SIGKILL after `TERMINATE_GRACE_MS` (`:86-101`). `end` reads
  stdout to EOF before it looks at the exit:

  ```ts
  // review-worker-process.ts:113-138
  const stdout = child.stdout;
  if (stdout instanceof ReadableStream) {
    for await (const chunk of stdout) { ... }
  ...
  const exitCode = await child.exited;
  ```

  EOF arrives only when every holder of the pipe closes it. A grandchild that
  inherited stdout (a tool process the harness started) keeps `end` pending
  after the worker itself is dead. Consumers wait on it without a bound:
  `delegation.ts:755-807` (`track`, `settled`), `delegation.ts:1561-1569`
  (`shutdown` awaits every `run.settled`), and the review-attempt service
  likewise. `quiesceStore` (`live.ts:1145-1158`) runs those shutdowns before
  the store is quiesced, so one stuck pipe blocks engine shutdown.
- `packages/local-machine/src/bounded-process.ts` — the runner for `git`,
  `gh`, `acli`. The deadline only sends SIGKILL (`:134-137`); settlement waits
  for `close` (`:191`), which Node emits after every stdio stream closed. The
  Effect form (`runBoundedProcess`, `:219-243`) is interruptible, so source
  runs are already bounded by the source timeout, but the promise form is
  not.
- Exemplar tests: `review-worker-process.test.ts` (real Bun child scripts,
  `spawnScript`, `heldHandler`) and `bounded-process.test.ts` (`script()`
  helper at `:17`).

### Files in scope B

- `packages/local-collectors/src/review-worker-process.ts`
- `packages/local-collectors/src/review-worker-process.test.ts`
- `packages/local-machine/src/bounded-process.ts`
- `packages/local-machine/src/bounded-process.test.ts`

### Steps B

The bound is an **idle** bound after exit, never a wall-clock bound: a
worker's line handler can legitimately wait on the writer gate for minutes
(`onLine` → `onInit` → `transition` → `gated(...)`:
`claude-review-worker.ts:139`, `codex-review-worker.ts:409`,
`review-attempts.ts:386-389`, `delegation.ts:485-500`, `:861-868`; a source
job holds that permit for up to the source timeout, `source-control.ts:650-655`).
Cancelling the reader while a handler runs would drop the buffered result
line, `resultSeen` would stay false (`claude-review-worker.ts:143`, `:188`)
and the outcome would be recorded wrong.

1. In `review-worker-process.ts` add `export const STDOUT_DRAIN_GRACE_MS = 2000;`
   and update the module comment: once the child exited, stdout is read until
   EOF or until a pending read has received nothing for this long; output a
   surviving descendant writes after that is not the worker's and is dropped.
2. Replace the `for await` loop with an explicit reader
   (`const reader = stdout.getReader()`) so it can be cancelled. Track
   `childExited` (set when `child.exited` resolves). Arm the drain timer only
   around a pending `reader.read()` and only when `childExited` is true:
   before each `read()` after exit, start
   `setTimeout(() => reader.cancel().catch(() => undefined), STDOUT_DRAIN_GRACE_MS)`;
   clear it as soon as that `read()` resolves (data or done). When the child
   exits while a `read()` is already pending, arm the timer then. Never arm
   or keep it while `onLine` is running: a handler in progress is always
   awaited and every chunk already received is processed. A cancelled reader
   makes the pending `read()` resolve `done`, the loop ends, and `end`
   proceeds to `await child.exited` (already resolved). Clear the timer with
   the other timers. Keep the overflow path unchanged.
   The idle bound alone never ends against a descendant that writes more
   often than every 2 s. Add `export const STDOUT_DRAIN_CEILING_MS = 10_000;`
   counted from the child's exit, and apply it to read waits only: before
   each `read()` after exit, if the ceiling has passed, cancel the reader
   instead of reading; while a `read()` is pending, its timer is
   `min(STDOUT_DRAIN_GRACE_MS, time left to the ceiling)`. A line handler in
   progress is never cut: the ceiling is checked only between handlers, so
   every chunk already received is still processed.
3. In `bounded-process.ts` add `const STDIO_IDLE_GRACE_MS = 1000;` and a new
   failed cause `'stdio-held'` to `BoundedProcessFailedCause` (doc: "the
   process exited but a descendant kept its output pipes open"; no caller
   switches on `failure` exhaustively today, `rg -n "\.failure" packages
   --glob '!*.test.ts'` shows only unrelated fields). Listen to
   `child.once('exit', ...)`; from then on keep an idle timer that is
   restarted by every `stdout` and `stderr` `data` event. When it fires
   before `close`: destroy both streams and settle with
   `aborted ?? failure ?? failedProcess('stdio-held')`, i.e. a reject. An
   exit before `close` therefore never resolves as success with stdout that
   may be truncated (a blocked event loop can fire the timer before pending
   data is read; the worst case is then a typed failure, never a short
   success). Add `const STDIO_DRAIN_CEILING_MS = 5000;` counted from `exit`:
   a second timer, never restarted, settles the same way when it fires
   before `close`, so a descendant writing more often than the idle grace
   cannot keep the call pending (this runner has no line handler, so the
   ceiling applies to the whole post-exit wait). The `close` path is
   unchanged. Clear both timers in `finish`.
   Update the header comment ("a deadline and an output ceiling, both
   enforced with SIGKILL") to add that settlement never waits more than the
   idle grace after the process exits.
4. Do not change the kill strategy (no process-group kill): signalling
   descendants changes what a stop does to a harness's tools and belongs to
   plan 136 (worker launch hardening) if wanted.

### Tests B

- `review-worker-process.test.ts`: a child script spawns a grandchild with
  inherited stdout that sleeps 30 s (`Bun.spawn([process.execPath, '-e', 'setTimeout(() => {}, 30_000)'], { stdout: 'inherit', stderr: 'ignore', stdin: 'ignore' })`),
  prints the grandchild pid as one line, then waits. `stop('cancel')`; assert
  `end` resolves within `TERMINATE_GRACE_MS + STDOUT_DRAIN_GRACE_MS + 2000`
  ms with `stop: 'cancel'` and that the pid line was delivered to `onLine`.
  Kill the grandchild in `finally` (`process.kill(pid, 'SIGKILL')` inside a
  try).
- Same file: a child that prints two lines, starts such a grandchild and
  exits 0 on its own: `end` resolves with `exitCode: 0`, `stop: null`, both
  lines delivered.
- Same file, the regression for a slow handler: a child prints an init line
  and a result line, then exits 0 (no grandchild); `onLine` blocks on the
  first line for `STDOUT_DRAIN_GRACE_MS + 1000` ms (a `heldHandler` released
  by a timer). Assert both lines are delivered, in order, and `end` resolves
  with `exitCode: 0`.
- `bounded-process.test.ts`: `executeBoundedProcess` with a script that
  prints a line, starts the same grandchild and exits 0 rejects within 3 s
  with `kind: 'failed'`, `failure: 'stdio-held'` (never resolves as success);
  with `timeoutMs: 200` and a parent that hangs after starting the
  grandchild, it rejects with `kind: 'timed-out'` within 3 s. A script that
  writes about 1 MiB in many chunks and exits without a grandchild still
  resolves with the full stdout (the idle timer is restarted by data). Kill
  the grandchild in `finally`.
- Both files, the ceiling: a grandchild with inherited stdout that writes a
  line every 500 ms forever (`setInterval(() => console.log('tick'), 500)`).
  The worker runner's `end` resolves within `STDOUT_DRAIN_CEILING_MS + 2000`
  ms after the parent exits; `executeBoundedProcess` rejects with
  `failure: 'stdio-held'` within `STDIO_DRAIN_CEILING_MS + 2000` ms. Kill
  the grandchild in `finally`.

### Verification B

- `cd packages/local-collectors && bun test src/review-worker-process.test.ts && bun run check` → pass.
- `cd packages/local-machine && bun test src/bounded-process.test.ts && bun run check` → pass.
- Run each new test file 5 times in a row (`for i in 1 2 3 4 5; do bun test src/<file>; done`) → no failure (timing stability).

### Done criteria B

- [ ] The eight new tests pass; no existing test of either file changed its
      expected outcome.
- [ ] `rg -n "for await \(const chunk of stdout\)" packages/local-collectors/src/review-worker-process.ts` → no match.

---

## Packet C: Delegation admission settles lost delegation reservations (K05)

### Current state C

- ADR 0055 (`docs/adr/0055-review-attempt-reservation-scope-and-harness-guarantee.md:17-33`):
  a lost row keeps its reservation until evidence releases it; "a new start
  on the target settles lost reservations first and otherwise refuses".
  ADR 0077 applies the same rule to delegation jobs ("a lost job keeps its
  reservations until process evidence releases it (ADR 0055)").
  `packages/usage-store/src/review-reservations.ts:22-25`: lost rows are
  released only through their family's evidence paths, never by age.
- Review attempts follow it (`review-attempts.ts:470-474`, helper
  `settleLostReservation` at `:264-304`).
- Delegation releases a lost job only at startup recovery (`recoverLost`,
  `delegation.ts:1510-1555`, when the scan was `absent` at that moment) and in
  `cancel` on a lost job (`delegation.ts:1307-1331`). `startJob`
  (`delegation.ts:898-963`) and `admitReview` (`delegation.ts:1213-1279`)
  never look. A job lost while its process still ran stays reserved after
  the process ends, and every start on that target or pool is refused until
  the operator cancels the lost job by hand.

  ```ts
  // delegation.ts:1314-1330 (inside cancel)
  const scan = job.launchMarker === null ? null : await findProcesses(job.launchMarker);
  if (scan?.kind === 'absent') {
    await gated(() => Effect.runPromise(releaseDelegationJobReservation({ ..., evidence: 'process-absent', jobId: job.jobId })), signal);
    report(`usage-engine delegation=released job=${job.jobId} evidence=process-absent`);
    return answer('already-ended', job.state);
  }
  ```

### Files in scope C

- `packages/usage-engine-runtime/src/delegation.ts`
- `packages/usage-engine-runtime/src/delegation.test.ts`

### Steps C

1. Extract the scan-and-release from `cancel` into one function inside the
   service, `settleLostDelegationJob(job, signal): Promise<'released' | 'held'>`
   for a lost job with `releasedAt === null`: `'released'` when the scan is
   `absent` and the release was written, `'held'` when the launch marker is
   missing, the scan finds the process, or the process table is unreadable.
   `cancel` calls it and keeps its answers exactly (`already-ended` /
   `not-cancellable-lost`).
2. Add `settleLostDelegationJobs(machineId, signal)`: read this machine's jobs
   in state `lost` with `releasedAt === null` through `queryDelegationJobs`
   (limit `RESERVATION_READ_LIMIT`, like `liveJobs`), and call
   `settleLostDelegationJob` for each. Skip a job this engine still tracks in
   `runs` (its pipe is open; its end will release it through
   `outcome-recorded-late`).
3. Call `settleLostDelegationJobs` in `startJob` after the idempotency and
   `retryOf` checks and before `assess` (`:943`), and in `admitReview` before
   its `assess` (`:1234`). Check `signal?.throwIfAborted()` after it.
4. Lost review attempts are not settled here: their family settles them
   (`review-attempts.ts`), and the delegation service has no dependency on
   the review-attempt service (the dependency runs the other way,
   `live.ts:1102-1110`). A delegation refused by a lost review attempt still
   names it in the refusal; that is unchanged.

### Tests C

In `delegation.test.ts` (model after the test at `:744`, which already uses
`scanAbsent` / `scanFound`):
- a job started by engine 1 (fake adapter that keeps running), engine 2 with
  a `findProcesses` that answers `found` during `recoverLost`, then `absent`:
  after `recoverLost` the job is `lost` with `releasedAt: null`; a new
  `engine2.start` on the same target releases it
  (`releaseEvidence: 'process-absent'`) and is not refused for
  `target-reserved`.
- same set-up with `findProcesses` always `found`: the new start is refused
  (`target-reserved` or `pool-busy`) and the lost row stays held.
- a lost job without a launch marker stays held after a start.

### Verification C

- `cd packages/usage-engine-runtime && bun test src/delegation.test.ts` → pass.
- `cd packages/usage-engine-runtime && bun test --parallel && bun run check` → exit 0.

### Done criteria C

- [ ] `releaseDelegationJobReservation(` with `evidence: 'process-absent'`
      appears in one function used by `cancel`, `startJob` and `admitReview`
      (the startup path in `recoverLost` may keep its own call, it records a
      scan taken before marking rows lost).
- [ ] The three new tests pass; the test at `:744` passes unchanged.

---

## Packet D: Every config lock expires after a hard age (P08, K21)

### Current state D

- `packages/local-machine/src/machine-config.ts` serialises writes of
  `machine.json` and `config.json` across processes (the engine and the web
  server both write `config.json`) with a lock file.

  ```ts
  // machine-config.ts:30-31
  const configLockAcquireTimeoutMs = 15_000;
  const configLockHardExpirationMs = 5 * 60_000;
  // machine-config.ts:118-122
  const ownerExited = metadata?.hostname === os.hostname() && !localProcessIsAlive(metadata.pid);
  const malformedLockExpired = metadata === undefined && Date.now() - lockStat.mtimeMs >= configLockHardExpirationMs;
  if (!(ownerExited || malformedLockExpired)) {
    return false;
  }
  ```

  A lock with valid metadata whose PID now belongs to another process, or
  whose hostname differs from the current one (hostname change, shared home),
  is never removed: every config write fails after 15 s until someone deletes
  the file by hand.
- Every holder keeps the lock only for one parse, one pure update and one
  atomic rename (`updateAiUsageConfig`, `:615-635`; callers in
  `live.ts:818-839`, `:1022`, `delegation.ts:1407` (hash only),
  `skills-config.ts:27`). The holder's release already checks file identity
  before unlinking (`removeConfigLockIfUnchanged`, `:56-67`), so removing an
  expired lock never makes its old holder delete a newer one.
- Existing test: `machine-config.test.ts:142-172` ("recovers a config lock
  left by an exited local process").

### Files in scope D

- `packages/local-machine/src/machine-config.ts`
- `packages/local-machine/src/machine-config.test.ts`

### Steps D

1. Set `configLockHardExpirationMs = 60_000` and apply it to every lock: a
   lock is stale when its owner exited (unchanged rule) or when
   `Date.now() - lockStat.mtimeMs >= configLockHardExpirationMs`, whatever its
   metadata. Rename `malformedLockExpired` to `lockExpired`.
2. Add a one-line comment on the constant: a holder keeps the lock for one
   parse and one atomic rename (milliseconds); a minute-old lock has no live
   holder, whatever its PID says (PIDs are reused).
3. Do not import the process start-time helper from
   `usage-engine-control/node`: `local-machine` does not depend on that
   package, and the age rule alone covers PID reuse and hostname changes.
4. **A holder that lost its lock must not write.** Today the holder writes
   without re-checking (`withConfigFileLock` calls `update()` at `:169`, and
   the writers call `writeJsonAtomically` inside it: `:324-…`, `:377-…`,
   `:625-633`, `:646-648`). An updater may await (`AiUsageConfigUpdater`
   returns a promise, `:614`; `delegation.ts:1407` awaits a hash), and a
   process can be paused (suspend, debugger, a blocked event loop). A holder
   stalled past the 60 s age would lose its lock to a second writer, then
   resume and overwrite that writer's commit. Fix:
   - add `class ConfigLockLostError extends Error` (name
     `'ConfigLockLostError'`, message names the config file, never its
     content) in `machine-config.ts`;
   - `withConfigFileLock` passes the update a synchronous
     `assertLockHeld(): void` that `fs.lstatSync(lockPath)` and throws
     `ConfigLockLostError` unless the file exists, is a regular file and
     `sameFileIdentity` with the holder's `lockIdentity`;
     `enqueueAiUsageConfigUpdate` forwards it;
   - every writer calls `assertLockHeld()` immediately before
     `writeJsonAtomically`, with no `await` between the two calls. The
     existing `machineConfigError` mapping turns the throw into the typed
     `LocalHistoryError` with the error as `cause`.
   Remaining window (state it in the code comment): between the
   synchronous `lstatSync` and `renameSync` no other code of this process
   runs; another process can take the lock in between only if this process
   is suspended for over 60 s between two consecutive system calls. That is
   accepted.

### Tests D

In `machine-config.test.ts`, next to `:142`:
- a lock whose metadata names `process.pid` (alive) and the current hostname,
  with its mtime set 61 s in the past (`utimesSync`), is replaced: an
  `updateAiUsageConfig` succeeds within the test and the directory then lists
  only `config.json`.
- a fresh lock (current mtime) naming `process.pid` is honoured: start the
  update without awaiting it, assert it is still pending after 200 ms
  (`Promise.race` with a 200 ms timer), then delete the lock file and assert
  the update resolves (the acquire loop retries every 10 ms).
- a lock naming another hostname and an old mtime is replaced.
- a paused holder does not overwrite a newer commit: update 1's updater
  awaits a promise the test controls; while it waits, the test sets the
  lock's mtime 61 s in the past (`utimesSync`) and runs update 2 from a
  subprocess (`packages/local-machine/src/testing/machine-config-subprocess.ts`,
  as the concurrency test above does), which succeeds. The test then
  releases update 1: it rejects (a `LocalHistoryError` whose cause is a
  `ConfigLockLostError`), and `config.json` holds update 2's value. (A
  subprocess is needed because both updates in one process would be
  serialised by `aiUsageConfigUpdateTails`, `:200-216`.)

### Verification D

- `cd packages/local-machine && bun test src/machine-config.test.ts && bun run check` → pass.

### Done criteria D

- [ ] `rg -n "metadata === undefined && Date.now" packages/local-machine/src/machine-config.ts` → no match.
- [ ] New tests pass; `:142` passes unchanged.
- [ ] Every `writeJsonAtomically(` call inside a lock holder in
      `machine-config.ts` is directly preceded by `assertLockHeld()`
      (`rg -n -B1 "writeJsonAtomically\(" packages/local-machine/src/machine-config.ts`).

---

## Packet E: One budget relation between a source run and its waiting command (K03 c)

### Current state E

- `packages/usage-engine-runtime/src/source-control.ts:128`:
  `const DEFAULT_SOURCE_TIMEOUT = Duration.minutes(10);` The live composition
  passes no `sourceTimeout` (`live.ts:135-148`), so 10 minutes applies.
- `packages/usage-engine-control/src/completion.ts:11`:
  `export const USAGE_ENGINE_COMMAND_COMPLETION_TIMEOUT_MS = 5 * 60_000;`
  It is both the default and the maximum accepted `timeoutMs` (`:51-62`). On
  timeout the client cancels the command (`:131-150`); for interruptible
  commands (`run-source`, `run-all-enabled`, `collect-fresh-report`,
  `detect-all`, `runtime-command-policy.ts:29-48`) the engine abandons its
  wait, while an admitted source job keeps running.
- `apps/cli/src/usage-engine.ts:263-270`: the foreground engine deadline
  defaults to and is capped by the same 5 minutes; past it the CLI terminates
  the foreground engine (`:320-339`), which kills a source run still in
  progress.
- `collect-fresh-report` runs its sources one after another
  (`runtime-command-executor.ts:77-94`), each bounded by the source timeout.
- Liveness does not depend on the completion deadline: the event stream has
  a 15 s idle timeout (`usage-engine-control/src/client.ts:79`).
- `packages/report-core/src/source-control.ts:433-447` holds
  `sourceControlBounds`, imported by both the engine runtime and the control
  package (both depend on `report-core`; the control package depends on
  nothing else).

### Operator decision O1 (required before packet E)

What should a CLI collection wait for when one source is slow?

- **A (recommended)**: the collection commands (`run-source`,
  `run-all-enabled`, `collect-fresh-report`, `detect-all`) get a completion
  ceiling of `sourceRunTimeoutMs + 2 min` (12 min) in both daemon and
  foreground modes; every other command keeps 5 minutes. One slow source (a
  cold first collection of a large history) can finish; several slow sources
  in one `collect-fresh-report` can still exceed it and get a timeout. The
  relation is encoded once and tested.
- **B**: lower the source timeout to 4 minutes, below every client deadline.
  Simple, but a source that legitimately needs longer (cold collection) is
  cut on every run, by the daemon as well, and may never complete.
- **C**: keep both numbers; only change the CLI timeout message to say the
  engine keeps collecting. Truthful, but a CLI-only operator (foreground
  engine) still has a slow source killed at 5 minutes on every invocation.

Default if the operator does not answer: do not execute packet E; report it
as waiting for O1. The steps below implement option A; for B, replace steps
2–3 with lowering `sourceRunTimeoutMs` to `4 * 60_000` and keep step 1 and
the relation test; for C, implement only step 1 and the CLI message.

### Files in scope E

- `packages/report-core/src/source-control.ts`
- `packages/usage-engine-runtime/src/source-control.ts` (one constant)
- `packages/usage-engine-control/src/completion.ts`
- `packages/usage-engine-control/src/completion.test.ts`
- `apps/cli/src/usage-engine.ts`
- `apps/cli/src/usage-engine.test.ts`

### Steps E

1. Add `sourceRunTimeoutMs: 10 * 60_000` to `sourceControlBounds` and set
   `DEFAULT_SOURCE_TIMEOUT = Duration.millis(sourceControlBounds.sourceRunTimeoutMs)`
   in `source-control.ts`. One number, one owner.
2. In `completion.ts` (the module that owns completion deadlines), export
   `usageEngineCommandCompletionCeilingMs(command: UsageEngineCommand): number`:
   `sourceControlBounds.sourceRunTimeoutMs + 120_000` for the four collection
   commands, `USAGE_ENGINE_COMMAND_COMPLETION_TIMEOUT_MS` for the rest. Use it
   as the default and the maximum of `timeoutMs` in
   `executeUsageEngineCommandToCompletion`. `completion.ts` is already a
   reviewed export (`tools/package-boundary-reviewed-rules.ts:331-341`); adding
   a named export to it does not change the subpath list.
3. In `apps/cli/src/usage-engine.ts`, make the foreground deadline per
   command: default `usageEngineCommandCompletionCeilingMs(command)`; an
   injected `foregroundDeadlineMs` (tests) must stay positive and not exceed
   that ceiling.

### Tests E

- `completion.test.ts`: `usageEngineCommandCompletionCeilingMs({ command: 'run-source', sourceId: 'claude.sessions' })`
  is greater than `sourceControlBounds.sourceRunTimeoutMs`; for
  `{ command: 'publish' }` it equals 5 minutes;
  `executeUsageEngineCommandToCompletion` accepts `timeoutMs: 11 * 60_000`
  for `run-source` (it proceeds to the event stream of the fake control) and
  rejects it with "options are invalid" for `set-machine-label`. Model after
  the existing tests at `:54` and `:99`.
- `usage-engine.test.ts`: the foreground deadline validation accepts the
  collection ceiling for a collection command and rejects it for another
  command (use the existing option-validation tests as the pattern).

### Verification E

- `cd packages/usage-engine-control && bun test src/completion.test.ts && bun run check` → pass.
- `cd apps/cli && bun test src/usage-engine.test.ts && bun run check` → pass.
- `cd packages/usage-engine-runtime && bun test --parallel` → pass.
- `bun run lint` → exit 0 (boundary checks).

### Done criteria E

- [ ] `rg -n "Duration.minutes\(10\)" packages/usage-engine-runtime/src/source-control.ts` → no match.
- [ ] The relation test exists and passes.

---

## Packet F: Source control resolves each request with a terminal outcome (ARCH-08)

### Current state F

- `packages/usage-engine-runtime/src/source-control.ts:106-119` —
  `SourceControlService` answers admission only:
  `requestPublication: Effect.Effect<boolean>` (always `true`, `:246-252`),
  `runNow: (...) => Effect.Effect<boolean, SourceControlCommandError>`
  (`false` when it joins a queued or running job, `:697-701`),
  `detectSource`, `runAllEnabled` (a count).
- `packages/usage-engine-runtime/src/live.ts:93-466`
  (`createTerminalSourceControlPort`) rebuilds "finished and published"
  from snapshots:

  ```ts
  // live.ts:395-408
  const publish = async (signal?: AbortSignal): Promise<SourceControlView> => {
    const before = await currentSnapshot(signal);
    const target = before.publication.requestedGeneration + 1;
    await run((service) => service.requestPublication, signal);
    await currentSnapshot(signal);
    return await waitForSnapshot(
      (snapshot) => snapshot.publication.acknowledgedRequestGeneration >= target,
      (snapshot) =>
        snapshot.publication.acknowledgedRequestGeneration < target && snapshot.publication.lastOutcome === 'failed'
          ? new Error('The usage engine publication failed.')
          : undefined,
      signal,
    );
  };
  ```

  `+ 1` is right only because `requestPublicationTransition` adds exactly one
  (`source-control-state.ts:456`); a source finishing in between also adds one
  (`:663`), so `target` can be met by demand that is not this request's.
- **Defect found while verifying (re-read, not reproduced)**:
  `startPublicationJobTransition` never resets `lastOutcome`
  (`source-control-state.ts:704-719`). After any failed attempt,
  `lastOutcome` stays `'failed'` until a success. A `publish` command arriving
  then evaluates its failure predicate on the first snapshot after its own
  request, sees `ack < target` and `lastOutcome === 'failed'`, and throws
  before its own attempt has run. `waitForPublicationSettled`
  (`live.ts:263-271`, used by `runSource` at `:297`) has the same problem.
  Packet A's backoff lengthens the window in which this happens, which is why
  F follows A.
- Completion of a source run is inferred by the broker: a source counts as
  completed when one published snapshot shows it running and the next shows
  it not running (`source-snapshot-broker.ts:73-81`). Snapshots older than
  the latest are dropped (`:69-71`), and `currentSnapshot` publishes direct
  `getSnapshot` reads, so a fast run whose running snapshot arrives after a
  later direct read is never counted; `waitForSourceTerminal`
  (`live.ts:273-298`) then waits for the next run of that source. (Re-read,
  not reproduced.)
- The failure predicate is written five times (`live.ts:267`, `:364`, `:388`,
  `:403`, `:436`). The test fixture fakes all nine service members and builds
  generation numbers by hand (`live.test.ts:67-102`).
- The engine-facing port `UsageEngineSourceControlPort`
  (`runtime.ts:74-89`) already promises terminal semantics ("Resolves only
  after the requested publication is terminal", "Resolves after this source
  and its dependent publication are terminal"). That port does not change in
  this packet; only how `live.ts` keeps the promise.
- `source-control.ts` is 825 lines; Biome caps non-test files at 1,000.

### Files in scope F

- `packages/usage-engine-runtime/src/source-control.ts`
- `packages/usage-engine-runtime/src/source-control-requests.ts` (create)
- `packages/usage-engine-runtime/src/source-control-state.ts` (only if a
  decision type needs a field, e.g. the request generation)
- `packages/usage-engine-runtime/src/live.ts` (lines 93–466 only)
- `packages/usage-engine-runtime/src/source-snapshot-broker.ts`
- `packages/usage-engine-runtime/src/source-control.test.ts`
- `packages/usage-engine-runtime/src/source-control-state.test.ts`
- `packages/usage-engine-runtime/src/live.test.ts`

### Interface (binding)

Replace the admission booleans with terminal operations on
`SourceControlService`:

```ts
export interface PublicationOutcome {
  readonly changed: boolean;
  readonly publishedAt?: string;
  readonly revision?: string;
}

export class SourcePublicationError extends Data.TaggedError('SourcePublicationError')<{
  readonly reason: 'attempt-failed' | 'writer-closed';
}> {}

export type SourceRunOutcome =
  | { readonly kind: 'completed'; readonly lastOutcome: SourceLastOutcome; readonly publication: PublicationOutcome | null }
  | { readonly kind: 'cancelled' };   // autonomous admission closed or the job was dropped before it ran

export interface SourceControlService {
  readonly changes: Stream.Stream<SourceControlView>;          // unchanged: display only
  readonly getSnapshot: Effect.Effect<SourceControlView>;       // unchanged
  /** Records one request; resolves when an attempt that captured it succeeded, fails when one failed. */
  readonly publish: Effect.Effect<PublicationOutcome, SourcePublicationError>;
  /** Admits or joins one run; resolves after it and, when it changed served inputs, the publication covering them. */
  readonly runSource: (sourceId: CollectionSourceId) => Effect.Effect<SourceRunOutcome, SourceControlCommandError | SourcePublicationError>;
  readonly detectSource: (sourceId: CollectionSourceId) => Effect.Effect<SourceRunOutcome | null, SourcePublicationError>; // null: not admitted
  readonly runAllEnabled: Effect.Effect<ReadonlyMap<CollectionSourceId, SourceRunOutcome>, SourcePublicationError>;
  readonly detectAll: Effect.Effect<ReadonlyMap<CollectionSourceId, SourceRunOutcome>, SourcePublicationError>;
  readonly setEnabled: (sourceId: CollectionSourceId, enabled: boolean) => Effect.Effect<SourceRunOutcome | null, SourceControlCommandError | SourcePublicationError>;
  readonly stopAutonomousCollection: Effect.Effect<void>;
}
```

`requestPublication`, `runNow` and the boolean `detectSource` are deleted.
The existing internal `scheduler.requestPublication` used at startup
(`source-control.ts:798-809`) stays internal.

New module `source-control-requests.ts` (reason: `source-control.ts` would
pass the 1,000-line cap, and request bookkeeping is a separate concern from
scheduling): a registry of `Deferred`s owned by one source-control runtime:
- per source: the deferred of the in-flight job (queued or running); a join
  reuses it; admission creates it;
- publication request waiters keyed by the request generation returned by
  `requestPublicationTransition` (return it in the decision; never compute
  `+ 1` outside the transition);
- publication data waiters keyed by the new
  `SourceFinishDecision.publicationWaitGeneration` (rule 4).

Resolution rules (each is a test):
1. Publication attempt succeeds with `requestTarget`/`dataTarget`: resolve
   request waiters with generation ≤ `requestTarget` and data waiters with
   generation ≤ `dataTarget`.
2. Publication attempt fails: fail exactly those waiters with
   `SourcePublicationError({ reason: 'attempt-failed' })`. Waiters with a
   higher generation (arrived during the attempt) wait for the successor or
   the packet A retry. A stale `lastOutcome` never fails a new waiter.
3. Writer gate closed (`cancelJobAfterWriterGateClosed`): fail the covered
   waiters with `reason: 'writer-closed'`; source deferreds of cancelled jobs
   resolve `{ kind: 'cancelled' }`.
4. Source job finished. `needsPublicationWake` is
   `servedProjectionChanged || releasedRtkDependency`
   (`source-control-state.ts:678`), but `publicationDataGeneration` is set
   only when `servedProjectionChanged` (`:682`): an RTK run that changed
   nothing but released a producer's pending dependency (`:637-640`) wakes a
   publication with no data generation of its own. So:
   - when `publicationDataGeneration` is defined, attach to the data waiter
     for it (RTK dependency included: the publication runs only after RTK,
     `startPublicationJobTransition` `:693-703`);
   - when it is undefined and `releasedRtkDependency` is true, attach to the
     data waiter for `state.publication.dirtyGeneration` at finish (the
     producer data this release lets through). Add that value to
     `SourceFinishDecision` as `publicationWaitGeneration`, defined in both
     cases (equal to `publicationDataGeneration` in the first), so the
     registry keys on one defined number and never computes it;
   - when `needsPublicationWake` is false, resolve with `publication: null`.
5. A stale-policy skip that requeues (`startSourceJobTransition`
   `staleRequeue`) moves the deferred to the requeued job; a cancelled queued
   job (`cancelQueuedSourceJobTransition`) resolves `{ kind: 'cancelled' }`.
6. Scope close interrupts every pending deferred (`Deferred.interrupt`), so
   no caller hangs on disposal.

### Steps F

1. Write `source-control-requests.ts` and its unit tests through the service
   (not internal calls): the six resolution rules above.
2. Wire it into `source-control.ts`: admission, finish, publication finish,
   writer-gate cancel, scope finalizer. Keep the wide-event boundaries as they
   are (ADR 0001: a boundary starts only after the start transition admits a
   job).
3. Rewrite `createTerminalSourceControlPort` in `live.ts` on the new
   operations: `publish`, `runSource`, `redetectAndRunSource`,
   `runAllEnabled`, `detectAll`, `setSourceEnabled` each await their outcome
   and translate it: `SourceRunOutcome.lastOutcome` `failed`/`timed-out` →
   the existing `UsageEngineSoftSourceError` (same `reason` values);
   `SourcePublicationError` → `new Error('The usage engine publication failed.')`
   (same message as today, so command error codes do not change); a
   `SourceControlCommandError` with `disabled`/`not-detected` keeps today's
   mapping (`live.ts:309-321`). Each still returns the latest snapshot
   (`currentSnapshot`) for the callers that need a `SourceControlView`.
   `start()` (`live.ts:201-234`) may keep its snapshot loop; convert it only
   if it shrinks.
4. Delete what the change leaves unused: `TERMINAL_SOURCE_OUTCOMES`,
   `publicationIsSettled` if unused, `waitForSnapshot`,
   `waitForPublicationSettled`, `waitForSourceTerminal`, and from
   `source-snapshot-broker.ts` the completion counting
   (`completionGeneration`, `completionGenerations`,
   `sourceCompletionGenerations`, the lifecycle diff in `publish`). The broker
   keeps `latest`, `changes`, `publish`, `failStream`, `close`.
5. Update `live.test.ts`: replace the nine-member fake
   (`sourceControlFixture`, `:84-102`) with a fake of the new interface whose
   outcomes the test resolves; keep each behavioural test's intent (coalesced
   source run then publication, abort during detection, foreground run-all,
   policy change coalesced into one publication).
6. Update the existing `source-control.test.ts` tests that call the deleted
   or now-terminal operations. At `bd020477` they are: `runNow` at `:678`,
   `:711`, `:793`, `:1386`; `runAllEnabled` at `:679`; `detectAll` at
   `:1017`; `detectSource` at `:1230`, `:1233`, `:1297`, `:1299`, `:1309`;
   `requestPublication` at `:1232`, `:1308`, `:1499`, `:1538-1539`;
   `setEnabled` at `:550`, `:794`, `:853` (already forked), `:908`, `:963`,
   `:964` (re-locate with
   `rg -n "runNow|requestPublication|detectSource|detectAll|runAllEnabled|setEnabled\(" packages/usage-engine-runtime/src/source-control.test.ts`).
   These calls used to return at admission; the terminal versions return
   only after the run and its publication. Where the test continues while
   that work is pending (held writer permits, blocked runs, the ADR 0048
   settle tests at `:1195-1513`, the chained runs at `:1386`), fork the
   terminal effect with `Effect.forkChild` at the same point and join it
   where the test already waits for the outcome. Replace a boolean admission
   assertion by the equivalent observation: `toBe(true)` (admitted) → the
   source shows `lifecycle: 'queued'` or `'running'` in `getSnapshot` right
   after the fork; `toBe(false)` at `:793` (joined) → the forked
   `runSource` resolves with the same outcome as the run it joined. Every
   other assertion of these tests stays as it is; if one has to change its
   expected value (an ordering, a count, a revision), STOP and report.

### Tests F

New, in `source-control.test.ts` (real `createSourceControl` with fake
sources and publication ports, as the existing tests do):
- `publish` after a failed attempt resolves with the next successful
  attempt's revision (regression for the stale `lastOutcome`).
- two `publish` calls joining one running attempt both resolve with that
  attempt's revision when it captured both, and the second waits for the
  successor when it arrived after the start.
- `runSource` on a source that is already running joins the job and resolves
  once, with the same outcome as the admitting call.
- `runSource` of a fast source that changed served inputs resolves only after
  the publication covering its data generation, including when RTK must run
  first (model after "orders producer, RTK, and coalesced publication with
  one worker", `:1026`).
- `runSource('rtk.savings')` whose run changes nothing but releases a
  producer's dependency resolves with a non-null `publication` once the
  released publication succeeds; an RTK run that neither changes nor
  releases anything resolves with `publication: null`. In
  `source-control-state.test.ts`, `finishSourceJobTransition` returns a
  defined `publicationWaitGeneration` whenever `needsPublicationWake` is
  true (model after "releases producer dirty data only after the captured
  RTK dependency completes", `:236`).
- a failed publication fails the covering waiters with
  `SourcePublicationError` and does not fail a waiter registered after the
  attempt started.
- closing the scope while a `runSource` waits interrupts it (no hang).

### Verification F

- `cd packages/usage-engine-runtime && bun test src/source-control.test.ts src/source-control-state.test.ts src/live.test.ts` → pass.
- `cd packages/usage-engine-runtime && bun test --parallel && bun run check` → exit 0.
- `rg -n "requestedGeneration \+ 1|completionGeneration|requestPublication\b|runNow\b" packages/usage-engine-runtime/src --glob '!*.test.ts'` → only the internal startup `scheduler.requestPublication` remains.
- `bun run verify` → exit 0 (last packet of the plan).

### Done criteria F

- [ ] `wc -l packages/usage-engine-runtime/src/source-control.ts` < 1000 and
      no new `noExcessiveLinesPerFile` suppression.
- [ ] The failure predicate string `'The usage engine publication failed.'`
      is produced in one place in `live.ts`.
- [ ] New tests pass; existing `live.test.ts` scenarios are kept (renamed
      only where the fake changed).

---

## Design decisions (binding on the executor)

1. **Backoff numbers** (A): 1 s doubling to 60 s, six automatic retries, then
   one attempt per new demand. Reason: a transient failure (busy store,
   changed generations during assembly, `live.ts:1246-1273`) recovers within
   a second or two; a durable one costs at most one attempt per source
   cadence instead of a hot loop.
2. **Explicit requests bypass the backoff** (A), source wakes do not.
   Reason: ADR 0048 already promises explicit demand is never deferred; an
   operator asking to publish wants an attempt now.
3. **Backoff state stays out of `SourceControlView`** (A). Reason: the view is
   a browser contract (ADR 0076); how the web shows publication health is
   plan 138's. Events are plan 131's.
4. **Publication stays uninterruptible** (A, F). Reason: the finish transition
   must run for every started attempt, or `running` stays `true` forever; the
   store work is synchronous SQLite and cannot be interrupted in-process. Its
   lock waits are bounded by `busy_timeout` (`usage-store/src/connections.ts:94`).
5. **Idle drain bounds after exit, not group kills** (B): 2 s without data on
   a pending read for workers (never while a line handler runs), 1 s without
   data for `git`/`gh`, which then fail as `stdio-held` instead of returning
   possibly truncated stdout; plus an absolute post-exit ceiling (10 s for
   workers, read waits only; 5 s for `git`/`gh`) against a descendant that
   keeps writing. Reason: bounds `end` without dropping output
   that was already produced and without changing what a stop does to
   descendants.
6. **Each family settles its own lost rows** (C). Reason: matches ADR 0055 and
   the existing review-attempt path; no new cross-service dependency.
7. **Age-only lock expiry at 60 s** (D) instead of PID start time. Reason: the
   lock is held for milliseconds; the age rule covers PID reuse and hostname
   change with no new dependency.
8. **Terminal resolution lives in source control** (F), with a waiter
   registry module; the snapshot stream stays for display. Reason: the worker
   holds the completion; inferring it from snapshots is the source of the
   stale-failure and missed-completion defects above.

## Findings re-checked and dropped

- **K03 (a) "publication uninterruptible with no deadline"**: deliberate.
  `Effect.uninterruptible` (`source-control.ts:615`) guarantees the finish
  transition; an in-process deadline cannot stop a synchronous SQLite
  transaction, and lock waits are bounded by `PRAGMA busy_timeout = 5000`
  (`usage-store/src/connections.ts:94`, `:272`). Kept as design decision 4.
- **K03 (b) "writer gate without acquisition timeout"**: not worth a timeout.
  Waiters are interruptible: `withPermit` waits interruptibly and `run` takes
  an `AbortSignal` (`writer-gate.ts:33-49`), which every command path passes
  (`live.ts:1085`, `:1097`, `:1108`, `live.ts:559-573`). Holders are bounded
  by the source timeout, the publication's statement timeouts, and, after
  packet B, the worker drain bound. Startup callers without a signal
  (`live.ts:1122-1215`) run before the workers start.
- **NUM-15 item 6 "a quota refresh that joins one in flight receives the
  original caller's abort"**: the mechanism exists but is by design and
  unreachable in production. The owner's exit, abort included, completes the
  shared deferred (`provider-quota-refresh.ts:340-353`); a joiner's own abort
  still works (`:325`). The test "owner cancellation stops joiners and
  permits a fresh successful flight" (`provider-quota.test.ts:285-324`)
  asserts this behaviour. The only production caller is the quota source run
  (`source-adapters.ts:1120`, through `refreshLocalProviderQuotas`,
  `provider-quota.ts:126-149`). Source control never admits a second run of a
  source that is queued or running (`source-control-state.ts:368`), and the
  flight key includes the provider (`provider-quota-refresh.ts:314`), so no
  second caller can join in production.

## STOP conditions

- `source-control.ts`, `source-control-state.ts` or `live.ts` differ from the
  excerpts for a reason other than plan 131's changes (event fields, failure
  causes, the `PublicationAttempt` union).
- Packet A: an existing `source-control.test.ts` test fails because it relied
  on an immediate re-attempt after a failure, and the fix would change what
  that test asserts about explicit requests or settle windows (ADR 0048).
- Packet B: Bun's `ReadableStream` reader cannot be cancelled while a
  `read()` is pending (the cancel does not resolve it): report with the
  observed behaviour; do not fall back to leaving `end` unbounded.
- Packet C: `queryDelegationJobs` cannot filter `lost` jobs with
  `releasedAt === null` without a store change. A store query change is out
  of scope; report.
- Packet D: a config updater is found that awaits network or process I/O
  while holding the lock (that would make 60 s unsafe).
- Packet E: operator decision O1 is unanswered.
- Packet F: the six resolution rules cannot all hold without changing the
  `UsageEngineSourceControlPort` in `runtime.ts` or the control-plane
  contract; or `source-control.ts` cannot be kept under 1,000 lines with the
  one new module.
- Any packet would need a store schema change or touch the real store.

## Maintenance notes

- Plan 131 adds failure causes to the publication event; once both land, a
  retry attempt's event should say which consecutive attempt it was. That
  field is plan 131's to add.
- Plan 145 (engine and store seams) builds on packet F's interface; its
  interface proposals should start from `SourceControlService` as left here.
- Reviewers: in A, check that no follow-up scheduling runs inside
  `Effect.uninterruptible` and that a retry sleep is interruptible at scope
  close. In F, check rule 2 (a waiter that arrived after an attempt started
  is never failed by that attempt) and that every deferred is completed on
  every path, including the writer-gate-closed path.
- Deferred: killing a worker's process group on stop (plan 136 may decide);
  settling a lost review attempt from a delegation start (needs a dependency
  the services do not have today); a progress signal for long collections in
  the CLI.
- If a future source needs more than `sourceRunTimeoutMs`, raise the bound in
  `report-core` only; the relation test in `completion.test.ts` keeps the
  client ceiling above it.
