# Plan 163 · Verification harness and first campaign

[Migration plan](../163-rust-backend-and-static-web.md) · [Coverage map](coverage.md)

**Status · Proposed.** This is the specification for the next implementation
campaign. The deliverable is an independent way to falsify a migration claim.
The first campaign ends at H6. None of the proposed commands, new CI jobs or
Rust adapters are assumed to exist.

## Delivery packets

Start only with a mandate covering the acceptance criteria, resource limits
and stop conditions in the [plan](../163-rust-backend-and-static-web.md#coordinating-autonomous-work).
Use existing test runners, fixtures and CI wherever possible. A coordinator
can schedule the packets with Git and a small machine-readable register.
There is no need to build a hosted scheduler or depend on the product MCP.

| ID | Depends on | Exclusive scope and output | Acceptance test |
| --- | --- | --- | --- |
| H0 | Main contains #250 | Reference owner pins source, toolchains, locks, environment, inventory and supported platforms. Record differences introduced by the merge. | Clean reconstruction resolves the exact source. The register rejects a missing operation and an unpinned reference. |
| H1 | H0 | Sandbox owner provides fresh disposable roots, fixture creation, deterministic clocks, fake tools, limits, teardown and evidence sanitization. | Two parallel runs cannot see one another. A request to escape a fixture or use a real provider fails before side effects. |
| H2 | H1 | Reference adapter owner invokes the existing application at its real boundaries. Start with the quota fixture, a bounded report read and a command refusal. | Two clean runs agree, including observable failures, and neither modifies the fixture source. |
| H3 | H2 | Comparison owner defines semantic projections and approved normalizations. Add a second adapter using the same pinned implementation in another root. | Reference against reference passes. Deliberate mutations produce specific failures with stable case IDs. |
| H4 | H3 | Coverage owner joins identifiers to obligations and exercises inventory drift and invalid evidence. Add a restart case and a denied effect. | Removed operations, omitted cases, stale proofs, unapproved differences and unexpected file writes fail independently. |
| H5 | H3 | Measurement owner captures lifecycle, CPU, RSS, child processes, I/O, schedule and publication counts. Calibrate synthetic workloads. | A known allocation, a child workload, a skipped poll and an extra publication are visible. Instrumentation failure yields an incomplete verdict. |
| H6 | H4, H5 | Integrator connects a fast CI subset, a complete local run, protected expectation inputs and a resumable register. Publish the handoff. | From a fresh checkout, reproduce the green run and the failing controls, interrupt a packet, resume and reject stale evidence. No candidate product runs. |

The initial minimum is a complete quota case from fixture to stored feed and
plot calculation, a report read pinned to a served revision, an interrupted
write with recovery, and a refused command with zero effects. H6 requires a
closed inventory of planned coverage. It does not require implementing all
future scenarios or measuring a Rust binary. Mark those rows pending.
Full reference coverage is required before retiring any corresponding code.

## Trust boundary

- Build the reference from the pinned tree outside candidate-controlled
  directories. Verify its digest before each run. Keep scenario definitions,
  fixtures, normalizers, comparators and budgets in a separately reviewed
  revision. A candidate may supply a process to test. The trusted runner
  controls selection, inputs, collection of observations and final status.
- Treat both binaries and their stdout as untrusted inputs to the verifier.
  Execute with constrained filesystem and process access. The candidate
  must be unable to write verifier inputs, baseline artifacts or CI status.
  An environment variable alone does not provide isolation. Prove the
  boundary using harmless sentinels. Fail closed when unavailable.
- The verifier compares externally observed behavior. Exercise the CLI and
  MCP as processes, HTTP through a client, commands through the private
  protocol, SQLite through an independent read-only connection and web flows
  in a browser. Use direct function calls for fast diagnosis and pure rules.
  They cannot substitute for required process and browser cases.
- Pin approved expectations separately from candidate snapshots. Never bless
  the current branch output from the ordinary test invocation. A legitimate
  contract change has a distinct review showing old and new behavior, scope,
  rationale, authorizing decision, affected cases and a new regression test.
- For nondeterministic evidence record the seed, order, platform and bound.
  Retrying preserves every outcome. An intermittent invariant failure stays
  unresolved until reproduced and explained. A test failure, an invalid
  harness run and a missing permission are distinct verdicts.

## Execution model

Implement a small runner with these operations. The names describe the
interface to build. Keep the implementation outside the shipped runtime and
outside documentation-only paths skipped by [CI](../../.github/workflows/pr-checks.yml).

| Operation | Inputs | Observable result |
| --- | --- | --- |
| Inventory | Pinned tree and capability declarations | Stable sorted identifiers, count and digest per surface, including unmatched routes |
| Prepare | Scenario ID, seed, virtual time, fixture version | Two isolated, equivalent environments and an initial manifest |
| Replay | Adapter, scenario and environment | Ordered actions, responses, reason codes, filesystem changes and lifecycle observations |
| Compare | Two observations, invariant set and approved differences | Smallest meaningful field-level discrepancy with a stable reason |
| Challenge | Named perturbation and expected failing assertion | Success only when that assertion rejects the changed answer |
| Measure | Build identity, workload, sampling policy and run count | Raw samples, summaries and resource-limit outcomes |
| Verify packet | Reference, candidate, verifier, cases and dependency receipts | A machine-readable verdict and a short human report |
| Resume | Register and immutable receipts | First invalid or pending dependency and remaining eligible packets |

Use zero exit status only when all required assertions for the invoked scope
passed. A named challenge expects the underlying comparison to fail. The
challenge itself passes only after checking the exact rejection. An unrelated
crash cannot satisfy a negative control. Reject zero selected cases, skipped
requirements, duplicate IDs and unrecognized result versions.

### Isolation and determinism

1. Start with an empty environment and an explicit allowlist. Use distinct
   temporary homes, XDG paths, current directories, database paths, engine
   state, ports, caches, executable search paths and fake repositories.
   Disable dotenv loading. Keep actual homes and credentials outside the
   accessible filesystem. Permit only fixture loopback endpoints.
2. Generate synthetic histories with fixed seeds. Give each source a fake
   clock, machine, account, file identities and independent sequence of
   responses. Control retries, cancellation and timeouts with an explicit
   timeline and synchronization barriers. Separate wall time from monotonic
   progression. Run calendar assertions in UTC and Europe/Paris including
   both clock changes. Use real elapsed time for resource and endurance runs.
3. Replace external effects at their boundaries. Fake the installed coding
   tools, repository and issue hosts, executor processes and file destinations.
   Capture bounded arguments and counts. Tests never submit external actions.
   Use actual local SQLite, files, subprocesses and protocol framing where
   those are the behavior under test.
4. Materialize independent copies of the initial fixture using a consistent
   SQLite backup or deterministic reconstruction. Each side owns a separate
   writer lease. Never point a reference and candidate engine at one store,
   including in a shadow run. Use structured attempts against a held lock
   in a dedicated contention scenario.
5. On completion or timeout stop descendants, close ports and verify no
   process, lease or write escaped the root. Preserve only bounded synthetic
   diagnostics. A cleanup problem fails the run. Exclude credentials, paths
   from the operator's environment and raw provider output from artifacts.

### Comparison policy

Compare both reference parity and independent invariants. Require explicit
ownership for any field excluded from equality.

| Boundary | Compare exactly | Permitted normalization |
| --- | --- | --- |
| Facts and storage | Stable IDs, hashes used for identity, keys, cardinality, time ranges, units, unknowns, evidence, checkpoint and revision relationships | Sort sets by a documented key. Ignore physical page layout and WAL file size for logical equality. |
| Money and counts | Currency, source precision, rounding rule, integer totals and distinction between missing prices and missing token counts | Convert units through the same specified exact scale. No global numeric epsilon. |
| API | Observable request meaning, result, error family, bounds, version, ordering, revision and request fingerprint | A test-only adapter translates oRPC envelopes to named observations. Assert new HTTP status and header rules separately. |
| CLI and MCP | Exit status, stdout protocol, stderr classification, typed result, side effects, retry and refusal | Replace assigned ports, temporary prefixes and opaque per-run IDs with a bijection that preserves references. |
| Browser | Visible values, state transitions, stable URLs, screen-reader semantics, cache behavior, navigation and actions | Replace SSR-specific markup checks with named behavior assertions plus separate static delivery checks. |
| Time and resources | Boundary values with fixed clocks, deadlines met, missed polls, work counters and resource distributions | Use explicit tolerances only for measured elapsed time and sampled resources. |

Preserve ordering where the user sees it, including ties. Keep sequence
gaps, nulls, omitted fields, empty arrays and partial results distinct.
Record an old defect separately from intended behavior. To change it, prove
the defect, approve the new invariant and retain a regression case. Never
generalize one exception to an entire endpoint.

## Mandatory quota scenario

Use one synthetic machine and account, one authoritative Codex five-hour
window, a stable allowance and a constant 20 percent used. Give each event a
different stable event key. Set the range to exactly the first and last
observations on 2026-07-15 UTC. Reproduce this sequence against the integrated
commit before accepting the fixture.

| Time | Store expectation | Graph expectation |
| --- | --- | --- |
| 10:00:00.000 | Insert the first row | Start the first segment |
| 10:13:00.000 | Extend its last confirmation | Coverage continues |
| 10:26:00.000 | Extend it again | Coverage continues |
| 10:39:00.000 | Insert a second row | Only 13 minutes since confirmation |
| 11:09:00.000 | Insert a third row | Exactly 30 minutes stays connected |
| 11:39:00.001 | Insert a fourth row | 30 minutes plus 1 ms starts a second segment |

Assert four points, two segments and one gap. Replay the six event keys and
assert six unchanged items and zero insertions. Read the stored feed at 15
minutes and at 15 minutes plus 1 ms after the final confirmation. Expect
`ok` and `stale` respectively. A stored read must neither contact the engine
nor invoke a provider.

**Challenge.** In a copy of the response, overwrite the first point's
`lastObservedAt` with its `firstObservedAt`. Keep all four percentages and
point count unchanged. At the planning revision both responses pass the
result decoder. The altered response yields two gaps and three segments.
The verifier must report lost confirmation time and wrong graph coverage.
If a later decoder catches it earlier, record the stronger rejection and
still run the isolated graph assertion. This injected fault provides no
evidence about the cause of any particular operator's missing observations.

Reference seams are the [writer](../../packages/usage-store/src/provider-quota-store.ts),
[history projection](../../packages/report-data/src/provider-quota-history.ts),
[feed](../../apps/cli/src/quota.ts) and the Quotas branch's
[plot calculation](https://github.com/nalpri/ai-usage/blob/bb1fe28aa0703dba5076eb1eeaafcfc130725600/apps/web/src/lib/features/quotas/plot.ts).
Retain distinct tests for provider segmentation and forecast rules. Do not
apply the chart's 30-minute threshold to every consumer.

## Negative controls and sensitivity

| Inject in the sandbox | Required detector |
| --- | --- |
| Drop the last confirmation or merge two account streams | Interval and per-stream history mismatch |
| Convert unavailable credit balance to zero | Nullability and user-visible credit mismatch |
| Advance a cursor before committing its event, then interrupt | Restart misses evidence or violates the atomic checkpoint invariant |
| Count a replayed call twice or drop a known count with unknown price | Independent total and coverage assertion |
| Return the correct shape from another revision or filter | Request identity check before cache insertion |
| Omit a procedure, a refusal case or a scenario receipt | Inventory closure failure even when all executed tests pass |
| Perform a write after a refusal or a stored-only read | Effect log and file or SQL comparison |
| Crash a fake child, hang it or emit unbounded output | Budget enforcement, cancellation and descendant cleanup |
| Hide a heavy child or trigger publication on a quota-only tick | Resource-tree completeness or publication count |
| Change an expectation, lockfile or candidate after a pass | Receipt invalidation and recomputation |
| Reorder JSON fields, relocate the temporary root or change only SQLite layout | No false regression under the documented comparison rules |

Include both accepted and rejected inputs for every public variant. Exercise
unknown properties, missing fields, explicit null, Unicode, timestamps,
finite numbers, integer bounds, malformed and oversized input. Cover both
object-level validation and raw wire bytes. A prior small Rust and TypeScript
prototype diverged on `1.0`, `3e1` and duplicated keys. Freeze the intended
acceptance per field. Test before parsing destroys duplicate-key information
where the contract requires rejection. Represent integers outside JavaScript's
safe range losslessly. Avoid imposing byte-canonical JSON on every web call.

For code generation, inject an invalid enum, a string where a counter is
required, an unhandled result variant and a validly typed out-of-range value.
Require the compiler to catch the structural cases and the decoder to catch
the range error. Compare supported OpenAPI constructs with generated code.
An unexpected `any`, unrestricted object or silent branch loss fails the proof.

## Performance protocol

These are proposed engineering budgets. Freeze them with the operator at
campaign start. H5 measures the old version even if it exceeds the targets.
Q and P must meet the approved targets before the scope expands.

| Scenario | Proposed criterion |
| --- | --- |
| Resident engine with an existing valid report | Stabilized engine RSS at most 30 MiB. Sample at 1, 15, 60 and 300 seconds, then between cycles. Include the maximum over the final quiet minute. |
| Incremental collection | Peak engine RSS at most 100 MiB. Run a small append, a rotated history, a quota tick and an unchanged pass separately. |
| Full publication | Peak engine RSS below 200 MiB at both 16,000 and 160,000 synthetic Sessions. Include startup, validation, projection and final commit. |
| Quota-only updates | Zero full publications across 50 writes and reads. Repeat under simultaneous Session load and attribute each publication to its trigger. |
| Healthy active quota source | Target one poll every five minutes. No gap over 15 minutes while awake, running and supplied with successful provider responses. Track late or absent attempts separately even when repeated readings coalesce. |
| Availability and resource drift | Run for 24 real hours with deterministic local providers, browser closed for part of the run. No unexplained sample loss, runaway queue, orphan, steady resource growth or reader starvation. |

Use production release builds on the same host class, fixed fixture hashes,
equivalent settings and one benchmark at a time. Alternate implementation
order. Run at least five independent repetitions per short scenario. Record
all peaks, medians, ranges, failed attempts, cold start and unchanged reopen
separately. Do not clear the host's caches. Label fresh processes and
filesystem cache conditions accurately. Aggregate sufficient samples for
latency percentiles and report the sample count.

Measure engine RSS high-water mark, anonymous memory, CPU time, bytes read
and written, wall time, queue delay, longest uninterrupted work, first
usable response, read latency during publication, WAL growth and memory
after quiescence. Also capture the process group or cgroup peak including
provider children, API and CLI workloads with their lifetimes labeled.
Account for shared pages and file cache. A cgroup memory peak and a process
RSS are different metrics. Report browser cost separately. Sampled RSS
alone misses short spikes. Document unavailable counters and reject
unmeasurable claims.

Calibrate a whole-process budget and CPU, I/O and responsiveness limits at H5
before scoring the candidate. A smaller parent accompanied by an unexplained
larger group peak is a failed comparison. Distinguish application work from
the external tools it invokes. Attribute the largest deltas before tuning.
Measure bounded concurrency and incremental scans first. Introduce service
resource limits only after observing queue behavior and testing recovery
under pressure. A killed job cannot count as a successful low-memory run.

Test injected sleep, wall-clock jumps, resume, disabled sources, provider
timeout and authentication failure outside the healthy interval statistic.
Show those periods in a separate timeline with denominators, reasons and
time to first successful retry. An awake machine with a stopped service
is an availability incident. Never erase it from the report. Where an
absence cannot be classified, preserve it as unknown.

## Register and restart contract

Use one compact, versioned record per packet and one immutable receipt per
attempt. Keep large logs outside Git and publish only synthetic, redacted
evidence. The following fields are required for an implementation claim.

| Record | Fields |
| --- | --- |
| Assignment | ID, behavior IDs, prerequisites, owner, allowed paths, forbidden effects, expected checks, attempt budget and stop condition |
| Identity | Reference SHA, candidate SHA or reference-only mode, verifier digest, fixture digest, toolchain and lock digests, operating environment, seed and clock |
| Execution | Start and end, commands, exit codes, selected and executed case IDs, counts, measurements, first difference, raw artifact digests and cleanup |
| Decision | Pass, fail, blocked or invalid, reason, approved differences, review outcome, CI commit, invalidation dependencies and next action |

A packet starts pending, becomes ready when prerequisites have valid
evidence, runs under an exclusive assignment and enters verification.
Completion is derived from receipts. Only the coordinator records the
terminal state. A worker cannot certify its own exception. Keep failed
attempts and distinct evidence for synthetic, provider, copy and installed
runs.

On restart, verify commit and artifact digests, assignment liveness and
clean isolation. Recompute affected dependencies. Repeat uncertain actions
only after establishing idempotence. A pending external action cannot be
replayed on faith. A changed expected outcome, fixture, compiler, dependency,
schema or code path invalidates the dependent results. Rehearse a clean
restart without access to chat history.

## CI, handoff and completion

- **Per change** run fast deterministic scenarios, drift and negative controls,
  compile checks and affected suites. Preserve the existing
  [verification commands](../../docs/development.md#checks). A successful
  documentation-only CI run supplies no implementation proof.
- **Per integrated candidate** run the full reference comparison on both
  time zones, native formatting, lint, locked tests and release build,
  SQL and schema checks, generated client, browser suites, demo isolation
  and package launch. Compare the commit that will actually ship.
- **Dedicated host** run serialized measurements and endurance separately
  from other heavy jobs. Keep resource results bound to the exact build.
  No shared CI runner sees live provider or operator inputs.
- **H6 handoff** report the integrated SHA, reproduction commands, protected
  verifier revision, case inventory, accepted and rejected controls, receipts,
  measured baseline, remaining scenario gaps and recommended first port
  packet. Demonstrate that weakening an expectation in the candidate cannot
  turn the failed control green. Stop before introducing Rust application code.
